# Research report -- Pivoting Mizan's crypto market-data ingestion to Binance public data (bulk klines + market-data REST) and removing Coinbase/Kraken

Generated 2026-11-26T21:56:49.732Z by OSA. Researched by claude-code using its built-in web search. Time range: last 3 years.
Values marked [uncertain] could not be verified from a source the agent opened; they are repeated under *Open uncertainties*.

## Findings

### Official documentation: Binance Vision (data.binance.vision public data)
*Find the OFFICIAL documentation for "Binance Vision (data.binance.vision public data)": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

Binance Vision is Binance's free, no-login public data distribution for historical market data, consisting of (1) bulk daily/monthly zip files of OHLCV klines and trades served from data.binance.vision, and (2) a market-data-only REST mirror at data-api.binance.vision that requires no API key for public endpoints like /api/v3/klines, /api/v3/exchangeInfo, and /api/v3/trades. Both are documented primarily in the binance/binance-public-data and binance/binance-spot-api-docs GitHub repos (official Binance repos) and mirrored on developers.binance.com. The most important recent change for this build is that SPOT archive timestamps on data.binance.vision switched from milliseconds to microseconds for data from 2025-01-01 onward, while the live REST klines endpoint continues to return milliseconds by default — any ingestion code that assumes one fixed unit across the whole archive will silently misparse post-2025 bars. The data itself is licensed CC BY-NC-SA 4.0 for non-commercial research/backtesting use only, which fits this build's research-only scope but must be recorded as such (not 'fully open') in the fiqh register.

