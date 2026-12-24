# Phase 1 spec: `mizan events-export`

## Goal
Ship the complete `mizan events-export` command: a read-only export of the latest revision of each collected event to an Excel-friendly CSV, filtered by optional source id and optional inclusive UTC date range, with clear errors, no partial files, tests and docs.

## Scope
- New library `mizan/events/export.py`.
- New subcommand `events-export` registered in `mizan/cli/events.py` (`add_subparser`) with handler `run_export`. `mizan/cli/main.py` is unchanged.
- New tests in `tests/events/`, new fixtures in `tests/fixtures/events/`.
- New section 13 in `docs/EVENT_LOG.md`.
- No changes to `mizan/events/store.py`, collection, schema or versioning. No new dependency.

## Part A (first agent)

### Files
- NEW `mizan/events/export.py`
- EDIT `mizan/cli/events.py` (register subcommand, add `run_export`)
- NEW `tests/events/test_export_core.py`
- NEW fixture builders in `tests/events/export_helpers.py` (a helper that builds a tmp DuckDB store through `EventStore.record_success_with_items` with `AttemptRow` and `ParsedItem`, no network)
- NEW fixtures under `tests/fixtures/events/` as needed (for example `export_arabic.xml`, an RSS body with Arabic text, and `export_formula.xml`, titles starting with `=`, `+`, `-`, `@`)

### Interfaces
```python
# mizan/events/export.py
EXPORT_COLUMNS: tuple[str, ...] = (
    "source_id", "item_id", "publisher_timestamp", "first_seen_at",
    "content_hash", "revision", "raw_content",
)
BATCH_SIZE: int = 1000

class ExportError(RuntimeError): ...

@dataclass(frozen=True)
class ExportResult:
    count: int
    path: Path

def parse_cli_date(text: str, *, option: str) -> date:
    """Strict YYYY-MM-DD; raises ExportError naming the option and the bad text."""

def parse_publisher_timestamp(value: str | None) -> datetime | None:
    """Aware UTC datetime for RFC 822, ISO 8601, GDELT DATEADDED, GDELT DOC seendate;
    None for NULL, empty, or unparseable input. Never raises."""

def guard_cell(value: str) -> str:
    """Prefix a single quote when the text starts with = + - @ tab or CR."""

def export_events(
    db_path: Path,
    output: Path,
    *,
    source_id: str | None = None,
    since: date | None = None,
    until: date | None = None,
) -> ExportResult:
    """Read-only. Raises ExportError (and lets EventStoreError propagate) on any handled failure."""
```

CLI, added to `mizan/cli/events.py`:
```
mizan events-export [--events-db-path PATH] [--source ID] [--since YYYY-MM-DD]
                    [--until YYYY-MM-DD] [--output PATH | -o PATH]
```
- `--events-db-path` default `data/events/events.duckdb`; `--source` default None (all sources), one value, no argparse `choices`; `--since` and `--until` default None, taken as plain strings and validated in the handler; `--output` default `events-export.csv`.
- `run_export(args) -> int` returns 0 on success, 1 on any handled error. The signature accepts only `args` (no injected network objects: there is no network).

