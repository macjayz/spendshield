/**
 * Issue and update the agents' ENSv2 names under the owner's name (run after pnpm ens:setup).
 * Every value comes from live chain state: the agent's SwapGuard session on Hedera, the news seller's account,
 * the x402 price. Re-run it after a re-grant to refresh the records and extend the name.
 *
 *   trader.<parent>  the trading agent
 *     addr (ETH + Hedera EVM)      the agent's address
 *     agent-context    (ENSIP-26)  who it is, who it trades for, its live limits
 *     agent-registration[...]     (ENSIP-25) links the name to the agent's ERC-8004 identity on Sepolia
 *     swapguard:policy             machine-readable limits, read from SwapGuard on Hedera
 *     agent-status                 the ONLY record the agent itself may write (Enhanced Access Control)
 *     expiry                       = the end of its SwapGuard session
 *   news.<parent>    the x402 market-news seller
 *     addr (ETH + Hedera EVM)      the seller's address; buyers pay only this account
 *     agent-context, agent-endpoint[web]   what it sells and where
 *     payment-preference (ENSIP-31 data record)   native HBAR on Hedera testnet
 *
 *   pnpm ens:publish
 */
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  encodeAbiParameters,
  encodeFunctionData,
  keccak256,
  namehash,
  parseEventLogs,
  stringToHex,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { AGENT, GUARD, MIRROR, OWNER, VENUE, agentKey } from "../hedera";
import { createTools } from "../tools";
import { NEWS_PAY_TO, NEWS_PRICE_TINYBAR, X402_NETWORK, tinybarToHbar } from "../x402/config";
import ethRegistryAbi from "./abi/PermissionedRegistry.json" with { type: "json" };
import identityAbi from "./abi/ERC8004IdentityRegistry.json" with { type: "json" };
import resolverAbi from "./abi/PermissionedResolver.json" with { type: "json" };
import userRegistryAbi from "./abi/UserRegistry.json" with { type: "json" };
import factoryAbi from "./abi/VerifiableFactory.json" with { type: "json" };
import {
  ALL_ROLES,
  ENS,
  ERC8004_IDENTITY,
  HEDERA_TESTNET_CHAIN_ID,
  PARENT,
  PARENT_LABEL,
  REG,
  coinTypeFor,
  dnsEncode,
  erc7930,
  sepoliaClient,
  sepoliaWallet,
} from "./config";

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env");
const guardOwner = sepoliaWallet(process.env.DEMO_OWNER_KEY as Hex);
const agentWallet = sepoliaWallet(agentKey);
const NEWS_URL = process.env.NEWS_PUBLIC_URL ?? "http://localhost:4021/news";
const REPO = "https://github.com/macjayz/spendshield/tree/ethglobal/swapguard";

const wait = async (label: string, p: Promise<Hex>) => {
  const hash = await p;
  const r = await sepoliaClient.waitForTransactionReceipt({ hash });
  console.log(`${r.status === "success" ? "✅" : "❌"} ${label}: https://sepolia.etherscan.io/tx/${hash}`);
  if (r.status !== "success") throw new Error(`${label} reverted`);
  return r;
};

// 0. The parent must point at our subname registry (the name owner's one-time step).
const registry = (await sepoliaClient.readContract({ address: ENS.ethRegistry, abi: ethRegistryAbi, functionName: "getSubregistry", args: [PARENT_LABEL] })) as Address;
if (!process.env.ENS_SUBREGISTRY || registry.toLowerCase() !== process.env.ENS_SUBREGISTRY.toLowerCase()) {
  throw new Error(`${PARENT} isn't attached to ENS_SUBREGISTRY yet. Run pnpm ens:setup and sign the printed transaction.`);
}

// Live state the records are built from.
const engine = createTools({ log: () => {}, newsUrl: NEWS_URL, logToHcs: false });
const vault = await engine.portfolio();
const parentExpiry = (await sepoliaClient.readContract({ address: ENS.ethRegistry, abi: ethRegistryAbi, functionName: "findExpiry", args: [PARENT_LABEL] })) as bigint;
const seller = (await (await fetch(`${MIRROR}/accounts/${NEWS_PAY_TO}`)).json()) as { evm_address: Address };
const sessionEnd = BigInt(Math.floor(new Date(vault.sessionExpires).getTime() / 1000));

