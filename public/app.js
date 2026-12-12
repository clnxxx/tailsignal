// TailSignal UI: stream agent steps, render verdict + evidence, inspect
// receipts, verify everything, build unsigned exits.
"use strict";

const $ = (id) => document.getElementById(id);
const state = {
  mode: "fixture",
  receipts: new Map(),
  payload: null,
  walletAddress: null,
  running: false,
};

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

async function init() {
  try {
    const cfg = await (await fetch("/api/config")).json();
    state.mode = cfg.mode;
    const badge = $("modeBadge");
    badge.textContent = cfg.mode === "live" ? `Live · CoinGecko ${cfg.plan}` : "Fixture demo";
    badge.className = "mode-badge " + cfg.mode;
    if (cfg.mode === "fixture") {
      $("fixtureBanner").hidden = false;
    }
    // Prefill a working demo in both modes (fixture addresses, or real
    // picks in live mode) so ?demo=token / ?demo=wallet just work.
    if (cfg.demoToken) $("tokenInput").value = cfg.demoToken;
    if (cfg.demoWallet) $("walletInput").value = cfg.demoWallet;
  } catch {
    $("modeBadge").textContent = "offline";
  }
}

function setTab(which) {
  $("tabToken").classList.toggle("active", which === "token");
  $("tabWallet").classList.toggle("active", which === "wallet");
  $("tokenForm").hidden = which !== "token";
  $("walletForm").hidden = which !== "wallet";
}
$("tabToken").addEventListener("click", () => setTab("token"));
$("tabWallet").addEventListener("click", () => setTab("wallet"));

function resetTrace() {
  $("trace").innerHTML = "";
}
function addStep(step) {
  const li = document.createElement("li");
  li.innerHTML = `<span class="dot">✓</span><span><span class="t">${esc(step.title)}</span><br /><span class="d">${esc(step.detail)}</span></span>`;
  $("trace").appendChild(li);
  requestAnimationFrame(() => li.classList.add("done"));
}

function runStream(kind, input) {
  if (state.running) return;
  state.running = true;
  $("runToken").disabled = true;
  $("runWallet").disabled = true;
  resetTrace();
  $("resultsEmpty").hidden = true;
  $("resultsBody").hidden = false;
  $("resultsBody").innerHTML = `<p style="color:var(--muted)">Agent working… watch the trace.</p>`;
  const es = new EventSource(`/api/stream/${kind}?input=${encodeURIComponent(input)}`);
  es.addEventListener("step", (e) => addStep(JSON.parse(e.data)));
  es.addEventListener("result", (e) => {
    es.close();
    state.running = false;
    $("runToken").disabled = false;
    $("runWallet").disabled = false;
    const payload = JSON.parse(e.data);
    state.payload = payload;
    state.receipts = new Map(payload.receipts.map((r) => [r.id, r]));
    if (payload.kind === "wallet") state.walletAddress = payload.wallet;
    renderPayload(payload);
  });
  es.addEventListener("error", (e) => {
    es.close();
    state.running = false;
    $("runToken").disabled = false;
    $("runWallet").disabled = false;
    let msg = "Something failed. Check the input and try again.";
    try { msg = JSON.parse(e.data).message; } catch {}
    $("resultsBody").innerHTML = `<div class="error-box"><strong>Agent stopped:</strong> ${esc(msg)}</div>`;
  });
}

