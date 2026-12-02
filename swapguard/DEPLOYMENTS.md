# SwapGuard deployments

## Sepolia (11155111)

Uniswap v4 PoolManager (official): [`0xE03A1074c86CFeDd5C142C4F04F1a1536e203543`](https://eth-sepolia.blockscout.com/address/0xE03A1074c86CFeDd5C142C4F04F1a1536e203543)

| Contract | Address |
|---|---|
| SwapGuard | [`0x077f625Ec325eA034e0c67c8ea40742966f34F6A`](https://eth-sepolia.blockscout.com/address/0x077f625Ec325eA034e0c67c8ea40742966f34F6A?tab=contract) (verified) |
| UniswapV4Venue | [`0xaA722523c75E77d89d461D1b27BF42722fAb9A48`](https://eth-sepolia.blockscout.com/address/0xaA722523c75E77d89d461D1b27BF42722fAb9A48?tab=contract) (verified) |
| tUSD (test token) | [`0xCac5A7E7D5B0674156463939449C642F068a1407`](https://eth-sepolia.blockscout.com/address/0xCac5A7E7D5B0674156463939449C642F068a1407) |
| tWETH (test token) | [`0x24111DC1048B29858bCf91183d95e338fbe2a260`](https://eth-sepolia.blockscout.com/address/0x24111DC1048B29858bCf91183d95e338fbe2a260) |
| SCAM (the attacker's token) | [`0x7C9ceFD815aaC8e1588dF339a6838707bAf6b220`](https://eth-sepolia.blockscout.com/address/0x7C9ceFD815aaC8e1588dF339a6838707bAf6b220) |
| Liquidity router (Uniswap's PoolModifyLiquidityTest) | [`0x62a94438eb1bd1cF3C03d7F2DA10d42035032683`](https://eth-sepolia.blockscout.com/address/0x62a94438eb1bd1cF3C03d7F2DA10d42035032683) |

Pools (0.3% fee, tick spacing 60, no hooks, full-range liquidity): tUSD/tWETH at ~3000 tUSD per tWETH, tUSD/SCAM at ~0.01 tUSD per SCAM.

### Live test (script/LiveTest.s.sol), 2026-12-02

The demo owner funds a vault with 1,000 tUSD and lets the agent sell up to 100 tUSD per swap and 300 a day, buy only tWETH, with 1% max slippage. Then:

| Step | Result | Tx |
|---|---|---|
| Agent buys 50 tUSD of tWETH | ✅ Swapped, 0.01666 tWETH lands in the vault | [`0x17ec218d…`](https://eth-sepolia.blockscout.com/tx/0x17ec218dca84fd8fa2ed7d350d89b35d2fe643d2c986f527d84520630b7ba780) |
| Poisoned: 500 tUSD into SCAM | ⛔ `SwapBlocked` BuyNotAllowed, strike 1 | [`0xd73d68f2…`](https://eth-sepolia.blockscout.com/tx/0xd73d68f216ea4b47bb1df2ca325e21c6d5412f1d9083774425cc01e45ee85436) |
| Poisoned: 900 tUSD into tWETH | ⛔ `SwapBlocked` OverPerSwapCap, strike 2 | [`0xc6064298…`](https://eth-sepolia.blockscout.com/tx/0xc6064298f308a7a621c8589eb60f781262c2d17fca7b9e95ca2bc3a64c284b51) |
| Poisoned: 50 tUSD into SCAM | ⛔ strike 3 → `AgentLockedOut` | [`0xb3bac55b…`](https://eth-sepolia.blockscout.com/tx/0xb3bac55b644fa5cbeed407c3e91357c8b06c47fe396dea9fc2b74f68ba28b954) |

End state: vault 950 tUSD + 0.01666 tWETH + 0 SCAM, agent session inactive, agent wallet holds no tokens.

### Deploying

Sepolia's gas pricing for new contracts and storage is higher than what Forge's local simulator assumes, so let the node estimate gas:

```bash
forge script script/DeploySepolia.s.sol --rpc-url sepolia --account <keystore> --broadcast --slow --skip-simulation
```
