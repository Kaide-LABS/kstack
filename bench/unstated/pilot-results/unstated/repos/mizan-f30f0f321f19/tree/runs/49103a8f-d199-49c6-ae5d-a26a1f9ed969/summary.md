# What OSA got done before it stopped

## In short
- Mizan gets a new 'event log' that quietly records news and policy announcements from five approved public sources: GDELT world events, the US Federal Reserve, the US SEC, the European Central Bank and the US Energy Information Administration.
- Every item is saved exactly as it arrived, with the time we first saw it and the time of the previous successful check. That way an item picked up after the laptop was off can never pass for fresh news.
- Nothing is ever edited or deleted. Running the collector again on unchanged feeds adds nothing new, and every check is logged, whether it worked or failed.
- You run 'mizan events-collect' to take one snapshot and 'mizan events-status' to see counts, gaps, failures and disk use. Instructions explain how to schedule it every 15 minutes yourself.
- You will know it works when the offline tests, type checks and lint all pass and the status command shows the recorded items and gaps.

## It did not finish
The finished project did not pass the final check against the requirements.

## Stage by stage

### Stage 1
#### What was built

This stage is finished. Mizan can now take one snapshot from all five approved sources and save each item exactly as it arrived, with the time it was first seen. Nothing is ever changed or deleted. Every check is logged, whether it worked or failed. It also guards against harmful or broken feeds, and a written guide now exists. All automatic checks run without the internet, and they all pass.

#### What was decided

- A check counts as failed if a feed comes back empty, so an empty feed can't hide a problem.
- A check counts as failed if the computer's clock hasn't moved forward, so old items can't look new.
- Collecting stops if you choose a storage location that would be shared with the project's files, to avoid leaking data.
- The next stage starts by adding missing proof tests before any new features.

#### What is uncertain

- The rule for telling apart items that share a web link has never been tested. Neither has the handling of unusual text formats.
- No one has tried it against the live sources yet. The SEC may block requests that don't identify the sender in the way it expects.
- Two tests were skipped, and the reason hasn't been confirmed.
- A very slow download has no overall time limit.
- The status command and the scheduling instructions aren't built yet.
- The same AI model that built this also reviewed it, so the review wasn't independent.

### Stage 2
#### What was built

This stage finished the work. You can now ask Mizan for a status report on the event log. It shows how many items each of the five sources has recorded, when each source last checked in successfully, recent failed checks, gaps in world-events coverage, and how much disk space the log uses. Every report starts with a reminder that items picked up late are not fresh news. There are now written steps for setting up a check every 15 minutes on Windows. Extra checks also confirmed that look-alike items, and items in unusual text formats, are stored correctly and never duplicated. All automated checks passed.

#### What was decided

- The status report can only read the log, never change it, to protect the records.
- If no log exists yet, the report stops and does not create an empty one, so nothing is made by accident.
- Bad gap data shows a warning instead of crashing the report.
- You set up the 15-minute schedule yourself. Mizan does not do it for you.

#### What is uncertain

- The same AI model built and reviewed this work, so the review was not fully independent.
- Two safety improvements are still open. One is a hard time limit so a stuck source can't stall a check. The other is a stronger guard against edits or deletions.
- No later stage is planned yet.
- The scheduled run on your own laptop has not been tested.

