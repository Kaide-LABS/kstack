# Project context: `mizan events-export` (read-only CSV export of the Mizan event log)

## What is being built
One new CLI subcommand, `mizan events-export`, for the existing Mizan repository. It reads the local append-only event log (DuckDB), filters by an optional source id and an optional inclusive UTC date range, and writes a Microsoft Excel-friendly CSV (UTF-8 with a byte order mark). It never writes to the store, never touches the network, and never leaves a partial file behind.

## Stack and why
- Python (existing project), stdlib only: `csv`, `argparse`, `datetime`, `email.utils` (RFC 822 dates), `pathlib`, `os`, `tempfile`. No new runtime or dev dependency (locked constraint).
- DuckDB via the existing `mizan.events.store.EventStore(db_path, read_only=True)`. The PRD says "SQLite", but the repository's event store is DuckDB; the export reuses the existing store class rather than opening the file another way.
- pytest, with the existing autouse no-network fixture in `tests/events/conftest.py`.

## Repo layout (verified by reading the repository)
- `mizan/cli/main.py` builds the parser and already calls `events_cli.add_subparser(subparsers)`; no change needed.
- `mizan/cli/events.py` holds `add_subparser` (registers `events-collect`, `events-status`), `run_collect`, `run_status`. Add `events-export` and `run_export` here.
- `mizan/events/store.py`: `EventStore`, `EventStoreError`; table `event_items(row_id, source_id, item_id, revision, raw_content BLOB, content_hash, publisher_timestamp VARCHAR NULL, first_seen_at TIMESTAMP, previous_success_at, present_at_first_collection, fetch_id)` with `UNIQUE(source_id, item_id, revision)`. Table `fetch_attempts` also carries `source_id`.
- `mizan/events/register.py`: `SOURCE_REGISTER`, `SOURCE_IDS` (gdelt, fed, sec, ecb, eia, gdelt_doc).
- NEW `mizan/events/export.py` (library). NEW tests `tests/events/test_export_*.py`. NEW fixtures in `tests/fixtures/events/`. Docs: `docs/EVENT_LOG.md` (new §13).
- Code must not go under any directory named `data` (`.gitignore` ignores them).

## Conventions
- Errors print `HALT: <ErrorName>: <message>` to stderr and return exit code 1 from the handler (`run_collect` / `run_status`). Handlers take `args: argparse.Namespace` and return `int`; tests call `build_parser().parse_args([...])` and then call the handler directly, and use `capsys`.
- `from __future__ import annotations`, type hints everywhere, docstrings that state behaviour. Use `ruff`/`mypy` settings from `pyproject.toml` as already configured.
- The event store is append-only; the export uses `read_only=True` only and must contain no `INSERT`, `UPDATE`, `DELETE`, `CREATE` or `ALTER`.
- The existing `events-status` refuses to create a DB when the file is missing; export does the same.

## Data facts that shape the design
- `publisher_timestamp` is an unnormalised VARCHAR. Observed shapes: RFC 822 with numeric offset or zone abbreviation (`Fri, 28 Nov 2026 14:00:00 -0500`, `... GMT`, `... EST`), ISO 8601 (`2026-11-28T12:00:00Z`), GDELT `DATEADDED` (`20261128231500`), GDELT DOC `seendate` (`20261129T110000Z`). It can be NULL.
- `first_seen_at` is a naive UTC TIMESTAMP, always present.
- Multiple revisions per `(source_id, item_id)` exist; the highest `revision` is the current one. (Two different items sharing feed-level identity are already stored as distinct items upstream; export does not care.)
- `raw_content` is a BLOB of the exact bytes delivered; it may be non-UTF-8 (e.g. `eia_latin1.xml`) and may start with `<`.

## Constraints (locked)
No network access during export; read-only store; no new dependencies; stdlib `csv`; tests in `tests/events/` with fixtures in `tests/fixtures/events/`; follow `events-*` CLI conventions; no `.xlsx`; no changes to how events are collected, stored or versioned; no retention or pruning; no scraping; no LLM; no trading; no gate changes.

