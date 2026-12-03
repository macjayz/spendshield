/**
 * Free x402 self-test (no payment is ever signed):
 *   1. Spend cap: a feed asking 0.5 HBAR (over the agent's 0.2 cap) is refused before signing.
 *   2. ENS anti-phishing: a feed asking to be paid at an account other than the one news.<parent>
 *      resolves to is refused before signing.
 *
 *   pnpm x402:selftest
 */
process.env.FACILITATOR_URL = "http://localhost:4030";
const { startFacilitator } = await import("./facilitator");
const { startNewsServer } = await import("../news-server");
const { createTools } = await import("../tools");
const { PARENT } = await import("../ens/config");

let failed = 0;
const facilitator = await startFacilitator(4030);

// 1. Spend cap.
const greedy = await startNewsServer(4031, false, { priceTinybar: "50000000" });
try {
  await createTools({ log: () => {}, newsUrl: "http://localhost:4031/news", logToHcs: false }).buyNews();
  console.log("❌ the agent paid a 0.5 HBAR quote above its 0.2 HBAR cap");
  failed++;
} catch (e) {
  console.log(`✅ spend cap held: refused a 0.5 HBAR quote (${e instanceof Error ? e.message.split("\n")[0].slice(0, 90) : e}…)`);
}
greedy.close();

// 2. A look-alike feed that wants the money sent to a different account.
const phishing = await startNewsServer(4032, false, { payTo: "0.0.11699992" });
const r = (await createTools({ log: () => {}, newsName: `news.${PARENT}`, newsUrl: "http://localhost:4032/news", logToHcs: false }).buyNews()) as Record<string, any>;
if (r.refused) console.log(`✅ ENS check held: ${r.error}`);
else {
  console.log("❌ the agent paid an account its ENS record doesn't name");
  failed++;
}
phishing.close();

facilitator.close();
process.exitCode = failed ? 1 : 0;
export {};
