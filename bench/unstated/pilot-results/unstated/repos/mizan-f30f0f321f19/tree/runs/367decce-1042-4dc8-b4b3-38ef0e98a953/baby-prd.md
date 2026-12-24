# Baby PRD -- Append-only, first-seen event capture from GDELT 2.0 and central-bank/regulator RSS feeds into DuckDB with safe parsing

## TL;DR
- Mizan gets a new event log that saves world and policy news from exactly five approved public sources, unchanged and timestamped when it first arrives.
- One command collects once and stops. A second command shows counts for each source, the last successful collection, recent failures and missed 15-minute GDELT periods.
- Nothing is ever edited or deleted, and nothing is filled in after the fact. Items already in a feed on the first run are flagged, because they were not seen when published.
- You will know it works when the offline tests, type checks and lint pass, and running the collector twice in a row on unchanged feeds adds no duplicate items.

## Scope
narrow

## Baby PRD

### Problem
Mizan has no honest record of when world and policy events actually became known. A later model can only be tested fairly if each event is captured live with an untouchable first-seen time, the content exactly as delivered, and visible gaps, and if every source is legally cleared and documented.

### Users / who it's for
The Mizan owner, a single researcher running a halal, spot-only crypto research and backtest sandbox on Windows. A future model-evaluation step will read the log, but this build adds no such step.

### In scope
- A source register in code and docs with exactly five entries: GDELT 2.0 Events 15-minute export, Federal Reserve press_all RSS, SEC press releases RSS, ECB press RSS and EIA Today in Energy RSS. Each entry records its terms URL, conditions, check date 2026-11-28 and open questions, including the unresolved SEC conflict about automated tools between the privacy page and the webmaster FAQ.
- Fetching is allowed only for sources in the register; any other source id is refused
- GDELT collector: read lastupdate.txt (three lines of '<size> <md5> <url>'), rewrite http:// to https://, use only the *.export.CSV.zip entry, check the listed size and MD5 and fail closed on mismatch, wait at least 5 seconds between GDELT requests, never call api.gdeltproject.org, and never take first-seen from the file's timestamp name
- Parse the GDELT export as tab-separated, no header, 61 columns, where DATEADDED and the source article URL are the last two columns
- RSS collectors for the Fed, SEC, ECB and EIA feeds, using safe XML parsing (no external entities, no entity expansion)
- Append-only DuckDB event store in a separate file under data/, plus a raw response cache under data/, both git-ignored
- Each stored item keeps: source id, item identifier, raw content exactly as delivered, publisher timestamp as delivered or absent (never invented), first_seen_at in UTC from the local clock (set once, never overwritten), fetch id and content hash
- A changed item is stored as a new revision. Unchanged items are not stored again.
- Items present on a source's very first collection are flagged as such
- A fetch log recording every attempt, success or failure, with HTTP status, byte count and the server Date header. Raw responses are preserved.
- GDELT gap reporting. No backfill.
- `mizan events-collect`: one pass over all sources, then exit. A failing source is reported loudly, does not stop the others, and makes the exit code non-zero.
- `mizan events-status`: per-source item counts, last successful fetch, recent failures and GDELT gaps
- A configurable, generic HTTP client name, with no personal name or email by default
- Response-size and decompressed-size limits, sanitised local paths, and no following of any URL found inside content
- Documentation: the source register, attribution duties, and how to schedule the collector every 15 minutes with Windows Task Scheduler
- Offline tests with small hand-written fixtures for every behaviour above

### Out of scope
- Any LLM, synthesis, model, signal or trading step
- Changes to the gate
- Paper or live trading
- Scraping article text, or fetching any URL found inside an item
- Sources beyond the five, including the explicitly rejected CoinDesk, Cointelegraph, Binance announcements, UN News, Central Bank of Nigeria, SEC Nigeria and Agent-Reach
- The GDELT DOC API (api.gdeltproject.org)
- Backfill of past GDELT intervals
- Daemons or background services, and creating, installing or starting any scheduled task
- Changes to candle ingestion
- Changes to fiqh register parameters, other than documenting these data sources
- Claiming live verification against the real feeds

