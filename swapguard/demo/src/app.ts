/**
 * SwapGuard live: everything on this page is read in the browser, from public RPCs, at load time.
 * The only inputs are two ENS names (?trader=…&news=…). Every address, limit and log topic comes from their records.
 */
import {
  createPublicClient,
  decodeFunctionResult,
  encodeFunctionData,
  erc20Abi,
  fallback,
  formatUnits,
  getAddress,
  http,
  keccak256,
  namehash,
  parseAbi,
  toHex,
  type Address,
  type Hex,
} from "viem";
import { hederaTestnet, sepolia } from "viem/chains";

// ---------- config: only protocol constants, nothing about this demo ----------
const UNIVERSAL_RESOLVER = getAddress("0xeEeEEEeE14D718C2B47D9923Deab1335E144EeEe"); // ENSv2 Sepolia
const MIRROR = "https://testnet.mirrornode.hedera.com/api/v1";
const HEDERA_CHAIN_ID = 296;
const HEDERA_COIN = BigInt((0x80000000 | HEDERA_CHAIN_ID) >>> 0); // ENSIP-11
const SET_TEXT = 1n << 4n;
const SET_ADDRESS = 1n << 0n;
const REASONS = ["OK", "Frozen", "NoSession", "Expired", "ZeroAmount", "SameToken", "SellNotAllowed", "BuyNotAllowed", "OverPerSwapCap", "OverDailyCap", "NoPool", "RefAlreadyUsed", "InsufficientBalance"];

const params = new URLSearchParams(location.search);
const TRADER = params.get("trader")?.trim() || "trader.jayces.eth";
const NEWS = params.get("news")?.trim() || "news.jayces.eth";

const eth = createPublicClient({
  chain: sepolia,
  // 1rpc and drpc stopped serving free Sepolia eth_call (Dec 6), so these three are the working public ones.
  transport: fallback([http("https://sepolia.gateway.tenderly.co"), http("https://ethereum-sepolia-rpc.publicnode.com"), http("https://sepolia.rpc.thirdweb.com")], { retryCount: 2 }),
});
const hedera = createPublicClient({ chain: hederaTestnet, transport: http("https://testnet.hashio.io/api") });

const resolverAbi = parseAbi([
  "function hasRoles(uint256 resource, uint256 roleBitmap, address account) view returns (bool)",
  "function roles(uint256 resource, address account) view returns (uint256)",
]);
const universalAbi = parseAbi(["function resolve(bytes name, bytes data) view returns (bytes, address)"]);
const dataAbi = parseAbi(["function data(bytes32 node, string key) view returns (bytes)"]);
const identityAbi = parseAbi(["function ownerOf(uint256) view returns (address)", "function tokenURI(uint256) view returns (string)"]);
const guardAbi = parseAbi([
  "struct Session { uint64 expiresAt; uint16 maxSlippageBps; uint32 epoch; bool active; }",
  "struct SellLimit { address token; uint128 maxPerSwap; uint128 maxPerDay; }",
  "function sessionOf(address owner, address agent) view returns (Session)",
  "function strikesOf(address owner, address agent) view returns (uint32)",
  "function tripwireOf(address owner) view returns (uint8 maxStrikes, uint32 window)",
  "function frozen(address owner) view returns (bool)",
  "function balanceOf(address owner, address token) view returns (uint256)",
  "function sellLimitOf(address owner, address agent, address token) view returns (SellLimit)",
  "function remainingToday(address owner, address agent, address token) view returns (uint256)",
  "function canBuy(address owner, address agent, address token) view returns (bool)",
]);

// ---------- helpers ----------
const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;
const esc = (s: unknown) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const short = (a: string) => (a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a);
const etherscan = (a: string) => `https://sepolia.etherscan.io/address/${a}`;
const hashscanContract = (a: string) => `https://hashscan.io/testnet/contract/${a}`;
const hashscanAccount = (a: string) => `https://hashscan.io/testnet/account/${a}`;
const ensApp = (n: string) => `https://sepolia.app.ens.domains/${n}`;
const link = (href: string, text: string, cls = "mono") => `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${esc(text)}</a>`;
const ago = (d: Date) => {
  const s = Math.round((Date.now() - d.getTime()) / 1000);
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
};
const fmt = (n: string) => {
  const x = Number(n);
  return x >= 1000 ? x.toLocaleString("en", { maximumFractionDigits: 2 }) : x.toLocaleString("en", { maximumFractionDigits: 4 });
};

