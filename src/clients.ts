// External data clients: CoinGecko (Analyst/Demo), Solana JSON-RPC, Jupiter.
// Fixture mode: when no COINGECKO_API_KEY is set (or TAILSIGNAL_FIXTURE=1),
// every client returns recorded-shape FIXTURE responses — same JSON shapes as
// the real APIs, clearly labelled via mode:"fixture" on every receipt.
// Fixtures are for running the demo without a key; they are never presented
// as live data. Setting COINGECKO_API_KEY switches everything to live.

import type { Mode, SourceResponse } from "./receipts.js";

export const DEMO_TOKEN = "Tai1Signa1DemoMint1111111111111111111111111";
export const DEMO_WALLET = "Tai1Signa1DemoWa11et11111111111111111111111";
export const USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const WSOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";

export interface Config {
  mode: Mode;
  plan: "analyst" | "demo";
  cgBase: string;
  cgHeader: string;
  rpcUrl: string;
  jupiterBase: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const key = (env.COINGECKO_API_KEY ?? "").trim();
  const forceFixture = env.TAILSIGNAL_FIXTURE === "1";
  const plan = env.COINGECKO_PLAN === "demo" ? "demo" : "analyst";
  return {
    mode: !key || forceFixture ? "fixture" : "live",
    plan,
    cgBase:
      plan === "demo"
        ? "https://api.coingecko.com/api/v3"
        : "https://pro-api.coingecko.com/api/v3",
    cgHeader: plan === "demo" ? "x-cg-demo-api-key" : "x-cg-pro-api-key",
    rpcUrl: env.SOLANA_RPC_URL || "https://api.mainnet-beta.solana.com",
    jupiterBase: (env.JUPITER_API_BASE || "https://api.jup.ag/swap/v2").replace(/\/$/, ""),
  };
}

const cache = new Map<string, { at: number; resp: SourceResponse }>();
const CACHE_TTL_MS = 60_000;

async function fetchJson(url: string, init: RequestInit, timeoutMs = 12_000): Promise<any> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: ctrl.signal });
    const text = await res.text();
    let json: any = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* non-JSON */
    }
    if (!res.ok) {
      const msg = json?.error ?? json?.status?.error_message ?? text.slice(0, 200);
      throw new Error(`HTTP ${res.status} from ${new URL(url).host}: ${msg}`);
    }
    return json;
  } finally {
    clearTimeout(t);
  }
}

// ---------------- CoinGecko ----------------

export async function cgGet(
  cfg: Config,
  path: string,
  opts: { bypassCache?: boolean } = {},
): Promise<SourceResponse> {
  const fetchedAt = new Date().toISOString();
  if (cfg.mode === "fixture") {
    return {
      data: fixtureCoinGecko(path),
      endpoint: path,
      fetchedAt,
      mode: "fixture",
      provider: "coingecko",
    };
  }
  if (!opts.bypassCache) {
    const hit = cache.get(path);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.resp;
  }
  const key = (process.env.COINGECKO_API_KEY ?? "").trim();
  let lastErr: Error | null = null;
  // Live CoinGecko occasionally 500s on valid requests (observed 2026-12-12
  // on simple-price batches); retry transient failures with backoff.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const data = await fetchJson(`${cfg.cgBase}${path}`, {
        headers: { [cfg.cgHeader]: key, accept: "application/json" },
      });
      const resp: SourceResponse = {
        data,
        endpoint: path,
        fetchedAt: new Date().toISOString(),
        mode: "live",
        provider: "coingecko",
      };
      cache.set(path, { at: Date.now(), resp });
      return resp;
    } catch (e: any) {
      lastErr = e;
      if (!/HTTP (429|5\d\d)/.test(String(e?.message)) || attempt === 2) throw e;
      await sleep(900 * (attempt + 1));
    }
  }
  throw lastErr ?? new Error("CoinGecko request failed");
}

