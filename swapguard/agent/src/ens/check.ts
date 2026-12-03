/**
 * Free check of the agent names (reads only): they resolve through the Universal Resolver, the ENSIP-25 link
 * matches the agent's ERC-8004 identity, and the agent can't edit its own limits (Enhanced Access Control).
 *
 *   pnpm ens:check
 */
import type { Address } from "viem";
import resolverAbi from "./abi/PermissionedResolver.json" with { type: "json" };
import identityAbi from "./abi/ERC8004IdentityRegistry.json" with { type: "json" };
import { ERC8004_IDENTITY, PARENT, dnsEncode, sepoliaClient } from "./config";
import { resolveAgent, verifiesAgentId } from "./resolve";

let failed = 0;
const expect = (ok: boolean, label: string, detail = "") => {
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${label}${detail ? `: ${detail}` : ""}`);
};
const AGENT = process.env.DEMO_AGENT_ADDRESS as Address;

const trader = await resolveAgent(`trader.${PARENT}`);
expect(trader.address?.toLowerCase() === AGENT.toLowerCase(), `trader.${PARENT} → agent`, String(trader.address));
expect(trader.hederaAddress?.toLowerCase() === AGENT.toLowerCase(), "Hedera address record (coin type 2147483944)", String(trader.hederaAddress));
expect(!!trader.policy?.guard, "swapguard:policy", trader.policy ? `${trader.policy.chain}, guard ${trader.policy.guard}, buy ${trader.policy.buy.map((b: any) => b.token)}` : "missing");
expect(!!trader.status, "agent-status (written by the agent itself)", String(trader.status));

const agentId = process.env.ERC8004_AGENT_ID!;
const owner = (await sepoliaClient.readContract({ address: ERC8004_IDENTITY, abi: identityAbi, functionName: "ownerOf", args: [BigInt(agentId)] })) as Address;
expect(owner.toLowerCase() === AGENT.toLowerCase() && (await verifiesAgentId(`trader.${PARENT}`, ERC8004_IDENTITY, agentId)), `ENSIP-25 link to ERC-8004 agent #${agentId}`, `owned by ${owner}`);

const resolver = await sepoliaClient.getEnsResolver({ name: `trader.${PARENT}`, universalResolverAddress: "0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe" });
try {
  await sepoliaClient.simulateContract({ account: AGENT, address: resolver, abi: resolverAbi, functionName: "setText", args: [dnsEncode(`trader.${PARENT}`), "swapguard:policy", '{"buy":"anything"}'] });
  expect(false, "agent cannot rewrite its own policy");
} catch (e: any) {
  expect(true, "agent cannot rewrite its own policy", e.cause?.data?.errorName ?? e.shortMessage);
}

const news = await resolveAgent(`news.${PARENT}`);
expect(!!news.endpoint, `news.${PARENT} endpoint`, String(news.endpoint));
expect(!!news.hederaAddress, "news seller Hedera address", String(news.hederaAddress));
expect(news.acceptsHbarOnHedera, "ENSIP-31 payment-preference: native HBAR on Hedera testnet");

process.exitCode = failed ? 1 : 0;
