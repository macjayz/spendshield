/**
 * Owner: send the agent testnet HBAR for gas and news (when the faucet's daily limit is used up).
 *
 *   pnpm fund -- 20
 */
import { parseEther } from "viem";
import { AGENT, hashscanTx, ownerKey, publicClient, walletFor } from "./hedera";

const amount = process.argv[2] ?? "10";
const hash = await walletFor(ownerKey).sendTransaction({ to: AGENT, value: parseEther(amount) });
const r = await publicClient.waitForTransactionReceipt({ hash });
console.log(`${r.status === "success" ? "✅" : "❌"} sent ${amount} HBAR to the agent: ${hashscanTx(hash)}`);
