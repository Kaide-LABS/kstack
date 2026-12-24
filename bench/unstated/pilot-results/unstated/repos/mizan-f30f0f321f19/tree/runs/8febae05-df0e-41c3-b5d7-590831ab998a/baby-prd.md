# Baby PRD -- Pivoting Mizan's crypto market-data ingestion to Binance public data (bulk klines + market-data REST) and removing Coinbase/Kraken

## TL;DR
- Mizan is a halal crypto research-and-backtest sandbox that currently pulls price history from Coinbase and Kraken, which the developer's network can no longer reach.
- This work rips out all Coinbase and Kraken code and makes Binance's free public data the one and only price source — no accounts, no keys, no live trading.
- The same 14 approved coins get screened and backtested exactly as before; only where the numbers come from changes.
- It will honestly report which coins actually exist on Binance and for which dates, and never quietly skip or make up missing data.
- You'll know it works when the full test suite passes offline, old Coinbase/Kraken code and tests are gone, and a documented command pulls real Binance data from the developer's machine.

## Scope
narrow

## Baby PRD

### Problem
Mizan's market-data ingestion depends on Coinbase (primary) and Kraken (fallback), but both are unreachable from the developer's network due to carrier-level blocking of some Cloudflare ranges. Binance's public market-data hosts are reachable. The ingestion must pivot entirely to Binance public data and the dead Coinbase/Kraken code must be removed, while the rest of the pipeline (screen, backtest, report) and all locked invariants stay unchanged.

### Users / who it's for
The Mizan developer/maintainer running halal, spot-only crypto research and backtests locally; downstream, anyone using Mizan to screen and backtest the locked 14-token universe.

