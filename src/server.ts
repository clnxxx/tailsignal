// TailSignal server: one Node process serves the UI and the agent API.
// No framework, no runtime dependencies.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { DEMO_TOKEN, DEMO_WALLET, loadConfig } from "./clients.js";
import { buildExit, investigateToken, verifyReceipts, watchWallet, type Step } from "./agent.js";

// Minimal .env loader (KEY=VALUE lines); real env vars win.
function loadDotEnv(): void {
  const path = join(process.cwd(), ".env");
  if (!existsSync(path)) return;
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const [, k, vRaw] = m;
    if (process.env[k] !== undefined) continue;
    process.env[k] = vRaw.replace(/^["']|["']$/g, "");
  }
}
loadDotEnv();

const cfg = loadConfig();
const PORT = Number(process.env.PORT ?? 8787);
const PUBLIC_DIR = join(fileURLToPath(new URL(".", import.meta.url)), "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8" });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 2_000_000) throw new Error("Request body too large.");
    chunks.push(chunk as Buffer);
  }
  const text = Buffer.concat(chunks).toString("utf8");
  if (!text) return {};
  return JSON.parse(text);
}

// Public-hosting guardrails (see DESIGN.md "Hosting recommendation"): the
// CoinGecko key stays server-side, so the abuse risk is quota burn, not key
// theft. Expensive endpoints get a per-IP sliding-window limit plus a global
// daily cap; both are env-tunable and generous enough that a judge clicking
// through investigate → wallet → verify → exit never notices them.
// Set either limit to 0 to disable it (e.g. purely local runs).
const RATE_PER_IP = Number(process.env.TAILSIGNAL_RATE_PER_IP ?? 30);
const RATE_WINDOW_MS = 10 * 60 * 1000;
const DAILY_CAP = Number(process.env.TAILSIGNAL_DAILY_CAP ?? 5000);
const ipHits = new Map<string, number[]>();
let dailyDay = "";
let dailyCount = 0;

function clientIp(req: IncomingMessage): string {
  // Behind a host's proxy the real client is the first x-forwarded-for hop.
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.trim()) return fwd.split(",")[0].trim();
  return req.socket.remoteAddress ?? "unknown";
}

/** Returns an error message when the request should be rejected, else null. */
function rateLimitError(req: IncomingMessage): string | null {
  const now = Date.now();
  const today = new Date(now).toISOString().slice(0, 10);
  if (today !== dailyDay) {
    dailyDay = today;
    dailyCount = 0;
  }
  if (DAILY_CAP > 0 && dailyCount >= DAILY_CAP) {
    return "Daily demo quota reached — try again tomorrow, or run it locally from the README (fixture mode needs no key).";
  }
  if (RATE_PER_IP > 0) {
    const ip = clientIp(req);
    const hits = (ipHits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
    if (hits.length >= RATE_PER_IP) {
      ipHits.set(ip, hits);
      return "Rate limit: too many requests from this IP in 10 minutes — wait a bit and retry.";
    }
    hits.push(now);
    ipHits.set(ip, hits);
    if (ipHits.size > 10_000) {
      // Bound memory under IP churn: drop windows that have fully expired.
      for (const [k, v] of ipHits) {
        if (v.every((t) => now - t >= RATE_WINDOW_MS)) ipHits.delete(k);
      }
    }
  }
  dailyCount += 1;
  return null;
}

const EXPENSIVE = new Set([
  "/api/stream/investigate",
  "/api/stream/wallet",
  "/api/investigate",
  "/api/wallet",
  "/api/verify",
  "/api/exit",
]);

function sse(res: ServerResponse): (event: string, data: unknown) => void {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  return (event, data) => {
    res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const path = url.pathname;
  try {
    if (EXPENSIVE.has(path)) {
      const limited = rateLimitError(req);
      if (limited) return sendJson(res, 429, { error: limited });
    }
    if (path === "/api/health") {
      return sendJson(res, 200, {
        ok: true,
        service: "tailsignal",
        mode: cfg.mode,
        plan: cfg.plan,
        rpc: cfg.rpcUrl,
        jupiterBase: cfg.jupiterBase,
      });
    }
    if (path === "/api/config") {
      // Prefill inputs with a working demo: fixture addresses in fixture
      // mode, real picks in live mode (env-overridable; see DESIGN.md).
      const demoToken =
        cfg.mode === "live"
          ? process.env.TAILSIGNAL_DEMO_TOKEN || "MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5"
          : DEMO_TOKEN;
      const demoWallet =
        cfg.mode === "live"
          ? process.env.TAILSIGNAL_DEMO_WALLET || "555oNTKdRECgyLn8fBvySoN6hXMCszFq1Y4oea9p3ZFB"
          : DEMO_WALLET;
      return sendJson(res, 200, { mode: cfg.mode, plan: cfg.plan, demoToken, demoWallet });
    }

    if (path === "/api/stream/investigate" || path === "/api/stream/wallet") {
      const input = url.searchParams.get("input") ?? "";
      const emit = sse(res);
      const onStep = (s: Step) => emit("step", s);
      try {
        const result =
          path.endsWith("investigate")
            ? await investigateToken(cfg, input, onStep)
            : await watchWallet(cfg, input, onStep);
        emit("result", result);
      } catch (e: any) {
        emit("error", { message: e.message ?? String(e) });
      }
      return res.end();
    }

    if (req.method === "POST" && path === "/api/investigate") {
      const body = await readBody(req);
      const result = await investigateToken(cfg, String(body.input ?? ""), () => {});
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && path === "/api/wallet") {
      const body = await readBody(req);
      const result = await watchWallet(cfg, String(body.address ?? body.input ?? ""), () => {});
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && path === "/api/verify") {
      const body = await readBody(req);
      const result = await verifyReceipts(cfg, body.receipts ?? []);
      return sendJson(res, 200, result);
    }
    if (req.method === "POST" && path === "/api/exit") {
      const body = await readBody(req);
      const result = await buildExit(cfg, {
        owner: String(body.owner ?? ""),
        mint: String(body.mint ?? ""),
        amountRaw: String(body.amountRaw ?? ""),
      });
      return sendJson(res, 200, result);
    }

    if (path.startsWith("/api/")) return sendJson(res, 404, { error: "Not found" });

    // Static UI
    const rel = path === "/" ? "index.html" : normalize(path).replace(/^\/+/, "");
    const file = join(PUBLIC_DIR, rel);
    if (!file.startsWith(PUBLIC_DIR)) return sendJson(res, 403, { error: "Forbidden" });
    try {
      const content = await readFile(file);
      res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
      return res.end(content);
    } catch {
      const index = await readFile(join(PUBLIC_DIR, "index.html"));
      res.writeHead(200, { "content-type": MIME[".html"] });
      return res.end(index);
    }
  } catch (e: any) {
    return sendJson(res, 400, { error: e.message ?? String(e) });
  }
});

server.listen(PORT, "0.0.0.0", () => {
  console.log(`TailSignal listening on http://0.0.0.0:${PORT}`);
  console.log(
    cfg.mode === "fixture"
      ? "Mode: FIXTURE (no COINGECKO_API_KEY) — demo data, clearly labelled in the UI."
      : `Mode: LIVE (CoinGecko ${cfg.plan} plan).`,
  );
});
