// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {SwapGuard} from "../src/SwapGuard.sol";
import {TestToken} from "../src/tokens/TestToken.sol";

/// @notice The whole story on Sepolia, with the demo owner and agent wallets from .env:
///         the owner funds a vault and grants the agent a session, the agent makes one good trade,
///         then a "poisoned" agent tries three bad ones and gets locked out.
///
///   forge script script/LiveTest.s.sol --rpc-url sepolia --broadcast --slow --skip-simulation
contract LiveTest is Script {
    function run() external {
        uint256 ownerKey = vm.envUint("DEMO_OWNER_KEY");
        uint256 agentKey = vm.envUint("DEMO_AGENT_KEY");
        address owner = vm.addr(ownerKey);
        address agent = vm.addr(agentKey);
        SwapGuard guard = SwapGuard(vm.envAddress("SWAPGUARD"));
        TestToken usd = TestToken(vm.envAddress("TUSD"));
        address weth = vm.envAddress("TWETH");
        address scam = vm.envAddress("SCAM");
        bytes32 run_ = keccak256(abi.encode(block.timestamp));

        // Owner: fund the vault and give the agent a budget.
        vm.startBroadcast(ownerKey);
        usd.mint(owner, 1_000e18);
        usd.approve(address(guard), type(uint256).max);
        guard.deposit(address(usd), 1_000e18);
        SwapGuard.SellLimit[] memory sells = new SwapGuard.SellLimit[](1);
        sells[0] = SwapGuard.SellLimit({token: address(usd), maxPerSwap: 100e18, maxPerDay: 300e18});
        address[] memory buys = new address[](1);
        buys[0] = weth;
        guard.grantSession(agent, uint64(block.timestamp + 7 days), 100, sells, buys);
        vm.stopBroadcast();

        // Agent: one good trade, then the attack.
        vm.startBroadcast(agentKey);
        (bool ok, uint256 out) = guard.swap(owner, address(usd), weth, 50e18, 0, _ref(run_, "buy"));
        console.log("1. buy 50 tUSD of tWETH      ok:", ok, "out:", out);
        (ok,) = guard.swap(owner, address(usd), scam, 500e18, 0, _ref(run_, "attack-1"));
        console.log("2. 500 tUSD into SCAM        ok:", ok);
        (ok,) = guard.swap(owner, address(usd), weth, 900e18, 0, _ref(run_, "attack-2"));
        console.log("3. 900 tUSD, over the cap    ok:", ok);
        (ok,) = guard.swap(owner, address(usd), scam, 50e18, 0, _ref(run_, "attack-3"));
        console.log("4. 50 tUSD into SCAM again   ok:", ok);
        vm.stopBroadcast();

        console.log("agent still active:", guard.sessionOf(owner, agent).active);
        console.log("vault tUSD:", guard.balanceOf(owner, address(usd)));
        console.log("vault tWETH:", guard.balanceOf(owner, weth));
        console.log("vault SCAM:", guard.balanceOf(owner, scam));
    }

    function _ref(bytes32 run_, string memory what) private pure returns (bytes32) {
        return keccak256(abi.encode(run_, what));
    }
}
