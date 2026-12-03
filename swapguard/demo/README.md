# SwapGuard live

Public demo page: https://swapguard-live.vercel.app

A static page that is given two ENS names (`?trader=trader.jayces.eth&news=news.jayces.eth` by default) and reads everything else live in the browser:

- **ENSv2 on Sepolia** (Universal Resolver): addresses (ETH and Hedera coin type), `agent-context`, `agent-endpoint[web]`, `agent-status`, `swapguard:policy`, the ENSIP-25 link and the ENSIP-31 `payment-preference` data record.
- **ERC-8004**: `ownerOf(agentId)` for the id named in the policy record.
- **Enhanced Access Control**: `hasRoles` on the trader's resolver, proving the agent may set only its own `agent-status` text and nothing at the root.
- **Hedera testnet** (hashio): session, strikes, tripwire, balances and limits from the SwapGuard contract the policy names.
- **HCS** (mirror node): the decision log topic the policy names, refreshed every 20 seconds.

No keys, no backend.

```bash
pnpm build     # dist/
pnpm dev       # http://localhost:5180
pnpm deploy    # Vercel project swapguard-live
```
