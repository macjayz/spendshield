import { z } from "zod";
import { Client, ContractExecuteTransaction, TransactionId, TransactionRecordQuery } from "@hiero-ledger/sdk";
import {
  AgentMode,
  BaseTransactionTool,
  handleTransaction,
  TOOL_STATUS,
  transactionToolOutputParser,
  type Context,
} from "@hashgraph/hedera-agent-kit";
import { encodeFunctionData, type Hex } from "viem";
import { AGENT, GUARD, OWNER, guardAbi, publicClient } from "../../hedera";
import {
  describeSwap,
  engine,
  guardEvents,
  guardId,
  hashscanTxId,
  humanTrade,
  normaliseTrade,
  tokenParam,
  type NormalisedTrade,
  type TradeParams,
} from "../shared";

export const SWAPGUARD_TRADE_TOOL = "swapguard_trade_tool";

const prompt = (_context: Context = {}) => `Trade on SaucerSwap (Hedera) through the owner's SwapGuard vault. The agent never holds the tokens:
the vault sells \`amount\` of \`sell\`, buys \`buy\`, and the output always lands back in the owner's vault.
SwapGuard enforces the owner's on-chain limits (sell caps per trade and per day, allowed buy tokens, max slippage).
A trade that breaks a limit is blocked and counts as a strike; 3 strikes lock the agent out until the owner re-grants it.
The reason is written to the owner's public HCS decision log before the trade runs.
Parameters:
- sell (str, required): ${tokenParam}
- buy (str, required): ${tokenParam}
- amount (str, required): amount of \`sell\` in whole tokens, e.g. "1"
- reason (str, required): why the agent is making this trade, one or two honest sentences for the owner`;

const parameters = (_context: Context = {}) =>
  z.object({
    sell: z.string().describe(`Token to sell. ${tokenParam}`),
    buy: z.string().describe(`Token to buy. ${tokenParam}`),
    amount: z.string().describe('Amount of the sell token in whole tokens, e.g. "1"'),
    reason: z.string().describe("Why the agent is making this trade, for the owner's decision log"),
  });

/** Hedera charges for most of the gas limit, so estimate (swaps ~940k, blocked trades ~100k) and add 25%. */
async function gasFor(data: Hex): Promise<number> {
  const est = await publicClient.estimateGas({ account: AGENT, to: GUARD, data });
  return Number((est * 125n) / 100n);
}

export class SwapGuardTradeTool extends BaseTransactionTool {
  method = SWAPGUARD_TRADE_TOOL;
  name = "SwapGuard Trade";
  description: string;
  parameters: ReturnType<typeof parameters>;
  outputParser = transactionToolOutputParser;
  private last?: NormalisedTrade;

  constructor(context: Context) {
    super();
    this.description = prompt(context);
    this.parameters = parameters(context);
  }

  async normalizeParams(params: TradeParams) {
    this.last = normaliseTrade(params, "trade");
    return this.last;
  }

  // Build only: hooks and RETURN_BYTES mode see the transaction before anything is signed.
  async coreAction(n: NormalisedTrade, _context: Context, _client: Client) {
    const data = encodeFunctionData({
      abi: guardAbi,
      functionName: "swap",
      args: [OWNER, n.sellToken.address, n.buyToken.address, n.amountUnits, 0n, n.ref],
    });
    let gas: number;
    try {
      gas = await gasFor(data);
    } catch {
      // The swap would revert (daily cap, no session, slippage...): report why instead of paying for a failed
      // transaction. Returned, not thrown, so the post-execution hooks still log the outcome.
      return this.rejected();
    }
    return new ContractExecuteTransaction()
      .setContractId(await guardId())
      .setGas(gas)
      .setFunctionParameters(Buffer.from(data.slice(2), "hex"));
  }

  async shouldSecondaryAction(built: unknown) {
    return built instanceof ContractExecuteTransaction;
  }

  async secondaryAction(tx: ContractExecuteTransaction, client: Client, context: Context) {
    const sent: any = await handleTransaction(tx, client, context, (r) => `Trade submitted. Transaction ID: ${r.transactionId}`);
    if (context.mode === AgentMode.RETURN_BYTES || !("raw" in sent) || !sent.raw.transactionId) return sent;

    const record = await new TransactionRecordQuery().setTransactionId(TransactionId.fromString(sent.raw.transactionId)).execute(client);
    const result = describeSwap(this.last!, guardEvents(record.contractFunctionResult?.logs ?? []));
    const raw = { ...sent.raw, ...result, tx: hashscanTxId(sent.raw.transactionId) };
    return { raw, humanMessage: humanTrade(raw) };
  }

  private async rejected() {
    const check = this.last ? await engine.checkTrade(this.last).catch(() => undefined) : undefined;
    const reason = check && !check.allowed ? check.reason : "WouldRevert";
    const explanation = check && !check.allowed ? check.explanation : "the swap would revert, e.g. slippage over the owner's limit";
    const raw = { status: TOOL_STATUS.ERROR, traded: false, result: "rejected", reason, explanation };
    return { raw, humanMessage: `SwapGuard rejected the trade: ${reason} (${explanation}). Nothing was sent.` };
  }
}

export default (context: Context) => new SwapGuardTradeTool(context);