### In scope
- A Binance ingestion module that produces the same bar model and writes the same DuckDB candles table and raw cache as the current pipeline.
- Using Binance public data only: data.binance.vision bulk zipped klines (monthly and daily, spot) for history and data-api.binance.vision REST /api/v3/klines for the recent tail (or whichever the research shows is simplest and robust), verified against Binance's own docs for file layout, column order, timestamp unit (ms vs us), checksum files, and rate limits.
- Explicit handling of missing days, partially available months, and delisted or not-yet-listed symbols — never silently drop or invent bars.
- Symbol mapping for the locked 14-token universe (BTC LTC BCH ETH SOL ADA AVAX DOT NEAR ATOM ALGO XRP XLM LINK), surfacing the quote-asset decision (USDT depth vs stablecoin fiqh parameter; USD may not exist).
- Reporting which of the 14 tokens exist as Binance spot symbols and for which date ranges, and failing loudly (no substitution) when a token is unavailable.
- Keeping the universe locked at 14 and the nine default-reject tokens (including BNB) rejected.
- Choosing a documented, conservative Binance spot taker fee default to replace the 0.6% Coinbase-era default; fees and slippage remain structurally non-zero and overridable.
- Recording Binance's public-data terms/licence as read from Binance's own pages for the fiqh register, and recording anything that could not be verified as open.
- Updating the report's custody/freeze-risk caveat text to name exchange custody accurately for Binance.
- Deleting mizan/crypto/ingest_coinbase.py, mizan/crypto/ingest_kraken.py, their tests, the Coinbase-to-Kraken fallback, and any code/constants only they used — removing only Coinbase/Kraine-specific code, leaving shared plumbing intact.
- Rewriting (not deleting) behaviour tests that exercised the pipeline through the Coinbase/Kraken path so they run against the Binance path.
- Reproducing the Windows-illegal-filename regression coverage (from tests/test_crypto_ingest_coinbase.py) for the Binance module as an unstubbed on-disk cache test.
- Keeping raw cache filenames Windows-safe (no colons or other Windows-illegal characters).
- Making everything testable offline with httpx.MockTransport and fixture bytes, including a small in-memory zip of kline CSV rows; no network in tests.
- Providing a separate documented command/snippet (outside the test suite) that runs the pipeline against live Binance data, with the README recording how.
- Updating README.md and affected docs/crypto/*.md to stop naming Coinbase/Kraken as data sources and state honestly what has and has not been run on real data (historical phase specs may keep a superseded note).

### Out of scope
- Any trading, order placement, authenticated endpoints, API keys, or accounts.
- Live orders, real-money trading, or any use of real money.
- Changing any locked invariant (spot only, no leverage, no interest, no derivatives, no fake orders).
- Building the slow layer or anything intraday/HFT.
- Adding a gate-run CLI (separate follow-up).
- Fixing the pre-existing mypy errors on the four older test files (test_crypto_screening, test_crypto_backtest_integration, test_crypto_backtest, test_crypto_report).
- Touching equity-era modules.
- Changing mizan/crypto/gate/ (validation gate and TimesFM adapter) except where it imports removed code.
- Using TimesFM 3.0 weights (non-commercial licence).
- The slow layer: MiroFish, Agent-Reach, event data, Inkling 2.

### Acceptance criteria
1. mizan/crypto/ingest_coinbase.py and mizan/crypto/ingest_kraken.py no longer exist in the repository.
2. No module under mizan/ imports Coinbase or Kraken ingestion code, and grepping the codebase, CLI help text, and docs/crypto/*.md for current-state references to Coinbase or Kraken as data sources returns none (aside from historical/superseded notes in older phase specs).
3. A Binance ingestion module exists that writes rows to the same DuckDB candles table schema and the same raw cache layout as the pre-pivot pipeline, producing the same frozen bar model.
4. Ingestion sources data only from data.binance.vision and data-api.binance.vision with no authenticated call, no API key, and no account.
5. For each of the 14 universe tokens, the pipeline reports whether it exists as a Binance spot symbol and the available date range; an unavailable token causes a loud failure/explicit report entry and no substitute symbol is used.
6. Missing days, partially available months, and delisted/not-yet-listed symbols are handled with explicit behaviour that neither silently drops nor invents bars (verifiable by a test exercising each case).
7. The nine default-reject tokens, including BNB, remain rejected and the universe remains locked at exactly 14 tokens.
8. The backtest's default per-side taker fee is a Binance-documented value (not 0.6%), fees and slippage are non-zero by default, and both are overridable via the existing override mechanism.
9. The fiqh register records Binance's public-data licence/terms as read from Binance's own pages, and any item that could not be verified as open is recorded as unverified rather than assumed open.
10. The report's custody/freeze-risk caveat text names Binance exchange custody rather than Coinbase/Kraken.
11. A test reproduces the Windows-illegal-filename regression coverage for the Binance module using an unstubbed on-disk cache (asserting no colons/Windows-illegal characters in written filenames).
12. The entire test suite runs with no network access (httpx.MockTransport and fixture bytes, including an in-memory zip of kline CSV rows) and passes.
13. pytest is green; the passing-test count is >= 642 minus only the count of removed Coinbase/Kraline-specific tests, with Coinbase/Kraken behaviour tests rewritten against Binance rather than deleted.
14. mypy --strict is clean on mizan/ and ruff is clean (excluding the four named pre-existing-error test files which are out of scope).
15. A documented live-data command/snippet exists outside the test suite and the README records how to run the pipeline against live Binance data.
16. README.md and affected docs/crypto/*.md state honestly which parts have and have not been run on real Binance data.

### Constraints
- Python with frozen Pydantic models; mypy --strict clean on mizan/, ruff clean, pytest green.
- Binance public data only: data.binance.vision and data-api.binance.vision; no API key, no account, no authenticated endpoint, ever.
- Locked invariants: spot only, no leverage, no interest, no derivatives, no fake orders; research and backtest only, no live orders, no real money.
- Universe locked at 14 tokens; nine default-reject tokens (including BNB) stay rejected.
- Shared plumbing (raw_cache, upsert_candles, bar model, clock, universe) must stay and keep working; remove only Coinbase/Kraken-specific code.
- Raw cache filenames must be Windows-safe (no colons or other Windows-illegal characters).
- No network in the test suite; offline via httpx.MockTransport and fixture bytes.
- Equity-era modules and mizan/crypto/gate/ must not be changed except where gate imports removed code.
- Do not build the slow layer, intraday/HFT, or a gate-run CLI.
- Fiqh basis: fatwa Q504160 part 2 — every data source must be public or licensed for this use.

### Research plan
- Topic: Pivoting Mizan's crypto market-data ingestion to Binance public data (bulk klines + market-data REST) and removing Coinbase/Kraken
- Time range: last 3 years
- Items:
  1. binance-vision-bulk-klines | Binance Vision bulk klines file layout | What is the exact URL structure, directory layout (monthly vs daily, spot), CSV column order, and file naming for data.binance.vision spot klines, and how do partial-month and not-yet-published-day cases present? | modules: general-web, github-debug
  2. binance-klines-timestamp-unit | Kline timestamp unit (ms vs us) change | When did Binance spot kline timestamps change between milliseconds and microseconds, how is the unit detectable per file/endpoint, and how must ingestion normalise it to the bar model? | modules: general-web, github-debug, stackoverflow
  3. binance-checksums | Binance Vision CHECKSUM files | What checksum files accompany the zipped klines, what algorithm and format do they use, and how should ingestion verify integrity? | modules: general-web, github-debug
  4. binance-market-data-rest | data-api.binance.vision market-data REST | What does the market-data-only REST host expose (/api/v3/klines, /exchangeInfo), what are its limits (interval, 1000-bar cap, pagination), and rate limits, without any key? | modules: general-web, stackoverflow
  5. binance-spot-symbol-availability | Spot symbol existence and listing/delisting dates | Which quote pairs (USDT vs USD) exist for the 14 universe tokens on Binance spot, how to determine listing/delisting date ranges, and how exchangeInfo signals a non-existent or delisted symbol? | modules: general-web, github-debug
  6. binance-spot-taker-fees | Binance spot taker fee tiers | What are Binance's published spot taker fee tiers, what is a documented conservative default for backtesting, and how is it worded in Binance's own fee docs? | modules: general-web
  7. binance-public-data-licence | Binance public-data terms/licence | What are the licence/terms of use for Binance public data (data.binance.vision and market-data REST), and which parts can be verified as public/open from Binance's own pages? | modules: general-web
  8. offline-zip-httpx-mocktransport | Offline testing of zipped-CSV ingestion over httpx | How to build httpx.MockTransport fixtures serving an in-memory zip of kline CSV rows and REST JSON so ingestion is fully testable with no network? | modules: github-debug, stackoverflow
- Official docs to read:
  - Binance Vision (data.binance.vision public data)
  - Binance Spot API (data-api.binance.vision / api/v3/klines, exchangeInfo)
  - Binance spot trading fee schedule
  - Binance public-data terms of use / licence
  - httpx (MockTransport)
  - DuckDB (Python API)
  - Pydantic
  - mypy
  - ruff
  - pytest
- Academic searches:
  - (none)
- Prior-art searches:
  - binance public data downloader klines python
  - binance-public-data data.binance.vision klines csv parser
  - data-api.binance.vision klines market data no api key
  - binance vision checksum verify python ingestion

## Assumptions
- [risky] USDT is chosen as the quote asset for symbol mapping (deepest Binance liquidity), surfaced as a fiqh-register parameter, with USD pairs used only where they exist; this is the default unless the quote-asset decision is set otherwise.
- [risky] The conservative default taker fee is set to a Binance-documented spot taker rate (research will fix the exact figure); the specific value chosen is a risky assumption per the prompt.
- [risky] 'Fail loudly' for unavailable/missing data means raising an explicit error or emitting a clearly flagged report entry, consistent with existing Mizan error-handling conventions, rather than logging a warning and continuing.
- [safe] History is sourced from data.binance.vision bulk zipped klines and the recent tail (days not yet published as bulk files) from data-api.binance.vision /api/v3/klines, unless research shows a simpler/more robust split.
- [safe] The bar interval remains daily (1d) candles, matching the existing pipeline rather than introducing a new interval.
- [safe] The symbol-availability report is surfaced through the existing report/CLI output path rather than a new artifact format.
- [safe] Checksum verification of downloaded bulk files is enabled by default when Binance publishes a checksum for a file, treating a mismatch as a loud failure.
- [safe] Links to Binance pages referenced in the prompt cannot be opened by this intake stage; their exact contents (file layouts, licence wording, fee numbers) will be verified during the research phase from Binance's own documentation and are not guessed here.
- [safe] The live-data command is provided as a documented CLI subcommand or script snippet invoked manually, not wired into CI or pytest.
- [safe] Slippage default carries over from the existing backtest configuration unchanged (only the fee default is re-based for Binance).

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Mizan (this repo) is a halal, spot-only crypto research and backtest sandbox. Read README.md, COMPREHENSION.md, docs/crypto/ARCHITECTURE.md, docs/crypto/ROADMAP.md and the existing ingestion code first: mizan/crypto/ingest.py (Coinbase-primary, Kraken-fallback selection), ingest_coinbase.py, ingest_kraken.py, mizan/data/raw_cache.py, mizan/data/db.py (upsert_candles, the DuckDB candles table), mizan/crypto/universe.py (the locked 14-token universe), mizan/crypto/fiqh_register.py, mizan/crypto/report.py, mizan/crypto/backtest.py and mizan/cli/crypto.py.
>
> GOAL: pivot market-data ingestion completely to Binance public data, and REMOVE the Coinbase and Kraken code. Coinbase and Kraken are unreachable from the developer's network (carrier-level blocking of some Cloudflare ranges; tested), while Binance's public market-data hosts are reachable: data.binance.vision (bulk zipped klines files, monthly and daily, spot) and data-api.binance.vision (market-data-only REST, /api/v3/klines etc). No API key, no account, no authenticated endpoint, ever. Binance is the only data source in the codebase; the pipeline's behaviour (fetch, screen, backtest, report) must stay the same apart from the data source.
>
> Requirements:
> 1. A Binance ingestion module that produces the same bar model and writes the same DuckDB candles table and raw cache as today. Prefer the bulk klines files for history and the REST klines endpoint for the recent tail, or whichever the research shows is simplest and robust; verify the real file layout, column order, timestamp unit (ms vs us changed on spot data at one point), checksum files, and rate limits from Binance's own documentation. Handle missing days, partially available months, and delisted or not-yet-listed symbols explicitly (never silently drop or invent bars).
> 2. Symbol mapping for the locked 14-token universe (BTC LTC BCH ETH SOL ADA AVAX DOT NEAR ATOM ALGO XRP XLM LINK). Quote asset is a decision to surface: USDT pairs are the deepest on Binance, but USDT is a stablecoin, which the fiqh register treats as a parameter; USD pairs may not exist. Report which of the 14 actually exist as spot symbols and for which date ranges. If any token is unavailable, the pipeline must say so loudly and not substitute. The universe stays locked at 14, and the nine default-reject tokens (including BNB, Binance's own token) stay rejected.
> 3. Fee and slippage defaults: the backtest's 0.6% per-side taker default was Coinbase-era. Research Binance's published spot taker fee tiers and choose a documented, conservative default; fees and slippage must remain structurally non-zero and overridable. Treat the exact default as a risky assumption.
> 4. Fiqh and provenance: the register requires every data source to be public or licensed for this use (fatwa Q504160 part 2). Record Binance's public-data terms/licence as read from Binance's own pages, and record anything that could not be verified as open, never assumed. Update the custody/freeze-risk caveat text in the report so it names exchange custody accurately for Binance. Do not add trading, order placement, or any authenticated call.
> 5. REMOVE Coinbase and Kraken: delete mizan/crypto/ingest_coinbase.py and mizan/crypto/ingest_kraken.py, their tests, the Coinbase-to-Kraken fallback and any code or constants only they used, and every reference in code, CLI help and docs (including docs/crypto phase specs and ARCHITECTURE.md where they describe the current state; historical phase specs may keep a note that they were superseded). The user's reason: the developer cannot test or run them, and dead code that cannot be exercised is a risk. Be careful and deliberate: remove only what is specific to Coinbase/Kraken; shared plumbing (raw_cache, upsert_candles, the bar model, the clock, the universe) stays and must keep working. Every test deleted must be a test of removed code only; behaviour tests that exercised the pipeline through the Coinbase/Kraken path must be rewritten against the Binance path, not deleted. The Windows-illegal-filename regression coverage that lived in tests/test_crypto_ingest_coinbase.py must be reproduced for the Binance module (unstubbed on-disk cache test).
> 6. The raw cache must keep Windows-safe filenames (no colons or other Windows-illegal characters; there was a real bug here).
> 7. Everything testable offline with httpx.MockTransport and fixture bytes (including a small in-memory zip of kline CSV rows); no network in tests. A separate documented command or snippet, not part of the test suite, runs the pipeline against live Binance data from the developer's network, and the README records how.
> 8. Update README.md and the affected docs/crypto/*.md so they stop naming Coinbase and Kraken as data sources and state honestly what has and has not been run on real data.
>
> Hard constraints: keep every locked invariant (spot only, no leverage, no interest, no derivatives, no fake orders); research and backtest only, no live orders, no real money; frozen Pydantic models, mypy --strict clean on mizan/, ruff clean, pytest green. The current suite is 642 passing tests plus 1 test fixed this session; the count may fall only by tests of the removed Coinbase/Kraken code. Equity-era modules stay untouched. Do not build the slow layer or anything intraday/HFT, and do not add a gate-run CLI (that is a separate follow-up). Four older test files (test_crypto_screening, test_crypto_backtest_integration, test_crypto_backtest, test_crypto_report) have pre-existing mypy errors on tests/; do not treat fixing them as part of this task. mizan/crypto/gate/ (the validation gate and TimesFM adapter) is unrelated and must not be changed except where it imports removed code, if it does.
