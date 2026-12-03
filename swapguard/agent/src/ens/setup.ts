/**
 * One-time ENSv2 setup for agent names under the owner's name (default jayces.eth), on Sepolia:
 *
 *   1. Deploys a subname registry (UserRegistry proxy) for the name. The name's owner gets every role; the
 *      SwapGuard owner key gets only registrar rights (register / renew / unregister / set resolver).
 *      That's Enhanced Access Control: the human keeps the name, the guard's key can only issue agent names.
 *   2. Prints the single transaction the name's owner must sign to attach that registry to the name.
 *
 *   pnpm ens:setup
 */
import { appendFileSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { encodeAbiParameters, encodeFunctionData, keccak256, namehash, parseEventLogs, stringToHex, type Address, type Hex } from "viem";
import ethRegistryAbi from "./abi/PermissionedRegistry.json" with { type: "json" };
import userRegistryAbi from "./abi/UserRegistry.json" with { type: "json" };
import factoryAbi from "./abi/VerifiableFactory.json" with { type: "json" };
import { ALL_ROLES, ENS, PARENT, PARENT_LABEL, REG, sepoliaClient, sepoliaWallet } from "./config";

const envFile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../.env");
const ownerKey = process.env.DEMO_OWNER_KEY as Hex;
const guardOwner = sepoliaWallet(ownerKey);

const nameOwner = (await sepoliaClient.readContract({ address: ENS.ethRegistry, abi: ethRegistryAbi, functionName: "findOwner", args: [PARENT_LABEL] })) as Address;
const current = (await sepoliaClient.readContract({ address: ENS.ethRegistry, abi: ethRegistryAbi, functionName: "getSubregistry", args: [PARENT_LABEL] })) as Address;
console.log(`${PARENT} owner: ${nameOwner} · subregistry: ${current}`);

let registry = process.env.ENS_SUBREGISTRY as Address | undefined;
if (!registry) {
  const salt = BigInt(keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }], [keccak256(stringToHex("UserRegistry")), namehash(PARENT), 0n])));
  const init = encodeFunctionData({
    abi: userRegistryAbi,
    functionName: "initialize",
    args: [[
      { account: nameOwner, roleBitmap: ALL_ROLES },
      { account: guardOwner.account.address, roleBitmap: REG.REGISTRAR | REG.RENEW | REG.UNREGISTER | REG.SET_RESOLVER | REG.SET_PARENT },
    ]],
  });
  const hash = await guardOwner.writeContract({ address: ENS.verifiableFactory, abi: factoryAbi, functionName: "deployProxy", args: [ENS.userRegistryImpl, salt, init] });
  const receipt = await sepoliaClient.waitForTransactionReceipt({ hash });
  const ev = (parseEventLogs({ abi: factoryAbi, logs: receipt.logs }) as any[]).find((e) => e.eventName === "ProxyDeployed");
  registry = ev.args.proxyAddress as Address;
  appendFileSync(envFile, `\nENS_SUBREGISTRY=${registry}\n`);
  console.log(`✅ subname registry for ${PARENT}: ${registry} (tx ${hash})`);

  // Point the registry at its parent so names under it know their full name.
  const h2 = await guardOwner.writeContract({ address: registry, abi: userRegistryAbi, functionName: "setParent", args: [ENS.ethRegistry, PARENT_LABEL] });
  await sepoliaClient.waitForTransactionReceipt({ hash: h2 });
  console.log(`✅ parent set to ${ENS.ethRegistry} / "${PARENT_LABEL}"`);
}

if (current.toLowerCase() === registry.toLowerCase()) {
  console.log(`✅ ${PARENT} already uses ${registry}. Next: pnpm ens:publish`);
} else {
  const tokenId = BigInt(keccak256(stringToHex(PARENT_LABEL)));
  console.log(`\nNow the owner of ${PARENT} (${nameOwner}) signs one transaction to attach it:\n`);
  console.log(`cast send ${ENS.ethRegistry} "setSubregistry(uint256,address)" ${tokenId} ${registry} --rpc-url sepolia --account <keystore>\n`);
}
