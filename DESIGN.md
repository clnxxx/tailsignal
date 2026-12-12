# TailSignal — design notes

Internal working doc. Judge-facing story lives in `README.md`.

## Concept

**Machine-verifiable grounding.** The track's lens is "does it act reliably on its own, and are
its answers grounded in data?" Most entries will show numbers with a source tag. TailSignal goes
one step further: every figure is a receipt with a machine-readable check spec, and a verifier
re-fetches the source and grades each figure pass/drift/fail. The demo moment is pressing
**Verify** and watching 40+ receipts re-check live.

Two flows, one mechanic:

1. **Token investigation** — mint/ticker → market, liquidity, security, holders, OHLCV,
   comparables → risk score + cited memo.
2. **Wallet watch** — wallet → RPC holdings → CoinGecko valuation → long-tail deep-dive →
   flagged positions → unsigned Jupiter exit to USDC (user signs; we never do).

## Differentiation

Track-suggested ideas: token due-diligence memo, "why did it move", treasury agent, new-pool
scout, price-check plugin. The Builder Kit recipe is a 24/7 market agent showing which endpoint
powers each screen part.

TailSignal is distinct in three ways:

- **Receipts + verifier as the product**, not source labels. A label says "trust me, it came from
  CoinGecko"; a receipt lets a judge re-run the exact fetch and compare within a stated tolerance.
  Derived figures (score, position value) recompute from fresh inputs, so the whole memo is
  falsifiable, not just the raw inputs.
- **Wallet → action loop**: investigation ends in an unsigned exit transaction for flagged
  positions, with the quote itself receipted (expected output, price impact, fee). Research,
  monitoring, decision and action in one agent, without custody.
- **No LLM in the number path.** Synthesis is deterministic rules over receipted values. This is
  a reliability feature we should say out loud in the video: the agent cannot hallucinate a price.

Note: public search already shows similar-surface entries (rug-score bots, wallet sentinels with
endpoint tags). The verifier and unsigned-exit loop are the differentiators — lead the demo with
them, not with "another risk score".

## Endpoint map (verified from docs, 2026-12-11)

Auth: Analyst/Lite/Pro → `https://pro-api.coingecko.com/api/v3` + `x-cg-pro-api-key`;
Demo → `https://api.coingecko.com/api/v3` + `x-cg-demo-api-key`. Network id for Solana: `solana`.

| Endpoint | Key params | Fields relied on | Plan |
| --- | --- | --- | --- |
| `GET /onchain/search/pools` | `query`, `network=solana`, `include=base_token,quote_token,dex` | `included[]` token `attributes.address/symbol` | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}` | `include=top_pools` | `data.attributes.price_usd/fdv_usd/market_cap_usd/total_reserve_in_usd/volume_usd.h24` | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}/info` | — | `gt_score`, `holders.count`, `holders.distribution_percentage.top_10`, `mint_authority`, `freeze_authority`, `is_honeypot`, `developer_holding_percentage`, `gt_category_ids` | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}/pools` | `include=base_token,quote_token,dex`, `page=1` | `data[].attributes.reserve_in_usd/volume_usd.h24/price_change_percentage.h24/name/address` | Demo+ |
| `GET /onchain/networks/solana/tokens/{address}/top_holders` | `holders=10` (Solana max 40) | `data.attributes.holders[].percentage/value/address/label` | Analyst+ |
| `GET /onchain/networks/solana/tokens/{address}/ohlcv/hour` | `aggregate=1`, `limit=24`, `currency=usd` | `data.attributes.ohlcv_list` = `[ts,o,h,l,c,v]`, newest first | Analyst+ |
| `GET /onchain/categories/{category_id}/pools` | `include=base_token,quote_token,dex,network`, `sort=h24_volume_usd_desc` | pool `reserve_in_usd`, `h24_volume_usd` (note: flat field here, not `volume_usd.h24`), `included` base tokens | Analyst+ |
| `GET /onchain/pools/megafilter` | `networks=solana`, `reserve_in_usd_min/max`, `include=…`, `sort=h24_volume_usd_desc` | same pool shape as category pools | Analyst+ |
| `GET /onchain/simple/networks/solana/token_price/{addresses}` | `include_market_cap/24hr_vol/24hr_price_change/total_reserve_in_usd=true` | `data.attributes.token_prices{addr}`, `total_reserve_in_usd{addr}`, `h24_price_change_percentage{addr}` (≤100 addrs Analyst) | Demo+ |

Solana RPC (JSON-RPC POST to `SOLANA_RPC_URL`):

- `getBalance [address]` → `result.value` lamports.
- `getTokenAccountsByOwner [address, {programId}, {encoding:"jsonParsed"}]` for SPL Token
  `TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA` and Token-2022
  `TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb` →
  `result.value[].account.data.parsed.info.{mint,tokenAmount.{amount,decimals,uiAmount}}`.

Jupiter Swap API v2:

- `GET https://api.jup.ag/swap/v2/order?inputMint=&outputMint=&amount=&taker=` → quote +
  unsigned base64 `transaction`, `outAmount`, `router`, `priceImpactPct`, `feeBps`,
  `requestId`, `lastValidBlockHeight` / `expireAt`. `transaction:""` + `errorCode` when quoted
  but unbuildable. We never call `/execute`. No key needed at low rate (~0.5 rps); `x-api-key`
  header raises limits. (v1 `lite-api.jup.ag/swap/v1/quote` + `/swap` is being phased out.)

