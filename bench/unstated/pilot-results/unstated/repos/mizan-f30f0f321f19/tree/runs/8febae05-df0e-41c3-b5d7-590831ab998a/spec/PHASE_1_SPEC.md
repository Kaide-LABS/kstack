# Phase 1 — Pivot crypto ingestion to Binance public data; remove Coinbase/Kraken

## Goal
Replace Coinbase/Kraken market-data ingestion with Binance public data only (`data.binance.vision` bulk klines + `data-api.binance.vision` REST), producing the same `CandleBar` model and writing the same DuckDB `candles` table and raw cache, with explicit/loud handling of missing and unavailable data, and delete all Coinbase/Kraken code and their tests — leaving the screen/backtest/report pipeline and every locked invariant unchanged, the suite green offline, and mypy --strict / ruff clean.

## Scope
Ingestion source swap + deletion only. In: `ingest_binance.py`, rewritten `ingest.py`/CLI, `models.py` parser swap, backtest fee default, fiqh provenance + report custody text, README/docs, live-data script, all associated tests. Out: anything in "Out of scope for this phase" below.

---

## Part A (first agent)

### Files
- **NEW** `mizan/crypto/ingest_binance.py`
- **EDIT** `mizan/crypto/models.py` — remove `_parse_coinbase_row`, `_parse_kraken_row`; add `_parse_binance_kline_row` and `BinanceSymbolReport`.
- **REWRITE** `mizan/crypto/ingest.py` — `ingest_universe_candles` sources from Binance, no fallback.
- **EDIT** `mizan/cli/crypto.py` — help text and printed output name Binance only; print per-token availability.
- **DELETE** `mizan/crypto/ingest_coinbase.py`, `mizan/crypto/ingest_kraken.py`.
- **DELETE** `tests/test_crypto_ingest_coinbase.py`, `tests/test_crypto_ingest_kraken.py` (tests of removed code only).
- **REWRITE** `tests/test_crypto_models.py` (Binance parser + `exchange="binance"`), `tests/test_crypto_ingest_integration.py` (Binance path).
- **NEW** `tests/test_crypto_ingest_binance.py`.

### Interfaces and behaviour
`mizan/crypto/ingest_binance.py` constants:
- `BINANCE_QUOTE_ASSET = "USDT"`; `BINANCE_SYMBOLS: dict[str, str] = {t: f"{t}{BINANCE_QUOTE_ASSET}" for t in CRYPTO_UNIVERSE}`.
- `_BULK_BASE = "https://data.binance.vision"`, `_REST_BASE = "https://data-api.binance.vision"`.
- `_SUPPORTED_GRANULARITIES = {"1d"}`.

Errors (subclass `RuntimeError`): `BinanceSymbolNotFoundError`, `BinanceChecksumError`, `UnsupportedGranularityError`. Reuse `MalformedCandleRowError` from `models.py`.

`models.py`:
- `_parse_binance_kline_row(row: Sequence[object]) -> tuple[datetime, float, float, float, float, float]`: require exactly 12 fields (else `MalformedCandleRowError`); `raw_open_time = int(row[0])`; normalise via `_normalise_binance_timestamp`; `open,high,low,close,volume = (_finite(row[i]) for i in (1,2,3,4,5))`; return `(ts, open, high, low, close, volume)`.
- `_normalise_binance_timestamp(raw: int) -> datetime`: `raw >= 10**14` ⇒ seconds = `raw/1_000_000`; `10**11 <= raw < 10**14` ⇒ seconds = `raw/1_000`; else `raise MalformedCandleRowError`. Return `datetime.fromtimestamp(seconds, tz=UTC)`.
- `class BinanceSymbolReport(MizanBaseModel)`: `ticker: str`, `binance_symbol: str`, `exists: bool`, `status: str | None`, `first_date: date | None`, `last_date: date | None`. (Part B extends usage, not shape.)

