// End-to-end smoke test in fixture mode: health, token investigation,
// wallet watch, receipt verification, unsigned exit build.
import { spawn } from "node:child_process";

const PORT = 8799;
const BASE = `http://localhost:${PORT}`;
const DEMO_TOKEN = "Tai1Signa1DemoMint1111111111111111111111111";
const DEMO_WALLET = "Tai1Signa1DemoWa11et11111111111111111111111";

const server = spawn("node", ["dist/server.js"], {
  env: { ...process.env, PORT: String(PORT), COINGECKO_API_KEY: "", STEP_DELAY_MS: "0" },
  stdio: ["ignore", "pipe", "pipe"],
});
let serverLog = "";
server.stdout.on("data", (d) => (serverLog += d));
server.stderr.on("data", (d) => (serverLog += d));

function assert(cond, msg) {
  if (!cond) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok — ${msg}`);
}

async function post(path, body) {
  const res = await fetch(BASE + path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${JSON.stringify(json)}`);
  return json;
}

try {
  // wait for health
  let health = null;
  for (let i = 0; i < 50; i++) {
    try {
      const r = await fetch(BASE + "/api/health");
      if (r.ok) { health = await r.json(); break; }
    } catch {}
    await new Promise((r) => setTimeout(r, 200));
  }
  assert(health?.ok && health.mode === "fixture", `health fixture mode (${JSON.stringify(health)})`);

  console.log("Token investigation…");
  const inv = await post("/api/investigate", { input: DEMO_TOKEN });
  assert(inv.kind === "token" && inv.token.symbol === "TAIL", `token resolved: ${inv.token.symbol}`);
  assert(inv.receipts.length >= 25, `${inv.receipts.length} receipts issued`);
  assert(inv.score.score >= 0 && inv.score.score <= 100, `risk score ${inv.score.score}/100 (${inv.score.band})`);
  assert(inv.memo.length >= 4, `memo bullets: ${inv.memo.length}`);
  assert(inv.comparables.length >= 1, `comparables: ${inv.comparables.map((c) => c.symbol).join(", ")}`);
  assert(inv.ohlcv.closes.length === 24, `ohlcv closes: ${inv.ohlcv.closes.length}`);
  const priceReceipt = inv.receipts.find((r) => r.label === "Price");
  assert(priceReceipt?.source.endpoint.includes("/onchain/networks/solana/tokens/"), `price receipt endpoint: ${priceReceipt.source.endpoint}`);
  console.log(`  memo[0]: ${inv.memo[0].text}`);

  console.log("Verify token receipts…");
  const ver = await post("/api/verify", { receipts: inv.receipts });
  assert(ver.summary.total === inv.receipts.length, `verified ${ver.summary.total} receipts`);
  assert(ver.summary.fail === 0 && ver.summary.unavailable === 0, `summary ${JSON.stringify(ver.summary)}`);
  assert(ver.summary.pass === ver.summary.total, "all receipts pass in fixture mode");

  console.log("Wallet watch…");
  const wal = await post("/api/wallet", { address: DEMO_WALLET });
  assert(wal.kind === "wallet", "wallet payload");
  assert(wal.holdings.length >= 3, `holdings: ${wal.holdings.map((h) => h.symbol).join(", ")}`);
  const flagged = wal.holdings.filter((h) => h.score && h.score.score >= 40);
  assert(flagged.length >= 1, `flagged positions: ${flagged.map((h) => `${h.symbol} ${h.score.score}/100`).join(", ")}`);
  console.log(`  memo[1]: ${wal.memo[1].text}`);

  console.log("Verify wallet receipts…");
  const ver2 = await post("/api/verify", { receipts: wal.receipts });
  assert(ver2.summary.fail === 0 && ver2.summary.unavailable === 0, `summary ${JSON.stringify(ver2.summary)}`);

  console.log("Unsigned exit build…");
  const target = flagged[0];
  const exit = await post("/api/exit", { owner: DEMO_WALLET, mint: target.mint, amountRaw: target.rawAmount });
  assert(exit.kind === "exit" && exit.mode === "fixture", "exit payload fixture");
  assert(exit.unsignedTransaction === null, "fixture mode fabricates no signable transaction");
  const expected = exit.receipts.find((r) => r.id === exit.expectedUsdReceiptId);
  assert(expected && expected.value > 0, `expected exit value ${expected.display}`);
  const ver3 = await post("/api/verify", { receipts: exit.receipts });
  assert(ver3.summary.pass === ver3.summary.total, `exit receipts verify ${JSON.stringify(ver3.summary)}`);

  console.log("\nSMOKE TEST PASSED");
} catch (e) {
  console.error("\nSMOKE TEST FAILED:", e.message);
  console.error("server log:\n" + serverLog);
  process.exitCode = 1;
} finally {
  server.kill();
}