## Choices made for you
- (you confirmed this risky one) Safe XML parsing will use the stdlib (expat with DTD and entity declarations rejected) instead of adding defusedxml, because defusedxml is not currently a dependency. If stdlib hardening proves unreliable, adding pinned defusedxml is an acceptable fallback.
- (you confirmed this risky one) Raw responses are kept compressed as delivered (the GDELT zip as-is; RSS bodies gzip-compressed on disk) to keep storage sensible. Items store the raw item content (the XML element text or the TSV row) exactly as delivered.
- (you confirmed this risky one) An item's identity is (source_id, item_id). For RSS, item_id is the guid if present, else the link, else a hash of the raw item. For GDELT, item_id is GLOBALEVENTID (column 1). A revision is a new row whenever the content hash for that identity differs from its latest stored revision.
- (you confirmed this risky one) A 'successful fetch' for previous_success_at means a fetch that returned HTTP 200 and passed all validation (size/MD5, parse). For GDELT, success is tracked for the export download, not the listing alone.
- (you confirmed this risky one) GDELT gaps are computed from the sequence of export file intervals successfully ingested (taken from the listed file name only for interval identity, never for first_seen_at). Each 15-minute step missing between consecutive ingested intervals counts as a gap.
- (you confirmed this risky one) Redirects are not followed to a different host. A redirect is recorded as a failed attempt instead of being followed off the approved URL.
- (you confirmed this risky one) No data retention or pruning is implemented. Storage growth is reported by events-status and documented (about 40 KB compressed per GDELT interval, roughly 4 MB per day if run continuously).
- Nothing new needs to be installed. The tool works with what the project already has, so setup stays simple.
- It reads news and data feeds from the Fed, ECB, EIA, SEC and GDELT, and stores every item word for word. A new version of an item is saved only when its content actually changes, so you keep an exact record of what was published and when it first appeared.
- It refuses anything that looks wrong rather than guessing. That includes risky or oddly built feed files, unexpected download addresses, files that are too large or don't match their stated size or checksum, and GDELT files whose layout has changed. When that happens nothing gets saved, so bad data never slips in without notice.
- It is polite to the sources and predictable to run. It spaces out its requests (5 seconds apart for GDELT, at most 10 per second for SEC). It never follows a redirect to another address and ignores your computer's proxy settings. If you need a proxy, it won't use it (noted as a known limitation).
- It has built-in limits: 20 MB per download, 200 MB once unzipped, and 15 seconds before giving up. On the command line you can change only the identifying name it sends to websites and the location of the database.
- The data and a copy of every raw download are kept in a local "data/events" folder, which is already excluded from version control. If another run is already using the database, the tool stops right away without downloading anything.
- The sources that were turned down are listed only in the documentation. The conflict over automated access to SEC data is recorded and marked unresolved, so you'll need to decide on it yourself.
- The work comes in two stages. First, collecting and storing the data safely. Second, a status report (counts, gaps, failures, disk use) plus a guide to scheduling and spotting stale data.

## How it was checked
- Research: 91 official documentation source(s), 8 academic paper(s) and 3 existing project(s) were consulted.
- A second AI reviewed the research, but could not open the web sources, so it only checked for consistency.
- Every build stage was written by one AI and reviewed by a different one, and every change was recorded in git.

## Does it actually work?
- The final check could NOT be carried out (opencode-cli: The AI provider took too long to answer and was stopped.), so the result is unverified.

## What to look at
- claude-code (sonnet) reviewed work written by claude-code (sonnet): the same model. This works, but a model tends to favour its own output; a second model, ideally from another family, would make the check more independent.
- To make the review more independent, install a second provider (ideally from another model family), or name models in osa.config.json: providers.seatModels, and providers.models.claude-code if claude-code's models are not recognised automatically.
- Research item "docs-duckdb-python-api" could not be completed: Field "pitfalls" contains [uncertain] but is not listed in the "uncertain" array.
- No official documentation was found for: Official documentation: DuckDB Python API.
- The research check by opencode-cli was consistency-only: it has no web access to open the cited sources.
- 15 research claim(s) were not confirmed by the independent check.
- The independent architecture review (codex-cli) could not be completed (codex-cli: The AI provider is limiting requests right now (a usage limit, or it is busy). Wait a while, then run again.); opencode-cli's plan was not challenged.
- phase 1: Turn 2 (reviewer/claude-code) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).
- phase 2: Turn 3 (reviewer/claude-code) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).

## For engineers (technical detail)

_Everything above is written for non-engineers; this is the raw detail behind it._

