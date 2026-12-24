# Project context: `mizan events-export`

## Summary
Add a read-only CLI command `mizan events-export` to the existing Mizan CLI. It writes the latest revision of each collected event to an Excel-friendly CSV. It can filter by source id (`--source`), by an inclusive UTC date range (`--since`, `--until`, both `YYYY-MM-DD`), and by output path (`--output`). It prints a count and the path, and exits non-zero with a clear message on bad input. The PRD is locked. Its "Original request" says: "Add a command `mizan events-export` that saves the collected events to a CSV file so I can open them in Excel. I want to be able to pick the source and a date range."

## Stack and why
- Python, stdlib only (`csv`, `argparse`, `datetime`, `email.utils`, `re`, `os`, `tempfile`, `hashlib`), because the PRD forbids new dependencies.
- DuckDB through the existing `mizan.events.store.EventStore`, because the event store is DuckDB, not SQLite. The store is opened read-only.
- pytest, with the existing autouse no-network fixture in `tests/events/conftest.py`.

## Repo layout (verify against the repo; paths are inferred)
- `mizan/events/store.py`: existing `EventStore`. Tables are `event_items`, `fetch_attempts` and `fetch_notes`. Do not modify.
- `mizan/events/register.py`: existing, exposes `SOURCE_IDS`. Do not modify.
- `mizan/events/export.py`: NEW, the whole export engine.
- `mizan/cli/events.py`: existing, hosts `add_subparser`, `events-collect`, `events-status` and `run_status`. Gains the `events-export` subparser and `run_export`.
- `mizan/cli/main.py`: already calls `events_cli.add_subparser`. It should need no edit.
- `tests/events/export_helpers.py`: NEW shared helpers.
- `tests/events/test_export.py`: NEW engine tests.
- `tests/events/test_cli_events_export.py`: NEW CLI tests.
- `tests/fixtures/events/export_items.json`: NEW fixture.
- `docs/EVENT_LOG.md`: add an `events-export` section.
- `.gitignore`: add `events-export.csv`.
- Never put code under any directory named `data`, because `.gitignore` ignores them.

## Conventions
- The CLI follows `events-status`: a thin `run_*` function returns an exit code. Errors print `HALT: ExportError: <message>` to stderr and return 1. Success output goes to stdout.
- Only `mizan/events/export.py` touches DuckDB, dates and the output file. `run_export` does none of these.
- `export.py` never imports `mizan.cli.*` and never imports network libraries (`httpx`, `urllib`, `requests`, `socket`).
- `export.py` uses module-level `import csv` and `import os` and calls `csv.writer` and `os.replace` through those modules, so tests can patch them.
- Tests use fixtures only and write only under `tmp_path`.
- Existing tests are not edited.

## Constraints
- Read-only store access. No network. No new dependency. Do not change how events are collected, stored or versioned.
- No `.xlsx` output. No scraping, no scoring changes, no LLM step, no pruning.

## Glossary
- **Item**: identified by `(source_id, item_id)`.
- **Revision**: an integer per item. The latest is the max.
- **event_timestamp**: the UTC instant used for date filtering. It is the parsed `publisher_timestamp`, or `first_seen_at` if that is NULL or unparseable.
- **Neutralised cell**: a text cell with a `'` prefix because it starts with `=`, `+`, `-`, `@`, tab or CR.

## Research digest
Research was disabled, so the report is empty. No external claim is relied on. Technical choices come from the PRD, project memory (DuckDB `EventStore`, `mizan/events/` package, `tests/events/` with an autouse no-network fixture, `.gitignore` ignoring `data/`) and the spec debate. Publisher timestamps are free-form strings (GDELT 14-digit, RFC 822 and ISO), so parsing is done defensively in Python.

## Phase plan
- **Phase 1 (the only phase)**: the export engine and its tests (Part A). Then the CLI command, docs, `.gitignore` and CLI tests (Part B).

## Planned architecture
One library module, `mizan/events/export.py`, owns all behaviour behind a single function, `export_events(db_path, output_path, *, source, since, until)`. The function takes raw option strings and raises only `ExportError`. The CLI is a thin adapter that registers flags, calls the function, prints and returns an exit code. Each concern lives in one place. Validation, filtering, CSV quoting and BOM, formula neutralisation and the atomic write are tested without argparse. CLI tests only prove wiring, messages and exit codes. This matches the existing `events-status` pattern. It also stops two agents who cannot talk to each other from duplicating or disagreeing about date logic.

`publisher_timestamp` is a free-form VARCHAR, so the date filter cannot be pushed into SQL. SQL selects the latest revision per item and applies the source filter. Python parses timestamps to UTC and filters by calendar day, inclusive at both ends. Large `raw_content` is not held in memory all at once. The output is written to a temp file in the output's directory, using `utf-8-sig`, `newline=''` and `csv.writer`. It is moved into place with `os.replace` only after a complete write. The temp file is removed on any exception, so a failure leaves no partial file and any pre-existing output is untouched. The store is opened read-only, so AC14 holds by construction. It is also proven by a `duckdb.connect` spy, the file sha256 and all-table row counts.

The alternative of putting the logic into `run_export` was rejected. It would be untestable without argparse and would risk the CLI touching the store. An alternative of SQL-side date filtering was rejected because the stored timestamps come in several formats.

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

An independent reviewer proposed: Single-pass SQL view with Python timestamp UDF; Two-stage export: stage filtered rows, then write CSV.

**Chosen:** the planned architecture

**Why:** The planned design keeps all behaviour in one library function, `export_events`, with a thin CLI adapter. That fits the existing `events-status` pattern, the narrow scope and the no-new-dependency constraint. The store is DuckDB, and `publisher_timestamp` is a free-form string in several formats. Python-side date parsing is therefore the right choice. It is unit-testable without a database, and a UDF would make validation errors and tests harder. The two-stage spool adds a second write of large `raw_content`, extra cleanup paths and more failure modes, for a single-format command with no need to release the store early. The read-only open already covers the collector-lock case. The UDF alternative's only real gain is reading less `raw_content` for narrow ranges. The plan avoids that cost by selecting keys and timestamps first and then reading content in batches. The reviewer also flagged the SQLite/DuckDB mismatch. The plan already handles it: it opens the store through `EventStore` read-only, and the spec tells agents to verify names against the real code before coding.