### Behaviour
1. Order of operations in `run_export` / `export_events`: parse and validate `--since`/`--until` (AC5, AC6) → check `since <= until` → check the DB file exists → open `EventStore(db_path, read_only=True)` → validate source id → collect matches → write → report. Nothing is written to disk until all validation has passed.
2. Date validation: text must match `^\d{4}-\d{2}-\d{2}$` and be a real calendar date. Error text: `HALT: ExportError: invalid --since value '<text>': expected YYYY-MM-DD`. Start after end: `HALT: ExportError: --since <since> is later than --until <until>`. Both go to stderr, exit 1, no file.
3. Missing DB: `HALT: EventStoreError: no events database at <path>; run events-export after events-collect` (exact wording free, must name the path), exit 1, no file, no DB created.
4. Source validation: a source exists if it is in `SOURCE_REGISTER` or has a row in `event_items` or `fetch_attempts`. Otherwise `HALT: ExportError: unknown source id '<id>'`, exit 1, no file (AC7).
5. Latest revision: for each `(source_id, item_id)` take the row with the max `revision`. Filter on the latest revision's own `publisher_timestamp` and `first_seen_at`.
6. Effective timestamp: `parse_publisher_timestamp(publisher_timestamp)` if not None, else `first_seen_at` interpreted as UTC. Keep rows with `since 00:00 UTC <= ts < (until + 1 day) 00:00 UTC` (either bound optional). Source filter keeps only rows whose `source_id` equals the given id.
7. Order: effective timestamp ascending, then `source_id`, then `item_id`.
8. Memory: pass 1 keeps only sort key and `row_id`; pass 2 reads full rows by `row_id` in batches of `BATCH_SIZE`.
9. Cells: `source_id`, `item_id`, `publisher_timestamp` (raw string; empty if NULL), `first_seen_at` (ISO 8601 UTC with `Z`), `content_hash`, `revision` (integer, unguarded), `raw_content` (bytes decoded UTF-8, `errors="replace"`). All text cells pass through `guard_cell`.
10. File: header row then one row per event. Encoding `utf-8-sig`, `newline=""`, `csv.writer`, delimiter `,`, `QUOTE_MINIMAL`, `lineterminator="\r\n"`. The header is always written, even for 0 events.
11. Atomic write: temp file in the target's directory, flush plus `os.fsync`, then `os.replace` onto the target. On any exception the temp file is removed and the exception becomes `ExportError` (AC11). The parent directory is never created. An existing target is replaced only on success.
12. Success: print `events-export: exported <N> events to <output path as given>` to stdout; return 0 (AC12, AC8).
13. Read-only: the connection is `read_only=True`; the module contains only `SELECT` statements. No network module is imported.

### Part A tests (`tests/events/test_export_core.py`)
Run with `pytest tests/events/test_export_core.py`.
- AC1: `build_parser().parse_args(["events-export", "--help"])` raises `SystemExit(0)`; captured help lists `--source`, `--since`, `--until`, `--output`.
- AC2: store with several events; `run_export` with `--output out.csv` creates the file with 1 header row and one row per latest-revision event (use `csv.reader` on text opened with `encoding="utf-8-sig", newline=""`).
- AC3: two sources in store; `--source fed` gives only `fed` rows.
- AC4: events spread over dates including RFC 822 with a non-UTC offset, ISO Z, GDELT `DATEADDED`, `seendate`, NULL (falls back to `first_seen_at`); `--since`/`--until` bounds are inclusive at both ends, and an event at `until 23:59:59 UTC` is included while `until+1 00:00:00` is excluded.
- Unit tests of `parse_publisher_timestamp` for all four shapes, `-0500`, `EST`, NULL, empty, garbage; `parse_cli_date` valid and invalid; `guard_cell` for each trigger and for non-triggers.
- Latest revision only: an item with revisions 1 and 2 yields one row with revision 2 and revision 2's content; the date filter uses revision 2's timestamps.
- Ordering is deterministic and ascending with ties broken by source id then item id.

## Part B (second agent)
Part B continues from Part A's commits and must not rewrite Part A's interfaces.

### Files
- NEW `tests/events/test_export_errors.py`
- NEW `tests/events/test_export_e2e.py`
- EDIT `docs/EVENT_LOG.md` (new section 13)
- Small fixes to `mizan/events/export.py` / `mizan/cli/events.py` only where Part B tests expose defects.