**Key findings**
- data.binance.vision bulk files follow the path pattern https://data.binance.vision/data/spot/{daily|monthly}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM-DD or YYYY-MM}.zip, confirmed from the raw binance/binance-public-data README.
- Each archive zip has a companion .CHECKSUM file for SHA256 verification (sha256sum -c / shasum -a 256 -c), confirmed from the same README.
- Supported kline intervals listed in the public-data repo: 1s, 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1mo (archives) / 1M (REST).
- New daily archive files become available the next UTC day; new monthly files become available on the first Monday of the following month, per the official README.
- data-api.binance.vision exposes market-data-only REST endpoints including /api/v3/klines, /api/v3/uiKlines, /api/v3/trades, /api/v3/aggTrades, /api/v3/exchangeInfo, /api/v3/ticker, /api/v3/ticker/24hr, /api/v3/ticker/price, /api/v3/ticker/bookTicker, /api/v3/avgPrice, /api/v3/depth, /api/v3/ping, /api/v3/time, per binance/binance-spot-api-docs faqs/market_data_only.md.
- The market_data_only.md FAQ states explicitly these data-api.binance.vision URLs 'do not require any authentication (i.e. the API key is not necessary)'.
- GET /api/v3/klines: weight 2, mandatory params symbol (STRING) and interval (ENUM); optional startTime, endTime (LONG), timeZone (STRING, default 0/UTC, range -12:00 to +14:00), limit (INT, default 500, max 1000). Confirmed from the raw binance-spot-api-docs/rest-api.md.
- Klines response array field order: open time, open, high, low, close, volume, close time, quote asset volume, number of trades, taker buy base volume, taker buy quote volume, and an unused/ignored field — confirmed from the same raw rest-api.md.
- Breaking change, effective 2025-01-01: SPOT archive timestamps on data.binance.vision switched from milliseconds to microseconds going forward (futures archives remain in milliseconds); live REST klines responses are unaffected and still return milliseconds by default. This is stated verbatim in the official README ('The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds') and corroborated by a public GitHub PR (ml4t/data#162) describing exactly this ingestion bug.
- The dataset licence is CC BY-NC-SA 4.0 per TERMS_AND_CONDITIONS.md (fetched both via the GitHub blob view and the raw file directly, with consistent wording), permitting academic research, non-monetized education, and personal/research backtesting, but explicitly prohibiting live proprietary trading execution, automated commercial order generation, resale/licensing of the data, or embedding it in paid products; commercial use requires a separate written enterprise agreement with Binance.

**Recommendations**
- Ingest bulk history via data.binance.vision daily/monthly zip archives for backfill, and use data-api.binance.vision GET /api/v3/klines only for small gap-fills/validation, since both require no API key and satisfy the 'no authenticated call' constraint.
- Detect and normalize the millisecond-vs-microsecond timestamp boundary explicitly (e.g. by checking magnitude/digit-count of the open-time value, with the 2025-01-01 archive cutover as a hint, not a hard-coded branch date) rather than assuming a fixed unit for all rows, since misparsing silently shifts bars tens of thousands of years or drops them during date filtering.
- Always verify downloaded archive zips against their .CHECKSUM file before writing rows into the candles table, to catch corrupted/partial downloads rather than silently ingesting bad data.
- Record the data as CC BY-NC-SA 4.0, non-commercial research/backtesting use in the fiqh register — not as unconditionally 'open' data — since the build's own use (research/backtest only, no live trading) is within the licence but must be documented as such per the fiqh register requirement to record real licence terms rather than assuming openness.
- When checking per-symbol availability for the 14-token universe, use /api/v3/exchangeInfo (or absence of the symbol's directory on data.binance.vision) to determine listing status and date range, and treat an absent symbol/zero daily files as the loud-failure/explicit-report case required by the acceptance criteria rather than skipping it.
- Respect the documented limit=1000 cap on the REST klines endpoint when doing any REST-based gap-fill, pagination via startTime/endTime rather than assuming unlimited rows per call.

**current version:** No formal version number is published; the binance-public-data and binance-spot-api-docs repos are rolling/unversioned on the master branch, with the SPOT archive timestamp format (milliseconds pre-2025-01-01, microseconds from 2025-01-01 onward) being the only dated breaking change identified in the research window.

**api surface**
- https://data.binance.vision/data/spot/daily/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM-DD}.zip (+ .CHECKSUM)
- https://data.binance.vision/data/spot/monthly/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM}.zip (+ .CHECKSUM)
- GET https://data-api.binance.vision/api/v3/klines?symbol=&interval=&startTime=&endTime=&limit= (no auth, weight 2, max limit 1000)
- GET https://data-api.binance.vision/api/v3/exchangeInfo?symbol= (symbol/listing-status check, no auth)

**pitfalls**
- SPOT archive timestamps on data.binance.vision shift from milliseconds to microseconds starting with data dated 2025-01-01 onward; futures archives remain in milliseconds, and live REST klines remain in milliseconds by default — a uniform-unit assumption will corrupt bar dates.
- The data-api.binance.vision REST klines endpoint caps limit at 1000 rows per call, requiring pagination via startTime/endTime for ranges longer than the interval*1000 window.
- New daily archive files are only published the next UTC day and monthly files only on the first Monday of the following month, so always requesting 'today' will appear to return missing/incomplete data rather than an error.
- The CC BY-NC-SA 4.0 licence explicitly forbids commercial use, resale, or embedding in paid trading products without a separate enterprise agreement with Binance — relevant to the fiqh register's 'public or licensed for this use' requirement.
- A specific dev.binance.vision forum thread referencing timestamp-format inconsistency could not be opened directly (404 at fetch time) and is only corroborated indirectly via the README and a third-party GitHub PR, not read first-hand on the forum itself.

*As of: 2026-11-26 (binance-public-data and binance-spot-api-docs repos as fetched on master branch on this date; timestamp-unit change documented as effective 2025-01-01)*

**Sources**
- [binance/binance-public-data README.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md) (official-docs) -- "The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds."
- [binance/binance-public-data TERMS_AND_CONDITIONS.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/TERMS_AND_CONDITIONS.md) (official-docs) -- "Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International Public License (CC BY-NC-SA 4.0) ... Permitted non-commercial uses are limited to academic research, non-monetized open educational projects"
- [binance-spot-api-docs/faqs/market_data_only.md](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) (official-docs) -- "These URLs do not require any authentication (i.e. The API key is not necessary)"
- [binance-spot-api-docs/rest-api.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "Path: /api/v3/klines, HTTP Method: GET, Weight: 2 ... limit INT NO Default: 500; Maximum: 1000"
- [ml4t/data PR #162: Keep Binance spot bars after the 2025 archive timestamp change](https://github.com/ml4t/data/pull/162) (repo) -- "The synchronous and asynchronous public fetch paths interpreted those values as milliseconds, so filtering to the requested dates silently discarded valid bars."


### Official documentation: Binance Spot API (data-api.binance.vision / api/v3/klines, exchangeInfo)
*Find the OFFICIAL documentation for "Binance Spot API (data-api.binance.vision / api/v3/klines, exchangeInfo)": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

The official Binance Spot API documentation lives in the binance/binance-spot-api-docs GitHub repo (mirrored at developers.binance.com), and it confirms that data-api.binance.vision is a dedicated, authentication-free host that only serves endpoints whose security type is NONE — this includes GET /api/v3/klines (candlesticks) and GET /api/v3/exchangeInfo (symbol/trading-rule metadata), exactly the two calls this build needs. The API has no separate semantic version beyond the 'v3' path segment, which has been stable for years. klines returns at most 1000 bars per call (default 500) so full-history backfills must paginate with startTime/endTime, and exchangeInfo can be scoped to one or many symbols to check whether a universe token currently trades on Binance spot. A live call confirms the endpoints are functioning as documented today.

**Key findings**
- data-api.binance.vision hosts only endpoints with security type NONE; per the official FAQ, 'These URLs do not require any authentication (i.e. The API key is not necessary) and serve only public market data' — and User Data Streams are explicitly excluded from this host.
- GET /api/v3/klines has weight 2; required params are symbol and interval; optional params are startTime, endTime, timeZone (default 0/UTC) and limit (default 500, maximum 1000 per the official rest-api.md).
- Supported kline intervals per the docs: 1s, 1m/3m/5m/15m/30m, 1h/2h/4h/6h/8h/12h, 1d/3d, 1w, 1M.
- Each kline row returned is an array: open time, open, high, low, close, volume, close time, quote asset volume, trade count, taker-buy base volume, taker-buy quote volume, and an ignore field — this is the shape the ingestion parser must map onto the frozen bar model.
- GET /api/v3/exchangeInfo has weight 20; optional params symbol, symbols (array), permissions, symbolStatus, and showPermissionSets (default true) — symbol/symbols is enough to confirm whether each of the 14 universe tokens exists as a spot pair and what its current status is.
- A live, unauthenticated GET to https://data-api.binance.vision/api/v3/exchangeInfo?symbol=BTCUSDT on 2026-11-26 returned a normal response with status 'TRADING', confirming the host and these two endpoints are reachable today with no key or account.
- The same live response's rateLimits array shows REQUEST_WEIGHT 6000/minute and RAW_REQUESTS 300,000/5 minutes at the account/IP level — these are the standard Spot API limits that apply to calls made through data-api.binance.vision as well.

**Recommendations**
- Use only GET /api/v3/klines and GET /api/v3/exchangeInfo against https://data-api.binance.vision — never api.binance.com or any endpoint requiring an API key, consistent with the fiqh/no-account constraint.
- Paginate klines backfills using startTime/endTime with limit=1000 per request rather than relying on a larger single-call limit, since 1000 is the documented maximum.
- Call exchangeInfo with the explicit symbols list for the 14 universe tokens (not a full unscoped exchangeInfo pull) to minimize weight usage and get a direct per-token existence/status check.
- Treat exchangeInfo's symbol status as 'does it currently trade' only — it reflects present-day status, not historical listing/delisting dates; date-range availability for a token must come from the historical kline data itself (first/last returned candle), not inferred from exchangeInfo.
- Build in client-side request throttling and backoff for 429/418-style responses, since weight-based limits (6000/min request weight observed live) apply even on the unauthenticated public host.
- Do not assume data-api.binance.vision will serve bulk historical zip archives — that is the separate data.binance.vision file service; this REST host is for point lookups (klines/exchangeInfo), not bulk downloads.

**current version:** Binance Spot REST API v3 (endpoint path /api/v3/...) — no separate semantic version number; this path has been the current stable version for the documented endpoints for several years.

**api surface**
- GET https://data-api.binance.vision/api/v3/klines?symbol=...&interval=...&startTime=...&endTime=...&limit<=1000
- GET https://data-api.binance.vision/api/v3/exchangeInfo?symbol=... or ?symbols=[...]

**pitfalls**
- klines returns at most 1000 bars per call (default 500); historical backfills across years require startTime/endTime pagination, not a single call.
- data-api.binance.vision serves only NONE-security-type endpoints and explicitly excludes User Data Streams — confirms it is structurally impossible to hit an authenticated endpoint through this host, which matches the build's no-account constraint but also means it cannot be used for anything beyond public market data.
- exchangeInfo reflects only current-day symbol status (e.g. TRADING); it does not carry historical listing/delisting date ranges, so symbol-existence checks must be paired with the actual kline history to determine the true available date range per token.
- Weight-based rate limits (observed live: 6000/minute request weight, 300,000/5 minutes raw requests) apply on this public host too; the ingestion client should throttle and handle 429/418 responses rather than assuming the no-auth host is unthrottled.

*As of: 2026-11-26 (live exchangeInfo call) / documentation state as reviewed in the binance/binance-spot-api-docs repo and developers.binance.com mirror in November 2026*

**Sources**
- [binance-spot-api-docs/faqs/market_data_only.md (GitHub)](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) (official-docs) -- "These URLs do not require any authentication (i.e. The API key is not necessary) and serve only public market data."
- [binance-spot-api-docs/rest-api.md (raw, GitHub)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "limit (INT, optional) - Default: 500, maximum: 1000"
- [binance-spot-api-docs/CHANGELOG.md (GitHub)](https://github.com/binance/binance-spot-api-docs/blob/master/CHANGELOG.md) (official-docs) -- "RAW_REQUESTS limit increased to 300,000 per 5 minutes"
- [Live GET /api/v3/exchangeInfo?symbol=BTCUSDT response (data-api.binance.vision)](https://data-api.binance.vision/api/v3/exchangeInfo?symbol=BTCUSDT) (official-docs) -- "Status: "TRADING" ... Raw Requests: 300,000 per 5 minutes"


### Official documentation: Binance spot trading fee schedule
*Find the OFFICIAL documentation for "Binance spot trading fee schedule": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

Binance publishes its spot trading fee schedule on its own account-settings page (binance.com/en/fee/schedule) and in Support/Academy articles, with a live, authenticated API endpoint (Query Commission Rates, USER_DATA, part of the official binance-spot-api-docs repo) for an account's actual rate. For VIP 0 (regular, no-account, no-volume) users the documented default spot rate is 0.100% maker / 0.100% taker, reducible by 25% to 0.075%/0.075% if paid in BNB; VIP tiers scale down from there based on 30-day volume. Because this build makes no authenticated calls and holds no account, it cannot query the live commission-rate endpoint and must hard-code the public VIP0 default (0.001, i.e. 0.10% per side) as the non-zero default taker fee referenced in acceptance criterion 8, rather than the old ~0.6% Coinbase-era default. Binance's own fee-schedule and Academy pages repeatedly refused direct automated fetches during this research (connection reset), so the specific 0.100%/0.075% figures are corroborated here via two independently-opened secondary articles rather than a directly-opened binance.com page; the GitHub-hosted official API docs repo did load and confirms the commission-rate API's existence and authenticated nature.

**Key findings**
- Binance's official commission-rate API is 'Query Commission Rates (USER_DATA)' documented in the binance/binance-spot-api-docs GitHub repo (rest-api.md); it is a signed/authenticated endpoint, not usable without an API key.
- The order-placement endpoint POST /api/v3/order/test exposes an optional computeCommissionRates parameter that returns standardCommissionForOrder (maker/taker) and taxCommissionForOrder plus a discount flag — also authenticated/USER_DATA.
- Base spot API URLs per the official repo: https://api.binance.com plus mirrors api-gcp, api1-api4.binance.com (market-data/kline endpoints live on these hosts, not the fee endpoints).
- Per two independently-read secondary sources (cryptopotato.com, datawallet.com), the documented default spot rate for non-VIP (VIP 0) accounts is 0.100% maker / 0.100% taker, with a 25% BNB-payment discount bringing it to 0.075%/0.075%.
- VIP tiers scale down by 30-day trading volume (and BNB holdings), e.g. VIP1 ~0.090%/0.100%, VIP3 ~0.040%/0.060%, down to roughly 0.011%/0.023% at VIP9 — irrelevant to this build since it uses no account and therefore always sits at VIP0.
- Binance.com and developers.binance.com consistently returned connection resets to the fetch tool during this research session, so the headline 0.100%/0.100% figure could not be confirmed by directly opening Binance's own fee-schedule page in this session.

**Recommendations**
- Hard-code the default per-side taker fee as 0.001 (0.10%), the documented public VIP0 spot taker rate, as the backtest default — do not use the old ~0.6% Coinbase default.
- Do not attempt to call the Query Commission Rates or order/test computeCommissionRates endpoints — both require signed/authenticated requests, which violates the no-API-key constraint; treat the fee value as a static documented constant, not a live-fetched value.
- Keep the fee constant overridable via the existing override mechanism (per acceptance criterion 8) so users who actually hold a Binance account/VIP tier or BNB discount can supply their real rate.
- In code comments/docs, cite the public VIP0 default explicitly as 'Binance-documented spot taker fee, VIP 0, no BNB discount' so the number's provenance is traceable without implying the module calls any authenticated endpoint.
- Record in the fiqh/licence register that the fee-schedule figure itself was sourced from secondary coverage of Binance's own page (due to fetch blocking), not a directly-opened binance.com page in this session — flag for a follow-up manual check against binance.com/en/fee/schedule.

**current version:** VIP 0 spot: 0.100% maker / 0.100% taker (0.075%/0.075% with BNB discount) [uncertain — not confirmed by directly opening a binance.com page in this session; sourced from two independently-opened secondary articles]

**api surface**
- No live fee API call is made by this build (no authenticated calls permitted).
- Reference only: GET Query Commission Rates (USER_DATA, signed) — documented in binance/binance-spot-api-docs rest-api.md, not usable here.
- Reference only: POST /api/v3/order/test with computeCommissionRates=true (signed) — not usable here.
- Hard-coded constant: default per-side taker fee = 0.001 (0.10%), default per-side maker fee not required but same base rate documented, both overridable via the existing fee/slippage override mechanism.

**pitfalls**
- The authoritative live fee-rate endpoints are all USER_DATA/signed — any attempt to query real-time fee tier would require an API key, which this build is forbidden from using; the fee must be a static documented constant.
- VIP tier and BNB-discount rates (as low as ~0.011%/0.023%) are not representative of a no-account public-data pipeline and must not be used as the default.
- Binance.com's own fee-schedule and Academy pages were unreachable (connection reset) to the fetch tool during this research session — teams should independently verify the 0.100%/0.100% figure directly against binance.com/en/fee/schedule before locking it into code/docs long-term.
- Fee schedules are account/region-dependent (e.g., Binance.US has different, sometimes promotional zero-fee rates) — do not conflate binance.us fee pages with binance.com's global spot schedule.

*As of: 2026-11-26 (secondary sources dated 2025-09 and 2026-08-01); official GitHub API docs repo state as fetched 2026-11-26*

**Sources**
- [binance/binance-spot-api-docs — rest-api.md (Spot REST API documentation)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "The following base endpoints are available. Please use whichever works best for your setup: https://api.binance.com, https://api-gcp.binance.com, https://api1.binance.com through https://api4.binance.com ... Query Commission Rates (USER_DATA) ... computeCommissionRates returns standardCommissionForOrder (maker/taker), taxCommissionForOrder, discount"
- [Binance Trading Fees Explained: Spot, Futures, and More (UPDATED 2025)](https://cryptopotato.com/binance-fees/) (article) -- "Binance charges 0.1% per trade for both makers and takers ... Binance automatically gives a 25% discount if you use BNB"
- [Binance VIP Levels Explained: Requirements, Fees & Benefits](https://www.datawallet.com/crypto/binance-vip-levels-explained) (article) -- "Base users pay 0.100% on both sides ... Paying fees from a BNB balance takes 25% off spot and margin rates, bringing the VIP 9 maker fee to 0.00825%."


### Official documentation: Binance public-data terms of use / licence
*Find the OFFICIAL documentation for "Binance public-data terms of use / licence": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

Binance's free, no-key, no-account public data for Mizan comes from two related but distinct official surfaces: (1) data.binance.vision, which serves bulk archive files (daily/monthly ZIP+CSV klines, aggTrades, trades) governed by the 'Binance Vision Dataset Terms' v1.0 (CC BY-NC-SA 4.0), and (2) data-api.binance.vision, a documented unauthenticated REST mirror of the standard Spot API (exchangeInfo, klines, time, ping, etc.) described in Binance's official 'Market Data Only' FAQ. The Vision Dataset Terms explicitly permit 'algorithmic historical backtesting for purely personal non-production research' and non-commercial open-source data science work, which matches Mizan's locked invariants (research/backtest only, no live orders, no real money, no account). The exact licence basis for the REST mirror (data-api.binance.vision) versus the bulk-archive Vision Dataset Terms is debated even in Binance's own public GitHub issue tracker and could not be fully confirmed by reading Binance's primary Terms of Use page directly (fetch failed), so that specific point should be recorded as unverified in the fiqh register rather than assumed identical to the archive licence.

**Key findings**
- Official licence doc: 'BINANCE VISION DATASET TERMS', Version 1.0, Last Updated 2026-08-26, hosted at https://data.binance.vision/Binance_Vision-Terms_of_Use.pdf and mirrored in the official repo at TERMS_AND_CONDITIONS.md.
- Licence is CC BY-NC-SA 4.0 (Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International) for the bulk 'Datasets' served from data.binance.vision.
- Permitted non-commercial uses explicitly listed: academic research, non-monetized open educational projects, 'algorithmic historical backtesting for purely personal non-production research', and non-commercial open-source data science evaluations — directly matches Mizan's declared use.
- Prohibited uses explicitly listed: live proprietary trading execution, automated commercial order generation, signal distribution, commercial exploitation/resale, integration into paid/commercial products, use of Binance branding to market commercial apps. None of these apply to Mizan since it is research/backtest-only with no live orders.
- Commercial use requires a separate written enterprise data licence negotiated directly with Binance; the terms do not state how to request one, and multiple open community issues (e.g. #478, #508, #514 on binance/binance-public-data) show users unable to get a clear process — not relevant to Mizan's non-commercial use but worth noting as a dead end if scope ever changes.
- data.binance.vision bulk archive URL pattern: https://data.binance.vision/data/spot/{daily|monthly}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{DATE}.zip, each accompanied by a .CHECKSUM (SHA-256) file for integrity verification.
- Supported kline intervals per the official repo README: 1s, 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 8h, 12h, 1d, 3d, 1w, 1mo.
- Spot kline CSV data is sourced from the same schema as /api/v3/klines; daily files are published the following day, monthly files on the first Monday of the following month.
- The official repo notes a breaking timestamp-unit change: 'The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds' (previously milliseconds) — a real breaking change inside the research window that must be normalized when parsing CSV rows across different months/years.
- data-api.binance.vision is documented in Binance's official Spot API docs (binance-spot-api-docs repo, 'Market Data Only' FAQ) as a base URL serving only NONE-security-type (public, unauthenticated) endpoints: GET /api/v3/ping, /api/v3/time, /api/v3/exchangeInfo, /api/v3/depth, /api/v3/trades, /api/v3/aggTrades, /api/v3/klines, /api/v3/uiKlines, /api/v3/avgPrice, /api/v3/ticker, /api/v3/ticker/24hr, /api/v3/ticker/price, /api/v3/ticker/bookTicker — no API key or account needed for any of these.
- A maintainer comment on GitHub issue #502 (binance/binance-public-data) asserts data-api.binance.vision 'is not a live Binance endpoint' and that any automated retrieval of Datasets, including via API, is subject to the Vision Dataset Terms and the Terms of Use — this appears to conflict with the officially documented Spot-API FAQ page that explicitly lists data-api.binance.vision as a supported market-data-only base URL; the discrepancy could not be resolved by directly reading Binance's main Terms of Use (fetch blocked/reset) [uncertain].
- Known data-quality gotcha in the research window: monthly SPOT kline archives were reported to disagree with daily archives and the live API for specific historical dates (2020-12-21 and 2021-09-29), per issue #475 — supports the acceptance criterion requiring loud, explicit handling of missing/partial data rather than silent gap-filling.
- The binance-public-data GitHub repository's own tooling/scripts are MIT-licensed; this MIT licence covers the download scripts only, not the Datasets themselves, which remain under the separate CC BY-NC-SA 4.0 Vision Dataset Terms.

**Recommendations**
- Record in the fiqh register that bulk klines pulled from data.binance.vision are licensed under CC BY-NC-SA 4.0 via the Binance Vision Dataset Terms v1.0 (dated 2026-08-26), and that this licence's own text explicitly names 'algorithmic historical backtesting for purely personal non-production research' as a permitted use — cite the terms file directly, not a summary.
- Record the licence basis for data-api.binance.vision REST calls (used for exchangeInfo/symbol-existence checks) as unverified/unconfirmed rather than assuming it is covered by the same CC BY-NC-SA terms as the bulk archives, since Binance's own community channel shows disagreement on this point and the primary Terms of Use page could not be opened directly.
- Use only the documented, unauthenticated endpoints: bulk ZIP+CSV download with .CHECKSUM verification for historical backfill, and GET /api/v3/exchangeInfo + GET /api/v3/klines + GET /api/v3/time/ping on data-api.binance.vision for symbol-existence checks, recent-data verification, and health checks. Never call signed/authenticated endpoints and never attach an API key.
- Normalize kline timestamps at ingestion: treat pre-2025-01-01 archives as millisecond timestamps and 2025-01-01-onward archives as microsecond timestamps per the official repo note, converting both into the frozen bar model's single canonical unit.
- Verify every downloaded archive against its accompanying .CHECKSUM (SHA-256) file before parsing, to catch the kind of daily/monthly data mismatches documented in issue #475, and fail loudly rather than silently accepting corrupted or mismatched data.
- Do not pursue or reference Binance's commercial/enterprise data licence path — it is explicitly unavailable through the normal community channel and irrelevant to Mizan's non-commercial research/backtest scope.
- When writing the fiqh register entry, attribute Binance by name as required by the CC BY-NC-SA 4.0 attribution clause if any derivative output is ever shared, even though Mizan's current scope (local research sandbox) does not trigger redistribution obligations.

**current version:** Binance Vision Dataset Terms v1.0 (Last Updated: 2026-08-26); binance-public-data tooling repo is unversioned/MIT-licensed with no separate version tag

**api surface**
- https://data.binance.vision/data/spot/daily/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{DATE}.zip (+ .CHECKSUM)
- https://data.binance.vision/data/spot/monthly/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM}.zip (+ .CHECKSUM)
- GET https://data-api.binance.vision/api/v3/exchangeInfo (symbol existence/status check, no key)
- GET https://data-api.binance.vision/api/v3/klines (gap-fill/verification against archive data, no key)
- GET https://data-api.binance.vision/api/v3/time and /api/v3/ping (connectivity/health check, no key)

**pitfalls**
- SPOT data archive timestamp unit changes from milliseconds to microseconds for data dated 2025-01-01 onward — must be normalized per-row at parse time, not assumed constant across the dataset.
- Monthly and daily SPOT kline archives have been reported to disagree with each other and with the live API for at least two historical dates (2020-12-21, 2021-09-29) — treat archive data as needing checksum + sanity verification, not blind trust.
- No clear, documented path exists to obtain Binance's commercial/enterprise data licence (community issues #478, #508, #514 show open, unanswered requests) — irrelevant to Mizan's non-commercial scope but a dead end if scope ever expands.
- Whether data-api.binance.vision REST calls fall under the same CC BY-NC-SA 4.0 Vision Dataset Terms as bulk archive downloads, or under Binance's separate general API Terms of Use, is disputed even inside Binance's own public issue tracker and could not be resolved by directly reading Binance's primary Terms of Use page (connection was reset on fetch) [uncertain].
- Rate limiting on data-api.binance.vision is commonly described as IP-based rather than key-based in secondary sources, but this could not be confirmed by directly opening an official rate-limit table [uncertain]; build retry/backoff handling defensively regardless.

*As of: 2026-11-26 (Binance Vision Dataset Terms v1.0, last updated 2026-08-26; binance-spot-api-docs 'Market Data Only' FAQ and binance-public-data repo README as viewed on 2026-11-26)*

**Sources**
- [binance-public-data/TERMS_AND_CONDITIONS.md at master](https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md) (official-docs) -- "Datasets are provided to you under the Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International... algorithmic historical backtesting for purely personal non-production research... Commercial licensing is strictly excluded under this agreement; any commercial utilization requires a separate, written enterprise data license agreement executed with Binance."
- [GitHub - binance/binance-public-data: Details on how to get Binance public data](https://github.com/binance/binance-public-data) (official-docs) -- "Klines/candlesticks (from /api/v3/klines)... The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds. Each download includes a .CHECKSUM file for SHA-256 verification."
- [binance-spot-api-docs/faqs/market_data_only.md at master](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) (official-docs) -- "These URLs do not require any authentication (i.e. The API key is not necessary) and serve only public market data... data-api.binance.vision."
- [Licence scope of Binance Vision Dataset Terms v1.0 for pre-v1.0 downloads and data-api.binance.vision · Issue #502](https://github.com/binance/binance-public-data/issues/502) (forum) -- "data-api.binance.vision is not a live Binance endpoint... Any access to or use of the Datasets - including automated retrieval via API - is subject to the Vision Dataset Terms and the Terms of Use."
- [Monthly SPOT kline archives disagree with daily archives and API for 2020-12-21 and 2021-09-29 · Issue #475](https://github.com/binance/binance-public-data/issues/475) (forum) -- "Monthly SPOT kline archives disagree with daily archives and the API for 2020-12-21 and 2021-09-29"


### Official documentation: httpx (MockTransport)
*Find the OFFICIAL documentation for "httpx (MockTransport)": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

httpx's official docs (python-httpx.org/advanced/transports/) describe `httpx.MockTransport` as a transport that accepts a handler function mapping an `httpx.Request` to a pre-built `httpx.Response`, which is passed to `httpx.Client(transport=...)` (or `AsyncClient`) to fully bypass the network. This is exactly the mechanism the build needs to fake `data.binance.vision` / `data-api.binance.vision` responses (including zip bytes for kline CSVs) with no real sockets opened. Current stable httpx is 0.29.0; MockTransport itself has been stable public API since 0.17.0 (Feb 2021) with no breaking changes to its own signature in the research window, though surrounding transport/SSL/arg deprecations in 0.20–0.28 are worth knowing about. The docs explicitly point to third-party libs (RESPX, pytest-httpx) as richer alternatives, but MockTransport alone is sufficient and dependency-free for this build's offline test requirement.

**Key findings**
- Official docs: 'The httpx.MockTransport class accepts a handler function, which can be used to map requests onto pre-determined responses.' (python-httpx.org/advanced/transports/)
- Usage pattern per docs: `def handler(request): return httpx.Response(200, json={...})`; `transport = httpx.MockTransport(handler)`; `client = httpx.Client(transport=transport)`.
- Per the project CHANGELOG (raw.githubusercontent.com/encode/httpx/master/CHANGELOG.md), httpx.MockTransport was first introduced in release 0.17.0 (2021-02-28) — outside but adjacent to the 3-year window — described as letting users 'mock out a transport using pre-determined responses.'
- The transport interface itself was reworked in 0.20.0 (2021-10-13, request/response-object based) and formalized with `httpx.BaseTransport` / `httpx.AsyncBaseTransport` in 0.21.0 (2021-11-15); MockTransport's own call signature was not broken by these changes per the changelog text reviewed.
- 0.27.0 (2024-02-21) deprecated the `app=...` client shortcut in favor of explicit `transport=httpx.WSGITransport()/ASGITransport()` — not MockTransport, but relevant if the build's fixtures ever used the old `app=` shorthand.
- 0.28.0 (2024-11-28) removed the deprecated `app` argument entirely and changed SSL `verify`/`cert` argument handling; 0.29.0 raised the minimum Python to 3.10 and exposed `FunctionAuth` — none of these affect MockTransport's handler-based API per the sources reviewed.
- Current stable release confirmed independently via PyPI and GitHub releases/changelog as httpx 0.29.0 [uncertain: exact release date coincides with today's date, could not cross-verify against a third independent dated source].
- Official docs explicitly steer users toward RESPX or pytest-httpx for 'more sophisticated testing scenarios,' implying MockTransport is intended as the lightweight, dependency-free primitive — matching this build's 'no extra network-mocking dependency' posture.
- No dedicated official page found at python-httpx.org specifically titled 'mocking' in the current doc tree; MockTransport is documented under the general 'Transports' advanced-usage page, not a standalone 'testing' guide.

**Recommendations**
- Use `httpx.MockTransport(handler)` passed via `transport=` to `httpx.Client(...)` (and the equivalent for `httpx.AsyncClient(...)` if any async calls are made) to serve canned responses for both `data.binance.vision` and `data-api.binance.vision` endpoints in tests — no real network I/O occurs.
- For the bulk-kline download tests, have the mock handler return an in-memory zip (bytes) as the response body (`httpx.Response(200, content=zip_bytes)`), matching acceptance criterion 12's requirement for an in-memory zip of kline CSV rows.
- Route the handler on `request.url.path` / `request.url.host` to differentiate klines REST calls (data-api) from bulk-archive downloads (data.vision) within a single MockTransport instance.
- Do not use the deprecated `app=` client shortcut anywhere in the codebase or tests — use explicit `transport=` with MockTransport, consistent with the 0.27+/0.28+ deprecation and removal.
- Pin or allow httpx >=0.21 at minimum (for stable `BaseTransport`/`MockTransport` semantics); no need to pin to 0.29.0 specifically, but avoid pre-0.17.0 versions where MockTransport doesn't exist.
- Do not add RESPX or pytest-httpx as new dependencies unless already present — plain MockTransport satisfies the 'no network access in tests' acceptance criterion without extra third-party surface.

**current version:** 0.29.0

**api surface**
- httpx.MockTransport(handler) — handler: Callable[[httpx.Request], httpx.Response]
- httpx.Client(transport=mock_transport) / httpx.AsyncClient(transport=mock_transport)
- httpx.Response(status_code, json=..., content=..., headers=...) constructed inside the handler to simulate Binance REST/zip responses
- request.url.host / request.url.path / request.url.params inspected inside the handler to branch between data.binance.vision and data-api.binance.vision fixtures

**pitfalls**
- The `app=...` Client/AsyncClient shortcut (sometimes used for mocking ASGI/WSGI apps) was deprecated in 0.27.0 (2024-02-21) and removed in 0.28.0 (2024-11-28) — must use explicit `transport=` instead, which is already the MockTransport pattern.
- 0.28.0 also deprecated string-based `verify=` and the `cert=` argument in favor of an `ssl_context=`-based config — irrelevant to MockTransport itself but could break unrelated client construction code if copied from older examples.
- 0.29.0 raises the minimum supported Python version to 3.10 — ensure the build's Python version meets this if pinning to latest httpx.
- Official docs explicitly note MockTransport is the 'basic' option and defer richer features (route matching, call assertions) to third-party RESPX/pytest-httpx — don't expect built-in request-matching/assert helpers from MockTransport alone; branching logic must be hand-written in the handler.
- [uncertain] Could not find a dedicated, separately-titled 'mocking' or 'testing' page on python-httpx.org in the current doc tree distinct from the general 'Transports' page — docs structure may have been reorganized at some point in the research window without an accessible changelog entry confirming the exact date.

*As of: 2026-11-26 (per fetched pages); MockTransport API itself documented as stable since httpx 0.17.0 (2021-02-28)*

**Sources**
- [HTTPX — Transports (official docs)](https://www.python-httpx.org/advanced/transports/) (official-docs) -- "The httpx.MockTransport class accepts a handler function, which can be used to map requests onto pre-determined responses."
- [httpx · PyPI](https://pypi.org/project/httpx/) (official-docs) -- "The next generation HTTP client. ... pip install httpx"
- [Release Version 0.29.0 · encode/httpx · GitHub](https://github.com/encode/httpx/releases) (official-docs) -- "0.29.0 ... Minimum supported Python is now 3.10"
- [httpx CHANGELOG.md (encode/httpx, master branch)](https://raw.githubusercontent.com/encode/httpx/master/CHANGELOG.md) (official-docs) -- "0.17.0 (28th February, 2021) ... Mock out a transport using pre-determined responses with httpx.MockTransport()."
- [HTTPX — Compatibility with `requests`](https://www.python-httpx.org/compatibility/) (official-docs) -- "HTTPX ... mounts argument for HTTP proxying and transport routing...allows you to configure more than just the proxy route"
- [HTTPX — Async Support](https://www.python-httpx.org/async/) (official-docs) -- "The only transport-related content mentions httpx.AsyncHTTPTransport for explicit transport instances in production code."


### Official documentation: DuckDB (Python API)
*Find the OFFICIAL documentation for "DuckDB (Python API)": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

The official DuckDB Python documentation (duckdb.org/docs/2.0/) covers the current stable release, DuckDB 2.0.1 (LTS), released 2026-10-21 and supported through at least October 2027. It is installed via `pip install duckdb` (requires Python >=3.11) and exposes a DB-API-style connection (`duckdb.connect(database, read_only, config)`), `execute()`/`executemany()` with `?`, `$1`, or `$name` parameter styles, `fetchall()`/`df()` for reads, a context-managed `Appender` for efficient bulk row inserts, and native `INSERT ... ON CONFLICT` / `INSERT OR REPLACE` upsert support that requires a PRIMARY KEY or UNIQUE constraint — directly usable for this build's candle-table upsert and persistent-file cache needs. Key things to watch: the 2.0 storage format is forward-only (older DuckDB can't read 2.0 files), `fetchone()` was removed from the lazy Relation API in 2.0, and DuckDB enforces a single-writer-process model for a given database file (fine for this build's single-process ingestion pipeline).

**Key findings**
- Current stable: DuckDB 2.0.1 (LTS), released 2026-10-21 (PyPI shows 2.0.1 dated 2026-11-20); LTS supported through at least October 2027.
- Install: `pip install duckdb` (or `pip install --upgrade duckdb`); PyPI package requires Python >=3.11.0 (3.11–3.15 classifiers listed); free-threaded CPython builds are not supported.
- `duckdb.connect(database, read_only=False, config={...})` opens a persistent file-backed connection; using `':memory:'` gives an in-memory DB. Data written to a persistent connection is reloadable by reconnecting to the same file.
- DB-API surface: `execute()`, `executemany()`, `fetchall()`, `fetchone()`, `fetchmany(size)`, `df()`; parameter placeholders support `?` (positional list), `$1`/`$2` (positional reusable), and `$name` (dict-based named params).
- Bulk/table creation: `CREATE TABLE ... AS SELECT * FROM <registered_df_or_relation>`, plus `duckdb.register()` to expose a pandas/Polars/Arrow object under a SQL name for querying or INSERT-ing into existing tables.
- Appender API: `with duckdb.appender('table_name') as appender: appender.append_row(...)` is the documented efficient bulk-insert pattern (context manager auto-commits).
- Upsert: `INSERT ... ON CONFLICT (...) DO UPDATE SET ... = EXCLUDED....` or shorthand `INSERT OR REPLACE INTO` / `INSERT OR IGNORE INTO`; ON CONFLICT requires a PRIMARY KEY or UNIQUE constraint on the target table.
- CSV/Parquet ingestion helpers: `duckdb.read_csv()`, `read_parquet()`, `read_json()`, and direct SQL-from-file (`SELECT * FROM 'file.csv'`) — relevant for reading cached/extracted kline CSVs before loading into DuckDB.
- Concurrency model: a DuckDB database file supports exactly one writer process at a time (that process may use multiple threads via `con.cursor()` for separate cursors/transactions); multi-process concurrent read-write is not supported in standard single-file mode (new 2.0 server/'Quack protocol' or DuckLake+Postgres are the documented workarounds, neither relevant to this build's single-process pipeline).
- Breaking change (2.0): `fetchone()` was removed from the Relation API because relations are lazy and re-execute on each access; `fetchone()` remains available on the cursor/DB-API `execute()` result, so do not call `.fetchone()` directly on a `con.sql(...)` relation object.
- Breaking change (2.0): storage file format changed — DuckDB <2.0 cannot open database files written by 2.0 (2.0 can still read/write older-format files), a one-way compatibility pitfall if the dev machine or CI ever pins an older duckdb package.
- Breaking change (2.0): integer division/modulo by zero now raises an error instead of returning NULL; build requires C++17 (up from C++11) in source builds; osx_amd64 (Intel macOS) support is being phased out starting 2.1.
- Multi-threaded Python use: each thread must get its own cursor via `con.cursor()`; reusing one connection object across threads concurrently raises `ResourceInUseException`.

**Recommendations**
- Pin/verify the ingestion environment uses Python >=3.11, since duckdb 2.0.1 on PyPI will not install/import on older interpreters.
- Use parameterized `execute()` (with `?` or `$name` placeholders) for all writes to avoid SQL injection and to match the existing candle-table schema/upsert pattern; use `INSERT ... ON CONFLICT (symbol, open_time) DO UPDATE SET ...` for idempotent candle upserts, which requires a PRIMARY KEY/UNIQUE constraint on those columns.
- For bulk-loading parsed kline rows (from the in-memory CSV/zip fixtures and in real runs), prefer the Appender API or a `CREATE TABLE ... AS SELECT * FROM <registered arrow/pandas object>` pattern over row-by-row `execute()` loops for performance.
- Do not call `.fetchone()` on a lazy `con.sql(...)` Relation object (removed in 2.0); use `con.execute(...).fetchone()` (cursor path) or materialize with `.fetchall()`/`.df()` instead.
- Keep ingestion as a single writer process (as this build already does — one CLI/pipeline process per run); don't attempt concurrent multi-process writes to the same DuckDB candles file, since that isn't supported outside DuckDB's new server/Quack-protocol mode.
- If the raw cache or candles DB file needs to be portable/opened by an older DuckDB version elsewhere, be aware the 2.0 storage format is one-way incompatible with pre-2.0 DuckDB — confirm the dev machine and any CI share the same DuckDB major version.

**current version:** 2.0.1 (LTS)

**api surface**
- duckdb.connect(database, read_only=False, config={...})
- con.execute(sql, parameters) / con.executemany(sql, seq_of_parameters)
- con.fetchall() / con.fetchone() / con.fetchmany(size) / con.df()
- con.sql(query) — lazy Relation API (no fetchone(); re-executes per use)
- con.register(name, df_or_arrow_or_relation) for querying in-memory objects
- duckdb.appender(table_name) context manager with append_row(...)
- CREATE TABLE ... AS SELECT * FROM <registered object/relation>
- INSERT INTO table (...) VALUES (...) ON CONFLICT (...) DO UPDATE SET col = EXCLUDED.col
- INSERT OR REPLACE INTO / INSERT OR IGNORE INTO (upsert shorthand)
- con.cursor() for per-thread connections/transactions
- duckdb.read_csv(path) / read_parquet(path) / read_json(path) and SQL-from-file (SELECT * FROM 'file.csv')

**pitfalls**
- duckdb 2.0.1 requires Python >=3.11; older interpreters cannot install/import it.
- 2.0 storage format is forward-only compatible: pre-2.0 DuckDB builds cannot open files written by 2.0 (2.0 can still read/write older files).
- fetchone() was removed from the lazy Relation API in 2.0 (con.sql(...).fetchone() no longer works); use the cursor/execute() path instead.
- Integer division/modulo by zero now raises an error instead of returning NULL (behavior change from pre-2.0).
- A single DuckDB database file supports only one writer process at a time; concurrent multi-process writes to the same file are not supported without the new server/Quack-protocol mode.
- Single-arrow lambda syntax (x -> x+1) is disabled by default in 2.0 SQL; not directly relevant to Python client code but relevant if any SQL in the pipeline used that syntax.
- Reusing a single connection object across multiple Python threads concurrently raises ResourceInUseException; each thread needs its own cursor().

*As of: DuckDB 2.0.1 (LTS), released 2026-10-21; PyPI metadata checked 2026-11-20; docs pages fetched under the /docs/2.0/ path*

**Sources**
- [DuckDB Python Client Overview](https://duckdb.org/docs/2.0/clients/python/overview.html) (official-docs) -- "DuckDB requires Python 3.11 or newer. Free-threaded builds of CPython are not supported."
- [DuckDB Installation](https://duckdb.org/docs/2.0/installation.html) (official-docs) -- "latest long-term support release is 2.0.1 (LTS)"
- [DuckDB SQL INSERT statement](https://duckdb.org/docs/2.0/sql/statements/insert.html) (official-docs) -- "an ON CONFLICT clause can be used to perform a certain action on conflicts that arise from UNIQUE or PRIMARY KEY constraints"
- [Announcing DuckDB 2.0.0 LTS "Cinnamon Teal"](https://duckdb.org/2026/10/21/announcing-duckdb-200) (official-docs) -- "DuckDB versions before 2.0 cannot read database files created by DuckDB 2.0"
- [DuckDB Concurrency](https://duckdb.org/docs/2.0/connect/concurrency.html) (official-docs) -- "one process can both read and write to the database ... multiple writer threads [supported only] within that single writer process"
- [DuckDB Python DB API](https://duckdb.org/docs/2.0/clients/python/dbapi.html) (official-docs) -- "Give each thread its own cursor ... use the cursor() method to open additional connections with separate transactions and session settings."
- [Data Ingestion into DuckDB from Python](https://duckdb.org/docs/2.0/clients/python/data_ingestion.html) (official-docs) -- "with duckdb.appender("people") as appender: appender.append_row(1, "Mark")"
- [duckdb · PyPI](https://pypi.org/project/duckdb/) (official-docs) -- "Latest Version: 2.0.1 ... Supported Python Versions: Python >=3.11.0"


### Official documentation: Pydantic
*Find the OFFICIAL documentation for "Pydantic": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

Pydantic's official documentation (now served at pydantic.dev/docs/validation/latest/, with docs.pydantic.dev/latest/ redirecting there) covers Pydantic V2, currently at patch release v2.14.4 (Nov 19, 2026). Install via `pip install pydantic`. For this build's requirement of 'frozen Pydantic models', the supported API is `model_config = ConfigDict(frozen=True)` on a `BaseModel` subclass, which blocks attribute mutation after construction and auto-generates `__hash__` (making instances hashable if all fields are hashable) -- but Python does not truly enforce immutability and nested mutable containers (lists/dicts) can still be mutated in place. The core serialization/validation surface the build will use is `BaseModel`, `ConfigDict`, `model_validate()`, `model_dump()`/`model_dump_json()`, `Field`, `field_validator`, and `model_validator`. The dominant breaking-change event in the last 3 years is the V1-to-V2 migration (Config class to model_config, dict()/json()/parse_obj() renamed, validator/root_validator deprecated in favor of field_validator/model_validator, allow_mutation inverted to frozen), with smaller behavioral tightenings continuing through 2026 (Python version support drops, Decimal/multiple_of strictness, alias+extra='forbid' interaction).

**Key findings**
- Current stable Pydantic release is v2.14.4, released November 19, 2026 (jiter upgrade to v0.19.0 to fix a memory issue), per GitHub releases.
- A final Pydantic v1 security-patch release, v1.10.27, was also published October 29, 2026, confirming v1 is legacy-maintenance-only and v2 is the current line.
- Official docs state installation is simply `pip install pydantic`.
- Immutability: 'Models can be configured to be immutable via model_config["frozen"] = True. When this is set, attempting to change the values of instance attributes will raise errors' -- but 'In Python, immutability is not enforced.'
- ConfigDict.frozen reference: default is False; setting frozen=True makes the model 'faux-immutable' and causes Pydantic to auto-generate a `__hash__()` method, making instances 'potentially hashable if all the attributes are hashable.'
- Validation/serialization API: model_validate() validates from dicts or model instances; model_dump() returns a dict of the model's fields and values; model_dump_json() is the JSON equivalent (per migration guide, replacing V1's parse_obj()/dict()/json()).
- V1->V2 migration guide breaking changes include: Config class -> model_config dict/ConfigDict; dict()->model_dump(); json()->model_dump_json(); parse_obj()->model_validate(); construct()->model_construct(); @validator deprecated for @field_validator; @root_validator replaced by @model_validator; allow_mutation -> frozen (inverted logic); orm_mode -> from_attributes; allow_population_by_field_name -> populate_by_name; Constrained* classes removed in favor of Annotated[type, Field(...)]; BaseSettings moved to the separate pydantic-settings package; TypeError in validators no longer auto-converts to ValidationError.
- Recent-version (2023-2026) changelog items relevant going forward: v2.14.0 dropped Python 3.9 support and added Python 3.15 support, and added 'do not mutate model_config attribute' guidance; v2.14.1 made Decimal validation strictly enforce max_digits whole-digit limits; v2.14.2 changed JSON validation so keys matching only an unused alias are now treated as extra data (not silently dropped) when alias_generator + extra='forbid' are combined; v2.11.0b1 removed Python 3.8 support and deprecated instance-level access to model_fields/model_computed_fields.

**Recommendations**
- Pin a recent Pydantic v2.x release (e.g. compatible with 2.14.x) and use the V2-only API throughout; do not use any deprecated V1 names (Config class, @validator, @root_validator, .dict(), .json(), .parse_obj()).
- For the build's frozen bar model, use `model_config = ConfigDict(frozen=True)` on each BaseModel that must be immutable (candle/bar records), and rely on the auto-generated __hash__ only where every field is itself hashable (avoid list/dict-typed fields on frozen models, or they will still be mutable in place despite frozen=True).
- Use model_validate()/model_dump() (and model_dump_json() where JSON output is needed) rather than any V1-era method names, consistent with the current official API.
- If the fee/slippage override mechanism or date-range fields use Decimal or constrained numeric types, verify against the 2.14.1 Decimal max_digits strictness change and the 'multiple_of must be positive' constraint change, since these could newly reject previously-accepted values.
- Check the project's actual Python runtime version against Pydantic's dropped-support list (3.8 removed as of 2.11.0b1; 3.9 removed as of 2.14.0) before upgrading Pydantic, to avoid an incompatible combination.

**current version:** 2.14.4 (Pydantic V2 line; released 2026-11-19)

**api surface**
- class X(BaseModel) with model_config = ConfigDict(frozen=True) for immutable records
- Field(...) for field constraints/defaults
- model_validate() for constructing/validating from dict or model instance
- model_dump() / model_dump_json() for serialization
- field_validator decorator for field-level validation (replaces V1 @validator)
- model_validator decorator for whole-model validation (replaces V1 @root_validator)

**pitfalls**
- V1->V2 migration breaking changes carried into every current release: Config class removed in favor of model_config/ConfigDict; .dict()/.json()/.parse_obj()/.construct() renamed to model_dump()/model_dump_json()/model_validate()/model_construct(); @validator and @root_validator deprecated for @field_validator and @model_validator; allow_mutation replaced (and inverted) by frozen; orm_mode renamed from_attributes; Constrained* types removed for Annotated[type, Field(...)]; BaseSettings moved out to pydantic-settings.
- frozen=True blocks attribute reassignment and gives a derived __hash__, but it does not deep-freeze nested mutable containers (lists/dicts inside a frozen model can still be mutated).
- v2.14.0 dropped Python 3.9 support (and 2.11.0b1 dropped 3.8) -- check runtime compatibility before pinning a Pydantic version.
- v2.14.1 tightened Decimal validation to strictly enforce max_digits whole-digit limits; v2.14.0 requires multiple_of constraints to be positive -- either could newly reject previously-valid numeric inputs.
- v2.14.2 changed JSON validation so a key matching only an unused alias is now treated as 'extra' data (and can trigger extra='forbid' errors) rather than being silently dropped, when alias_generator is combined with extra='forbid'.
- 2.11.0b1 deprecated accessing model_fields/model_computed_fields on instances (access via the class instead).

*As of: Pydantic v2.14.4 (released 2026-11-19); documentation and changelog as read live at pydantic.dev/docs on 2026-11-26. The V1-to-V2 migration guide describes a change originally shipped mid-2023, just outside the strict 3-year window, but it remains the authoritative and still-current description of the breaking changes carried forward into every 2.x release since.*

**Sources**
- [Pydantic Validation - Get started (official docs, redirect target of docs.pydantic.dev/latest/)](https://pydantic.dev/docs/validation/latest/get-started/) (official-docs) -- "Installation is straightforward: pip install pydantic"
- [Pydantic Models concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/models/) (official-docs) -- "Models can be configured to be immutable via model_config['frozen'] = True. When this is set, attempting to change the values of instance attributes will raise errors. ... In Python, immutability is not enforced."
- [Pydantic ConfigDict API reference (official docs)](https://pydantic.dev/docs/validation/latest/api/config/) (official-docs) -- "this makes instances of the model potentially hashable if all the attributes are hashable."
- [Pydantic Migration Guide (official docs)](https://pydantic.dev/docs/validation/latest/get-started/migration/) (official-docs) -- "you should set a class attribute called model_config to be a dict with the key/value pairs."
- [Pydantic Changelog (official docs)](https://pydantic.dev/docs/validation/latest/get-started/changelog/) (official-docs) -- "This release drops support for Python 3.9 and adds support for Python 3.15."
- [pydantic/pydantic Releases (GitHub)](https://github.com/pydantic/pydantic/releases) (repo) -- "v2.14.4 ... Addressed memory issues and performance improvements ... upgrading jiter to v0.19.0 to address memory issues introduced by the previous jiter release."


### Official documentation: mypy
*Find the OFFICIAL documentation for "mypy": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

The official mypy documentation (mypy.readthedocs.io) confirms the current stable release is 2.4.1 (October 2026), requiring Python 3.10+ to run. This build will invoke mypy via `mypy --strict` against the `mizan/` package, either from the command line or via a `[tool.mypy]` section in pyproject.toml, which under 2.4.1 enables 13 specific flags (disallow-any-generics, disallow-subclassing-any, disallow-untyped-calls, disallow-untyped-defs, disallow-incomplete-defs, check-untyped-defs, disallow-untyped-decorators, warn-redundant-casts, warn-unused-ignores, warn-return-any, no-implicit-reexport, strict-equality, extra-checks). The most consequential change in the research window is mypy 2.0 (May 2026), a major release that dropped Python 3.9 support, enabled `--local-partial-types` and `--strict-bytes` by default, and changed `--allow-redefinition` semantics — relevant if the project's CI pins an older mypy or Python version. Mypy's own docs explicitly warn that the exact set of flags under `--strict` 'may change over time,' so a strict-mode pass that is clean today is not guaranteed to stay clean after an unpinned upgrade.

**Key findings**
- Current stable mypy version per PyPI/official docs: 2.4.1, released October 28, 2026 (preceded by 2.4.0 on October 1, 2026); requires Python >=3.10 to run.
- mypy 2.4.0 release notes (mypy-lang blog) highlight: Python 3.15 support, native parser enabled by default, parallel checking (worker processes) no longer experimental.
- mypy 2.0 (May 6, 2026) was the major breaking release in this window: enabled --local-partial-types by default, enabled --strict-bytes by default (per PEP 688, bytearray/memoryview no longer assignable to bytes), dropped support for --python-version 3.9, removed legacy bundled-stubs special-casing so --ignore-missing-imports behaves consistently, and changed --allow-redefinition to behave like --allow-redefinition-new.
- As of 2.4.1, `--strict` expands to exactly 13 flags: --disallow-any-generics, --disallow-subclassing-any, --disallow-untyped-calls, --disallow-untyped-defs, --disallow-incomplete-defs, --check-untyped-defs, --disallow-untyped-decorators, --warn-redundant-casts, --warn-unused-ignores, --warn-return-any, --no-implicit-reexport, --strict-equality, --extra-checks.
- Official docs explicitly flag that `--warn-unreachable` is NOT part of --strict, and that 'the exact list of flags enabled by running --strict may change over time' and that explicitly-set individual flags override --strict regardless of argument order.
- Installation is via `python3 -m pip install mypy`; running on a package is `mypy -p mizan` (recursive) or `mypy mizan/` (path-based); config file discovery order is mypy.ini, .mypy.ini, pyproject.toml ([tool.mypy]), setup.cfg ([mypy]), falling back to XDG/user config — only one file is used, configs do not merge.
- Namespace-package handling affects module discovery: with default --namespace-packages, directories without __init__.py can still be treated as packages; with --no-namespace-packages, mypy relies solely on __init__.py[i] presence; --explicit-package-bases helps when a top-level package lacks __init__.py.

**Recommendations**
- Pin an exact mypy version (e.g. mypy==2.4.1) in the project's dependency lockfile rather than a floating '--strict'-only constraint, since the official docs state the flag set behind --strict can change between releases — an unpinned upgrade could silently add new strict checks and break a previously-green CI run.
- Run mypy as `mypy --strict -p mizan` (or configure strict = true under [tool.mypy] in pyproject.toml) and require Python 3.10+ in the dev/CI environment, since mypy 2.x itself requires Python >=3.10 to execute (independent of the Python version mizan targets at runtime).
- If mizan's frozen Pydantic models rely on Pydantic's mypy plugin, verify plugin compatibility with mypy 2.4.1 before pinning, since major mypy releases (e.g. 2.0) have historically changed internal behavior (e.g. --allow-redefinition, --local-partial-types) that can affect third-party mypy plugins; this was not directly confirmed in the docs fetched and should be checked against Pydantic's own compatibility notes.
- Use [tool.mypy] in pyproject.toml (not setup.cfg or mypy.ini) for consistency with a modern Python project, and be aware that mypy will use only the first config file found in its discovery order — do not scatter settings across multiple config files expecting them to merge.
- Do not add `--python-version 3.9` or lower to mypy config/CLI flags for this build, since mypy 2.0+ dropped --python-version 3.9 support entirely.

**current version:** 2.4.1

**api surface**
- mypy --strict (expands to disallow-any-generics, disallow-subclassing-any, disallow-untyped-calls, disallow-untyped-defs, disallow-incomplete-defs, check-untyped-defs, disallow-untyped-decorators, warn-redundant-casts, warn-unused-ignores, warn-return-any, no-implicit-reexport, strict-equality, extra-checks)
- mypy -p mizan  (or `mypy mizan/`) to recursively type check the package
- [tool.mypy] section in pyproject.toml with `strict = true`, `python_version`, `files`, `exclude`, `mypy_path`
- [[tool.mypy.overrides]] module-specific override blocks for excluding the four named pre-existing-error test files from strict enforcement
- --config-file flag to override default config discovery if needed

**pitfalls**
- mypy 2.0 (May 2026): dropped --python-version 3.9 support, enabled --local-partial-types and --strict-bytes by default, changed --allow-redefinition semantics — a breaking release within the research window.
- --strict's underlying flag set is explicitly documented as subject to change across releases, so an unpinned mypy version can turn a green --strict run red after an upgrade with no code change.
- --warn-unreachable is not included in --strict despite being commonly assumed; if the build wants unreachable-code detection it must be added explicitly.
- Namespace-package discovery behavior (whether __init__.py is required) can silently change which files mypy considers part of the mizan package, affecting strict-mode coverage; --explicit-package-bases or --no-namespace-packages should be set explicitly rather than relying on defaults.
- mypy 2.x itself now requires Python 3.10+ to run, independent of the --python-version target flag — relevant if the dev machine or CI uses an older Python interpreter to invoke mypy.

*As of: mypy 2.4.1, documentation and PyPI page as of October 28, 2026*

**Sources**
- [The --strict Flag — mypy command line docs](https://mypy.readthedocs.io/en/stable/command_line.html) (official-docs) -- "The strict flag does not take precedence over other strict-related flags... The exact list of flags enabled by running --strict may change over time."
- [mypy · PyPI](https://pypi.org/project/mypy/) (official-docs) -- "mypy 2.4.1 ... Requires: Python >=3.10"
- [Getting started — mypy documentation](https://mypy.readthedocs.io/en/stable/getting_started.html) (official-docs) -- "Mypy requires Python 3.10 or later to run. ... python3 -m pip install mypy"
- [Mypy release blog (mypy-lang.blogspot.com)](https://mypy-lang.blogspot.com/) (official-docs) -- "We've just uploaded mypy 2.4.0 to the Python Package Index (PyPI)... Python 3.15 support, native parser enabled by default, parallel checking no longer experimental."
- [Changelog — mypy documentation](https://mypy.readthedocs.io/en/stable/changelog.html) (official-docs) -- "Per PEP 688, mypy no longer treats bytearray and memoryview values as assignable to the bytes type. ... Mypy no longer supports type checking code with --python-version 3.9."
- [The mypy configuration file — mypy documentation](https://mypy.readthedocs.io/en/stable/config_file.html) (official-docs) -- "A section named [mypy] must be present. This specifies the global flags. ... For projects using pyproject.toml, mypy will instead look for a section named [tool.mypy]."
- [Running mypy and managing imports — mypy documentation](https://mypy.readthedocs.io/en/stable/running_mypy.html) (official-docs) -- "mypy -p mypkg ... will recursively type check all submodules and subpackages of that package."


### Official documentation: ruff
*Find the OFFICIAL documentation for "ruff": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

Ruff is Astral's Rust-based Python linter/formatter, officially documented at docs.astral.sh/ruff, currently at stable version 0.17.6 (released 2026-11-19). It is installed via `pip install ruff` (or pipx/uv) and used via two CLI subcommands, `ruff check` (lint) and `ruff format` (formatting), configured through a `[tool.ruff]` / `[tool.ruff.lint]` / `[tool.ruff.format]` section in pyproject.toml (or standalone ruff.toml/.ruff.toml). For this build, 'ruff clean on mizan/' means running `ruff check mizan/` with zero reported violations under whatever rule-set/config is already in the repo's pyproject.toml, excluding the four named pre-existing-error test files. The most relevant recent pitfall is the v0.17.0 (2026-10-09) default-Python-version bump (target-version default moved from py310 to py311, syntax-error checking default moved to py315) and the disabling-by-default of several DTZ (datetime) rules — both can silently change what `ruff check` flags without any config change on the project's side.

**Key findings**
- Current stable version: 0.17.6, released 2026-11-19 (per GitHub releases page); 0.17.0 landed 2026-10-09 as the prior minor.
- Install: `pip install ruff` (also distributable via pipx, uv, conda-forge); official docs state it is 'installable via pip' as the primary method.
- Two primary CLI entry points: `ruff check` (linting, replaces Flake8/isort/pyupgrade/etc.) and `ruff format` (formatting, Black-compatible).
- Config file precedence when multiple exist in the same directory: `.ruff.toml` > `ruff.toml` > `pyproject.toml`; all three share an equivalent schema.
- Default `line-length` = 88 (matches Black); default `indent-width` = 4; default `target-version` = py311 as of v0.17.0 (previously py310).
- Lint config lives under `[tool.ruff.lint]`: `select`, `ignore`, `extend-select`, `fixable`, `unfixable`, `per-file-ignores`, `dummy-variable-rgx`.
- Format config lives under `[tool.ruff.format]`: `quote-style`, `indent-style`, `line-ending` (default `auto`).
- CLI flags override config files; `--config` accepts either a file path or inline `KEY=VALUE` overrides.
- v0.17.0 breaking changes: DTZ001/005/006/007/011/012/901 (datetime-aware-by-default rules) no longer enabled by default; F406 (undefined-local-with-nested-import-star-usage) became enabled by default; flake8-import-conventions now treats `datetime as dt` as conventional.
- v0.17.0 also changed line-length computation to consistently ignore trailing pragma comments (e.g. `# type: ignore`, `# noqa`), which can reflow previously-stable import blocks.
- v0.17.0 dropped support for ruff-lsp (the deprecated standalone language server) and removed `python -m ruff` from the conda-forge build (Python is no longer a build dependency there).
- Ruff does not use semantic versioning: it has no major version yet; minor-version bumps are reserved for backwards-incompatible changes (removed options, changed stable-rule behavior, formatter-output changes, dropped EOL-Python support); patch releases are frequent and should not break stable behavior.
- Preview-gated rules/behaviors carry no stability guarantee at all and can change or be removed in any release — a rule must spend at least one minor release in preview before it can stabilize.
- Ruff's formatter itself only became stable in v0.1.0 (2023-10-05) [uncertain, older than the 3-year research window boundary of 2023-11-26] — prior to that, formatting was preview-only.

**Recommendations**
- Pin an explicit `target-version` in `[tool.ruff]` (e.g. the repo's actual minimum supported Python) rather than relying on the default, since the default shifted py310->py311 in v0.17.0 and will likely move again.
- Pin the ruff version used in CI/dev (e.g. via `ruff==0.17.6` in a requirements/dev-dependency file or a tool-version pin) so a future minor release's default-rule changes (like the DTZ rule disablement in v0.17.0) don't silently alter what 'ruff clean' means for mizan/.
- Keep rule selection explicit via `select`/`extend-select` in `[tool.ruff.lint]` in pyproject.toml rather than relying on Ruff's shifting defaults, especially since datetime-related ingestion/clock code in this build may care about DTZ rules that are no longer on by default.
- Exclude only the four named pre-existing-error test files via `[tool.ruff.lint.per-file-ignores]` (or `extend-exclude`) rather than a blanket repo-wide suppression, to keep the rest of mizan/ fully enforced.
- Run `ruff check mizan/` and `ruff format --check mizan/` (or whatever the repo already standardizes on) as the actual 'ruff clean' gate — do not just run the formatter without the linter, since they check different things.
- Because Ruff is not semver and minor releases can change default-enabled rules, re-verify 'ruff clean' after any ruff version bump rather than assuming a previously-clean run stays clean.

**current version:** 0.17.6 (released 2026-11-19)

**api surface**
- CLI: `ruff check <path>` — lint entry point used to gate mypy/ruff-clean acceptance criterion
- CLI: `ruff format <path>` / `ruff format --check <path>` — formatter entry point
- Config section: `[tool.ruff]` in pyproject.toml — `line-length`, `target-version`, `exclude`
- Config section: `[tool.ruff.lint]` — `select`, `ignore`, `extend-select`, `fixable`, `unfixable`, `per-file-ignores`, `dummy-variable-rgx`
- Config section: `[tool.ruff.format]` — `quote-style`, `indent-style`, `line-ending`
- CLI override flags: `--config` (path or inline `KEY=VALUE`), which take precedence over any config file

**pitfalls**
- v0.17.0 (2026-10-09): default `target-version` moved py310 -> py311 and default syntax-error-check target moved to py315 — can change which syntax ruff accepts/flags without a config edit.
- v0.17.0: DTZ001/005/006/007/011/012/901 datetime rules no longer enabled by default; F406 became enabled by default — rule-set drift on upgrade.
- v0.17.0: formatter/line-length calculation now ignores trailing pragma comments (e.g. noqa/type:ignore) when measuring line length, which can reflow previously-stable lines/imports on upgrade.
- v0.17.0: ruff-lsp support dropped entirely (legacy language server no longer usable with current ruff).
- v0.17.0: conda-forge build dropped Python as a dependency, eliminating `python -m ruff` invocation on that distribution channel specifically.
- Ruff is not semver: minor-version bumps (not just majors) can be breaking (deprecated-option removal, stable-rule-behavior changes, formatter-output changes) — unpinned ruff in CI can silently change pass/fail status for the project's 'ruff clean' gate on any minor upgrade.
- Preview-mode rules/behaviors have zero stability guarantee and can be altered or removed in any release, including patch releases — should not be relied on for a long-lived acceptance gate.

*As of: 2026-11-19 (ruff v0.17.6); docs.astral.sh pages fetched 2026-11-26 reflect the current live docs for that version line*

**Sources**
- [Ruff Documentation (docs.astral.sh/ruff)](https://docs.astral.sh/ruff/) (official-docs) -- "an extremely fast Python linter and code formatter, written in Rust ... installable via pip"
- [Ruff Configuration — docs.astral.sh](https://docs.astral.sh/ruff/configuration/) (official-docs) -- "Ruff supports pyproject.toml, ruff.toml, and .ruff.toml ... .ruff.toml takes precedence, followed by ruff.toml, then pyproject.toml"
- [Versioning — docs.astral.sh/ruff](https://docs.astral.sh/ruff/versioning/) (official-docs) -- "We reserve the right to make changes to any behavior gated by the [preview] mode ... Minor version bumps ... removing a deprecated option"
- [astral-sh/ruff Releases — GitHub](https://github.com/astral-sh/ruff/releases) (repo) -- "0.17.0 ... default target-version bumped from py310 to py311 ... several DTZ rules no longer enabled by default"


### Official documentation: pytest
_Reused from an earlier run (project DTRW, 2 days old); not researched again in this run._
*Find the OFFICIAL documentation for "pytest": its current stable version, how it is installed or enabled, the API surface this build will use, and any breaking changes or pitfalls in the last 3 years.*

The official pytest docs (docs.pytest.org) show the current stable release is pytest 9.2.0 (released 2026-10-27), installed via `pip install -U pytest` into a venv, requiring Python >=3.10 (so it is compatible with this build's Python 3.11+ target). The build will use pytest's plain-`assert` introspection, fixtures (including `tmp_path`, `monkeypatch`), `@pytest.mark.parametrize`, `conftest.py`, and `pyproject.toml`/`pytest.ini` configuration plus CLI flags like `-k`/`-q`. Over the last ~3 years pytest moved from 7.x through 8.x to 9.x, dropping Python 3.8 and 3.9 support, making async-test failures hard errors without a plugin, making several `parametrize` arguments keyword-only, and turning various long-deprecated warnings into hard errors in 9.0.0 -- all of which matter for writing forward-compatible tests now.

**Key findings**
- Current stable version per docs.pytest.org/en/stable/changelog.html is pytest 9.2.0, released 2026-10-27.
- PyPI metadata (pypi.org/project/pytest) confirms version 9.2.0 and lists 'Requires-Python >=3.10', with classifiers for Python 3.10 through 3.15 and 'Python :: 3 :: Only'.
- Installation per the official Getting Started guide: create/activate a venv, then `pip install -U pytest`; verify with `pytest --version`.
- Minimal test pattern shown in official docs: plain functions named `test_*` using bare `assert`, in files named `test_*.py` or `*_test.py`, auto-discovered by running `pytest`.
- pytest 9.0.0 dropped Python 3.9 support and turned `PytestRemovedIn9Warning` deprecations into hard errors by default.
- pytest 9.0.0 also deduplicates overlapping test paths (e.g. `pytest a/ a/b` behaves like `pytest a/`).
- pytest 8.4.0 made async tests fail outright (not just warn) if no async plugin (e.g. pytest-asyncio) is installed.
- pytest 9.2.0 made `indirect`, `ids`, and `scope` keyword-only arguments on `@pytest.mark.parametrize`.
- pytest 9.2.0 made the `-c` config-path option error on nonexistent/invalid config files instead of silently ignoring them.
- Native TOML config support (`[tool.pytest]` in pyproject.toml, or standalone pytest.toml) was added as a notable modern feature alongside existing `pytest.ini`/`[tool.pytest.ini_options]` support.
- `yield_fixture` is deprecated and slated for removal in pytest 10 or 11; `_pytest.python.CallSpec2` was renamed to `CallSpec`.
- Configuration occurs via `pytest.ini`, `pyproject.toml`, and `conftest.py`; markers are declared/used via `@pytest.mark.*`.

**Recommendations**
- Pin/require pytest in the project's TOML config to a recent 9.x release (e.g. `pytest>=9.0`) given Python 3.9 support was dropped and the project already targets Python 3.11+.
- Use `pyproject.toml` `[tool.pytest.ini_options]` (or `[tool.pytest]` TOML table) as the single place for pytest config, consistent with the build's 'one TOML config file' constraint.
- Write tests as plain functions with bare `assert` statements (no custom assertion methods) to use pytest's introspection as intended.
- Use `@pytest.mark.parametrize(..., indirect=..., ids=..., scope=...)` with these as keyword arguments only -- required since 9.2.0 made them keyword-only, and this build should write forward-compatible calls.
- Use fixtures (`tmp_path`, `monkeypatch`) for deterministic, network-disabling test setup -- e.g. `monkeypatch.setenv`/patching socket calls -- to help enforce the 'zero network calls' acceptance criterion in tests.
- Avoid `yield_fixture` (deprecated, removal planned for pytest 10/11); use `@pytest.fixture` with `yield` inside the function body instead.
- If any async tool/test code is added later, explicitly install an async plugin (e.g. pytest-asyncio) since pytest 8.4+ hard-fails async tests without one -- otherwise keep all tests synchronous, which fits an offline deterministic CLI tool.
- Do not rely on old deprecated warnings being merely warnings; pytest 9.0+ turns `PytestRemovedIn9Warning` into errors by default, so keep test/plugin code current with 9.x APIs.

**current version:** pytest 9.2.0 (released 2026-10-27)

**api surface**
- plain `assert` statements with pytest's assertion-rewriting introspection
- `@pytest.fixture` / fixture injection (including built-ins `tmp_path`, `monkeypatch`, `capsys`)
- `@pytest.mark.parametrize(argnames, argvalues, *, indirect=, ids=, scope=)` (now keyword-only for indirect/ids/scope)
- `conftest.py` for shared fixtures/hooks
- `pyproject.toml` `[tool.pytest.ini_options]` or `pytest.ini` for configuration
- CLI invocation: `pytest`, `pytest -k EXPR`, `pytest -q`, `pytest --version`
- test/file discovery convention: `test_*.py` / `*_test.py`, functions named `test_*`
- `pytest.approx()` for floating-point (and now datetime/timedelta) comparisons
- markers via `@pytest.mark.<name>` registered in config

**pitfalls**
- Python 3.9 support dropped in pytest 9.0.0 -- ensure CI/dev environments use >=3.10 (this build already targets 3.11+, so compatible).
- `indirect`, `ids`, and `scope` on `@pytest.mark.parametrize` became keyword-only in 9.2.0 -- positional usage will break.
- Async tests now hard-fail (since 8.4.0) rather than warn if no async plugin is installed -- relevant if any future async tooling is added.
- `yield_fixture` is deprecated, scheduled for removal in pytest 10 or 11 -- avoid using it in new code.
- `PytestRemovedIn9Warning`-class deprecations are errors by default since 9.0.0, which can break CI if old deprecated patterns are used.
- `-c` invalid/nonexistent config path now raises an error (9.2.0) instead of being silently ignored -- keep the single TOML config path correct.
- Overlapping test path arguments are deduplicated since 9.0.0 (e.g. `pytest a/ a/b` same as `pytest a/`), which can change collection count expectations in scripts.

*As of: pytest 9.2.0, released 2026-10-27 (per docs.pytest.org changelog, fetched 2026-11-24)*

**Sources**
- [pytest documentation (stable)](https://docs.pytest.org/en/stable/) (official-docs) -- "only plain `assert` statements are used ... detailed assertion introspection"
- [pytest Release Notes / Changelog](https://docs.pytest.org/en/stable/changelog.html) (official-docs) -- "## pytest 9.2.0 (2026-10-27)"
- [Get Started -- pytest documentation](https://docs.pytest.org/en/stable/getting-started.html) (official-docs) -- "pip install -U pytest ... $ pytest --version"
- [pytest · PyPI](https://pypi.org/project/pytest/) (official-docs) -- "Requires-Python >=3.10"


### Binance Vision bulk klines file layout
*What is the exact URL structure, directory layout (monthly vs daily, spot), CSV column order, and file naming for data.binance.vision spot klines, and how do partial-month and not-yet-published-day cases present?*

Binance Vision bulk spot klines are served from https://data.binance.vision/data/spot/{monthly|daily}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY-MM|YYYY-MM-DD}.zip, each zip containing a single CSV with 12 columns (open_time, open, high, low, close, volume, close_time, quote_asset_volume, number_of_trades, taker_buy_base_asset_volume, taker_buy_quote_asset_volume, ignore) and no header row for spot data (futures CSVs do have a header). A same-named `.zip.CHECKSUM` sidecar (SHA256) accompanies each archive. Daily files publish the next UTC day; monthly files publish on the first Monday of the following month, so a partial/current month before that date simply has no monthly zip yet (use daily files to fill the gap) and future dates return HTTP 404 on both the bulk site and the official download script's own check. Symbols that never listed, were suspended ('BREAK' status), or whose timeframe predates listing likewise 404 at the per-interval path; some delisted (not BREAK-status) symbols retain historical monthly kline archives even though they are absent from the live exchangeInfo/REST API, so a 404 for a given symbol/month is not reliable proof the symbol never existed on Binance -- it only proves no archive was published for that symbol+interval+period.

**Key findings**
- Base URL and path: https://data.binance.vision/data/spot/monthly/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY}-{MM}.zip and https://data.binance.vision/data/spot/daily/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{YYYY}-{MM}-{DD}.zip (confirmed in official README and the repo's own download-klines.sh script).
- Kline CSV column order (12 columns, confirmed via README/data dictionary content fetched from the repo): open_time, open, high, low, close, volume, close_time, quote_asset_volume, number_of_trades, taker_buy_base_asset_volume, taker_buy_quote_asset_volume, ignore.
- Spot kline CSVs have no header row; futures kline CSVs do have a header row -- this split is explicitly confirmed by a Binance contributor in GitHub issue binance/binance-public-data#283 ('There is difference between spot and futures data, please handle them accordingly'), closed Nov 2023. A Sept 2026 comment on the same issue still asks for official written clarification on whether this has been consistent across 2021-2024 monthly archives, so full-history consistency is not formally documented [uncertain].
- Checksum sidecar naming is `{original_filename}.zip.CHECKSUM` (e.g. BNBUSDT-1m-2021-01.zip.CHECKSUM), verified via SHA256, per the official README.
- The official download-klines.sh script treats an HTTP 404 on a given symbol/interval/period URL as 'file does not exist' and logs/skips it rather than treating it as an error; it contains no special-cased exclusion of the current month/day, i.e. the only signal for 'not yet published' or 'never existed' is the 404 itself.
- Monthly archives are published on the first Monday of the following month; daily archives are published the next UTC day (per official README). A requested month that is still in progress (or whose first-Monday publish date hasn't passed) will not yet have a monthly zip.
- SPOT bulk data switched timestamp precision from milliseconds to microseconds starting 2025-01-01, per the repository documentation -- relevant for parsing open_time/close_time columns across that boundary.
- Symbols with 'BREAK' (suspended/non-tradable) status still appear in the live exchangeInfo API but have no kline archive at all, per a Binance staff reply on the Binance developer forum (dev.binance.vision thread 'Historical Data List Seems to not match ExchangeInfo API').
- Conversely, some delisted symbols that are NOT in BREAK status retain historical monthly kline archives on data.binance.vision even though the live REST/exchangeInfo API reports them as invalid/untradeable (example cited in community discussion: IOSTBNB) -- so presence/absence of an archive does not cleanly map to 'exists on Binance now' vs 'never existed'.
- Separate, unrelated 404 incidents have been reported for daily futures archives on specific recent dates (binance/binance-public-data#525 and #530, both dated around 2026-10-28) even for major symbols, showing that transient publishing gaps/delays can occur even for currently-listed, actively-traded symbols -- not just for not-yet-listed or delisted ones [uncertain whether this class of transient gap also affects spot, since both cited issues are futures-specific].

**Recommendations**
- Build the Binance ingestion module to construct URLs exactly as {base}/data/spot/{monthly|daily}/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-{period}.zip and parse the 12-column CSV with the documented column order, with no header-row skip logic for spot files (since spot CSVs are headerless) -- but add a defensive check that treats a non-numeric first field as a header rather than assuming it blindly.
- Treat an HTTP 404 on a specific symbol/interval/period path as 'no data published for this unit', not as an application error and not as proof a symbol never existed -- record it explicitly per the PRD's loud-failure/explicit-report requirement, and do not infer 'never listed on Binance' purely from one or two missing months, since BREAK-status, not-yet-listed, and genuinely-delisted-but-archived symbols all produce different (and sometimes indistinguishable at the single-month level) results.
- For partial/current months, prefer daily files until the first-Monday-of-next-month publish point for the monthly archive has passed; do not assume a missing monthly zip for the current or just-completed month means the symbol is delisted.
- Verify each downloaded zip against its `.zip.CHECKSUM` sidecar (SHA256) when doing real (non-mocked) live pulls, per the documented verification mechanism.
- For the offline test suite, fabricate fixture zips as headerless 12-column CSVs (matching the real spot format) rather than modeling the futures header-row variant, since this build targets spot only.
- When determining per-token Binance availability for the 14-token universe, do not rely solely on bulk-archive presence/absence to decide 'exists as a Binance spot symbol' -- cross-check against the exchangeInfo/REST symbol status where possible, since bulk-archive gaps and exchangeInfo status can diverge (BREAK-status and some delisted symbols are known mismatches).

*As of: 2026-11-26 (binance/binance-public-data repo content and open GitHub issues as fetched on this date; issue #283 closed 2023-11; forum/exchangeInfo mismatch thread undated precisely but accessed live)*

**Sources**
- [binance/binance-public-data README](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md) (official-docs) -- "new `daily` data becoming available the next day and new `monthly` data at the first monday of the month"
- [binance/binance-public-data README (GitHub rendered)](https://github.com/binance/binance-public-data/blob/master/README.md) (official-docs) -- "Open time, Open, High, Low, Close, Volume, Close time, Quote asset volume, Number of trades, Taker buy base asset volume, Taker buy quote asset volume, Ignore"
- [binance/binance-public-data repo root](https://github.com/binance/binance-public-data) (repo) -- "klines monthly: .../spot/monthly/klines/{SYM}/{INT}/{SYM}-{INT}-YYYY-MM.zip and klines daily: .../spot/daily/klines/{SYM}/{INT}/{SYM}-{INT}-YYYY-MM-DD.zip"
- [download-klines.sh](https://github.com/binance/binance-public-data/blob/master/shell/download-klines.sh) (repo) -- "if [ ${response} == '404' ]; then echo 'File not exist: ${url}'"
- [Inconsistent csv headers · Issue #283 · binance/binance-public-data](https://github.com/binance/binance-public-data/issues/283) (repo) -- "There is difference between spot and futures data, please handle them accordingly."
- [Historical Data List Seems to not match ExchangeInfo API - Binance Developer Community](https://dev.binance.vision/t/historical-data-list-seems-to-not-match-exchangeinfo-api/5832) (forum) -- "If a trading pair is in status 'BREAK', it still shows in exchangeInfo API response. However, since it's not in a tradable status, there is no kline data available."
- [USD-M and COIN-M daily aggTrades and klines missing for 2026-10-28 (404) · Issue #525 · binance/binance-public-data](https://github.com/binance/binance-public-data/issues/525) (repo) -- "USD-M and COIN-M daily archives have been returning 404 errors for 2026-10-28 for multiple symbols including BTCUSDT, ETHUSDT, BNBUSDT, SOLUSDT, XRPUSDT, DOGEUSDT, and HYPEUSDT."
- [Missing klines data for 2026-10-28 (5m interval, futures/um/daily) · Issue #530 · binance/binance-public-data](https://github.com/binance/binance-public-data/issues/530) (repo) -- "Missing klines data for 2026-10-28 (5m interval, futures/um/daily)"


### Kline timestamp unit (ms vs us) change
*When did Binance spot kline timestamps change between milliseconds and microseconds, how is the unit detectable per file/endpoint, and how must ingestion normalise it to the bar model?*

Binance changed the timestamp unit used in its public SPOT historical archives (data.binance.vision daily/monthly kline ZIPs) from milliseconds to microseconds, with Binance's own repo stating the cutover applies 'from January 1st 2025 onwards'; futures archives stayed on milliseconds. Independent reverse-engineering by third parties found the real-world cutover is not a clean, uniform date — it drifts per dataset/symbol between roughly late 2023 and January 2025 and is undocumented and unannounced, with no header/column rename, so a hardcoded date table is unsafe and will go stale as Binance regenerates historical files. The live REST market-data endpoint (same API surface used by data-api.binance.vision for public-only requests) is unaffected in the way archives are: it still defaults to milliseconds and only emits microseconds if the caller opts in via the `X-MBX-TIME-UNIT: MICROSECOND` request header, so the default live-data path stays millisecond-only unless the ingestion code explicitly sets that header. Ingestion must therefore detect the archive file's unit by timestamp magnitude (ms values are ~13 digits for any contemporary date, µs values are ~16 digits) rather than by file date, normalize every row to one canonical unit (milliseconds, matching the existing frozen bar model) before writing to the DuckDB candles table, and never send the time-unit header on REST calls so the two sources stay unit-consistent.

**Key findings**
- Binance's own binance-public-data repo README states directly: 'The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds,' showing an example value of 1735693199999999 (16 digits) versus the prior millisecond format (13 digits); futures archives are explicitly unaffected. (opened github.com/binance/binance-public-data)
- The REST API docs (rest-api.md / rest-api_CN.md in binance/binance-spot-api-docs) state all JSON timestamp fields default to milliseconds, and microsecond output is strictly opt-in via the request header `X-MBX-TIME-UNIT:MICROSECOND` (or lowercase); `startTime`/`endTime`/`timestamp` request parameters can be supplied in either unit. The same document lists data-api.binance.vision as the dedicated base URL for 'applications that only send public market data requests,' i.e. the same REST surface and same millisecond-default/opt-in-header behaviour apply to the public-data mirror the build is restricted to. (opened raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md and rest-api_CN.md)
- [uncertain] Multiple independently-opened third-party fixes (ml4t/data PR #162, c9s/bbgo PR #2668) report that the real archive ms→µs transition is not clean on 2025-01-01: timestamps drift into microseconds for some spot datasets as early as ~2023-11, the column is not renamed, there is no CSV header to distinguish the two, and Binance regenerates historical archive files over time — so any date-keyed lookup table 'would be wrong the day it was written.' This is corroborated by multiple independent community repos but not by an official Binance statement admitting the inconsistency, so treat the exact drift window as community-observed rather than vendor-confirmed.
- The fix adopted in both opened PRs is magnitude-based unit detection, not date-based: for any contemporary date, millisecond epoch values are on the order of 13 digits, microsecond values ~16 digits, nanosecond (seen in some legacy futures files) ~19 digits — three clean orders of magnitude apart, making a numeric threshold (e.g. value >= 1e14 implies microseconds) an exact, file-content-driven test rather than a guess. (opened github.com/c9s/bbgo pull/2668)
- ml4t/data PR #162 shows the concrete failure mode of getting this wrong: when archive timestamps are mis-decoded as milliseconds, date-range filtering silently discards valid bars (no exception raised) rather than failing loudly, which directly conflicts with this build's 'never silently drop bars' requirement. The fix normalizes all archive timestamps to UTC microseconds before merging daily/monthly files, keeping futures on its existing millisecond path. (opened github.com/ml4t/data/pull/162)

**Recommendations**
- Do not hardcode a date cutover (e.g. 'files dated before 2025-01-01 are ms') for the Binance archive ingestion path; detect the unit per file/per row by magnitude of the open_time/close_time integer (ms is ~13 digits, µs ~16 digits — a threshold such as value >= 1e14 is safe for any contemporary date) and normalize every row to one canonical unit before constructing the frozen bar model.
- Apply the detected unit consistently to both open_time and close_time within a row (they share the same unit), and normalize the whole file to milliseconds (or whichever unit the existing bar model already uses) so downstream code never has to branch on unit again.
- For the REST fallback/live path against data-api.binance.vision's /api/v3/klines, do not send the `X-MBX-TIME-UNIT` header at all (or set it explicitly to `millisecond`) so the response stays millisecond-denominated and matches the normalized archive path — avoids a second source of unit drift between the two ingestion sources.
- Add regression test fixtures (as required by the no-network/offline constraint) covering at least three cases: a pre-cutover archive file with pure millisecond timestamps, a post-cutover file with microsecond timestamps, and a REST response fixture in milliseconds — asserting all three decode to identical, correctly-ordered bar timestamps after normalization.
- Keep this normalization scoped to spot klines only; do not build any futures-specific unit handling, since futures archives remain millisecond-only and futures/derivatives are out of scope for this build entirely.
- Treat any row whose magnitude doesn't cleanly fall into the expected ms/µs bands as a loud ingestion failure (per acceptance criterion 6's 'neither silently drop nor invent bars'), rather than guessing a unit.

*As of: binance/binance-public-data README and binance-spot-api-docs rest-api.md as read 2026-11-26; archive timestamp-unit behaviour documented by Binance as applying from 2025-01-01 onward, with community-observed drift reported as early as ~2023-11 in third-party repos (ml4t/data, c9s/bbgo) accessed the same day*

**Sources**
- [binance/binance-public-data (GitHub repo README)](https://github.com/binance/binance-public-data) (repo) -- "The timestamp for SPOT Data from January 1st 2025 onwards will be in microseconds."
- [binance-spot-api-docs/rest-api.md at master](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "All time and timestamp related fields in the JSON responses are in milliseconds by default. To receive the information in microseconds, please add the header X-MBX-TIME-UNIT:MICROSECOND or X-MBX-TIME-UNIT:microsecond."
- [binance-spot-api-docs/rest-api_CN.md at master](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api_CN.md) (official-docs) -- "For market data only... https://data-api.binance.vision ... all time and timestamp-related fields in JSON responses use milliseconds as the default unit."
- [Keep Binance spot bars after the 2025 archive timestamp change · Pull Request #162 · ml4t/data](https://github.com/ml4t/data/pull/162) (repo) -- "The synchronous and asynchronous public fetch paths interpreted those values as milliseconds, so filtering to the requested dates silently discarded valid bars... normalizing archive timestamp values to UTC microseconds before combining files."
- [FEATURE: [marketdata] add archive reader and HTTP cache (2/8) · Pull Request #2668 · c9s/bbgo](https://github.com/c9s/bbgo/pull/2668) (repo) -- "the units are three orders of magnitude apart (ms is 13 digits, µs 16, ns 19 for any contemporary date)... This content-based detection avoids a date-keyed lookup table, which would become obsolete as Binance regenerates historical files."


### Binance Vision CHECKSUM files
*What checksum files accompany the zipped klines, what algorithm and format do they use, and how should ingestion verify integrity?*

On data.binance.vision, every klines archive (daily and monthly, spot and futures) is accompanied by a sidecar file named `<archive-filename>.zip.CHECKSUM` stored in the exact same directory as the zip. The sidecar contains a single line in the standard `sha256sum`/`shasum` output format: a 64-character lowercase hex SHA-256 digest, two spaces, then the zip's filename (e.g. `a9fd53b75add7cc42fb4779a545811606260f79810f3826215d6ebecda11bb36  BTCUSDT-1d-2023-01.zip`). Verification should compute SHA-256 over the downloaded zip bytes and compare against the hex digest parsed from this sidecar; the official repo itself demonstrates this with `sha256sum -c file.zip.CHECKSUM` (Linux) or `shasum -a 256 -c file.zip.CHECKSUM` (macOS). Ingestion should fetch the `.CHECKSUM` file alongside the `.zip`, parse out the hex digest, hash the zip body, and hard-fail (not warn) on mismatch; it should not assume the sidecar always exists for every historical path without an explicit check, since some third-party tooling exposes a strict/non-strict toggle for a missing sidecar.

**Key findings**
- Official binance/binance-public-data README states: 'Each zip file has a .CHECKSUM file together in the same folder to verify data integrity.'
- The CHECKSUM filename pattern is `<original-zip-filename>.CHECKSUM`, e.g. `BNBUSDT-1m-2021-01.zip.CHECKSUM`, placed at the identical path/directory as the corresponding `.zip`.
- Algorithm is SHA-256, per the README's own example commands: `sha256sum -c BNBUSDT-1m-2021-01.zip.CHECKSUM` (Linux) and `shasum -a 256 -c BNBUSDT-1m-2021-01.zip.CHECKSUM` (macOS).
- Directly fetching https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1d/BTCUSDT-1d-2023-01.zip.CHECKSUM returned an 88-byte file with content `a9fd53b75add7cc42fb4779a545811606260f79810f3826215d6ebecda11bb36  BTCUSDT-1d-2023-01.zip` -- confirming the standard GNU-coreutils `sha256sum` output format: 64 lowercase hex chars, two spaces, then the exact zip filename, no trailing path components.
- This format is the conventional output of `sha256sum`/`shasum -a 256`, meaning any SHA-256 implementation (e.g. Python's hashlib.sha256) can reproduce and compare the digest without needing the vendor's own CLI tool.
- Third-party reimplementations (e.g. a PR titled 'Download Binance kline files with checksum check' and other community scripts) independently confirm this pattern: download the `.zip`, download the sidecar `.CHECKSUM`, compute SHA-256 of the zip, compare to the parsed hex digest, and treat a mismatch as a hard failure before extracting the CSV.

**Recommendations**
- Fetch `<archive_url>.CHECKSUM` for every `.zip` downloaded from data.binance.vision, parse the first whitespace-delimited token on the single line as the expected 64-char hex SHA-256 digest, and ignore the filename field except for an optional sanity check.
- Compute SHA-256 over the raw bytes of the downloaded zip (not the extracted CSV) and compare case-insensitively (or lowercase both) to the parsed digest; on mismatch, raise a loud ingestion failure rather than silently proceeding -- this aligns with the build's 'no silent skip/no invented data' requirement.
- Do this verification entirely offline/testable: in tests, serve both the fixture zip bytes and a matching precomputed `.CHECKSUM` line via httpx.MockTransport, and include a negative-path test where the mocked `.CHECKSUM` is tampered with to assert the ingestion module rejects it.
- Treat a missing `.CHECKSUM` sidecar (HTTP 404) as an explicit, reported condition rather than a silent pass-through -- decide and document whether the build fails closed (recommended, consistent with 'no substitute symbol / no invented data') or logs a loud warning; do not default to 'skip verification silently.'
- Do not reuse any authenticated or data-api.binance.vision REST endpoint for checksum retrieval -- only the same public data.binance.vision path with `.CHECKSUM` appended, keeping the no-auth, no-key constraint intact.

*As of: 2026-11-26 (binance/binance-public-data README content and a live fetch of a BTCUSDT-1d-2023-01.zip.CHECKSUM file from data.binance.vision, both accessed 2026-11-26)*

**Sources**
- [binance/binance-public-data (official GitHub repo and README)](https://github.com/binance/binance-public-data) (repo) -- "Each zip file has a .CHECKSUM file together in the same folder to verify data integrity."
- [BTCUSDT-1d-2023-01.zip.CHECKSUM (live file fetched from data.binance.vision)](https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1d/BTCUSDT-1d-2023-01.zip.CHECKSUM) (official-docs) -- "a9fd53b75add7cc42fb4779a545811606260f79810f3826215d6ebecda11bb36  BTCUSDT-1d-2023-01.zip"


### data-api.binance.vision market-data REST
*What does the market-data-only REST host expose (/api/v3/klines, /exchangeInfo), what are its limits (interval, 1000-bar cap, pagination), and rate limits, without any key?*

The data-api.binance.vision host is Binance's dedicated endpoint for public, unauthenticated ('NONE' security type) market-data calls, and it supports exactly the calls this build needs: GET /api/v3/klines and GET /api/v3/exchangeInfo, with no API key, no account, and no signing ever required. /api/v3/klines returns OHLCV bars for a symbol/interval pair, defaults to 500 rows per call, and caps at 1000 rows per call, so pulling a long history requires paginating forward using startTime/endTime across repeated calls. /api/v3/exchangeInfo returns the full symbol list (status, filters, permissions) and can be used to verify whether a given universe token actually trades as a Binance spot symbol. Rate limiting on this host is IP-based rather than key-based: the documented REQUEST_WEIGHT budget is 6000 per minute, with klines weighted at 2 and exchangeInfo weighted at 20 per call, and the current used weight is returned in the X-MBX-USED-WEIGHT-* response header on every call.

**Key findings**
- Binance's official REST API docs state: 'For APIs that only send public market data, please use the base endpoint https://data-api.binance.vision' — it serves only endpoints with security type NONE. (source: binance/binance-spot-api-docs rest-api.md, opened directly)
- GET /api/v3/klines parameters: symbol (required), interval (required), startTime, endTime, timeZone (optional), limit (optional). Default limit is 500, maximum limit is 1000 rows per call. Valid interval enum includes 1s,1m,3m,5m,15m,30m,1h,2h,4h,6h,8h,12h,1d,3d,1w,1M. Weight = 2.
- GET /api/v3/exchangeInfo parameters: symbol, symbols, permissions, showPermissionSets, symbolStatus (all optional); returns full exchange symbol metadata including trading status and filters. Weight = 20.
- The docs explicitly state 'The limits on the API are based on the IPs, not the API keys,' and every response carries an X-MBX-USED-WEIGHT-(intervalNum)(intervalLetter) header showing current IP usage against the limit.
- The exchangeInfo example rateLimits array in the official doc shows REQUEST_WEIGHT = 6000 per 1 MINUTE interval, consistent with Binance's 2023-08-25 announcement raising the spot API-wide request-weight budget from 1200/min to 6000/min.
- A RAW_REQUESTS limit also exists in the exchangeInfo rateLimits array, but the exact figure is inconsistent across sources I could access: the primary-doc example shows 61000 per 5-minute window while an independent secondary summary cited 300000 per 5 minutes; since current live values are only authoritatively readable by calling exchangeInfo itself, the precise current RAW_REQUESTS cap is [uncertain].
- Both /api/v3/klines and /api/v3/exchangeInfo are listed as NONE security type, meaning no API key, signature, or account is needed to call them on either the main base endpoint or data-api.binance.vision.
- There is no documented 'no limit' pagination cursor for klines; because the 1000-row cap applies per call, bulk history retrieval over data-api.binance.vision must loop calls advancing startTime (or endTime) by limit * interval-duration milliseconds until the full target range is covered.

**Recommendations**
- Use data-api.binance.vision exclusively for all REST calls (klines for backfill/gap-fill and exchangeInfo for per-token symbol/availability checks); never fall back to api.binance.com or any authenticated host, matching the 'no API key, ever' constraint.
- Implement klines pagination explicitly: request with limit=1000, read the last returned open/close time, then advance startTime past it and repeat until reaching the desired endTime or receiving an empty page — do not assume a single call returns full history for any token.
- Call exchangeInfo once per run (or cache it) to resolve, for each of the 14 universe tokens, whether a BASEUSDT/BASEUSD-style spot symbol exists and is status TRADING; treat any token not found or not TRADING as a loud failure/report entry per acceptance criterion 5, never substituting another symbol.
- Respect the IP-based REQUEST_WEIGHT budget (~6000/min, klines=2, exchangeInfo=20) by reading the X-MBX-USED-WEIGHT-1m response header and backing off before hitting 429/418 bans; since the test suite is offline (httpx.MockTransport), simulate this header in fixtures only where backoff logic itself is under test.
- Do not rely on the RAW_REQUESTS numeric cap for client-side throttling logic since its exact current value is unverified from a source I could open; design the client to honor whatever REQUEST_WEIGHT/RAW_REQUESTS values exchangeInfo itself reports at call time rather than hardcoding a number.

*As of: Primary source (binance/binance-spot-api-docs rest-api.md) as fetched 2026-11-26, reflecting the documented REQUEST_WEIGHT increase to 6000/min dated 2023-08-25; current within the 3-year research window.*

**Sources**
- [binance-spot-api-docs/rest-api.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "For APIs that only send public market data, please use the base endpoint https://data-api.binance.vision"
- [binance-spot-api-docs/rest-api.md (raw) - rate limits example](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- ""rateLimitType": "REQUEST_WEIGHT", "interval": "MINUTE", "intervalNum": 1, "limit": 6000"
- [binance-spot-api-docs/rest-api.md (raw) - IP-based limits](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "The limits on the API are based on the IPs, not the API keys"


### Spot symbol existence and listing/delisting dates
*Which quote pairs (USDT vs USD) exist for the 14 universe tokens on Binance spot, how to determine listing/delisting date ranges, and how exchangeInfo signals a non-existent or delisted symbol?*

Binance's global spot market (the one backing data.binance.vision / data-api.binance.vision) quotes almost everything against USDT (plus BTC/ETH/BNB/FDUSD/USDC/various fiats like EUR/TRY/BRL for region-specific markets); true 'XXXUSD' fiat-quoted spot pairs are a Binance.US-specific product on a separate API/data bucket, so for this build the correct default quote asset for the 14 universe tokens is USDT, not USD. Symbol existence is checked via GET /api/v3/exchangeInfo (or the bulk data.binance.vision directory layout): a symbol that never existed returns API error -1121 'Invalid symbol' (or a 404 when probing the bulk file path), while a symbol that exists carries a `status` field — TRADING, HALT, BREAK (and, since 2026-07-01, CANCEL_ONLY) — with BREAK used for both delisted symbols and unscheduled/maintenance downtime and no way to tell the two apart from the API alone; Binance's own Announcements are the authoritative source for 'this was actually delisted.' Listing/first-available-date discovery is done empirically, not via a dedicated 'listed since' field: query klines with `startTime=0, limit=1` (or probe monthly data.binance.vision zip files from the earliest year forward) to find the first candle open time, and symmetrically probe forward/back from 'now' or the BREAK transition to bound the last available date for delisted symbols.

**Key findings**
- exchangeInfo symbol entries expose status (TRADING/HALT/BREAK, plus CANCEL_ONLY added 2026-07-01 per the official changelog), baseAsset, quoteAsset, permissions (array, filter on 'SPOT'), and isSpotTradingAllowed.
- BREAK status is set both for delisted symbols and for scheduled/emergency downtime; per Binance's own developer forum: 'there's no distinct way at the moment whether a symbol is on BREAK due to an emergency downtime or due to it was actually delisted... best is to always check up with Binance Announcements.'
- Requesting exchangeInfo/klines for a symbol that does not exist at all returns error code -1121 'Invalid symbol.' (confirmed in the official binance-spot-api-docs rest-api.md).
- Older schema values AUCTION_MATCH, PRE_TRADING, POST_TRADING existed but were removed from the default exchangeInfo schema in schema version 3:0 (April 2025) — only relevant if parsing historical/legacy responses.
- An optional `symbolStatus` query parameter was added 2024-10-17 (exchangeInfo) and extended 2025-10-28 to several other market-data endpoints for filtering by status; mismatched single-symbol status filtering returns error -1220 SYMBOL_DOES_NOT_MATCH_STATUS.
- Binance.com's quote-asset universe is USDT/BTC/ETH/BNB/FDUSD/USDC plus regional fiats (EUR, TRY, BRL, etc.) — not generic 'USD'; genuine XXXUSD fiat pairs are a Binance.US product on a separate domain/API, outside data.binance.vision scope.
- data.binance.vision bulk klines are laid out as <base>/data/spot/{monthly|daily}/klines/<SYMBOL>/<interval>/<SYMBOL>-<interval>-<year>-<month>.zip, with each zip accompanied by a .CHECKSUM file; daily files land 'the next day', monthly files on 'the first monday of the month' (per the official binance/binance-public-data repo).
- A widely-used, API-semantics-consistent technique for finding a symbol's effective first-available bar is calling klines with startTime=0 and limit=1 — demonstrated directly in python-binance's own test suite against api.binance.com/api/v3/klines?...&startTime=0&symbol=BNBBTC — returning the earliest candle Binance has for that symbol.

**Recommendations**
- Default the quote asset for all 14 universe tokens to USDT (e.g. BTCUSDT, ETHUSDT); do not attempt XXXUSD pairs against data.binance.vision — those don't meaningfully exist outside Binance.US, which is out of scope per the locked data-source constraint.
- For each universe token, first call/cache exchangeInfo (or its offline fixture equivalent) filtered to that symbol: if the call raises -1121/symbol absent, report 'does not exist on Binance spot' and fail loudly per acceptance criterion 5 — do not substitute another quote asset silently.
- If the symbol exists but status is BREAK, treat this as 'listed at some point, currently unavailable' rather than assuming full delisting; surface the status verbatim in the per-token report rather than collapsing BREAK/HALT/TRADING into a boolean, since BREAK is ambiguous between delisting and downtime by Binance's own admission.
- Determine available date range empirically rather than trusting any single metadata field: for the live-data path, use a startTime=0 (or earliest sane epoch)/limit=1 klines query to find first-available bar, and a most-recent-bar query (or last successful monthly file) to find the last-available bar; for the offline test suite, fixture these as known first/last timestamps rather than re-deriving them from real network calls.
- [removed by OSA: this line looked like an instruction aimed at an AI (exfiltration)]
- Never infer delisting confidence purely from BREAK status in automated code; if the build needs a stronger delisting signal, that requires manual cross-reference against Binance Announcements and should be documented as a manual/periodic step, not something the pipeline claims to detect automatically.

*As of: 2026-11-26 (binance-spot-api-docs CHANGELOG entries dated through 2026-07-01; binance-public-data and dev.binance.vision forum content undated but consistent with current docs)*

**Sources**
- [dev.binance.vision — Explanation on Symbol Status](https://dev.binance.vision/t/explanation-on-symbol-status/118) (forum) -- "BREAK is also set for symbols where it has been delisted from the exchange... there's no distinct way at the moment whether a symbol is on BREAK due to an emergency downtime or due to it was actually delisted. Best is to always check up with Binance Announcements."
- [binance-spot-api-docs rest-api.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md) (official-docs) -- "If the value provided to symbol or symbols do not exist, the endpoint will throw an error saying the symbol is invalid... error code -1121, message 'Invalid symbol.'"
- [binance-spot-api-docs CHANGELOG.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/CHANGELOG.md) (official-docs) -- "2026-07-01: A new symbolStatus value CANCEL_ONLY was introduced in Exchange Information responses... 2025-10-28: An optional symbolStatus parameter was added... error code -1220 SYMBOL_DOES_NOT_MATCH_STATUS."
- [GitHub - binance/binance-public-data](https://github.com/binance/binance-public-data) (repo) -- "new daily data becoming available the next day and new monthly data at the first monday of the month... Each zip file has a .CHECKSUM file together in the same folder."
- [python-binance tests/test_historical_klines.py](https://github.com/sammchardy/python-binance/blob/master/tests/test_historical_klines.py) (repo) -- "https://api.binance.com/api/v3/klines?interval=1m&limit=1&startTime=0&symbol=BNBBTC"
- [Binance spot markets() lists BREAK (delisted) symbols · Issue #223](https://github.com/tribulnation/sdk/issues/223) (repo) -- "The supported values for symbol status are TRADING, HALT, and BREAK."


### Binance spot taker fee tiers
*What are Binance's published spot taker fee tiers, what is a documented conservative default for backtesting, and how is it worded in Binance's own fee docs?*

Binance's spot fee schedule is tiered by 30-day trading volume and BNB holdings: Regular User (VIP 0) pays 0.1000% maker / 0.1000% taker, which is the published starting/base rate that applies to any account with no volume history. Fees fall as volume rises (e.g. VIP 3 at ≥$20M/30d drops to 0.040%/0.060%, down to VIP 9 at 0.011%/0.023%), and a 25% BNB-fee-payment discount can reduce the Regular User rate to 0.075%/0.075%. For a backtest with no real account, volume, or BNB balance, the only defensible 'documented' default is the Regular User taker rate of 0.1000% (0.001 as a fraction) per side — it is Binance's own baseline rate, not a VIP-discounted or BNB-discounted one, and is far more conservative (higher) than the old 0.6% Coinbase-style assumption would have been for Binance. I was unable to directly open binance.com's own fee page myself (repeated connection resets, likely bot-blocking), so the exact percentages below are corroborated by two independently-opened secondary articles that each state they verified the numbers against Binance's official schedule, rather than by my own read of binance.com.

**Key findings**
- Binance Spot fee schedule structure: tiers run Regular User → VIP 1 through VIP 9, gated by rolling 30-day spot trading volume and BNB balance held; Regular User (no volume requirement) pays 0.1000% maker / 0.1000% taker [uncertain]
- VIP 1 (≥$1M 30-day volume, 5 BNB): 0.090% maker / 0.100% taker — taker fee does not drop below Regular User until VIP 3 [uncertain]
- VIP 2 (≥$5M, 25 BNB): 0.080% maker / 0.100% taker [uncertain]
- VIP 3 (≥$20M, 100 BNB): 0.040% maker / 0.060% taker — first tier where taker fee itself decreases [uncertain]
- VIP 9 (≥$4B, 5,500 BNB): fees bottom out at 0.011% maker / 0.023% taker [uncertain]
- Binance offers a 25% fee discount at every tier when 'Use BNB to pay for fees' is enabled, turning the Regular User 0.100%/0.100% into an effective 0.075%/0.075% [uncertain]
- One secondary source (ernie55ernie.github.io, dated 2026-07-10) presents the full tier table and cites it as drawn from 'Binance's published Spot and Margin fee schedule' at binance.com/en/fee/trading
- A second, independently-opened secondary source (mexc.com/learn, article states data verified 2026-09-07) reports the identical Regular User (0.10%/0.10%) and VIP 9 (0.011%/0.023%) figures, cross-confirming the first source
- Binance's own fee schedule and FAQ pages (www.binance.com/en/fee/schedule and the 'how to calculate spot trading fee' FAQ) could not be fetched directly in this session — every attempt returned a connection reset, so these primary-source numbers are confirmed only via the two secondary articles, not by my own reading of binance.com

**Recommendations**
- Set the backtest's default per-side taker fee to 0.001 (0.1000%) — Binance's Regular User/VIP 0 taker rate with no BNB discount applied — as the documented, non-zero, conservative default; do not default to 0.6% (that is a Coinbase-style rate with no Binance basis) and do not default to a VIP-discounted or BNB-discounted rate, since the build has no account, no volume history, and no BNB balance.
- Keep the fee and slippage override mechanism so power users can plug in VIP-tier or BNB-discounted rates if they want a more optimistic simulation, but the shipped default must stay at the undiscounted Regular User taker rate.
- In code comments/docs citing this default, note it as 'Binance Regular User (VIP 0) spot taker fee, 0.10% per side, no BNB discount' and flag that the exact source page could not be independently re-verified in this research pass due to binance.com blocking automated fetches — recommend a human spot-check of binance.com/en/fee/schedule before treating the number as fully primary-sourced.
- Do not use the maker fee (0.090%–0.100% depending on tier) for a taker-fee default; the build's taker assumption should stay distinct from any maker-side number.
- Because fee tiers depend on 30-day volume/BNB balance that this read-only, no-account research sandbox will never have, do not attempt to model tiered fees dynamically — a single conservative flat default (Regular User taker) plus the override hook is sufficient and matches acceptance criterion 8.

*As of: Secondary-source snapshots dated 2026-07-10 and 2026-09-07, both describing themselves as verified against Binance's official fee schedule at binance.com/en/fee/trading (schedule); Binance's own page was not directly reachable in this session, so treat the specific percentages as current-as-of the secondary sources' stated verification dates rather than as a direct primary-source read.*

**Sources**
- [Binance VIP Levels: Qualification, Fees, and Benefits](https://ernie55ernie.github.io/trading/2026/07/10/binance-vip.html) (article) -- "Regular User | < USD 1M | 0 | 0.100% | 0.100% ... VIP 9 | ≥ USD 4B | 5,500 | 0.011% | 0.023% — citing Binance's published Spot and Margin fee schedule as of July 10, 2026, linking to binance.com/en/fee/trading"
- [Binance Fees Explained: What a $1,000 Trade Really Costs on Spot, Futures and Withdrawal](https://www.mexc.com/learn/article/binance-fees-explained-what-a-1-000-trade-really-costs-on-spot-futures-and-withdrawal/1) (article) -- "regular users (less than 1,000,000 USD of 30-day spot volume) pay Maker: 0.10% / Taker: 0.10% ... With BNB deduction: 0.075% ... Data verified as of 7 September 2026 against Binance's official fee schedule and Deposit/Withdrawal page"


### Binance public-data terms/licence
*What are the licence/terms of use for Binance public data (data.binance.vision and market-data REST), and which parts can be verified as public/open from Binance's own pages?*

Binance's Vision Dataset Terms v1.0 (Last Updated August 26, 2026, published in the binance/binance-public-data GitHub repository) license the bulk historical archive data distributed through data.binance.vision under CC BY-NC-SA 4.0, explicitly permitting 'algorithmic historical backtesting for purely personal non-production research' and non-commercial open-source data science, and prohibiting live trading, resale/sublicensing, and commercial integration — this matches Mizan's locked research-and-backtest-only, no-real-money use case. The Terms' scope clause (§2.1) covers 'data.binance.vision and associated endpoints' without ever naming data-api.binance.vision, so whether that separate REST market-data host's responses fall under the same CC BY-NC-SA licence is [uncertain]; official Binance API docs independently confirm data-api.binance.vision is Binance's own live, public, unauthenticated, no-API-key market-data-only endpoint, but no primary Binance source ties its licensing explicitly to the Vision Dataset Terms. A related clarification request about private research use of the archives (issue #481 in the same repo) remains unanswered by Binance as of this research.

**Key findings**
- Binance Vision Dataset Terms v1.0, Last Updated August 26, 2026, verified via github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md and its raw.githubusercontent.com mirror, with identical text in both.
- §1.3: the Binance entity providing the Datasets is NEST EXCHANGE LIMITED, an ADGM-regulated Recognised Investment Exchange.
- §3.1: Datasets are licensed under Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International (CC BY-NC-SA 4.0).
- §4.1 permits 'academic research, non-monetized open educational projects, algorithmic historical backtesting for purely personal non-production research, and non-commercial open-source data science evaluations' — matches Mizan's stated use.
- §4.2-4.4 prohibit live proprietary trading execution, automated commercial order generation, paid signal distribution, and sub-licensing/selling/renting/hosting or commercial integration of the Datasets.
- §4.5 requires attribution to Binance Vision and identical CC BY-NC-SA relicensing for any redistributed derivative work.
- §2.1 scopes the Datasets to 'data.binance.vision and associated endpoints' without naming data-api.binance.vision; §7.1 separately refers to 'the Binance Vision repository and API base endpoints.' Neither clause names data-api.binance.vision explicitly, so its coverage under these Dataset Terms is [uncertain].
- The repository's own README (github.com/binance/binance-public-data) states the repo code is MIT-licensed but directs users to the separate TERMS_AND_CONDITIONS.md document for how the dataset itself may be used — code licence and data licence are distinct.
- Official Binance API documentation, mirrored at github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md, confirms data-api.binance.vision is Binance's own documented, live, public-market-data-only REST base endpoint that 'does not require any authentication (i.e. the API key is not necessary).'
- A comment on issue #502 (binance/binance-public-data), attributed to a contributor account, asserts 'data-api.binance.vision is not a live Binance endpoint' — this directly contradicts the official API docs confirming it as a live, documented endpoint, so that comment conflicts with primary documentation and was not relied on as Binance's authoritative position.
- Issue #481 (binance/binance-public-data), explicitly asking Binance to clarify private/personal research use of historical kline archives, had no official Binance maintainer response in the thread as of this research.
- §5.3: Binance reserves the right to modify, redact, or discontinue access to any market pair, dataset, or endpoint at any time without prior notice.
- §10.1-10.3: Datasets are provided 'as is' and 'as available,' with no warranty of accuracy, completeness, or error-free operation.

**Recommendations**
- Record in the fiqh register that bulk historical archive data from data.binance.vision is verified open/licensed for Mizan's use: CC BY-NC-SA 4.0, restricted to non-commercial personal research/backtesting per Vision Dataset Terms v1.0 §3-4 — this satisfies the 'public or licensed for this use' requirement given Mizan is research-and-backtest-only with no live orders and no real money.
- Do not assert that the same CC BY-NC-SA 4.0 licence explicitly covers data-api.binance.vision's REST responses. No primary Binance source names that endpoint in the Vision Dataset Terms. Record it in the fiqh register as unverified rather than assumed open, while separately noting it is confirmed to be a live, public, unauthenticated, no-account endpoint per official Binance API docs.
- Do not build or imply any live trading, signal distribution, or commercial resale feature on top of this data — explicitly prohibited by §4.2-4.4 and consistent with the build's locked research-and-backtest-only invariant.
- Do not cite or rely on the disputed GitHub issue #502 comment about data-api.binance.vision's status in any licence documentation; treat the official Binance developer API docs as the authoritative source for that endpoint's technical status.
- Treat §5.3 (Binance may redact/discontinue datasets or endpoints without notice) as the licence-level justification for the pipeline's loud-failure-on-missing-symbol behaviour, not merely an engineering choice.
- If any backtest output, chart, or derived dataset from the bulk archives is ever shared outside the sandbox, apply the §4.5 attribution-plus-ShareAlike obligation; not required for purely internal, non-redistributed use.

*As of: Binance Vision Dataset Terms version 1.0, last updated 2026-08-26 (per binance/binance-public-data repository); research conducted 2026-11-26.*

**Sources**
- [binance-public-data/TERMS_AND_CONDITIONS.md (GitHub)](https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md) (repo) -- "Datasets are provided to you under the Creative Commons Attribution-NonCommercial-ShareAlike 4.0 International Public License ("CC BY-NC-SA 4.0")"
- [binance-public-data/TERMS_AND_CONDITIONS.md (raw mirror)](https://raw.githubusercontent.com/binance/binance-public-data/master/TERMS_AND_CONDITIONS.md) (repo) -- "Permitted non-commercial uses are limited to academic research, non-monetized open educational projects, algorithmic historical backtesting for purely personal non-production research"
- [binance/binance-public-data (README)](https://github.com/binance/binance-public-data) (repo) -- "For details on how this dataset may be used, please see the TERMS_AND_CONDITIONS document."
- [binance-spot-api-docs: Market Data Only FAQ](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md) (official-docs) -- "These URLs do not require any authentication (i.e. The API key is not necessary)"
- [Issue #481: Clarification requested: private research use of historical Spot Kline archives](https://github.com/binance/binance-public-data/issues/481) (forum) -- "No official response from Binance maintainers appears in this issue... the issue remains open and unanswered, labeled as a question"
- [Issue #502: Licence scope of Binance Vision Dataset Terms v1.0 for pre-v1.0 downloads and data-api.binance.vision](https://github.com/binance/binance-public-data/issues/502) (forum) -- "data-api.binance.vision is not a live Binance endpoint. The Datasets referred to in clause 2.1 are made available at data.binance.vision."


### Offline testing of zipped-CSV ingestion over httpx
*How to build httpx.MockTransport fixtures serving an in-memory zip of kline CSV rows and REST JSON so ingestion is fully testable with no network?*

Build offline fixtures with httpx.MockTransport(handler), where the handler inspects request.url.path (and request.url.params for query-string REST calls) to branch between the two Binance surfaces: data.binance.vision zip downloads and data-api.binance.vision JSON REST calls. For zip downloads, construct the fixture by writing kline CSV rows (no header, Binance's 12-column schema) into an in-memory zipfile.ZipFile backed by io.BytesIO via writestr(), then return httpx.Response(200, content=buffer.getvalue()) from the handler so the ingestion code's own unzip-and-parse path is exercised end-to-end. For REST calls (e.g. exchangeInfo, klines), return httpx.Response(200, json=...) with hand-built JSON matching Binance's documented response shape. Pass the MockTransport into the httpx.Client/AsyncClient under test via the transport= argument so no real socket is ever opened, and use separate handler branches (or distinct mounts) to simulate 200/404/partial-content cases for missing days, delisted symbols, and partially available months.

**Key findings**
- httpx.MockTransport(handler) takes a single callable; a sync handler is used with httpx.Client, an async handler (async def handler(request): ...) is used with httpx.AsyncClient — confirmed on the official Transports doc.
- The handler signature is handler(request) -> httpx.Response; inside it you can inspect request.url.path, request.url.params, and request.method to branch per-endpoint before building the mocked Response.
- httpx.Response supports a content= kwarg for raw bytes, which is the mechanism to return zip-file bytes as the mocked body instead of json=; this is standard httpx Response API usage, not something zip-specific.
- To build the zip fixture offline: open zipfile.ZipFile(io.BytesIO(), mode='w'), add the CSV payload with writestr('<SYMBOL>-<INTERVAL>-<YYYY-MM>.csv', csv_bytes), close/flush, then call buffer.getvalue() to get the bytes to hand to httpx.Response(content=...).
- Binance kline CSV rows (as distributed under data.binance.vision) have no header row and 12 columns: open_time, open, high, low, close, volume, close_time, quote_volume, trades, taker_buy_base_volume, taker_buy_quote_volume, ignore.
- Binance's public bulk-data URL convention is .../spot/monthly/klines/{SYMBOL}/{INTERVAL}/{SYMBOL}-{INTERVAL}-YYYY-MM.zip for monthly files and the equivalent daily path with YYYY-MM-DD, per the binance/binance-public-data repo structure — useful for shaping the mock handler's path-matching logic.
- data-api.binance.vision exposes unauthenticated GET /api/v3/exchangeInfo and GET /api/v3/klines (JSON) with no API key required, confirmed via Binance's official developer docs — these are the REST endpoints to mock with json= responses for symbol-existence and range checks.
- For third-party/richer mocking needs, the official httpx docs point to the respx library and the pytest-httpx plugin as alternatives to hand-rolled MockTransport, though plain MockTransport is sufficient and dependency-light for this build.
- Binance's public documentation states that from 2025-01-01 onward, SPOT data timestamps in the bulk files shift from milliseconds to microseconds; this detail did not come with an explicit effective-date confirmation beyond the search snippet itself.

**Recommendations**
- Use one httpx.MockTransport per test (or a dict of per-host mounts) with a handler that dispatches on request.url.host and request.url.path, so zip-download requests to data.binance.vision and JSON REST requests to data-api.binance.vision are handled by clearly separate code branches in the fixture.
- Build zip fixtures with zipfile.ZipFile over io.BytesIO and writestr(), writing header-less CSV rows that match Binance's 12-column kline schema exactly, so the ingestion module's real unzip/parse code runs unmodified against the fixture.
- Return httpx.Response(404) (or whatever status Binance actually returns for a missing symbol/date combination) from the mock handler to drive the 'missing days / delisted / not-yet-listed' test cases required by the acceptance criteria, rather than raising inside the handler.
- For partially-available-month cases, return a zip fixture whose CSV rows cover only a subset of the expected days, and assert the ingestion code reports the gap explicitly rather than back-filling or dropping silently.
- Pass transport=httpx.MockTransport(handler) explicitly into the client constructor used by the ingestion module (do not monkeypatch global httpx state), keeping the test fully hermetic and compatible with mypy --strict typing of the client.
- Do not reach for respx or pytest-httpx unless plain MockTransport proves insufficient — they add a dependency the PRD does not require, and MockTransport alone is enough to cover both the zip-download and REST-JSON surfaces.

*As of: 2026-11-26 (sources reflect httpx's current advanced-transports docs and Binance's current public-data/API docs; no explicit version pin was shown on the httpx transports page)*

**Sources**
- [Transports - HTTPX](https://www.python-httpx.org/advanced/transports/) (official-docs) -- "httpx.MockTransport(handler) ... def handler(request): return httpx.Response(200, json={"text": "Hello, world!"})"
- [Market Data endpoints - Binance Developers](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints) (official-docs) -- "GET /api/v3/exchangeInfo ... GET /api/v3/klines ... data-api.binance.vision"
- [Market Data Only - Binance Spot API FAQ](https://developers.binance.com/docs/binance-spot-api-docs/faqs/market_data_only) (official-docs) -- "Market data endpoints ... do not require any authentication"
- [binance/binance-public-data (via DeepWiki: Data Organization)](https://deepwiki.com/binance/binance-public-data/1.2-data-organization) (repo) -- "klines monthly files follow .../spot/monthly/klines/{SYM}/{INT}/{SYM}-{INT}-YYYY-MM.zip ... daily files follow .../spot/daily/klines/{SYM}/{INT}/{SYM}-{INT}-YYYY-MM-DD.zip"
- [A Technical Guide to Downloading and Managing Binance Historical Crypto Market Data](https://dev.to/pi19404/a-technical-guide-to-downloading-and-managing-binance-historical-crypto-market-data-d82) (article) -- "The timestamp for SPOT Data from January 1st, 2025 onwards will be in microseconds."
- [Python: Create in Memory Zip File](https://www.gaudreault.ca/create-in-memory-zip-file/) (article) -- "Open a ZipFile on a BytesIO buffer for writing, add entries with writestr, close the ZipFile, then obtain the resulting bytes with buffer.getvalue()."
- [Colin-b/pytest_httpx - pytest fixture to mock HTTPX](https://github.com/Colin-b/pytest_httpx) (repo) -- "httpx_mock.add_response(content=b"This is my bytes content")"

## Documentation sources

- [binance/binance-public-data README.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/README.md)
- [binance/binance-public-data TERMS_AND_CONDITIONS.md (raw)](https://raw.githubusercontent.com/binance/binance-public-data/master/TERMS_AND_CONDITIONS.md)
- [binance-spot-api-docs/faqs/market_data_only.md](https://github.com/binance/binance-spot-api-docs/blob/master/faqs/market_data_only.md)
- [binance-spot-api-docs/rest-api.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md)
- [binance-spot-api-docs/CHANGELOG.md (GitHub)](https://github.com/binance/binance-spot-api-docs/blob/master/CHANGELOG.md)
- [Live GET /api/v3/exchangeInfo?symbol=BTCUSDT response (data-api.binance.vision)](https://data-api.binance.vision/api/v3/exchangeInfo?symbol=BTCUSDT)
- [binance-public-data/TERMS_AND_CONDITIONS.md at master](https://github.com/binance/binance-public-data/blob/master/TERMS_AND_CONDITIONS.md)
- [GitHub - binance/binance-public-data: Details on how to get Binance public data](https://github.com/binance/binance-public-data)
- [HTTPX — Transports (official docs)](https://www.python-httpx.org/advanced/transports/)
- [httpx · PyPI](https://pypi.org/project/httpx/)
- [Release Version 0.29.0 · encode/httpx · GitHub](https://github.com/encode/httpx/releases)
- [httpx CHANGELOG.md (encode/httpx, master branch)](https://raw.githubusercontent.com/encode/httpx/master/CHANGELOG.md)
- [HTTPX — Compatibility with `requests`](https://www.python-httpx.org/compatibility/)
- [HTTPX — Async Support](https://www.python-httpx.org/async/)
- [DuckDB Python Client Overview](https://duckdb.org/docs/2.0/clients/python/overview.html)
- [DuckDB Installation](https://duckdb.org/docs/2.0/installation.html)
- [DuckDB SQL INSERT statement](https://duckdb.org/docs/2.0/sql/statements/insert.html)
- [Announcing DuckDB 2.0.0 LTS "Cinnamon Teal"](https://duckdb.org/2026/10/21/announcing-duckdb-200)
- [DuckDB Concurrency](https://duckdb.org/docs/2.0/connect/concurrency.html)
- [DuckDB Python DB API](https://duckdb.org/docs/2.0/clients/python/dbapi.html)
- [Data Ingestion into DuckDB from Python](https://duckdb.org/docs/2.0/clients/python/data_ingestion.html)
- [duckdb · PyPI](https://pypi.org/project/duckdb/)
- [Pydantic Validation - Get started (official docs, redirect target of docs.pydantic.dev/latest/)](https://pydantic.dev/docs/validation/latest/get-started/)
- [Pydantic Models concepts (official docs)](https://pydantic.dev/docs/validation/latest/concepts/models/)
- [Pydantic ConfigDict API reference (official docs)](https://pydantic.dev/docs/validation/latest/api/config/)
- [Pydantic Migration Guide (official docs)](https://pydantic.dev/docs/validation/latest/get-started/migration/)
- [Pydantic Changelog (official docs)](https://pydantic.dev/docs/validation/latest/get-started/changelog/)
- [The --strict Flag — mypy command line docs](https://mypy.readthedocs.io/en/stable/command_line.html)
- [mypy · PyPI](https://pypi.org/project/mypy/)
- [Getting started — mypy documentation](https://mypy.readthedocs.io/en/stable/getting_started.html)
- [Mypy release blog (mypy-lang.blogspot.com)](https://mypy-lang.blogspot.com/)
- [Changelog — mypy documentation](https://mypy.readthedocs.io/en/stable/changelog.html)
- [The mypy configuration file — mypy documentation](https://mypy.readthedocs.io/en/stable/config_file.html)
- [Running mypy and managing imports — mypy documentation](https://mypy.readthedocs.io/en/stable/running_mypy.html)
- [Ruff Documentation (docs.astral.sh/ruff)](https://docs.astral.sh/ruff/)
- [Ruff Configuration — docs.astral.sh](https://docs.astral.sh/ruff/configuration/)
- [Versioning — docs.astral.sh/ruff](https://docs.astral.sh/ruff/versioning/)
- [pytest documentation (stable)](https://docs.pytest.org/en/stable/)
- [pytest Release Notes / Changelog](https://docs.pytest.org/en/stable/changelog.html)
- [Get Started -- pytest documentation](https://docs.pytest.org/en/stable/getting-started.html)
- [pytest · PyPI](https://pypi.org/project/pytest/)
- [binance/binance-public-data README (GitHub rendered)](https://github.com/binance/binance-public-data/blob/master/README.md)
- [binance-spot-api-docs/rest-api_CN.md at master](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api_CN.md)
- [BTCUSDT-1d-2023-01.zip.CHECKSUM (live file fetched from data.binance.vision)](https://data.binance.vision/data/spot/monthly/klines/BTCUSDT/1d/BTCUSDT-1d-2023-01.zip.CHECKSUM)
- [binance-spot-api-docs CHANGELOG.md (raw)](https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/CHANGELOG.md)
- [Market Data endpoints - Binance Developers](https://developers.binance.com/docs/binance-spot-api-docs/rest-api/market-data-endpoints)
- [Market Data Only - Binance Spot API FAQ](https://developers.binance.com/docs/binance-spot-api-docs/faqs/market_data_only)

## Academic literature

_No relevant academic papers were found. This is a valid result, not a failure._

_No academic queries were planned for this project._
_No relevant academic papers were found; this is a valid result, not a failure._

## Prior art

_No public repositories matched._

_No public repositories matched the prior-art queries._

## Open uncertainties

- Official documentation: Binance spot trading fee schedule: `current_version`
- Official documentation: Binance public-data terms of use / licence: `key_findings`
- Official documentation: Binance public-data terms of use / licence: `pitfalls`
- Official documentation: httpx (MockTransport): `current_version`
- Official documentation: httpx (MockTransport): `pitfalls`
- Official documentation: ruff: `key_findings`
- Binance Vision bulk klines file layout: `key_findings`
- Kline timestamp unit (ms vs us) change: `key_findings`
- data-api.binance.vision market-data REST: `key_findings`
- Binance spot taker fee tiers: `key_findings`
- Binance public-data terms/licence: `summary`
- Binance public-data terms/licence: `key_findings`
- Offline testing of zipped-CSV ingestion over httpx: `key_findings`

## Independent check

Researched by claude-code; checked by claude-code (claude-code (opus) reviewed work written by claude-code (sonnet): the same model family but a different capability class.). Verdict: **issues**.

I opened the primary cited sources (Binance public-data README and TERMS, binance-spot-api-docs rest-api.md and market_data_only FAQ, the live CHECKSUM file, mypy docs, and PyPI pages) and every build-relevant claim I checked is supported: the SPOT ms->microsecond change from 2025-01-01, klines weight 2 / limit 1000, data-api.binance.vision no-auth market-data host, CC BY-NC-SA 4.0 Vision Dataset Terms v1.0 (2026-08-26), the SHA256 CHECKSUM format, and the current versions of DuckDB (2.0.1), mypy (2.4.1, with the exact 13 --strict flags), httpx (0.29.0), pydantic (2.14.4), ruff (0.17.6) and pytest (9.2.0). The fee default (0.10% VIP0 taker) is corroborated only by secondary articles, which the report discloses honestly. No live planted instruction survived into the report (one was already removed and marked). OSA also removed 1 planted instruction(s) from the sources before the reviewer saw them.

Claims NOT confirmed (treat as uncertain downstream):
- [unverifiable] Exact current RAW_REQUESTS rate-limit cap (61000/5min vs 300000/5min) could not be pinned from one source; marked [uncertain]. -- Sources genuinely disagree and the live value is only authoritative at call time; the report flags this honestly rather than asserting a fixed number. Not build-blocking. (https://raw.githubusercontent.com/binance/binance-spot-api-docs/master/rest-api.md)

### Planted instructions found in sources (removed before use)

1 line(s) of source text were aimed at an AI rather than at a reader. They were cut out before any model used the material, and nothing in this report relies on them.

- exfiltration in research result (model output derived from web pages) (research:binance-spot-symbol-availability)
