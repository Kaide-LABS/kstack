# Project context: `mizan events-export`

## Goal
Add one read-only subcommand, `mizan events-export`, to the existing Mizan CLI. It writes the events in the local event log to an Excel-friendly CSV, filtered by source id and a UTC date range. The original request is: "Add a command `mizan events-export` that saves the collected events to a CSV file so I can open them in Excel. I want to be able to pick the source and a date range."

## Stack and why
- Python 3.11+ (`requires-python >=3.11,<3.15`). Standard library only for this feature: `csv`, `argparse`, `datetime`, `email.utils`, `pathlib`, `os`, `hashlib` (tests only). The PRD forbids any new runtime or dev dependency.
- DuckDB (already pinned, `duckdb==1.5.5`) via the existing `mizan.events.store.EventStore`, opened with `read_only=True`. Export never writes.
- pytest 9.x, with the existing autouse no-network fixture in `tests/events/conftest.py`.

## Repo layout
Confirmed to exist: `build_parser`, `main`, `EventStore`, `EventStoreError` and the `event_items` / `fetch_attempts` / `fetch_notes` schema in `store.py`. The remaining details below come from project memory and are **not** verified. Part A must confirm them first and adapt.
- `mizan/cli/main.py`: builds the parser and dispatches `args.handler(args)`. Expected to need no change.
- `mizan/cli/events.py`: `add_subparser`, `run_collect`, `run_status`. `events-export` is added here. It already imports `httpx` at module level.
- `mizan/events/store.py`: `EventStore`, `EventStoreError`, schema. `event_items` has `row_id`, `fetch_id`, `source_id`, `item_id`, `revision`, `raw_content` (BLOB), `content_hash`, `publisher_timestamp` (VARCHAR), `first_seen_at` (naive UTC TIMESTAMP, per revision), `present_at_first_collection` and others. Not modified.
- `mizan/events/status.py`: precedent for read-only SQL through the store connection.
- `mizan/events/export.py` (new): all export logic.
- `tests/events/` (`conftest.py`, `helpers.py`, probably `test_cli_events_status_e2e.py`); fixtures in `tests/fixtures/events/`.
- `docs/EVENT_LOG.md` (the `events-status` docs are expected around §9); `README.md` (event commands mentioned around line 24); `tests/docs/` (doc checks).
- `.gitignore` ignores every directory named `data`. `mizan/data/` exists but must not be used.

## Conventions
- Errors go to stderr as one line, `HALT: <ErrorName>: <message>`, and the handler returns 1. Argparse usage errors exit 2. Success output goes to stdout.
- Handlers are `run_x(args) -> int`, registered through `parser.set_defaults(handler=...)`.
- The store option is `--events-db-path`, default `data/events/events.duckdb`. `--source` is repeatable like `events-collect`.
- `from __future__ import annotations`, full type hints, and the project's ruff and mypy settings. Docstrings are short.

## Constraints
- Read-only store access. No network. No new dependencies. No changes to collection, storage, versioning, scoring, retention or signals.
- Validation order is fixed (see the phase spec). Bad input never creates a file.
- Output is atomic: a temp file in the target directory, then an atomic replace on success. Every failure path removes the temp file.
- The no-network claim covers `mizan.events.export` and its call path. The CLI module's existing `httpx` import is untouched.

## Glossary
- **Event / item**: one `(source_id, item_id)` identity. **Revision**: a stored version of an item. Only the latest is exported.
- **Event timestamp**: `publisher_timestamp` parsed to UTC, or the item's earliest `first_seen_at` when the publisher value is NULL, empty or unparseable.
- **BOM**: the UTF-8 byte order mark `EF BB BF`, which Excel needs to detect UTF-8.
- **Formula guard**: a leading `'` on text cells starting with `=`, `+`, `-`, `@`, tab or CR.

## Research digest
Research was disabled for this run, so there is no research report and no external documentation sources. Technical choices rest on stable standard-library behaviour and the existing repo. They are `csv.writer` with `newline=""`, `utf-8-sig` for the BOM, `os.replace` for an atomic swap, `email.utils.parsedate_to_datetime` and `datetime.fromisoformat` for timestamps, and a DuckDB read-only connection with one read transaction. Each behaviour is verified by a test in the spec rather than assumed.

## Phase plan
- **Phase 1 (the only phase)**: the full feature.
  - Part A: confirm repo anchors, export module, CLI wiring, atomic writer, filters, test builder, core tests.
  - Part B: error-path and precedence tests, edge cases, read-only and no-network proof, end-to-end test, docs.

## Planned architecture
One new module, `mizan/events/export.py`, holds all behaviour as small pure parts plus one orchestrating function, `export_events`. The parts are date parsing, event-timestamp resolution, cell sanitising, the row query and the atomic writer. `export_events` owns every validation after argparse, in one fixed order. `mizan/cli/events.py` only registers the subcommand, runs the argparse date type, calls `export_events`, maps exceptions to `HALT:` lines and exit codes, and prints the success line and the optional stderr note. This mirrors the `status.py` / `cli/events.py` split. It keeps logic testable without argparse and leaves `store.py` untouched, so collection, storage and versioning cannot change.

The date filter cannot be pushed into SQL, because `publisher_timestamp` is a VARCHAR holding several formats. The export therefore runs in one read-only transaction in two passes. Pass 1 selects the latest revision per item (plus the item's earliest `first_seen_at`), with the source filter in SQL and light columns only. It resolves each event timestamp in Python, filters by the UTC range, and sorts. Pass 2 fetches `raw_content` for those `row_id`s with a parameterised `IN` list in bounded batches, re-orders each batch to pass-1 order, and streams rows through `csv.writer`. Alternatives rejected: a SQL-only filter (wrong for mixed formats), loading everything in memory (grows with raw content), and a temp table for batching (a write, which would put AC14 at risk). Memory grows only with one small key per matching event.

Safety comes from ordering and atomicity. Input is validated first, then the store is opened read-only, then sources are checked, and only then is a uniquely named temp file created beside the target. The file is fsynced and `os.replace`d over the target. Any exception, including KeyboardInterrupt, removes the temp file, so the target is either the complete new CSV or untouched. Only `SELECT` and read-transaction control are issued, which is what AC14 verifies.

## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 |
| AC2 | 1 |
| AC3 | 1 |
| AC4 | 1 |
| AC5 | 1 |
| AC6 | 1 |
| AC7 | 1 |
| AC8 | 1 |
| AC9 | 1 |
| AC10 | 1 |
| AC11 | 1 |
| AC12 | 1 |
| AC13 | 1 |
| AC14 | 1 |
| AC15 | 1 |

## Architecture decision

An independent reviewer proposed: SQL-side filter via registered timestamp function; Spool-then-publish: filter to a scratch CSV, then finalise.

**Chosen:** the planned architecture

**Why:** The planned two-pass design fits this project's constraints best. `publisher_timestamp` is a VARCHAR in mixed formats (RFC 822, ISO, 14-digit), and the required ordering is by the resolved event timestamp. Resolving timestamps in plain Python keeps that logic unit-testable and keeps the date filter, the fallback and the unparseable count all in one place. The UDF alternative hides this logic inside the query engine. It also doesn't fit the repo: the store is DuckDB, not SQLite, so `sqlite3.create_function` doesn't apply, and the UDF would need an equivalent DuckDB mechanism. The spool alternative either reads `raw_content` for rows it then discards or loses the deterministic ordering the plan guarantees, so it is weaker. The planned design's only cost is a small in-memory key per matching event, which is acceptable for this narrow-scope CLI. Keeping it means no spec changes.
