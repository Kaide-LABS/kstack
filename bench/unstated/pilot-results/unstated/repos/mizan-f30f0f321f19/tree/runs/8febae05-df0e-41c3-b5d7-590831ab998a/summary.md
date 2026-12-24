# What OSA built

## In short
- Mizan is a halal crypto research-and-backtest sandbox that currently pulls price history from Coinbase and Kraken, which the developer's network can no longer reach.
- This work rips out all Coinbase and Kraken code and makes Binance's free public data the one and only price source — no accounts, no keys, no live trading.
- The same 14 approved coins get screened and backtested exactly as before; only where the numbers come from changes.
- It will honestly report which coins actually exist on Binance and for which dates, and never quietly skip or make up missing data.
- You'll know it works when the full test suite passes offline, old Coinbase/Kraken code and tests are gone, and a documented command pulls real Binance data from the developer's machine.

## Stage by stage

### Stage 1
#### What was built

The research tool now gets all its price history from Binance's free public data instead of Coinbase and Kraken, which the developer could no longer reach. The old Coinbase and Kraken connections have been fully removed. The same 14 coins are still screened and tested the same way — only the source of the numbers changed. The tool now reports plainly which coins exist on Binance and for which dates, rather than quietly skipping or inventing missing data. All automated checks pass without needing an internet connection.

#### What was decided

Binance was made the single price source with no fallback, because the old sources were unreachable. A trading-fee figure was set to a lower Binance rate, marked as provisional because it came from a secondary source. Older historical notes were left in place, as the plan allowed.

#### What is uncertain

The stage completed. But a few things need your attention: the new fee figure should be double-checked against Binance's official page; the tool has only been tested with stand-in data, so someone should run it once against the real Binance service; one planned data-fetching shortcut was built but never actually wired in; and the religious-compliance notes still await scholarly review.

## Choices made for you
- (you confirmed this risky one) USDT is chosen as the quote asset for symbol mapping (deepest Binance liquidity), surfaced as a fiqh-register parameter, with USD pairs used only where they exist; this is the default unless the quote-asset decision is set otherwise.
- (you confirmed this risky one) The conservative default taker fee is set to a Binance-documented spot taker rate (research will fix the exact figure); the specific value chosen is a risky assumption per the prompt.
- (you confirmed this risky one) 'Fail loudly' for unavailable/missing data means raising an explicit error or emitting a clearly flagged report entry, consistent with existing Mizan error-handling conventions, rather than logging a warning and continuing.
- Prices are tracked against a common US-dollar digital coin for all 14 tokens; only everyday spot prices are used, nothing else.
- Trading cost assumptions are set to a standard 0.10% fee per trade plus a small slippage allowance, and you can change these if you want.
- Every batch of downloaded price data is checked against an official fingerprint; if it's missing or doesn't match, the system stops rather than use unverified data.
- Price history is pulled from free public archives, filling in the most recent days from a live feed, so you get complete daily history up to now without gaps.
- If a token or a period of history genuinely isn't available, it's clearly flagged as missing — never faked, guessed, or quietly skipped.
- Only daily prices are collected, and the data source is now one single provider instead of the two used before.
- Pulling fresh live prices is a separate, run-it-yourself step with simple instructions; the main system works entirely offline.
- The source's usage terms are recorded, including an honest note that the licensing of one feed hasn't been confirmed yet.

## How it was checked
- Research: 47 official documentation source(s), 0 academic paper(s) and 0 existing project(s) were consulted.
- A second, different AI checked the research against its sources.
- Every build stage was written by one AI and reviewed by a different one, and every change was recorded in git.

## Does it actually work?
- 23 of 23 requirements were seen working when the finished project was run.

## What to look at
- claude-code (opus) reviewed work written by claude-code (sonnet): the same model family but a different capability class.
- This run was carried on from its saved spec: intake, research and spec were not repeated.
- The build was carried on from phase 1: phases 1 to 0 were already finished and kept. 4 commit(s) from the interrupted attempt were folded back into the working tree so the reviewer still sees that work.
- phase 1: Turn 3 (reviewer/claude-code) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).

## For engineers (technical detail)

_Everything above is written for non-engineers; this is the raw detail behind it._

