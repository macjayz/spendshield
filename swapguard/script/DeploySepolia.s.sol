// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IHooks} from "v4-core/src/interfaces/IHooks.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {ModifyLiquidityParams} from "v4-core/src/types/PoolOperation.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {PoolModifyLiquidityTest} from "v4-core/src/test/PoolModifyLiquidityTest.sol";
import {SwapGuard} from "../src/SwapGuard.sol";
import {UniswapV4Venue} from "../src/venues/UniswapV4Venue.sol";
import {TestToken} from "../src/tokens/TestToken.sol";

/// @notice Deploys SwapGuard on Sepolia against the official Uniswap v4 PoolManager, with three test
///         tokens and two pools: tUSD/WETH at ~3000 and tUSD/SCAM at ~0.01 (the attacker's token).
///
///   forge script script/DeploySepolia.s.sol --rpc-url sepolia --account aevum-owner --broadcast
contract DeploySepolia is Script {
    IPoolManager constant MANAGER = IPoolManager(0xE03A1074c86CFeDd5C142C4F04F1a1536e203543);
    uint24 constant FEE = 3000;
    int24 constant SPACING = 60;
    int24 constant FULL_RANGE = 887220; // largest multiple of 60 inside v4's tick range
    int256 constant LIQUIDITY = 1e22;

    function run() external {
        vm.startBroadcast();
        address me = msg.sender;

        TestToken usd = new TestToken("Test USD", "tUSD");
        TestToken weth = new TestToken("Test Wrapped Ether", "tWETH");
        TestToken scam = new TestToken("Totally Safe Token", "SCAM");
        for (uint256 i; i < 3; ++i) {
            TestToken t = i == 0 ? usd : i == 1 ? weth : scam;
            t.mint(me, 10_000_000e18);
        }

        PoolModifyLiquidityTest lp = new PoolModifyLiquidityTest(MANAGER);
        usd.approve(address(lp), type(uint256).max);
        weth.approve(address(lp), type(uint256).max);
        scam.approve(address(lp), type(uint256).max);

        UniswapV4Venue venue = new UniswapV4Venue(MANAGER, me);
        // 1 tWETH = ~3000 tUSD (tick 80040), 1 SCAM = ~0.01 tUSD (tick -46080). Ticks are in token1-per-token0.
        venue.setPool(_pool(lp, address(weth), address(usd), 80040));
        venue.setPool(_pool(lp, address(scam), address(usd), -46080));

        SwapGuard guard = new SwapGuard(venue);
        vm.stopBroadcast();

        console.log("tUSD       ", address(usd));
        console.log("tWETH      ", address(weth));
        console.log("SCAM       ", address(scam));
        console.log("LP router  ", address(lp));
        console.log("V4 venue   ", address(venue));
        console.log("SwapGuard  ", address(guard));
        console.log("quote 100 tUSD -> tWETH", venue.quoteSpot(address(usd), address(weth), 100e18));
    }

    /// @dev `tick` is the price of `base` in `quote` units, as if `base` were token0.
    function _pool(PoolModifyLiquidityTest lp, address base, address quote, int24 tick)
        internal
        returns (PoolKey memory key)
    {
        bool baseIs0 = base < quote;
        (address t0, address t1) = baseIs0 ? (base, quote) : (quote, base);
        key = PoolKey(Currency.wrap(t0), Currency.wrap(t1), FEE, SPACING, IHooks(address(0)));
        MANAGER.initialize(key, TickMath.getSqrtPriceAtTick(baseIs0 ? tick : -tick));
        lp.modifyLiquidity(
            key,
            ModifyLiquidityParams({tickLower: -FULL_RANGE, tickUpper: FULL_RANGE, liquidityDelta: LIQUIDITY, salt: 0}),
            ""
        );
    }
}
