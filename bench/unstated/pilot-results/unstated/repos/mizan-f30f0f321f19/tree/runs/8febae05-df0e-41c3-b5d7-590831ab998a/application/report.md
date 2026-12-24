# Application check

**Passed** -- every requirement was seen working.

## AC1: mizan/crypto/ingest_coinbase.py and mizan/crypto/ingest_kraken.py no longer exist in the repository.
Status: **met**

Both Coinbase and Kraken ingestion modules are absent and the Binance module is present.

- `ls mizan/crypto/ingest_coinbase.py mizan/crypto/ingest_kraken.py mizan/crypto/ingest_binance.py` (exit 2)

  ```
  cannot access 'mizan/crypto/ingest_coinbase.py': No such file or directory
  cannot access 'mizan/crypto/ingest_kraken.py': No such file or directory
  mizan/crypto/ingest_binance.py
  ```

## AC2: No module under mizan/ imports Coinbase or Kraken ingestion code, and grepping the codebase, CLI help text, and docs/crypto/*.md for current-state references to Coinbase or Kraken as data sources returns none (aside from historical/superseded notes in older phase specs).
Status: **met**

No Coinbase/Kraken references under mizan/; CLI help names Binance only; docs/crypto matches are confined to older superseded PHASE_*_SPEC.md files.

- `Grep 'coinbase|kraken' in mizan/ (case-insensitive)` (exit 0)

  ```
  No matches found
  ```
- `mizan crypto-pipeline --help` (exit 0)

  ```
  --taker-fee-rate ... Per-side taker fee rate (Binance spot taker default). (no Coinbase/Kraken)
  ```
- `pytest tests/test_scrub_guard.py` (exit 0)

  ```
  test_no_current_state_coinbase_or_kraken_source_strings_remain_under_mizan / test_crypto_pipeline_cli_help_names_binance_only / test_docs_crypto_markdown_has_no_current_state... PASSED
  ```

## AC3: A Binance ingestion module exists that writes rows to the same DuckDB candles table schema and the same raw cache layout as the pre-pivot pipeline, producing the same frozen bar model.
Status: **met**

ingest_binance writes the unchanged frozen CandleBar via unchanged upsert_candles into the same candles table and raw cache layout; integration test writes all 14 symbols.

- `pytest tests/test_crypto_ingest_integration.py` (exit 0)

  ```
  31 passed in 31.43s (includes ingest_universe_candles writing every ticker into candles)
  ```
- `read mizan/crypto/ingest_binance.py` (exit 0)

  ```
  CandleBar(exchange="binance", ..., source="binance_vision_bulk") ... upsert_candles(con, bars) via unchanged mizan.data.db
  ```

## AC4: Ingestion sources data only from data.binance.vision and data-api.binance.vision with no authenticated call, no API key, and no account.
Status: **met**

Only data.binance.vision and data-api.binance.vision are used, with no API key/signature/auth header and no X-MBX-TIME-UNIT header.

- `grep -rniE 'api_key|signature|x-mbx|secret|binance.com' mizan/ ; grep hosts in ingest_binance.py` (exit 0)

  ```
  _BULK_BASE = https://data.binance.vision ; _REST_BASE = https://data-api.binance.vision ; (no api_key/signature/x-mbx)
  ```
- `pytest tests/test_crypto_ingest_binance.py::test_fetch_binance_candles_rest_happy_path_sends_no_time_unit_header` (exit 0)

  ```
  PASSED (asserts no X-MBX-TIME-UNIT header)
  ```

## AC5: For each of the 14 universe tokens, the pipeline reports whether it exists as a Binance spot symbol and the available date range; an unavailable token causes a loud failure/explicit report entry and no substitute symbol is used.
Status: **met**

Each ticker yields a BinanceSymbolReport (exists/status/first_date/last_date); an unavailable token raises BinanceSymbolNotFoundError with no substitute and the CLI prints per-token availability.

- `pytest tests/test_crypto_ingest_binance.py::test_ingest_universe_candles_raises_when_symbol_absent tests/test_crypto_ingest_binance.py::test_check_symbol_available_trading_status` (exit 0)

  ```
  PASSED
  ```
- `read mizan/crypto/ingest.py` (exit 0)

  ```
  if not report.exists: raise BinanceSymbolNotFoundError(ticker) ... first_date/last_date filled from observed bars
  ```

