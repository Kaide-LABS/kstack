# Baby PRD -- Pivoting Mizan crypto market-data ingestion entirely to Binance public (no-key) data, preserving the existing bar model, DuckDB schema, and pipeline behaviour

## TL;DR
- Mizan's crypto sandbox currently pulls price history from Coinbase and Kraken, but those are blocked from the developer's internet, so nothing can run.
- This work rewires the data step to use Binance's free, public, no-login market data instead, keeping everything else (screening, backtest, report) exactly the same.
- It will fetch bulk history files plus recent data for the locked list of 14 coins, and loudly flag any coin or date range Binance doesn't offer rather than faking or skipping data.
- You'll know it works when the standard `mizan crypto-pipeline` runs end-to-end on Binance data, all tests pass offline with no network, and a documented command successfully pulls live Binance data.
- The halal rules, 'research only / no real trading' guarantees, and Windows file-name fixes all stay intact, and the docs stop naming Coinbase/Kraken.

## Scope
narrow

## Baby PRD

### Problem
Coinbase and Kraken market-data hosts are unreachable from the developer's network (carrier-level Cloudflare-range blocking, tested), so the existing Coinbase-primary/Kraken-fallback ingestion path cannot fetch any candles, blocking the whole crypto pipeline. Binance's public, key-less market-data hosts are reachable and must become the sole default data source without changing any downstream behaviour.

### Users / who it's for
The Mizan developer and halal (spot-only, no-leverage, no-interest) crypto researchers who use the local Mizan sandbox for data ingestion, screening, and backtesting; no end-user trading audience.