## Glossary
- **Event / item**: one `(source_id, item_id)` identity; the export emits its latest revision.
- **Effective timestamp**: parsed `publisher_timestamp`, else `first_seen_at`; used for filtering and ordering.
- **Inclusive UTC day range**: `since 00:00:00 UTC` ≤ ts < `until + 1 day 00:00:00 UTC`.
- **BOM**: UTF-8 byte order mark `EF BB BF`, produced by the `utf-8-sig` codec.
- **Formula guard**: leading `'` on text cells starting with `=`, `+`, `-`, `@`, tab or CR.

## Research digest
No external research was performed (research was disabled, so the report carries no findings and no documentation sources). Technical choices rest on reading the repository (DuckDB store schema, CLI conventions, test fixtures and helpers) and on standard-library behaviour known to the author: `utf-8-sig` writes a BOM so Excel detects UTF-8; `csv.writer` with `newline=""` preserves embedded newlines; writing to a same-directory temp file then `os.replace` gives atomic replacement; formula-injection risk for `=`, `+`, `-`, `@` is mitigated by a leading apostrophe. None of these rely on unconfirmed claims, and no URLs are cited.

## Planned architecture
Library plus thin CLI wrapper. `mizan/events/export.py` exposes one entry point, `export_events(...)`, which takes the DB path, optional source id, optional date bounds (already parsed to `datetime.date`) and the output path, and returns an `ExportResult(count, path)`. It raises a single `ExportError` for every handled failure; the CLI handler `run_export` in `mizan/cli/events.py` parses and validates arguments, calls the library, prints the success line, and maps `ExportError` and `EventStoreError` to `HALT: <Name>: <message>` on stderr with exit 1. This mirrors the existing `run_status` structure, keeps the logic testable without argparse, and keeps the library free of printing.

Data flow is deliberately two-pass and bounded-memory. Pass 1 streams `(row_id, source_id, item_id, publisher_timestamp, first_seen_at)` of the latest revision per identity in fixed-size batches from a read-only connection, computes the effective UTC timestamp in Python, applies the since/until bounds, and keeps only a small sort key plus `row_id` per match. After sorting, pass 2 fetches the remaining columns, including the possibly large `raw_content`, in batches by `row_id` and writes rows through `csv.writer` into a same-directory temp file. Filtering is done in Python rather than SQL because `publisher_timestamp` is an unnormalised string in four formats, which SQL cannot compare reliably; the cost is a scan of the table, acceptable for a local operator tool. Alternatives rejected: a SQL `WHERE` on the raw string (wrong for RFC 822 and offsets) and loading all rows with content into memory (unbounded for large GDELT stores).

Safety properties come from ordering of steps: validate dates (no I/O) → check the DB file exists → open read-only → validate the source id → compute matches → write temp file → fsync → `os.replace`. Any failure before the final replace removes the temp file, so no output file exists on error and an existing file is not clobbered. Read-only is enforced both by `read_only=True` at connect time and by a test that compares table row counts before and after. The formula guard and BOM/quoting rules live in one small, separately tested cell-formatting function so the CSV contract is defined in a single place.

## Phase plan
- **Phase 1 (only phase)**: the whole feature. Part A: `export.py` library (timestamp parsing, latest-revision selection, filtering, ordering, cell guard, atomic writer), CLI registration and handler, core tests with a fixture store. Part B: error and edge-case handling and tests (invalid dates, unknown source, missing DB, unwritable output, empty result, formula guard, non-ASCII, quoting round trip, read-only counts, network block), end-to-end CLI tests through `build_parser`/`run_export`, and `docs/EVENT_LOG.md` §13.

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

An independent reviewer proposed: Single-pass SQL-pushdown with a registered Python normalizer; Streaming pipeline of generators with a CSV sink, no ExportError layer.

**Chosen:** the planned architecture

**Why:** The store is DuckDB, not SQLite, so Alternative 1's `sqlite3.create_function` is unavailable. A DuckDB Python UDF would also need a different registration path and different error semantics. The deciding trade-off is that the sort key must come from parsing four unnormalised timestamp formats. The planned two-pass design runs that parsing in plain Python, where it is easy to unit test. Large `raw_content` never passes through a sorter, and the sort-key list is small for a local operator tool. Alternative 2 adds abstractions a narrow single-command feature doesn't need. It also moves atomicity out of the library, and its ordering problem forces a buffering stage that brings back the two-pass design. The planned structure also mirrors `run_status`, which the PRD's CLI-convention constraint asks for.