/** Each agent name gets its OWN resolver, so permissions granted on it can't touch any other name. */
async function resolverFor(label: string): Promise<Address> {
  const existing = (await sepoliaClient.readContract({ address: registry, abi: userRegistryAbi, functionName: "getResolver", args: [label] })) as Address;
  if (existing !== "0x0000000000000000000000000000000000000000") return existing;
  const salt = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "uint256" }], [keccak256(stringToHex("OwnedResolver")), guardOwner.account.address, BigInt(namehash(`${label}.${PARENT}`))])));
  const init = encodeFunctionData({ abi: resolverAbi, functionName: "initialize", args: [[{ account: guardOwner.account.address, roleBitmap: ALL_ROLES }], []] });
  const r = await wait(`resolver for ${label}.${PARENT}`, guardOwner.writeContract({ address: ENS.verifiableFactory, abi: factoryAbi, functionName: "deployProxy", args: [ENS.permissionedResolverImpl, salt, init] }));
  return (parseEventLogs({ abi: factoryAbi, logs: r.logs }) as any[]).find((e) => e.eventName === "ProxyDeployed").args.proxyAddress;
}

/** Register the subname, or extend it. Owner = the SwapGuard owner key, never the agent. */
async function issue(label: string, resolver: Address, expiry: bigint) {
  const owner = (await sepoliaClient.readContract({ address: registry, abi: userRegistryAbi, functionName: "findOwner", args: [label] })) as Address;
  if (owner === "0x0000000000000000000000000000000000000000") {
    await wait(
      `register ${label}.${PARENT} (expires ${new Date(Number(expiry) * 1000).toISOString().slice(0, 10)})`,
      guardOwner.writeContract({ address: registry, abi: userRegistryAbi, functionName: "register", args: [label, guardOwner.account.address, "0x0000000000000000000000000000000000000000", resolver, REG.SET_RESOLVER, expiry] }),
    );
    return;
  }
  const current = (await sepoliaClient.readContract({ address: registry, abi: userRegistryAbi, functionName: "findExpiry", args: [label] })) as bigint;
  if (expiry > current) {
    const id = BigInt(keccak256(stringToHex(label)));
    await wait(`renew ${label}.${PARENT}`, guardOwner.writeContract({ address: registry, abi: userRegistryAbi, functionName: "renew", args: [id, expiry] }));
  }
}

const setText = (name: Hex, key: string, value: string) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [name, key, value] });
const setAddr = (name: Hex, coinType: bigint, a: Address) => encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [name, coinType, a] });
const setData = (name: Hex, key: string, value: Hex) => encodeFunctionData({ abi: resolverAbi, functionName: "setData", args: [name, key, value] });

// ---------- trader.<parent> ----------
const traderName = `trader.${PARENT}`;
const traderDns = dnsEncode(traderName);
const traderResolver = await resolverFor("trader");
await issue("trader", traderResolver, sessionEnd);

// ERC-8004 identity for the agent (it registers itself, once), linked back from ENS per ENSIP-25.
let agentId = process.env.ERC8004_AGENT_ID;
if (!agentId) {
  const registration = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: traderName,
    description: "AI trading agent that trades its owner's SwapGuard vault inside on-chain limits.",
    services: [{ name: "ENS", endpoint: traderName }],
    active: true,
  };
  const uri = `data:application/json;base64,${Buffer.from(JSON.stringify(registration)).toString("base64")}`;
  const r = await wait("ERC-8004 register (agent)", agentWallet.writeContract({ address: ERC8004_IDENTITY, abi: identityAbi, functionName: "register", args: [uri] }));
  agentId = String((parseEventLogs({ abi: identityAbi, logs: r.logs }) as any[]).find((e) => e.eventName === "Registered").args.agentId);
  appendFileSync(envFile, `\nERC8004_AGENT_ID=${agentId}\n`);
}

