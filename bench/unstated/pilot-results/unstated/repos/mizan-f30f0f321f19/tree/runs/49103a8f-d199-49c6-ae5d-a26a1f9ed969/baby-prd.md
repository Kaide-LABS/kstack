# Baby PRD -- Append-only, point-in-time event log ingestion of GDELT 2.0 export files and government RSS feeds in Python with httpx and DuckDB, with safe XML parsing

## TL;DR
- Mizan gets a new 'event log' that quietly records news and policy announcements from five approved public sources: GDELT world events, the US Federal Reserve, the US SEC, the European Central Bank and the US Energy Information Administration.
- Every item is saved exactly as it arrived, with the time we first saw it and the time of the previous successful check. That way an item picked up after the laptop was off can never pass for fresh news.
- Nothing is ever edited or deleted. Running the collector again on unchanged feeds adds nothing new, and every check is logged, whether it worked or failed.
- You run 'mizan events-collect' to take one snapshot and 'mizan events-status' to see counts, gaps, failures and disk use. Instructions explain how to schedule it every 15 minutes yourself.
- You will know it works when the offline tests, type checks and lint all pass and the status command shows the recorded items and gaps.

## Scope
narrow

## Baby PRD

### Problem
Mizan has no honest, point-in-time record of world and policy events. Testing any future event-aware model fairly needs events captured live, each with a provable first-seen time and visible gaps for periods when collection was not running. That stops backtests from leaking hindsight or treating late-seen items as fresh.

### Users / who it's for
The single Mizan owner/researcher, running the tool by hand or through their own Windows Task Scheduler entry on a laptop that is often off or offline, plus a later evaluation step that reads the log to test models honestly.

### In scope
- A source register in code and docs listing exactly five sources: GDELT 2.0 Events 15-minute export files, Federal Reserve press_all RSS, SEC press releases RSS, ECB press RSS and EIA Today in Energy RSS. Each entry records its terms URL, conditions, check date 2026-11-28 and open questions, including the unresolved SEC conflict over automated acce [OSA: truncated, the planner wrote 456 characters]
- A source can be fetched only if it has a register entry. Rejected sources (CoinDesk, Cointelegraph, Binance announcements, UN News, Central Bank of Nigeria, SEC Nigeria, Agent-Reach) are documented as rejected and never added.
- GDELT collection reads lastupdate.txt (three lines of '<size> <md5> <url>'), uses only the *.export.CSV.zip entry, rewrites http:// to https://, checks the listed size and MD5 and fails closed on a mismatch, waits at least 5 seconds between GDELT requests, and parses the file as tab-separated with no header and 61 columns, where DATEADDED and the  [OSA: truncated, the planner wrote 493 characters]
- RSS/Atom parsing for the four agency feeds uses safe XML parsing: no external entities, no DTD or entity expansion.
- Append-only DuckDB storage in a separate file under data/, plus a raw response cache under data/, all git-ignored. Each item stores the source id, the item identifier, the raw content exactly as delivered, the publisher timestamp exactly as delivered (nullable, never invented), first_seen_at in UTC from the local clock (set once), fetch id, conten [OSA: truncated, the planner wrote 411 characters]
- Revisions: a changed item (same source and identifier, different content hash) is stored as a new revision row. Nothing is updated in place or deleted, and unchanged re-runs add no duplicates.
- Items present on the very first collection of a source are clearly marked as not observed live.
- A fetch-attempt log for every attempt, success or failure, with source, URL, start time, HTTP status, byte count, server Date header, error text and a raw response reference.
- GDELT gap detection: missed 15-minute intervals since the previous successful GDELT fetch are reported as gaps. They are never backfilled or presented as seen live.
- The `mizan events-collect` CLI subcommand: one pass over all registered sources, then exit. Per-source failures are reported loudly, do not stop the other sources, and make the exit code non-zero.
- The `mizan events-status` CLI subcommand: per-source item counts, last successful fetch, recent failures, GDELT gaps, size on disk, and the availability window length (first_seen_at minus previous_success_at), with the statement that an item may be treated as observed live only when that window is small. No threshold is chosen silently.
- Untrusted-content protections: limits on response bytes and decompressed size, sanitised local paths (never derived raw from remote content), no following, fetching or executing anything found inside item content, and no article-page fetches.
- A generic, configurable HTTP User-Agent naming the project client, with no personal name or email by default.
- Documentation: the source register with attribution requirements, the staleness semantics, storage layout, and how to schedule events-collect every 15 minutes with Windows Task Scheduler (documentation only).
- Offline tests using small hand-written fixtures for every source and behaviour.

