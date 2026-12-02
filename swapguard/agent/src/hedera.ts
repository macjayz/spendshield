/**
 * Shared Hedera testnet setup: chain, tokens, contracts and the demo wallets from swapguard/.env.
 */
import { createPublicClient, createWalletClient, formatUnits, getAddress, http, parseUnits, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { hederaTestnet } from "viem/chains";
import guardAbi from "./abi/HederaSwapGuard.json" with { type: "json" };

export { guardAbi };

function env(name: string): string {
  const v = process.env[name]?.trim();
  if (!v) throw new Error(`Missing ${name} in swapguard/.env`);
  return v;
}

export const RPC_URL = process.env.HEDERA_RPC_URL ?? "https://testnet.hashio.io/api";
export const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
export const hashscanTx = (hash: string) => `https://hashscan.io/testnet/transaction/${hash}`;
export const hashscanTopic = (id: string) => `https://hashscan.io/testnet/topic/${id}`;

export const GUARD = getAddress(env("HEDERA_SWAPGUARD"));
export const VENUE = getAddress(env("HEDERA_VENUE"));
export const OWNER = getAddress(env("DEMO_OWNER_ADDRESS"));
export const AGENT = getAddress(env("DEMO_AGENT_ADDRESS"));
export const ownerKey = env("DEMO_OWNER_KEY") as Hex;
export const agentKey = env("DEMO_AGENT_KEY") as Hex;

export type Token = { symbol: string; address: Address; decimals: number };
export const TOKENS: Token[] = [
  { symbol: "WHBAR", address: getAddress(env("HEDERA_WHBAR")), decimals: 8 },
  { symbol: "SAUCE", address: getAddress(env("HEDERA_SAUCE")), decimals: 6 },
  { symbol: "SCAM", address: getAddress(env("HEDERA_SCAM")), decimals: 18 },
];

/** Accepts a symbol ("SAUCE") or an address. Unknown addresses get 18 decimals and their address as the name. */
export function token(ref: string): Token {
  const bySymbol = TOKENS.find((t) => t.symbol.toLowerCase() === ref.trim().toLowerCase());
  if (bySymbol) return bySymbol;
  if (/^0x[0-9a-fA-F]{40}$/.test(ref.trim())) {
    const address = getAddress(ref.trim());
    return TOKENS.find((t) => t.address === address) ?? { symbol: address, address, decimals: 18 };
  }
  throw new Error(`Unknown token "${ref}". Use WHBAR, SAUCE or a token address.`);
}

export const toUnits = (t: Token, amount: string | number) => parseUnits(String(amount), t.decimals);
export const fromUnits = (t: Token, amount: bigint) => formatUnits(amount, t.decimals);

export const publicClient = createPublicClient({ chain: hederaTestnet, transport: http(RPC_URL) });
export const walletFor = (key: Hex) =>
  createWalletClient({ account: privateKeyToAccount(key), chain: hederaTestnet, transport: http(RPC_URL) });

/** The Hedera account id (0.0.x) behind an EVM address, from the mirror node. */
export async function accountIdOf(evm: Address): Promise<string> {
  const r = await fetch(`${MIRROR}/accounts/${evm}`);
  if (!r.ok) throw new Error(`No Hedera account for ${evm} yet (send it some HBAR first)`);
  return ((await r.json()) as { account: string }).account;
}

/** Must match SwapGuard.Reason, in order. */
export const REASONS = [
  "OK",
  "Frozen",
  "NoSession",
  "Expired",
  "ZeroAmount",
  "SameToken",
  "SellNotAllowed",
  "BuyNotAllowed",
  "OverPerSwapCap",
  "OverDailyCap",
  "NoPool",
  "RefAlreadyUsed",
  "InsufficientBalance",
] as const;

export const EXPLAIN: Record<string, string> = {
  OK: "allowed",
  Frozen: "the owner froze all agents",
  NoSession: "this agent has no active session (revoked or locked out)",
  Expired: "the session expired",
  ZeroAmount: "amount must be more than zero",
  SameToken: "selling and buying the same token",
  SellNotAllowed: "the owner never allowed this agent to sell that token",
  BuyNotAllowed: "the owner never allowed this agent to buy that token",
  OverPerSwapCap: "more than the owner allows in one trade",
  OverDailyCap: "over today's trading limit for that token",
  NoPool: "no pool for this pair on SaucerSwap",
  RefAlreadyUsed: "this trade id was already used",
  InsufficientBalance: "the vault doesn't hold enough of that token",
};