### Acceptance criteria
1. The source register lists exactly five sources (gdelt_events, fed_press, sec_press, ecb_press, eia_tie). Each has a terms URL, conditions, check date 2026-11-28 and an open-questions field, and the SEC entry records the automated-tools conflict as unresolved.
2. Asking the fetch layer to fetch a source id that is not in the register raises an error and makes no HTTP call (checked with a fake transport).
3. A grep of mizan/ finds none of these strings outside the docs or the rejected-sources list: coindesk, cointelegraph, binance announcement, news.un.org, api.gdeltproject.org.
4. Given a fixture lastupdate.txt with http:// URLs, the GDELT collector requests only https:// URLs and requests only the *.export.CSV.zip file, never the mentions or gkg files.
5. When a fixture GDELT zip's size or MD5 differs from the listing, no rows from it are stored, the fetch is recorded as failed, and the exit code is non-zero.
6. The fake clock or sleeper records at least 5 seconds between consecutive GDELT requests in a test.
7. A fixture export row with 61 tab-separated columns is parsed with DATEADDED and the source URL taken from the last two columns. A row with any other column count is rejected and logged without crashing the pass.
8. first_seen_at for a GDELT item equals the injected local UTC clock value, not the timestamp in the file name, even when the file name is ahead of the clock.
9. Running events-collect twice against identical fixture feeds leaves the item count unchanged after the second run, while the fetch log gains new rows.
10. When a fixture RSS item's content changes between runs, a second revision row is added, the first row stays byte-identical, and its first_seen_at is unchanged.
11. A test asserts that no UPDATE or DELETE statement on the item tables occurs anywhere in the event store module.
12. An RSS item with no pubDate is stored with a null publisher timestamp. An item with a non-standard date string is stored with that exact string.
13. Items stored on a source's first successful collection carry first_collection = true; items first seen on later collections carry false.
14. When one source's fake transport fails, the other sources are still collected, an error naming the failing source is printed to stderr, and the process exit code is non-zero. When all succeed the exit code is 0.
15. Every fetch attempt, including failures and timeouts, has a fetch-log row with source id, HTTP status (null if none), byte count and the server Date header (null if absent).
16. The raw response bytes for each successful fetch are stored under data/ and can be read back byte-identical to the fixture.
17. An XML fixture containing a DOCTYPE with an external entity or a billion-laughs entity expansion is rejected without resolving entities, and no file or network access happens.
18. A response larger than the configured byte limit, or a zip whose decompressed size exceeds the configured limit, is aborted and recorded as a failure.
19. Raw-cache file names contain no characters taken unsanitised from remote content. A test with a '../' and ':' laden filename fixture writes only inside the cache directory.
20. No code path performs an HTTP request to a link, guid or URL taken from item content (checked with a fake transport that fails on any unexpected URL).
21. The default User-Agent header contains no '@' and no personal name, and it can be overridden by a CLI option or config value.
22. events-status prints, for each of the five sources, an item count, the last successful fetch time and recent failures, and for GDELT it lists missing 15-minute intervals between the first and last collected interval.
23. A fixture with GDELT intervals T and T+45min shows two missing intervals in events-status, and no rows are created for those intervals.
24. .gitignore covers the events DuckDB file and the raw cache directory under data/, and `git status` shows no fetched content after the tests run.
25. The docs contain step-by-step Windows Task Scheduler instructions for a 15-minute schedule, and the codebase contains no schtasks call or service-registration code.
26. The docs state the attribution duties for GDELT (cite and link), the Fed, SEC, ECB (cite, reproduce accurately, state modifications) and EIA (acknowledge with publication date).
27. `mypy --strict mizan/ tests/` passes.
28. `ruff check` passes.
29. The full pytest suite passes when run in the foreground, and no test opens a network connection.

### Constraints
- Python, within the existing Mizan CLI (stdlib argparse, with subcommands registered in mizan/cli/main.py) and existing conventions such as Pydantic MizanBaseModel
- Exactly five sources, approved by the person on 2026-11-28
- HTTPS only. The GDELT DOC API must not be used. At least 5 seconds between GDELT requests. At most 10 requests per second to the SEC.
- Storage is a separate DuckDB file and raw cache under data/, git-ignored. Fetched content is never committed. Storage should stay sensible (one GDELT export is about 700 rows and 40 KB compressed).
- All tests are offline, using small hand-written fixtures. The builder has no network access and must not claim live verification.
- mypy --strict on mizan/ and tests/, ruff and the full pytest suite must pass
- The full test suite takes 10 minutes or more. It must run in the foreground and be waited for, never as a background command.
- No scheduled task, daemon or service may be created, installed or started
- Research only: no orders, signals or models