const enc = encodeURIComponent;
export const cgPaths = {
  searchPools: (q: string) =>
    `/onchain/search/pools?query=${enc(q)}&network=solana&include=base_token,quote_token,dex`,
  tokenData: (addr: string) =>
    `/onchain/networks/solana/tokens/${enc(addr)}?include=top_pools`,
  tokenInfo: (addr: string) => `/onchain/networks/solana/tokens/${enc(addr)}/info`,
  topPools: (addr: string) =>
    `/onchain/networks/solana/tokens/${enc(addr)}/pools?include=base_token,quote_token,dex&page=1`,
  topHolders: (addr: string) =>
    `/onchain/networks/solana/tokens/${enc(addr)}/top_holders?holders=10`,
  tokenOhlcvHour: (addr: string) =>
    `/onchain/networks/solana/tokens/${enc(addr)}/ohlcv/hour?aggregate=1&limit=24&currency=usd`,
  categoryPools: (categoryId: string) =>
    `/onchain/categories/${enc(categoryId)}/pools?include=base_token,quote_token,dex,network&sort=h24_volume_usd_desc&page=1`,
  megafilterPeers: (minReserve: number, maxReserve: number) =>
    `/onchain/pools/megafilter?networks=solana&reserve_in_usd_min=${Math.round(minReserve)}&reserve_in_usd_max=${Math.round(maxReserve)}&include=base_token,quote_token,dex,network&sort=h24_volume_usd_desc&page=1`,
  simplePrices: (addrs: string[]) =>
    `/onchain/simple/networks/solana/token_price/${addrs.map(enc).join(",")}?include_market_cap=true&include_24hr_vol=true&include_24hr_price_change=true&include_total_reserve_in_usd=true`,
};

// ---------------- Solana RPC ----------------

