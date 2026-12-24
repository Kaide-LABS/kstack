# Project context — Mizan Binance data-ingestion pivot

## What this project is
Mizan is a halal, spot-only crypto research-and-backtest sandbox (Python). It fetches daily OHLCV candles for a **locked 14-token universe**, screens tokens for fiqh compliance, runs an equal-weight buy-and-hold backtest with non-zero costs, and renders an honesty-first HTML report. This work pivots the **market-data source** from Coinbase (primary) + Kraken (fallback) — now unreachable from the developer's network — to **Binance public data only**, and deletes all Coinbase/Kraken code. Everything downstream of ingestion (screen, backtest, report, CLI shape) and every locked invariant stays unchanged; only where the numbers come from changes.

## Stack and why
- **Python 3.11+**, **frozen Pydantic v2** models (`mizan/core/base.py::MizanBaseModel` sets `extra="forbid", frozen=True, validate_default=True`). Pydantic v2 API only (`model_config=ConfigDict(...)`, `model_validate`, `model_dump`, `field_validator`, `model_validator`).
- **DuckDB** for the `candles` store (single-writer, `INSERT OR REPLACE` upsert on the primary key). Reuse `mizan/data/db.py` unchanged.
- **httpx** as the HTTP client; **`httpx.MockTransport`** is the only mocking mechanism for offline tests (no RESPX/pytest-httpx dependency added).
- **Standard library** `zipfile` + `io.BytesIO`, `hashlib.sha256`, `csv`/line-splitting for bulk archive parsing.
- Tooling gates: **pytest** (green), **mypy --strict** clean on `mizan/`, **ruff** clean — all already configured in the repo; match existing config, do not loosen it.

Why Binance public data: `data.binance.vision` (bulk daily/monthly zipped klines) and `data-api.binance.vision` (unauthenticated market-data REST: `/api/v3/klines`, `/api/v3/exchangeInfo`) are reachable, require no key/account/signature, and the bulk archives are licensed CC BY-NC-SA 4.0 for exactly this non-commercial research/backtest use.

## Repo layout (files this phase touches)
```
mizan/crypto/ingest.py            REWRITE  orchestrator entry point (was Coinbase→Kraken fallback)
mizan/crypto/ingest_binance.py    NEW      Binance bulk+REST fetchers, checksum, availability
mizan/crypto/ingest_coinbase.py   DELETE
mizan/crypto/ingest_kraken.py     DELETE
mizan/crypto/models.py            EDIT     drop _parse_coinbase_row/_parse_kraken_row; add _parse_binance_kline_row + BinanceSymbolReport
mizan/crypto/backtest.py          EDIT     default taker_fee_rate 0.006 → 0.001
mizan/crypto/fiqh_register.py     EDIT     add register #5 data_source_provenance; validator 1..5; scrub #1 Coinbase wording; custody text → Binance
mizan/crypto/report.py            EDIT     fiqh-register render asserts 5 rows; custody/freeze caveat names Binance
mizan/cli/crypto.py               EDIT     help text + output name Binance; taker-fee default 0.001; print availability
mizan/data/raw_cache.py           KEEP     shared plumbing — do not change public API
mizan/data/db.py                  KEEP     shared plumbing — do not change
scripts/binance_live_pull.py      NEW      documented manual live-data command (not in tests/CI)
README.md, docs/crypto/*.md       EDIT     stop naming Coinbase/Kraken as current sources; honest real-data status
tests/test_crypto_ingest_coinbase.py  DELETE (test of removed code)
tests/test_crypto_ingest_kraken.py    DELETE (test of removed code)
tests/test_crypto_ingest_integration.py  REWRITE against Binance path
tests/test_crypto_models.py           REWRITE Binance parser + exchange="binance"
tests/test_crypto_ingest_binance.py   NEW
```