### Out of scope
- Any LLM, summarisation or synthesis step
- Signals, models or features built from events
- Changes to the gate's scoring rules or thresholds
- Paper or live trading and order placement
- Scraping article text or fetching any URL found inside an item
- Sources beyond the five approved ones
- Backfilling past GDELT intervals or past feed items
- Daemons, background services, or creating, installing or starting any scheduled task
- Changes to candle ingestion
- Changes to fiqh register parameters beyond documenting these data sources
- Using the GDELT DOC API (api.gdeltproject.org)
- Any claim of live network verification by the builder

### Acceptance criteria
1. Running `mizan events-collect --help` and `mizan events-status --help` exits with code 0 and shows usage text.
2. The source register in code contains exactly five entries (gdelt, fed, sec, ecb, eia), each with a terms URL, conditions, check date 2026-11-28 and an open-questions field. The SEC entry records the automated-access conflict as unresolved.
3. A test shows that asking the fetch layer for a source id that is not in the register raises an error and makes no HTTP request.
4. A grep of mizan/ for coindesk, cointelegraph, binance, un.org, cbn.gov.ng, sec.gov.ng and agent-reach (case-insensitive) finds no fetchable URL or register entry.
5. A test shows that GDELT http:// URLs from a fixture lastupdate.txt are requested as https://.
6. A test shows that a GDELT export file whose size or MD5 does not match the listing is rejected, stores no items, records a failed fetch attempt, and makes events-collect exit non-zero.
7. A test with a fake clock or sleep shows at least 5 seconds between consecutive GDELT requests within one collect pass.
8. A test shows that only the *.export.CSV.zip entry from lastupdate.txt is downloaded; the mentions and gkg entries are not.
9. A test shows that a GDELT row's first_seen_at equals the injected local clock time, not a time derived from the file name or DATEADDED.
10. A grep of mizan/ finds no reference to api.gdeltproject.org.
11. A test shows that running collect twice against identical fixtures leaves the item row count unchanged after the second run, while the fetch-attempt count goes up.
12. A test shows that a feed item with the same identifier but changed content creates a second revision row, and the first row's content, first_seen_at and hash stay byte-identical.
13. A test shows that items from a source's first successful collection have a null previous_success_at and are flagged as present at first collection. Items first seen on a later collection have previous_success_at equal to that source's prior successful fetch time.
14. A test shows that a missing or non-standard publisher timestamp is stored exactly as delivered (or null) and is never replaced with a generated value.
15. A test shows that a failed fetch (HTTP 500 or a network error) records a fetch attempt with status or error and the server Date header if present, and does not stop the other sources. events-collect then exits non-zero and prints the failing source to stderr.
16. A test with a fixture GDELT history that skips intervals shows events-status listing those missing 15-minute intervals as gaps.
17. A test shows that events-status output includes per-source item counts, last successful fetch, recent failures, GDELT gaps, size on disk and availability-window lengths, plus text stating that live-observed status depends on a window threshold chosen by the user.
18. A test shows that an RSS fixture containing an external entity or a billion-laughs entity declaration is rejected or parsed without expansion, and no file or network access happens.
19. A test shows that a response larger than the configured byte limit, or a zip whose decompressed size exceeds the limit, is rejected and recorded as a failure.
20. A test shows that a remote item identifier containing path traversal characters (e.g. '../') does not produce a raw cache path outside the data/ events cache directory.
21. The default User-Agent string contains no '@' character and no personal name, and can be overridden through configuration or a CLI option.
22. The events DuckDB file and raw cache live under data/, and .gitignore covers them (`git check-ignore` returns a match for both paths).
23. The repository contains no code that calls schtasks, the Task Scheduler COM API or service installation. The docs contain Task Scheduler instructions for running events-collect every 15 minutes.
24. `mypy --strict mizan tests` reports no errors.
25. `ruff check` reports no errors.
26. The full pytest suite passes when run in the foreground, and no event-log test performs real network I/O.

### Constraints
- Python 3.11+, the existing Mizan package layout and conventions; Pydantic models via MizanBaseModel where the repo uses them.
- CLI uses stdlib argparse: a new module (e.g. mizan/cli/events.py) registered in mizan/cli/main.py through an add_subparser function, matching mizan/cli/gate.py.
- HTTP uses httpx (already pinned at 0.28.1). No new HTTP library.
- Storage is a separate DuckDB file (duckdb 1.5.5 is already pinned) plus a raw cache under data/, both git-ignored. Fetched content must never be committed.
- Exactly five approved sources; register entries dated 2026-11-28; required attribution text for GDELT (cite and link), the Fed Board, the SEC, the ECB (cite, reproduce accurately, state modifications) and the EIA (acknowledge with publication date).
- GDELT: HTTPS only, size and MD5 verification that fails closed, at least 5 seconds between requests, export file only, no DOC API. SEC: declared User-Agent, at most 10 requests per second.
- All tests are offline with small hand-written fixtures. The builder has no network access and must not claim live verification.
- mypy --strict on mizan/ and tests/, ruff, and the full pytest suite must pass. The full suite (10+ minutes) must be run in the foreground and waited on, never in the background.
- Must not create, install or start any scheduled task or background service.

