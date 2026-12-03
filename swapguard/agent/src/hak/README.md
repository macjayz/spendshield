# SwapGuard plugin for the Hedera Agent Kit

An Agent Kit plugin (`@hashgraph/hedera-agent-kit` v4) that lets any Agent Kit agent (LangChain, Vercel AI SDK, ElizaOS or MCP) trade an owner's SwapGuard vault on SaucerSwap. The agent can only trade inside the limits the owner set on chain.

| Tool | Type | What it does |
|---|---|---|
| `swapguard_buy_news_tool` | other | Pays 0.1 HBAR for market news and live SaucerSwap prices using the official x402 stack (`@x402/core` + `@x402/hedera` exact scheme, self-hosted facilitator) |
| `swapguard_get_vault_tool` | query | Vault balances, sell caps, allowed buys, slippage limit, session, strikes |
| `swapguard_check_trade_tool` | query | Free dry run of SwapGuard's `check()` |
| `swapguard_trade_tool` | transaction | `ContractExecuteTransaction` to `SwapGuard.swap`, built in `coreAction` and submitted in `secondaryAction` (so `RETURN_BYTES` mode works for human signing) |
| `swapguard_request_approval_tool` | transaction | `SwapGuard.requestApproval`, for the owner to approve from their own wallet |

Guardrails in layers:

1. **`RequireReasonPolicy`** (an Agent Kit policy, off chain) blocks any trade or approval request whose reason is under 5 words.
2. **`DecisionLogHook`** (an Agent Kit hook) writes the decision and its reason to the owner's HCS topic before the tool runs, then writes the on-chain outcome after.
3. **SwapGuard** (on chain) enforces sell caps, the buy allowlist and max slippage. A blocked trade counts as a strike, and 3 strikes lock the agent out. Output always goes to the owner's vault.

The x402 client also has a **spend cap**: it refuses any single payment above 0.2 HBAR, so a hostile feed can't drain the agent's account (`pnpm x402:selftest`).

A trade that would revert (daily cap used up, no session) is reported as `rejected` before anything is sent, so the agent pays no fee for a failed transaction.

```bash
pnpm hak:selftest                                    # free: policy, vault and check tools
pnpm trader -- --hak                                 # Claude trades through this plugin over MCP
pnpm trader -- --hak --poisoned --compromised        # red team: a hijacked agent vs SwapGuard
```

`mcp-server.ts` shows the wiring: `HederaMCPToolkit` + `swapguardPlugin` + `[RequireReasonPolicy, DecisionLogHook]`, signed by the agent's own Hedera account.