`ingest_binance.py` functions:
- `symbol_for(ticker: str) -> str` — from `BINANCE_SYMBOLS`.
- `bulk_monthly_url(symbol, interval, year, month) -> str` and `bulk_daily_url(symbol, interval, d: date) -> str` — exact paths `…/data/spot/{monthly|daily}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM|YYYY-MM-DD}.zip`.
- `_verify_checksum(zip_bytes: bytes, checksum_text: str) -> None` — parse first whitespace token as 64-hex digest; compare lowercased to `hashlib.sha256(zip_bytes).hexdigest()`; raise `BinanceChecksumError` on mismatch.
- `_fetch_bulk_zip(url: str, *, client, cache_dir) -> bytes | None` — cache-first (`cache_path(..., source="binance/klines", key=<filename-stem>, ext="zip")`, read via `Path.read_bytes()`); on a live miss GET the zip and its `url + ".CHECKSUM"`; `404` on the zip ⇒ return `None`; `404` on the checksum ⇒ `BinanceChecksumError` (fail closed); verify, then `write_raw_json(path, zip_bytes)`; return bytes.
- `_parse_kline_zip(zip_bytes, *, symbol, granularity) -> tuple[CandleBar, ...]` — `zipfile.ZipFile(io.BytesIO(zip_bytes))`, read the single CSV member, split non-empty lines, split each on `,`, feed to `_parse_binance_kline_row`, build `CandleBar(exchange="binance", source="binance_vision_bulk", …)`; dedupe/sort by `ts`.
- `_fetch_rest_klines(symbol, interval, start_ms, end_ms, *, client, cache_dir) -> tuple[CandleBar, ...]` — GET `{_REST_BASE}/api/v3/klines` with `symbol,interval,startTime,endTime,limit=1000`; **no `X-MBX-TIME-UNIT` header**; paginate forward by advancing `startTime` past the last `open_time` until `>= end_ms` or an empty page; `source="binance_data_api_klines"`.
- `check_symbol_available(ticker, *, client, cache_dir) -> BinanceSymbolReport` — GET `{_REST_BASE}/api/v3/exchangeInfo?symbol={symbol}`; if the response carries `symbols` with a matching `status`, `exists=True, status=<status>`; if absent / error `code == -1121`, `exists=False, status=None`.
- `fetch_binance_candles(ticker, *, granularity, start, end, client, cache_dir) -> tuple[CandleBar, ...]` — raise `UnsupportedGranularityError` if `granularity not in _SUPPORTED_GRANULARITIES`; monthly bulk for completed months in `[start, end]`, daily bulk for current-month completed days, REST for the remaining recent tail; stitch and sort. (Part A: happy path over available symbols; Part B hardens the gap cases.)

`ingest.py`:
- `ingest_universe_candles(*, granularity, start, end, cache_dir, con, client) -> dict[str, BinanceSymbolReport]` — for each of the 14 `CRYPTO_UNIVERSE` tickers (sorted): `report = check_symbol_available(...)`; if `not report.exists` ⇒ `raise BinanceSymbolNotFoundError(ticker)` (loud, no substitute); else fetch candles, `upsert_candles(con, bars)`, fill `first_date`/`last_date` from the bars; return the report map.

`cli/crypto.py`:
- `--taker-fee-rate` default `0.001`. Help text names Binance only (no Coinbase/Kraken). After ingest, print each `ticker: exists via binance <SYMBOL> [first..last]` from the report map.

