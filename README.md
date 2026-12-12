# TailSignal — every number ships with a receipt

**Long Tail: AI Agents with CoinGecko Data** (Superteam × CoinGecko) · AI Agents track

**Live demo:** <!-- TODO: paste the deployed URL here, e.g. https://tailsignal.onrender.com -->
_(free-tier host: first load after idle can take ~1 minute to wake)_

TailSignal is an agent that investigates long-tail Solana tokens and watches Solana wallets.
Most agents ask you to trust their numbers. TailSignal attaches a **machine-verifiable receipt**
to every figure it shows — source endpoint, field path, fetched-at timestamp, raw value, and a
tolerance — and one click re-checks all of them against the live source.

- **Token investigation** — paste a mint address or ticker. The agent gathers market, liquidity,
  security, holder, history and comparable data from CoinGecko, scores risk from receipted inputs
  only, and writes a memo in which every claim is cited to receipts.
- **Wallet watch** — paste a wallet address (read-only). Holdings are read from Solana RPC, valued
  with CoinGecko in chunked batches (real wallets carry 100+ spam positions; pricing caps at 300
  mints and the top 30 positions by value are receipted, the tail counted), deep-dived for
  long-tail risk, and flagged positions get an **unsigned Jupiter exit transaction** to USDC that
  you review and sign yourself.
- **Verify** — re-fetches every receipt's source with cache bypassed, recomputes derived figures
  (position values, risk score) from fresh inputs, and grades each receipt **pass / drift / fail**.
  Market movement shows up as drift. Fabrication would show up as fail.

TailSignal never holds keys, never signs, and never broadcasts.

![Token investigation](docs/screenshots/token-investigation.png)
![Wallet watch](docs/screenshots/wallet-watch.png)

*Screenshots are live mode (CoinGecko Analyst key), taken 2026-12-12: MEW investigation and a public wallet holding it. Fixture mode is labelled in the UI when no key is configured.*

## Run it

Requires Node.js ≥ 20.

```bash
npm install
npm start
# → http://localhost:8787
```

That's it. With no API key the app runs in **fixture mode**: clearly-labelled demo data with the
exact CoinGecko / Solana RPC / Jupiter response shapes, so every flow — investigation, wallet
watch, verification, exit build — works end to end. Fixture data is never presented as live:
the UI shows a fixture banner, every receipt records `mode: "fixture"`, and fixture mode never
fabricates a signable transaction.

For live data, copy `.env.example` to `.env` and add your key:

```bash
cp .env.example .env
# COINGECKO_API_KEY=CG-...        (Analyst hackathon key, or a Demo key)
# COINGECKO_PLAN=analyst          (or "demo")
npm start
```

| Variable | Meaning |
| --- | --- |
| `COINGECKO_API_KEY` | CoinGecko API key. Empty = fixture mode. Never commit this. |
| `COINGECKO_PLAN` | `analyst` (default; pro-api + `x-cg-pro-api-key`) or `demo` (api + `x-cg-demo-api-key`). |
| `TAILSIGNAL_FIXTURE` | `1` forces fixture mode even with a key. |
| `SOLANA_RPC_URL` | Solana JSON-RPC endpoint (default: public mainnet-beta). |
| `JUPITER_API_BASE` | Jupiter Swap API base (default `https://api.jup.ag/swap/v2`). |
| `JUPITER_API_KEY` | Optional; raises Jupiter rate limits. |
| `PORT` | HTTP port (default 8787). |
| `TAILSIGNAL_DEMO_TOKEN` / `TAILSIGNAL_DEMO_WALLET` | Live-mode prefilled demo inputs (defaults: MEW mint and a public wallet holding it). |
| `TAILSIGNAL_RATE_PER_IP` | Public-hosting guardrail: expensive `/api/*` requests per IP per 10 min (default 30; `0` disables). |
| `TAILSIGNAL_DAILY_CAP` | Public-hosting guardrail: expensive `/api/*` requests per day, all IPs (default 5000; `0` disables). |