## AC6: Missing days, partially available months, and delisted/not-yet-listed symbols are handled with explicit behaviour that neither silently drops nor invents bars (verifiable by a test exercising each case).
Status: **met**

Unpublished-unit 404, interior missing-day gaps, and absent/delisted symbols each have explicit tested behaviour that neither drops nor invents bars.

- `pytest tests/test_crypto_ingest_binance.py::test_unpublished_bulk_month_is_recorded_as_unpublished_not_an_exception tests/test_crypto_ingest_binance.py::test_ingest_universe_candles_reports_interior_gap_not_boundary_days tests/test_crypto_ingest_binance.py::test_ingest_universe_candles_raises_when_symbol_absent` (exit 0)

  ```
  PASSED
  ```

## AC7: The nine default-reject tokens, including BNB, remain rejected and the universe remains locked at exactly 14 tokens.
Status: **met**

Universe is locked at exactly 14 tokens and the nine default-reject tokens including BNB all screen NON_COMPLIANT.

- `python -c 'len(CRYPTO_UNIVERSE); DEFAULT_REJECT_LIST; screen_universe verdicts'` (exit 0)

  ```
  universe count: 14 ; reject count: 9 ; BNB in reject: True ; {'AAVE':'non_compliant','COMP':'non_compliant','MKR':'non_compliant','BNB':'non_compliant','OKB':'non_compliant','CRO':'non_compliant','DOGE':'non_compliant','SHIB':'non_compliant','PEPE':'non_compliant'}
  ```

## AC8: The backtest's default per-side taker fee is a Binance-documented value (not 0.6%), fees and slippage are non-zero by default, and both are overridable via the existing override mechanism.
Status: **met**

Default per-side taker fee is Binance's 0.001, both fee and slippage are non-zero by default, and both are overridable via constructor and CLI.

- `pytest tests/test_crypto_backtest_costs.py::test_default_taker_fee_rate_is_point_zero_zero_one tests/test_crypto_backtest_costs.py::test_both_cost_rates_are_overridable` (exit 0)

  ```
  PASSED
  ```
- `read mizan/crypto/backtest.py` (exit 0)

  ```
  taker_fee_rate: float = Field(default=0.001, gt=0.0) ; slippage_rate: float = Field(default=0.0005, gt=0.0)
  ```

## AC9: The fiqh register records Binance's public-data licence/terms as read from Binance's own pages, and any item that could not be verified as open is recorded as unverified rather than assumed open.
Status: **met**

Fiqh register #5 records the bulk archives as CC BY-NC-SA 4.0 (Binance Vision Dataset Terms) and records the REST host licence basis as UNVERIFIED rather than assumed open.

- `read mizan/crypto/fiqh_register.py` (exit 0)

  ```
  data_source_provenance register_id=5 ... 'licensed CC BY-NC-SA 4.0 under the Binance Vision Dataset Terms v1.0 (2026-08-26)' ; primary_source_gap: 'UNVERIFIED: the licence basis of data-api.binance.vision ... recorded as unverified, not assumed open'
  ```
- `pytest tests/test_crypto_report_provenance.py::test_render_crypto_fiqh_register_emits_five_rows_with_licence_text` (exit 0)

  ```
  PASSED
  ```

## AC10: The report's custody/freeze-risk caveat text names Binance exchange custody rather than Coinbase/Kraken.
Status: **met**

The rendered custody/freeze-risk caveat names Binance exchange custody and does not name Coinbase/Kraken.

- `read mizan/reporting/report.py (CAVEAT_DESCRIPTIONS)` (exit 0)

  ```
  CUSTODY_FREEZE_RISK: 'crypto assets in this backtest are modelled as held in Binance exchange custody (qabd hukmi...)'
  ```
- `pytest tests/test_crypto_report_provenance.py::test_custody_freeze_risk_caveat_names_binance` (exit 0)

  ```
  PASSED
  ```

## AC11: A test reproduces the Windows-illegal-filename regression coverage for the Binance module using an unstubbed on-disk cache (asserting no colons/Windows-illegal characters in written filenames).
Status: **met**

An on-disk (unstubbed) cache test asserts written Binance cache filenames contain no Windows-illegal characters and are reused.

- `pytest tests/test_crypto_ingest_binance.py::test_binance_cache_filenames_are_windows_safe_and_reused -v` (exit 0)

  ```
  test_binance_cache_filenames_are_windows_safe_and_reused PASSED
  ```

