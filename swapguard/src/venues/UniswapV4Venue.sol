// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {IPoolManager} from "v4-core/src/interfaces/IPoolManager.sol";
import {IUnlockCallback} from "v4-core/src/interfaces/callback/IUnlockCallback.sol";
import {PoolKey} from "v4-core/src/types/PoolKey.sol";
import {PoolId} from "v4-core/src/types/PoolId.sol";
import {Currency} from "v4-core/src/types/Currency.sol";
import {BalanceDelta} from "v4-core/src/types/BalanceDelta.sol";
import {SwapParams} from "v4-core/src/types/PoolOperation.sol";
import {StateLibrary} from "v4-core/src/libraries/StateLibrary.sol";
import {TickMath} from "v4-core/src/libraries/TickMath.sol";
import {FullMath} from "v4-core/src/libraries/FullMath.sol";
import {ISwapVenue} from "../interfaces/ISwapVenue.sol";

/// @title UniswapV4Venue
/// @notice Lets SwapGuard trade on Uniswap v4: one registered pool per token pair, exact-input swaps
///         straight through the PoolManager (unlock → swap → settle → take).
/// @dev    ERC-20 pairs only (no native ETH). The owner registers which pool to use for each pair.
contract UniswapV4Venue is ISwapVenue, IUnlockCallback, Ownable {
    using SafeERC20 for IERC20;
    using StateLibrary for IPoolManager;

    uint256 private constant Q96 = 2 ** 96;
    uint256 private constant FEE_UNITS = 1_000_000; // v4 fees are in hundredths of a bip

    IPoolManager public immutable manager;
    mapping(bytes32 pair => PoolKey) private _pools;

    event PoolSet(address indexed token0, address indexed token1, PoolId id, uint24 fee, int24 tickSpacing);

    error NoPool(address tokenIn, address tokenOut);
    error NotManager();
    error NativeNotSupported();
    error TooLittleReceived(uint256 amountOut, uint256 minOut);

    constructor(IPoolManager manager_, address owner_) Ownable(owner_) {
        manager = manager_;
    }

    /// @notice Use `key` for trades between its two tokens. Replaces any earlier pool for the pair.
    function setPool(PoolKey calldata key) external onlyOwner {
        address t0 = Currency.unwrap(key.currency0);
        address t1 = Currency.unwrap(key.currency1);
        if (t0 == address(0)) revert NativeNotSupported();
        _pools[_pair(t0, t1)] = key;
        emit PoolSet(t0, t1, key.toId(), key.fee, key.tickSpacing);
    }

    function poolFor(address tokenA, address tokenB) external view returns (PoolKey memory) {
        return _pools[_pair(tokenA, tokenB)];
    }

    function hasPool(address tokenIn, address tokenOut) public view returns (bool) {
        PoolKey memory key = _pools[_pair(tokenIn, tokenOut)];
        if (key.tickSpacing == 0) return false;
        (uint160 sqrtPriceX96,,,) = manager.getSlot0(key.toId());
        return sqrtPriceX96 != 0;
    }

    /// @inheritdoc ISwapVenue
    function quoteSpot(address tokenIn, address tokenOut, uint256 amountIn) external view returns (uint256 out) {
        PoolKey memory key = _key(tokenIn, tokenOut);
        (uint160 sqrtPriceX96,,, uint24 lpFee) = manager.getSlot0(key.toId());
        if (sqrtPriceX96 == 0) revert NoPool(tokenIn, tokenOut);
        // price = token1 per token0 = (sqrtPriceX96 / 2^96)^2
        if (Currency.unwrap(key.currency0) == tokenIn) {
            out = FullMath.mulDiv(FullMath.mulDiv(amountIn, sqrtPriceX96, Q96), sqrtPriceX96, Q96);
        } else {
            out = FullMath.mulDiv(FullMath.mulDiv(amountIn, Q96, sqrtPriceX96), Q96, sqrtPriceX96);
        }
        out = out * (FEE_UNITS - lpFee) / FEE_UNITS;
    }

    /// @inheritdoc ISwapVenue
    function swapExactIn(address tokenIn, address tokenOut, uint256 amountIn, uint256 minOut, address to)
        external
        returns (uint256 amountOut)
    {
        PoolKey memory key = _key(tokenIn, tokenOut);
        bool zeroForOne = Currency.unwrap(key.currency0) == tokenIn;
        (uint256 paid, uint256 out) =
            abi.decode(manager.unlock(abi.encode(key, zeroForOne, amountIn, to)), (uint256, uint256));
        if (out < minOut) revert TooLittleReceived(out, minOut);
        // A pool that runs out of liquidity takes less than amountIn: send the rest back.
        if (paid < amountIn) IERC20(tokenIn).safeTransfer(to, amountIn - paid);
        return out;
    }

    function unlockCallback(bytes calldata data) external returns (bytes memory) {
        if (msg.sender != address(manager)) revert NotManager();
        (PoolKey memory key, bool zeroForOne, uint256 amountIn, address to) =
            abi.decode(data, (PoolKey, bool, uint256, address));

        BalanceDelta delta = manager.swap(
            key,
            SwapParams({
                zeroForOne: zeroForOne,
                amountSpecified: -int256(amountIn), // negative = exact input
                sqrtPriceLimitX96: zeroForOne ? TickMath.MIN_SQRT_PRICE + 1 : TickMath.MAX_SQRT_PRICE - 1
            }),
            ""
        );
        (int128 dIn, int128 dOut) = zeroForOne ? (delta.amount0(), delta.amount1()) : (delta.amount1(), delta.amount0());
        (Currency cIn, Currency cOut) = zeroForOne ? (key.currency0, key.currency1) : (key.currency1, key.currency0);
        uint256 paid = uint256(uint128(-dIn));
        uint256 out = uint256(uint128(dOut));

        manager.sync(cIn);
        IERC20(Currency.unwrap(cIn)).safeTransfer(address(manager), paid);
        manager.settle();
        manager.take(cOut, to, out);
        return abi.encode(paid, out);
    }

    function _key(address tokenIn, address tokenOut) private view returns (PoolKey memory key) {
        key = _pools[_pair(tokenIn, tokenOut)];
        if (key.tickSpacing == 0) revert NoPool(tokenIn, tokenOut);
    }

    function _pair(address a, address b) private pure returns (bytes32) {
        return a < b ? keccak256(abi.encode(a, b)) : keccak256(abi.encode(b, a));
    }
}
