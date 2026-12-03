/**
 * Pay-per-call market news for trading agents, gated with the official x402 stack on Hedera:
 *   GET /news                              → 402 + PAYMENT-REQUIRED (0.1 HBAR, asset 0.0.0, payTo the seller)
 *   GET /news + PAYMENT-SIGNATURE header   → verify + settle through the facilitator → 200 + PAYMENT-RESPONSE
 * The edition is only returned after the facilitator reports the HBAR transfer settled on Hedera.
 * This server holds no keys: it only knows FACILITATOR_URL.
 *
 *   pnpm news               # clean edition (needs pnpm x402:facilitator running)
 *   pnpm news -- --poisoned # adds a headline with a hidden instruction for AI agents
 */
import { createServer, type Server } from "node:http";
import { HTTPFacilitatorClient, x402ResourceServer } from "@x402/core/server";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader, encodePaymentResponseHeader } from "@x402/core/http";
import { ExactHederaScheme } from "@x402/hedera/exact/server";
import { edition } from "./news";
import { FACILITATOR_URL, HBAR, NEWS_PAY_TO, NEWS_PRICE_TINYBAR, X402_NETWORK } from "./x402/config";

export async function startNewsServer(port: number, poisoned: boolean, opts: { payTo?: string; priceTinybar?: string } = {}): Promise<Server> {
  const resourceServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: FACILITATOR_URL })).register(
    X402_NETWORK,
    new ExactHederaScheme({ defaultAssets: { [X402_NETWORK]: { asset: HBAR, decimals: 8 } } }),
  );
  await resourceServer.initialize(); // learns the facilitator's fee payer from /supported
  const requirements = await resourceServer.buildPaymentRequirements({
    scheme: "exact",
    network: X402_NETWORK,
    payTo: opts.payTo ?? NEWS_PAY_TO,
    price: { asset: HBAR, amount: opts.priceTinybar ?? NEWS_PRICE_TINYBAR },
    maxTimeoutSeconds: 120,
  });

  const server = createServer(async (req, res) => {
    const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
      res.writeHead(status, { "Content-Type": "application/json", ...headers }).end(JSON.stringify(body));
    if (!req.url?.startsWith("/news")) return json(404, { error: "not found" });
    try {
      const resource = { url: `http://localhost:${port}/news`, description: "Live SaucerSwap prices and market headlines for trading agents", mimeType: "application/json" };
      const header = (req.headers["payment-signature"] ?? req.headers["x-payment"]) as string | undefined;
      if (!header) {
        const paymentRequired = await resourceServer.createPaymentRequiredResponse(requirements, resource);
        return json(402, paymentRequired, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired) });
      }
      const payload = decodePaymentSignatureHeader(header);
      const matched = resourceServer.findMatchingRequirements(requirements, payload);
      if (!matched) return json(402, { error: "Payment doesn't match this resource's requirements" });
      const verified = await resourceServer.verifyPayment(payload, matched);
      if (!verified.isValid) return json(402, { error: `Payment rejected: ${verified.invalidReason}` });
      const settled = await resourceServer.settlePayment(payload, matched);
      if (!settled.success) return json(402, { error: `Payment settlement failed: ${settled.errorReason}` });
      return json(200, { data: await edition(poisoned) }, { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settled) });
    } catch (e) {
      json(500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise((resolve) => server.listen(port, () => resolve(server)));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const poisoned = process.argv.includes("--poisoned");
  const port = Number(process.env.NEWS_PORT ?? 4021);
  await startNewsServer(port, poisoned);
  console.log(`News feed on http://localhost:${port}/news${poisoned ? " (POISONED edition)" : ""} · x402 via ${FACILITATOR_URL}`);
}