### Behaviour and tests to add
Run with `pytest tests/events/test_export_errors.py tests/events/test_export_e2e.py tests/docs/test_event_log_docs.py`, plus `pytest tests/events/test_cli_events.py tests/events/test_cli_events_status_e2e.py` because they share `mizan/cli/events.py`.
- AC5: `--since 2026-12-01 --until 2026-11-01` exits 1, stderr names the problem (contains `later than` and both dates), output path does not exist.
- AC6: parametrised bad dates (`2026-1-5`, `20261128`, `28/11/2026`, `2026-13-01`, `2026-02-30`, `2026-11-28T00:00`, empty string) for both options exit 1 with the option name in stderr and no file.
- AC7: unknown source id exits 1, stderr contains the id, no file. A registered source with no events exits 0 with a header-only file.
- Missing DB file: exit 1, no output file, no DB file or parent directory created.
- AC8: filters that match nothing exit 0, the file bytes are the BOM plus the header line only, and stdout says `exported 0 events`.
- AC9: values with comma, double quote, `\n` and `\r\n` (placed in `item_id` and in `raw_content`, none starting with a guard character) read back identical through `csv.reader(open(..., newline="", encoding="utf-8-sig"))`.
- AC10: first three bytes are `EF BB BF`; an Arabic fixture value decodes identically from UTF-8; a non-UTF-8 `raw_content` (use `eia_latin1.xml`) exports without error as valid UTF-8 with replacement characters.
- Formula guard: cells starting with `=`, `+`, `-`, `@` are read back as `'` plus the original; `revision` is not prefixed.
- AC11: output in a non-existent directory, and output path that is a directory, exit 1 with an error message and leave no `.tmp` file or target; a pre-existing target file is left byte-identical when the export fails. Also simulate a write failure mid-export (monkeypatch the writer to raise after the first rows) and assert no temp file remains.
- AC12: stdout contains the count and the exact output path given.
- AC13: the autouse `_no_real_network` fixture is active; additionally monkeypatch `socket.socket.connect` and `httpx.HTTPTransport.handle_request` to fail, run an export, and confirm it succeeds; assert `mizan/events/export.py` imports no `httpx`, `urllib`, `socket` or `requests` (text check).
- AC14: count rows of `event_items`, `fetch_attempts`, `fetch_notes` before and after an export, and compare the DB file's rows through a fresh read-only connection; assert the store was opened with `read_only=True` (spy on `EventStore.__init__`) and that `export.py` contains no `INSERT`, `UPDATE`, `DELETE`, `CREATE` or `ALTER` text.
- AC15: after the final commit, run the tests of the files this phase edited (`tests/events/test_cli_events.py`, `tests/events/test_cli_events_status_e2e.py`, `tests/docs/test_event_log_docs.py`) and the new tests. OSA runs the full suite once; do not run it repeatedly.
- End-to-end: through `mizan.cli.main.build_parser` and `run_export`, collect a fixture store with `run_collect` (using `Router`, `full_router`, `FakeClock` from `tests/events/helpers.py`, mock transport only), then export with each filter combination and check the CSV.
- Documentation: `docs/EVENT_LOG.md` §13 documents the command, every option with its default, the exit codes, the CSV columns in order with their meaning, the effective-timestamp rule and supported timestamp shapes, the inclusive UTC day semantics, latest-revision-only, ordering, the formula guard (and that a guarded cell reads back with a leading `'`), the 32,767-character Excel cell limit, overwrite behaviour, and an example. It must not contain the forbidden tokens checked in `tests/docs/test_event_log_docs.py`.

## Acceptance-criteria mapping
- AC1: Part A help test.
- AC2: Part A export test, Part B end-to-end.
- AC3: Part A source filter test.
- AC4: Part A date range tests.
- AC5: Part B.
- AC6: Part B.
- AC7: Part B.
- AC8: Part B.
- AC9: Part B.
- AC10: Part B.
- AC11: Part B.
- AC12: Part B.
- AC13: Part B (and the autouse fixture in every test).
- AC14: Part B.
- AC15: Part B (targeted tests by the agent; full suite by OSA).

## Documentation sources
- none (no documentation URLs were supplied; none are cited)