## What runs today (fixture mode)

Everything: investigation (43 receipts), wallet watch (49 receipts), verification of both
(100% pass against fixture source), unsigned-exit quote (simulated, no fabricated transaction),
SSE agent trace, receipt drawer, verify panel, exit modal. `npm test` proves it end to end.
Screenshots in `docs/screenshots/` (fixture-labelled).

Fixture design: responses mirror documented shapes; demo token/wallet are curated, other
addresses get deterministic seeded profiles so any input runs. Mode is stamped on every receipt
and bannered in the UI — fixture numbers can never be mistaken for live data.


## Live verification (2026-12-12, Analyst key)

All nine CoinGecko endpoints smoke-tested live (HTTP 200): search/pools, token data, token info,
pools, top_holders (Beta works on Solana; percentage/value are strings), OHLCV hour (newest-first
confirmed), category pools (flat `h24_volume_usd` confirmed), megafilter (`volume_usd.h24` object
— opposite of categories; code handles both), simple token price (unknown mints omitted or explicit
null). Live shape notes: `mint_authority`/`freeze_authority` are `"yes"|"no"`; `is_honeypot` is
`"unknown"` even for BONK/MEW (scoring adds 5 pts); `total_reserve_in_usd` can be a huge-precision
string or ~0 for brand-new pools; `developer_holding_percentage` may be null.

End-to-end live runs (receipts → Verify, cache bypassed):
- BONK 29/100, WIF/POPCAT/FARTCOIN 21, MEW 46 ELEVATED, AU79 63, PUMPCHAN 80 — verify 43/43,
  43/43, 37/37 pass; AU79 re-verified after 2 min delay, still 37/37 pass.
- Wallet watch on MEW's top holder (108 positions): 206 receipts, verify 206/206 pass.
  A 1,136-position wallet also completes bounded at 206 receipts with truncation warnings.
- Jupiter unsigned exit live (10M MEW → USDC, router jupiterz): unsigned transaction returned,
  expected ~$2.5k, price impact 0.00%, fee 10 bps; exit receipts verify 4/4. Never signed.

Fixes made during live bring-up:
- CoinGecko transient 500s on simple-price batches → 3-attempt retry with backoff; wallet pricing
  chunked (50/batch, 4 parallel, cap 300 mints) with per-chunk failure degrading to null prices +
  warning instead of killing the flow.
- Real wallets explode receipt counts (5,733 for 1,136 positions; verify body too large) →
  top-30-by-value receipt cap, position-count receipts per token program, honest truncation
  warnings, verifier cap 400, body limit 2MB.
- Pool/comparable/holder receipts now extract by address match, not array index (rankings shift
  between fetches).
- Null-safe displays (missing holder distribution / dev holding show "—", memo says so);
  verifier treats value→null as unavailable, null→null as pass.
- Live-mode inputs prefill real demo picks (fixture addresses would error live); `?demo=token`
  and `?demo=wallet` work in both modes. Env overrides: `TAILSIGNAL_DEMO_TOKEN/WALLET`.

Tolerances (unchanged, validated live): price 2% rel, FDV/mcap 3%, reserve 5%, volume 8%,
pool reserve 5% / volume 8% / change 1.5pp, GT 2, top-10 share 1pp, OHLCV change/drawdown 2pp,
comparables 8–10%, wallet price/value 3%, Jupiter output 3%. Drift band = 3× tolerance.

## Demo picks (2026-12-12)

- Token: **MEW** (`MEW1gQWJ3nEXg2qgERiKu7FAFj79PHvQVREQUzScPP5`) — 46/100 ELEVATED, $21.9M FDV,
  156k holders, top-10 hold 76.9%, GT 46. Established enough to be stable through Dec 15,
  concentrated enough to tell the story. Backup: AU79 (63/100, 24 holders, dev 90.7%) — vivid
  but brand-new and may not survive to video day; re-check score before recording.
- Wallet: **`555oNTKdRECgyLn8fBvySoN6hXMCszFq1Y4oea9p3ZFB`** (MEW top holder, 38.2%) — 108
  positions, $8.50M priced, 6 flagged incl. MEW itself. One narrative: investigate MEW → watch
  the wallet that holds $8.36M of it → unsigned exit. Public onchain address, read-only.
- Screenshots re-shot live 2026-12-12 (MEW + demo wallet), no key/personal data visible.

## Hosting recommendation