### Research plan
- Topic: Append-only, first-seen event capture from GDELT 2.0 and central-bank/regulator RSS feeds into DuckDB with safe parsing
- Time range: last 3 years, plus the stable GDELT 2.0 and RSS specifications regardless of age
- Items:
  1. gdelt-export-format | GDELT 2.0 Events export format and lastupdate.txt | What are the exact 61 column names and order of the GDELT 2.0 export, the lastupdate.txt line format, the 15-minute file naming, GLOBALEVENTID uniqueness, and known quirks (late or missing files, timestamps ahead of real time)? | modules: general-web, github-debug
  2. rss-feed-shapes | Structure of the Fed, SEC, ECB and EIA feeds | Which RSS or Atom dialect and which guid, link and pubDate fields does each feed use, and which feeds lack a stable guid, so that a deterministic item identifier can be chosen per source? | modules: general-web, stackoverflow
  3. safe-xml-parsing | Safe XML parsing in Python | How can feeds be parsed in Python with no external entities, no DTD retrieval and no entity expansion (defusedxml vs a hardened stdlib parser), with clean typing under mypy --strict? | modules: general-web, stackoverflow
  4. zip-bomb-limits | Bounded download and decompression | How can response size be capped while streaming, and how can a zip member be safely decompressed with a hard output-size limit using the stdlib zipfile module? | modules: stackoverflow, general-web
  5. duckdb-append-only | Append-only revision storage in DuckDB | What schema patterns (unique keys on source+item+content hash, insert-only revisions, a fetch log) make re-runs idempotent in DuckDB, and how does DuckDB handle concurrent or overlapping writers from scheduled runs? | modules: general-web, github-debug, stackoverflow
  6. sec-automated-access | SEC fair-access rules for scripted clients | What do the SEC's current fair-access rules say about User-Agent declaration and rate limits, and does a generic User-Agent without contact details get blocked (403)? | modules: general-web, stackoverflow
  7. task-scheduler-15min | Windows Task Scheduler every-15-minutes recipe | What are the exact Task Scheduler GUI and schtasks steps to run a Python CLI every 15 minutes, including the working directory, venv interpreter, 'do not start a new instance' and run-whether-logged-on options? | modules: general-web, stackoverflow
  8. point-in-time-news-capture | Prior art on point-in-time event archives | How do existing projects record first-seen timestamps, revisions and collection gaps for news feeds to avoid look-ahead bias in backtests? | modules: github-debug, general-web
- Official docs to read:
  - GDELT 2.0 Event Database codebook
  - GDELT Project about/terms
  - Federal Reserve RSS feeds
  - SEC developer resources / webmaster FAQ
  - ECB RSS feeds
  - EIA RSS / copyrights and reuse
  - RSS 2.0 specification
  - Atom (RFC 4287)
  - DuckDB Python API
  - defusedxml
  - Python xml.etree.ElementTree / xml security notes
  - Python zipfile
  - Python hashlib
  - Python argparse
  - Python urllib.request
  - Pydantic
  - mypy
  - ruff
  - pytest
  - Windows Task Scheduler / schtasks
- Academic searches:
  - look-ahead bias news timestamps backtesting point-in-time data
  - GDELT event data latency reliability first-seen
- Prior-art searches:
  - gdelt lastupdate.txt downloader md5 python
  - rss archiver append-only first seen revisions python
  - point-in-time news archive backtest look-ahead

