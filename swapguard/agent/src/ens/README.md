# Agent names on ENSv2 (Sepolia)

Every agent in the SwapGuard demo has its own ENSv2 name under the owner's name `jayces.eth`, with its own resolver and its own permissions. The agents find and check each other through these names. Nothing about another agent is hard-coded.

**Live demo:** https://swapguard-live.vercel.app. It starts from `trader.jayces.eth` alone and follows the records to the ERC-8004 identity, the EAC roles, the SwapGuard vault on Hedera and the HCS decision log. Change the names with `?trader=…&news=…`.

| Name | Points to | Records |
|---|---|---|
| `trader.jayces.eth` | the trading agent `0x27b3E7C83844A4C9773F5c508cfa297385b3537E` (ETH + Hedera EVM coin type 2147483944) | `agent-context` (ENSIP-26), `agent-registration[<ERC-7930 Sepolia ERC-8004>][11514]` (ENSIP-25), `swapguard:policy` (live limits from SwapGuard on Hedera), `agent-status`, `url` |
| `news.jayces.eth` | the x402 news seller (Hedera `0.0.11597715`) | `agent-context`, `agent-endpoint[web]` (ENSIP-26), `payment-preference` (ENSIP-31 data record: native HBAR on Hedera testnet) |

## How ENSv2 is used

- **Subname registry with Enhanced Access Control.** `jayces.eth` uses a `UserRegistry` proxy (`0xfFd896cC52025Dce795b5389f16C02bA8a9760C2`). The human owner of the name holds every role. The SwapGuard owner key holds only `REGISTRAR | RENEW | UNREGISTER | SET_RESOLVER`, so it can issue and expire agent names but never take the parent name. Setting this up took one transaction from the name's owner (`setSubregistry`).
- **One resolver per agent.** Each name has its own `PermissionedResolver` proxy. The SwapGuard owner key writes the records. The agent holds exactly one permission, `setText` scoped to the key `agent-status` (`grantSetterRoles`), so it can report its own status but can't rewrite its limits, addresses or identity link. `pnpm ens:check` simulates the agent trying to rewrite `swapguard:policy` and expects `EACUnauthorizedAccountRoles`.
- **The name lives as long as the session.** `trader.jayces.eth` expires when the agent's SwapGuard session does. Re-granting renews it (`pnpm ens:publish`).
- **Identity.** The agent registered itself in the ERC-8004 IdentityRegistry on Sepolia. Its ENS name links to that registration under ENSIP-25, and the registration names `trader.jayces.eth`.

## How the agents use it

- The trader starts by resolving its own name and refuses to run if `trader.jayces.eth` doesn't point to its key.
- It finds the news feed through `news.jayces.eth` → `agent-endpoint[web]`.
- **Anti-phishing:** before signing an x402 payment, it resolves `news.jayces.eth`'s Hedera address and payment preference. It pays only that account, in a currency the name accepts. A look-alike feed asking to be paid elsewhere is refused (`pnpm x402:selftest`).
- After each run, the agent writes its live state to `agent-status`: `active · N strikes`, or `locked out or revoked` after SwapGuard locks it out.

## Commands

```bash
pnpm ens:setup     # once: deploy the subname registry, print the owner's setSubregistry tx
pnpm ens:publish   # issue/renew names, write records from live chain state, grant agent-status
pnpm ens:check     # free: resolution, ENSIP-25 link, EAC denial, ENSIP-31 preference
```

ENSv2 addresses come from the [Sepolia deployments page](https://docs.ens.domains/learn/deployments) (`src/ens/config.ts`). ABIs are verified sources from Sepolia Blockscout.