## AC12: The entire test suite runs with no network access (httpx.MockTransport and fixture bytes, including an in-memory zip of kline CSV rows) and passes.
Status: **met**

The entire suite runs offline (httpx.MockTransport + fixture bytes) and passes with exit 0.

- `python -m pytest -q` (exit 0)

  ```
  670 passed, 2 skipped in 332.68s (0:05:32)
  ```

## AC13: pytest is green; the passing-test count is >= 642 minus only the count of removed Coinbase/Kraline-specific tests, with Coinbase/Kraken behaviour tests rewritten against Binance rather than deleted.
Status: **met**

pytest is green at 670 passed (672 collected), well above the 642-minus-removed-CB/Kraken-tests floor, with CB/Kraken behaviour tests rewritten against Binance.

- `python -m pytest --collect-only -q` (exit 0)

  ```
  672 tests collected
  ```
- `python -m pytest -q` (exit 0)

  ```
  670 passed, 2 skipped
  ```

## AC14: mypy --strict is clean on mizan/ and ruff is clean (excluding the four named pre-existing-error test files which are out of scope).
Status: **met**

mypy --strict is clean on mizan/ and ruff reports no issues.

- `python -m mypy --strict mizan` (exit 0)

  ```
  Success: no issues found in 66 source files
  ```
- `python -m ruff check .` (exit 0)

  ```
  All checks passed!
  ```

## AC15: A documented live-data command/snippet exists outside the test suite and the README records how to run the pipeline against live Binance data.
Status: **met**

A standalone scripts/binance_live_pull.py makes real Binance requests outside the test suite and the README documents how to run it.

- `read scripts/binance_live_pull.py` (exit 0)

  ```
  opens a real httpx.Client() ... ingest_universe_candles(...) against data.binance.vision / data-api.binance.vision; never imported by tests
  ```
- `read README.md` (exit 0)

  ```
  ### Pulling real Binance data ... python scripts/binance_live_pull.py --start-date ... --db-path ...
  ```

## AC16: README.md and affected docs/crypto/*.md state honestly which parts have and have not been run on real Binance data.
Status: **met**

README states plainly the pipeline has not been run end to end against real Binance servers and distinguishes mocked/offline results from real-data results.

- `read README.md` (exit 0)

  ```
  'it has not, as of this writing, been run end to end against real Binance servers' ; 'Results on real market data are still to come.'
  ```

## S1: The 0.001 taker-fee default is documented (code comment and/or README) as a secondary-sourced, provisional Binance VIP-0 spot taker rate pending verification against Binance's own fee page, so a reader can tell it has not been confirmed from a primary source.
Status: **met**

The 0.001 taker-fee default is documented in both code comment and README as a secondary-sourced, provisional Binance VIP-0 rate pending primary-source verification.

- `read mizan/crypto/backtest.py` (exit 0)

  ```
  'This default is SECONDARY-SOURCED (research flagged it for a human spot-check ... not verified against a primary Binance source) -- provisional pending that verification'
  ```
- `read README.md` (exit 0)

  ```
  '--taker-fee-rate (default 0.001 ...; this default is secondary-sourced and provisional pending verification against Binance's own fee page)'
  ```

## R1: Cached bulk-zip bytes are SHA-256-verified before parsing on every read (not only first live fetch), or cache writes are atomic and gated by a stored verified-marker; a corrupted/truncated cached zip raises BinanceChecksumError and is never parsed. A test that corrupts a cached zip between fetches asserts the second read fails loudly rather than ingesting it.
Status: **met**

Cached zips are re-verified against a stored SHA-256 marker on every read; a corrupted cached zip raises BinanceChecksumError on the second read rather than being parsed.

- `read mizan/crypto/ingest_binance.py` (exit 0)

  ```
  on cache hit: recompute sha256 of bytes read, compare to recorded digest marker; mismatch/missing marker raises BinanceChecksumError
  ```
- `pytest tests/test_crypto_ingest_binance.py::test_cached_bulk_zip_corrupted_on_disk_raises_on_second_read -v` (exit 0)

  ```
  test_cached_bulk_zip_corrupted_on_disk_raises_on_second_read PASSED
  ```

## R2: Both taker_fee_rate and slippage are Field(gt=0.0); any override (CLI flag or constructor) setting either to zero or negative raises a validation error, with a test asserting --slippage 0 and --taker-fee-rate 0 both fail.
Status: **met**

