/**
 * SwapGuard's trading tools as an MCP server (stdio), for Claude Code, Claude Desktop, Cursor or any MCP client.
 * stdout carries the protocol, so logs go to stderr.
 *
 *   NEWS_ENS=news.jayces.eth tsx --env-file=../.env src/mcp-server.ts
 */
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema } from "@modelcontextprotocol/sdk/types.js";
import { TOOL_DEFS, createTools, type ToolInput } from "./tools";

const log = (icon: string, msg: string) => process.stderr.write(`${icon}  ${msg}\n`);
const tools = createTools({ log, newsName: process.env.NEWS_ENS ?? "news.jayces.eth", newsUrl: process.env.NEWS_URL });

const server = new Server({ name: "swapguard", version: "0.1.0" }, { capabilities: { tools: {} } });
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: TOOL_DEFS.map((t) => ({ name: t.name, description: t.description, inputSchema: t.input_schema })),
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  try {
    const text = await tools.runTool(request.params.name, (request.params.arguments ?? {}) as ToolInput);
    return { content: [{ type: "text", text }] };
  } catch (e) {
    const error = e instanceof Error ? e.message.split("\n")[0] : String(e);
    return { content: [{ type: "text", text: JSON.stringify({ error }) }], isError: true };
  }
});

await server.connect(new StdioServerTransport());
log("🛡️ ", `SwapGuard MCP server ready · agent ${tools.agent} · vault owner ${tools.owner}`);