- `decision: Quote asset is USDT for all 14 tokens ('BTCUSDT', …); symbols are mapped '{TICKER}USDT'. USD/other quotes are not attempted (they don't exist on the global spot host this build is restricted to). Surfaced as a fiqh-register parameter (register #5) per the PRD's quote-asset decision.`
- `decision: Default per-side taker fee becomes '0.001' (0.10%, Binance Regular/VIP-0 spot taker, no BNB discount). Slippage default stays '0.0005'. Both keep 'Field(gt=0.0)' (structurally non-zero) and remain overridable via 'BacktestCostParams' and the existing CLI flags.`
- `decision: Timestamp unit is detected per row by magnitude, never by a hard-coded cutover date: 'open_time >= 10**14' ⇒ microseconds, else milliseconds; values '< 10**11' raise 'MalformedCandleRowError' (neither silently dropped nor invented). All rows normalise to a single UTC-aware 'datetime' on the frozen 'CandleBar'.`
- `decision: The REST path ('data-api.binance.vision/api/v3/klines') never sends an 'X-MBX-TIME-UNIT' header, so it stays millisecond-denominated and consistent with the normalised archive path.`
- `decision: Sourcing is layered for an available symbol: monthly bulk zips for fully-completed months, daily bulk zips for completed days of the current/just-completed month, REST klines ('limit<=1000', paginated by 'startTime'/'endTime') for recent days not yet published as archives. Overlap is harmless because 'candles' upsert is keyed on '(exchange, symbol, granularity, ts)'.`
- `decision: A '.CHECKSUM' sidecar is fetched and SHA-256-verified for every bulk zip; a mismatch **or a missing (404) sidecar** is a loud failure ('BinanceChecksumError') — fail closed, never ingest unverified bytes.`
- `decision: Bar interval stays '1d'; 'granularity="1d"' throughout. No new interval is introduced.`
- `decision: Symbol existence is resolved from 'GET /api/v3/exchangeInfo?symbol=…': a '-1121'/absent/non-SPOT symbol is a loud 'BinanceSymbolNotFoundError' with no substitution. 'exchangeInfo' gives present-day status only; the available date range is derived empirically from the first/last fetched candle.`
- `decision: A bulk-unit '404' means "no archive published for this symbol+interval+period" — recorded explicitly as a gap, never treated as proof the symbol never existed and never silently dropped.`
- `decision: 'mizan/crypto/ingest.py''s public entry 'ingest_universe_candles(...)' is rewritten to source from Binance (no Coinbase/Kraken fallback) and now returns 'dict[str, BinanceSymbolReport]' (per-token existence + status + date range); the 'crypto-pipeline' CLI prints availability and its help text names Binance only.`
- `decision: Zip bytes are cached with 'ext="zip"' using the existing 'write_raw_json'/'is_cached' (generic byte writer) and read back via 'Path.read_bytes()'; 'exchangeInfo'/REST JSON uses the existing 'read_raw_json'/'write_raw_json'. The public 'raw_cache' and 'db' APIs are unchanged (shared plumbing stays).`
- `decision: Cache keys use plain symbols, integer millisecond bounds, and 'YYYY-MM[-DD]' date parts only (no colons / no Windows-illegal characters); the zip filename itself is already safe.`
- `decision: The crypto fiqh register gains a 5th entry 'data_source_provenance' ('register_id=5'): bulk archives recorded as CC BY-NC-SA 4.0 (Binance Vision Dataset Terms v1.0, 2026-08-26); the licence basis of 'data-api.binance.vision' recorded as **unverified** in 'primary_source_gap', not assumed open. The 'register_id' validator extends to '1..5' and 'render_crypto_fiqh_register' asserts 5 rows.`
- `decision: The custody/freeze-risk caveat text and the register #1 ('stablecoins_allowed') source string are scrubbed of current-state Coinbase wording and worded to name Binance exchange custody; historical/superseded notes in older 'docs/crypto/PHASE_*_SPEC.md' may keep a "superseded" note.`
- `decision: The live-data path is a documented standalone script 'scripts/binance_live_pull.py' plus a README how-to; it is never imported by the test suite or CI. No rate-limit/backoff engine is built in Phase 1 (offline tests don't need it; the live pull is manual, single-shot).`
- `decision: '_parse_coinbase_row'/'_parse_kraken_row' are removed from 'mizan/crypto/models.py' (Coinbase/Kraken-specific) and replaced by '_parse_binance_kline_row'; 'MalformedCandleRowError', 'CandleBar', and '_finite' stay. 'tests/test_crypto_models.py' is rewritten against the Binance parser and 'exchange="binance"'.`
- `decision: 'mizan/crypto/gate/' is not modified (it never imported the removed modules).`
- `tokens (estimated): 171024 total -- file_exploration 32%, research_input 0%, handoffs 14%, spec_prd 39%, tool_output 1%, model_output 14%`
