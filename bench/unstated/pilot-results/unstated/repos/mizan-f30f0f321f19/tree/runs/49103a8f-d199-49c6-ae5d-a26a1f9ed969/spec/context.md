# Mizan event log: project context

## What this is
An append-only, point-in-time log of world and policy events, added to the Mizan research sandbox (halal, spot-only crypto research; no live orders). It records items from exactly five approved sources: GDELT 2.0 Events 15-minute exports, Federal Reserve press_all RSS, SEC press releases RSS, ECB press RSS and EIA Today in Energy RSS. Each item is stored exactly as it arrived, with a local first-seen time and the time of the previous successful check, so a later evaluation can never mistake an item picked up late for fresh news. There is no model, signal, LLM or trading in this build.

## Stack and why
- **Python 3.11–3.14** (`requires-python = ">=3.11,<3.15"` in `pyproject.toml`), using the existing package layout.
- **httpx 0.28.1** (already pinned). Streaming with `client.stream()` and `iter_bytes()` lets us cap bytes. `follow_redirects` is False by default. `httpx.MockTransport` gives fully offline tests. httpx has no built-in rate limiting, so request spacing is implemented in our code.
- **DuckDB 1.5.5** (already pinned), in a separate file, `data/events/events.duckdb`. Raw bytes are stored as BLOB. Surrogate ids come from sequences. Revisions are protected by a plain multi-column UNIQUE constraint. The pinned version must not be upgraded: a DuckDB 2.x write makes the file unreadable to 1.x.
- **Stdlib only** for safety and parsing: `xml.parsers.expat` with handlers that reject DTDs and entities, `zipfile` with chunked capped reads, `hashlib` (MD5 for the GDELT check, SHA-256 for content), `gzip`, and `argparse`.
- **Pydantic v2 via `mizan.core.base.MizanBaseModel`**. It is frozen with `extra="forbid"`, and no module may subclass `pydantic.BaseModel` directly.
- **Quality gates** (existing pins): mypy 2.3.1 `--strict`, ruff 0.16.5, pytest 9.1.1.

## Repo layout (new and touched files)
```
mizan/events/__init__.py        package marker
mizan/events/register.py        SOURCE_REGISTER: exactly five SourceEntry records (gdelt, fed, sec, ecb, eia)
mizan/events/settings.py        EventsSettings (limits, paths, User-Agent), default_user_agent(), resolve_user_agent()
mizan/events/clock.py           Clock / Sleeper / Monotonic type aliases and system defaults
mizan/events/http.py            EventsHttpClient (register-gated, paced, capped, no redirects), FetchResult, errors
mizan/events/safe_xml.py        parse_feed(): hardened expat RSS/Atom item extractor
mizan/events/gdelt.py           listing parsing, https rewrite, size/MD5 check, safe unzip, 61-column TSV rows
mizan/events/rawcache.py        safe_raw_path(), write_raw()
mizan/events/store.py           EventStore: schema, append-only inserts, revision logic, previous-success lookup
mizan/events/collect.py         collect_once(): one pass over the register, per-source isolation
mizan/events/status.py          (Phase 2) status queries: counts, gaps, windows, failures, sizes
mizan/cli/events.py             add_subparser(): events-collect (Phase 1), events-status (Phase 2)
mizan/cli/main.py               +1 import, +1 add_subparser line
docs/EVENT_LOG.md               source register, attribution, rejected sources, storage, limits; (Phase 2) staleness, status, scheduling
tests/events/conftest.py        autouse network guard + shared fixtures
tests/events/helpers.py         MockTransport router, fake clock/monotonic/sleep, GDELT zip/listing builders
tests/events/test_*.py          event-log tests
tests/fixtures/events/*.xml     hand-written RSS/Atom fixtures, including malicious ones
```