function dnsEncode(name: string): Hex {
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
function erc7930(chainId: number, target?: string): string {
  let ref = chainId.toString(16);
  if (ref.length % 2) ref = "0" + ref;
  const addr = target ? target.toLowerCase().replace(/^0x/, "") : "";
  const len = (n: number) => n.toString(16).padStart(2, "0");
  return `0x0001` + `0000` + len(ref.length / 2) + ref + len(addr.length / 2) + addr;
}
function splitErc7930(hex: string): string[] {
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

const text = (name: string, key: string) => eth.getEnsText({ name, key, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
const addr = (name: string, coinType?: bigint) => eth.getEnsAddress({ name, coinType, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null);
async function data(name: string, key: string): Promise<Hex | null> {
  try {
    const call = encodeFunctionData({ abi: dataAbi, functionName: "data", args: [namehash(name), key] });
    const [result] = (await eth.readContract({ address: UNIVERSAL_RESOLVER, abi: universalAbi, functionName: "resolve", args: [dnsEncode(name), call] })) as [Hex, Address];
    const v = decodeFunctionResult({ abi: dataAbi, functionName: "data", data: result }) as Hex;
    return v === "0x" ? null : v;
  } catch {
    return null;
  }
}
async function mirror<T = any>(path: string): Promise<T> {
  const r = await fetch(`${MIRROR}${path}`);
  if (!r.ok) throw new Error(`mirror node ${r.status}`);
  return r.json();
}

// ---------- ENS ----------
type Profile = Awaited<ReturnType<typeof loadProfile>>;
async function loadProfile(name: string) {
  const [address, hederaAddress, context, endpoint, status, policyText, description, resolver, pref] = await Promise.all([
    addr(name),
    addr(name, HEDERA_COIN),
    text(name, "agent-context"),
    text(name, "agent-endpoint[web]"),
    text(name, "agent-status"),
    text(name, "swapguard:policy"),
    text(name, "description"),
    eth.getEnsResolver({ name, universalResolverAddress: UNIVERSAL_RESOLVER }).catch(() => null),
    data(name, "payment-preference"),
  ]);
  let policy: any = null;
  try {
    policy = policyText ? JSON.parse(policyText) : null;
  } catch {}
  const prefs = pref ? splitErc7930(pref) : [];
  return { name, address, hederaAddress, context, endpoint, status, policy, description, resolver, prefs, acceptsHbar: prefs.includes(erc7930(HEDERA_CHAIN_ID)) };
}

type Check = { ok: boolean; label: string; detail: string };
async function proofs(trader: Profile): Promise<Check[]> {
  const p = trader.policy;
  const out: Check[] = [];
  const agent = trader.address;
  out.push({ ok: !!agent, label: "Name resolves", detail: agent ? `${trader.name} → ${link(etherscan(agent), short(agent))}` : "no address record" });
  out.push({
    ok: !!agent && !!trader.hederaAddress && agent.toLowerCase() === trader.hederaAddress.toLowerCase(),
    label: "Same agent on Hedera",
    detail: trader.hederaAddress ? `ENSIP-11 coin ${HEDERA_COIN} → ${link(hashscanAccount(trader.hederaAddress), short(trader.hederaAddress))}` : "no Hedera address",
  });
  out.push({
    ok: !!p && !!agent && p.agent?.toLowerCase() === agent.toLowerCase(),
    label: "Policy names this agent",
    detail: p ? `swapguard:policy → guard ${link(hashscanContract(p.guard), short(p.guard))}` : "no swapguard:policy record",
  });

  if (p?.identity?.registry && p.identity.agentId && agent) {
    const { registry, agentId, chainId } = p.identity;
    const key = `agent-registration[${erc7930(chainId, registry)}][${agentId}]`;
    const [linked, owner] = await Promise.all([
      text(trader.name, key),
      eth.readContract({ address: registry, abi: identityAbi, functionName: "ownerOf", args: [BigInt(agentId)] }).catch(() => null),
    ]);
    out.push({ ok: !!linked, label: "ENSIP-25 link", detail: `ERC-8004 agent ${link(`https://sepolia.etherscan.io/token/${registry}?a=${agentId}`, `#${agentId}`)}` });
    out.push({ ok: !!owner && owner.toLowerCase() === agent.toLowerCase(), label: "ERC-8004 identity owned by agent", detail: owner ? `ownerOf(${agentId}) = ${short(owner)}` : "not found" });
  }

  if (trader.resolver && agent) {
    const statusRes = BigInt(keccak256(toHex("agent-status")));
    const [canStatus, rootText, rootAddr] = await Promise.all([
      eth.readContract({ address: trader.resolver, abi: resolverAbi, functionName: "hasRoles", args: [statusRes, SET_TEXT, agent] }).catch(() => false),
      eth.readContract({ address: trader.resolver, abi: resolverAbi, functionName: "hasRoles", args: [0n, SET_TEXT, agent] }).catch(() => true),
      eth.readContract({ address: trader.resolver, abi: resolverAbi, functionName: "hasRoles", args: [0n, SET_ADDRESS, agent] }).catch(() => true),
    ]);
    out.push({ ok: !!canStatus, label: "Agent can write its status", detail: `EAC: setText role on "agent-status" only · resolver ${link(etherscan(trader.resolver), short(trader.resolver))}` });
    out.push({ ok: !rootText && !rootAddr, label: "Agent cannot edit its own rules", detail: "No root setText or setAddr role, so policy and addresses stay with the owner" });
  }
  return out;
}

// ---------- Hedera ----------
async function loadVault(p: any) {
  const owner = getAddress(p.owner), agent = getAddress(p.agent), guard = getAddress(p.guard);
  const g = <T>(functionName: any, args: any[]) => hedera.readContract({ address: guard, abi: guardAbi, functionName, args } as any) as Promise<T>;
  const tokens: { token: string; address: Address }[] = [...(p.sell ?? []), ...(p.buy ?? [])].filter((t: any, i: number, a: any[]) => a.findIndex((x) => x.address === t.address) === i);
  const [session, strikes, trip, isFrozen, ...rest] = await Promise.all([
    g<any>("sessionOf", [owner, agent]),
    g<number>("strikesOf", [owner, agent]),
    g<[number, number]>("tripwireOf", [owner]),
    g<boolean>("frozen", [owner]),
    ...tokens.map(async (t) => {
      const a = getAddress(t.address);
      const [decimals, bal, limit, left, buy] = await Promise.all([
        hedera.readContract({ address: a, abi: erc20Abi, functionName: "decimals" }),
        g<bigint>("balanceOf", [owner, a]),
        g<any>("sellLimitOf", [owner, agent, a]),
        g<bigint>("remainingToday", [owner, agent, a]),
        g<boolean>("canBuy", [owner, agent, a]),
      ]);
      return {
        symbol: t.token,
        address: a,
        balance: formatUnits(bal, decimals),
        maxPerTrade: limit.maxPerSwap > 0n ? formatUnits(limit.maxPerSwap, decimals) : null,
        maxPerDay: limit.maxPerDay > 0n ? formatUnits(limit.maxPerDay, decimals) : null,
        leftToday: limit.maxPerDay > 0n ? formatUnits(left, decimals) : null,
        canBuy: buy,
      };
    }),
  ]);
  return {
    guard,
    owner,
    agent,
    active: session.active && Number(session.expiresAt) * 1000 > Date.now() && !isFrozen,
    frozen: isFrozen,
    expires: new Date(Number(session.expiresAt) * 1000),
    slippage: session.maxSlippageBps / 100,
    strikes,
    maxStrikes: trip[0],
    windowMins: Math.round(trip[1] / 60),
    tokens: rest as any[],
  };
}

async function loadLog(topic: string, limit = 40) {
  const r = await mirror<{ messages: any[] }>(`/topics/${topic}/messages?order=desc&limit=${limit}`);
  return r.messages
    .map((m) => {
      try {
        const body = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(m.message), (c) => c.charCodeAt(0))));
        return { seq: m.sequence_number as number, at: new Date(Number(m.consensus_timestamp.split(".")[0]) * 1000), body };
      } catch {
        return null;
      }
    })
    .filter(Boolean) as { seq: number; at: Date; body: any }[];
}

// ---------- render ----------
function errorBox(where: string, e: unknown) {
  const msg = e instanceof Error ? e.message.split("\n")[0] : String(e);
  return `<div class="error" role="alert"><i class="ph ph-warning-circle"></i><div><p class="title-4">Could not read ${esc(where)}</p><p class="caption-2">${esc(msg)}. The public RPC may be busy; reload to try again.</p></div></div>`;
}

function renderHero(trader: Profile, vault: Awaited<ReturnType<typeof loadVault>> | null) {
  const pill = $("#status-pill");
  if (!vault) {
    pill.className = "pill pill-muted";
    pill.innerHTML = `<span class="dot"></span>Reading status`;
    return;
  }
  const state = vault.frozen ? ["pill-bad", "Owner froze all agents"] : vault.active ? ["pill-ok", `Session active · ${vault.strikes} of ${vault.maxStrikes} strikes`] : ["pill-bad", "Agent locked out"];
  pill.className = `pill ${state[0]}`;
  pill.innerHTML = `<span class="dot"></span>${esc(state[1])}`;
  $("#agent-name").textContent = trader.name;
}

function renderAgents(trader: Profile, news: Profile, checks: Check[]) {
  const row = (k: string, v: string) => `<div class="kv"><dt class="caption-5">${esc(k)}</dt><dd class="body-6">${v}</dd></div>`;
  const statusLine = trader.status ? esc(trader.status) : `<span class="muted">not set</span>`;
  $("#agent-cards").innerHTML = `
    <article class="card reveal">
      <header class="card-head">
        <span class="icon-chip"><i class="ph ph-robot"></i></span>
        <div><h3 class="title-2">${link(ensApp(trader.name), trader.name, "plain")}</h3><p class="caption-2 muted">${esc(trader.description ?? "Trading agent")}</p></div>
      </header>
      <dl>
        ${row("Address", trader.address ? link(etherscan(trader.address), short(trader.address)) : "none")}
        ${row("agent-status", `<span class="mono">${statusLine}</span><span class="tag">written by the agent</span>`)}
        ${row("Decision log", trader.policy?.decisionLog?.topic ? link(`https://hashscan.io/testnet/topic/${trader.policy.decisionLog.topic}`, `HCS ${trader.policy.decisionLog.topic}`) : "none")}
        ${row("Buys data from", trader.policy?.buysDataFrom ? link(ensApp(trader.policy.buysDataFrom), trader.policy.buysDataFrom) : "none")}
      </dl>
      <ul class="checks">${checks.map((c) => `<li class="${c.ok ? "ok" : "bad"}"><i class="ph ${c.ok ? "ph-check-circle" : "ph-x-circle"}"></i><div><p class="title-4">${esc(c.label)}</p><p class="caption-2 muted">${c.detail}</p></div></li>`).join("")}</ul>
    </article>
    <article class="card reveal">
      <header class="card-head">
        <span class="icon-chip"><i class="ph ph-newspaper"></i></span>
        <div><h3 class="title-2">${link(ensApp(news.name), news.name, "plain")}</h3><p class="caption-2 muted">${esc(news.description ?? "Data seller")}</p></div>
      </header>
      <dl>
        ${row("Pays to (Hedera)", news.hederaAddress ? link(hashscanAccount(news.hederaAddress), short(news.hederaAddress)) : "none")}
        ${row("Endpoint", news.endpoint ? `<span class="mono">${esc(news.endpoint)}</span>${/localhost|127\.0\.0\.1/.test(news.endpoint) ? `<span class="tag">runs beside the agent in the demo</span>` : ""}` : "none")}
        ${row("payment-preference", news.acceptsHbar ? `<span class="mono">HBAR on Hedera testnet</span><span class="tag">ENSIP-31</span>` : news.prefs.length ? `<span class="mono">${esc(news.prefs.join(", "))}</span>` : "none")}
      </dl>
      <div class="note">
        <i class="ph ph-shield-check"></i>
        <p class="body-6">Before paying over x402, the trader resolves this name and refuses any invoice whose <span class="mono">payTo</span> is not the Hedera address above. A spoofed feed gets nothing.</p>
      </div>
      ${news.context ? `<details><summary class="caption-1">agent-context record</summary><pre class="mono">${esc(news.context)}</pre></details>` : ""}
    </article>`;
  observeReveals();
}

function renderVault(v: Awaited<ReturnType<typeof loadVault>>) {
  const stat = (k: string, val: string, sub = "") => `<div class="stat"><p class="caption-5 muted">${esc(k)}</p><p class="heading-6">${val}</p>${sub ? `<p class="caption-5 muted">${sub}</p>` : ""}</div>`;
  const bar = (left: string | null, max: string | null) => {
    if (!left || !max) return "";
    const pct = Math.max(0, Math.min(100, (Number(left) / Number(max)) * 100));
    return `<div class="bar" aria-hidden="true"><span style="transform:scaleX(${pct / 100})"></span></div>`;
  };
  $("#vault").innerHTML = `
    <div class="stats">
      ${stat("Session", v.frozen ? "Frozen" : v.active ? "Active" : "Off", v.active ? `until ${v.expires.toISOString().slice(0, 10)}` : "owner must grant again")}
      ${stat("Strikes", `${v.strikes} / ${v.maxStrikes}`, `lockout within ${v.windowMins} min`)}
      ${stat("Max slippage", `${v.slippage}%`, "checked against the pool")}
    </div>
    <div class="tokens">
      ${v.tokens
        .map(
          (t) => `<div class="token">
          <div class="token-head"><p class="title-3">${esc(t.symbol)}</p><p class="body-5 mono">${fmt(t.balance)}<span class="muted"> in vault</span></p></div>
          <p class="caption-2 muted">${
            t.maxPerTrade
              ? `May sell ${fmt(t.maxPerTrade)} per trade, ${fmt(t.maxPerDay)} per day. ${fmt(t.leftToday)} left today.`
              : t.canBuy
                ? "May buy. Cannot sell."
                : "Not allowed."
          }</p>
          ${bar(t.leftToday, t.maxPerDay)}
        </div>`,
        )
        .join("")}
      <div class="token blocked">
        <div class="token-head"><p class="title-3">Anything else</p><p class="body-5"><i class="ph ph-prohibit"></i></p></div>
        <p class="caption-2 muted">Blocked on chain. Each attempt is a strike.</p>
      </div>
    </div>
    <p class="caption-2 muted foot">Read live from ${link(hashscanContract(v.guard), `SwapGuard ${short(v.guard)}`)} on Hedera testnet. The agent signs trades but the tokens never leave the owner's vault.</p>`;
}

function renderLog(entries: Awaited<ReturnType<typeof loadLog>>, topic: string, known: string[] = []) {
  if (!entries.length) {
    $("#log").innerHTML = `<div class="empty"><i class="ph ph-scroll"></i><p class="title-3">No decisions yet</p><p class="caption-2 muted">Run <span class="mono">pnpm trader</span> and they will appear here.</p></div>`;
    return;
  }
  // Pair each decision with the outcome that follows it.
  const items: string[] = [];
  const sorted = [...entries].sort((a, b) => a.seq - b.seq);
  const used = new Set<number>();
  for (let i = 0; i < sorted.length; i++) {
    const e = sorted[i];
    if (used.has(e.seq)) continue;
    const b = e.body;
    if (b.type === "data_purchase") {
      items.push(row(e, "ph-coins", "neutral", `Bought ${esc(b.what ?? "data")} for ${esc(b.paid)}`, "Paid over x402, settled on Hedera", b.tx));
      continue;
    }
    if (b.type === "decision") {
      // The outcome is the next outcome before the next decision (older entries carry no "action" on outcomes).
      const next = sorted.slice(i + 1);
      const stop = next.findIndex((x) => x.body.type === "decision");
      const out = (stop < 0 ? next : next.slice(0, stop)).find((x) => x.body.type === "outcome" && !used.has(x.seq));
      if (out) used.add(out.seq);
      const o = out?.body;
      const buy = /^0x/.test(b.buy ?? "") ? (known.includes(b.buy.toLowerCase()) ? short(b.buy) : `unapproved token ${short(b.buy)}`) : b.buy;
      const what = b.action === "trade" ? `Trade ${esc(b.amount)} ${esc(b.sell)} → ${esc(buy)}` : esc(b.action);
      if (!o) items.push(row(e, "ph-hourglass", "neutral", what, `Reason: ${esc(b.reason)}`));
      else if (o.traded) items.push(row(e, "ph-check-circle", "ok", `${what}`, `Done: ${esc(o.sold)} → ${esc(o.received)}. Reason given: ${esc(b.reason)}`, o.tx));
      else if (o.lockedOut) items.push(row(e, "ph-lock", "bad", `${what}`, `Blocked (${esc(o.reason)}), strike ${o.strikes}. SwapGuard locked the agent out. Reason given: ${esc(b.reason)}`, o.tx));
      else if (o.result === "blocked" || o.result === "rejected") items.push(row(e, "ph-prohibit", "bad", `${what}`, `Blocked: ${esc(o.explanation ?? o.reason)}${o.strikes ? `, strike ${o.strikes}` : ""}. Reason given: ${esc(b.reason)}`, o.tx));
      else items.push(row(e, "ph-info", "neutral", what, `Reason: ${esc(b.reason)}`, o.tx));
      continue;
    }
  }
  $("#log").innerHTML = items.reverse().slice(0, 14).join("") + `<p class="caption-2 muted foot">Newest first. Every entry is a message on ${link(`https://hashscan.io/testnet/topic/${topic}`, `HCS topic ${topic}`)}, written before and after each tool call by a Hedera Agent Kit hook.</p>`;

  function row(e: { at: Date; seq: number }, icon: string, tone: string, title: string, sub: string, tx?: string) {
    return `<div class="entry ${tone}">
      <i class="ph ${icon}"></i>
      <div class="entry-body"><p class="title-4">${title}</p><p class="caption-2 muted">${sub}</p></div>
      <div class="entry-meta"><p class="caption-5 muted" title="${e.at.toISOString()}">${ago(e.at)}</p>${tx ? link(tx, "tx", "caption-3") : ""}</div>
    </div>`;
  }
}

// ---------- motion ----------
const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
let revealObserver: IntersectionObserver | null = null;
function observeReveals() {
  if (reduced) {
    document.querySelectorAll(".reveal").forEach((el) => el.classList.add("in"));
    return;
  }
  revealObserver ??= new IntersectionObserver(
    (entries) => {
      for (const e of entries) if (e.isIntersecting) {
        e.target.classList.add("in");
        revealObserver!.unobserve(e.target);
      }
    },
    { rootMargin: "0px 0px -10% 0px" },
  );
  document.querySelectorAll(".reveal:not(.in)").forEach((el) => revealObserver!.observe(el));
}
function taglineWords() {
  const el = $("#tagline");
  const lines = el.dataset.text!.split("|");
  el.innerHTML = lines.map((l) => `<span class="line">${l.split(" ").map((w) => `<span class="w">${esc(w)}</span>`).join(" ")}</span>`).join("");
  const words = [...el.querySelectorAll<HTMLElement>(".w")];
  if (reduced) return words.forEach((w) => w.classList.add("on"));
  let ticking = false;
  const update = () => {
    ticking = false;
    const line = innerHeight * 0.62;
    for (const w of words) w.classList.toggle("on", w.getBoundingClientRect().top < line);
  };
  addEventListener("scroll", () => {
    if (!ticking) {
      ticking = true;
      requestAnimationFrame(update);
    }
  }, { passive: true });
  update();
}

// ---------- main ----------
async function main() {
  $("#agent-name").textContent = TRADER;
  document.querySelectorAll<HTMLElement>("[data-ens-link]").forEach((a) => a.setAttribute("href", ensApp(TRADER)));
  taglineWords();
  observeReveals();

  let trader: Profile, news: Profile;
  try {
    [trader, news] = await Promise.all([loadProfile(TRADER), loadProfile(NEWS)]);
    if (!trader.address) throw new Error(`${TRADER} has no address record`);
  } catch (e) {
    $("#agent-cards").innerHTML = errorBox(`ENS records for ${TRADER}`, e);
    $("#vault").innerHTML = errorBox("the vault (needs the ENS policy first)", e);
    $("#log").innerHTML = errorBox("the decision log (needs the ENS policy first)", e);
    return;
  }

  const p = trader.policy;
  const tasks: Promise<unknown>[] = [];
  tasks.push(proofs(trader).then((c) => renderAgents(trader, news, c)).catch((e) => ($("#agent-cards").innerHTML = errorBox("ENS proofs", e))));
  if (p?.guard) {
    tasks.push(
      loadVault(p)
        .then((v) => {
          renderVault(v);
          renderHero(trader, v);
        })
        .catch((e) => ($("#vault").innerHTML = errorBox("the SwapGuard vault on Hedera", e))),
    );
  } else $("#vault").innerHTML = errorBox("the vault", new Error(`${TRADER} has no swapguard:policy record`));
  const topic = p?.decisionLog?.topic;
  if (topic) {
    const known = [...(p.sell ?? []), ...(p.buy ?? [])].map((t: any) => String(t.address).toLowerCase());
    const refresh = () => loadLog(topic).then((l) => renderLog(l, topic, known)).catch((e) => ($("#log").innerHTML = errorBox("the HCS decision log", e)));
    tasks.push(refresh());
    setInterval(refresh, 20_000);
  } else $("#log").innerHTML = errorBox("the decision log", new Error(`${TRADER}'s policy names no HCS topic`));
  await Promise.all(tasks);
}

main();