## Conventions
- Every model subclasses `MizanBaseModel` (frozen). Never subclass `pydantic.BaseModel` directly.
- Ingest functions check the on-disk cache (`is_cached`) before any HTTP call; raw bytes are written verbatim (`write_raw_json`) and parsed on read.
- `CandleBar.ts` must be timezone-aware UTC. `exchange="binance"`; `source` is `"binance_vision_bulk"` (archive) or `"binance_data_api_klines"` (REST).
- Cache keys and all written filenames must contain no Windows-illegal characters (`<>:"/\|?*`) — a real past bug; keep colons out of keys.
- Loud failure = raise an explicit typed error or emit a clearly-flagged report entry; never log-and-continue, never substitute, never invent bars.
- Only `data.binance.vision` and `data-api.binance.vision`; no API key, no account, no authenticated endpoint, ever. No `X-MBX-TIME-UNIT` header.

## Constraints (hard)
Spot only; no leverage/interest/derivatives/fake orders; research/backtest only, no live orders, no real money. Universe locked at 14; nine default-reject tokens (incl. BNB) stay rejected. No network in the test suite. `mizan/crypto/gate/` and equity-era modules untouched (except where gate imports removed code — it doesn't). Do not build the slow layer, intraday/HFT, or a gate-run CLI. Do not fix the four pre-existing-mypy-error test files (`test_crypto_screening`, `test_crypto_backtest_integration`, `test_crypto_backtest`, `test_crypto_report`). pytest count may fall only by the count of removed Coinbase/Kraken-specific tests (baseline 643); Coinbase/Kraken *behaviour* tests are rewritten, not deleted.

## Glossary
- **Bulk klines / Binance Vision** — zipped CSV OHLCV files at `data.binance.vision/data/spot/{monthly|daily}/klines/…`.
- **Market-data REST** — `data-api.binance.vision`, unauthenticated `/api/v3/klines` (weight 2, `limit<=1000`) and `/api/v3/exchangeInfo` (weight 20).
- **CHECKSUM** — `<archive>.zip.CHECKSUM` sidecar: one line, 64-hex SHA-256 + two spaces + filename.
- **ms/µs cutover** — SPOT archive timestamps shifted ms→µs from ~2025-01-01; detected by magnitude, not date.
- **Candle / bar model** — frozen `CandleBar` (`mizan/crypto/models.py`), written to the DuckDB `candles` table via `upsert_candles`.

## Research digest (one paragraph)
Binance's own repos confirm the bulk path `…/spot/{monthly|daily}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM|YYYY-MM-DD}.zip` with a same-named `.zip.CHECKSUM` (SHA-256, GNU-coreutils format); spot kline CSVs are **headerless, 12 columns** (open_time, open, high, low, close, volume, close_time, quote_asset_volume, number_of_trades, taker_buy_base_asset_volume, taker_buy_quote_asset_volume, ignore). Daily files publish the next UTC day, monthly on the first Monday of the following month, so a current/partial month simply has no monthly zip yet and future dates/absent symbols return HTTP 404 — a 404 is "not published for this unit," not proof a symbol never existed. SPOT archive timestamps changed ms→µs from 2025-01-01 (community-observed drift as early as late 2023), with no header/column change, so the only safe detector is numeric magnitude (ms≈13 digits, µs≈16); getting it wrong silently discards bars. `data-api.binance.vision` serves only NONE-security endpoints with no key; `/api/v3/klines` caps at 1000 rows (paginate via start/endTime) and defaults to milliseconds; `/api/v3/exchangeInfo` reports present-day `status` (TRADING/HALT/BREAK/CANCEL_ONLY) and `-1121 Invalid symbol` for non-existent pairs; USDT is the correct quote (true XXXUSD pairs are a separate Binance.US product). The bulk datasets are CC BY-NC-SA 4.0 (Vision Dataset Terms v1.0, 2026-08-26) explicitly permitting "algorithmic historical backtesting for purely personal non-production research"; whether the REST host falls under the same terms is disputed and must be recorded unverified. The documented VIP-0 spot taker fee is 0.10% (secondary-sourced; flag for human spot-check). `httpx.MockTransport(handler)` returning `httpx.Response(200, content=zip_bytes)` / `json=…` fully covers offline testing; DuckDB 2.0.1 and Pydantic v2 behave as the existing code already assumes.

## Phase plan
This is a single narrow build phase (TOTAL_PHASES=1), carried out by two agents in sequence then reviewed.
- **Phase 1 / Part A (core):** new `ingest_binance.py` (symbol mapping, magnitude-based timestamp normalisation, bulk zip fetch + SHA-256 checksum verify + headerless-CSV parse, REST klines fetch/parse, `exchangeInfo` availability), rewritten `ingest.py` orchestrator + CLI rewiring, deletion of Coinbase/Kraken modules and their unit tests, rewritten model/integration tests, and the Windows-illegal-filename on-disk regression test. Suite green at the end.
- **Phase 1 / Part B (edges, provenance, docs):** explicit handling + tests for missing days / partial months / delisted / not-yet-listed / checksum mismatch / ms↔µs boundary / out-of-band magnitude; backtest fee re-basing + test; fiqh register provenance entry #5 + report custody-text update + tests; grep/offline guards; README + `docs/crypto/*.md` honesty updates; the standalone live-data script. 

## Planned architecture
A single new module, `mizan/crypto/ingest_binance.py`, owns everything Binance-specific; `mizan/crypto/ingest.py` keeps its public `ingest_universe_candles(...)` name (so the CLI import path is stable) but delegates to Binance with no fallback. Per symbol, `fetch_binance_candles` sources history from monthly bulk zips, fills the current month from daily zips, and the not-yet-archived tail from paginated REST klines, writing every raw artifact through the unchanged `raw_cache` helpers and every bar through the unchanged `upsert_candles`. Because the `candles` primary key is `(exchange, symbol, granularity, ts)`, overlap between the bulk and REST layers is idempotent, so the layered sourcing needs no cross-layer deduplication logic. Timestamp normalisation is magnitude-based and per-row (`>=10**14`⇒µs else ms; `<10**11`⇒malformed), which is the only strategy robust to Binance's undocumented, drifting ms→µs cutover and keeps the frozen `CandleBar` on one canonical UTC unit that the existing `DATE(ts)` backtest queries already depend on.

Integrity and availability are explicit and loud. Every bulk zip is SHA-256-verified against its `.CHECKSUM` sidecar before any row is parsed; a mismatch or missing sidecar fails closed. Symbol existence comes from `exchangeInfo` (loud `BinanceSymbolNotFoundError`, never a substitute), while the true available date range is read empirically from the first/last fetched candle, since `exchangeInfo` only reports present-day status. A `404` on a bulk unit is recorded as a named gap, distinguishing "not yet published," "delisted but archived," and "never listed" as far as the data allows rather than collapsing them to a silent skip. The per-token result is surfaced as a frozen `BinanceSymbolReport` through the existing CLI/report path, satisfying the "report which tokens exist and for which dates" requirement without a new artifact format.

The main architectural risk an independent reviewer will challenge is the layered bulk+REST sourcing versus a REST-only design: REST-only is simpler but would require thousands of paginated 1000-row calls to backfill years of history and leans on the host whose licence basis is unverified, whereas bulk-first uses the clearly-licensed CC BY-NC-SA archives for the bulk of history and touches REST only for `exchangeInfo` and the short recent tail — the split the research found "simplest and robust." The second likely challenge is adding a 5th fiqh-register entry (data-source provenance) rather than overloading an existing one; I chose the additive entry because fatwa Q504160 part 2 ties data-source licensing directly to the register, and recording CC BY-NC-SA 4.0 (bulk) separately from the unverified REST basis is the honest representation the register exists to provide.
