/**
 * The decision log on the Hedera Consensus Service. Every time the agent decides something (trade, approval
 * request) its reason goes on the topic first, then the on-chain outcome with the transaction link.
 * The outcome comes from the transaction receipt, not from the model, so the log can't be talked into lying.
 */
import { AccountId, Client, PrivateKey, TopicId, TopicMessageSubmitTransaction } from "@hashgraph/sdk";
import { AGENT, accountIdOf, agentKey, hashscanTopic } from "./hedera";

let client: Client | undefined;

async function agentClient(): Promise<Client> {
  if (client) return client;
  const id = AccountId.fromString(await accountIdOf(AGENT));
  client = Client.forTestnet().setOperator(id, PrivateKey.fromStringECDSA(agentKey.slice(2)));
  return client;
}

export const topicId = () => process.env.HCS_TOPIC_ID?.trim() || undefined;

/** Writes one JSON entry to the decision topic. Returns its sequence number, or undefined when no topic is set. */
export async function logDecision(entry: Record<string, unknown>): Promise<{ seq: string; url: string } | undefined> {
  const id = topicId();
  if (!id) return undefined;
  const message = JSON.stringify({ v: 1, at: new Date().toISOString(), agent: AGENT, ...entry });
  const c = await agentClient();
  const resp = await new TopicMessageSubmitTransaction({ topicId: TopicId.fromString(id), message }).execute(c);
  const receipt = await resp.getReceipt(c);
  return { seq: receipt.topicSequenceNumber?.toString() ?? "?", url: hashscanTopic(id) };
}

export function closeHcs() {
  client?.close();
  client = undefined;
}
