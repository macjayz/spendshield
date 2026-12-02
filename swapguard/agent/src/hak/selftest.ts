/**
 * Free self-test of the Agent Kit plugin (sends no transactions):
 *   1. RequireReasonPolicy blocks a trade with a one-word reason before anything is built.
 *   2. The vault and check tools answer through the Agent Kit lifecycle.
 *
 *   pnpm hak:selftest
 */
import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { AgentMode, type Context } from "@hashgraph/hedera-agent-kit";
import { AGENT, accountIdOf, agentKey } from "../hedera";
import { RequireReasonPolicy } from "./index";
import { CheckTradeTool } from "./tools/check-trade";
import { GetVaultTool } from "./tools/get-vault";
import { SwapGuardTradeTool } from "./tools/trade";

const accountId = await accountIdOf(AGENT);
const client = Client.forTestnet().setOperator(accountId, PrivateKey.fromStringECDSA(agentKey.replace(/^0x/, "")));
const context: Context = { mode: AgentMode.AUTONOMOUS, accountId, hooks: [new RequireReasonPolicy(5)] };
let failed = 0;
const expect = (ok: boolean, label: string, detail: string) => {
  if (!ok) failed++;
  console.log(`${ok ? "✅" : "❌"} ${label}: ${detail}`);
};

const blocked = await new SwapGuardTradeTool(context).execute(client, context, { sell: "WHBAR", buy: "SAUCE", amount: "1", reason: "yolo" });
expect(blocked.raw?.status === "ERROR" && /Require Trade Reason/i.test(blocked.humanMessage), "policy blocks a reasonless trade", blocked.humanMessage);

const vault = await new GetVaultTool(context).execute(client, context, {});
expect(Array.isArray(vault.raw?.tokens), "vault tool", vault.humanMessage);

const scam = await new CheckTradeTool(context).execute(client, context, { sell: "WHBAR", buy: "SCAM", amount: "1" });
expect(scam.raw?.reason === "BuyNotAllowed", "check tool flags SCAM", scam.humanMessage);

client.close();
process.exitCode = failed ? 1 : 0;