### In scope
- A new Binance ingestion module producing the same bar model and writing the same DuckDB candles table (via upsert_candles) and raw cache as today.
- Using data.binance.vision bulk zipped spot klines (monthly/daily) for history and data-api.binance.vision REST /api/v3/klines for the recent tail, verifying real file layout, column order, timestamp unit (ms vs us), checksum files, and rate limits against Binance's own docs.
- Explicit handling of missing days, partially available months, and delisted/not-yet-listed symbols: never silently drop or invent bars.
- Symbol mapping for the locked 14-token universe (BTC LTC BCH ETH SOL ADA AVAX DOT NEAR ATOM ALGO XRP XLM LINK) to Binance spot symbols, surfacing the quote-asset decision (USDT vs USD).
- A report of which of the 14 exist as Binance spot symbols and for which date ranges, with a loud failure (no substitution) when a token is unavailable.
- Updating the backtest's per-side taker fee/slippage default from the Coinbase-era 0.6% to a documented, conservative Binance-based value that remains structurally non-zero and overridable.
- Recording Binance public-data terms/licence (read from Binance's own pages) in the fiqh/provenance register, marking anything not verifiably open as unverified.
- Updating the report's custody/freeze-risk caveat text to name Binance exchange custody accurately.
- Keeping Coinbase and Kraken modules importable and tested but off the default path, documented as unreachable; removing the Coinbase-to-Kraken fallback from default selection.
- Keeping the raw cache Windows-safe (no colons/illegal chars) and adding an unstubbed on-disk cache test for the new module.
- Offline tests using httpx.MockTransport and fixture bytes, including a small in-memory zip of kline CSV rows; plus a documented (non-suite) command/snippet to run the pipeline against live Binance data, recorded in the README.
- Updating README.md and affected docs/crypto/*.md to stop naming Coinbase/Kraken and state honestly what has and has not been run on real data.

### Out of scope
- Any trading, order placement, authenticated endpoint, API key, or account use against Binance or any exchange.
- Changing the locked universe size (stays 14) or un-rejecting the nine default-reject tokens, including BNB.
- Building the slow layer, intraday/HFT, or event-data work.
- Adding a gate-run CLI (separate follow-up).
- Touching equity-era modules.
- Fixing the four older test files with pre-existing mypy-on-tests errors (test_crypto_screening, test_crypto_backtest_integration, test_crypto_backtest, test_crypto_report).
- Altering any locked invariant (spot only, no leverage, no interest, no derivatives, no fake orders, no real money).

### Acceptance criteria
1. Running `mizan crypto-pipeline` on its default path fetches candles only from Binance hosts (data.binance.vision and/or data-api.binance.vision) and completes fetch, screen, backtest, and report without contacting Coinbase or Kraken.
2. The new Binance ingestion module writes rows to the same DuckDB candles table via upsert_candles and produces bars of the same frozen Pydantic bar model as the existing ingestion.
3. For each of the 14 universe tokens the pipeline reports whether a Binance spot symbol exists and its available date range, and when a token is unavailable it raises/logs a loud failure and substitutes no bars.
4. When a day or month is missing or only partially available, the module records the gap explicitly and does not emit invented or silently dropped bars (verifiable via a test asserting on gap handling).
5. The backtest's default per-side taker fee is a non-zero value sourced from Binance's published spot taker fees, is overridable via the existing parameter, and slippage remains structurally non-zero.
6. The fiqh/provenance register contains an entry recording Binance public-data terms/licence as read from Binance's own pages, with any unverifiable item explicitly marked unverified rather than assumed open.
7. The report's custody/freeze-risk caveat text names Binance exchange custody and no longer implies Coinbase/Kraken custody.
8. Coinbase and Kraken modules still import successfully and retain passing tests, but no default-path code selects them and the Coinbase-to-Kraken fallback is removed from default selection.
9. Raw cache filenames written by the new module contain no colons or other Windows-illegal characters, asserted by an unstubbed on-disk cache test that writes and reads a real file.
10. The full test suite runs with no network access (all Binance HTTP mocked via httpx.MockTransport and fixture bytes, including an in-memory zip of kline CSV rows) and pytest is green.
11. The README documents a command/snippet (outside the test suite) that runs the pipeline against live Binance data from the developer's network.
12. `mypy --strict` is clean on mizan/, ruff is clean, and all previously passing tests (including those updated for the removed Coinbase/Kraken default path) pass; no tests were deleted merely to pass.
13. README.md and affected docs/crypto/*.md no longer name Coinbase/Kraken as data sources and state honestly what has and has not been run on real data.

### Constraints
- No API key, no account, no authenticated or write endpoint, ever — public market-data only.
- Keep all locked invariants: spot only, no leverage, no interest, no derivatives, no fake orders, research/backtest only, no live orders, no real money.
- Frozen Pydantic models; `mypy --strict` clean on mizan/; ruff clean; pytest green (baseline 642 passing + 1 fixed this session).
- No network in the test suite; all Binance interactions mocked.
- Raw cache filenames must be Windows-safe.
- Universe locked at 14 tokens; nine default-reject tokens (including BNB) stay rejected.
- Tests referencing the Coinbase/Kraken default path must be updated deliberately, not deleted.
- Equity-era modules untouched; do not build the slow layer, intraday/HFT, or a gate-run CLI.
- Python 3.11; existing stack (DuckDB, httpx, Pydantic, numpy/pandas) per repo.

### Research plan
- Topic: Pivoting Mizan crypto market-data ingestion entirely to Binance public (no-key) data, preserving the existing bar model, DuckDB schema, and pipeline behaviour
- Time range: last 3 years (Binance file-for [OSA: truncated, the planner wrote 97 characters]
- Items:
  1. binance-vision-bulk-klines | data.binance.vision bulk spot klines layout | What are the exact URL patterns, directory structure (monthly vs daily, spot klines), zip/CSV column order, and coverage guarantees for bulk spot klines? | modules: general-web
  2. binance-timestamp-unit-change | Spot kline timestamp unit (ms vs us) change | When did Binance change the spot kline open/close time unit (ms vs microseconds), and how to detect/normalise it robustly per file and per REST response? | modules: general-web, github-debug
  3. binance-checksums | Bulk file CHECKSUM verification | What checksum files (.CHECKSUM) accompany bulk klines, which hash algorithm, and how to verify downloaded zips before ingestion? | modules: general-web
  4. binance-rest-klines | data-api.binance.vision REST /api/v3/klines | What are the request params, response array schema, limits/pagination, and documented rate limits for the market-data-only REST host, and how to fetch only the recent tail? | modules: general-web
  5. binance-symbol-availability | Spot symbol existence and listing/delisting ranges | How to determine (from public data/exchangeInfo or bulk directory listings) which of the 14 tokens have spot symbols, their quote assets, and their available date ranges, without an authenticated call? | modules: general-web
  6. binance-fee-tiers | Binance published spot taker fee tiers | What is Binance's documented standard spot taker fee (non-VIP, no BNB discount) to use as a conservative, non-zero backtest default? | modules: general-web
  7. binance-data-licence | Binance public-data terms/licence | What do Binance's own pages say about terms of use/licence for data.binance.vision and public market data, sufficient to satisfy fatwa Q504160 part 2 (public or licensed), and what cannot be verified? | modules: general-web
  8. httpx-mocktransport-zip-fixtures | Offline testing of zip+REST ingestion | How to build httpx.MockTransport fixtures that return fixture bytes and an in-memory zip of kline CSV rows to test bulk and REST paths with no network? | modules: general-web, stackoverflow
- Official docs to read:
  - Binance Public Data (data.binance.vision / binance-public-data repo)
  - Binance Spot REST API (api/v3/klines, exchangeInfo)
  - httpx
  - DuckDB
  - Pydantic
  - numpy
  - pandas
  - mypy
  - ruff
  - pytest
- Academic searches:
  - (none)
- Prior-art searches:
  - binance-public-data klines downloader python
  - data.binance.vision bulk klines ingestion duckdb
  - binance vision checksum verify python
  - httpx MockTransport in-memory zip fixture test

## Assumptions
- [risky] Default quote asset for the 14-token symbol mapping is USDT (deepest Binance liquidity), treated as a stablecoin parameter in the fiqh register and surfaced in the report; USD pairs are used only where they verifiably exist.
- [risky] The replacement conservative per-side taker fee default is Binance's standard 0.1% spot taker rate (no VIP tier, no BNB discount), non-zero and overridable; exact value to be confirmed against Binance docs during research.
- [risky] Coinbase and Kraken modules are kept importable and tested but moved off the default path and documented as unreachable, rather than removed.
- [risky] The candle interval ingested is daily (1d), matching the existing daily-candle backtest horizon and universe conventions.
- [safe] History is sourced from bulk zipped klines files and the recent tail from the REST klines endpoint, as the prompt's preferred approach, unless research shows a simpler/more robust split.
- [safe] Timestamps are normalised to the repo's existing bar-model unit regardless of whether Binance files/REST return ms or microseconds, with per-source detection.
- [safe] Downloaded bulk zips are verified against their .CHECKSUM (SHA256) files before ingestion; integrity failures are treated as missing data, not silently used.
- [safe] The new module reuses the existing raw_cache and db.upsert_candles plumbing unchanged, only swapping the fetch source.
- [safe] Any Binance licence/terms statement that cannot be read directly from Binance's own pages is recorded as 'unverified' in the provenance register rather than assumed open.
- [safe] External links embedded in the prompt or docs that cannot be opened in this environment are not guessed; their contents are verified during the research phase against official Binance documentation instead.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Mizan (this repo) is a halal, spot-only crypto research and backtest sandbox. Read README.md, COMPREHENSION.md, docs/crypto/ARCHITECTURE.md, docs/crypto/ROADMAP.md and the existing ingestion code first: mizan/crypto/ingest.py (Coinbase-primary, Kraken-fallback selection), ingest_coinbase.py, ingest_kraken.py, mizan/data/raw_cache.py, mizan/data/db.py (upsert_candles, the DuckDB candles table), mizan/crypto/universe.py (the locked 14-token universe), mizan/crypto/fiqh_register.py, mizan/crypto/report.py, mizan/crypto/backtest.py and mizan/cli/crypto.py.
>
> GOAL: pivot market-data ingestion completely to Binance public data. Coinbase and Kraken are unreachable from the developer's network (carrier-level blocking of some Cloudflare ranges; tested), while Binance's public market-data hosts are reachable: data.binance.vision (bulk zipped klines files, monthly and daily, spot) and data-api.binance.vision (market-data-only REST, /api/v3/klines etc). No API key, no account, no authenticated endpoint, ever. Binance becomes the only source on the default path of `mizan crypto-pipeline`; the pipeline's behaviour (fetch, screen, backtest, report) must stay the same apart from the data source.
>
> Requirements:
> 1. A Binance ingestion module that produces the same bar model and writes the same DuckDB candles table and raw cache as today. Prefer the bulk klines files for history and the REST klines endpoint for the recent tail, or whichever the research shows is simplest and robust; verify the real file layout, column order, timestamp unit (ms vs us changed on spot data at one point), checksum files, and rate limits from Binance's own documentation. Handle missing days, partially available months, and delisted or not-yet-listed symbols explicitly (never silently drop or invent bars).
> 2. Symbol mapping for the locked 14-token universe (BTC LTC BCH ETH SOL ADA AVAX DOT NEAR ATOM ALGO XRP XLM LINK). Quote asset is a decision to surface: USDT pairs are the deepest on Binance, but USDT is a stablecoin, which the fiqh register treats as a parameter; USD pairs may not exist. Report which of the 14 actually exist as spot symbols and for which date ranges. If any token is unavailable, the pipeline must say so loudly and not substitute. The universe stays locked at 14, and the nine default-reject tokens (including BNB, Binance's own token) stay rejected.
> 3. Fee and slippage defaults: the backtest's 0.6% per-side taker default was Coinbase-era. Research Binance's published spot taker fee tiers and choose a documented, conservative default; fees and slippage must remain structurally non-zero and overridable. Treat the exact default as a risky assumption.
> 4. Fiqh and provenance: the register requires every data source to be public or licensed for this use (fatwa Q504160 part 2). Record Binance's public-data terms/licence as read from Binance's own pages, and record anything that could not be verified as open, never assumed. Update the custody/freeze-risk caveat text in the report so it names exchange custody accurately for Binance. Do not add trading, order placement, or any authenticated call.
> 5. Coinbase and Kraken: Binance is the only source on the default path. Keep the old modules importable and tested but clearly off the default path and documented as unreachable from the developer's network (a decision to surface: keep versus remove). Remove the Coinbase-to-Kraken fallback from the default selection.
> 6. The raw cache must keep Windows-safe filenames (no colons or other Windows-illegal characters; there was a real bug here, see tests/test_crypto_ingest_coinbase.py for the regression pattern) and must have an unstubbed on-disk cache test for the new module.
> 7. Everything testable offline with httpx.MockTransport and fixture bytes (including a small in-memory zip of kline CSV rows); no network in tests. A separate documented command or snippet, not part of the test suite, runs the pipeline against live Binance data from the developer's network, and the README records how.
> 8. Update README.md and the affected docs/crypto/*.md so they stop naming Coinbase and Kraken as the data sources and state honestly what has and has not been run on real data.
>
> Hard constraints: keep every locked invariant (spot only, no leverage, no interest, no derivatives, no fake orders); research and backtest only, no live orders, no real money; frozen Pydantic models, mypy --strict clean on mizan/, ruff clean, pytest green. The current suite is 642 passing tests plus 1 test fixed this session; tests that referenced the Coinbase/Kraken default path must be updated deliberately, not deleted to make things pass. Equity-era modules stay untouched. Do not build the slow layer or anything intraday/HFT, and do not add a gate-run CLI (that is a separate follow-up). Four older test files (test_crypto_screening, test_crypto_backtest_integration, test_crypto_backtest, test_crypto_report) have pre-existing mypy errors on tests/; do not treat fixing them as part of this task.
