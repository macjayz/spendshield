/**
 * Owner: create the x402 facilitator's fee-payer account (ECDSA, 5 HBAR) and save it to swapguard/.env.
 * The facilitator co-signs and pays the network fee for each x402 payment; it never holds buyer funds.
 * The key is written to .env only, never printed.
 *
 *   pnpm x402:create-facilitator
 */
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountCreateTransaction, Client, Hbar, PrivateKey } from "@hiero-ledger/sdk";
import { OWNER, accountIdOf, ownerKey } from "../hedera";

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env");
if (/^FACILITATOR_ACCOUNT_ID=/m.test(readFileSync(envFile, "utf8"))) {
  console.log("FACILITATOR_ACCOUNT_ID already in .env; nothing to do.");
  process.exit(0);
}

const client = Client.forTestnet().setOperator(await accountIdOf(OWNER), PrivateKey.fromStringECDSA(ownerKey.replace(/^0x/, "")));
const key = PrivateKey.generateECDSA();
const receipt = await (
  await new AccountCreateTransaction().setECDSAKeyWithAlias(key).setInitialBalance(new Hbar(5)).setAccountMemo("SwapGuard x402 facilitator").execute(client)
).getReceipt(client);
const id = receipt.accountId!.toString();
appendFileSync(envFile, `\nFACILITATOR_ACCOUNT_ID=${id}\nFACILITATOR_PRIVATE_KEY=${key.toStringRaw()}\n`);
console.log(`✅ facilitator account ${id} created with 5 HBAR (key saved to swapguard/.env)`);
client.close();
