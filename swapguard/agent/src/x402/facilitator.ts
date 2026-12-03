/**
 * Self-hosted x402 facilitator for Hedera (official @x402/hedera "exact" scheme).
 * The buyer signs a native HBAR TransferTransaction (buyer → seller); the facilitator checks it against the
 * payment requirements, co-signs as fee payer and submits it. It never holds the buyer's funds, and the
 * news server never holds this key.
 *
 *   GET /supported   POST /verify   POST /settle   GET /health
 *   pnpm x402:facilitator
 */
import { createServer, type Server } from "node:http";
import { x402Facilitator } from "@x402/core/facilitator";
import {
  PrivateKey,
  createHederaClient,
  createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction,
  createHederaVerifyPayerSignature,
  toFacilitatorHederaSigner,
} from "@x402/hedera";
import { ExactHederaScheme } from "@x402/hedera/exact/facilitator";
import { X402_NETWORK } from "./config";

const log = (msg: string) => process.stderr.write(`💳  facilitator: ${msg}\n`);

export function startFacilitator(port = Number(process.env.FACILITATOR_PORT ?? 4020)): Promise<Server> {
  const accountId = process.env.FACILITATOR_ACCOUNT_ID?.trim();
  const rawKey = process.env.FACILITATOR_PRIVATE_KEY?.trim();
  if (!accountId || !rawKey) throw new Error("Missing FACILITATOR_ACCOUNT_ID / FACILITATOR_PRIVATE_KEY (run pnpm x402:create-facilitator)");

  const signer = toFacilitatorHederaSigner({
    getAddresses: () => [accountId],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction((network) => createHederaClient(network), PrivateKey.fromStringECDSA(rawKey)),
    verifyPayerSignature: createHederaVerifyPayerSignature(),
    preflightTransfer: createHederaPreflightTransfer(), // mirror-node balance check before settling
  });
  const facilitator = new x402Facilitator().register(X402_NETWORK, new ExactHederaScheme(signer));

  const server = createServer(async (req, res) => {
    const send = (status: number, body: unknown) => res.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    try {
      if (req.method === "GET" && req.url === "/health") return send(200, { ok: true, feePayer: accountId });
      if (req.method === "GET" && req.url === "/supported") return send(200, facilitator.getSupported());
      if (req.method === "POST" && (req.url === "/verify" || req.url === "/settle")) {
        let raw = "";
        for await (const chunk of req) raw += chunk;
        const { paymentPayload, paymentRequirements } = JSON.parse(raw);
        if (req.url === "/verify") {
          const r = await facilitator.verify(paymentPayload, paymentRequirements);
          log(`verify ${r.isValid ? "ok" : `rejected: ${r.invalidReason}`}`);
          return send(200, r);
        }
        const r = await facilitator.settle(paymentPayload, paymentRequirements);
        log(r.success ? `settled ${r.transaction}` : `settle failed: ${r.errorReason}`);
        return send(200, r);
      }
      send(404, { error: "not found" });
    } catch (e) {
      log(`error: ${e instanceof Error ? e.message : e}`);
      send(500, { error: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise((resolve) =>
    server.listen(port, () => {
      log(`listening on http://localhost:${port} · fee payer ${accountId} · ${X402_NETWORK}`);
      resolve(server);
    }),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await startFacilitator();