Both taker_fee_rate and slippage_rate are Field(gt=0.0); zero/negative overrides via constructor and via --slippage/--taker-fee-rate CLI flags raise validation errors.

- `pytest tests/test_crypto_backtest_costs.py::test_cost_rate_cannot_be_zero_or_negative_via_constructor tests/test_crypto_backtest_costs.py::test_cli_rejects_zero_taker_fee_rate_via_flag tests/test_crypto_backtest_costs.py::test_cli_rejects_zero_slippage_rate_via_flag -v` (exit 0)

  ```
  all parametrizations (taker_fee_rate/slippage_rate, 0.0 and -0.001) PASSED; CLI reject tests PASSED
  ```

## R3: Gaps are computed only within each symbol's empirically-observed [first_date,last_date] listed range: a missing day inside that range is a reported gap; days before first_date or after last_date are not gaps. A test with a genuine interior missing day plus a pre-listing boundary asserts exactly the interior day is flagged.
Status: **met**

Gaps are computed only within each symbol's observed [first_date,last_date]; a test asserts exactly the interior missing day is flagged and pre-listing boundary days are not.

- `pytest tests/test_crypto_ingest_binance.py::test_ingest_universe_candles_reports_interior_gap_not_boundary_days -v` (exit 0)

  ```
  test_ingest_universe_candles_reports_interior_gap_not_boundary_days PASSED
  ```
- `read mizan/crypto/ingest.py` (exit 0)

  ```
  full_range = days from first_date..last_date; gaps = full_range - observed_dates
  ```

## R4: When ingested tokens have non-identical [first_date,last_date], the report states this prominently (not only in per-token rows) and flags that the equal-weight backtest spans unequal histories/listing dates; a test asserts the warning renders whenever token date ranges differ.
Status: **met**

When ingested token date ranges differ, the report renders a prominent unequal-histories warning; a test asserts it appears only when ranges differ.

- `pytest tests/test_crypto_report_provenance.py::test_data_provenance_warns_on_unequal_token_histories tests/test_crypto_report_provenance.py::test_data_provenance_no_warning_when_token_histories_match -v` (exit 0)

  ```
  both PASSED
  ```

## R5: check_symbol_available records the exact exchangeInfo status; only TRADING is treated as freely tradable, and any non-TRADING status (HALT/BREAK/CANCEL_ONLY) is surfaced as a flagged freeze-risk caveat in the report rather than a clean success. A test covers a non-TRADING status.
Status: **met**

exchangeInfo status is recorded exactly and any non-TRADING status is surfaced as a flagged freeze-risk caveat in the report; a test covers a non-TRADING status.

- `pytest tests/test_crypto_report_provenance.py::test_data_provenance_flags_non_trading_status_as_freeze_risk -v` (exit 0)

  ```
  test_data_provenance_flags_non_trading_status_as_freeze_risk PASSED
  ```
- `read mizan/crypto/report.py` (exit 0)

  ```
  for r where status is not None and status != 'TRADING': render 'Freeze-risk caveat: ... not TRADING -- flagged as a freeze/halt risk'
  ```

## R6: When any backtested bar for a token is REST-sourced (source='binance_data_api_klines'), the report discloses that the result includes data from the unverified-licence REST host for that token's recent tail; a test asserts the disclosure appears when REST bars are present and is absent when all bars are bulk-sourced.
Status: **met**

When any backtested bar is REST-sourced (binance_data_api_klines) the report discloses dependence on the unverified-licence REST host; tests assert presence and absence.

- `pytest tests/test_crypto_report_provenance.py::test_data_provenance_discloses_rest_sourced_bars_when_present tests/test_crypto_report_provenance.py::test_data_provenance_no_rest_disclosure_when_all_bars_are_bulk_sourced -v` (exit 0)

  ```
  both PASSED
  ```

## Notes

Full offline suite: 670 passed, 2 skipped, exit 0 (~5.5 min); mypy --strict and ruff both clean. AC2's only coinbase/kraken hits under docs/crypto/ are in older superseded PHASE_2/3/6_SPEC.md files (explicitly permitted); ARCHITECTURE.md and mizan/ are clean. Observed environment: Python 3.14.4 with deps preinstalled (pydantic 2.13.5); all exercised tests are offline via httpx.MockTransport.
