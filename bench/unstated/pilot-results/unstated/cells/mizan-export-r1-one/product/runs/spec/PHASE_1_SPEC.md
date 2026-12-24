# Phase 1 spec: `mizan events-export`

## Goal
Add the read-only subcommand `mizan events-export` so the operator can write the collected events to a CSV file that opens correctly in Excel, filtered by source id and an inclusive UTC date range.

## Scope
- New logic module `mizan/events/export.py`.
- New subparser and handler in `mizan/cli/events.py` (`mizan/cli/main.py` already registers the events subparsers; do not edit it unless the registration is found to be missing).
- Tests in `tests/events/`, fixture data in `tests/fixtures/events/`.
- Docs section in `docs/EVENT_LOG.md`.
- No new dependency. Standard library plus the already-present DuckDB through `EventStore`.

Before changing anything, read `mizan/cli/events.py` (`add_subparser`, `run_status`), `mizan/events/store.py` (schema, `EventStore`) and `tests/events/test_cli_events_status_e2e.py` to match conventions. Do not touch `mizan/data/`.

## Command interface
```
mizan events-export [--events-db-path PATH] [--source ID] [--since YYYY-MM-DD]
                    [--until YYYY-MM-DD] [--output PATH]
```
- `--events-db-path`: default `data/events/events.duckdb`, same as `events-status`.
- `--source`: one source id; optional (omitted means all sources).
- `--since`, `--until`: optional, both inclusive, read as UTC days.
- `--output`: default `events-export.csv` in the current directory.
- `--help` exits 0 and lists all of the above (AC1).

Exit codes: 0 on success (including 0 matching events); 1 on every validation, store or write error; argparse's own 2 only for unknown or missing options. Errors go to stderr as `HALT: <ErrorClass>: <message>`. Success prints one line to stdout: `events-export: exported <N> events to <path>`.

## Interfaces (declarations only)
```python
# mizan/events/export.py
class ExportError(RuntimeError):
    """Any user-facing export failure (bad date, bad range, unknown source, write failure)."""

CSV_COLUMNS: tuple[str, ...] = (
    "source_id", "item_id", "publisher_timestamp", "first_seen_at",
    "content_hash", "revision", "raw_content",
)

@dataclass(frozen=True)
class ExportFilters:
    source_id: str | None
    since: date | None          # inclusive UTC day
    until: date | None          # inclusive UTC day

def parse_date_arg(text: str, option: str) -> date: ...
    # strict YYYY-MM-DD; raises ExportError naming the option and the offending text

def build_filters(source: str | None, since: str | None, until: str | None) -> ExportFilters: ...
    # parses dates, then rejects since > until with ExportError naming both dates

def event_timestamp(publisher_timestamp: str | None, first_seen_at: datetime) -> datetime: ...
    # aware UTC datetime; falls back to first_seen_at (naive UTC treated as UTC)

def neutralise_formula(text: str) -> str: ...
    # prefix "'" when the first character is one of = + - @ TAB CR; otherwise unchanged

def export_events(store: EventStore, filters: ExportFilters, output: Path) -> int: ...
    # validates source against the store, writes the CSV atomically, returns the row count
```

## Part A (first agent)
Deliver the core implementation and its happy-path tests, and commit.

### Files
- `mizan/events/export.py` (new)
- `mizan/cli/events.py` (add the `events-export` subparser inside `add_subparser`, and `run_export`)
- `tests/events/test_export_core.py` (new)
- `tests/events/test_cli_events_export.py` (new, parser and happy-path CLI tests)
- Fixture builder in `tests/events/helpers.py` or a new `tests/events/export_helpers.py`, plus any fixture files under `tests/fixtures/events/`. Fixture stores are built by writing `event_items` rows directly through a writable `EventStore` in `tmp_path`, with no collection run and no network.

