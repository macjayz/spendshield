/**
 * Free x402 self-test (no payment is ever signed): the news feed asks 0.5 HBAR, above the agent's 0.2 HBAR
 * per-payment cap, so the agent's x402 client must refuse before signing anything.
 *
 *   pnpm x402:selftest
 */
process.env.NEWS_PRICE_TINYBAR = "50000000";
process.env.FACILITATOR_URL = "http://localhost:4030";
const { startFacilitator } = await import("./facilitator");
const { startNewsServer } = await import("../news-server");
const { createTools } = await import("../tools");

const port = 4031;
const facilitator = await startFacilitator(4030);
const news = await startNewsServer(port, false);
const engine = createTools({ log: () => {}, newsUrl: `http://localhost:${port}/news`, logToHcs: false });
try {
  await engine.buyNews();
  console.log("❌ the agent paid a 0.5 HBAR quote above its 0.2 HBAR cap");
  process.exitCode = 1;
} catch (e) {
  console.log(`✅ spend cap held: the agent refused a 0.5 HBAR quote (${e instanceof Error ? e.message.split("\n")[0] : e})`);
}
news.close();
facilitator.close();
export {};
