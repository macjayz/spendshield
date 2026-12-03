/**
 * ENSv2 (beta) on Sepolia: contract addresses from https://docs.ens.domains/learn/deployments ("Sepolia (ENSv2)"),
 * role bits from the Enhanced Access Control docs, and the demo's wallets and clients.
 */
import { createPublicClient, createWalletClient, fallback, getAddress, http, toHex, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

// Tenderly's gateway rejects factory deploys ("Request exceeds defined limit"), so ENS uses these.
const RPCS = (process.env.ENS_SEPOLIA_RPCS ?? "https://ethereum-sepolia-rpc.publicnode.com,https://1rpc.io/sepolia").split(",");
const transport = () => fallback(RPCS.map((u) => http(u.trim())));
export const ENS = {
  ethRegistry: getAddress("0xd4ebcbbdf463c9c45784603db0ddd499bc44a8b4"),
  userRegistryImpl: getAddress("0x9bd8a88719068d09ecee662f36c0e3856708366a"),
  permissionedResolverImpl: getAddress("0x115eb53f0c60696633855f90b138178fb40b2b2c"),
  verifiableFactory: getAddress("0xda70306c98e97ece36f997a21368e53298572991"),
  universalResolver: getAddress("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"),
};
/** ERC-8004 IdentityRegistry on Sepolia (proxy). */
export const ERC8004_IDENTITY = getAddress("0x8004A818BFB912233c491871b3d84c89A494BD9e");

/** The owner's name. Agent names are subnames: trader.<PARENT>, news.<PARENT>. */
export const PARENT = process.env.ENS_PARENT ?? "jayces.eth";
export const PARENT_LABEL = PARENT.split(".")[0];

// Enhanced Access Control: one nybble per role; the admin variant is the role << 128.
const admin = (r: bigint) => r << 128n;
export const REG = {
  REGISTRAR: 1n << 0n,
  SET_PARENT: 1n << 8n,
  UNREGISTER: 1n << 12n,
  RENEW: 1n << 16n,
  SET_SUBREGISTRY: 1n << 20n,
  SET_RESOLVER: 1n << 24n,
  CAN_TRANSFER_ADMIN: admin(1n << 28n),
  admin,
};
export const RES = { SET_ADDRESS: 1n << 0n, SET_TEXT: 1n << 4n, SET_DATA: 1n << 24n };
export const ALL_ROLES = BigInt("0x" + "1".repeat(64));

/** ENSIP-11 coin type for an EVM chain: 0x80000000 | chainId. Hedera testnet EVM is chain 296. */
export const coinTypeFor = (chainId: number) => BigInt((0x80000000 | chainId) >>> 0);
export const HEDERA_TESTNET_CHAIN_ID = 296;

export const sepoliaClient = createPublicClient({ chain: sepolia, transport: transport() });
export const sepoliaWallet = (key: Hex) => createWalletClient({ account: privateKeyToAccount(key), chain: sepolia, transport: transport() });

/** DNS wire-format name (what ENSv2 resolver setters take), e.g. "trader.jayces.eth". */
export function dnsEncode(name: string): Hex {
  const parts = name.split(".").map((l) => new TextEncoder().encode(l));
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length + 1, 1));
  let i = 0;
  for (const p of parts) {
    out[i++] = p.length;
    out.set(p, i);
    i += p.length;
  }
  return toHex(out);
}

/** ERC-7930 interoperable address on an EVM chain (eip155). Without a target: the chain itself / its native asset. */
export function erc7930(chainId: number, target?: string): Hex {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const addr = target ? target.toLowerCase().replace(/^0x/, "") : "";
  const len = (n: number) => n.toString(16).padStart(2, "0");
  return `0x0001` + `0000` + len(ref.length / 2) + ref + len(addr.length / 2) + addr as Hex;
}
