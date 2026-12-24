# Build complete — Pivot crypto ingestion to Binance public data; remove Coinbase/Kraken

This build implemented the baby PRD at
`runs/8febae05-df0e-41c3-b5d7-590831ab998a/baby-prd.md` and
`runs/8febae05-df0e-41c3-b5d7-590831ab998a/spec/PHASE_1_SPEC.md`: Mizan's crypto market-data
ingestion pivoted entirely from Coinbase (primary)/Kraken (fallback) — both unreachable from the
developer's network — to Binance public data only (`data.binance.vision` bulk klines +
`data-api.binance.vision` REST), with all Coinbase/Kraken code and tests deleted. This is a single
narrow build phase (`TOTAL_PHASES=1`), built by two agents in sequence (Part A, Part B) and
reviewed at this commit.

## Phases shipped

- **Part A (core pivot).** New `mizan/crypto/ingest_binance.py` (symbol mapping to `{TICKER}USDT`,
  magnitude-based ms/µs timestamp normalisation in `models.py`'s `_parse_binance_kline_row`, bulk
  monthly-zip fetch + SHA-256 `.CHECKSUM` verification + headerless-CSV parse, REST klines
  fetch/parse, `exchangeInfo`-based availability). Rewritten `mizan/crypto/ingest.py` orchestrator
  and `mizan/cli/crypto.py` (Binance-only help text, per-token availability printed). Deleted
  `mizan/crypto/ingest_coinbase.py`, `mizan/crypto/ingest_kraken.py`, and their tests. Rewritten
  `tests/test_crypto_models.py` and `tests/test_crypto_ingest_integration.py` against the Binance
  path; new `tests/test_crypto_ingest_binance.py`, including the Windows-illegal-filename
  regression reproduced as an unstubbed on-disk cache test.
- **Part B (edges, provenance, docs).** Hardened `ingest_binance.py`/`ingest.py` for the explicit
  edge cases the spec's red-team review (R1–R6) called out: cached bulk-zip bytes are
  re-verified against a stored digest marker on every read, not only on first fetch (R1); gaps
  are computed only inside each symbol's own empirically-observed `[first_date, last_date]` range
  (R3); a bulk-unit 404 falls through to the next layer rather than being treated as proof a
  symbol never existed; a missing `.CHECKSUM` sidecar fails closed. Re-based
  `BacktestCostParams.taker_fee_rate` default `0.006 → 0.001`, documented in-code as
  secondary-sourced/provisional (S1), with both `taker_fee_rate` and `slippage_rate` carrying
  `Field(gt=0.0)` so neither can be zeroed via override (R2). Added fiqh register entry #5
  (`data_source_provenance`, CC BY-NC-SA 4.0 bulk-archive licence, REST licence basis recorded as
  unverified) and extended the register validator to `1..5`. `mizan/crypto/report.py` gained
  `render_crypto_data_provenance`, disclosing unequal per-token listing histories (R4), any
  non-`TRADING` `exchangeInfo` status as a freeze-risk caveat (R5), and whenever a result depends
  on REST-sourced (unverified-licence) bars (R6). Added `scripts/binance_live_pull.py` as a
  standalone, test/CI-excluded manual live-data command (`tests/test_scrub_guard.py` enforces the
  exclusion). Updated `README.md` and `docs/crypto/*.md` to stop naming Coinbase/Kraken as current
  data sources and to state honestly what has/has not been run on real Binance data.

## Acceptance criteria — final status

All 16 acceptance criteria from the baby PRD are met, independently re-verified this turn:

| AC | Requirement | Verified by |
|----|-------------|-------------|
| 1 | Coinbase/Kraken modules deleted | `ingest_coinbase.py`/`ingest_kraken.py` absent from `mizan/crypto/`; confirmed by directory listing |
| 2 | No current-state Coinbase/Kraken refs | `tests/test_scrub_guard.py`; independent grep over `mizan/`, CLI help, `docs/crypto/*.md` found only historical "superseded" notes in older `PHASE_*_SPEC.md` files, which the PRD explicitly allows |
| 3 | Binance module writes same `candles`/cache/bar model | `tests/test_crypto_ingest_integration.py`, `test_ingest_universe_candles_all_symbols_present` |
| 4 | Only the two Binance hosts, no auth | `ingest_binance.py`'s `_BULK_BASE`/`_REST_BASE` constants; `MockTransport`-based tests assert no other host, no key/header |
| 5 | Per-token existence + date range; loud, no substitute | `BinanceSymbolReport`; `test_ingest_universe_candles_raises_when_symbol_absent` |
| 6 | Missing days/partial months/delisted explicit | `test_ingest_universe_candles_reports_interior_gap_not_boundary_days`, `test_unpublished_bulk_month_is_recorded_as_unpublished_not_an_exception` |
| 7 | Universe locked 14; nine rejects incl. BNB | `tests/test_crypto_screening.py` (untouched, still passing) |
| 8 | Taker fee Binance-documented, non-zero, overridable | `BacktestCostParams.taker_fee_rate == 0.001`, `Field(gt=0.0)` on both rates |
| 9 | Fiqh register records Binance licence; unverified marked | `fiqh_register.py` register #5 (`data_source_provenance`) |
| 10 | Report custody names Binance | `report.py`'s `custody_model` source text and freeze-risk caveat |
| 11 | Windows-illegal-filename regression, unstubbed on-disk | `test_binance_cache_filenames_are_windows_safe_and_reused` |
| 12 | Whole suite offline passes | Re-ran this turn: **670 passed, 2 skipped**, no network |
| 13 | pytest green, count only down by removed CB/Kraken tests | 670 (up from the 643/642 baseline — behaviour tests rewritten, many new edge-case tests added, none net-removed beyond Coinbase/Kraken-only tests) |
| 14 | mypy --strict / ruff clean | Re-ran this turn: `mypy --strict mizan/` → "Success: no issues found"; `ruff check .` → "All checks passed!" |
| 15 | Documented live-data command outside tests | `scripts/binance_live_pull.py`, README "Pulling real Binance data" |
| 16 | README/docs honest real-data status | `README.md`, `docs/crypto/ARCHITECTURE.md`, `docs/crypto/gate/TIMESFM.md` |

