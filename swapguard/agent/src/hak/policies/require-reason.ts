import { AbstractPolicy } from "@hashgraph/hedera-agent-kit";
import { SWAPGUARD_REQUEST_APPROVAL_TOOL } from "../tools/request-approval";
import { SWAPGUARD_TRADE_TOOL } from "../tools/trade";

/**
 * Off-chain guardrail that runs before SwapGuard's on-chain one: the agent must explain every trade or approval
 * request in a real sentence, because that reason is what the owner audits on HCS. Blocks the tool by throwing.
 */
export class RequireReasonPolicy extends AbstractPolicy {
  name = "Require Trade Reason";
  description = "Blocks SwapGuard trades and approval requests that don't give a reason of at least a few words";
  relevantTools = [SWAPGUARD_TRADE_TOOL, SWAPGUARD_REQUEST_APPROVAL_TOOL];

  constructor(private minWords = 5) {
    super();
  }

  protected shouldBlockPreToolExecution(params: { rawParams: any }) {
    const reason = String(params.rawParams?.reason ?? "").trim();
    return reason.split(/\s+/).filter(Boolean).length < this.minWords;
  }
}
