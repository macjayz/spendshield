import { z } from "zod";
import type { Client } from "@hiero-ledger/sdk";
import { BaseQueryTool, untypedQueryOutputParser, type Context } from "@hashgraph/hedera-agent-kit";
import { engine } from "../shared";

export const SWAPGUARD_GET_VAULT_TOOL = "swapguard_get_vault_tool";

const prompt = (_context: Context = {}) => `Read the SwapGuard vault this agent trades for its owner on Hedera.
Returns the vault's token balances, which tokens the agent may sell (per-trade and daily caps, amount left today) and buy,
the max slippage, whether the agent's session is active, and its strike count (3 strikes lock the agent out).
Parameters: none.`;

const parameters = (_context: Context = {}) => z.object({});

export class GetVaultTool extends BaseQueryTool {
  method = SWAPGUARD_GET_VAULT_TOOL;
  name = "Get SwapGuard Vault";
  description: string;
  parameters: ReturnType<typeof parameters>;
  outputParser = untypedQueryOutputParser;

  constructor(context: Context) {
    super();
    this.description = prompt(context);
    this.parameters = parameters(context);
  }

  async normalizeParams(params: Record<string, never>) {
    return params;
  }

  async coreAction(_params: unknown, _context: Context, _client: Client) {
    const raw = await engine.portfolio();
    const held = raw.tokens.map((t) => `${t.inVault} ${t.token}`).join(", ");
    return {
      raw,
      humanMessage: `Vault holds ${held}. Session ${raw.sessionActive ? "active" : "inactive"}, ${raw.strikes} strikes, max slippage ${raw.maxSlippage}.`,
    };
  }

  async shouldSecondaryAction() {
    return false;
  }

  async secondaryAction(result: unknown) {
    return result;
  }
}

export default (context: Context) => new GetVaultTool(context);
