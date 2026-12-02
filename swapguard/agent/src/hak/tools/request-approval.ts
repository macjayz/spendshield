import { z } from "zod";
import { Client, ContractExecuteTransaction, TransactionId, TransactionRecordQuery } from "@hiero-ledger/sdk";
import { AgentMode, BaseTransactionTool, handleTransaction, transactionToolOutputParser, type Context } from "@hashgraph/hedera-agent-kit";
import { encodeFunctionData } from "viem";
import { AGENT, GUARD, OWNER, guardAbi, publicClient } from "../../hedera";
import { guardEvents, guardId, hashscanTxId, normaliseTrade, tokenParam, type NormalisedTrade, type TradeParams } from "../shared";

export const SWAPGUARD_REQUEST_APPROVAL_TOOL = "swapguard_request_approval_tool";

const prompt = (_context: Context = {}) => `Ask the vault owner to approve a trade the agent's limits don't allow (too big, or a token not on its list).
Creates an on-chain approval request in SwapGuard; the owner approves or rejects it from their own wallet. Nothing trades until then.
Parameters:
- sell (str, required): ${tokenParam}
- buy (str, required): ${tokenParam}
- amount (str, required): amount of \`sell\` in whole tokens
- reason (str, required): why the owner should approve it`;

const parameters = (_context: Context = {}) =>
  z.object({
    sell: z.string().describe(`Token to sell. ${tokenParam}`),
    buy: z.string().describe(`Token to buy. ${tokenParam}`),
    amount: z.string().describe("Amount of the sell token in whole tokens"),
    reason: z.string().describe("Why the owner should approve this trade"),
  });

export class RequestApprovalTool extends BaseTransactionTool {
  method = SWAPGUARD_REQUEST_APPROVAL_TOOL;
  name = "Ask Owner Approval";
  description: string;
  parameters: ReturnType<typeof parameters>;
  outputParser = transactionToolOutputParser;

  constructor(context: Context) {
    super();
    this.description = prompt(context);
    this.parameters = parameters(context);
  }

  async normalizeParams(params: TradeParams) {
    return normaliseTrade(params, "approval");
  }

  async coreAction(n: NormalisedTrade, _context: Context, _client: Client) {
    const data = encodeFunctionData({
      abi: guardAbi,
      functionName: "requestApproval",
      args: [OWNER, n.sellToken.address, n.buyToken.address, n.amountUnits, 0n, n.ref, 0],
    });
    const gas = await publicClient.estimateGas({ account: AGENT, to: GUARD, data });
    return new ContractExecuteTransaction()
      .setContractId(await guardId())
      .setGas(Number((gas * 125n) / 100n))
      .setFunctionParameters(Buffer.from(data.slice(2), "hex"));
  }

  async secondaryAction(tx: ContractExecuteTransaction, client: Client, context: Context) {
    const sent: any = await handleTransaction(tx, client, context, (r) => `Approval request submitted. Transaction ID: ${r.transactionId}`);
    if (context.mode === AgentMode.RETURN_BYTES || !("raw" in sent) || !sent.raw.transactionId) return sent;
    const record = await new TransactionRecordQuery().setTransactionId(TransactionId.fromString(sent.raw.transactionId)).execute(client);
    const ev = guardEvents(record.contractFunctionResult?.logs ?? []).find((e) => e.eventName === "ApprovalRequested");
    const raw = { ...sent.raw, requested: Boolean(ev), requestId: ev ? Number(ev.args.id) : undefined, tx: hashscanTxId(sent.raw.transactionId) };
    return { raw, humanMessage: ev ? `Asked the owner (request #${raw.requestId}). Waiting for their decision.` : "Request sent, but no ApprovalRequested event was found." };
  }
}

export default (context: Context) => new RequestApprovalTool(context);