### Research plan
- Topic: Append-only, point-in-time event log ingestion of GDELT 2.0 export files and government RSS feeds in Python with httpx and DuckDB, with safe XML parsing
- Time range: last 3 years
- Items:
  1. gdelt-v2-export-format | GDELT 2.0 events export format and lastupdate.txt | What are the exact 61 column names and order of the GDELT 2.0 events export, the DATEADDED format, the lastupdate.txt line layout and MD5 semantics, and how should a missed 15-minute interval be detected without using the file name as first-seen? | modules: general-web, github-debug
  2. safe-xml-parsing-stdlib | Safe RSS/Atom parsing without new dependencies | Can stdlib xml.etree / xml.parsers.expat in Python 3.11-3.14 be set up to refuse DTDs and external or internal entity expansion (billion laughs, XXE), or is defusedxml needed, and how is either typed under mypy --strict? | modules: general-web, stackoverflow
  3. rss-item-identity | Stable item identifiers for RSS 2.0 and Atom feeds | Which fields (guid, link, id, title plus pubDate) identify an item stably across fetches for the Fed, SEC, ECB and EIA feeds, and how should items without a guid be keyed while raw content is kept exactly as delivered? | modules: general-web, stackoverflow
  4. httpx-limits-and-headers | httpx streaming with byte caps, User-Agent and Date headers | How do you stream an httpx response with a hard byte cap, capture status, byte count and the Date header on both success and failure, disable redirects to other hosts, and mock it offline with httpx.MockTransport? | modules: general-web, stackoverflow, github-debug
  5. zip-bomb-guards | Safe ZIP decompression limits in Python | How do you cap decompressed size and entry count when reading a single-member zip with zipfile, without trusting the declared file_size, and reject member names that would escape a directory? | modules: stackoverflow, general-web
  6. duckdb-append-only-schema | DuckDB append-only revision schema | What DuckDB schema, constraints and insert patterns (e.g. INSERT ... ON CONFLICT DO NOTHING, sequences, BLOB vs VARCHAR for raw content) best support append-only revisions, deduplication by (source, item id, content hash), and size-on-disk reporting? | modules: general-web, stackoverflow
  7. point-in-time-availability-window | Point-in-time data capture and availability windows | How do point-in-time / as-first-reported datasets record first-seen times and collection gaps to avoid look-ahead bias, and how should the window between previous success and first seen be presented? | modules: general-web, academic-papers
  8. windows-task-scheduler-docs | Documenting a 15-minute Windows Task Scheduler job | What schtasks command line or Task Scheduler GUI steps run a Python console script every 15 minutes, including handling missed runs while the laptop is off and the working directory, so they can be documented but not executed? | modules: general-web
- Official docs to read:
  - GDELT 2.0 Event Database
  - Federal Reserve RSS feeds
  - SEC RSS feeds and webmaster FAQ
  - ECB RSS feeds
  - EIA RSS feeds
  - httpx
  - DuckDB Python API
  - Python xml.etree.ElementTree / xml.parsers.expat
  - defusedxml
  - Python zipfile
  - Python hashlib
  - Python argparse
  - Pydantic v2
  - mypy
  - ruff
  - pytest
  - Windows Task Scheduler (schtasks)
- Academic searches:
  - point-in-time data look-ahead bias backtesting news events
  - GDELT event data reliability and latency
  - real-time vintage data first release revision bias
- Prior-art searches:
  - gdelt v2 lastupdate.txt export downloader python md5
  - python rss archiver append-only first_seen
  - duckdb append only event log python

