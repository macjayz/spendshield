import { createPublicClient, decodeFunctionData, formatUnits, http, isAddress, type Address, type Hex, type PublicClient } from "viem";
import { links, REASON_TEXT, reasonOf, spendShieldAbi, TUSD8_DECIMALS, txUrl, type Reason } from "@aevum-kit/aevum";
import { getShieldLogs } from "@/lib/shieldLogs";
import { defaultNetwork } from "@/lib/env";

/**
 * Every payment SpendShield has refused on Aevum, counted live.
 *
 * Two kinds of refusal:
 *   - A strike (over the per-payment cap, or a merchant the owner never approved) doesn't revert:
 *     the contract records it as a `PaymentBlocked` event, and `AgentLockedOut` when the agent hits
 *     the tripwire. Read straight from the logs.
 *   - Any other refusal reverts and leaves no event. The explorer still lists it as a failed
 *     transaction and decodes SpendShield's `PaymentRejected(uint8 reason)` (cached for a day:
 *     a mined revert never changes).
 * The first SpendShield (before the tripwire) is still counted through SHIELD_V1_AEVUM, so the
 * history doesn't reset. As proof, it also sums what SpendShield ever paid the attacker address.
 */
export const runtime = "nodejs";

const ATTACKER = "0xbad0000000000000000000000000000000000bad";
const TTL_MS = 60_000;
let cache: { at: number; body: unknown } | undefined;

type ExplorerTx = { hash: Hex; blockNumber: string; timeStamp: string; isError: string; from: Address; input: Hex };
type Refusal = { hash: Hex; time: number; agent: Address; merchant: Address; amount: bigint; reason: Reason; strike: boolean };

const asAddress = (v: string | undefined) => (v && isAddress(v.trim()) ? (v.trim() as Address) : undefined);

export async function GET() {
  const net = defaultNetwork;
  const shield = net.shield;
  if (!shield || !net.hasExplorer) return Response.json({ error: "The blocked-payment counter isn't available on this network." }, { status: 503 });
  if (cache && Date.now() - cache.at < TTL_MS) return json(cache.body);

  try {
    const client = createPublicClient({ chain: net.chain, transport: http() }) as PublicClient;
    const contracts: { address: Address; from: bigint }[] = [{ address: shield, from: net.shieldBlock ?? 0n }];
    const v1 = asAddress(process.env.SHIELD_V1_AEVUM);
    if (v1 && v1.toLowerCase() !== shield.toLowerCase()) contracts.push({ address: v1, from: BigInt(process.env.SHIELD_V1_BLOCK_AEVUM?.trim() || "0") });

    const refusals: Refusal[] = [];
    let toAttacker = 0n;
    let lockedOut = 0;
    const lockouts: { hash: Hex; time: number; agent: Address; strikes: number }[] = [];

    for (const c of contracts) {
      const [reverted, { events }] = await Promise.all([revertedPayments(c.address, c.from), getShieldLogs(client, c.address, c.from, links.explorer)]);
      refusals.push(...reverted);
      for (const e of events) {
        const time = await timeOf(client, e as unknown as { timeStamp?: string; blockNumber: bigint | null });
        if (e.eventName === "AgentPaid" && e.args.merchant.toLowerCase() === ATTACKER) toAttacker += e.args.amount;
        if (e.eventName === "PaymentBlocked") {
          refusals.push({ hash: e.transactionHash!, time, agent: e.args.agent, merchant: e.args.merchant, amount: e.args.amount, reason: reasonOf(e.args.reason), strike: true });
        }
        if (e.eventName === "AgentLockedOut") {
          lockedOut++;
          lockouts.push({ hash: e.transactionHash!, time, agent: e.args.agent, strikes: Number(e.args.strikes) });
        }
      }
    }
    refusals.sort((a, b) => b.time - a.time);

    const byReason: Partial<Record<Reason, number>> = {};
    let stopped = 0n;
    for (const b of refusals) {
      byReason[b.reason] = (byReason[b.reason] ?? 0) + 1;
      stopped += b.amount;
    }

    const body = {
      blocked: refusals.length,
      stopped: formatUnits(stopped, TUSD8_DECIMALS),
      attackerAttempts: refusals.filter((b) => b.merchant.toLowerCase() === ATTACKER).length,
      paidToAttacker: formatUnits(toAttacker, TUSD8_DECIMALS),
      lockedOut,
      byReason,
      latestLockout: lockouts.sort((a, b) => b.time - a.time)[0] ? { ...lockouts[0]!, url: txUrl(lockouts[0]!.hash) } : null,
      latest: refusals.slice(0, 6).map((b) => ({
        hash: b.hash,
        url: txUrl(b.hash),
        time: b.time,
        agent: b.agent,
        merchant: b.merchant,
        toAttacker: b.merchant.toLowerCase() === ATTACKER,
        amount: formatUnits(b.amount, TUSD8_DECIMALS),
        reason: b.reason,
        text: REASON_TEXT[b.reason],
        recorded: b.strike, // true: a PaymentBlocked event; false: a reverted transaction
      })),
    };
    cache = { at: Date.now(), body };
    return json(body);
  } catch (e) {
    if (cache) return json(cache.body); // stale beats nothing
    return Response.json({ error: e instanceof Error ? e.message.split("\n")[0] : String(e) }, { status: 502 });
  }
}