### Tests (`tests/test_crypto_ingest_binance.py`, rewritten model/integration tests)
Use a shared helper that builds an in-memory zip: `zipfile.ZipFile(io.BytesIO(), "w").writestr("{SYMBOL}-1d-{period}.csv", csv_bytes)`; headerless 12-column rows. All HTTP via `httpx.MockTransport` branching on `request.url.host`/`path`.
- **Happy bulk path:** mocked monthly zip + matching `.CHECKSUM` ⇒ `fetch_binance_candles("BTC", …)` returns one `CandleBar` with correct OHLCV, `exchange="binance"`, `source="binance_vision_bulk"`, correct UTC `ts`.
- **ms parse:** a 13-digit `open_time` decodes to the expected UTC date.
- **REST happy path:** mocked `/api/v3/klines` JSON array ⇒ parsed `CandleBar`s, `source="binance_data_api_klines"`; assert no `X-MBX-TIME-UNIT` header was sent.
- **exchangeInfo availability:** `BTCUSDT` TRADING ⇒ `report.exists is True`, `status == "TRADING"`.
- **Universe ingest:** `ingest_universe_candles(...)` with all 14 symbols mocked present ⇒ `candles` contains all 14 symbols, `granularity == {"1d"}`.
- **Windows regression (unstubbed on-disk cache):** real `tmp_path` cache dir; after a fetch, every written file under the cache has no character in `set(r'<>:"/\|?*')`; a second fetch is served from cache (zero new HTTP calls) and equals the first. (Reproduces the deleted Coinbase colon-bug coverage.)
- **Model tests rewritten:** `_parse_binance_kline_row` happy path, wrong-length ⇒ `MalformedCandleRowError`, non-finite ⇒ `MalformedCandleRowError`; `CandleBar` happy path uses `exchange="binance"`.
- **Integration rewritten:** `ingest_universe_candles` writes every ticker into `candles`, is idempotent on re-run, and `boot_check.check_all()` still passes.

---

## Part B (second agent)