## Assumptions
- [risky] Safe XML parsing will use the stdlib (expat with DTD and entity declarations rejected) instead of adding defusedxml, because defusedxml is not currently a dependency. If stdlib hardening proves unreliable, adding pinned defusedxml is an acceptable fallback.
- [risky] Raw responses are kept compressed as delivered (the GDELT zip as-is; RSS bodies gzip-compressed on disk) to keep storage sensible. Items store the raw item content (the XML element text or the TSV row) exactly as delivered.
- [risky] An item's identity is (source_id, item_id). For RSS, item_id is the guid if present, else the link, else a hash of the raw item. For GDELT, item_id is GLOBALEVENTID (column 1). A revision is a new row whenever the content hash for that identity differs from its latest stored revision.
- [risky] A 'successful fetch' for previous_success_at means a fetch that returned HTTP 200 and passed all validation (size/MD5, parse). For GDELT, success is tracked for the export download, not the listing alone.
- [risky] GDELT gaps are computed from the sequence of export file intervals successfully ingested (taken from the listed file name only for interval identity, never for first_seen_at). Each 15-minute step missing between consecutive ingested intervals counts as a gap.
- [risky] Redirects are not followed to a different host. A redirect is recorded as a failed attempt instead of being followed off the approved URL.
- [risky] No data retention or pruning is implemented. Storage growth is reported by events-status and documented (about 40 KB compressed per GDELT interval, roughly 4 MB per day if run continuously).
- [safe] The link 'https://.' in the provided links is malformed and was not opened or guessed at; it is ignored.
- [safe] None of the provided links were opened during intake. Source terms are taken exactly as the person summarised them on 2026-11-28 and are not re-verified by the builder.
- [safe] The events store is a new file data/events/events.duckdb, with raw responses under data/events/raw/<source_id>/<fetch_id>.<ext> named only from locally generated ids, and the whole data/ events path is git-ignored.
- [safe] Each revision row gets its own first_seen_at and previous_success_at, both taken from the fetch that first saw that revision.
- [safe] The default limits are a 20 MB raw response cap, 200 MB decompressed per GDELT zip, a single-member zip only, and a 15-second request timeout, all configurable in code settings.
- [safe] The default User-Agent is 'mizan-events/<version>', overridable through an environment variable (e.g. MIZAN_EVENTS_USER_AGENT) and a --user-agent CLI option.
- [safe] events-status lists recent failures for the last 20 attempts per source by default. Its window-length output lists the distribution (min/median/max) and per-item values only on request; no live/not-live threshold is applied unless the user passes one explicitly.
- [safe] The SEC feed is requested at most once per collect pass, which keeps well under the 10 requests per second limit without extra rate-limiting code.
- [safe] Sources are fetched one after another in a fixed register order within a pass; there is no concurrency.
- [safe] The CLI accepts an --events-db-path option (default under data/), mirroring how existing commands accept --db-path. It does not touch the candle database.
- [safe] Documentation goes in a new docs file (e.g. docs/EVENT_LOG.md), plus a short pointer in the existing data-sources or fiqh register docs, without changing any fiqh parameters.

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
> - STALENESS (required by the person): the laptop is often off or offline, and an item first seen after a gap must never look freshly published. Each stored item also keeps previous_success_at: the time of the last successful fetch of that source BEFORE the fetch that first saw the item (absent on the first collection). The item therefore became available to us somewhere between previous_success_at and first_seen_at. For GDELT, a gap means one or more intervals were missed, and the same field applies. events-status and the docs state that a later test may treat an item as observed live only when that window is small, and expose the window length; the build does not choose a threshold silently. Nothing is inferred from publisher timestamps.
> - Every fetch attempt is recorded, success or failure, with HTTP status, byte count and the server Date header, so gaps and clock drift are visible. Raw responses are preserved.
> - No backfill of past GDELT intervals in this build. Missed intervals are visible as gaps, never filled or presented as seen live. Items present in a feed on the very first collection must be distinguishable, because they were not observed when published.
> - `mizan events-collect`: one pass over the sources, then exit; safe to run repeatedly. A failing source is reported loudly, does not stop the others, and makes the exit code non-zero. `mizan events-status`: per-source item counts, last successful fetch, recent failures, GDELT gaps, and size on disk.
> - Document how to schedule it every 15 minutes with Windows Task Scheduler. The build must not create, install or start any scheduled task or background service.
> - HTTP client identifies itself with a generic project client name, configurable by the person. Never put a person's name or email address in requests by default.
> - Store in a separate DuckDB file and raw cache under data/ (git-ignored). Fetched content must never be committed. One GDELT export file observed was about 700 rows and 40 KB compressed; keep storage sensible.
> - Treat all fetched content as untrusted data: safe XML parsing (no external entities or entity expansion), response and decompressed-size limits, no path derived from remote content without sanitising, never execute or follow anything found in content, never fetch article pages or any URL found inside an item.
>
> Out of scope: any LLM or synthesis step, signals, gate changes, paper or live trading, article text scraping, sources beyond the five, backfill, daemons, changes to candle ingestion or fiqh register parameters other than documenting these data sources.
>
> Constraints: Python, existing Mizan CLI (argparse) and conventions, reuse the HTTP library the repo already uses; all tests offline with small hand-written fixtures (the builder has no network access and must not claim live verification); mypy --strict on mizan/ and tests/, ruff and the full pytest suite must pass. The full test suite takes ten minutes or more on this machine: run it in the foreground and wait for it, never as a background command (an earlier build session ended while waiting on one).
