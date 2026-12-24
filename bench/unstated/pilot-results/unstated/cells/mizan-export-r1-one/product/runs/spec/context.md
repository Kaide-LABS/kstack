# Project context: `mizan events-export`

## Summary
Add a read-only subcommand `mizan events-export` to the existing Mizan CLI. It writes events from the local event store to an Excel-friendly CSV, filtered by source id and by an inclusive UTC date range. The change is narrow and fits in one build phase.

## Stack and why
- Python 3.11 to 3.14 (`requires-python` in `pyproject.toml`), standard library only for the new code: `argparse`, `csv`, `datetime`, `email.utils`, `os`, `pathlib`, `re`, `tempfile`. No new runtime or dev dependency (PRD constraint).
- DuckDB (already pinned in `pyproject.toml`) through the existing `mizan.events.store.EventStore`, opened with `read_only=True`. This is the project's real event store; reusing it keeps read-only behaviour identical to `events-status`.
- pytest (already pinned) with the existing autouse no-network fixture in `tests/events/conftest.py`.

## Repo layout (relevant parts, verified by reading the repository)
- `mizan/cli/main.py`: top-level parser. It already calls `events_cli.add_subparser(subparsers)`, so no change there is needed.
- `mizan/cli/events.py`: holds `add_subparser` and the handlers `run_collect` and `run_status`. The export subparser and `run_export` go here.
- `mizan/events/store.py`: `EventStore` (DuckDB; context manager; `_con` connection), table `event_items(row_id, source_id, item_id, revision, raw_content BLOB, content_hash, publisher_timestamp VARCHAR, first_seen_at TIMESTAMP, ...)`, `UNIQUE (source_id, item_id, revision)`.
- `mizan/events/register.py`: `SOURCE_IDS`, `SOURCE_REGISTER`.
- `mizan/events/export.py` (new): the export logic, independent of argparse.
- `tests/events/` (package, with `conftest.py` and `helpers.py`), `tests/fixtures/events/` for fixture data, `docs/EVENT_LOG.md` for docs, `tests/docs/test_event_log_docs.py` for text checks on that doc.
- Never place code under any directory named `data` (`.gitignore` ignores them). This is why the code goes in `mizan/events/`.

## Conventions (taken from `events-status`)
- Error output: `HALT: <ErrorClass>: <message>` on stderr, return code 1. Handlers return an int; `main()` returns it.
- `--events-db-path` option with default `data/events/events.duckdb`. A missing DB file is reported without creating one.
- Handlers are plain functions `run_x(args, ...) -> int` that tests call directly after `build_parser().parse_args([...])`.
- Logic modules take injected time and I/O where relevant; the export needs no clock.
- Type hints throughout, module docstrings, `from __future__ import annotations`, line length as in the existing files (about 100).

## Constraints
- Read-only store access: only `SELECT` statements, connection opened `read_only=True`. No `INSERT`, `UPDATE`, `DELETE`, DDL or `ensure_schema()` call.
- No network access of any kind during export, and no URL in an item is ever fetched.
- No change to how events are collected, stored or versioned, to the gate, or to anything outside the event-log CLI, docs and tests.
- No `.xlsx` output, no retention or pruning, no LLM step.
- Failed exports leave no output file and no stray temp file.
- Untrusted text (feed content) goes into a spreadsheet, so the formula-injection guard is required.

## Glossary
- **Event / item**: a row identity `(source_id, item_id)` in `event_items`; each content change adds a revision.
- **Latest revision**: the row with the highest `revision` for an identity.
- **Event timestamp**: the parsed `publisher_timestamp` in UTC, falling back to `first_seen_at` (UTC) when it is NULL, empty or unparseable. This is the value the date filter and ordering use.
- **BOM**: the UTF-8 byte order mark `EF BB BF` at the start of the file, which makes Excel detect UTF-8.
- **Formula-injection guard**: prefixing a text cell that begins with `=`, `+`, `-` or `@` (also tab and carriage return) with `'`.

## Research digest
No research was done (research was disabled), so there are no external documentation sources to cite and the spec relies on the repository itself and on the standard library behaviour described in the locked PRD. The technical choices (UTF-8 with BOM through `utf-8-sig`, `newline=""` for the csv module, write to a temp file then `os.replace`, read-only DuckDB connection, strict date pattern before calendar validation) are standard practice and are checked by tests rather than by any external claim. The one real-world finding comes from reading the repo: the store is DuckDB (not SQLite) and `publisher_timestamp` is a free-form string in several formats, which drives the timestamp-parsing design.

## Planned architecture
A new pure-ish module `mizan/events/export.py` owns the behaviour: strict date parsing, source validation, timestamp normalisation, row selection and the atomic CSV write. It exposes a small interface (`ExportFilters`, `export_events`, `ExportError`) that raises `ExportError` for every user-facing failure. The CLI handler `run_export` in `mizan/cli/events.py` only translates arguments into filters, opens the store read-only, calls the module, and maps `ExportError`/`EventStoreError` to `HALT:` messages and exit code 1. This split follows the existing `status.py`/`events.py` pattern, lets most tests run against the module with a fixture DB, and keeps argparse concerns out of the logic.

The date filter cannot be pushed into SQL because `publisher_timestamp` is a VARCHAR holding several formats. So SQL narrows the data to the latest revision per `(source_id, item_id)` (and to the requested source), and Python computes the event timestamp and applies the half-open UTC range `[since 00:00, until+1 day 00:00)`. To keep memory bounded, the first pass streams only the small columns (`row_id`, ids, timestamps) with `fetchmany`, keeps those that match, and sorts that compact list; the second pass fetches `raw_content` for the chosen `row_id`s in batches while writing. The alternative, loading all rows with content into memory, was rejected because raw content can be large. The alternative of `strptime` in DuckDB SQL was rejected because it would not handle RFC-822 zone names.

The write is atomic: the CSV goes to a temporary file created in the destination directory (so `os.replace` stays on one filesystem), is flushed, and replaces the target only after the last row; any exception removes the temp file and leaves any previous output untouched. All validation (dates, range order, DB existence, source existence) completes before the temp file is created, so validation failures never touch the filesystem. The store is only ever opened with `read_only=True` and used with `SELECT`, which satisfies the read-only constraint; a test compares table row counts before and after.

## Phase plan
- Phase 1 (the only phase): the complete feature: `export.py`, the CLI subcommand, fixtures, tests in `tests/events/`, and the docs section in `docs/EVENT_LOG.md`. Part A is the core implementation and happy-path tests. Part B is edge cases, error handling, end-to-end and no-network and read-only tests, and the docs.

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

An independent reviewer proposed: SQL-side normalised filter via registered function; One-time normalised temp table, then pure-SQL export; Generator pipeline with an injected row source.

**Chosen:** the planned architecture

**Why:** The planned two-pass design fits this project better than any of the three alternatives. The store is DuckDB, and I checked that by reading `mizan/events/store.py`. `publisher_timestamp` is a free-form VARCHAR with several formats, including RFC-822 zone names. That makes the date rules awkward to express as a SQL function. They are also much easier to unit test as plain Python. Alternative 1 depends on the engine's UDF support. A DuckDB Python UDF is slower and more awkward than sqlite3's `create_function`, and ordering by a UDF may force buffering anyway. Alternative 2 needs a temp or attached database next to a strictly read-only handle, which is more machinery than a narrow command needs. Alternative 3 adds abstraction for exports that don't exist yet, and it still needs the two-pass trick inside the reader to bound memory. The plan keeps validation ahead of any filesystem change and follows the existing `status.py`/`events.py` split. Its memory bound is a compact key list, which is simple to test.