- `decision: The event-log code goes in a new package 'mizan/events/', not 'mizan/data/'. The existing '.gitignore' line 'data/' matches every directory named 'data' anywhere in the repo, so a new file under 'mizan/data/' would be silently ignored by git. No new directory anywhere in the build (code or test fixtures) may be named 'data'.`
- `decision: Event-log tests live in a new package 'tests/events/' with its own 'conftest.py'. That conftest has an autouse fixture that fails any real network attempt. Fixture files live in 'tests/fixtures/events/'.`
- `decision: No new runtime or dev dependency. Safe XML parsing uses the stdlib 'xml.parsers.expat' with handlers that raise on any DOCTYPE, any entity declaration and any external entity reference, and with parameter-entity parsing set to "never". Any DOCTYPE is therefore rejected outright, so the defence does not depend on which Expat version is installed. defusedxml is not added. (The PRD allows it as a fallback; the stdlib approach is enough here.)`
- `decision: 'raw_content' for an RSS/Atom item is the exact byte slice of the response body from the item's start tag to the end of its end tag. The slice is located with expat's 'CurrentByteIndex'. For a GDELT row it is the exact line bytes minus the line terminator ('\n' or '\r\n').`
- `decision: 'publisher_timestamp' for RSS/Atom is the item's first 'pubDate', then 'published', then 'updated', then 'dc:date' child element. The value is the element's character data, concatenated and not stripped. An absent element gives NULL. An element that is present but empty gives '""'. For GDELT it is column 60 (DATEADDED) exactly as delivered: an empty field gives '""', and a non-ASCII field gives NULL (the raw row still keeps the bytes). Nothing is parsed or normalised, because the DATEADDED format is unconfirmed.`
- `decision: Item identity is '(source_id, item_id)'. RSS/Atom: 'guid'/'id' text with surrounding whitespace stripped, else the link text or Atom 'link@href' stripped, else '"sha256:" + content_hash'. If an identifier is longer than 2048 characters it is replaced by '"sha256:" + sha256(identifier)'. GDELT: column 1 (GLOBALEVENTID), which must be all digits. Relative links (EIA) are kept as-is and never resolved or fetched.`
- `decision: 'content_hash' is the lowercase SHA-256 hex digest of 'raw_content', computed in Python.`
- `decision: A new revision row is written only when the item's hash differs from the latest stored revision for that identity. This follows the PRD assumption, so content that changes and then changes back creates a third revision. Uniqueness is enforced by a plain table-level 'UNIQUE(source_id, item_id, revision)' constraint; there are no expression indexes and no reliance on ON CONFLICT.`
- `decision: Each HTTP request is one 'fetch_attempts' row. A source counts as successfully collected only when its primary request (the RSS feed, or for GDELT the export download, never the listing) returned HTTP 200, passed every check, and its items were stored in the same transaction. Only that row gets 'is_source_success = TRUE'.`
- `decision: 'first_seen_at' is the injected clock's reading taken immediately after the delivering response was fully received (the attempt's 'completed_at'). 'previous_success_at' is the 'completed_at' of that source's latest earlier attempt with 'is_source_success', or NULL if there is none. 'present_at_first_collection' is TRUE exactly when 'previous_success_at' is NULL.`
- `decision: Every GDELT pass downloads both the listing and the export, even when the listed interval was already ingested. Re-ingesting is idempotent at the item level. This keeps "success means the export download" literal.`
- `decision: The URL taken from the GDELT listing is fetched only if, after rewriting 'http://' to 'https://', its host is 'data.gdeltproject.org', its path starts with '/gdeltv2/', and its file name matches '^\d{14}\.export\.CSV\.zip$'. Anything else fails closed. The 14 digits are stored as 'gdelt_interval', which is used only to identify the interval (never for 'first_seen_at').`
- `decision: A GDELT export that has any non-empty row without exactly 61 tab-separated fields, or a non-digit GLOBALEVENTID, fails the whole file. No items are stored, so format drift fails closed.`
- `decision: The listing must contain exactly one line whose URL ends in '.export.CSV.zip'. Each line must be '<int size> <32-hex md5> <url>'. Otherwise the listing fails.`
- `decision: Size and MD5 are checked against the zip bytes as received. MD5 uses 'hashlib.md5(..., usedforsecurity=False)'.`
- `decision: Zip limits: exactly one member; no encryption flag; the member name is a plain base name (no '/', '\', ':' or '..') ending in '.CSV' (case-insensitive). The member is decompressed in 64 KiB chunks with a running cap. 'ZipInfo.file_size' is used only as an early reject hint and never trusted as the limit. 'zipfile.BadZipFile' counts as a failure.`
- `decision: The HTTP byte cap counts decoded body bytes from 'iter_bytes()'. A 'Content-Length' above the cap is rejected before the body is read.`
- `decision: Redirects are never followed ('follow_redirects=False'). Any 3xx is a failed attempt.`
- `decision: httpx clients use 'trust_env=False', so environment proxy settings are ignored. This makes behaviour deterministic and stops tests from reaching a proxy. Documented as a limitation.`
- `decision: Per-source minimum spacing between requests, enforced inside the HTTP client: gdelt 5.0 s, sec 0.1 s (at most 10 requests per second), fed/ecb/eia 0.0 s. Spacing uses an injectable monotonic clock and sleep function.`
- `decision: Default limits: response 20,000,000 bytes, decompressed 200,000,000 bytes, timeout 15 s, max XML nesting depth 64. All are fields on 'EventsSettings'. Only the User-Agent and the DB path are exposed on the CLI.`
- `decision: The default User-Agent is 'mizan-events/<version>', with the version taken from 'importlib.metadata.version("mizan")' (fallback '0'). Precedence: '--user-agent' option, then the 'MIZAN_EVENTS_USER_AGENT' environment variable, then the default. User-supplied values must be non-empty printable ASCII with no CR or LF.`
- `decision: Raw cache layout is '<events dir>/raw/<source_id>/<fetch_id>.<ext>'. ext is 'zip' for the GDELT export (stored as received), 'txt.gz' for the GDELT listing, 'xml.gz' for feeds (gzip of the exact body). Every path is checked to stay inside the raw root. A body is cached whenever it was fully read within the byte cap, including HTTP-error and validation-failure bodies. An oversized body is not cached.`
- `decision: The default DB path is 'data/events/events.duckdb', relative to the working directory. The raw cache is '<db parent>/raw'. Both are already covered by the existing 'data/' and '*.duckdb' gitignore lines; '.gitignore' is not edited.`
- `decision: Timestamps are stored as DuckDB 'TIMESTAMP' holding naive UTC values: the code converts aware UTC to naive on write and treats values read back as UTC. 'TIMESTAMPTZ' is not used.`
- `decision: The rejected sources are named only in 'docs/EVENT_LOG.md', never in 'mizan/'. The existing candle-ingestion files contain 'binance.vision' market-data hosts. Those are pre-existing, out of scope (no candle changes), and are not a "Binance announcements" source. The AC 4 check therefore requires zero matches under 'mizan/events/' and 'mizan/cli/events.py', and allows 'binance' only in the pre-existing 'mizan/crypto/' candle files.`
- `decision: The existing EDGAR candle/fundamentals User-Agent in 'mizan/data/ingest_edgar.py' is outside this build and is not touched. AC 21 applies to the event-log client.`
- `decision: The SEC register entry records the automated-access conflict in the PRD's own words and marks it UNRESOLVED. The register's terms and fetch URLs are copied verbatim from the PRD's original request.`
- `decision: Phase 1 delivers 'events-collect' and the whole storage, safety and fetch stack. Phase 2 delivers 'events-status' (counts, gaps, windows, failures, disk size), the staleness and scheduling docs, and the README pointer.`
- `decision: If the DuckDB file cannot be opened (for example another collect holds the write lock), 'events-collect' prints a 'HALT:' line to stderr and exits 1 without fetching anything.`
- `tokens (estimated): 1271250 total -- file_exploration 7%, research_input 34%, handoffs 5%, spec_prd 36%, tool_output 1%, model_output 17%`