## Verification performed this turn

- Read `PHASE_1_SPEC.md`, the baby PRD, and the context file, and read the Part A + Part B diff
  against the spec's interfaces, acceptance-criteria table, Implications, and Red-team findings
  (R1–R6, S1).
- Confirmed Coinbase/Kraken modules and tests are gone and no current-state reference to either
  remains outside historical "superseded" notes.
- Re-ran the full offline suite independently: **670 passed, 2 skipped** in ~317s, no failures.
- Re-ran `mypy --strict mizan/`: clean. Re-ran `ruff check .`: clean.
- Read `ingest_binance.py`, `ingest.py`, `models.py`, `backtest.py`, `fiqh_register.py`,
  `report.py`, `cli/crypto.py`, and `scripts/binance_live_pull.py` in full and traced each
  red-team item (R1–R6) and S1 to its implementing code and test, confirming each is genuinely
  present (not just asserted): cache-read digest re-verification (R1), fee/slippage
  `Field(gt=0.0)` on both (R2), interior-only gap computation (R3), unequal-history /
  non-TRADING / REST-disclosure report paragraphs (R4/R5/R6), and the in-code provisional-fee
  comment (S1).

## One flagged, non-blocking finding

`bulk_daily_url(symbol, interval, d) -> str` exists in `ingest_binance.py` (as the spec's Part A
interface list requires) but is **dead code**: `fetch_binance_candles` never calls it, and no test
exercises the daily-bulk-zip path. The spec's own sourcing-layering text ("monthly bulk for
completed months… **daily bulk for current-month completed days**… REST for the remaining recent
tail") and `context.md`'s "Planned architecture" both describe three sourcing layers; the shipped
code has two — `fetch_binance_candles` sources completed months from monthly bulk zips, then goes
straight to REST (`data-api.binance.vision`) for every remaining day through `end`, including
already-completed days in the current/partial month for which a daily Vision archive (licensed
CC BY-NC-SA 4.0, matching register #5) would typically already be published.

This does not fail any of the 16 written acceptance criteria or any test in the Part B test list —
gap reporting, loud-failure-on-absent-symbol, checksum verification, and the REST-sourced-bar
disclosure (R6) all still behave correctly regardless of which layer supplied a given bar — and the
full suite, mypy, and ruff are all clean. But it is a genuine deviation from the spec's mandated
architecture, and its practical effect is that more of a typical backtest's recent data than the
design intended depends on the REST host whose licence basis fiqh register #5 itself records as
unverified, rather than on the clearly-licensed daily bulk archives. Recommended as a follow-up
(not required to re-open this phase): wire `bulk_daily_url`/`_fetch_bulk_zip` into
`fetch_binance_candles` for completed days of the current/just-completed month, ahead of the REST
fallback, with a test asserting a daily-zip-covered day never reaches REST.

## What remains deliberately unbuilt (by PRD design, not a gap)

- Rate-limit/backoff/429/418 recovery for live Binance REST calls — explicitly out of scope;
  `scripts/binance_live_pull.py` issues plain single-shot requests and the README warns against
  looping it.
- Continuing ingestion with the remaining 13 tokens when one universe token is unavailable on
  Binance spot — explicitly out of scope by design (`BinanceSymbolNotFoundError` halts the whole
  ingest, no partial-universe fallback).
- A real-data (live Binance) evaluation run as part of this repository's own verification —
  `crypto-pipeline` is exercised in tests only against `httpx.MockTransport`; `scripts/
  binance_live_pull.py` is the documented, manual path to a real run, not yet executed and recorded
  here.
- Independent human verification of the `0.001` taker-fee default against Binance's own current
  fee-schedule page (recorded in-code as secondary-sourced and provisional).
- Any trading, order placement, authenticated endpoint, API key, or account; live orders or
  real-money trading; a gate-run CLI; the slow layer or any intraday/HFT code; changes to
  `mizan/crypto/gate/` or any equity-era module; TimesFM 3.0 weights.
- Scholarly review of the fiqh register (all five entries remain `PENDING_SCHOLARLY_VERIFICATION`).
- Wiring `bulk_daily_url` into the sourcing path for current-month completed days (see "One
  flagged, non-blocking finding" above).

## Entry point

```bash
mizan crypto-pipeline \
  --start-date 2024-01-01 --end-date 2024-01-31 \
  --initial-cash 10000 \
  --db-path data/mizan.duckdb --cache-dir data/cache \
  --output-path report.html
```

Fetches the locked 14-token universe from Binance public data (printing each ticker's existence,
symbol, and observed date range), screens all 23 named tokens, runs the fee-and-slippage-aware
equal-weight baseline backtest, and writes one self-contained HTML report disclosing unequal
per-token histories, non-`TRADING` freeze-risk status, and any dependence on REST-sourced
(unverified-licence) bars.