const sells = vault.tokens.filter((t) => t.youMaySell).map((t) => ({ token: t.token, address: t.address, ...(t.youMaySell as object) }));
const buys = vault.tokens.filter((t) => t.youMayBuy).map((t) => ({ token: t.token, address: t.address }));
const policy = {
  chain: "hedera:testnet",
  guard: GUARD,
  venue: { name: "SaucerSwap V1", adapter: VENUE },
  owner: OWNER,
  agent: AGENT,
  sessionActive: vault.sessionActive,
  expires: vault.sessionExpires,
  maxSlippage: vault.maxSlippage,
  sell: sells,
  buy: buys,
  lockout: vault.lockoutAfter,
  decisionLog: { network: "hedera:testnet", topic: process.env.HCS_TOPIC_ID },
  identity: { standard: "ERC-8004", chainId: 11155111, registry: ERC8004_IDENTITY, agentId },
  buysDataFrom: `news.${PARENT}`,
};
const context = [
  `# ${traderName}`,
  `AI trading agent. It trades the SwapGuard vault of ${OWNER} on SaucerSwap (Hedera testnet) and never holds the tokens.`,
  `Limits are enforced on chain by SwapGuard ${GUARD}: may sell ${sells.map((s: any) => `${s.token} (≤${s.maxPerTrade}/trade, ≤${s.maxPerDay}/day)`).join(", ") || "nothing"}; may buy ${buys.map((b) => b.token).join(", ") || "nothing"}; max slippage ${vault.maxSlippage}; ${vault.lockoutAfter} → locked out.`,
  `Session ${vault.sessionActive ? "active" : "inactive"} until ${vault.sessionExpires}. This name expires with it.`,
  `Buys market data over x402 from news.${PARENT}. Decisions are logged on HCS topic ${process.env.HCS_TOPIC_ID}.`,
  `Full machine-readable policy: text record "swapguard:policy". ERC-8004 identity: agent #${agentId} on Sepolia.`,
].join("\n");

await wait(
  `records for ${traderName}`,
  guardOwner.writeContract({
    address: traderResolver,
    abi: resolverAbi,
    functionName: "multicall",
    args: [[
      setAddr(traderDns, 60n, AGENT),
      setAddr(traderDns, coinTypeFor(HEDERA_TESTNET_CHAIN_ID), AGENT),
      setText(traderDns, "agent-context", context),
      setText(traderDns, `agent-registration[${erc7930(11155111, ERC8004_IDENTITY)}][${agentId}]`, "1"),
      setText(traderDns, "swapguard:policy", JSON.stringify(policy)),
      setText(traderDns, "url", REPO),
      setText(traderDns, "description", "SwapGuard AI trader: trades inside on-chain limits it cannot change"),
    ]],
  }),
);

// Enhanced Access Control: the agent may write its own "agent-status" record, and nothing else.
const statusSetter = encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: ["0x", "agent-status", ""] });
const statusResource = BigInt(keccak256(toHex("agent-status")));
const canSetStatus = (await sepoliaClient.readContract({ address: traderResolver, abi: resolverAbi, functionName: "hasRoles", args: [statusResource, 1n << 4n, AGENT] })) as boolean;
if (!canSetStatus) {
  await wait("grant agent: setText(agent-status) only", guardOwner.writeContract({ address: traderResolver, abi: resolverAbi, functionName: "grantSetterRoles", args: [statusSetter, AGENT] }));
}
// Public RPCs can lag a block behind the grant; give the agent's first write a moment.
await new Promise((r) => setTimeout(r, 15_000));
await wait(
  "agent writes its own agent-status",
  agentWallet.writeContract({ address: traderResolver, abi: resolverAbi, functionName: "setText", args: [traderDns, "agent-status", vault.sessionActive ? `active · ${vault.strikes} strikes · ${new Date().toISOString()}` : "inactive"] }),
);

// ---------- news.<parent> ----------
const newsName = `news.${PARENT}`;
const newsDns = dnsEncode(newsName);
const newsResolver = await resolverFor("news");
await issue("news", newsResolver, parentExpiry);
await wait(
  `records for ${newsName}`,
  guardOwner.writeContract({
    address: newsResolver,
    abi: resolverAbi,
    functionName: "multicall",
    args: [[
      setAddr(newsDns, 60n, seller.evm_address),
      setAddr(newsDns, coinTypeFor(HEDERA_TESTNET_CHAIN_ID), seller.evm_address),
      setText(newsDns, "agent-context", [
        `# ${newsName}`,
        "Pay-per-call market news and live SaucerSwap prices for trading agents.",
        `x402 (exact scheme, ${X402_NETWORK}), ${tinybarToHbar(NEWS_PRICE_TINYBAR)} per call, paid to Hedera account ${NEWS_PAY_TO}.`,
        "Buyers should pay only the account this name's Hedera address resolves to.",
      ].join("\n")),
      setText(newsDns, "agent-endpoint[web]", NEWS_URL),
      setText(newsDns, "description", "x402 market-news feed for AI trading agents"),
      setData(newsDns, "payment-preference", erc7930(HEDERA_TESTNET_CHAIN_ID)), // ENSIP-31: native HBAR on Hedera testnet
    ]],
  }),
);

console.log(`\nDone. Check: https://sepolia.app.ens.domains/${traderName} · https://sepolia.app.ens.domains/${newsName}`);
