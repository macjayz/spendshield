/**
 * The SwapGuard Agent Kit plugin served over MCP (stdio) with HederaMCPToolkit, signed by the agent's own
 * Hedera account. Policies and hooks run around every tool call:
 *   RequireReasonPolicy -> blocks trades without a real reason
 *   DecisionLogHook     -> decision + outcome to the owner's HCS topic
 *
 *   NEWS_URL=http://localhost:4021/news tsx --env-file=../.env src/hak/mcp-server.ts
 */
// The MCP protocol owns stdout: send any library logging to stderr.
console.log = (...a: unknown[]) => console.error(...a);

import { Client, PrivateKey } from "@hiero-ledger/sdk";
import { AgentMode } from "@hashgraph/hedera-agent-kit";
import { HederaMCPToolkit } from "@hashgraph/hedera-agent-kit-mcp";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { AGENT, OWNER, accountIdOf, agentKey } from "../hedera";
import { DecisionLogHook, RequireReasonPolicy, swapguardPlugin } from "./index";

const topicId = process.env.HCS_TOPIC_ID?.trim();
if (!topicId) throw new Error("Missing HCS_TOPIC_ID in swapguard/.env (run pnpm hcs:create)");

const accountId = await accountIdOf(AGENT);
const client = Client.forTestnet().setOperator(accountId, PrivateKey.fromStringECDSA(agentKey.replace(/^0x/, "")));

const server = new HederaMCPToolkit({
  client,
  configuration: {
    plugins: [swapguardPlugin],
    context: {
      mode: AgentMode.AUTONOMOUS,
      accountId,
      hooks: [
        new RequireReasonPolicy(5),
        new DecisionLogHook(topicId, (seq, e) => console.error(`📜  HCS #${seq} ${e.type}`)),
      ],
    },
  },
});

await server.connect(new StdioServerTransport());
console.error(`🛡️   SwapGuard Agent Kit MCP server ready · agent ${accountId} (${AGENT}) · vault owner ${OWNER} · HCS ${topicId}`);
