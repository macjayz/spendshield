// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapVenue} from "../interfaces/ISwapVenue.sol";
import {HtsAssociate} from "../hedera/HtsAssociate.sol";

interface ISaucerSwapV1Factory {
    function getPair(address tokenA, address tokenB) external view returns (address);
}

interface ISaucerSwapV1Pair {
    function getReserves() external view returns (uint112 reserve0, uint112 reserve1, uint32 blockTimestampLast);
    function token0() external view returns (address);
}

interface ISaucerSwapV1Router {
    function swapExactTokensForTokens(
        uint256 amountIn,
        uint256 amountOutMin,
        address[] calldata path,
        address to,
        uint256 deadline
    ) external returns (uint256[] memory amounts);
}

/// @title SaucerSwapV1Venue
/// @notice Lets SwapGuard trade on SaucerSwap V1, Hedera's main DEX (a Uniswap v2-style AMM over HTS tokens).
///         Direct pairs only. The venue must be associated with every token it routes (`associate`).
contract SaucerSwapV1Venue is ISwapVenue, HtsAssociate {
    using SafeERC20 for IERC20;

    uint256 private constant FEE_BPS = 30; // SaucerSwap V1 charges 0.30% per swap

    ISaucerSwapV1Factory public immutable factory;
    ISaucerSwapV1Router public immutable router;

    error NoPool(address tokenIn, address tokenOut);
    error TooLittleReceived(uint256 amountOut, uint256 minOut);

    constructor(ISaucerSwapV1Factory factory_, ISaucerSwapV1Router router_) {
        factory = factory_;
        router = router_;
    }

    function hasPool(address tokenIn, address tokenOut) public view returns (bool) {
        address pair = factory.getPair(tokenIn, tokenOut);
        if (pair == address(0)) return false;
        (uint112 r0, uint112 r1,) = ISaucerSwapV1Pair(pair).getReserves();
        return r0 != 0 && r1 != 0;
    }

    /// @inheritdoc ISwapVenue
    /// @dev The pool's marginal price (reserveOut / reserveIn) minus the fee, before price impact,
    ///      so SwapGuard's slippage limit also catches a trade that's too big for the pool.
    function quoteSpot(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256) {
        address pair = factory.getPair(tokenIn, tokenOut);
        if (pair == address(0)) revert NoPool(tokenIn, tokenOut);
        (uint112 r0, uint112 r1,) = ISaucerSwapV1Pair(pair).getReserves();
        (uint256 rIn, uint256 rOut) = ISaucerSwapV1Pair(pair).token0() == tokenIn ? (r0, r1) : (r1, r0);
        if (rIn == 0) revert NoPool(tokenIn, tokenOut);
        return amountIn * rOut / rIn * (10_000 - FEE_BPS) / 10_000;
    }

    /// @inheritdoc ISwapVenue
    function swapExactIn(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to)
        external
        returns (uint256 amountOut)
    {
        if (!hasPool(tokenIn, tokenOut)) revert NoPool(tokenIn, tokenOut);
        address[] memory path = new address[](2);
        path[0] = tokenIn;
        path[1] = tokenOut;
        IERC20(tokenIn).forceApprove(address(router), amountIn);
        uint256[] memory amounts = router.swapExactTokensForTokens(amountIn, minOut, path, to, block.timestamp);
        amountOut = amounts[1];
        if (amountOut < minOut) revert TooLittleReceived(amountOut, minOut);
    }
}
