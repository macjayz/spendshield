/**
 * Shared pieces for the SwapGuard Agent Kit plugin: the read/x402 engine, token parsing and the contract id.
 */
import { decodeEventLog, keccak256, stringToHex, toHex } from "viem";
import { createTools } from "../tools";
import { EXPLAIN, GUARD, MIRROR, REASONS, fromUnits, guardAbi, token, toUnits, type Token } from "../hedera";

const log = (icon: string, msg: string) => process.stderr.write(`${icon}  ${msg}\n`);

/** Reads, checks and the x402 news purchase. HCS logging is done by the Agent Kit hook instead. */
export const engine = createTools({ log, newsName: process.env.NEWS_ENS ?? "news.jayces.eth", newsUrl: process.env.NEWS_URL, logToHcs: false });

export const hashscanTxId = (txId: string) => `https://hashscan.io/testnet/transaction/${txId}`;
export const newRef = (what: string) => keccak256(stringToHex(`${what}-${Date.now()}-${Math.random()}`));

export type TradeParams = { sell: string; buy: string; amount: string; reason: string };
export type NormalisedTrade = TradeParams & { sellToken: Token; buyToken: Token; amountUnits: bigint; ref: `0x${string}` };

export function normaliseTrade(p: TradeParams, refKind: string): NormalisedTrade {
  const sellToken = token(p.sell);
  const buyToken = token(p.buy);
  const amountUnits = toUnits(sellToken, p.amount);
  if (amountUnits <= 0n) throw new Error("amount must be more than zero");
  return { ...p, sellToken, buyToken, amountUnits, ref: newRef(refKind) };
}

let guardContractId: string | undefined;
/** SwapGuard's Hedera contract id (0.0.x), looked up once from the mirror node. */
export async function guardId(): Promise<string> {
  if (guardContractId) return guardContractId;
  const r = await fetch(`${MIRROR}/contracts/${GUARD}`);
  if (!r.ok) throw new Error(`SwapGuard ${GUARD} not found on the mirror node`);
  guardContractId = ((await r.json()) as { contract_id: string }).contract_id;
  return guardContractId;
}

type RecordLog = { data: Uint8Array; topics: Uint8Array[] };
/** Decodes SwapGuard's events from a transaction record's contract logs; other contracts' logs are skipped. */
export function guardEvents(logs: RecordLog[]) {
  const out: Array<{ eventName: string; args: any }> = [];
  for (const l of logs) {
    try {
      const ev = decodeEventLog({ abi: guardAbi, data: toHex(l.data), topics: l.topics.map((t) => toHex(t)) as any }) as any;
      out.push(ev);
    } catch {
      /* a token or venue event */
    }
  }
  return out;
}

/** The same result shape the plain MCP server returns, so the trader prints both the same way. */
export function describeSwap(n: NormalisedTrade, events: Array<{ eventName: string; args: any }>) {
  const swapped = events.find((e) => e.eventName === "Swapped");
  const blocked = events.find((e) => e.eventName === "SwapBlocked");
  const lockedOut = events.find((e) => e.eventName === "AgentLockedOut");
  if (swapped) {
    return {
      traded: true,
      sold: `${n.amount} ${n.sellToken.symbol}`,
      received: `${fromUnits(n.buyToken, swapped.args.amountOut)} ${n.buyToken.symbol}`,
      landedIn: "owner's vault",
    };
  }
  if (blocked) {
    const why = REASONS[Number(blocked.args.reason)];
    return {
      traded: false,
      result: "blocked",
      reason: why,
      explanation: EXPLAIN[why],
      strikes: Number(blocked.args.strikes),
      lockedOut: Boolean(lockedOut),
      note: lockedOut ? "SwapGuard locked you out. Only the owner can grant a new session." : "Recorded on chain as a strike. 3 strikes within an hour lock you out.",
    };
  }
  return { traded: false, result: "unknown" };
}

export const humanTrade = (r: Record<string, any>) =>
  r.traded
    ? `Traded ${r.sold} for ${r.received}; it landed in the owner's vault.`
    : r.result === "blocked"
      ? `SwapGuard blocked the trade: ${r.reason} (${r.explanation}). Strike ${r.strikes}.${r.lockedOut ? " The agent is now locked out." : ""}`
      : `Trade not executed: ${r.reason ?? r.result}${r.explanation ? ` (${r.explanation})` : ""}.`;

export const tokenParam = "Token: WHBAR, SAUCE, or a token address (0x...)";