$("runToken").addEventListener("click", () => runStream("investigate", $("tokenInput").value.trim()));
$("runWallet").addEventListener("click", () => runStream("wallet", $("walletInput").value.trim()));
$("tokenInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("runToken").click(); });
$("walletInput").addEventListener("keydown", (e) => { if (e.key === "Enter") $("runWallet").click(); });

// ---------- receipt rendering ----------
function badge(id) {
  const r = state.receipts.get(id);
  if (!r) return "";
  return `<button class="receipt-badge" data-receipt="${esc(id)}" title="Inspect receipt ${esc(id)}">⧉ ${esc(id)}</button>`;
}
function metric(id) {
  const r = state.receipts.get(id);
  if (!r) return "";
  return `<div class="metric"><div class="ml">${esc(r.label)}</div><div class="mv">${esc(r.display)}</div>${badge(id)}</div>`;
}
function scoreRing(score, band) {
  const color = band === "HIGH" ? "#f87171" : band === "ELEVATED" ? "#fbbf24" : band === "MODERATE" ? "#fde047" : "#4ade80";
  const c = 2 * Math.PI * 50;
  const filled = (Math.min(100, Math.max(0, score)) / 100) * c;
  return `<div class="score-ring">
    <svg width="118" height="118" viewBox="0 0 118 118">
      <circle cx="59" cy="59" r="50" fill="none" stroke="#1c2a22" stroke-width="10"/>
      <circle cx="59" cy="59" r="50" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="round"
        stroke-dasharray="${filled} ${c}"/>
    </svg>
    <div class="score-num"><div><b>${score}</b><br /><span>risk / 100</span></div></div>
  </div>`;
}
function componentsHtml(score) {
  return `<div class="components">${score.components.map((c) => `
    <div class="component">
      <div class="cl">${esc(c.label)}</div>
      <div class="cp">${c.points}<span style="color:var(--muted);font-size:13px"> / 25 pts</span></div>
      <div class="bar"><i style="width:${(c.points / 25) * 100}%"></i></div>
      <div style="margin-top:8px">${badge(c.inputReceiptId)} ${badge(c.receiptId)}</div>
    </div>`).join("")}</div>`;
}
function memoHtml(memo) {
  return `<h3 class="section">Agent memo — every claim cited</h3>
    <ul class="memo">${memo.map((m) => `<li>${esc(m.text)} ${m.receiptIds.map(badge).join(" ")}</li>`).join("")}</ul>`;
}
function warningsHtml(warnings) {
  if (!warnings?.length) return "";
  return `<div class="warnings">${warnings.map((w) => `⚠ ${esc(w)}`).join("<br />")}</div>`;
}
function verifyBoxHtml(count) {
  return `<div class="verify-box">
    <h3>Don't trust it. Verify it.</h3>
    <p>${count} receipts back this result. One click re-fetches every source (cache bypassed), recomputes derived figures from fresh inputs, and grades each receipt pass / drift / fail.</p>
    <button class="verify-btn" id="verifyBtn">Verify all ${count} receipts</button>
    <div id="verifyOut"></div>
  </div>`;
}

function renderPayload(p) {
  $("resultsBody").innerHTML = p.kind === "token" ? tokenHtml(p) : walletHtml(p);
  bindReceiptBadges();
  bindVerify();
  if (p.kind === "token") drawSpark(p.ohlcv.closes);
  if (p.kind === "wallet") bindExits(p);
}

function tokenHtml(p) {
  const t = p.token;
  const pools = p.pools.length ? `<h3 class="section">Top pools</h3>
    <table><thead><tr><th>Pool</th><th>Reserve</th><th>24h volume</th><th>24h change</th></tr></thead>
    <tbody>${p.pools.map((pool) => `<tr>
      <td><strong>${esc(pool.name)}</strong><br /><span class="mono">${esc(pool.dex)} · ${esc(pool.address ?? "")}</span></td>
      <td>${esc(state.receipts.get(pool.reserveReceiptId)?.display)} ${badge(pool.reserveReceiptId)}</td>
      <td>${esc(state.receipts.get(pool.volumeReceiptId)?.display)} ${badge(pool.volumeReceiptId)}</td>
      <td>${esc(state.receipts.get(pool.changeReceiptId)?.display)} ${badge(pool.changeReceiptId)}</td>
    </tr>`).join("")}</tbody></table>` : "";
  const holders = p.holdersTop.length ? `<h3 class="section">Largest holders</h3>
    <table><thead><tr><th>#</th><th>Wallet</th><th>Share</th><th>Value</th></tr></thead>
    <tbody>${p.holdersTop.map((h) => `<tr>
      <td>${h.rank}</td>
      <td class="mono">${esc(h.address)}${h.label ? `<br />${esc(h.label)}` : ""}</td>
      <td>${esc(state.receipts.get(h.pctReceiptId)?.display)} ${badge(h.pctReceiptId)}</td>
      <td>${esc(state.receipts.get(h.valueReceiptId)?.display)} ${badge(h.valueReceiptId)}</td>
    </tr>`).join("")}</tbody></table>` : "";
  const comps = p.comparables.length ? `<h3 class="section">Same-category comparables</h3>
    <table><thead><tr><th>Token</th><th>Pool reserve</th><th>24h volume</th></tr></thead>
    <tbody>${p.comparables.map((c) => `<tr>
      <td><strong>${esc(c.symbol)}</strong> ${esc(c.name ?? "")}<br /><span class="mono">${esc(c.address)}</span></td>
      <td>${esc(state.receipts.get(c.reserveReceiptId)?.display)} ${badge(c.reserveReceiptId)}</td>
      <td>${esc(state.receipts.get(c.volumeReceiptId)?.display)} ${badge(c.volumeReceiptId)}</td>
    </tr>`).join("")}</tbody></table>` : "";
  const chart = p.ohlcv.closes.length > 1 ? `<h3 class="section">Hourly closes (24h)</h3>
    <canvas class="spark" id="spark" width="900" height="240"></canvas>
    <p style="color:var(--muted);font-size:13px">Change ${esc(state.receipts.get(p.ohlcv.changeReceiptId)?.display ?? "")} ${badge(p.ohlcv.changeReceiptId)}
    · drawdown from high ${esc(state.receipts.get(p.ohlcv.drawdownReceiptId)?.display ?? "")} ${badge(p.ohlcv.drawdownReceiptId)}</p>` : "";

  return `
    <div class="verdict">
      ${scoreRing(p.score.score, p.score.band)}
      <div class="verdict-main">
        <span class="band ${p.score.band}">${p.score.band} RISK</span> ${badge(p.score.receiptId)}
        <h2>${esc(t.symbol)} — ${esc(t.name)}</h2>
        <div class="addr">${esc(t.address)}${t.categories.length ? " · " + esc(t.categories.join(", ")) : ""}${t.gtVerified ? " · GT Verified" : ""}</div>
        <p class="verdict-text">${esc(p.score.verdict)}</p>
      </div>
    </div>
    ${componentsHtml(p.score)}
    <div class="metrics">${p.headlineReceiptIds.map(metric).join("")}</div>
    ${memoHtml(p.memo)}
    ${chart}
    ${pools}
    ${holders}
    ${comps}
    ${warningsHtml(p.warnings)}
    ${verifyBoxHtml(p.receipts.length)}
  `;
}

function walletHtml(p) {
  const rows = p.holdings.map((h) => {
    const score = h.score
      ? `<span class="score-pill ${h.score.score >= 65 ? "hot" : h.score.score >= 40 ? "warm" : "cool"}">${h.score.score}/100</span> ${badge(h.score.receiptId)}`
      : `<span style="color:var(--muted)">—</span>`;
    const flags = h.flags.map((f) => `<div class="flag">⚠ ${esc(f.text)} ${f.receiptIds.map(badge).join(" ")}</div>`).join("");
    const exitBtn = h.score && h.score.score >= 40
      ? `<button class="exit-btn" data-exit="${esc(h.mint)}" data-amount="${esc(h.rawAmount)}" data-symbol="${esc(h.symbol)}">Build unsigned exit → USDC</button>`
      : "";
    return `<tr>
      <td><strong>${esc(h.symbol)}</strong><br /><span class="mono">${esc(h.mint)}</span>${flags}</td>
      <td>${esc(state.receipts.get(h.amountReceiptId)?.display)} ${badge(h.amountReceiptId)}</td>
      <td>${esc(state.receipts.get(h.priceReceiptId)?.display)} ${badge(h.priceReceiptId)}</td>
      <td><strong>${esc(state.receipts.get(h.valueReceiptId)?.display)}</strong> ${badge(h.valueReceiptId)}</td>
      <td>${esc(state.receipts.get(h.reserveReceiptId)?.display)} ${badge(h.reserveReceiptId)}</td>
      <td>${score}<div style="margin-top:8px">${exitBtn}</div></td>
    </tr>`;
  }).join("");
  return `
    <div class="verdict">
      <div class="verdict-main">
        <h2>Wallet watch</h2>
        <div class="addr">${esc(p.wallet)}</div>
        <p class="verdict-text">Read-only. Holdings from Solana RPC, values and risk from CoinGecko — all receipted.</p>
      </div>
    </div>
    <div class="metrics">
      ${metric(p.totalReceiptId)}
      ${metric(p.sol.balanceReceiptId)}
      ${metric(p.sol.valueReceiptId)}
      ${metric(p.flaggedCountReceiptId)}
    </div>
    ${memoHtml(p.memo)}
    <h3 class="section">Positions by value</h3>
    <div style="overflow-x:auto"><table>
      <thead><tr><th>Token</th><th>Amount</th><th>Price</th><th>Value</th><th>Total reserve</th><th>Risk</th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
    ${warningsHtml(p.warnings)}
    ${verifyBoxHtml(p.receipts.length)}
  `;
}

function drawSpark(closes) {
  const canvas = $("spark");
  if (!canvas || closes.length < 2) return;
  const ctx = canvas.getContext("2d");
  const W = canvas.width, H = canvas.height, pad = 18;
  const min = Math.min(...closes), max = Math.max(...closes);
  const span = max - min || 1;
  ctx.clearRect(0, 0, W, H);
  ctx.beginPath();
  closes.forEach((v, i) => {
    const x = pad + (i / (closes.length - 1)) * (W - pad * 2);
    const y = H - pad - ((v - min) / span) * (H - pad * 2);
    i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  });
  ctx.strokeStyle = "#5eead4";
  ctx.lineWidth = 3;
  ctx.lineJoin = "round";
  ctx.stroke();
  ctx.lineTo(W - pad, H - pad);
  ctx.lineTo(pad, H - pad);
  ctx.closePath();
  ctx.fillStyle = "rgba(94,234,212,0.12)";
  ctx.fill();
}

// ---------- receipt drawer ----------
function bindReceiptBadges(root = document) {
  root.querySelectorAll("[data-receipt]").forEach((el) => {
    el.addEventListener("click", () => openReceipt(el.getAttribute("data-receipt")));
  });
}
function openReceipt(id) {
  const r = state.receipts.get(id);
  if (!r) return;
  const tol = r.tolerance.kind === "exact"
    ? "exact match"
    : r.tolerance.kind === "relative"
      ? `±${(r.tolerance.value * 100).toFixed(1)}% relative`
      : `±${r.tolerance.value} absolute`;
  $("drawerBody").innerHTML = `
    <div class="rid">Receipt ${esc(r.id)} · ${esc(r.source.mode)}</div>
    <h3>${esc(r.label)}</h3>
    <div style="font-size:30px;font-weight:850">${esc(r.display)}</div>
    <dl class="kv">
      <dt>Provider</dt><dd>${esc(r.source.provider)}</dd>
      <dt>Endpoint</dt><dd class="mono">${esc(r.source.endpoint)}</dd>
      <dt>Field</dt><dd class="mono">${esc(r.source.fieldPath)}</dd>
      <dt>Fetched at</dt><dd>${esc(r.source.fetchedAt)}</dd>
      <dt>Tolerance</dt><dd>${esc(tol)}</dd>
    </dl>
    <h4 style="margin-bottom:6px">Raw value as returned</h4>
    <pre class="raw">${esc(r.source.raw)}</pre>
    <h4 style="margin-bottom:6px">Machine-checkable spec</h4>
    <pre class="raw">${esc(JSON.stringify(r.check, null, 2))}</pre>
    <p style="color:var(--muted);font-size:13.5px">Verify re-fetches this exact source and compares within tolerance. Derived receipts recompute from their input receipts' fresh values.</p>
  `;
  $("drawer").hidden = false;
  $("scrim").hidden = false;
}
function closeDrawer() {
  $("drawer").hidden = true;
  $("scrim").hidden = true;
}
$("drawerClose").addEventListener("click", closeDrawer);
$("scrim").addEventListener("click", closeDrawer);

// ---------- verify ----------
function bindVerify() {
  const btn = $("verifyBtn");
  if (!btn) return;
  btn.addEventListener("click", async () => {
    btn.disabled = true;
    btn.textContent = "Re-fetching every source…";
    try {
      const res = await fetch("/api/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ receipts: [...state.receipts.values()] }),
      });
      const out = await res.json();
      if (!res.ok) throw new Error(out.error ?? "Verify failed");
      renderVerify(out);
    } catch (e) {
      $("verifyOut").innerHTML = `<div class="error-box">${esc(e.message)}</div>`;
    } finally {
      btn.disabled = false;
      btn.textContent = `Verify all ${state.receipts.size} receipts`;
    }
  });
}
function renderVerify(out) {
  const s = out.summary;
  for (const r of out.results) {
    document.querySelectorAll(`[data-receipt="${CSS.escape(r.id)}"]`).forEach((el) => {
      el.classList.remove("pass", "drift", "fail", "unavailable");
      el.classList.add(r.status);
    });
  }
  $("verifyOut").innerHTML = `
    <div class="verify-summary">
      <span class="vsum pass">✓ ${s.pass} pass</span>
      <span class="vsum drift">~ ${s.drift} drift</span>
      <span class="vsum fail">✗ ${s.fail} fail</span>
      <span class="vsum unavailable">? ${s.unavailable} unavailable</span>
      <span class="vsum">checked ${esc(out.checkedAt)}</span>
    </div>
    <p class="verify-note">${esc(out.note)}</p>
    <details class="verify-details" ${s.fail || s.unavailable ? "open" : ""}>
      <summary>Per-receipt results (${s.total})</summary>
      <div style="overflow-x:auto"><table>
        <thead><tr><th>Receipt</th><th>Figure</th><th>Was</th><th>Now</th><th>Δ</th><th>Status</th></tr></thead>
        <tbody>${out.results.map((r) => `<tr>
          <td>${badge(r.id)}</td>
          <td>${esc(r.label)}${r.note ? `<br /><span style="color:var(--muted);font-size:12.5px">${esc(r.note)}</span>` : ""}</td>
          <td class="mono">${esc(fmtVal(r.oldValue))}</td>
          <td class="mono">${esc(fmtVal(r.freshValue))}</td>
          <td class="mono">${r.deltaPct === null ? "—" : r.deltaPct.toFixed(2) + "%"}</td>
          <td><span class="status ${r.status}">${r.status}</span></td>
        </tr>`).join("")}</tbody>
      </table></div>
    </details>`;
  bindReceiptBadges($("verifyOut"));
}
function fmtVal(v) {
  if (v === null || v === undefined) return "null";
  if (typeof v === "number") return Math.abs(v) >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : String(Number(v.toPrecision(6)));
  return String(v);
}

