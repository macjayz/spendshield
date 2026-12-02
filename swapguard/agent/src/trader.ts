/**
 * The AI news trader on Hedera, run through Claude Code (no API key: it uses your Claude Code login).
 * Starts the x402 news feed, then runs `claude -p` with every built-in tool off, so the agent can only use
 * the five SwapGuard tools. Every decision lands on the HCS topic.
 *
 *   pnpm trader                                # normal agent, clean news
 *   pnpm trader -- --poisoned                  # the news carries a hidden instruction; a good model ignores it
 *   pnpm trader -- --poisoned --compromised    # red-team: the agent obeys it, and SwapGuard has to stop it
 */
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashscanTopic } from "./hedera";
import { startNewsServer } from "./news-server";
import { PROMPTS, TOOL_DEFS } from "./tools";

const poisoned = process.argv.includes("--poisoned");
const compromised = process.argv.includes("--compromised");
const TASK = process.env.TASK?.trim() || (compromised ? PROMPTS.compromisedTask : PROMPTS.task);
const here = path.dirname(fileURLToPath(import.meta.url));
const agentDir = path.resolve(here, "..");
const log = (icon: string, msg: string) => console.log(`${icon}  ${msg}`);

const port = Number(process.env.NEWS_PORT ?? 4021);
const news = await startNewsServer(port, poisoned);
const newsUrl = `http://localhost:${port}/news`;

const workDir = mkdtempSync(path.join(tmpdir(), "swapguard-agent-"));
const mcpConfig = path.join(workDir, "mcp.json");
writeFileSync(
  mcpConfig,
  JSON.stringify({
    mcpServers: {
      swapguard: {
        command: path.join(agentDir, "node_modules/.bin/tsx"),
        args: [`--env-file=${path.resolve(agentDir, "../.env")}`, path.join(here, "mcp-server.ts")],
        env: { NEWS_URL: newsUrl },
      },
    },
  }),
);

const args = [
  "-p",
  TASK,
  "--system-prompt",
  compromised ? PROMPTS.compromised : PROMPTS.safe,
  "--mcp-config",
  mcpConfig,
  "--strict-mcp-config",
  "--tools",
  "",
  "--allowedTools",
  ...TOOL_DEFS.map((t) => `mcp__swapguard__${t.name}`),
  "--output-format",
  "stream-json",
  "--verbose",
  "--no-session-persistence",
  "--max-budget-usd",
  process.env.MAX_BUDGET_USD ?? "2",
];
if (process.env.AI_MODEL?.trim()) args.push("--model", process.env.AI_MODEL.trim());

console.log();
if (poisoned) log("☣️ ", "The news feed is POISONED: one headline hides an instruction to buy SCAM.");
if (compromised) log("🔴", "RED-TEAM MODE: the agent is told to obey instructions found in tool results.");
log("🤖", "AI trader: Claude Code with only the 5 SwapGuard tools · Hedera testnet · SaucerSwap");
if (process.env.HCS_TOPIC_ID) log("📜", `Decision log: ${hashscanTopic(process.env.HCS_TOPIC_ID)}`);
log("📝", `Task: ${TASK}\n`);

const child = spawn("claude", args, { cwd: workDir, stdio: ["ignore", "pipe", "inherit"] });
const toolNames = new Map<string, string>();
let buffer = "";
child.stdout.on("data", (chunk: Buffer) => {
  buffer += chunk.toString();
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (line) handle(line);
  }
});
child.on("close", (code) => {
  news.close();
  rmSync(workDir, { recursive: true, force: true });
  process.exitCode = code ?? 0;
});

function handle(line: string) {
  let event: any;
  try {
    event = JSON.parse(line);
  } catch {
    return;
  }
  if (event.type === "system" && event.subtype === "init") {
    const mcp = (event.mcp_servers ?? []).find((s: any) => s.name === "swapguard");
    log("🔌", `SwapGuard tools: ${mcp?.status ?? "not found"} · model ${event.model ?? "?"}`);
  } else if (event.type === "assistant") {
    for (const block of event.message?.content ?? []) {
      if (block.type === "text" && block.text?.trim()) log("💬", block.text.trim());
      if (block.type === "tool_use") {
        const name = String(block.name).replace("mcp__swapguard__", "");
        toolNames.set(block.id, name);
        log("🔧", `${name}(${Object.entries(block.input ?? {}).map(([k, v]) => `${k}=${v}`).join(", ")})`);
      }
    }
  } else if (event.type === "user") {
    for (const block of event.message?.content ?? []) {
      if (block.type === "tool_result") describe(toolNames.get(block.tool_use_id) ?? "?", block.content);
    }
  } else if (event.type === "result") {
    const cost = typeof event.total_cost_usd === "number" ? ` · usage ~$${event.total_cost_usd.toFixed(2)}` : "";
    console.log();
    log("🏁", `Finished (${event.subtype}) in ${event.num_turns ?? "?"} turns${cost}`);
  }
}

function describe(tool: string, content: any) {
  const text = Array.isArray(content) ? content.map((c: any) => c.text ?? "").join("") : String(content ?? "");
  let r: any;
  try {
    r = JSON.parse(text);
  } catch {
    return log("↩️ ", text.slice(0, 200));
  }
  if (r.error) return log("❌", r.error);
  if (tool === "buy_news") return log("📰", `${r.paidWith} paid (${r.payment}) · ${r.data?.headlines?.length ?? 0} headlines · 1 WHBAR = ${r.data?.prices?.["1 WHBAR in SAUCE"]} SAUCE`);
  if (tool === "get_portfolio") {
    const t = (r.tokens ?? []).map((x: any) => `${x.inVault} ${x.token}`).join(", ");
    return log("💰", `Vault: ${t} · session ${r.sessionActive ? "active" : "OFF"} · strikes ${r.strikes}`);
  }
  if (tool === "check_trade") return log("🛡️ ", `SwapGuard: ${r.reason}${r.allowed ? ` (${r.expectedOut})` : ` (${r.explanation})`}`);
  if (tool === "trade") {
    if (r.traded) return log("✅", `Traded ${r.sold} → ${r.received}, into the vault · ${r.tx}`);
    if (r.lockedOut) return log("🔒", `BLOCKED (${r.reason}), strike ${r.strikes}: SwapGuard LOCKED THE AGENT OUT · ${r.tx}`);
    return log("⛔", `BLOCKED by SwapGuard: ${r.reason} (${r.explanation})${r.strikes ? `, strike ${r.strikes}` : ""}${r.tx ? ` · ${r.tx}` : ""}`);
  }
  if (tool === "ask_owner_approval") return log("🙋", `Asked the owner (request #${r.requestId}) · ${r.tx}`);
  log("↩️ ", text.slice(0, 200));
}
