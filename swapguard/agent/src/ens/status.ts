/**
 * The agent publishes its own status on its ENS name: the one record SwapGuard's owner let it write
 * (Enhanced Access Control). Anyone resolving trader.<parent> sees whether it is trading or locked out.
 */
import type { Address, Hex } from "viem";
import { agentKey } from "../hedera";
import resolverAbi from "./abi/PermissionedResolver.json" with { type: "json" };
import { ENS, dnsEncode, sepoliaClient, sepoliaWallet } from "./config";

export async function publishStatus(name: string, status: string): Promise<Hex> {
  const resolver = (await sepoliaClient.getEnsResolver({ name, universalResolverAddress: ENS.universalResolver })) as Address;
  const hash = await sepoliaWallet(agentKey).writeContract({ address: resolver, abi: resolverAbi, functionName: "setText", args: [dnsEncode(name), "agent-status", status] });
  await sepoliaClient.waitForTransactionReceipt({ hash });
  return hash;
}