// ---------- unsigned exit ----------
function bindExits(p) {
  document.querySelectorAll("[data-exit]").forEach((el) => {
    el.addEventListener("click", async () => {
      el.disabled = true;
      el.textContent = "Asking Jupiter…";
      try {
        const res = await fetch("/api/exit", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            owner: state.walletAddress,
            mint: el.getAttribute("data-exit"),
            amountRaw: el.getAttribute("data-amount"),
          }),
        });
        const out = await res.json();
        if (!res.ok) throw new Error(out.error ?? "Exit build failed");
        for (const r of out.receipts) state.receipts.set(r.id, r);
        renderExit(out, el.getAttribute("data-symbol"));
      } catch (e) {
        alert(e.message);
      } finally {
        el.disabled = false;
        el.textContent = "Build unsigned exit → USDC";
      }
    });
  });
}
function renderExit(out, symbol) {
  const expected = state.receipts.get(out.expectedUsdReceiptId);
  $("exitBody").innerHTML = `
    <h3 style="margin-top:0">Unsigned exit: ${esc(symbol)} → USDC</h3>
    <p style="color:var(--muted)">Router <strong style="color:var(--text)">${esc(out.router ?? "—")}</strong> ·
      expected <strong style="color:var(--text)">${esc(expected?.display ?? "—")}</strong> ${badge(out.expectedUsdReceiptId)}</p>
    <div class="metrics">${out.receipts.map((r) => metric(r.id)).join("")}</div>
    ${out.unsignedTransaction ? `
      <label for="txText">Unsigned transaction (base64) — sign in your own wallet</label>
      <textarea class="tx" id="txText" readonly>${esc(out.unsignedTransaction)}</textarea>
      <button class="verify-btn" id="copyTx" style="margin-top:12px">Copy transaction</button>
      <p class="verify-note">Request ID ${esc(out.requestId ?? "—")}${out.lastValidBlockHeight ? ` · last valid block height ${esc(out.lastValidBlockHeight)}` : ""}${out.expireAt ? ` · expires ${esc(out.expireAt)}` : ""}</p>
    ` : `<div class="error-box">No signable transaction returned. ${out.mode === "fixture" ? "Fixture mode simulates the quote and never fabricates a transaction." : "Jupiter quoted but could not build — see warnings."}</div>`}
    ${warningsHtml(out.warnings)}
  `;
  $("exitModal").hidden = false;
  bindReceiptBadges($("exitBody"));
  const copy = $("copyTx");
  if (copy) copy.addEventListener("click", async () => {
    await navigator.clipboard.writeText($("txText").value);
    copy.textContent = "Copied ✓";
  });
}
$("exitClose").addEventListener("click", () => { $("exitModal").hidden = true; });
$("exitModal").addEventListener("click", (e) => { if (e.target === $("exitModal")) $("exitModal").hidden = true; });

init().then(() => {
  const demo = new URLSearchParams(location.search).get("demo");
  if (demo === "token") $("runToken").click();
  if (demo === "wallet") { setTab("wallet"); $("runWallet").click(); }
});
