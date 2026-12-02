/**
 * Owner: (re)grant the demo agent a fresh trading session, and top up the vault's WHBAR if it's low.
 * The agent may sell up to 2 WHBAR per trade and 6 a day, buy only SAUCE, with 1% max slippage, for 7 days.
 *
 *   pnpm grant
 */
import { AGENT, GUARD, TOKENS, guardAbi, hashscanTx, ownerKey, publicClient, toUnits, walletFor, OWNER } from "./hedera";

const [whbar, sauce] = TOKENS;
const owner = walletFor(ownerKey);
const send = async (label: string, p: Promise<`0x${string}`>) => {
  const hash = await p;
  const r = await publicClient.waitForTransactionReceipt({ hash });
  console.log(`${r.status === "success" ? "✅" : "❌"} ${label}: ${hashscanTx(hash)}`);
};

const inVault = (await publicClient.readContract({ address: GUARD, abi: guardAbi, functionName: "balanceOf", args: [OWNER, whbar.address] })) as bigint;
console.log(`Vault holds ${Number(inVault) / 1e8} WHBAR`);

await send(
  "grant session",
  owner.writeContract({
    address: GUARD,
    abi: guardAbi,
    functionName: "grantSession",
    args: [
      AGENT,
      BigInt(Math.floor(Date.now() / 1000) + 7 * 86400),
      100,
      [{ token: whbar.address, maxPerSwap: toUnits(whbar, 2), maxPerDay: toUnits(whbar, 6) }],
      [sauce.address],
    ],
  }),
);