## Conventions
- Each module starts with a docstring stating what it implements and which spec section it comes from. Use `from __future__ import annotations` and full type hints that pass mypy strict. Keep lines to 100 characters or fewer.
- CLI subcommand modules expose `add_subparser(subparsers)` and use `parser.set_defaults(handler=...)`. Handlers return an int exit code. Loud errors print `HALT: <ErrorName>: <message>` to stderr, matching `mizan/cli/gate.py`.
- `mizan.cli.main.main()` runs `check_all()` before dispatching to any subcommand. This must not change.
- All models subclass `MizanBaseModel`. Use frozen dataclasses only where Pydantic cannot hold a callable or transport (for example dependency bundles).
- Time is always taken from injected callables (`Clock`, `Monotonic`, `Sleeper`). Never call `datetime.now()` or `time.sleep()` directly inside logic modules.
- Never build a filesystem path from remote content. Never fetch, follow or execute anything found inside fetched content. The only URLs ever requested are the register's `fetch_url` values and the validated GDELT export URL.
- No fetched content is committed. Tests use small hand-written fixtures only.

## Constraints (from the locked PRD)
- Exactly five sources. A source without a register entry cannot be fetched. CoinDesk, Cointelegraph, Binance announcements, UN News, Central Bank of Nigeria, SEC Nigeria and Agent-Reach are rejected and never added.
- GDELT: HTTPS only (rewrite `http://` to `https://`). Use only the `*.export.CSV.zip` entry. Verify size and MD5 and fail closed. Wait at least 5 seconds between GDELT requests. Never use the DOC API. Never derive first-seen from the file name or DATEADDED.
- SEC: declared User-Agent, at most 10 requests per second.
- Append-only: no UPDATE and no DELETE on event tables, ever. Unchanged re-runs add no item rows.
- Every fetch attempt is logged with source, URL, start time, HTTP status, byte count, server Date header, error text and raw reference.
- No backfill. GDELT gaps are visible, never filled.
- The build must not create, install or start any scheduled task, service or daemon. Scheduling is documentation only.
- All tests are offline. The builder has no network access and must not claim live verification.
- `mypy --strict mizan tests`, `ruff check` and the full pytest suite must pass. The full suite takes 10 minutes or more and must be run in the foreground and waited on, never in the background.

## Glossary
- **Source register**: the in-code tuple of five `SourceEntry` records. Its terms URL, conditions, attribution, check date 2026-11-28 and open questions are mirrored in the docs.
- **Fetch attempt**: one HTTP request and its outcome (one row in `fetch_attempts`).
- **Source success**: an attempt on the source's primary request (feed, or GDELT export) that returned HTTP 200, passed all checks, and committed its items.
- **first_seen_at**: UTC time on the local clock when the delivering response finished arriving. It is set once.
- **previous_success_at**: `completed_at` of the source's latest earlier source-success, or NULL on the first collection.
- **Availability window**: `first_seen_at − previous_success_at`. The item became available to us somewhere inside it. An item may be treated as observed live only when this window is small, and the threshold is always the user's choice.
- **Present at first collection**: the item was in the source on its first successful collection, so it was not observed live.
- **Revision**: a new row for an existing `(source_id, item_id)` whose content hash differs from the latest stored revision.
- **GDELT interval**: the 14-digit timestamp in the export file name. It identifies the interval for gap detection only.
- **Gap**: a 15-minute GDELT interval missing between two successfully ingested intervals.

## Research digest
GDELT 2.0's raw distribution is `https://data.gdeltproject.org/gdeltv2/lastupdate.txt`, three `<size> <md5> <url>` lines (export, mentions, gkg) that use `http://` links. The export is a header-less, tab-separated 61-column file whose last two columns are DATEADDED and SOURCEURL (per the PRD, matching the codebook column list). The exact DATEADDED format is unconfirmed, so it is stored verbatim. The four agency feeds are plain RSS 2.0. Fed and ECB guids equal the link. SEC guids are opaque UUIDs (`isPermaLink="false"`). EIA Today in Energy has no guid, so identity falls back from guid to link to content hash. pubDate values are RFC 822 strings and are stored verbatim. httpx 0.28.1 supports streaming byte caps, case-insensitive `headers.get("date")`, no redirects by default, and `MockTransport` with handlers that raise `httpx.ConnectError` to simulate network failures. Its `trust_env` defaults to True, so we disable it. The research disagrees about which Expat version is safe and whether defusedxml is required. We therefore make the outcome independent of Expat by rejecting any DOCTYPE or entity declaration in our own handlers. zipfile enforces no size limits and `ZipInfo.file_size` is attacker-controlled, so we cap actual bytes read in chunks and require exactly one member. DuckDB 1.5.5 supports sequences, BLOB, and plain multi-column UNIQUE constraints; ON CONFLICT on expression indexes has an open bug, so we avoid it. Point-in-time practice (ALFRED vintages, as-of joins) supports keeping a knowledge timestamp separate from the publisher timestamp and showing gaps rather than hiding them. schtasks uses `/sc minute /mo 15` (not `/ri`). It cannot set a working directory, so absolute paths or the GUI "Start in" field are needed. Missed runs are handled by "Run task as soon as possible after a scheduled start is missed".

