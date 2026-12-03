# Uniswap developer feedback

From building **SwapGuard** at ETHGlobal Agentic Markets (Dec 2–6, 2026). SwapGuard is a vault where an AI agent may swap its owner's tokens on Uniswap v4, but only inside limits enforced on chain: which tokens, how much per swap and per day, and the worst price it may accept. The swap output always lands back in the owner's vault.

What we used: `v4-core` (PoolManager, `unlock` callback, `StateLibrary`, `TickMath`, `FullMath`), the official Sepolia PoolManager `0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`, and the `Deployers` test helper. No hooks, no periphery. The integration is in [`swapguard/src/venues/UniswapV4Venue.sol`](swapguard/src/venues/UniswapV4Venue.sol). The README in [`swapguard/`](swapguard/README.md) lists the exact lines.

## What worked well

- **`Deployers` made testing painless.** `deployFreshManagerAndRouters()` plus `initPool` gave us a real PoolManager with real pools inside Foundry tests. All 20 tests, including two fuzz tests on the spending caps, run against actual v4 swaps rather than a mock. This was the best part of the experience.
- **The singleton is a good fit for a guard contract.** Every pool lives behind one address, so our venue only has to trust one contract, and an owner registers a pool for a pair with one `PoolKey`.
- **Hookless pools are simple.** For a plain swap, `IHooks(address(0))` with a standard fee and tick spacing just works.
- **The deployments page had the Sepolia addresses we needed,** and the PoolManager there behaved exactly like the one in our tests.

## What slowed us down

1. **Testnet pools are empty, so we had to build our own market.** The tokens and pools on Sepolia had little or no liquidity, so we deployed test tokens, initialized two pools and added full-range liquidity ourselves. The only way to add liquidity without pulling in `v4-periphery` and Permit2 was `PoolModifyLiquidityTest`, which lives under `src/test/` and is described as a test contract. A short, supported "add liquidity to a hookless pool on testnet" recipe (or a few seeded testnet pools with known tokens) would save every hackathon team an hour.

2. **Swapping from another contract means learning the flash accounting flow from source.** Most docs and examples swap through the Universal Router from a wallet. A contract that must swap on chain, keep custody, and check the result in the same transaction needs `unlock` → `unlockCallback` → `swap` → `sync` → transfer → `settle` → `take`. We got it right by reading `PoolSwapTest`. Things that weren't obvious from the docs:
   - `sync(currency)` has to be called **before** the ERC-20 transfer to the PoolManager, then `settle()`.
   - The sign convention: `amountSpecified` negative means exact input, and the input delta comes back negative.
   - With a price limit, an exact input swap can take **less** than `amountIn` if the pool runs out of liquidity, so the caller must refund the rest ([our handling](swapguard/src/venues/UniswapV4Venue.sol#L88-L89)).

   A one-page "swap from your own contract" guide with these three points would have saved real time.

3. **No view-safe quote.** We need a price inside `view` functions (to show the agent its minimum output before it signs) and inside the guard's slippage check. The v4 Quoter is not `view`, since it simulates and reverts, so it can't be used there. We computed spot price from `sqrtPriceX96` via `StateLibrary.getSlot0`, minus the LP fee ([lines 65–76](swapguard/src/venues/UniswapV4Venue.sol#L65-L76)). That ignores price impact, so the guard pairs it with the actual output check after the swap. A documented view helper for "spot out for amountIn, fee included" would help guard and risk contracts.

4. **Import paths moved between versions.** Many examples online still use `IPoolManager.SwapParams`. In the v4-core we pulled, `SwapParams` and `ModifyLiquidityParams` are in `src/types/PoolOperation.sol`. Easy to fix once found, but it cost a few failed compiles.

5. **Tick math for setting an initial price.** To start a pool at "1 tWETH = 3000 tUSD" we had to work out which token is `currency0` (address order), convert the price to a tick (80040), and flip the sign when the base token sorts second. A helper or a docs snippet like "initialize a pool at price P of token A in token B" would remove the most error-prone step in setting up a test market.

6. **Not Uniswap's fault, but you'll see it in hackathons:** v4-core needs `evm_version = "cancun"` (transient storage). On Sepolia, Forge's local gas estimates for contract deploys came out too low after the Pectra gas changes, and our first deploy ran out of gas. `--skip-simulation` (letting the node estimate) fixed it. A note in the v4 deploy docs would help.

## What we would like next

- A small set of permanent, funded testnet pools with faucet tokens, listed next to the PoolManager address.
- An official "custodial swap from a contract" example: a vault that swaps its own balance through `unlock` and checks a minimum output.
- A view-safe spot quote helper in `StateLibrary` or a lens contract.
- Guidance on agent use cases: limits, allowlists and slippage checks are exactly what AI trading agents need, and a hook or reference vault for "agent may trade only inside these rules" would be a natural Uniswap primitive.

## Where to verify

- Venue: [`0xaA722523c75E77d89d461D1b27BF42722fAb9A48`](https://eth-sepolia.blockscout.com/address/0xaA722523c75E77d89d461D1b27BF42722fAb9A48?tab=contract) (verified)
- SwapGuard: [`0x077f625Ec325eA034e0c67c8ea40742966f34F6A`](https://eth-sepolia.blockscout.com/address/0x077f625Ec325eA034e0c67c8ea40742966f34F6A?tab=contract) (verified)
- Live test transactions (one allowed swap, three blocked, lockout): [`swapguard/DEPLOYMENTS.md`](swapguard/DEPLOYMENTS.md#sepolia-11155111)
