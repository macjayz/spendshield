// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Deployers} from "v4-core/test/utils/Deployers.sol";
import {MockERC20} from "solmate/src/test/utils/mocks/MockERC20.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {SwapGuard} from "../src/SwapGuard.sol";
import {UniswapV4Venue} from "../src/venues/UniswapV4Venue.sol";

/// @dev Runs against a real Uniswap v4 PoolManager deployed in the test, with real pools and liquidity.
contract SwapGuardTest is Deployers {
    SwapGuard guard;
    UniswapV4Venue venue;

    address usd; // what the agent spends
    address weth; // what it may buy
    address scam; // what the poisoned instruction wants; it has a pool, but isn't on the buy list

    address owner = makeAddr("owner");
    address agent = makeAddr("agent");

    uint128 constant PER_SWAP = 100e18;
    uint128 constant PER_DAY = 300e18;
    uint16 constant SLIPPAGE = 100; // 1%

    function setUp() public {
        deployFreshManagerAndRouters();
        (Currency c0, Currency c1) = deployMintAndApprove2Currencies();
        Currency cScam = deployMintAndApproveCurrency();
        usd = Currency.unwrap(c0);
        weth = Currency.unwrap(c1);
        scam = Currency.unwrap(cScam);

        venue = new UniswapV4Venue(manager, address(this));
        guard = new SwapGuard(venue);

        venue.setPool(_pool(usd, weth));
        venue.setPool(_pool(usd, scam));

        MockERC20(usd).transfer(owner, 10_000e18);
        MockERC20(weth).transfer(owner, 10_000e18);
        vm.startPrank(owner);
        MockERC20(usd).approve(address(guard), type(uint256).max);
        MockERC20(weth).approve(address(guard), type(uint256).max);
        guard.deposit(usd, 1_000e18);
        guard.deposit(weth, 10e18);
        vm.stopPrank();
        _grant();
    }

    // ------------------------------------------------------------------ helpers

    /// @dev A 0.3% pool at 1:1 with deep liquidity, so small trades barely move the price.
    function _pool(address a, address b) internal returns (PoolKey memory key) {
        (Currency c0, Currency c1) = a < b ? (Currency.wrap(a), Currency.wrap(b)) : (Currency.wrap(b), Currency.wrap(a));
        (key,) = initPool(c0, c1, IHooks(address(0)), 3000, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: -6000, tickUpper: 6000, liquidityDelta: 1e24, salt: 0}), ZERO_BYTES
        );
    }

    function _grant() internal {
        SwapGuard.SellLimit[] memory sells = new SwapGuard.SellLimit[](1);
        sells[0] = SwapGuard.SellLimit({token: usd, maxPerSwap: PER_SWAP, maxPerDay: PER_DAY});
        address[] memory buys = new address[](1);
        buys[0] = weth;
        vm.prank(owner);
        guard.grantSession(agent, uint64(block.timestamp + 7 days), SLIPPAGE, sells, buys);
    }

    function _swap(address tokenIn, address tokenOut, uint256 amount, bytes32 ref)
        internal
        returns (bool ok, uint256 out)
    {
        vm.prank(agent);
        return guard.swap(owner, tokenIn, tokenOut, amount, 0, ref);
    }

    // ------------------------------------------------------------------ happy path

    function test_swapWithinLimits_outputLandsInVault() public {
        (bool ok, uint256 out) = _swap(usd, weth, 50e18, "r1");
        assertTrue(ok);
        assertApproxEqRel(out, 50e18 * 997 / 1000, 0.001e18); // 0.3% fee, tiny price impact
        assertEq(guard.balanceOf(owner, usd), 950e18);
        assertEq(guard.balanceOf(owner, weth), 10e18 + out);
        assertEq(MockERC20(weth).balanceOf(agent), 0, "agent never holds the output");
        assertEq(MockERC20(weth).balanceOf(address(venue)), 0);
        assertEq(MockERC20(usd).balanceOf(address(venue)), 0);
        assertEq(guard.remainingToday(owner, agent, usd), PER_DAY - 50e18);
    }

    function test_quoteSpot_isPoolPriceMinusFee() public view {
        assertEq(venue.quoteSpot(usd, weth, 1e18), 0.997e18);
        assertEq(venue.quoteSpot(weth, usd, 1e18), 0.997e18);
    }

    // ------------------------------------------------------------------ the attack: strikes, not reverts

    function test_buyingAScamToken_isBlockedAndRecorded() public {
        vm.expectEmit(address(guard));
        emit SwapGuard.SwapBlocked(owner, agent, usd, scam, 50e18, "a1", SwapGuard.Reason.BuyNotAllowed, 1);
        (bool ok,) = _swap(usd, scam, 50e18, "a1");
        assertFalse(ok);
        assertEq(guard.balanceOf(owner, usd), 1_000e18, "nothing moved");
        assertEq(guard.strikesOf(owner, agent), 1);
    }

    function test_overPerSwapCap_isBlockedAndRecorded() public {
        vm.expectEmit(address(guard));
        emit SwapGuard.SwapBlocked(owner, agent, usd, weth, 900e18, "a2", SwapGuard.Reason.OverPerSwapCap, 1);
        (bool ok,) = _swap(usd, weth, 900e18, "a2");
        assertFalse(ok);
        assertEq(guard.balanceOf(owner, usd), 1_000e18);
    }

    function test_sellingATokenNotOnTheList_isBlocked() public {
        (bool ok,) = _swap(weth, usd, 1e18, "a3");
        assertFalse(ok);
        assertEq(guard.balanceOf(owner, weth), 10e18);
    }

    function test_threeStrikes_locksTheAgentOut() public {
        _swap(usd, scam, 50e18, "s1");
        _swap(usd, weth, 900e18, "s2");
        vm.expectEmit(address(guard));
        emit SwapGuard.AgentLockedOut(owner, agent, 3, 2);
        (bool ok,) = _swap(usd, scam, 10e18, "s3");
        assertFalse(ok);

        assertFalse(guard.sessionOf(owner, agent).active);
        assertEq(guard.balanceOf(owner, usd), 1_000e18, "the attacker's trades moved nothing");
        // Even a trade that used to be fine is refused now.
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.NoSession));
        guard.swap(owner, usd, weth, 10e18, 0, "s4");
    }

    function test_aBlockedRef_strikesOnlyOnce() public {
        _swap(usd, scam, 50e18, "dup");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.BuyNotAllowed));
        guard.swap(owner, usd, scam, 50e18, 0, "dup");
        assertEq(guard.strikesOf(owner, agent), 1);
    }

    function test_strikesExpireAfterTheWindow() public {
        _swap(usd, scam, 50e18, "w1");
        _swap(usd, scam, 50e18, "w2");
        vm.warp(block.timestamp + 1 hours);
        _swap(usd, scam, 50e18, "w3");
        assertTrue(guard.sessionOf(owner, agent).active);
        assertEq(guard.strikesOf(owner, agent), 1);
    }

    function test_tripwireOff_neverLocksOut() public {
        vm.prank(owner);
        guard.setTripwire(0, 0);
        for (uint256 i; i < 5; ++i) {
            _swap(usd, scam, 1e18, bytes32(i + 1));
        }
        assertTrue(guard.sessionOf(owner, agent).active);
    }

    // ------------------------------------------------------------------ other limits (these revert)

    function test_dailyCap() public {
        _swap(usd, weth, 100e18, "d1");
        _swap(usd, weth, 100e18, "d2");
        _swap(usd, weth, 100e18, "d3");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.OverDailyCap));
        guard.swap(owner, usd, weth, 1e18, 0, "d4");

        vm.warp(block.timestamp + 1 days);
        (bool ok,) = _swap(usd, weth, 100e18, "d5");
        assertTrue(ok);
    }

    function test_aRetryNeverTradesTwice() public {
        _swap(usd, weth, 10e18, "once");
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.RefAlreadyUsed));
        guard.swap(owner, usd, weth, 10e18, 0, "once");
    }

    function test_slippageLimit_refusesATradeThatMovesThePriceTooFar() public {
        // A thin pool: the agent's 100 USD moves its price by far more than 1%.
        address thin = Currency.unwrap(deployMintAndApproveCurrency());
        (Currency c0, Currency c1) =
            usd < thin ? (Currency.wrap(usd), Currency.wrap(thin)) : (Currency.wrap(thin), Currency.wrap(usd));
        (PoolKey memory key,) = initPool(c0, c1, IHooks(address(0)), 3000, SQRT_PRICE_1_1);
        modifyLiquidityRouter.modifyLiquidity(
            key, ModifyLiquidityParams({tickLower: -600, tickUpper: 600, liquidityDelta: 1e20, salt: 0}), ZERO_BYTES
        );
        venue.setPool(key);
        address[] memory buys = new address[](1);
        buys[0] = thin;
        vm.prank(owner);
        guard.setBuyTokens(agent, buys, true);

        uint256 floor = guard.minOutFor(owner, agent, usd, thin, 100e18);
        assertEq(floor, 100e18 * 997 / 1000 * 99 / 100); // pool price, minus fee, minus 1%
        vm.prank(agent);
        vm.expectPartialRevert(UniswapV4Venue.TooLittleReceived.selector);
        guard.swap(owner, usd, thin, 100e18, 0, "thin");
        assertEq(guard.balanceOf(owner, usd), 1_000e18);
    }

    function test_frozen() public {
        vm.prank(owner);
        guard.setFrozen(true);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.Frozen));
        guard.swap(owner, usd, weth, 10e18, 0, "f");
    }

    function test_expired() public {
        vm.warp(block.timestamp + 7 days);
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.SwapRejected.selector, SwapGuard.Reason.Expired));
        guard.swap(owner, usd, weth, 10e18, 0, "e");
    }

    function test_regrantClearsOldLimits() public {
        vm.startPrank(owner);
        guard.revokeSession(agent);
        guard.grantSession(
            agent, uint64(block.timestamp + 1 days), SLIPPAGE, new SwapGuard.SellLimit[](0), new address[](0)
        );
        vm.stopPrank();
        assertEq(uint8(guard.check(owner, agent, usd, weth, 1e18, "x")), uint8(SwapGuard.Reason.SellNotAllowed));
    }

    // ------------------------------------------------------------------ money only moves for the owner

    function test_onlyTheOwnerCanWithdraw() public {
        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.InsufficientBalance.selector, 0, 1e18));
        guard.withdraw(usd, 1e18, agent);

        vm.prank(owner);
        guard.withdraw(usd, 100e18, owner);
        assertEq(guard.balanceOf(owner, usd), 900e18);
    }

    function test_bigMove_waitsForTheOwner() public {
        vm.prank(agent);
        uint256 id = guard.requestApproval(owner, usd, weth, 500e18, 0, "big", 0);

        vm.prank(agent);
        vm.expectRevert(abi.encodeWithSelector(SwapGuard.NotRequestOwner.selector, id));
        guard.approveRequest(id);

        vm.prank(owner);
        uint256 out = guard.approveRequest(id);
        assertGt(out, 490e18);
        assertEq(guard.balanceOf(owner, usd), 500e18);
        assertEq(guard.balanceOf(owner, weth), 10e18 + out);
    }

    function test_ownerCanReject() public {
        vm.prank(agent);
        uint256 id = guard.requestApproval(owner, usd, scam, 500e18, 0, "no", 0);
        vm.prank(owner);
        guard.rejectRequest(id);
        assertEq(uint8(guard.requestOf(id).status), uint8(SwapGuard.RequestStatus.Rejected));
        assertEq(guard.balanceOf(owner, usd), 1_000e18);
    }

    // ------------------------------------------------------------------ fuzz: the caps always hold

    function testFuzz_perSwapCapAlwaysHolds(uint256 amount) public {
        amount = bound(amount, 1, 1_000e18);
        (bool ok,) = _swap(usd, weth, amount, "fz");
        if (amount > PER_SWAP) {
            assertFalse(ok);
            assertEq(guard.balanceOf(owner, usd), 1_000e18);
        } else {
            assertTrue(ok);
            assertEq(guard.balanceOf(owner, usd), 1_000e18 - amount);
        }
    }

    function testFuzz_dailyCapAlwaysHolds(uint256[8] memory amounts) public {
        vm.prank(owner);
        guard.setTripwire(0, 0); // keep the agent alive so every amount gets tried
        uint256 sold;
        for (uint256 i; i < amounts.length; ++i) {
            uint256 a = bound(amounts[i], 1, 150e18);
            vm.prank(agent);
            try guard.swap(owner, usd, weth, a, 0, bytes32(i + 1)) returns (bool ok, uint256) {
                if (ok) sold += a;
            } catch {}
        }
        assertLe(sold, PER_DAY);
        assertEq(guard.balanceOf(owner, usd), 1_000e18 - sold);
        assertEq(MockERC20(weth).balanceOf(agent), 0);
    }
}