## Phase plan
- **Phase 1 (collector)**: source register, settings and User-Agent, register-gated paced HTTP client with byte caps and no redirects, hardened RSS/Atom parser, GDELT listing, verification, safe unzip and TSV parsing, safe raw cache, append-only DuckDB store with revisions and point-in-time fields, `collect_once`, and the `mizan events-collect` CLI. Part B adds all failure-path and attack tests, end-to-end CLI tests, the grep and gitignore guard tests, and the first version of `docs/EVENT_LOG.md` (register, attribution, rejected sources, storage layout, safety limits, collect usage). Satisfies AC 2–15 and 18–22, plus AC 1 for collect. AC 24–26 are kept green.
- **Phase 2 (status and docs)**: `mizan/events/status.py` and `mizan events-status`: per-source item counts, last successful fetch, recent failures, GDELT gaps, size on disk, availability-window distribution with optional per-item listing and an optional user-chosen threshold, and the fixed staleness statement. Docs: staleness semantics, status usage, Windows Task Scheduler instructions (documentation only), and a pointer in `README.md`. Tests for AC 16, 17, 23 and AC 1 for status, then the final full gate run (AC 24–26).

## Planned architecture
The architecture is a layered pipeline with one-way dependencies: `register` → `http` (gate) → parsers (`safe_xml`, `gdelt`) → `store` / `rawcache` → `collect` → CLI. The register is the only source of truth for what may be fetched. `EventsHttpClient.fetch(source_id, url, ...)` refuses any source id that is not registered, and any URL whose scheme is not https or whose host is not in that entry's `allowed_hosts`, before an httpx client is even used. The register gate, request spacing (GDELT 5 s, SEC 0.1 s), byte caps, no-redirect policy, User-Agent and Date-header capture all live in that one chokepoint, so no parser or orchestrator can bypass them. Parsers are pure functions over bytes. They never do I/O, never resolve URLs, and return either parsed items or a typed error. That keeps the untrusted-content rules testable in isolation.

Storage is two append-only DuckDB tables. `fetch_attempts` has one row per HTTP request and no uniqueness constraint. `event_items` has one row per new revision and `UNIQUE(source_id, item_id, revision)`. Point-in-time facts are computed when items are written: `previous_success_at` is looked up before the current attempt is inserted, and the attempt row and its items commit in one transaction. A failure rolls back and writes a single failure row instead, so no row is ever updated. Fetch ids are allocated from a sequence before the raw file is written, so the raw cache path depends only on a validated register id and a local integer and never on remote content. Revision detection compares against the latest stored hash in Python instead of relying on `ON CONFLICT`, which avoids the DuckDB conflict-handling bugs and matches the PRD's "differs from latest revision" rule exactly. GDELT gaps are derived later from the `gdelt_interval` of successful export attempts. They need no extra table and cannot be confused with first-seen times.

Alternatives considered and rejected:
- defusedxml: a new dependency whose last stable release is from 2021, and stub packages would be needed for mypy.
- ElementTree: it hides the raw byte offsets we need to keep each item's exact bytes, and it does not expose the expat declaration handlers.
- A daemon or internal scheduler: forbidden by the PRD.
- Storing raw responses inside DuckDB: storage growth and the guidance to keep large blobs on disk argue for the raw cache directory instead.

Collection is strictly sequential in fixed register order. Each source runs inside its own exception boundary, so one source failing is logged, reported to stderr and reflected in the exit code without stopping the others.
