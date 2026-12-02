// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Where SwapGuard trades. One adapter per DEX: Uniswap v4 on Sepolia, SaucerSwap on Hedera.
/// @dev    The caller sends `amountIn` of `tokenIn` to the venue first, then calls `swapExactIn` in the
///         same transaction. The venue pays `tokenOut` and any unused `tokenIn` back to `to`.
interface ISwapVenue {
    /// @notice True if the venue can trade this pair.
    function hasPool(address tokenIn, address tokenOut) external view returns (bool);

    /// @notice What `amountIn` is worth at the pool's current price, after the pool fee and
    ///         before price impact. SwapGuard uses it as the reference for its slippage limit.
    function quoteSpot(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256);

    /// @notice Sell exactly `amountIn` (already sent to the venue). Reverts below `minOut`.
    function swapExactIn(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to)
        external
        returns (uint256 amountOut);
}
