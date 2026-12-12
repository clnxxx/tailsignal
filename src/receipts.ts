// Receipt system: every figure TailSignal shows is a Receipt.
// A receipt carries the value, where it came from (provider + endpoint +
// field path + fetched-at + raw excerpt), and a machine-readable `check`
// spec so the verifier can re-fetch the same source and compare.

export type Mode = "fixture" | "live";

export interface SourceResponse {
  data: any;
  endpoint: string; // path (+query), never contains keys
  fetchedAt: string; // ISO timestamp
  mode: Mode;
  provider: "coingecko" | "solana-rpc" | "jupiter" | "derived";
}

export type Check =
  | {
      kind: "coingecko";
      path: string;
      extract: Extract;
    }
  | {
      kind: "rpc";
      method: string;
      params: any[];
      extract: Extract;
    }
  | {
      kind: "jupiter";
      params: Record<string, string>;
      extract: Extract;
    }
  | {
      kind: "derived";
      op: "multiply" | "sum" | "rule" | "scale" | "countFlagged";
      inputs: string[]; // receipt ids
      rule?: string; // scoring rule id when op === "rule"
      formula: string;
    };

export interface Extract {
  path: string; // e.g. data.attributes.price_usd, data[0].attributes.reserve_in_usd
  transform?:
    | "sumField" // sum arg field over array at path
    | "ohlcvChangePct" // (last close / first close - 1) * 100 over ohlcv_list at path
    | "ohlcvDrawdownPct" // (last close / max high - 1) * 100
    | "findMintAmount" // RPC token accounts: uiAmount for arg mint
    | "countNonzeroMints" // RPC token accounts: unique mints with uiAmount > 0
    | "findPoolAttr" // pool array at path: attributes.<field> of pool with arg address|field
    | "findHolderAttr" // holders array at path: <field> of holder with arg address|field
    | "lamportsToSol"
    | "authorityFlags" // mint/freeze/honeypot -> "mint:yes|freeze:no|honeypot:unknown"
    | "length";
  arg?: string;
}

export interface Receipt {
  id: string;
  label: string;
  value: number | string | boolean | null;
  display: string;
  unit?: string;
  source: {
    provider: SourceResponse["provider"];
    endpoint: string;
    fieldPath: string;
    fetchedAt: string;
    mode: Mode;
    raw: string; // raw excerpt exactly as returned (stringified)
  };
  tolerance: { kind: "relative" | "absolute" | "exact"; value: number };
  check: Check;
}

let seq = 0;
export function nextReceiptId(): string {
  seq += 1;
  return `R${seq}`;
}
export function resetReceiptSeq(): void {
  seq = 0;
}

export function makeReceipt(args: {
  label: string;
  value: number | string | boolean | null;
  display: string;
  unit?: string;
  src: SourceResponse;
  fieldPath: string;
  raw?: unknown;
  tolerance?: Receipt["tolerance"];
  check: Check;
}): Receipt {
  return {
    id: nextReceiptId(),
    label: args.label,
    value: args.value,
    display: args.display,
    unit: args.unit,
    source: {
      provider: args.src.provider,
      endpoint: args.src.endpoint,
      fieldPath: args.fieldPath,
      fetchedAt: args.src.fetchedAt,
      mode: args.src.mode,
      raw: stringifyRaw(args.raw ?? args.value),
    },
    tolerance: args.tolerance ?? { kind: "relative", value: 0.02 },
    check: args.check,
  };
}

export function derivedReceipt(args: {
  label: string;
  value: number;
  display: string;
  unit?: string;
  mode: Mode;
  formula: string;
  op: "multiply" | "sum" | "rule" | "scale" | "countFlagged";
  inputs: string[];
  rule?: string;
  tolerance?: Receipt["tolerance"];
}): Receipt {
  return {
    id: nextReceiptId(),
    label: args.label,
    value: args.value,
    display: args.display,
    unit: args.unit,
    source: {
      provider: "derived",
      endpoint: "derived",
      fieldPath: args.formula,
      fetchedAt: new Date().toISOString(),
      mode: args.mode,
      raw: args.formula,
    },
    tolerance: args.tolerance ?? { kind: "absolute", value: 0.51 },
    check: {
      kind: "derived",
      op: args.op,
      inputs: args.inputs,
      rule: args.rule,
      formula: args.formula,
    },
  };
}

function stringifyRaw(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "string") return v;
  const s = JSON.stringify(v);
  return s.length > 220 ? s.slice(0, 220) + "…" : s;
}

// ---------- value extraction (shared by agent + verifier) ----------

export function getPath(obj: any, path: string): any {
  if (!path) return obj;
  const parts = path.replace(/\[(\d+)\]/g, ".$1").split(".").filter(Boolean);
  let cur = obj;
  for (const p of parts) {
    if (cur === null || cur === undefined) return undefined;
    cur = cur[p];
  }
  return cur;
}