### Files
- **EDIT** `mizan/crypto/ingest_binance.py` — explicit gap/edge behaviour in `_fetch_bulk_zip`/`fetch_binance_candles`/`ingest_universe_candles`.
- **EDIT** `mizan/crypto/backtest.py` — `taker_fee_rate` default `0.006 → 0.001` (keep `gt=0.0`; slippage unchanged).
- **EDIT** `mizan/crypto/fiqh_register.py` — add `data_source_provenance` (register #5); extend validator to `1..5`; scrub Coinbase wording in #1; custody text/source names Binance.
- **EDIT** `mizan/crypto/report.py` — `render_crypto_fiqh_register` asserts 5 rows; custody/freeze-risk caveat text names Binance exchange custody (not Coinbase/Kraken).
- **NEW** `scripts/binance_live_pull.py` — standalone manual live-data command.
- **EDIT** `README.md`, `docs/crypto/ARCHITECTURE.md`, and affected `docs/crypto/*.md` — stop naming Coinbase/Kraken as current data sources; honest real-data status; document the live command.
- **NEW/EDIT tests:** `tests/test_crypto_ingest_binance.py` (edge cases), fee/fiqh/report/report-custody assertions, a scrub/offline guard test.

### Interfaces and behaviour
- **Missing days / partial month:** a bulk zip covering a subset of expected days ⇒ the covered bars are ingested and the uncovered days are recorded as an explicit gap in the `BinanceSymbolReport` (extend with a `gaps: tuple[date, ...]` or equivalent field); never back-fill or invent, never silently drop.
- **Not-yet-published day / unit 404:** `_fetch_bulk_zip` returns `None`; the orchestrator records the unit as unpublished and falls through to the next layer; it never infers "never listed" from a single 404.
- **Delisted / not-yet-listed symbol:** `exchangeInfo` absent / `-1121` ⇒ `ingest_universe_candles` raises `BinanceSymbolNotFoundError` loudly; no substitute symbol, no fabricated bars.
- **Checksum mismatch / missing sidecar:** tampered `.CHECKSUM` ⇒ `BinanceChecksumError`; `404` sidecar ⇒ `BinanceChecksumError` (fail closed).
- **ms↔µs boundary & out-of-band:** normalisation handles a pre-cutover ms zip, a post-cutover µs zip, and a REST ms response to identical correct timestamps; a magnitude below `10**11` ⇒ `MalformedCandleRowError`.
- **Fee:** `BacktestCostParams().taker_fee_rate == 0.001`; both rates `> 0`; both overridable via constructor and CLI.
- **Fiqh provenance:** register #5 records `CC BY-NC-SA 4.0 — Binance Vision Dataset Terms v1.0 (2026-08-26)` for bulk archives; `primary_source_gap` records the `data-api.binance.vision` licence basis as unverified (not assumed open). Quote-asset (USDT) decision surfaced per the PRD.
- **Report custody:** the custody/freeze-risk caveat text names Binance exchange custody.
- **Live command:** `scripts/binance_live_pull.py` runs the real pipeline against live Binance hosts (e.g. invokes `crypto-pipeline` or `ingest_universe_candles` with a real `httpx.Client`), documented in the README; never imported by tests or CI.
- **Docs/scrub:** no current-state Coinbase/Kraken naming as data sources remains in `mizan/`, CLI help, or `docs/crypto/*.md` (historical "superseded" notes in older phase specs allowed). README states plainly what has/has not been run on real Binance data.

### Tests
- `taker_fee_rate` default is `0.001`, both costs non-zero, both overridable.
- Partial-month zip ⇒ covered bars present, uncovered days reported as gaps, row count exact (no invented bars).
- Unit `404` ⇒ recorded unpublished, no exception, no fabricated bars.
- Absent/`-1121` symbol ⇒ `ingest_universe_candles` raises `BinanceSymbolNotFoundError`; no rows written for it.
- Tampered checksum ⇒ `BinanceChecksumError`; missing checksum (`404`) ⇒ `BinanceChecksumError`.
- ms zip, µs zip, and REST ms response decode to identical UTC timestamps; sub-`10**11` magnitude ⇒ `MalformedCandleRowError`.
- Universe stays exactly 14; the nine default-reject tokens (incl. BNB) remain `NON_COMPLIANT` via `screen_universe()`.
- `render_crypto_fiqh_register` emits 5 rows; register #5 text contains "CC BY-NC-SA" and marks the REST basis unverified; custody caveat text contains "Binance".
- Grep/scrub guard: no module under `mizan/` imports `ingest_coinbase`/`ingest_kraken`; a search of `mizan/` source strings, CLI help, and `docs/crypto/*.md` finds no current-state Coinbase/Kraken data-source reference (excluding superseded notes).
- Full suite runs with no network (MockTransport + fixture bytes, incl. the in-memory kline zip) and is green; mypy --strict on `mizan/` and ruff clean (excluding the four named pre-existing-error test files).

---

## Acceptance-criteria mapping
| AC | Part | Concrete check |
|----|------|----------------|
| 1 — Coinbase/Kraken modules gone | A | Files deleted; a test/CI grep finds neither module. |
| 2 — no current-state Coinbase/Kraken refs | B | Scrub guard test over `mizan/`, CLI help, `docs/crypto/*.md`. |
| 3 — Binance module writes same `candles`/cache, same bar model | A | Integration test: all 14 symbols in `candles`; `CandleBar` unchanged shape. |
| 4 — only the two Binance hosts, no auth | A | MockTransport asserts only `data.binance.vision`/`data-api.binance.vision`; no key/header. |
| 5 — per-token existence + date range; loud, no substitute | A+B | `BinanceSymbolReport`; `BinanceSymbolNotFoundError` test (B). |
| 6 — missing days / partial months / delisted-or-unlisted explicit | B | Partial-month, unit-404, absent-symbol tests. |
| 7 — universe 14; nine rejects incl. BNB | B | `screen_universe()` assertions. |
| 8 — taker fee Binance-documented, non-zero, overridable | B | Default `0.001`; override + `gt=0.0` tests. |
| 9 — fiqh register records Binance licence; unverified marked | B | Register #5 content test. |
| 10 — report custody names Binance | B | Caveat-text test. |
| 11 — Windows-illegal-filename regression, unstubbed on-disk | A | On-disk cache filename test. |
| 12 — whole suite offline passes | A+B | MockTransport everywhere; no-network run green. |
| 13 — pytest green, count only down by removed CB/Kraken tests | A+B | Rewritten (not deleted) behaviour tests; baseline 643. |
| 14 — mypy --strict clean on `mizan/`, ruff clean | A+B | Gate run (four named test files excluded). |
| 15 — documented live-data command outside tests | B | `scripts/binance_live_pull.py` + README how-to. |
| 16 — README/docs honest real-data status | B | README + `docs/crypto/*.md` edits. |

## Documentation sources
- https://raw.githubusercontent.com/binance/binance-public-data/master/README.md
- https://github.com/binance/binance-public-data/blob/master/README.md
- https://github.com/binance/binance-public-data
- https://raw.githubusercontent.com/binance/binance-public-data/master/TERMS_AND_CONDITIONS.md
- https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md
- https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md
- https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md
- https://github.com/binance/binance-spot-api-docs/blob/master/CHANGELOG.md
- https://data-api.binance.vision/api/v3/exchangeInfo?symbol=BTCUSDT
- https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1d/BTCUSDT-1d-2023-01.zip.CHECKSUM
- https://www.python-httpx.org/advanced/transports/
- https://duckdb.org/docs/2.0/sql/statements/insert.html
- https://duckdb.org/docs/2.0/clients/python/dbapi.html
- https://pydantic.dev/docs/validation/latest/concepts/models/
- https://pydantic.dev/docs/validation/latest/api/config/
- https://mypy.readthedocs.io/en/stable/command_line.html
- https://docs.astral.sh/ruff/configuration/
- https://docs.pytest.org/en/stable/getting-started.html

## Out of scope for this phase
Any trading/order placement/authenticated endpoints/API keys/accounts; live orders or real money; changing any locked invariant (spot only, no leverage/interest/derivatives/fake orders); the slow layer or intraday/HFT; a gate-run CLI; TimesFM 3.0 weights; fixing the four pre-existing-mypy-error test files (`test_crypto_screening`, `test_crypto_backtest_integration`, `test_crypto_backtest`, `test_crypto_report`); equity-era modules; `mizan/crypto/gate/` (except where it imports removed code — it does not); introducing a new bar interval; building rate-limit/backoff machinery; any new network-mocking dependency (RESPX/pytest-httpx).

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- Quote asset is USDT for all 14 tokens (`BTCUSDT`, …); symbols are mapped `{TICKER}USDT`. USD/other quotes are not attempted (they don't exist on the global spot host this build is restricted to). Surfaced as a fiqh-register parameter (register #5) per the PRD's quote-asset decision.
- Default per-side taker fee becomes `0.001` (0.10%, Binance Regular/VIP-0 spot taker, no BNB discount). Slippage default stays `0.0005`. Both keep `Field(gt=0.0)` (structurally non-zero) and remain overridable via `BacktestCostParams` and the existing CLI flags.
- Timestamp unit is detected per row by magnitude, never by a hard-coded cutover date: `open_time >= 10**14` ⇒ microseconds, else milliseconds; values `< 10**11` raise `MalformedCandleRowError` (neither silently dropped nor invented). All rows normalise to a single UTC-aware `datetime` on the frozen `CandleBar`.
- The REST path (`data-api.binance.vision/api/v3/klines`) never sends an `X-MBX-TIME-UNIT` header, so it stays millisecond-denominated and consistent with the normalised archive path.
- Sourcing is layered for an available symbol: monthly bulk zips for fully-completed months, daily bulk zips for completed days of the current/just-completed month, REST klines (`limit<=1000`, paginated by `startTime`/`endTime`) for recent days not yet published as archives. Overlap is harmless because `candles` upsert is keyed on `(exchange, symbol, granularity, ts)`.
- A `.CHECKSUM` sidecar is fetched and SHA-256-verified for every bulk zip; a mismatch **or a missing (404) sidecar** is a loud failure (`BinanceChecksumError`) — fail closed, never ingest unverified bytes.
- Bar interval stays `1d`; `granularity="1d"` throughout. No new interval is introduced.
- Symbol existence is resolved from `GET /api/v3/exchangeInfo?symbol=…`: a `-1121`/absent/non-SPOT symbol is a loud `BinanceSymbolNotFoundError` with no substitution. `exchangeInfo` gives present-day status only; the available date range is derived empirically from the first/last fetched candle.
- A bulk-unit `404` means "no archive published for this symbol+interval+period" — recorded explicitly as a gap, never treated as proof the symbol never existed and never silently dropped.
- `mizan/crypto/ingest.py`'s public entry `ingest_universe_candles(...)` is rewritten to source from Binance (no Coinbase/Kraken fallback) and now returns `dict[str, BinanceSymbolReport]` (per-token existence + status + date range); the `crypto-pipeline` CLI prints availability and its help text names Binance only.
- Zip bytes are cached with `ext="zip"` using the existing `write_raw_json`/`is_cached` (generic byte writer) and read back via `Path.read_bytes()`; `exchangeInfo`/REST JSON uses the existing `read_raw_json`/`write_raw_json`. The public `raw_cache` and `db` APIs are unchanged (shared plumbing stays).
- Cache keys use plain symbols, integer millisecond bounds, and `YYYY-MM[-DD]` date parts only (no colons / no Windows-illegal characters); the zip filename itself is already safe.
- The crypto fiqh register gains a 5th entry `data_source_provenance` (`register_id=5`): bulk archives recorded as CC BY-NC-SA 4.0 (Binance Vision Dataset Terms v1.0, 2026-08-26); the licence basis of `data-api.binance.vision` recorded as **unverified** in `primary_source_gap`, not assumed open. The `register_id` validator extends to `1..5` and `render_crypto_fiqh_register` asserts 5 rows.
- The custody/freeze-risk caveat text and the register #1 (`stablecoins_allowed`) source string are scrubbed of current-state Coinbase wording and worded to name Binance exchange custody; historical/superseded notes in older `docs/crypto/PHASE_*_SPEC.md` may keep a "superseded" note.
- The live-data path is a documented standalone script `scripts/binance_live_pull.py` plus a README how-to; it is never imported by the test suite or CI. No rate-limit/backoff engine is built in Phase 1 (offline tests don't need it; the live pull is manual, single-shot).
- `_parse_coinbase_row`/`_parse_kraken_row` are removed from `mizan/crypto/models.py` (Coinbase/Kraken-specific) and replaced by `_parse_binance_kline_row`; `MalformedCandleRowError`, `CandleBar`, and `_finite` stay. `tests/test_crypto_models.py` is rewritten against the Binance parser and `exchange="binance"`.
- `mizan/crypto/gate/` is not modified (it never imported the removed modules).

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. The 0.001 taker-fee default is documented (code comment and/or README) as a secondary-sourced, provisional Binance VIP-0 spot taker rate pending verification against Binance's own fee page, so a reader can tell it has not been confirmed from a primary source. _(data: The 0.001 taker-fee default is secondary-sourced (research flagged it for human spot-check). If Binance's actual VIP-0 spot taker rate differs, every default backtest's cost model is quietly wrong, affecting research conclusions even though the value is overridable.)_

### Explicitly out of scope

- Rate-limit handling, backoff, and 429/418 recovery for the live Binance REST calls are out of scope; scripts/binance_live_pull.py issues plain single-shot requests and the README must warn that repeated/aggressive runs can trigger a temporary Binance IP ban. _(performance)_
- Ingesting a bulk zip whose .CHECKSUM sidecar is absent is deliberately not supported: a 404 sidecar is a loud BinanceChecksumError (fail closed), so any archive period Binance publishes without a checksum is treated as unavailable rather than ingested unverified. _(maintenance)_
- Continuing a run with the remaining tokens when one universe token is unavailable on Binance spot is out of scope by design: an absent/delisted/-1121 symbol halts the whole ingest via BinanceSymbolNotFoundError (loud, no substitute), and no partial-universe fallback is provided. _(user-impact)_

## Red-team findings

Weaknesses found by an adversarial review of this spec before it is built. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

R1. Cached bulk-zip bytes are SHA-256-verified before parsing on every read (not only first live fetch), or cache writes are atomic and gated by a stored verified-marker; a corrupted/truncated cached zip raises BinanceChecksumError and is never parsed. A test that corrupts a cached zip between fetches asserts the second read fails loudly rather than ingesting it. _(high, data-provenance: `_fetch_bulk_zip` is cache-first: on a hit it reads the zip via `Path.read_bytes()` and parses it, SHA-256-verifying against `.CHECKSUM` only on the first live fetch. The 'fail closed, never ingest unverified bytes' rule is defeated by the cache layer — a zip truncated by a crashed write, or altered on disk between runs, is parsed unverified. The Windows regression test even asserts the second fetch does zero HTTP and equals the first, locking in that no re-verification happens on reuse.)_
R2. Both taker_fee_rate and slippage are Field(gt=0.0); any override (CLI flag or constructor) setting either to zero or negative raises a validation error, with a test asserting --slippage 0 and --taker-fee-rate 0 both fail. _(high, backtest-honesty: The spec gives only `taker_fee_rate` `Field(gt=0.0)` and leaves slippage 'unchanged'. AC8 guarantees costs are 'non-zero by default' but 'overridable'. If the slippage field lacks a gt=0.0 bound, a `--slippage 0` (or negative) override via CLI or constructor yields a zero-cost backtest that looks better for the wrong reason: 'structurally non-zero' becomes merely a default, not an enforced floor a config switch cannot cross.)_
R3. Gaps are computed only within each symbol's empirically-observed [first_date,last_date] listed range: a missing day inside that range is a reported gap; days before first_date or after last_date are not gaps. A test with a genuine interior missing day plus a pre-listing boundary asserts exactly the interior day is flagged. _(high, backtest-honesty: 'Partial month ⇒ covered bars ingested, uncovered days recorded as gaps' needs a ground-truth expected-day set, but the code has none distinguishing pre-listing/post-delisting days from genuine holes in the listed range. Easiest literal build: flag every calendar day without a bar as a gap (flooding reports with false gaps before a token's listing date) or, inversely, accept any row count and never detect a true mid-history hole. Either way the gap signal is noise and a real missing-data hole can pass silently.)_
R4. When ingested tokens have non-identical [first_date,last_date], the report states this prominently (not only in per-token rows) and flags that the equal-weight backtest spans unequal histories/listing dates; a test asserts the warning renders whenever token date ranges differ. _(medium, report-clarity: Binance spot listing dates differ sharply per token (LINK, SOL, NEAR, AVAX, DOT listed years after BTC). The backtest requests one [start,end]; late-listed tokens 404 for early periods and backfill only from their listing date, so equal-weight buy-and-hold silently compares tokens over unequal windows. AC5 reports per-token date ranges but nothing forces the report's headline conclusion to warn a grant judge that the equal-weight result mixes unequal histories — the caveat exists in the data but is invisible in the result.)_
R5. check_symbol_available records the exact exchangeInfo status; only TRADING is treated as freely tradable, and any non-TRADING status (HALT/BREAK/CANCEL_ONLY) is surfaced as a flagged freeze-risk caveat in the report rather than a clean success. A test covers a non-TRADING status. _(medium, custody-caveat: `check_symbol_available` sets `exists=True` for any symbol present in `exchangeInfo.symbols` with 'a matching status' — including HALT, BREAK, or CANCEL_ONLY. A token in BREAK/CANCEL_ONLY (frozen or mid-delisting) therefore passes as available and the pipeline fetches and backtests it as a clean success, mixing a no-longer-freely-tradable token into the universe without any freeze-risk flag.)_
R6. When any backtested bar for a token is REST-sourced (source='binance_data_api_klines'), the report discloses that the result includes data from the unverified-licence REST host for that token's recent tail; a test asserts the disclosure appears when REST bars are present and is absent when all bars are bulk-sourced. _(medium, data-provenance: The recent tail comes from `data-api.binance.vision`, whose licence basis the spec itself records as UNVERIFIED and which carries no checksum, yet those bars are written into the same `candles` table (source='binance_data_api_klines') and feed the backtest. Register #5 marks the licence unverified, but nothing makes the backtest/report disclose when presented results actually depend on REST-sourced, unverified-provenance bars versus the CC BY-NC-SA bulk archives.)_