### Behaviour
1. **Row selection**: latest revision per `(source_id, item_id)`. If `--source` is given, only that source. Event timestamp as defined in the assumptions: parse `publisher_timestamp`, accepting these shapes: 14-digit `YYYYMMDDHHMMSS`, `YYYYMMDDTHHMMSSZ`, ISO-8601 with `Z` or an offset, and RFC-822 with numeric offsets or the zone names listed in the assumptions. Otherwise use `first_seen_at` as UTC. Everything is converted to aware UTC.
2. **Date filter**: keep a row when `since 00:00:00 UTC <= event timestamp < (until + 1 day) 00:00:00 UTC`. With only `--since` the upper bound is open, with only `--until` the lower bound is open (AC4). A row at `until 23:59:59.999999` is kept; a row at `until+1 day 00:00:00` is dropped.
3. **Ordering**: event timestamp ascending, then `source_id`, then `item_id`, so repeated exports are byte-identical.
4. **CSV format**: header row `CSV_COLUMNS`, one data row per exported event, file encoded `utf-8-sig`, opened with `newline=""`, comma delimiter, `csv.QUOTE_MINIMAL`. `publisher_timestamp` as stored (empty cell if NULL), `first_seen_at` as ISO-8601 UTC ending in `Z`, `revision` as an integer, `raw_content` decoded as UTF-8 with replacement for invalid bytes and written in full (AC2, AC9, AC10).
5. **Formula guard**: apply `neutralise_formula` to every text cell (source_id, item_id, publisher_timestamp, content_hash, raw_content).
6. **Streaming**: select only `row_id`, ids, timestamps and revision in the first pass using `fetchmany` (batch 1000), keep matches, sort, then fetch `raw_content` in batches of row ids while writing. Memory must not grow with total `raw_content` size.
7. **Atomic write**: temp file in the output file's directory, `os.replace` on success, removal of the temp file on any error. A pre-existing output file is replaced only on success.
8. **Read-only**: only `SELECT`; the handler opens `EventStore(path, read_only=True)`.
9. **CLI handler** `run_export(args)`: validate dates and range first (`build_filters`), then check the DB file exists (same message as `events-status`), open the store, call `export_events`, print the success line, return 0; catch `ExportError` and `EventStoreError` and print `HALT: ...`, return 1.
10. **Source validation (AC7)**: with `--source X`, accept `X` if it is in `SOURCE_IDS` or has at least one `event_items` row; otherwise raise `ExportError` whose message contains `X`. This happens before the temp file is created.

### Tests (Part A)
Run the tests for the files you change: `tests/events/test_export_core.py`, `tests/events/test_cli_events_export.py`, and the existing `tests/events/test_cli_events.py` and `tests/events/test_cli_events_status_e2e.py` (they depend on `mizan/cli/events.py`).
- `--help` through `build_parser().parse_args(["events-export","--help"])` exits 0 and the captured output contains `--source`, `--since`, `--until`, `--output` (AC1).
- Fixture store with at least three sources and several items, one item with two revisions: `run_export` with `--output` writes one header and one row per item, using the latest revision only (AC2).
- Source filter: every row has the requested source id and no other source appears (AC3).
- Date range: rows on the `since` day and `until` day are included, one second before `since` and the start of the day after `until` are excluded; also `--since` only and `--until` only (AC4).
- `event_timestamp` unit cases for each accepted shape, NULL, empty and unparseable fallback.
- Success line contains the count and the output path (AC12).

## Part B (second agent)
Continue from Part A's commits. Do not rewrite Part A's interfaces. Deliver edge cases, error handling, end-to-end and safety tests, and docs, and commit.

### Files
- `tests/events/test_export_errors.py` (new)
- `tests/events/test_export_csv_format.py` (new)
- `tests/events/test_export_readonly_network.py` (new)
- `tests/events/test_cli_events_export_e2e.py` (new; collect-then-export round trip with the existing mock transport helpers)
- `docs/EVENT_LOG.md` (new section)
- Small fixes in `mizan/events/export.py` or `mizan/cli/events.py` only where the new tests reveal bugs.