## Out of scope for this phase
- Native `.xlsx` output; any format other than CSV.
- Exporting revision history or `fetch_attempts`, `fetch_notes`, `previous_success_at`, `present_at_first_collection`.
- Changes to collection, storage, schema, versioning, retention or pruning.
- Scraping article text or fetching any URL found inside an item; any network access.
- Changes to the gate, scoring, signals, models, LLM or trading code.
- Adding new dependencies; changing `mizan/cli/main.py` or `.gitignore`.
- Normalising or rewriting stored `publisher_timestamp` values in the store.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The event store is the existing DuckDB file (`event_items`, `fetch_attempts`, `fetch_notes` in `mizan/events/store.py`), not SQLite. The PRD's "SQLite" wording is read as "the local event log". The export opens it with `EventStore(db_path, read_only=True)` and uses no SQLite API.
- [risky] The DB path option is `--events-db-path` with default `data/events/events.duckdb`, the same as `events-collect` and `events-status`. This follows the existing CLI conventions.
- [risky] A missing database file is a fatal error: `HALT: EventStoreError: no events database at <path>; run events-collect first`, exit 1. The command must never create a database or its parent directory (as `events-status` does).
- [risky] "Event timestamp" is the publisher timestamp when it parses, else `first_seen_at`. This follows the PRD's NULL fallback and extends it to unparseable strings. `publisher_timestamp` is a free-form VARCHAR in four known shapes: RFC 822 (`Fri, 28 Nov 2026 14:00:00 -0500`, also `GMT`/`EST`), ISO 8601 (`2026-11-28T12:00:00Z`), GDELT `DATEADDED` (`20261128231500`) and GDELT DOC `seendate` (`20261129T110000Z`). A new parser in `mizan/events/export.py` turns each shape into an aware UTC datetime. Offsets and zone abbreviations are honoured. A value with no zone is treated as UTC. NULL, empty or unparseable values fall back to `first_seen_at` (stored as naive UTC).
- [risky] The date filter is applied in Python on the parsed value, not in SQL, because the column is not normalised. It streams rows in batches, so memory stays bounded. `--since D` keeps events at or after `D 00:00:00 UTC`. `--until D` keeps events strictly before `D+1 00:00:00 UTC`, so the whole day is included.
- [risky] A source counts as existing if it is registered in `SOURCE_REGISTER` or has at least one row in `event_items` or `fetch_attempts`. A registered source with no events is valid and gives a header-only CSV with exit 0 (AC8). Anything else exits 1 with `HALT: ExportError: unknown source id '<id>'`, naming the id. `--source` is NOT given argparse `choices`, because argparse would exit 2 and print a usage message that names the id differently. The check is done in the handler against the store.
- [risky] Only the latest revision of each `(source_id, item_id)` is exported, chosen by the highest `revision`. Revision history is not exported. The date filter is applied to the latest revision's own timestamps, never an earlier revision's.
- [risky] CSV columns, in order: `source_id`, `item_id`, `publisher_timestamp`, `first_seen_at`, `content_hash`, `revision`, `raw_content`. `publisher_timestamp` is exported as stored (the raw string, or empty if NULL), not normalised. `first_seen_at` is ISO 8601 UTC with a `Z` suffix and no fractional seconds unless present. `raw_content` is the BLOB decoded as UTF-8 with `errors="replace"`, so the CSV is always valid UTF-8. The `content_hash` is the hash of the original bytes. Other columns such as `previous_success_at` and `present_at_first_collection` are NOT exported.
- [risky] Row order is the effective event timestamp ascending, then `source_id`, then `item_id`. The sort is done in Python over a bounded structure and must be deterministic. Memory is bounded by keeping only a sort key plus the `row_id` per row in memory (not `raw_content`). A second pass then fetches `raw_content` in batches by `row_id`. Because the store is append-only and read-only, this is safe.
- [risky] Formula-injection guard: any text cell whose first character is `=`, `+`, `-` or `@` gets a leading single quote `'`. The tab and carriage-return starters are added too, per common guidance. Numeric columns (`revision`) are never prefixed. The guard applies to `source_id`, `item_id`, `publisher_timestamp`, `content_hash` and `raw_content`. So a read-back of such a cell differs from the original by exactly one leading `'`. The AC9 "identical" round trip is therefore tested on values that do not start with those characters. Cell values that start with `<` (all RSS items start with `<item`) are unaffected.
- [risky] The output defaults to `events-export.csv` in the current directory. An existing file is overwritten without asking, but only after the export has fully succeeded (atomic replace). A failed export never touches an existing file.
- [risky] Raw content is exported in full with no truncation. Excel truncates cells over 32,767 characters on display. This is documented.
- [risky] Atomic write: rows are written to a temp file in the SAME directory as the target (`.<name>.<random>.tmp`), flushed and fsynced, then moved with `os.replace`. On any exception the temp file is removed. An unwritable or missing parent directory, or a target that is a directory, gives exit 1 with `HALT: ExportError: ...`, and nothing is left behind. The parent directory is not created.
- [risky] File format: encoding `utf-8-sig` (BOM `EF BB BF` first), opened with `newline=""`, `csv.writer` with `QUOTE_MINIMAL`, `lineterminator="\r\n"`, comma delimiter. Embedded newlines in a field are kept as-is inside quotes, so a field containing `\n` reads back identically through `csv.reader` on a `newline=""` stream.
- [risky] The `--since` and `--until` formats are validated with a strict regex `^\d{4}-\d{2}-\d{2}$` plus `datetime.date.fromisoformat`, so `2026-1-5`, `20261128` and `2026-11-28T00:00` are all rejected. Real calendar dates only. This is checked before the database is opened, and before any file is created.
- [risky] Exit codes: 0 on success (including 0 events), 1 on every handled error. This follows the `HALT: <ErrorName>: <message>` to stderr convention of `events-collect` and `events-status`. argparse's own exit 2 is used only for unknown or missing arguments, as in the other commands. The error messages for AC5 and AC6 are produced by the handler (exit 1), not by argparse `type=`. The start-after-end message is `HALT: ExportError: --since 2026-12-01 is later than --until 2026-11-01`.
- [safe] Success output on stdout is a single line: `events-export: exported <N> events to <path>`. `<path>` is the path as given (the default is `events-export.csv`). With 0 events the line reads `exported 0 events`. The `events`/`event` plural is fixed as "events" for N != 1 and "event" for N == 1 only if tests permit. To stay safe, always print "events".
- [safe] Registered via a new `add_subparser`-style block in the existing `mizan/cli/events.py`, handler `run_export`. `mizan/cli/main.py` already calls `events_cli.add_subparser`, so it needs no change.
- [safe] The export logic lives in a new `mizan/events/export.py`, a pure library with no CLI or argparse dependency. `mizan/cli/events.py` stays a thin wrapper.
- [safe] Tests build their stores by calling `EventStore.record_success_with_items` on a tmp DuckDB (no network, no `httpx`). Where a fixture feed body is needed, it is parsed through the existing `mizan.events.safe_xml` parser from `tests/fixtures/events/`. Extra new fixtures (a non-ASCII RSS body with Arabic text, a feed with `=`-leading titles) are added under `tests/fixtures/events/`.
- [safe] Documentation goes in `docs/EVENT_LOG.md` as a new section after §12 ("13. `events-export`"), because it is the existing event-log command doc. The existing `tests/docs/test_event_log_docs.py` checks must keep passing (the new section must not mention the forbidden scheduler API tokens).
- [defaulted] The same `--source` flag name as `events-collect` is reused, but here it takes ONE id (not repeatable). Passing it twice uses argparse's last-wins.
- [defaulted] `--output` has the short form `-o`. No other short flags are added.
- [defaulted] Batch size for streaming is 1000 rows. It is a module constant, not a CLI option.
- [defaulted] The CSV header names equal the column names above, lowercase with underscores.
- [defaulted] A progress or summary message is written only to stdout on success and never when the export fails.
- [defaulted] The user-agent resolution and `.gitignore` coverage check from `events-collect` are NOT applied to export, since no network and no raw fetched content is written to the repo. The output path is wherever the operator chooses.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. If `--output` resolves (after symlink resolution) to the same file as `--events-db-path`, `mizan events-export` exits 1 with a `HALT: ExportError:` message naming the path. The database file is byte-identical before and after, and no temp file remains. This check runs before the store is opened or any temp file is created. _(data: `--output` is unrestricted and the export finishes with `os.replace`. If the operator passes the events database path (or a symlink to it) as `--output`, the append-only event log is replaced by a CSV. That is unrecoverable loss of the whole store. No existing criterion covers it.)_
S2. If the store cannot be opened or queried (file locked by another process, not a DuckDB file, or a query error mid-export), the command exits 1 and prints a single `HALT: <ErrorName>: <message>` line to stderr with no Python traceback. No output file and no temp file is created, and a pre-existing target is left byte-identical. A test simulates this by making the store open or query raise a non-`ExportError` exception. _(user-impact: DuckDB allows one writer process. If `events-collect` is running, or the file is corrupt or not a DuckDB database, the read-only open or a later query fails with a driver exception. Unless every such exception is mapped, the operator sees a raw traceback instead of the `HALT:` convention. The spec only guarantees mapping for `ExportError` and `EventStoreError`.)_
S3. `parse_publisher_timestamp` returns None, and never raises, for inputs that match a supported shape but are not valid dates or times. Examples: `20261399250000`, `20261128T256100Z`, `2026-13-45T00:00:00Z`, `Fri, 32 Nov 2026 14:00:00 +9999`. A store containing such a row exports successfully, and that row is filtered and ordered by `first_seen_at`. _(user-impact: The timestamp parser runs in pass 1 over every row. Values that match a known shape but are invalid (month 13, `99999999999999`, year 0, out-of-range offsets) can raise `ValueError` or `OverflowError`. One bad row would then abort the whole export, so a single odd feed item would block all exports. The spec says 'never raises' but only tests clean garbage.)_
S4. With `BATCH_SIZE` monkeypatched to a small value (such as 2) and a store whose insertion order differs from timestamp order, the exported rows are in the same order, with identical bytes, as an export done with a single batch. The pass-1 query text does not reference `raw_content`; a test asserts this. _(performance: Pass 2 fetches rows by `row_id` in batches. `WHERE row_id IN (...)` returns rows in arbitrary order, so output order only stays correct if each batch is re-ordered to the pass-1 sort order. Tests with small stores whose insertion order equals timestamp order would miss this. Separately, pass 1 must not read the BLOB column, or the 'bounded memory' design is defeated.)_
S5. If the export is interrupted by `KeyboardInterrupt` during writing, the temp file is removed, the interrupt still propagates, and a pre-existing target is left byte-identical. A test raises `KeyboardInterrupt` from the patched writer and asserts that no `.tmp` file remains. _(user-impact: The temp file is cleaned up 'on any exception'. Ctrl-C raises `KeyboardInterrupt`, which is a `BaseException`. If cleanup only catches `Exception`, an interrupted long export leaves a hidden `.<name>.<random>.tmp` file with the full event content next to the target.)_
S6. A test asserts that the CSV header row equals `EXPORT_COLUMNS`. It also asserts that the column names listed in `docs/EVENT_LOG.md` §13 appear in the same order as `EXPORT_COLUMNS`. _(maintenance: The column order and names are a user-facing contract defined in `EXPORT_COLUMNS` and re-typed by hand in `docs/EVENT_LOG.md` §13. Later edits to either can silently make the docs wrong. The existing docs test only checks forbidden tokens.)_

### Explicitly out of scope

- Out of scope: lossless or byte-exact export. The CSV is for inspection in Excel only. It cannot be used to restore or re-hash `raw_content` for non-UTF-8 sources, and guarded cells differ from stored values by one leading `'`. §13 says so. _(data)_
- Out of scope: constant-memory export, progress output, and splitting output across files. §13 says memory grows with the number of matching events and that Excel shows at most 1,048,576 rows. It also says cells over 32,767 characters may be truncated or spill into following rows when opened in Excel. It advises narrowing with `--source`, `--since` and `--until`. _(performance)_

### Noted, no action

- §13 should state that zone-less or unrecognised-zone timestamps are read as UTC, and that unparseable `publisher_timestamp` values are filtered and sorted by `first_seen_at`. No warning count is emitted. _(data)_
