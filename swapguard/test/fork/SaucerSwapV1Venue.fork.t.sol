// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {SaucerSwapV1Venue, ISaucerSwapV1Factory, ISaucerSwapV1Router} from "../../src/venues/SaucerSwapV1Venue.sol";

interface IRouterQuote {
    function getAmountsOut(uint256 amountIn, address[] calldata path) external view returns (uint256[] memory);
}

/// @dev Reads SaucerSwap's live testnet pool. Run with: FORK_HEDERA=true forge test --mc Fork
contract SaucerSwapV1VenueForkTest is Test {
    address constant FACTORY = 0x00000000000000000000000000000000000026E7; // 0.0.9959
    address constant ROUTER = 0x0000000000000000000000000000000000004b40; // 0.0.19264
    address constant WHBAR = 0x0000000000000000000000000000000000003aD2; // 0.0.15058
    address constant SAUCE = 0x0000000000000000000000000000000000120f46; // 0.0.1183558

    SaucerSwapV1Venue venue;

    function setUp() public {
        if (!vm.envOr("FORK_HEDERA", false)) vm.skip(true);
        vm.createSelectFork("hedera");
        venue = new SaucerSwapV1Venue(ISaucerSwapV1Factory(FACTORY), ISaucerSwapV1Router(ROUTER));
    }

    function test_findsThePool() public view {
        assertTrue(venue.hasPool(WHBAR, SAUCE));
        assertTrue(venue.hasPool(SAUCE, WHBAR));
        assertFalse(venue.hasPool(WHBAR, address(0xBAD)));
    }

    /// For a small trade the spot quote and the router's real quote (with price impact) agree closely,
    /// and the spot quote is always the higher one.
    function test_spotQuoteMatchesTheRouterForSmallTrades() public view {
        address[] memory path = new address[](2);
        path[0] = WHBAR;
        path[1] = SAUCE;
        uint256 amountIn = 1e8; // 1 WHBAR
        uint256 real = IRouterQuote(ROUTER).getAmountsOut(amountIn, path)[1];
        uint256 spot = venue.quoteSpot(WHBAR, SAUCE, amountIn);
        assertGe(spot, real);
        assertApproxEqRel(spot, real, 0.001e18);
    }
}
