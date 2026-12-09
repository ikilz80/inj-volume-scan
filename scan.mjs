// inj-volume-scan
// pulls the last 24h of trades from Injective's public indexer, groups them
// by wallet, and shows who is actually making the volume.
//
// run it with: node scan.mjs
// it prints a summary and saves scan-results-<date>.json in this folder.

import https from "node:https";
import { HttpsProxyAgent } from "https-proxy-agent";
import { ProxyAgent, setGlobalDispatcher, fetch as undiciFetch } from "undici";
import { writeFileSync } from "node:fs";

// This VM reaches the internet through a proxy; route everything through it.
const proxyUrl = process.env.https_proxy || process.env.HTTPS_PROXY || "";
if (proxyUrl) {
  setGlobalDispatcher(new ProxyAgent(proxyUrl));
  globalThis.fetch = undiciFetch;
  const agent = new HttpsProxyAgent(proxyUrl);
  const orig = https.request.bind(https);
  https.request = function (a, b, c) {
    let options = a, cb = b;
    if (typeof b === "function") { cb = b; }
    else if (typeof c === "function") { cb = c; options = b; }
    if (typeof options === "string" || options instanceof URL) options = new URL(options);
    const host = options.hostname || options.host || "";
    if (host && !/^(localhost|127\.0\.0\.1)/.test(String(host))) options = { ...options, agent };
    return orig(options, cb);
  };
}

const {
  IndexerGrpcDerivativesApi,
  IndexerGrpcSpotApi,
  getInjectiveAddress,
} = await import("@injectivelabs/sdk-ts");

const ENDPOINT = "https://sentry.exchange.grpc-web.injective.network";
const deriv = new IndexerGrpcDerivativesApi(ENDPOINT);
const spot = new IndexerGrpcSpotApi(ENDPOINT);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fmt = (n) => "$" + Math.round(n).toLocaleString("en-US");

const NOW = Date.now();
const START = NOW - 24 * 3600 * 1000;
console.log(`window: last 24h, ending ${new Date(NOW).toISOString()}`);

// ---------- 1. census: every trade, every market ----------
const accountOf = (sub) => {
  try { return getInjectiveAddress("0x" + String(sub).slice(2, 42)); } catch { return null; }
};

const dRaw = await deriv.fetchMarkets();
const dMarkets = Array.isArray(dRaw) ? dRaw : (dRaw.markets ?? []);
const sRaw = await spot.fetchMarkets();
const sMarkets = Array.isArray(sRaw) ? sRaw : (sRaw.markets ?? []);
const metas = [];
for (const m of dMarkets) metas.push({ marketId: m.marketId, ticker: m.ticker, kind: "perp", quoteDecimals: m.quoteToken?.decimals ?? 6 });
for (const m of sMarkets) metas.push({ marketId: m.marketId, ticker: m.ticker, kind: "spot", baseDecimals: m.baseToken?.decimals ?? 18, quoteDecimals: m.quoteToken?.decimals ?? 6 });
console.log(`scanning ${metas.length} markets...`);

const MAX_RECORDS = 3000; // per market; page size MUST stay 50 (100 returns a frozen page)
const executions = [];
const cappedMarkets = [];

async function fetchMarket(meta) {
  const api = meta.kind === "perp" ? deriv : spot;
  const byKey = new Map();
  let records = 0, reachedStart = false;
  for (let skip = 0; skip < MAX_RECORDS; skip += 50) {
    let raw = null;
    for (let attempt = 0; attempt < 3 && raw === null; attempt++) {
      try {
        const res = await api.fetchTrades({ marketId: meta.marketId, pagination: { limit: 50, skip } });
        raw = (res && res.trades) || res || [];
      } catch {
        if (attempt === 2) raw = [];
        else await sleep(400 * (attempt + 1));
      }
    }
    if (!raw || raw.length === 0) break;
    records += raw.length;
    let pageOldest = Infinity;
    for (const t of raw) {
      const at = Number(t.executedAt) || 0;
      if (at) pageOldest = Math.min(pageOldest, at);
    }
    if (pageOldest < START) reachedStart = true;
    for (const t of raw) {
      const at = Number(t.executedAt) || 0;
      if (!at || at < START) continue;
      let price, quantity;
      if (meta.kind === "perp") {
        price = Number(t.executionPrice) / 10 ** meta.quoteDecimals;
        quantity = parseFloat(t.executionQuantity);
      } else {
        price = (Number(t.price) || 0) * 10 ** (meta.baseDecimals - meta.quoteDecimals);
        quantity = (Number(t.quantity) || 0) / 10 ** meta.baseDecimals;
      }
      if (!isFinite(price) || !isFinite(quantity) || quantity <= 0) continue;
      const key = meta.kind === "perp"
        ? `${t.executedAt}|${t.executionPrice}|${t.executionQuantity}`
        : `${t.executedAt}|${t.price}|${t.quantity}`;
      const acct = accountOf(t.subaccountId);
      const side = String(t.executionSide || "");
      let e = byKey.get(key);
      if (!e) {
        e = { ticker: meta.ticker, kind: meta.kind, notional: price * quantity, maker: null, taker: null };
        byKey.set(key, e);
      }
      if (side === "taker") e.taker = acct;
      else if (side === "maker") e.maker = acct;
      else if (!e.taker) e.taker = acct;
    }
    if (reachedStart) break;
  }
  if (records >= MAX_RECORDS && !reachedStart) cappedMarkets.push(meta.ticker);
  for (const e of byKey.values()) executions.push(e);
}

