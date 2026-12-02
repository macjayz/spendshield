import { z } from "zod";
import type { Client } from "@hiero-ledger/sdk";
import { BaseQueryTool, untypedQueryOutputParser, type Context } from "@hashgraph/hedera-agent-kit";
import { engine, tokenParam } from "../shared";

export const SWAPGUARD_CHECK_TRADE_TOOL = "swapguard_check_trade_tool";

const prompt = (_context: Context = {}) => `Free, read-only check: would SwapGuard allow this agent to sell \`amount\` of \`sell\` for \`buy\` right now?
Returns allowed (true/false), SwapGuard's reason code, a plain explanation, and the minimum output if allowed.
Parameters:
- sell (str, required): ${tokenParam}
- buy (str, required): ${tokenParam}
- amount (str, required): amount of \`sell\` in whole tokens, e.g. "1.5"`;

const parameters = (_context: Context = {}) =>
  z.object({
    sell: z.string().describe(`Token to sell. ${tokenParam}`),
    buy: z.string().describe(`Token to buy. ${tokenParam}`),
    amount: z.string().describe('Amount of the sell token in whole tokens, e.g. "1.5"'),
  });
type Params = z.infer<ReturnType<typeof parameters>>;

export class CheckTradeTool extends BaseQueryTool {
  method = SWAPGUARD_CHECK_TRADE_TOOL;
  name = "Check SwapGuard Trade";
  description: string;
  parameters: ReturnType<typeof parameters>;
  outputParser = untypedQueryOutputParser;

  constructor(context: Context) {
    super();
    this.description = prompt(context);
    this.parameters = parameters(context);
  }

  async normalizeParams(params: Params) {
    return params;
  }

  async coreAction(params: Params, _context: Context, _client: Client) {
    const raw = await engine.checkTrade(params);
    return {
      raw,
      humanMessage: raw.allowed ? `Allowed. Expect ${raw.expectedOut}.` : `Not allowed: ${raw.reason} (${raw.explanation}).`,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction(result: unknown) {
    return result;
  }
}

export default (context: Context) => new CheckTradeTool(context);