Tests (fixture mode, no key needed):

```bash
npm test
```

## Deploy (public demo)

The repo ships a `render.yaml` Blueprint for [Render](https://render.com)'s free web service:

1. Push this repo to GitHub (public).
2. In Render: **New → Web Service**, connect the GitHub repo. Render reads `render.yaml`
   (Node, build `npm install --include=dev && npm run build`, start `node dist/server.js`,
   health check `/api/health`).
3. When prompted for environment variables, paste your key into `COINGECKO_API_KEY`
   (`COINGECKO_PLAN=analyst` is preset). The key stays server-side; it is never committed
   and never sent to the browser.
4. **Create Web Service** and wait for the `*.onrender.com` URL, then put it in the
   "Live demo" line at the top of this README.

Notes:

- The server binds `0.0.0.0:$PORT` (hosts inject `PORT`; default 8787 locally).
- A `Procfile` (`web: npm start`) is included for other Node hosts.
- Free-tier services sleep when idle; the first request after a nap can take ~1 minute.
- Public guardrails are on by default: expensive `/api/*` endpoints are limited to
  30 requests per IP per 10 minutes (`TAILSIGNAL_RATE_PER_IP`) and 5,000 requests/day
  across all IPs (`TAILSIGNAL_DAILY_CAP`); `/api/health` and `/api/config` are exempt.
  Set either to `0` to disable. This protects the API quota, since the key itself
  never leaves the server.
- Without `COINGECKO_API_KEY` the deployed demo runs in labelled fixture mode.

## How CoinGecko API is used

CoinGecko onchain data (network `solana`) is the core of every answer. Analyst plan endpoints
(top holders, token OHLCV, category pools, megafilter) are used where the hackathon key allows;
the same code paths run against fixture shapes without a key.

| Endpoint | Used for |
| --- | --- |
| `GET /onchain/search/pools?query=&network=solana&include=base_token,quote_token,dex` | Resolve a ticker to a Solana mint |
| `GET /onchain/networks/solana/tokens/{address}?include=top_pools` | Price, FDV, market cap, total reserve, 24h volume |
| `GET /onchain/networks/solana/tokens/{address}/info` | GT Score, holder count/distribution, mint & freeze authority, honeypot flag, developer holding, categories |
| `GET /onchain/networks/solana/tokens/{address}/pools?include=base_token,quote_token,dex` | Top pools: reserve, volume, price change |
| `GET /onchain/networks/solana/tokens/{address}/top_holders?holders=10` | Largest holders: share and USD value (Analyst+) |
| `GET /onchain/networks/solana/tokens/{address}/ohlcv/hour?aggregate=1&limit=24&currency=usd` | Hourly closes, 24h change, drawdown from high (Analyst+) |
| `GET /onchain/categories/{category_id}/pools?include=base_token,quote_token,dex,network` | Same-category comparables (Analyst+) |
| `GET /onchain/pools/megafilter?networks=solana&reserve_in_usd_min=&reserve_in_usd_max=` | Liquidity-peer comparables fallback (Analyst+) |
| `GET /onchain/simple/networks/solana/token_price/{addresses}?include_total_reserve_in_usd=true&…` | Batch valuation of wallet holdings + SOL |

Auth: Analyst/Lite/Pro keys go to `https://pro-api.coingecko.com/api/v3` with header
`x-cg-pro-api-key`; Demo keys go to `https://api.coingecko.com/api/v3` with `x-cg-demo-api-key`.
The key lives only in `.env` on the server; the browser never sees it.

**Attribution:** "Data by CoinGecko" is shown in the UI footer, per the CoinGecko attribution guide.

## How Solana is used

- **Holdings from chain, not an indexer:** `getBalance` and `getTokenAccountsByOwner`
  (`jsonParsed`, both SPL Token `Tokenkeg…` and Token-2022 `TokenzQd…` programs) read a wallet's
  actual token accounts. Amounts are receipted against the RPC response and re-verified the same way.
- **Solana onchain market data** via CoinGecko's `solana` network (pools, holders, OHLCV above).
- **Unsigned exits via Jupiter:** `GET https://api.jup.ag/swap/v2/order?inputMint=&outputMint=USDC&amount=&taker=`
  returns a quote plus an unsigned transaction. TailSignal shows the quote receipts
  (expected output, price impact, fee) and the base64 transaction for the user to sign in their
  own wallet. It never calls `/execute`, never signs, and never broadcasts.

## The receipt system

Every figure is a receipt object:

```json
{
  "id": "R17",
  "label": "Top-10 holder share",
  "value": 46.8,
  "display": "46.8%",
  "source": {
    "provider": "coingecko",
    "endpoint": "/onchain/networks/solana/tokens/{address}/info",
    "fieldPath": "data.attributes.holders.distribution_percentage.top_10",
    "fetchedAt": "2026-12-12T01:23:45.000Z",
    "mode": "live",
    "raw": "46.8000"
  },
  "tolerance": { "kind": "absolute", "value": 1 },
  "check": { "kind": "coingecko", "path": "…", "extract": { "path": "data.attributes…" } }
}
```

- **Direct receipts** record the exact endpoint + field and a machine-readable `check` spec.
- **Derived receipts** (position value = amount × price, risk score = sum of component points,
  each component a rule over a direct receipt) record formula + input receipt ids.
- **The verifier** groups checks by source, re-fetches each once with cache bypassed, re-extracts,
  recomputes derived values from fresh inputs, and grades pass (within tolerance) / drift
  (within 3× tolerance — normal market movement) / fail / unavailable.
- **Synthesis cannot invent numbers:** the memo is rule-based over receipted values. There is no
  language model in the number path. If a source fails, the agent reports it as a warning instead
  of filling the gap.

Risk score (0–100, higher = riskier) = liquidity depth (25) + holder concentration (25) +
GT Score (25) + authorities/honeypot (25). Each component is itself a receipt, so the score is
fully re-derivable during verification.

## Architecture

One Node process, TypeScript, zero runtime dependencies.

```
public/            UI (vanilla JS/CSS): trace, verdict, receipt drawer, verify panel, exit modal
src/server.ts      HTTP + SSE streaming of agent steps; JSON API
src/agent.ts       Agent orchestration: investigate / wallet / exit / verifier
src/clients.ts     CoinGecko, Solana RPC, Jupiter clients + fixture mode
src/receipts.ts    Receipt types, extraction, scoring rules, formatting
scripts/smoke.mjs  End-to-end fixture test (npm test)
```

API: `GET /api/stream/investigate?input=` and `GET /api/stream/wallet?input=` (SSE agent steps +
result), `POST /api/investigate`, `POST /api/wallet`, `POST /api/verify`, `POST /api/exit`,
`GET /api/health`, `GET /api/config`. Append `?demo=token` or `?demo=wallet` to the UI URL to
auto-run a demo flow.

## Safety & honesty

- No private keys anywhere; no signing; no broadcasting; wallet input is read-only.
- API keys only via `.env`, never committed, never sent to the browser.
- Fixture mode is labelled in the banner, the mode badge, and every receipt. Fixture quotes never
  include a fabricated signable transaction.
- The verifier only re-fetches allowlisted sources (CoinGecko `/onchain/…`, three read-only RPC
  methods, Jupiter order params) — receipt check specs cannot be turned into arbitrary requests.
- Not financial advice. The risk score is a transparent heuristic; its inputs are shown so you
  can disagree with it — and verify them.

## Built during the hackathon

TailSignal was built from scratch during the Long Tail build window (from 1 Dec 2026).
See `DESIGN.md` for concept notes, endpoint map, and the remaining plan.
