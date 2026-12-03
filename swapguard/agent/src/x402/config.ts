/** Shared x402 settings for the news feed, the facilitator and the agent. */
export const X402_NETWORK = "hedera:testnet" as const;
export const HBAR = "0.0.0"; // native HBAR, amounts in tinybars
export const FACILITATOR_URL = process.env.FACILITATOR_URL ?? "http://localhost:4020";
export const NEWS_PAY_TO = process.env.NEWS_PAY_TO_ACCOUNT ?? "0.0.11597715"; // the news seller's Hedera account
export const NEWS_PRICE_TINYBAR = process.env.NEWS_PRICE_TINYBAR ?? "10000000"; // 0.1 HBAR
/** The agent refuses any single x402 payment above this, whatever a server asks for. */
export const AGENT_MAX_PER_PAYMENT_TINYBAR = process.env.AGENT_MAX_PER_PAYMENT_TINYBAR ?? "20000000"; // 0.2 HBAR
export const tinybarToHbar = (t: string | number | bigint) => `${Number(t) / 1e8} HBAR`;
