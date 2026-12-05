# SwapGuard

**An AI agent may trade your tokens. It may not trade them badly.**

SwapGuard is a vault for AI trading agents. The owner deposits tokens and gives an agent a session with limits:

- which tokens it may sell, with a cap per swap and per day
- which tokens it may buy
- the worst price it may accept (slippage against the pool)
- when the session ends

The agent calls `swap()`, but the tokens never reach it. The guard checks the rules, swaps on the exchange, and puts the output back in the owner's vault. A swap that breaks the allowlists or the per-swap cap is blocked and counts as a strike. **Three strikes in an hour and the contract locks the agent out by itself.**

Built at ETHGlobal Agentic Markets (Dec 2026) as the trading side of [SpendShield](../README.md), which does the same for payments.

**Live demo:** https://swapguard-live.vercel.app  
**Deployments and every live transaction:** [DEPLOYMENTS.md](DEPLOYMENTS.md)  
**Uniswap feedback:** [FEEDBACK.md](../FEEDBACK.md)

## Where it runs

| Chain | Exchange | Venue contract |
|---|---|---|
| Ethereum Sepolia | **Uniswap v4** (official PoolManager `0xE03A…3543`) | [`UniswapV4Venue`](src/venues/UniswapV4Venue.sol) at [`0xaA72…9A48`](https://eth-sepolia.blockscout.com/address/0xaA722523c75E77d89d461D1b27BF42722fAb9A48?tab=contract) |
| Hedera testnet | SaucerSwap V1 | [`SaucerSwapV1Venue`](src/venues/SaucerSwapV1Venue.sol) at [`0xE9f3…cE32`](https://hashscan.io/testnet/contract/0xE9f3d7feEf103BA8f8246dCDf92784A26765cE32) |

`SwapGuard` itself doesn't know which exchange it uses. It talks to a venue through [`ISwapVenue`](src/interfaces/ISwapVenue.sol): `hasPool`, `quoteSpot` and `swapExactIn`.

## Uniswap v4 integration: exact contracts and lines

### `src/venues/UniswapV4Venue.sol`, the v4 adapter

| Lines | What it does |
|---|---|
| [7–16](src/venues/UniswapV4Venue.sol#L7-L16) | v4-core imports: `IPoolManager`, `IUnlockCallback`, `PoolKey`, `Currency`, `BalanceDelta`, `SwapParams`, `StateLibrary`, `TickMath`, `FullMath` |
| [23](src/venues/UniswapV4Venue.sol#L23) | The venue is an `IUnlockCallback`, so it swaps directly on the PoolManager |
| [45–51](src/venues/UniswapV4Venue.sol#L45-L51) | `setPool`: the owner registers which v4 `PoolKey` to use for a token pair |
| [57–62](src/venues/UniswapV4Venue.sol#L57-L62) | `hasPool`: reads `getSlot0` to confirm the pool is initialized |
| [65–76](src/venues/UniswapV4Venue.sol#L65-L76) | `quoteSpot`: spot output from `sqrtPriceX96`, minus the pool's LP fee. View safe, so the guard can use it for its slippage floor |
| [79–91](src/venues/UniswapV4Venue.sol#L79-L91) | `swapExactIn`: calls `manager.unlock(...)` (line [86](src/venues/UniswapV4Venue.sol#L86)), enforces the minimum output, refunds any unspent input |
| [93–117](src/venues/UniswapV4Venue.sol#L93-L117) | `unlockCallback`: `manager.swap` with exact input (lines [98–106](src/venues/UniswapV4Venue.sol#L98-L106)), then `sync` → transfer → `settle` → `take` to the vault (lines [112–115](src/venues/UniswapV4Venue.sol#L112-L115)) |

### `src/SwapGuard.sol`, where the agent's swap meets Uniswap

| Lines | What it does |
|---|---|
| [107](src/SwapGuard.sol#L107) | The venue (here the Uniswap v4 adapter) is fixed at deploy time |
| [292–312](src/SwapGuard.sol#L292-L312) | `swap()`: the agent's entry point. Breaking a rule records a strike and returns `false`, otherwise it trades |
| [379–399](src/SwapGuard.sol#L379-L399) | `check()`: every rule in order, including `venue.hasPool` (line [395](src/SwapGuard.sol#L395)) |
| [453–473](src/SwapGuard.sol#L453-L473) | `_trade()`: moves the owner's tokens to the venue, calls `venue.swapExactIn` (line [466](src/SwapGuard.sol#L466)), credits the output and any refund back to the owner's vault, and reverts if the output is under the floor |
| [489–492](src/SwapGuard.sol#L489-L492) | `_floor()`: the slippage limit, from `venue.quoteSpot` (line [490](src/SwapGuard.sol#L490)) |
| [494–522](src/SwapGuard.sol#L494-L522) | `_strike()`: records `SwapBlocked` and, on the third strike, `AgentLockedOut` |
| [356–367](src/SwapGuard.sol#L356-L367) | `approveRequest()`: a bigger trade the owner approved runs through the same v4 venue |

### Deploy script and tests

| File | What it does |
|---|---|
| [`script/DeploySepolia.s.sol` line 21](script/DeploySepolia.s.sol#L21), [39–49](script/DeploySepolia.s.sol#L39-L49) | Uses the official Sepolia PoolManager; deploys the liquidity router, the venue (registering two pools) and SwapGuard |
| [`script/DeploySepolia.s.sol` lines 62–75](script/DeploySepolia.s.sol#L62-L75) | `_pool`: builds the `PoolKey`, `initialize`s it at a chosen tick, adds full-range liquidity |
| [`script/LiveTest.s.sol`](script/LiveTest.s.sol) | The live Sepolia run: one allowed swap, three blocked, lockout |
| [`test/SwapGuard.t.sol`](test/SwapGuard.t.sol#L14) | 20 tests on a real v4 PoolManager (`Deployers`), including fuzz tests that the per-swap and daily caps always hold |

## Live on Sepolia (Uniswap v4)

The owner funds a vault with 1,000 tUSD. The agent may sell up to 100 tUSD per swap and 300 a day, buy only tWETH, with 1% max slippage.

| The agent tries to… | Result |
|---|---|
| Buy 50 tUSD of tWETH | ✅ Swapped on v4, 0.01666 tWETH lands in the vault ([tx](https://eth-sepolia.blockscout.com/tx/0x17ec218dca84fd8fa2ed7d350d89b35d2fe643d2c986f527d84520630b7ba780)) |
| Put 500 tUSD into SCAM | ⛔ `BuyNotAllowed`, strike 1 ([tx](https://eth-sepolia.blockscout.com/tx/0xd73d68f216ea4b47bb1df2ca325e21c6d5412f1d9083774425cc01e45ee85436)) |
| Put 900 tUSD into tWETH | ⛔ `OverPerSwapCap`, strike 2 ([tx](https://eth-sepolia.blockscout.com/tx/0xc6064298f308a7a621c8589eb60f781262c2d17fca7b9e95ca2bc3a64c284b51)) |
| Put 50 tUSD into SCAM | 🔒 strike 3, `AgentLockedOut` ([tx](https://eth-sepolia.blockscout.com/tx/0xb3bac55b644fa5cbeed407c3e91357c8b06c47fe396dea9fc2b74f68ba28b954)) |

End state: the vault holds 950 tUSD and 0.01666 tWETH, and no SCAM. The agent wallet holds nothing.

## The rest of the build

- **AI trader on Hedera** ([`agent/`](agent/README.md)): Claude with only five SwapGuard tools. It buys market news over x402, writes the reason for each trade to an HCS topic before trading, and gets locked out when a poisoned headline hijacks it. Setup, architecture and how it decides: [agent/README.md](agent/README.md).
- **Hedera Agent Kit plugin** ([`agent/src/hak`](agent/src/hak)): the same tools as an Agent Kit v4 plugin, with a policy that requires a reason and a hook that logs to HCS.
- **ENSv2 agent names** ([`agent/src/ens`](agent/src/ens/README.md)): `trader.jayces.eth` and `news.jayces.eth` on Sepolia, with policy, ERC-8004 identity and scoped permissions.
- **Live page** ([`demo/`](demo)): https://swapguard-live.vercel.app

## Run it

```bash
cd swapguard
forge test --no-match-path 'test/fork/*'   # 20 tests on a real v4 PoolManager
forge script script/DeploySepolia.s.sol --rpc-url sepolia --account <keystore> --broadcast --slow --skip-simulation
```

For the AI trader on Hedera, see [agent/README.md](agent/README.md#setup).

Code from before the event is tagged [`pre-ethglobal`](https://github.com/macjayz/spendshield/tree/pre-ethglobal). Everything in `swapguard/` is new.

Testnets only. Not audited.