let idx = 0;
await Promise.all(Array.from({ length: 10 }, async () => {
  while (idx < metas.length) {
    const m = metas[idx++];
    try { await fetchMarket(m); } catch { /* skip failed market */ }
  }
}));

// ---------- 2. group by wallet ----------
const totalVolume = executions.reduce((s, e) => s + e.notional, 0);
const makerVol = new Map(), takerVol = new Map();
for (const e of executions) {
  if (e.maker) makerVol.set(e.maker, (makerVol.get(e.maker) || 0) + e.notional);
  if (e.taker) takerVol.set(e.taker, (takerVol.get(e.taker) || 0) + e.notional);
}
const topMakers = [...makerVol.entries()].map(([a, v]) => ({ account: a, volume: v, share: v / totalVolume * 100 })).sort((a, b) => b.volume - a.volume);
const topTakers = [...takerVol.entries()].map(([a, v]) => ({ account: a, volume: v, share: v / totalVolume * 100 })).sort((a, b) => b.volume - a.volume);

// ---------- 3. fleet = wallets with >= 5% of maker volume ----------
const fleet = topMakers.filter((w) => w.share >= 5);
const fleetSet = new Set(fleet.map((w) => w.account));

// ---------- 4. fleet-vs-fleet and organic ----------
let fleetInvolved = 0, fleetBothSides = 0, organic = 0;
const organicByMarket = new Map();
const fleetMarkets = new Set();
for (const e of executions) {
  const mF = e.maker && fleetSet.has(e.maker);
  const tF = e.taker && fleetSet.has(e.taker);
  if (mF || tF) {
    fleetInvolved += e.notional;
    fleetMarkets.add(e.ticker);
    if (mF && tF) fleetBothSides += e.notional;
  } else {
    organic += e.notional;
    organicByMarket.set(e.ticker, (organicByMarket.get(e.ticker) || 0) + e.notional);
  }
}
const topOrganicMarkets = [...organicByMarket.entries()].map(([t, v]) => ({ ticker: t, volume: v })).sort((a, b) => b.volume - a.volume).slice(0, 10);

// ---------- 5. first activity of each fleet wallet ----------
async function anyTradeBefore(acct, t) {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const r = await deriv.fetchTrades({ accountAddress: acct, endTime: t, pagination: { limit: 1 } });
      return ((r && r.trades) || []).length > 0;
    } catch { await sleep(1200); }
  }
  return null;
}
async function firstActivity(acct) {
  let lo = NOW - 120 * 86400000, hi = NOW;
  if (await anyTradeBefore(acct, lo)) return "more than 120 days ago";
  while (hi - lo > 86400000) {
    const mid = Math.floor((lo + hi) / 2);
    const has = await anyTradeBefore(acct, mid);
    if (has === null) continue;
    if (has) hi = mid; else lo = mid;
  }
  return new Date(hi).toISOString().slice(0, 10);
}
console.log("checking fleet wallets' first activity...");
for (const w of fleet) w.firstSeen = await firstActivity(w.account);

// ---------- summary ----------
const crossPct = fleetInvolved ? fleetBothSides / fleetInvolved * 100 : 0;
console.log("\n================ SCAN SUMMARY ================");
console.log(`total measured volume (24h): ${fmt(totalVolume)} across ${executions.length.toLocaleString()} trades`);
if (cappedMarkets.length) console.log(`note: ${cappedMarkets.length} big markets hit the sample cap, so the total is a floor`);
console.log(`fleet wallets (>=5% maker share each): ${fleet.length}`);
for (const w of fleet) console.log(`  ${w.account}  maker ${w.share.toFixed(1)}%  first seen ${w.firstSeen}`);
console.log(`fleet share of all volume: ${(fleetInvolved / totalVolume * 100).toFixed(1)}%`);
console.log(`fleet vs fleet (both sides): ${crossPct.toFixed(1)}% of fleet volume`);
console.log(`fleet active in ${fleetMarkets.size} markets`);
console.log(`organic volume (no fleet wallet on either side): ${fmt(organic)}`);
console.log("top organic markets:");
for (const m of topOrganicMarkets) console.log(`  ${m.ticker}: ${fmt(m.volume)}`);
console.log("==============================================");

const out = {
  window: { startISO: new Date(START).toISOString(), endISO: new Date(NOW).toISOString() },
  totalVolume, executions: executions.length, cappedMarkets,
  topMakers: topMakers.slice(0, 15), topTakers: topTakers.slice(0, 15),
  fleet, fleetInvolved, fleetBothSides, organic, fleetMarkets: fleetMarkets.size,
  topOrganicMarkets,
};
const fname = `scan-results-${new Date(NOW).toISOString().slice(0, 10)}.json`;
writeFileSync(new URL(fname, import.meta.url), JSON.stringify(out, null, 2));
console.log("saved " + fname);