### Behaviour and edge cases to verify and fix
- **Bad range (AC5)**: `--since 2026-12-01 --until 2026-11-01` returns 1, stderr contains `HALT:` and the words `since` and `until` and both dates, and the output file does not exist. The DB is not opened (test with a non-existent DB path).
- **Bad date format (AC6)**: parametrise `2026-1-5`, `20261128`, `28/11/2026`, `2026-13-01`, `2026-02-30`, `""`, `abc`, and a date with a trailing space. Each returns 1 with `HALT:` and the option name, and creates no file.
- **Unknown source (AC7)**: `--source nope` returns 1, stderr contains `nope`, no output file (and no temp file left in the directory).
- **Empty result (AC8)**: a valid filter that matches nothing, and a registered source with no events, return 0, write a file with exactly one header row (read back with `csv`), and print `exported 0 events`.
- **Quoting (AC9)**: a fixture item whose `raw_content` contains a comma, a double quote and a newline (including `\r\n`), and an `item_id` with a comma, read back with `csv.reader(..., newline="")` as identical values (starting with non-trigger characters).
- **BOM and non-ASCII (AC10)**: the first three bytes are `EF BB BF`; Arabic text in `raw_content` and `item_id` decodes identically from the bytes as UTF-8 (`utf-8-sig`); there is exactly one BOM.
- **Formula guard**: cells starting with `=`, `+`, `-`, `@`, tab and CR come back prefixed with `'`, other cells unchanged; unit tests for `neutralise_formula`.
- **Write failure (AC11)**: output in a non-existent directory, output path that is an existing directory, and a forced failure mid-write (monkeypatch the row writing to raise after the first row) each return 1 with an error message, leave no output file and no temp file, and leave a previously existing output file byte-identical.
- **Overwrite**: an existing output file is replaced on success.
- **Missing DB**: a missing DB path returns 1 with the `events-status` style message and creates neither a DB nor an output file.
- **Read-only (AC14)**: count rows of `event_items`, `fetch_attempts` and `fetch_notes` before and after an export (via a separate read-only connection); counts are equal. Also assert the store was opened read-only (a write attempt through the export's connection fails).
- **No network (AC13)**: the autouse fixture in `tests/events/conftest.py` stays in force. Add a test that a socket connect attempt during `run_export` would fail (the fixture) and that the export succeeds, and that no `httpx` transport is constructed.
- **Large raw content**: a 100 KB `raw_content` is exported in full and read back identically (the Excel cell limit is documented, not enforced).
- **Invalid bytes**: `raw_content` holding invalid UTF-8 exports with replacement characters and exit 0.
- **Determinism**: two exports of the same data are byte-identical.
- **E2E**: use `run_collect` with the mock transport and the fixture feeds as in `test_cli_events_status_e2e.py`, then `run_export`; check the column set and that `--source fed` yields only `fed` rows.

### Docs
Add a section to `docs/EVENT_LOG.md` after the `events-status` section: usage line, each option with its default, the inclusive UTC date semantics, the event-timestamp fallback, latest-revision-only behaviour, the exit codes and error format, the column table (name, meaning, format), the BOM and Excel notes (open the file directly in Excel; the 32,767-character cell limit truncates display only), the formula-prefix rule and its effect on read-back, the overwrite behaviour, and the fact that the command is read-only and makes no network request. Keep the existing headings and text, and make sure `tests/docs/test_event_log_docs.py` still passes.

### Tests to run (Part B)
Run your new test files, the Part A test files, `tests/docs/test_event_log_docs.py`, and the existing `tests/events/` tests for the modules you touched. Do not run the whole suite repeatedly; OSA runs it once and gives the reviewer the result (AC15).

## Acceptance-criteria mapping
- AC1: Part A (parser and `--help` test).
- AC2: Part A (happy path); Part B (e2e).
- AC3: Part A (source filter).
- AC4: Part A (date range, inclusive bounds).
- AC5: Part B (bad range).
- AC6: Part B (bad date formats).
- AC7: Part B (unknown source).
- AC8: Part B (empty result).
- AC9: Part B (quoting round trip).
- AC10: Part B (BOM and non-ASCII).
- AC11: Part B (write failure, no partial file).
- AC12: Part A (success line); Part B (e2e).
- AC13: Part B (no network), with the autouse fixture applying to all new tests.
- AC14: Part B (row counts before and after, read-only connection).
- AC15: Both parts avoid changing existing behaviour; the existing suite is run once by OSA and reviewed.

## Documentation sources
- None: the research report supplied no documentation sources, so no URLs are cited. The spec relies on the repository files named above.

## Out of scope for this phase
- Scraping article text or fetching any URL found inside an item.
- Changes to the gate's scoring rules or thresholds.
- Signals, models or features built from events.
- Any LLM, summarisation or synthesis step.
- Paper or live trading and order placement.
- Writing native `.xlsx` files (CSV only).
- Changing how events are collected, stored or versioned (no schema change, no new tables).
- Data retention or pruning.
- Any network access during export.
- Exporting revision history, fetch attempts or other tables.
- Any new runtime or dev dependency.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The PRD calls the event log "SQLite". The repo's real store is the existing append-only DuckDB file used by `mizan.events.store.EventStore` (table `event_items`, opened with `read_only=True`). The export reuses that store and adds no SQLite code. The PRD's tables and columns map onto `event_items` (source_id, item_id, revision, raw_content, content_hash, publisher_timestamp, first_seen_at).
- [risky] `--events-db-path` is added with the same default as `events-status` (`data/events/events.duckdb`). A missing DB file exits 1 with a `HALT: EventStoreError: no events database at <path>; run events-collect first` message and creates no DB file and no output file. This follows the existing convention.
- [risky] Options: `--source ID`, `--since YYYY-MM-DD`, `--until YYYY-MM-DD`, `--output PATH` (default `events-export.csv`) and `--events-db-path`. `--source` is single-valued, unlike `events-collect`'s repeatable `--source`, and has no argparse `choices`. An unknown id must be reported by our own check (AC7), not by argparse's exit code 2.
- [risky] A "source id that does not exist in the store" means an id that is neither in the `SOURCE_IDS` register nor present in `event_items`. A registered source with zero stored events is valid and yields a header-only CSV with exit 0 (AC8). An id that is not registered but is present in `event_items` is also accepted, to avoid hiding stored data.
- [risky] `publisher_timestamp` is a free-form VARCHAR in the store. Observed shapes are GDELT `20261128231500`, GDELT DOC `20261129T110000Z`, RFC-822 (`Fri, 28 Nov 2026 14:00:00 -0500`, `... GMT`, `... EST`) and ISO-8601 (`2026-11-28T12:00:00Z`). The export parses these in Python into an aware UTC "event timestamp", which is then used for filtering and ordering. If parsing fails or the value is NULL or empty, the event timestamp falls back to `first_seen_at` (naive UTC in the DB, treated as UTC). This extends the PRD's NULL fallback to unparseable values, so every row has a filterable date.
- [risky] Date semantics: `--since` is inclusive from 00:00:00 UTC of that day. `--until` is inclusive through 23:59:59.999999 UTC of that day, as a half-open bound at the next day's midnight. A date-only input is never interpreted in local time. A naive timestamp with no zone is treated as UTC. A timestamp with an unknown zone abbreviation (other than GMT/UT/UTC/Z/EST/EDT/CST/CDT/MST/MDT/PST/PDT) falls back to `first_seen_at`.
- [risky] Only the latest revision of each `(source_id, item_id)` is exported, one row per item. Filters apply to the latest revision's event timestamp, not to earlier revisions.
- [risky] The `publisher_timestamp` and `first_seen_timestamp` CSV columns are written as stored text for `publisher_timestamp` and as ISO-8601 UTC with a `Z` suffix for `first_seen_at`. The tests use the Python `csv` module to read the file back. Rows are ordered by the event timestamp ascending, then source id, then item id. Ties compare as strings, which is deterministic.
- [risky] CSV columns, in order: `source_id`, `item_id`, `publisher_timestamp`, `first_seen_at`, `content_hash`, `revision`, `raw_content`. `raw_content` is a BLOB; it is decoded as UTF-8 with `errors="replace"`, so undecodable bytes become U+FFFD. The export never fails on malformed bytes. `raw_content` is exported in full, without truncation.
- [risky] Formula-injection guard: any text cell whose first character is `=`, `+`, `-` or `@` is prefixed with a single quote `'`. Tab and carriage return as first characters are also prefixed. This applies to text columns only. `revision` is an integer and is never prefixed, and negative numbers are not a concern for it. This changes the value read back by the csv module for such cells, which is intended, and the docs state it. The AC9 and AC10 tests use values that do not start with a trigger character.
- [risky] Output behaviour: an existing output file is overwritten without asking. The CSV is written to a temporary file in the same directory as the target and moved into place with `os.replace` only on success. On any failure the temp file is removed. A missing parent directory is not created, and that case is an error (exit 1, no file). If the output path is an existing directory, that is an error too.
- [risky] Errors follow the existing convention: a message to stderr prefixed `HALT: <ErrorClass>: ...` and return code 1. Validation failures (bad date, since after until, unknown source) use the prefix `HALT: ExportError:` and return 1. Argparse's own exit 2 occurs only for unknown or missing options. AC5 to AC7 require "non-zero", which 1 satisfies. A bad date is validated by our own parser, not by an argparse `type=` callable, so the exit code and message format are controlled by us.
- [risky] Validation order: dates are parsed first, then since versus until, then the DB path is checked, then the source is checked. A bad date or since-after-until never opens the DB.
- [risky] Date strict format: exactly `YYYY-MM-DD` (4-2-2 digits, ASCII, real calendar date). `datetime.date.fromisoformat` is not used on its own because Python 3.11+ accepts `20261128` and other ISO shapes. The format is checked with an explicit pattern first, then the calendar date is validated.
- [safe] Rows are streamed from DuckDB in batches (`fetchmany`, 1000 rows) so a large export does not load everything. Because the event timestamp is computed in Python, the SQL selects the latest revision per item and the Python layer filters. Sorting may need a bounded in-memory key list of (event timestamp, source_id, item_id, row_id) per exported row, which is small compared with `raw_content`. The raw content is then fetched in batches by `row_id`.
- [safe] The file is written as UTF-8 with BOM (`utf-8-sig`), `newline=""`, comma delimiter, `csv.QUOTE_MINIMAL`, `\r\n` line terminator (the `csv` default), which is what Excel expects.
- [safe] Excel truncates a cell at 32,767 characters when opened. The CSV keeps the full value, and the docs say so.
- [safe] The success message goes to stdout in the form `events-export: exported <N> events to <path>` (the path is printed as given). `N` is 0 for an empty result, giving `exported 0 events`. A header-only file is still written for 0 events.
- [defaulted] Source ids are matched case-sensitively and without trimming.
- [defaulted] The CLI module for the new command is `mizan/cli/events.py` (added to the existing `add_subparser`), and the export logic is a new `mizan/events/export.py`. The paths come from the repository as read, and the work does not touch `mizan/data/`.
- [defaulted] The docs go in a new section of `docs/EVENT_LOG.md`, after the `events-status` section. The new section's heading must not disturb the existing `tests/docs/test_event_log_docs.py` text checks.
- [defaulted] The CLI handler takes the same injectable arguments style as `run_status`, and a `run_export(args)` function is exposed for tests, as with `run_collect` and `run_status`.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A test exports items whose item_id, publisher_timestamp, content_hash and raw_content start with each of =, +, -, @, TAB and CR. It checks that each cell reads back as the original value prefixed with exactly one single quote. It also checks that cells starting with any other character, including a space or a non-ASCII letter, read back unchanged, and that the revision column is never prefixed. _(security: The formula guard prefixes a single quote to cells starting with =, +, -, @, tab or CR. Excel shows the apostrophe literally when it comes from a CSV, so negative numbers or signed values in raw_content change. Also, a guard that covers only the first character misses payloads in other places, such as after a leading space.)_
S2. A test with an item that has two revisions checks that the exported row carries the highest revision number and that its raw_content comes from that revision. It also checks that the date filter is applied to the latest revision's event timestamp only. docs/EVENT_LOG.md states that revision history is not exported. _(data: Only the latest revision of each item is exported, and the filter uses that revision's timestamp. An item whose earlier revision matched the date range can drop out of the export once a later revision falls outside it. The user may not expect this.)_
S3. A test supplies publisher_timestamp values that are unparseable, have an unknown zone abbreviation, are empty or are NULL. It checks that each such row is filtered and ordered by first_seen_at in UTC and that its publisher_timestamp cell is written as stored. docs/EVENT_LOG.md documents this fallback. _(data: The event timestamp is parsed from free-form publisher_timestamp strings. Unparseable values or unknown zones fall back to first_seen_at without notice. This can put events on a different date than the publisher's timestamp suggests, and the user will not know it happened.)_
S4. The raw_content fetch uses a fixed batch size of at most 1000 row ids. A test with a fixture of several items, each with 100 KB or more of content, checks that export_events never selects raw_content for the whole result set in one query. It does this by wrapping or spying on the store connection. _(performance: The memory bound depends on the first pass keeping only small columns. If raw_content is fetched in batches of row ids, a batch of very large blobs can still use a lot of memory, and a single large export could exhaust it.)_
S5. The export reads only through the public EventStore interface or one documented query helper in mizan/events/export.py. A test fails if any column in CSV_COLUMNS is missing from the event_items schema. No code outside mizan/events/ and mizan/cli/events.py is changed, and no new SQL write statement appears in the module. _(maintenance: The PRD says the event log is SQLite and the spec uses DuckDB through EventStore. The export therefore depends on EventStore internals such as the _con connection and the event_items column names. A later change to the schema could silently break the export.)_

### Explicitly out of scope

- Out of scope: cleanup of temp files after a hard process kill, preservation of the existing output file's permissions or ownership, and a confirmation prompt or --force flag before overwriting. The docs state that an existing output file is overwritten. _(user-impact)_