export async function rpcCall(
  cfg: Config,
  method: string,
  params: any[],
): Promise<SourceResponse> {
  const endpoint = `rpc:${method}`;
  if (cfg.mode === "fixture") {
    return {
      data: fixtureRpc(method, params),
      endpoint,
      fetchedAt: new Date().toISOString(),
      mode: "fixture",
      provider: "solana-rpc",
    };
  }
  const data = await fetchJson(cfg.rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  if (data?.error) throw new Error(`Solana RPC ${method}: ${data.error.message ?? JSON.stringify(data.error)}`);
  return { data, endpoint, fetchedAt: new Date().toISOString(), mode: "live", provider: "solana-rpc" };
}

// ---------------- Jupiter (unsigned order only; never execute) ----------------

export async function jupiterOrder(
  cfg: Config,
  params: Record<string, string>,
): Promise<SourceResponse> {
  const qs = new URLSearchParams(params).toString();
  const endpoint = `/swap/v2/order?${qs}`;
  if (cfg.mode === "fixture") {
    return {
      data: fixtureJupiterOrder(params),
      endpoint,
      fetchedAt: new Date().toISOString(),
      mode: "fixture",
      provider: "jupiter",
    };
  }
  const headers: Record<string, string> = { accept: "application/json" };
  const jk = (process.env.JUPITER_API_KEY ?? "").trim();
  if (jk) headers["x-api-key"] = jk;
  const data = await fetchJson(`${cfg.jupiterBase}/order?${qs}`, { headers });
  return { data, endpoint, fetchedAt: new Date().toISOString(), mode: "live", provider: "jupiter" };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

// ================= FIXTURES (recorded shapes, invented values) =================
// Everything below is demo data used ONLY in fixture mode. Shapes mirror the
// CoinGecko / Solana RPC / Jupiter documentation examples.

function hashSeed(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface FixtureProfile {
  address: string;
  name: string;
  symbol: string;
  decimals: number;
  priceUsd: number;
  fdvUsd: number;
  marketCapUsd: number | null;
  totalReserveUsd: number;
  volume24hUsd: number;
  gtScore: number;
  holderCount: number;
  top10Pct: number;
  mintAuthority: "yes" | "no";
  freezeAuthority: "yes" | "no";
  honeypot: "yes" | "no" | "unknown";
  devHoldingPct: number;
  categories: string[];
  categoryIds: string[];
  change24hPct: number;
}

export function fixtureProfile(address: string): FixtureProfile {
  if (address === DEMO_TOKEN) {
    return {
      address,
      name: "TailSignal Demo Token (fixture)",
      symbol: "TAIL",
      decimals: 6,
      priceUsd: 0.0042,
      fdvUsd: 1_260_000,
      marketCapUsd: null,
      totalReserveUsd: 38_450,
      volume24hUsd: 92_300,
      gtScore: 41.2,
      holderCount: 1_284,
      top10Pct: 46.8,
      mintAuthority: "yes",
      freezeAuthority: "no",
      honeypot: "unknown",
      devHoldingPct: 8.4,
      categories: ["Fixture Category"],
      categoryIds: ["fixture-category"],
      change24hPct: -18.4,
    };
  }
  const r = rng(hashSeed(address));
  const knownSymbol =
    address === fakeAddress("holding:mooncat") ? "MCAT" :
    address === fakeAddress("holding:quiet") ? "QUIET" : null;
  const price = FIXTURE_PRICES[address] ?? 0.0001 + r() * 0.05;
  const supply = 1e8 + r() * 9e8;
  const reserve = 5_000 + r() * 400_000;
  return {
    address,
    name: knownSymbol ? `${knownSymbol} (fixture)` : `Fixture Token ${address.slice(0, 4)}`,
    symbol: knownSymbol ?? `FX${address.slice(0, 3).toUpperCase()}`,
    decimals: 6,
    priceUsd: price,
    fdvUsd: price * supply,
    marketCapUsd: r() > 0.5 ? price * supply * 0.8 : null,
    totalReserveUsd: reserve,
    volume24hUsd: reserve * (0.2 + r() * 2),
    gtScore: 25 + r() * 60,
    holderCount: Math.floor(200 + r() * 8000),
    top10Pct: 15 + r() * 55,
    mintAuthority: r() > 0.5 ? "yes" : "no",
    freezeAuthority: r() > 0.7 ? "yes" : "no",
    honeypot: r() > 0.8 ? "unknown" : "no",
    devHoldingPct: r() * 15,
    categories: ["Fixture Category"],
    categoryIds: ["fixture-category"],
    change24hPct: -30 + r() * 60,
  };
}

function fixturePool(p: FixtureProfile, i: number): any {
  const r = rng(hashSeed(p.address + ":pool" + i));
  const share = [0.62, 0.27, 0.11][i] ?? 0.05;
  const reserve = p.totalReserveUsd * share * 2; // pool reserve counts both sides
  const poolAddr = fakeAddress(p.address + ":pool" + i);
  return {
    id: `solana_${poolAddr}`,
    type: "pool",
    attributes: {
      base_token_price_usd: String(p.priceUsd),
      quote_token_price_usd: "152.40",
      address: poolAddr,
      name: `${p.symbol} / SOL`,
      pool_created_at: new Date(Date.now() - (9 - i * 3) * 86400_000).toISOString(),
      fdv_usd: String(p.fdvUsd),
      market_cap_usd: p.marketCapUsd === null ? null : String(p.marketCapUsd),
      price_change_percentage: {
        m5: "0.1", m15: "-0.4", m30: "-1.2", h1: "-2.8", h6: "-9.6",
        h24: String(p.change24hPct.toFixed(2)),
      },
      transactions: {
        h24: {
          buys: Math.floor(120 + r() * 400),
          sells: Math.floor(100 + r() * 380),
          buyers: Math.floor(80 + r() * 260),
          sellers: Math.floor(70 + r() * 240),
        },
      },
      volume_usd: { h24: String(p.volume24hUsd * share) },
      reserve_in_usd: String(reserve),
    },
    relationships: {
      base_token: { data: { id: `solana_${p.address}`, type: "token" } },
      quote_token: { data: { id: `solana_${WSOL_MINT}`, type: "token" } },
      dex: { data: { id: i === 0 ? "raydium" : "orca", type: "dex" } },
    },
  };
}

const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
function fakeAddress(seedStr: string): string {
  const r = rng(hashSeed(seedStr));
  let out = "";
  for (let i = 0; i < 40; i++) out += B58[Math.floor(r() * B58.length)];
  return out;
}

function fixtureTokenData(p: FixtureProfile): any {
  return {
    data: {
      id: `solana_${p.address}`,
      type: "token",
      attributes: {
        address: p.address,
        name: p.name,
        symbol: p.symbol,
        decimals: p.decimals,
        image_url: null,
        coingecko_coin_id: null,
        total_supply: "300000000000000.0",
        normalized_total_supply: "300000000.0",
        price_usd: String(p.priceUsd),
        fdv_usd: String(p.fdvUsd),
        total_reserve_in_usd: String(p.totalReserveUsd),
        volume_usd: { h24: String(p.volume24hUsd) },
        market_cap_usd: p.marketCapUsd === null ? null : String(p.marketCapUsd),
        last_trade_timestamp: String(Math.floor(Date.now() / 1000)),
      },
      relationships: {
        top_pools: { data: [0, 1, 2].map((i) => ({ id: fixturePool(p, i).id, type: "pool" })) },
      },
    },
    included: [0, 1, 2].map((i) => fixturePool(p, i)),
  };
}

function fixtureTokenInfo(p: FixtureProfile): any {
  const rest = Math.max(0, 100 - p.top10Pct - 9.5 - 11.2);
  return {
    data: {
      id: `solana_${p.address}`,
      type: "token",
      attributes: {
        address: p.address,
        name: p.name,
        symbol: p.symbol,
        decimals: p.decimals,
        image_url: null,
        coingecko_coin_id: null,
        websites: [],
        twitter_handle: null,
        telegram_handle: null,
        description: "Fixture token used to demo TailSignal without an API key.",
        gt_score: p.gtScore,
        gt_score_details: { pool: 38, transaction: 44, creation: 60, info: 30, holders: 35 },
        gt_verified: false,
        categories: p.categories,
        gt_category_ids: p.categoryIds,
        holders: {
          count: p.holderCount,
          distribution_percentage: {
            top_10: p.top10Pct.toFixed(4),
            "11_20": "9.5000",
            "21_40": "11.2000",
            rest: rest.toFixed(4),
          },
          last_updated: new Date().toISOString(),
        },
        mint_authority: p.mintAuthority,
        freeze_authority: p.freezeAuthority,
        is_honeypot: p.honeypot,
        is_nsfw: false,
        developer_address: fakeAddress(p.address + ":dev"),
        developer_holding_percentage: p.devHoldingPct.toFixed(2),
      },
    },
  };
}

function fixtureCoinGecko(path: string): any {
  const url = new URL(path, "https://fixture.local");
  const parts = url.pathname.split("/").filter(Boolean).map(decodeURIComponent);

  // /onchain/search/pools?query=
  if (url.pathname === "/onchain/search/pools") {
    const q = url.searchParams.get("query") ?? "";
    const addr = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(q) ? q : DEMO_TOKEN;
    const p = fixtureProfile(addr);
    return {
      data: [fixturePool(p, 0)],
      included: [
        { id: `solana_${p.address}`, type: "token", attributes: { address: p.address, name: p.name, symbol: p.symbol, decimals: p.decimals, image_url: null, coingecko_coin_id: null } },
        { id: `solana_${WSOL_MINT}`, type: "token", attributes: { address: WSOL_MINT, name: "Wrapped SOL", symbol: "SOL", decimals: 9, image_url: null, coingecko_coin_id: "wrapped-solana" } },
        { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
      ],
    };
  }

  // /onchain/simple/networks/solana/token_price/{addresses}
  if (parts[1] === "simple") {
    const addrs = (parts[5] ?? "").split(",").filter(Boolean);
    const token_prices: Record<string, string> = {};
    const market_cap_usd: Record<string, string> = {};
    const h24_volume_usd: Record<string, string> = {};
    const h24_price_change_percentage: Record<string, string> = {};
    const total_reserve_in_usd: Record<string, string> = {};
    for (const a of addrs) {
      const known = FIXTURE_PRICES[a];
      const p = fixtureProfile(a);
      token_prices[a] = String(known ?? p.priceUsd);
      market_cap_usd[a] = String(p.marketCapUsd ?? p.fdvUsd);
      h24_volume_usd[a] = String(p.volume24hUsd);
      h24_price_change_percentage[a] = String(p.change24hPct);
      total_reserve_in_usd[a] = String(p.totalReserveUsd);
    }
    return {
      data: {
        id: "fixture-request",
        type: "simple_token_price",
        attributes: { token_prices, market_cap_usd, h24_volume_usd, h24_price_change_percentage, total_reserve_in_usd },
      },
    };
  }

  // /onchain/categories/{id}/pools and /onchain/pools/megafilter
  if (parts[1] === "categories" || parts[1] === "pools") {
    const peers = ["AlphaPeer", "BetaPeer", "GammaPeer"].map((n, i) => {
      const addr = fakeAddress("peer:" + n);
      const p = fixtureProfile(addr);
      p.name = `${n} (fixture)`;
      p.symbol = ["ALPH", "BETA", "GAMM"][i];
      return p;
    });
    return {
      data: peers.map((p) => fixturePool(p, 0)),
      included: [
        ...peers.map((p) => ({
          id: `solana_${p.address}`, type: "token",
          attributes: { address: p.address, name: p.name, symbol: p.symbol, decimals: 6, image_url: null, coingecko_coin_id: null },
        })),
        { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
        { id: "solana", type: "network", attributes: { name: "Solana" } },
      ],
    };
  }

  // /onchain/networks/solana/tokens/{address}[/info|/pools|/top_holders|/ohlcv/hour]
  if (parts[1] === "networks" && parts[3] === "tokens") {
    const address = parts[4] ?? DEMO_TOKEN;
    const p = fixtureProfile(address);
    const sub = parts[5];
    if (!sub) return fixtureTokenData(p);
    if (sub === "info") return fixtureTokenInfo(p);
    if (sub === "pools") {
      return {
        data: [0, 1, 2].map((i) => fixturePool(p, i)),
        included: [
          { id: `solana_${p.address}`, type: "token", attributes: { address: p.address, name: p.name, symbol: p.symbol, decimals: p.decimals, image_url: null, coingecko_coin_id: null } },
          { id: `solana_${WSOL_MINT}`, type: "token", attributes: { address: WSOL_MINT, name: "Wrapped SOL", symbol: "SOL", decimals: 9, image_url: null, coingecko_coin_id: "wrapped-solana" } },
          { id: "raydium", type: "dex", attributes: { name: "Raydium" } },
          { id: "orca", type: "dex", attributes: { name: "Orca" } },
        ],
      };
    }
    if (sub === "top_holders") {
      const weights = [0.34, 0.18, 0.12, 0.09, 0.07, 0.06, 0.05, 0.04, 0.03, 0.02];
      return {
        data: {
          id: `solana_${p.address}`,
          type: "top_holder",
          attributes: {
            last_updated_at: new Date().toISOString(),
            holders: weights.map((w, i) => {
              const pct = p.top10Pct * w;
              const amount = (pct / 100) * 300_000_000;
              return {
                rank: i + 1,
                address: fakeAddress(p.address + ":holder" + i),
                label: i === 0 ? "Pool / LP (fixture label)" : null,
                amount: amount.toFixed(6),
                percentage: pct.toFixed(4),
                value: (amount * p.priceUsd).toFixed(2),
                average_buy_price_usd: null,
                explorer_url: "https://solscan.io/account/" + fakeAddress(p.address + ":holder" + i),
              };
            }),
          },
        },
      };
    }
    if (sub === "ohlcv") {
      const r = rng(hashSeed(p.address + ":ohlcv"));
      const now = Math.floor(Date.now() / 1000);
      const list: number[][] = [];
      let close = p.priceUsd / (1 + p.change24hPct / 100);
      for (let i = 23; i >= 0; i--) {
        const open = close;
        const drift = (p.change24hPct / 100 / 24) + (r() - 0.5) * 0.02;
        close = Math.max(open * (1 + drift), p.priceUsd * 0.2);
        const high = Math.max(open, close) * (1 + r() * 0.01);
        const low = Math.min(open, close) * (1 - r() * 0.01);
        list.push([now - i * 3600, open, high, low, close, p.volume24hUsd / 24 * (0.5 + r())]);
      }
      // docs return newest first
      list.reverse();
      return {
        data: { id: "fixture-ohlcv", type: "ohlcv_request_response", attributes: { ohlcv_list: list } },
        meta: {
          base: { name: p.name, symbol: p.symbol, coingecko_coin_id: null, address: p.address },
          quote: { name: "USD Coin", symbol: "USDC", coingecko_coin_id: "usd-coin", address: USDC_MINT },
        },
      };
    }
  }
  throw new Error(`No fixture for CoinGecko path ${path}`);
}

const FIXTURE_PRICES: Record<string, number> = {
  [USDC_MINT]: 1.0,
  [WSOL_MINT]: 152.4,
  [DEMO_TOKEN]: 0.0042,
  [fakeAddress("holding:mooncat")]: 0.0008,
  [fakeAddress("holding:quiet")]: 12.5,
};

export const FIXTURE_HOLDINGS = [
  { mint: USDC_MINT, symbol: "USDC", decimals: 6, uiAmount: 850.25, program: TOKEN_PROGRAM },
  { mint: DEMO_TOKEN, symbol: "TAIL", decimals: 6, uiAmount: 125_000, program: TOKEN_PROGRAM },
  { mint: fakeAddress("holding:mooncat"), symbol: "MCAT", decimals: 6, uiAmount: 420_000, program: TOKEN_PROGRAM },
  { mint: fakeAddress("holding:quiet"), symbol: "QUIET", decimals: 9, uiAmount: 18.5, program: TOKEN_2022_PROGRAM },
];

function fixtureRpc(method: string, params: any[]): any {
  if (method === "getBalance") {
    return { jsonrpc: "2.0", id: 1, result: { context: { slot: 385_000_000 }, value: 2_400_000_000 } };
  }
  if (method === "getTokenAccountsByOwner") {
    const [owner, filter] = params;
    const programId = filter?.programId;
    const rows = FIXTURE_HOLDINGS.filter((h) => !programId || h.program === programId).map((h, i) => ({
      pubkey: fakeAddress(`ata:${h.mint}:${i}`),
      account: {
        lamports: 2_039_280,
        owner: h.program,
        executable: false,
        rentEpoch: 0,
        space: 165,
        data: {
          program: h.program === TOKEN_2022_PROGRAM ? "spl-token-2022" : "spl-token",
          parsed: {
            type: "account",
            info: {
              mint: h.mint,
              owner,
              state: "initialized",
              isNative: false,
              tokenAmount: {
                amount: String(Math.round(h.uiAmount * 10 ** h.decimals)),
                decimals: h.decimals,
                uiAmount: h.uiAmount,
                uiAmountString: String(h.uiAmount),
              },
            },
          },
          space: 165,
        },
      },
    }));
    return { jsonrpc: "2.0", id: 1, result: { context: { slot: 385_000_000 }, value: rows } };
  }
  if (method === "getAccountInfo") {
    return { jsonrpc: "2.0", id: 1, result: { context: { slot: 385_000_000 }, value: null } };
  }
  throw new Error(`No fixture for RPC method ${method}`);
}

function fixtureJupiterOrder(params: Record<string, string>): any {
  const amount = Number(params.amount ?? 0);
  const inPrice = FIXTURE_PRICES[params.inputMint] ?? fixtureProfile(params.inputMint).priceUsd;
  const outPrice = FIXTURE_PRICES[params.outputMint] ?? 1;
  // assumes 6-decimal input/output for the fixture quote math
  const outAmount = Math.floor((amount * inPrice * 0.97) / outPrice);
  return {
    fixture: true,
    inputMint: params.inputMint,
    outputMint: params.outputMint,
    inAmount: String(amount),
    outAmount: String(outAmount),
    otherAmountThreshold: String(Math.floor(outAmount * 0.99)),
    swapMode: "ExactIn",
    slippageBps: 100,
    priceImpactPct: "1.84",
    router: "fixture",
    mode: "ultra",
    feeBps: 10,
    feeMint: params.outputMint,
    transaction: null, // fixture mode never fabricates a signable transaction
    requestId: "fixture-request-id",
    lastValidBlockHeight: null,
    expireAt: null,
  };
}