Deploy the live demo publicly, with guardrails. Rationale: judges reward a clickable live demo
("Execution: a judge can run it from the README" — a URL beats a clone), Analyst quota
(500k calls / 500 RPM, free to Dec 31) dwarfs judging traffic (investigation ≈7 calls, wallet
≈6–12, verify grouped re-fetch), and the key stays server-side. Abuse risk is quota burn, not
key theft: mitigate with the existing 60s cache plus a simple per-IP rate limit and a global
daily call cap in front of /api/*, and keep fixture mode as the documented fallback if quota
dies. Repo + video remain the submission backbone; the URL is upside, not a dependency.
Guardrails implemented 2026-12-12 in `src/server.ts` (per-IP 30 expensive requests/10 min,
global 5,000/day, env-tunable via `TAILSIGNAL_RATE_PER_IP` / `TAILSIGNAL_DAILY_CAP`, 429 JSON;
smoke test passes and the limit was verified live in fixture mode).
Not deployed yet — needs a host account decision from the user.

## When the Analyst key arrives — checklist (done 2026-12-12, see above)

1. Put key in `.env` (`COINGECKO_PLAN=analyst`), restart, confirm badge flips to Live.
2. Smoke each endpoint once with a real mint (e.g. BONK) and a real wallet; compare shapes
   against fixtures, especially:
   - `top_holders` availability/coverage on Solana (Beta) and `percentage` semantics.
   - `token info` `holders.distribution_percentage` presence for long-tail mints; `is_honeypot`
     values on Solana (may be `unknown` often — scoring already handles it).
   - Category pools volume field (`h24_volume_usd` flat vs `volume_usd.h24`) — code handles both.
   - OHLCV ordering (docs example is newest-first; extractor sorts by timestamp either way).
   - Simple price: unknown mints are omitted from maps → price receipt value `null`; confirm UI
     shows "—" and verifier treats null→null as pass, null→value as fail (categorical compare).
3. Test Jupiter order live with a tiny real position (quote only; do not sign): confirm
   `transaction` non-empty, `priceImpactPct`/`feeBps` present, error shape when taker lacks funds.
4. Test public RPC reliability from the demo network; consider a free-tier RPC URL in `.env`
   for the video (public mainnet-beta rate-limits `getTokenAccountsByOwner` under load).
5. Re-shoot screenshots + record demo video in live mode; keep one fixture screenshot only if
   labelled. Update README screenshot caption.
6. Pick demo token/wallet for the video: a real long-tail token with thin liquidity and
   concentrated holders (score 40–75 tells the best story), and a wallet holding it.

## Risks

- **Rate limits:** investigation ≈ 7 CoinGecko calls, wallet ≈ 1 + up to 6 deep-dives, verify
  re-fetches grouped by endpoint (cache bypassed). Analyst 500 RPM is plenty; Demo key would be
  tighter. 60s response cache (verify bypasses) protects repeat runs.
- **RPC reliability:** public endpoint can 429/timeout on large wallets. Mitigation: env-configured
  RPC, clear error surfacing, deep-dive cap of 6.
- **Jupiter API changes:** v2 `/order` is current recommended path; v1 lite-api phasing out.
  Base URL is env-configured; response handling tolerates missing optional fields.
- **Holder data Beta:** coverage/freshness varies; distribution may be absent for new mints.
  Scoring treats missing GT/concentration conservatively; warnings surface gaps.
- **Verify drift false alarms:** fast-moving long-tail prices can exceed tolerance between memo
  and verify. Drift band (≤3× tolerance) + per-figure tolerances are the mitigation; explain in
  video that drift is the system working, not failing.
- **Ticker ambiguity:** search picks exact symbol match else first Solana token; memo shows the
  resolved mint so a wrong pick is visible. Address input always preferred.
- **Pool ordering on verify:** pool/comparable receipts extract by array index; if ranking changes
  between fetches, values may drift/fail. Acceptable (honest signal), could harden by matching
  pool address in the extractor if time permits.

## Plan to Dec 15 (submit by Dec 16 07:59 HKT)

- **Dec 12:** DONE — live smoke, fixes, demo picks, live screenshots (see Live verification).
  Remaining: hosting decision + deploy if approved.
- **Dec 13:** Polish pass: verify-drift tuning with real data, error states, mobile check,
  receipt drawer + exit modal screenshots; build-in-public post.
- **Dec 14:** Record ≤3-min demo video (script: problem → investigate → receipt drawer → Verify
  all → wallet flag → unsigned exit → close). Final README screenshots in live mode.
- **Dec 15:** GitHub repo public, final end-to-end run from clean clone (`npm install && npm start`
  with and without key), submit on Superteam with repo + demo + video links. Buffer day — do not
  plan new features.

## Open questions

- Live demo hosting: deploy publicly (key server-side, rate-limit risk if judges hammer it) vs
  repo-only + video. Leaning: deploy with fixture fallback documented; Analyst quota is large.
- Optional LLM narrator over receipted facts (numbers still rule-bound)? Only if time after
  live polish; must cite receipt ids and never introduce figures. Default: skip — determinism is
  the pitch.
- Watch/alerts (re-verify on a schedule, notify on drift)? Natural v2; out of scope for deadline.
