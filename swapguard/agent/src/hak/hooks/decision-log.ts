import { TopicMessageSubmitTransaction, type Client } from "@hiero-ledger/sdk";
import { AbstractHook } from "@hashgraph/hedera-agent-kit";
import { SWAPGUARD_BUY_NEWS_TOOL } from "../tools/buy-news";
import { SWAPGUARD_REQUEST_APPROVAL_TOOL } from "../tools/request-approval";
import { SWAPGUARD_TRADE_TOOL } from "../tools/trade";

const ACTION: Record<string, string> = {
  [SWAPGUARD_TRADE_TOOL]: "trade",
  [SWAPGUARD_REQUEST_APPROVAL_TOOL]: "ask_owner",
  [SWAPGUARD_BUY_NEWS_TOOL]: "buy_news",
};

/**
 * Writes the agent's decisions to an HCS topic as JSON: the intent and its reason BEFORE the tool runs
 * (stage 1), then the on-chain outcome AFTER (stage 7). The owner can audit why the agent did each thing,
 * including the trades SwapGuard blocked.
 */
export class DecisionLogHook extends AbstractHook {
  name = "SwapGuard Decision Log";
  description = "Logs each SwapGuard decision (with the agent's reason) and its outcome to an HCS topic";
  relevantTools = Object.keys(ACTION);

  constructor(
    private topicId: string,
    private onLog?: (seq: number, entry: Record<string, unknown>) => void,
  ) {
    super();
  }

  async preToolExecutionHook(params: { rawParams: any; client: Client }, method: string) {
    if (!this.appliesToMethod(method) || method === SWAPGUARD_BUY_NEWS_TOOL) return;
    const { sell, buy, amount, reason } = params.rawParams ?? {};
    await this.submit(params.client, { type: "decision", action: ACTION[method], sell, buy, amount, reason });
  }

  async postToolExecutionHook(params: { toolResult: any; client: Client }, method: string) {
    if (!this.appliesToMethod(method)) return;
    const raw = { ...(params.toolResult?.raw ?? {}) };
    if (method === SWAPGUARD_BUY_NEWS_TOOL) {
      await this.submit(params.client, { type: "data_purchase", what: "market news", paid: raw.paidWith, tx: raw.payment });
      return;
    }
    for (const k of ["accountId", "tokenId", "topicId", "scheduleId", "serials"]) delete raw[k];
    await this.submit(params.client, { type: "outcome", action: ACTION[method], ...raw });
  }

  // A logging failure must never block or fail the agent's action.
  private async submit(client: Client, entry: Record<string, unknown>) {
    try {
      const body = { v: 1, at: new Date().toISOString(), via: "hedera-agent-kit", ...entry };
      const resp = await new TopicMessageSubmitTransaction().setTopicId(this.topicId).setMessage(JSON.stringify(body)).execute(client);
      const receipt = await resp.getReceipt(client);
      this.onLog?.(Number(receipt.topicSequenceNumber), body);
    } catch (e) {
      process.stderr.write(`DecisionLogHook: HCS submit failed: ${e instanceof Error ? e.message : e}\n`);
    }
  }
}
