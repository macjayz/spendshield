/**
 * Read agent names through ENS's Universal Resolver (ENSv2, Sepolia), the way any client would.
 */
import { decodeFunctionResult, encodeFunctionData, namehash, parseAbi, toHex, type Address, type Hex } from "viem";
import { ENS, HEDERA_TESTNET_CHAIN_ID, coinTypeFor, dnsEncode, erc7930, sepoliaClient } from "./config";

const universalAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const dataAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);

const text = (name: string, key: string) => sepoliaClient.getEnsText({ name, key, universalResolverAddress: ENS.universalResolver });
const address = (name: string, coinType?: bigint) => sepoliaClient.getEnsAddress({ name, coinType, universalResolverAddress: ENS.universalResolver });

/** ENSIP-24 data record (viem has no helper yet): resolve(name, data(node, key)). */
async function data(name: string, key: string): Promise<Hex | null> {
  try {
    const call = encodeFunctionData({ abi: dataAbi, functionName: "data", args: [namehash(name), key] });
    const [result] = (await sepoliaClient.readContract({ address: ENS.universalResolver, abi: universalAbi, functionName: "resolve", args: [dnsEncode(name), call] })) as [Hex, Address];
    const v = decodeFunctionResult({ abi: dataAbi, functionName: "data", data: result }) as Hex;
    return v === "0x" ? null : v;
  } catch {
    return null;
  }
}

export type AgentProfile = {
  name: string;
  address: Address | null;
  hederaAddress: Address | null;
  context: string | null;
  endpoint: string | null;
  status: string | null;
  policy: Record<string, any> | null;
  acceptsHbarOnHedera: boolean;
};

export async function resolveAgent(name: string): Promise<AgentProfile> {
  const [addr, hederaAddress, context, endpoint, status, policy, pref] = await Promise.all([
    address(name),
    address(name, coinTypeFor(HEDERA_TESTNET_CHAIN_ID)),
    text(name, "agent-context"),
    text(name, "agent-endpoint[web]"),
    text(name, "agent-status"),
    text(name, "swapguard:policy"),
    data(name, "payment-preference"),
  ]);
  return {
    name,
    address: addr,
    hederaAddress,
    context,
    endpoint,
    status,
    policy: policy ? JSON.parse(policy) : null,
    // ENSIP-31: concatenated ERC-7930 entries; native HBAR on Hedera testnet is the chain id with no target.
    acceptsHbarOnHedera: !!pref && splitErc7930(pref).includes(erc7930(HEDERA_TESTNET_CHAIN_ID).toLowerCase()),
  };
}

/** ENSIP-25: is this name linked to that ERC-8004 agent id? */
export async function verifiesAgentId(name: string, registry: Address, agentId: string | bigint) {
  const v = await text(name, `agent-registration[${erc7930(11155111, registry)}][${agentId}]`);
  return !!v;
}

function splitErc7930(hex: Hex): string[] {
  const b = hex.slice(2);
  const out: string[] = [];
  let i = 0;
  while (i + 10 <= b.length) {
    const refLen = parseInt(b.slice(i + 8, i + 10), 16) * 2;
    const addrLen = parseInt(b.slice(i + 10 + refLen, i + 12 + refLen), 16) * 2;
    const end = i + 12 + refLen + addrLen;
    out.push("0x" + b.slice(i, end).toLowerCase());
    i = end;
  }
  return out;
}
export { toHex };