/** Failed pay / payWithSig calls the contract refused with PaymentRejected. */
async function revertedPayments(shield: Address, from: bigint): Promise<Refusal[]> {
  const txs: ExplorerTx[] = [];
  for (let page = 1; page <= 10; page++) {
    const r = await fetch(`${links.explorer}/api?module=account&action=txlist&address=${shield}&startblock=${from}&sort=desc&page=${page}&offset=1000`, {
      signal: AbortSignal.timeout(20_000),
      cache: "no-store",
    });
    const body = (await r.json()) as { result?: ExplorerTx[] };
    const batch = Array.isArray(body.result) ? body.result : [];
    txs.push(...batch);
    if (batch.length < 1000) break;
  }

  const failed = txs
    .filter((t) => t.isError === "1")
    .map((t) => {
      try {
        const call = decodeFunctionData({ abi: spendShieldAbi, data: t.input });
        if (call.functionName === "payWithSig") {
          const [, agent, merchant, amount] = call.args as unknown as [Address, Address, Address, bigint];
          return { t, agent, merchant, amount };
        }
        if (call.functionName === "pay") {
          const [, merchant, amount] = call.args as unknown as [Address, Address, bigint];
          return { t, agent: t.from, merchant, amount };
        }
      } catch {
        /* not a SpendShield call we know */
      }
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  const withReason = await mapLimit(failed, 6, async (f) => {
    const d = (await fetch(`${links.explorer}/api/v2/transactions/${f.t.hash}`, { signal: AbortSignal.timeout(15_000), next: { revalidate: 86_400 } })
      .then((r) => r.json())
      .catch(() => null)) as { revert_reason?: { parameters?: { value?: string }[] } } | null;
    const code = d?.revert_reason?.parameters?.[0]?.value;
    return { ...f, reason: code !== undefined ? reasonOf(Number(code)) : null };
  });
  // Count only payments SpendShield itself refused (PaymentRejected), not e.g. a stale signature.
  return withReason
    .filter((b): b is typeof b & { reason: Reason } => b.reason !== null && b.reason !== "OK")
    .map((b) => ({ hash: b.t.hash, time: Number(b.t.timeStamp), agent: b.agent, merchant: b.merchant, amount: b.amount, reason: b.reason, strike: false }));
}

const blockTimes = new Map<bigint, number>();
/** The explorer gives each log its timestamp; logs fresh from the RPC need a block lookup. */
async function timeOf(client: PublicClient, log: { timeStamp?: string; blockNumber: bigint | null }) {
  if (log.timeStamp) return Number(log.timeStamp);
  const n = log.blockNumber ?? 0n;
  if (!blockTimes.has(n)) blockTimes.set(n, Number((await client.getBlock({ blockNumber: n })).timestamp));
  return blockTimes.get(n)!;
}

function json(body: unknown) {
  return Response.json(body, { headers: { "cache-control": "public, s-maxage=60, stale-while-revalidate=300" } });
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (i < items.length) {
        const n = i++;
        out[n] = await fn(items[n]!);
      }
    }),
  );
  return out;
}
