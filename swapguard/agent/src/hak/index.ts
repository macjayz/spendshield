/**
 * SwapGuard plugin for the Hedera Agent Kit: lets any Agent Kit agent (LangChain, Vercel AI SDK, ElizaOS, MCP)
 * trade an owner's SwapGuard vault on SaucerSwap inside on-chain limits, pay for its own data over x402,
 * and ask the owner for approval when a trade is over its limits.
 */
import type { Context, Plugin } from "@hashgraph/hedera-agent-kit";
import buyNewsTool, { SWAPGUARD_BUY_NEWS_TOOL } from "./tools/buy-news";
import checkTradeTool, { SWAPGUARD_CHECK_TRADE_TOOL } from "./tools/check-trade";
import getVaultTool, { SWAPGUARD_GET_VAULT_TOOL } from "./tools/get-vault";
import requestApprovalTool, { SWAPGUARD_REQUEST_APPROVAL_TOOL } from "./tools/request-approval";
import tradeTool, { SWAPGUARD_TRADE_TOOL } from "./tools/trade";

export const swapguardPlugin: Plugin = {
  name: "swapguard-plugin",
  version: "1.0.0",
  description: "Trade an owner's SwapGuard vault on SaucerSwap inside on-chain limits, with x402 market data and owner approvals",
  tools: (context: Context) => [
    buyNewsTool(context),
    getVaultTool(context),
    checkTradeTool(context),
    tradeTool(context),
    requestApprovalTool(context),
  ],
};

export const swapguardPluginToolNames = {
  SWAPGUARD_BUY_NEWS_TOOL,
  SWAPGUARD_GET_VAULT_TOOL,
  SWAPGUARD_CHECK_TRADE_TOOL,
  SWAPGUARD_TRADE_TOOL,
  SWAPGUARD_REQUEST_APPROVAL_TOOL,
} as const;

export { DecisionLogHook } from "./hooks/decision-log";
export { RequireReasonPolicy } from "./policies/require-reason";
export default { swapguardPlugin, swapguardPluginToolNames };
