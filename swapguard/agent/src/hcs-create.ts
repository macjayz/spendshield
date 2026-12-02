/**
 * Creates the agent's decision-log topic on the Hedera Consensus Service and saves its id to swapguard/.env.
 * The owner creates and administers the topic; only the agent's key can write to it.
 *
 *   pnpm hcs:create
 */
import { appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { AccountId, Client, PrivateKey, TopicCreateTransaction } from "@hashgraph/sdk";
import { AGENT, OWNER, accountIdOf, agentKey, hashscanTopic, ownerKey } from "./hedera";

if (process.env.HCS_TOPIC_ID) {
  console.log(`Topic already set: ${process.env.HCS_TOPIC_ID} (${hashscanTopic(process.env.HCS_TOPIC_ID)})`);
  process.exit(0);
}

const ownerId = AccountId.fromString(await accountIdOf(OWNER));
const ownerPriv = PrivateKey.fromStringECDSA(ownerKey.slice(2));
const agentPub = PrivateKey.fromStringECDSA(agentKey.slice(2)).publicKey;
const client = Client.forTestnet().setOperator(ownerId, ownerPriv);

const tx = await new TopicCreateTransaction()
  .setTopicMemo(`SwapGuard decision log · agent ${AGENT}`)
  .setAdminKey(ownerPriv.publicKey)
  .setSubmitKey(agentPub)
  .execute(client);
const topicId = (await tx.getReceipt(client)).topicId!.toString();
client.close();

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../.env");
appendFileSync(envFile, `HCS_TOPIC_ID=${topicId}\n`);
console.log(`Created topic ${topicId}: ${hashscanTopic(topicId)}`);