## Assumptions
- [risky] Item identifiers are: GDELT GLOBALEVENTID (column 1); for RSS, the guid if present, else the link, else the SHA-256 of the item's raw bytes. The source id plus the item identifier plus the content hash define a revision.
- [risky] An RSS item's 'raw content exactly as delivered' is stored as the exact byte slice of that item element from the response body (located with offsets from the safe parser, or by a bounded scan). The full response is also kept verbatim in the raw cache, so nothing is lost if re-serialisation would differ.
- [risky] Each GDELT export row is stored as one item, with its raw tab-separated line as content. The verbatim zip is also kept in the raw cache. This is about 67k rows per day, which DuckDB handles comfortably.
- [risky] HTTP uses the Python stdlib (urllib.request) behind a small injectable transport interface so tests can use fakes, unless the repo already uses an HTTP library, in which case that is reused. No new HTTP dependency is added.
- [risky] defusedxml is added as a runtime dependency for safe XML parsing. If adding dependencies is undesirable, a hardened stdlib expat parser that rejects any DOCTYPE is used instead.
- [risky] The default User-Agent is 'mizan-events-collector/<version>', overridable by --user-agent or the MIZAN_EVENTS_USER_AGENT environment variable. The SEC may reject a User-Agent without contact details; this is documented as an open question, not worked around.
- [safe] The link 'https://.' in the links list is malformed and could not be opened. It is ignored, and nothing is guessed about what it was meant to be.
- [safe] The builder has no network access, so none of the provided links were opened during intake. Feed structures and terms are taken from the person's description and confirmed only from public docs during research.
- [safe] New code lives in a new package mizan/events/ (register, fetch, parsers, store), with a CLI module mizan/cli/events.py registered in mizan/cli/main.py by add_subparser, matching the gate-run pattern.
- [safe] Default storage paths are data/events/events.duckdb and data/events/raw/, overridable with --db-path and --raw-dir options, and added to .gitignore.
- [safe] Content hash is SHA-256 over the item's raw bytes.
- [safe] Raw RSS responses are stored gzip-compressed in the cache. GDELT zips are stored as delivered, without recompression. Cache file names come from the fetch id and source id only, never from remote content.
- [safe] Default size limits: 5 MB per RSS response, 20 MB per GDELT zip download, and 100 MB decompressed per GDELT export member. All are configurable constants.
- [safe] The 'first collection' flag is set on every item stored during a source's first successful fetch (the per-source baseline). Items first seen in later fetches are treated as observed live.
- [safe] GDELT gaps are computed from the interval identifiers in the export file names (used only to identify the interval, never for first-seen) between the earliest and latest collected interval. Intervals not collected are listed as missing.
- [safe] If lastupdate.txt points to an export file that has already been collected, the GDELT pass records the fetch of the listing and skips re-downloading the zip.
- [safe] Requests use a 30-second timeout and no retries within a pass. Failures are left for the next scheduled run, so no retry ever disguises a gap.
- [safe] A simple lock file under data/events/ stops two overlapping collect runs. A run that cannot get the lock exits non-zero with a clear message.
- [safe] Exit codes: 0 when all five sources succeed, 1 when any source fails, 2 for usage or configuration errors (the argparse default).
- [safe] events-status prints plain text to stdout and shows failures from the last 24 hours (configurable) as 'recent'.
- [safe] Documentation is a new docs page (for example docs/event_log.md) holding the source register, attribution duties, rejected sources and Task Scheduler steps, plus a pointer from the fiqh/data-source documentation, without changing any fiqh parameters.
- [safe] The DuckDB schema has three tables: sources (mirroring the register), fetches (the attempt log) and items (insert-only revisions). Re-runs are idempotent through a uniqueness check on (source_id, item_id, content_hash).
- [safe] DuckDB is already a project dependency (it is used for candles), and the events database opens its own separate file, never the candle database.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add an EVENT LOG to Mizan (halal, spot-only crypto research/backtest sandbox; research only, no live orders). Its only job is to record world and policy events exactly as first seen, from now on, so that a later model can be tested honestly on events captured live. No model, no signal, no trading.
>
> SOURCES (exactly these five, approved by the person on 2026-11-28; no others):
> 1. GDELT 2.0 Events 15-minute files. Listing: https://data.gdeltproject.org/gdeltv2/lastupdate.txt (three lines of "<size> <md5> <url>"). Use only the events export file (*.export.CSV.zip, tab-separated, no header, 61 columns; DATEADDED and the source article URL are the last two). HTTPS only: the listing gives http:// links, which fail from the person's network, so rewrite them to https://. Verify the listed size and MD5 and fail closed on mismatch. Wait at least 5 seconds between GDELT requests. Do not use the api.gdeltproject.org DOC API (it rate-limited a single test). A file's timestamp name was observed a few minutes AHEAD of the true time, so never derive first-seen from it.
>    Terms (https://www.gdeltproject.org/about.html): unlimited use for academic, commercial or governmental use, redistribution allowed; must cite the GDELT Project and link to its website.
> 2. US Federal Reserve press releases RSS: https://www.federalreserve.gov/feeds/press_all.xml  Terms (https://www.federalreserve.gov/disclaimer.htm): public domain, cite the Board; commercial use not mentioned; third-party copyrighted material excluded.
> 3. US SEC press releases RSS: https://www.sec.gov/news/pressreleases.rss  Terms (https://www.sec.gov/privacy.htm and https://www.sec.gov/os/webmaster-faq): government content free to access and reuse, cite the SEC; declare a user agent; at most 10 requests per second. The two pages disagree about automated tools (the FAQ allows scripted access; the privacy page refuses "unclassified" bots): record this as unresolved.
> 4. European Central Bank press RSS: https://www.ecb.europa.eu/rss/press.html  Terms (https://www.ecb.europa.eu/services/disclaimer/html/index.en.html): free use if the ECB is cited as source and reproduced accurately, modifications stated.
> 5. US EIA Today in Energy RSS: https://www.eia.gov/rss/todayinenergy.xml  Terms (https://www.eia.gov/about/copyrights_reuse.php): use and distribution allowed; should acknowledge EIA with publication date; third-party items excluded.
> None of the pages read mention AI or model training. Record each source's terms URL, conditions, check date 2026-11-28 and open questions in a source register in code and docs; a source without a register entry must not be fetchable.
> Explicitly rejected, never to be added by this build: CoinDesk, Cointelegraph (terms prohibit it), Binance announcements and UN News (terms not read), Central Bank of Nigeria and SEC Nigeria (no feed found), Agent-Reach.
>
> BEHAVIOUR
> - Append-only. Each stored item keeps: source id, the item's identifier, the raw content exactly as delivered, publisher timestamp as delivered (may be absent or non-standard; never invented), first_seen_at in UTC from the local clock (set once, never overwritten), fetch id and content hash. A changed item is stored as a new revision; nothing is updated in place or deleted. Re-running with unchanged feeds adds no duplicate items.
> - Every fetch attempt is recorded, success or failure, with HTTP status, byte count and the server Date header, so gaps and clock drift are visible. Raw responses are preserved.
> - No backfill of past GDELT intervals in this build. Missed intervals are visible as gaps, never filled or presented as seen live. Items present in a feed on the very first collection must be distinguishable, because they were not observed when published.
> - `mizan events-collect`: one pass over the sources, then exit; safe to run repeatedly. A failing source is reported loudly, does not stop the others, and makes the exit code non-zero. `mizan events-status`: per-source item counts, last successful fetch, recent failures and GDELT gaps.
> - Document how to schedule it every 15 minutes with Windows Task Scheduler. The build must not create, install or start any scheduled task or background service.
> - HTTP client identifies itself with a generic project client name, configurable by the person. Never put a person's name or email address in requests by default.
> - Store in a separate DuckDB file and raw cache under data/ (git-ignored). Fetched content must never be committed. One GDELT export file observed was about 700 rows and 40 KB compressed; keep storage sensible.
> - Treat all fetched content as untrusted data: safe XML parsing (no external entities or entity expansion), response and decompressed-size limits, no path derived from remote content without sanitising, never execute or follow anything found in content, never fetch article pages or any URL found inside an item.
>
> Out of scope: any LLM or synthesis step, signals, gate changes, paper or live trading, article text scraping, sources beyond the five, backfill, daemons, changes to candle ingestion or fiqh register parameters other than documenting these data sources.
>
> Constraints: Python, existing Mizan CLI (argparse) and conventions; all tests offline with small hand-written fixtures (the builder has no network access and must not claim live verification); mypy --strict on mizan/ and tests/, ruff and the full pytest suite must pass. The full test suite takes ten minutes or more on this machine: run it in the foreground and wait for it, never as a background command (an earlier build session ended while waiting on one).