export function extractValue(json: any, extract: Extract): number | string | boolean | null {
  const base = getPath(json, extract.path);
  switch (extract.transform) {
    case "sumField": {
      if (!Array.isArray(base)) return null;
      let sum = 0;
      for (const item of base) {
        const v = Number(getPath(item, extract.arg ?? ""));
        if (Number.isFinite(v)) sum += v;
      }
      return sum;
    }
    case "ohlcvChangePct": {
      if (!Array.isArray(base) || base.length < 2) return null;
      const sorted = [...base].sort((a, b) => Number(a?.[0]) - Number(b?.[0]));
      const first = Number(sorted[0]?.[4]);
      const last = Number(sorted[sorted.length - 1]?.[4]);
      if (!first || !Number.isFinite(last)) return null;
      return (last / first - 1) * 100;
    }
    case "ohlcvDrawdownPct": {
      if (!Array.isArray(base) || base.length < 1) return null;
      const sorted = [...base].sort((a, b) => Number(a?.[0]) - Number(b?.[0]));
      const maxHigh = Math.max(...sorted.map((c: any) => Number(c?.[2]) || 0));
      const last = Number(sorted[sorted.length - 1]?.[4]);
      if (!maxHigh || !Number.isFinite(last)) return null;
      return (last / maxHigh - 1) * 100;
    }
    case "findMintAmount": {
      const accounts = json?.result?.value;
      if (!Array.isArray(accounts)) return null;
      let total = 0;
      let found = false;
      for (const a of accounts) {
        const info = a?.account?.data?.parsed?.info;
        if (info?.mint === extract.arg) {
          found = true;
          total += Number(info?.tokenAmount?.uiAmount ?? 0);
        }
      }
      return found ? total : 0;
    }
    case "countNonzeroMints": {
      const accounts = json?.result?.value;
      if (!Array.isArray(accounts)) return null;
      const mints = new Set<string>();
      for (const a of accounts) {
        const info = a?.account?.data?.parsed?.info;
        if (info?.mint && Number(info?.tokenAmount?.uiAmount ?? 0) > 0) mints.add(info.mint);
      }
      return mints.size;
    }
    case "findPoolAttr": {
      // Address-matched extraction: pool rankings shift between fetches, so
      // index-based receipts would drift/fail on honest re-fetch.
      if (!Array.isArray(base)) return null;
      const [addr, field] = String(extract.arg ?? "").split("|");
      const pool = base.find((p: any) => p?.attributes?.address === addr);
      if (!pool) return null;
      const v = getPath(pool.attributes, field ?? "");
      if (v === undefined) return null;
      return typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : (v as any);
    }
    case "findHolderAttr": {
      if (!Array.isArray(base)) return null;
      const [addr, field] = String(extract.arg ?? "").split("|");
      const holder = base.find((h: any) => h?.address === addr);
      if (!holder) return null;
      const v = getPath(holder, field ?? "");
      if (v === undefined) return null;
      return typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : (v as any);
    }
    case "authorityFlags": {
      if (!base || typeof base !== "object") return null;
      return `mint:${base.mint_authority ?? "unknown"}|freeze:${base.freeze_authority ?? "unknown"}|honeypot:${base.is_honeypot ?? "unknown"}`;
    }
    case "length": {
      return Array.isArray(base) ? base.length : null;
    }
    case "lamportsToSol": {
      const v = Number(base);
      return Number.isFinite(v) ? v / 1e9 : null;
    }
    default: {
      if (base === undefined) return null;
      if (typeof base === "string" && base.trim() !== "" && Number.isFinite(Number(base))) {
        return Number(base);
      }
      return base as any;
    }
  }
}

// ---------- risk scoring rules (shared by agent + verifier) ----------
// Each rule maps one direct receipt value to risk points (0..25).
// Total risk score = sum of four components (0..100, higher = riskier).

export const SCORE_RULES: Record<string, (v: number | string | boolean | null) => number> = {
  "liquidity-points": (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return 25;
    if (x >= 250_000) return 0;
    if (x >= 50_000) return 8;
    if (x >= 10_000) return 16;
    return 25;
  },
  "concentration-points": (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return 16;
    if (x <= 20) return 0;
    if (x <= 35) return 8;
    if (x <= 50) return 16;
    return 25;
  },
  "gtscore-points": (v) => {
    const x = Number(v);
    if (!Number.isFinite(x)) return 12;
    if (x >= 75) return 0;
    if (x >= 50) return 8;
    if (x >= 30) return 16;
    return 25;
  },
  // input is a compact flags string like "mint:yes|freeze:no|honeypot:unknown"
  "authority-points": (v) => {
    const s = String(v ?? "");
    let pts = 0;
    if (s.includes("mint:yes")) pts += 10;
    if (s.includes("freeze:yes")) pts += 8;
    if (s.includes("honeypot:yes")) pts += 20;
    else if (s.includes("honeypot:unknown")) pts += 5;
    return Math.min(25, pts);
  },
};

export function riskBand(score: number): { band: string; verdict: string } {
  if (score >= 65) return { band: "HIGH", verdict: "High risk — treat as guilty until proven otherwise." };
  if (score >= 40) return { band: "ELEVATED", verdict: "Elevated risk — size and exit liquidity need respect." };
  if (score >= 20) return { band: "MODERATE", verdict: "Moderate risk for a long-tail token." };
  return { band: "LOWER", verdict: "Lower risk on the checks TailSignal runs — still a long-tail token." };
}

// ---------- formatting ----------

export function fmtUsd(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const abs = Math.abs(v);
  if (abs >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
  if (abs >= 1e6) return `$${(v / 1e6).toFixed(2)}M`;
  if (abs >= 1e3) return `$${(v / 1e3).toFixed(1)}k`;
  if (abs >= 1) return `$${v.toFixed(2)}`;
  if (abs === 0) return "$0";
  return `$${v.toPrecision(3)}`;
}

export function fmtPct(v: number | null | undefined, digits = 1): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(digits)}%`;
}

export function fmtNum(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  return new Intl.NumberFormat("en-US", { maximumFractionDigits: 2 }).format(v);
}

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

export const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export function isSolanaAddress(s: string): boolean {
  return BASE58_RE.test(s.trim());
}
