# Phase 1: `mizan events-export`

## Goal
Deliver the complete `mizan events-export` command. It is read-only and offline, and it writes the latest revision of each stored event to an Excel-friendly CSV. It supports `--source`, `--since`, `--until` and `--output`.

## Scope
- New module `mizan/events/export.py`, subcommand wiring in `mizan/cli/events.py`, tests in `tests/events/`, a fixture in `tests/fixtures/events/`, docs in `docs/EVENT_LOG.md` and one README line.
- No change to `mizan/events/store.py`, `collect.py`, `status.py` or `mizan/cli/main.py`.
- Test discipline: run the tests for files you change and for code depending on them. That means the new export tests, `tests/events/` CLI and status tests when `mizan/cli/events.py` changes, and `tests/docs/` when docs change. Do not run the whole suite repeatedly. OSA runs it once per code state.

### Confirm first (Part A, before writing code)
Several paths and positions come from project memory, not inspection. Open and confirm these, adapt to what is there, and list any adaptation in the first commit message:
- how `events-collect` declares `--source`, and how `events-status` declares `--events-db-path` and reports errors;
- the `event_items` schema in `store.py` (every NOT NULL column, `row_id`, `fetch_id`, `present_at_first_collection`) and how the schema is created;
- the real name and location of the existing status e2e test, the `tests/docs/` checks, the `events-status` section of `docs/EVENT_LOG.md` and the README line that lists event commands.

### Command contract
```
mizan events-export [--events-db-path PATH] [--source SOURCE_ID ...]
                    [--since YYYY-MM-DD] [--until YYYY-MM-DD] [--output PATH]
```
- `--events-db-path`: same default and meaning as `events-status`.
- `--source`: optional and repeatable, no `choices`. Omitted means all sources. One value works as a single source.
- `--since`, `--until`: optional, strict `YYYY-MM-DD`, inclusive, read as UTC days. A one-sided range is open on the other side.
- `--output`: default `events-export.csv` in the current directory.
- `--help` shows all options, the defaults and the date format. The command appears in the top-level help.

### CSV contract
Header row, always present, in this order:
```
source_id,item_id,publisher_timestamp,first_seen_at,content_hash,revision,event_timestamp,raw_content
```
- UTF-8 with exactly one BOM at the start, even for a header-only file. Comma delimiter, CRLF line endings, minimal quoting, file opened with `newline=""`.
- `publisher_timestamp` is verbatim from the latest revision. NULL gives an empty cell.
- `first_seen_at` is the item's earliest `first_seen_at` across all revisions. `event_timestamp` is the effective filter timestamp. Both are UTC `YYYY-MM-DDTHH:MM:SS.ffffffZ`.
- `content_hash`, `revision` and `raw_content` are from the latest revision. `revision` is a plain integer.
- `raw_content` is the BLOB decoded as UTF-8 with `errors="replace"`, exported in full, always last.
- `event_timestamp` is an addition to the PRD's column list. It exists only so AC4 can be checked from the CSV alone, and the docs say so.
- Formula guard: a text cell whose first character is `=`, `+`, `-`, `@`, tab or CR gets a leading `'` and nothing else changes. It applies to `source_id`, `item_id`, `publisher_timestamp`, `content_hash` and `raw_content`, and never to `revision` or the two generated timestamps. There is no numeric exemption.
- AC9 and AC10 (exact read-back) hold for every value not starting with a guarded character. A guarded value reads back as `'` plus the original.
- One row per `(source_id, item_id)` for the highest `revision`. Order is event timestamp ascending, then `source_id`, then `item_id`. Output is byte-identical for the same data and filters.

### Event timestamp and filtering
- Event timestamp is `publisher_timestamp` parsed to a UTC instant. It falls back to the item's earliest `first_seen_at` (naive means UTC) when the publisher value is NULL, empty or unparseable. This keeps an item from leaving its original range just because a later revision was fetched later.
- Supported publisher formats are RFC 822/2822 (named zones such as `GMT` and `EST`, and numeric offsets), ISO 8601 with `Z`, an offset or no zone, and 14-digit `YYYYMMDDHHMMSS`. Surrounding whitespace is ignored for parsing only. A value with no offset is UTC. Parsing never raises: `ValueError`, `TypeError` and `OverflowError` all mean fall back.
- Include an event if `since 00:00:00 UTC <= event_timestamp < (until + 1 day) 00:00:00 UTC`. A missing bound is not applied.
- Offsets are normalised to UTC first. `Fri, 28 Nov 2026 22:00:00 -0500` is 2026-11-29 03:00 UTC, so `--until 2026-11-28` excludes it.
- Unparseable fallback: count exported events whose non-empty `publisher_timestamp` was unparseable. If the count is above zero, print one stderr line after success: `events-export: note: <K> events had an unparseable publisher_timestamp; first_seen_at was used as their event_timestamp`. NULL or empty publisher values are expected and are not counted.

### Validation owner and fixed precedence
Argparse validates date format. `export_events` validates everything else, once each, in this order. The first failure wins, and no later check runs.
1. Date format (argparse type, exit 2).
2. `--since` later than `--until`.
3. Output-path shape: not a directory, parent exists, not equal to the store file or its `.wal` (compare resolved paths).
4. Store file exists.
5. Store opens read-only and has `event_items` with the needed columns.
6. Every `--source` id exists in `event_items` or `fetch_attempts`. An empty string is unknown.

`run_export` does no checking of its own. It calls `export_events` and maps exceptions.

### Errors and exit codes
All errors are one stderr line `HALT: <ErrorName>: <message>`, with no traceback and exit 1, except where noted. No stdout is printed on failure.

| Situation | Behaviour |
|---|---|
| Date not strict `YYYY-MM-DD` (impossible date like `2026-02-30`, two-digit year, time part, whitespace) | Exit 2, usage message naming the option and bad value. No file. |
| `--since` later than `--until` | Message says the start date is after the end date and names both values. No file. |
| Output is a directory, its parent is missing, or it is the store file or `.wal` | Clear message naming the path. No file. Store not modified. |
| Store file missing | Message names the path. The store is never created. |
| Not a DuckDB file, or lacks `event_items` and its columns | `<path> is not a Mizan event store`. |
| Store cannot be opened (permissions, lock) | The `EventStoreError` text passes through. A "store busy" hint is added when the text mentions a lock (best effort). No retry loop. No file. |
| Unknown or empty source id | Names each unknown id, e.g. `unknown source id 'x'`. No file. |
| Write, flush or rename fails | Names the path and cause. Temp file removed, any existing target untouched. |
| `os.replace` raises `PermissionError` | As above, plus a hint to close the file if it is open in Excel. Chosen by exception type. |
| KeyboardInterrupt | Temp removed, target untouched, `HALT: Interrupted: ...`, exit 130. |

On success, print `events-export: exported <N> events to <path>` to stdout, with the path as typed, and return 0. This includes N = 0, which writes a header-only file.

### Read-only and network guarantees
The command opens the store only through `EventStore(path, read_only=True)` and issues only `SELECT` plus read-transaction control. It creates no temp tables. `mizan.events.export` and its call path import no HTTP or socket client and make no network call. `mizan/cli/events.py` already imports `httpx` for `events-collect`, and that stays as it is.

## Part A (first agent)

### Files
- `mizan/events/export.py` (new)
- `mizan/cli/events.py` (add subcommand and `run_export`)
- `tests/events/export_helpers.py` (new): store builder
- `tests/fixtures/events/export_items.json` (new)
- `tests/events/test_export_core.py` (new)

### Interfaces (declarations only)
```python
EXPORT_COLUMNS: tuple[str, ...]  # the eight header names, in order

class ExportError(RuntimeError): ...        # user-facing one-line message
class InvalidDateRangeError(ExportError): ...
class OutputPathError(ExportError): ...
class StoreError(ExportError): ...          # missing store, or not a Mizan event store
class UnknownSourceError(ExportError): ...
class ExportWriteError(ExportError): ...

@dataclass(frozen=True)
class ExportResult:
    events: int
    unparseable_publisher: int

def parse_export_date(text: str) -> date: ...
    # strict YYYY-MM-DD; raises ValueError; wrapped as the argparse type

def resolve_event_timestamp(
    publisher_timestamp: str | None, first_seen_at: datetime
) -> tuple[datetime, bool]: ...
    # (aware UTC datetime, publisher_unparseable); never raises

def sanitize_cell(value: str) -> str: ...  # formula guard

def export_events(
    db_path: Path,
    output: Path,
    *,
    sources: Sequence[str] | None = None,
    since: date | None = None,
    until: date | None = None,
    batch_size: int = 500,
) -> ExportResult: ...  # raises ExportError subclasses or EventStoreError
```
`run_export(args) -> int` follows the other handlers. It calls `export_events`, maps `ExportError` and `EventStoreError` to `HALT:` lines (adding the best-effort busy hint), handles KeyboardInterrupt (130), prints the success line and the optional stderr note, and returns the exit code. The argparse type wrapper turns `ValueError` into `argparse.ArgumentTypeError` naming the bad value.

### Behaviour to implement
1. `export_events` follows the fixed precedence above. No file or temp file exists before the sources check has passed. After that, create the temp file beside the target with `os.open` (`O_EXCL`, mode 0o666 subject to the umask, name `.mizan-export-<random>.tmp`). A `finally` path removes it on any exception including KeyboardInterrupt.
2. Pass 1 (one read transaction): latest revision per `(source_id, item_id)`, with the item's earliest `first_seen_at`, source filter as a parameterised SQL `IN`, light columns only. Resolve timestamps, count unparseable publisher values, filter by range, and sort by `(event_timestamp, source_id, item_id)`.
3. Pass 2: fetch `raw_content` in batches of `batch_size` with a parameterised `WHERE row_id IN (...)` on the same read-only connection. Create no temp tables. Re-order each batch to pass-1 order in Python and stream rows through `csv.writer`.
4. Write via encoding `utf-8-sig` (BOM once), then the header, then the rows. Flush and fsync, close, then `os.replace`. A `PermissionError` from the replace becomes an `ExportWriteError` with the Excel hint.
5. NULL gives an empty cell, never `None`. DuckDB naive datetimes are treated as UTC.

### Test builder (`export_helpers.py`)
Do not rely on `EventStore` write methods for fixture data, because they derive `first_seen_at` from fetch times and create revisions only on a hash change. Create the schema through `EventStore`, close it, then open a writable DuckDB connection and INSERT rows directly into `event_items` (and `fetch_attempts` where a source needs one), filling every required column as found in `store.py`. This allows exact `first_seen_at`, several revisions of one item, arbitrary `publisher_timestamp` text and invalid-UTF-8 BLOBs. The builder reads a JSON fixture and returns the store path. Always build in `tmp_path`.

### Fixture content (`export_items.json`)
- three sources (e.g. `fed`, `ecb`, `gdelt`);
- one item with several revisions whose latest differs from the first, with distinct `first_seen_at` per revision;
- one item with NULL publisher timestamp whose revision 1 is in range and whose latest revision's `first_seen_at` is outside it;
- publisher timestamps: RFC 822 with `GMT`, `-0500` and `EST`; ISO with `Z`; ISO with no zone; 14-digit GDELT; one NULL; one unparseable;
- items on exact since/until boundary days, and one that crosses past `--until` only after offset normalisation;
- raw content with a comma, a double quote, an LF, a CRLF and Arabic text, none starting with a formula character;
- separate items whose raw content or item id starts with each of `=`, `+`, `-`, `@`, tab and CR (including numeric `-5`);
- raw content that is invalid UTF-8.

### Tests for Part A (`tests/events/test_export_core.py`)
- Parse `--help` through `build_parser()`: exit 0, lists `--source`, `--since`, `--until`, `--output`. The command appears in top-level help. (AC1)
- Full export with `--output` yields one header plus one row per latest-revision item. The header equals `EXPORT_COLUMNS`. (AC2)
- `--source` once, repeated, and with duplicates: every row's source id is among those given and no others appear. (AC3)
- Bounds are inclusive on both days, one-sided ranges work, since equal to until covers one day, and the offset case is handled. (AC4)
- The NULL-publisher item stays in the range of its first collection after being revised, and its CSV `first_seen_at` is the earliest one.
- Unit tests for `resolve_event_timestamp` (every format, fallbacks, never raises, the unparseable flag) and `parse_export_date` (accepted and rejected inputs).
- Row ordering, and two runs giving byte-identical files.
- `sanitize_cell` unit tests for each guarded character. In the CSV, every guarded sample equals `'` plus the original and every other sample is identical to the original, which shows the guard is the only change.
- The unparseable-publisher count is correct and the stderr note appears only when it is above zero.

Commit the work when these pass.

## Part B (second agent)

Continue from Part A's commits. Do not change the public interfaces unless a test proves a bug, and say so in the commit message.

### Files
- `tests/events/test_export_errors.py` (new)
- `tests/events/test_export_e2e.py` (new)
- `docs/EVENT_LOG.md` (new subsection after the `events-status` one)
- `README.md` (the line listing event commands)
- small fixes to `mizan/events/export.py` or `mizan/cli/events.py` where tests find bugs

### Tests to write
Error handling, via `run_export` or `main([...])`, checking exit code, a single stderr line, empty stdout, and no output file:
- `--since` later than `--until` fails and names both dates. (AC5)
- Bad date formats (`2026/01/01`, `26-01-01`, `2026-02-30`, `2026-01-01T00:00`, a leading space) exit 2 and name the option and value. (AC6)
- An unknown source id fails and names the id. In a list such as `--source fed --source nope`, the unknown id is named. An empty `--source ""` is an error. A known source with no events in range exits 0. (AC7)
- A missing store (and it is not created), a garbage file, and a valid DuckDB file without the event tables each give a one-line error and no output file.
- An output path that is a directory, has a missing parent, or equals the store file or its `.wal` path fails and leaves the store byte-identical.
- Precedence: with several faults at once (bad range + bad output + missing store; bad output + missing store; missing store + unknown source) the reported error is the earliest in the fixed order.

Empty and format cases:
- No matches, an empty store, and a known source with no events in range each exit 0, write a header-only file, and print `exported 0 events`. (AC8)
- Read back with `csv.reader` after decoding as `utf-8-sig`: commas, double quotes, LF and CRLF round-trip identically. A guarded-prefix value reads back with exactly one added `'` (a comment says this is deliberate). (AC9)
- The file's first three bytes are `EF BB BF`, the BOM appears once, including for header-only files, and Arabic text is identical after decoding. (AC10)
- Revision numbers are never guarded. Invalid UTF-8 content becomes U+FFFD without a crash. NULL cells are empty, not `None`.

Write failure and atomicity:
- Monkeypatching the writer or `os.replace` to raise `OSError` gives non-zero exit, a message naming the path, no target and no `.mizan-export-*.tmp`. An existing target is byte-for-byte intact. (AC11)
- A `PermissionError` from `os.replace` gives the same plus a message mentioning Excel. An `OSError` that is not a `PermissionError` does not include the Excel hint.
- A simulated KeyboardInterrupt mid-write returns 130, removes the temp file and leaves the target untouched.
- An existing target is replaced on success. Optional, POSIX only (`skipif` on Windows): file mode equals `0o666 & ~umask`.

Read-only and network:
- Row counts of `event_items`, `fetch_attempts` and `fetch_notes`, and the store file's SHA-256, are equal before and after an export. (AC14)
- Under the autouse no-network fixture the export tests pass. A dedicated test also patches `socket.socket.connect` to raise, runs an export, and asserts it was never called. It parses `mizan/events/export.py` with `ast` and asserts it imports no `httpx`, `urllib`, `http`, `requests`, `socket` or `ssl`. The `httpx` transport patch is added only if `httpx` imports successfully (use `pytest.importorskip` for that part). The test makes no claim about `mizan/cli/events.py`. (AC13)
- The success line is `exported <N> events to <path>` with the path as typed, for relative and absolute paths. (AC12)
- Store lock: monkeypatch `EventStore` to raise `EventStoreError` with a lock-like message. One test asserts exit 1, a one-line stderr containing the original message, and no file. A separate test asserts the "store busy" hint, so a wording change affects only that test.
- `batch_size=1` and a batch size above the row count give identical output.

End-to-end: build a store through the real `EventStore` write path using collect-style fixtures (follow the existing status e2e test), run `events-export` through `main`, and check `events-status` still passes on the same store.

### Documentation (`docs/EVENT_LOG.md`)
Add `### events-export` after the `events-status` subsection, adapting to the real layout. It covers:
- the command line and each option with its default, including that `--source` is repeatable;
- date semantics: UTC days, both bounds inclusive, one-sided allowed, publisher timestamp then the item's earliest `first_seen_at` as fallback;
- the exact column table, in order, with a one-line meaning each, saying `first_seen_at` is the item's first appearance, and why `event_timestamp` was added (so the date filter can be checked from the CSV). Next to it, the unparseable-publisher rule and the stderr note;
- latest revision only;
- the formula guard, that leading characters are altered (so `-5` becomes `'-5`), and that exact round-trip holds only for unguarded values;
- the UTF-8 BOM, CRLF line endings, and the Excel 32,767-character cell limit;
- invalid UTF-8 replaced by U+FFFD;
- overwrite with atomic replace, no creation of parent directories, and the note that Excel on Windows can lock an open file, so close it before re-exporting;
- exit codes: 0 success, 1 runtime failure, 2 usage error, 130 interrupted;
- the read-only, no-network guarantee for the export module;
- an example success line and an example zero-event result.

Update the README line to name `mizan events-export`. Then run `tests/docs/` and the export tests.

## Acceptance-criteria mapping
- AC1: Part A (help test), Part B (top-level help in the end-to-end test)
- AC2: Part A (full export test)
- AC3: Part A (source filter tests)
- AC4: Part A (inclusive range, offset and fallback tests)
- AC5: Part B (range error test)
- AC6: Part A (date parser unit tests), Part B (CLI date error tests)
- AC7: Part B (unknown source tests)
- AC8: Part B (zero-match tests)
- AC9: Part B (round-trip and guard tests)
- AC10: Part B (BOM and Arabic tests)
- AC11: Part B (write failure and atomicity tests)
- AC12: Part B (success line test)
- AC13: Part B (no-network and import tests)
- AC14: Part B (read-only test)
- AC15: Covered by the single full-suite run OSA does on the final code state. Agents run only the targeted tests named above.

## Documentation sources
- None. Research was disabled for this run and found no documentation sources, so no URLs are cited.

## Out of scope for this phase
- Scraping article text or fetching any URL found inside an item.
- Changes to the gate's scoring rules or thresholds.
- Signals, models or features built from events.
- Any LLM, summarisation or synthesis step.
- Paper or live trading and order placement.
- Writing native `.xlsx` files (CSV only).
- Changing how events are collected, stored or versioned, including any edit to `mizan/events/store.py` or its schema.
- Data retention or pruning.
- Any network access during export.
- Exporting revision history, or any option beyond `--events-db-path`, `--source`, `--since`, `--until` and `--output`.
- Creating parent directories for the output path, opening the store in write mode, and symlink-specific behaviour.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The repo's event store is a DuckDB file, opened through the existing `EventStore(db_path, read_only=True)`. The PRD assumption text says "SQLite". I read that as "the local event log" and use the existing store class and schema (`event_items`, `fetch_attempts`, `fetch_notes`). I add no SQLite code and no new dependency.
- [risky] There is no separate sources table. A source id is "known" if it appears in `event_items` or `fetch_attempts`. A registered source that was never collected is therefore unknown to an export. An empty `--source ""` is unknown and is never read as "all sources".
- [risky] `--source` is repeatable (`action="append"`), like `events-collect`. One value works as the PRD describes, and several values export the union. Omitting it exports all sources. Duplicate ids are collapsed. Every id given that is not in the store is named in the error. There is no argparse `choices`.
- [risky] The store path option is `--events-db-path`, default `data/events/events.duckdb`, the same as `events-status`. A missing store exits 1 with an error naming the path, and the file is never created.
- [risky] `--since` and `--until` are optional, inclusive and read as UTC days. `--until D` covers up to but not including D+1 00:00:00 UTC. `--since` equal to `--until` is valid and covers one whole day.
- [risky] The event timestamp is `publisher_timestamp` parsed to a UTC instant. When the publisher value is NULL, empty or unparseable, it falls back to the item's first-seen time, which is the earliest `first_seen_at` across all of that item's revisions. This is so an edit in December cannot move an item with no publisher date out of the range in which it was first collected. Supported publisher formats are RFC 822/2822, ISO 8601 (with `Z`, an offset, or none), and 14-digit GDELT `YYYYMMDDHHMMSS`. A value with no offset is UTC. The parser never raises.
- [risky] Only the latest revision (highest `revision`) per `(source_id, item_id)` is exported, one row per item. `publisher_timestamp`, `content_hash`, `revision` and `raw_content` come from that latest revision. The `first_seen_at` column is the item's earliest `first_seen_at` over all revisions, meaning the item's first appearance. This differs from the per-revision value stored on the latest row, and the docs say so.
- [risky] Columns, in fixed order: `source_id, item_id, publisher_timestamp, first_seen_at, content_hash, revision, event_timestamp, raw_content`. This is the PRD's six columns in PRD order, then `event_timestamp`, then `raw_content` last. I added `event_timestamp` only because AC4 cannot be checked from the CSV alone when publisher timestamps come in mixed formats or fall back. The docs state this reason.
- [risky] `publisher_timestamp` is written verbatim as stored. `first_seen_at` and `event_timestamp` are written as UTC `YYYY-MM-DDTHH:MM:SS.ffffffZ`. NULL becomes an empty cell.
- [risky] Formula guard: text cells starting with `=`, `+`, `-`, `@`, tab or CR get a leading `'`, in every text column including `raw_content`. It is never applied to `revision` or the two generated timestamps. This follows the PRD assumption and has no numeric exemption, so an item id `-5` is exported as `'-5`. The guard is the only change made to a value.
- [risky] AC9 and AC10 (exact read-back) hold for every value that does not start with a guarded character. Values that do start with one read back with exactly one extra leading `'`. This is deliberate, documented, and tested as "the guard is the only change".
- [risky] `raw_content` is exported in full and decoded as UTF-8 with `errors="replace"`, so invalid bytes become U+FFFD. The docs state this and Excel's 32,767-character cell limit.
- [risky] Fallback visibility: if any exported event used `first_seen_at` because its non-empty `publisher_timestamp` could not be parsed, the command prints one line to stderr after success: `events-export: note: <K> events had an unparseable publisher_timestamp; first_seen_at was used as their event_timestamp`. Exit code and stdout are unchanged. The docs describe the rule next to the column table.
- [risky] `--output` defaults to `events-export.csv` in the current directory. An existing file is overwritten, but only by an atomic replace on success, so a failed export leaves the old file byte-for-byte intact.
- [risky] The command never creates parent directories. A missing parent, a directory as the output path, or an output path equal to the store file or its `.wal` file is an error, because replacing those would destroy the store. Nothing is written in those cases.
- [risky] The temp file is created in the output directory with `O_EXCL` and mode 0o666 subject to the umask, named `.mizan-export-<random>.tmp`, and removed on every failure path. SIGKILL or power loss can leave an orphan temp file, but the target is never partial.
- [risky] If `os.replace` raises `PermissionError`, the error names the path and adds the hint "if the file is open in Excel, close it and run the command again". The hint is chosen by exception type, not by message text. Exit is 1, the temp file is removed, and the old target is untouched.
- [risky] The command prints no traceback. A failure is one line `HALT: <ErrorName>: <message>` on stderr with exit 1, as in `events-status`. A bad date format is rejected by an argparse `type` and exits 2. Ctrl-C prints `HALT: Interrupted: ...` and returns 130 after cleanup.
- [risky] Validation has one owner and a fixed precedence. Argparse owns date-format errors (exit 2). `export_events` owns every later check, in this order: (1) `--since` after `--until`, (2) output-path shape and store-collision, (3) store file exists, (4) store opens and has the expected schema, (5) sources exist. `run_export` only maps exceptions to `HALT:` lines and exit codes. The "store missing" check exists once.
- [risky] "Store busy" detection is best-effort: the hint is added when the `EventStoreError` text mentions a lock. The exit code (1), the one-line error and the absence of an output file never depend on it. A DuckDB wording change can only lose the hint.
- [risky] The no-network guarantee is scoped honestly. `mizan.events.export` and its call path import no HTTP or socket client and make no calls. `mizan/cli/events.py` already imports `httpx` at module level for `events-collect`, and that is unchanged and unused by export.
- [defaulted] The date filter runs in Python, because `publisher_timestamp` is VARCHAR in mixed formats. Pass 1 reads only light columns (no `raw_content`) and keeps a sorted list of keys. Pass 2 fetches `raw_content` in batches using a parameterised `WHERE row_id IN (?, ...)` on the read-only connection. No temp tables are created and nothing is written. Each batch is re-ordered in Python to pass-1 order. `batch_size` (default 500) is a keyword argument for tests and is not a CLI option.
- [defaulted] The whole export runs inside one read transaction, so a concurrent collector cannot produce a mix of old and new rows.
- [defaulted] Rows are ordered by event timestamp ascending, then `source_id`, then `item_id`. There is no export-time stamp, so the same store and filters give byte-identical files.
- [defaulted] The success line is `events-export: exported <N> events to <path>` on stdout, with the path as typed. Zero matches prints `exported 0 events`.
- [defaulted] The schema check requires `event_items` with the columns the export reads. Otherwise the error is `HALT: StoreError: <path> is not a Mizan event store`, with exit 1.
- [defaulted] CSV uses `csv` module defaults: comma, CRLF, minimal quoting. The file is opened with `newline=""` and encoding `utf-8-sig`, so the BOM is written exactly once.
- [defaulted] `export_events` returns a small result object, `ExportResult(events, unparseable_publisher)`, so the handler can print the note.
- [defaulted] Code goes in new `mizan/events/export.py`. CLI wiring goes in `mizan/cli/events.py` next to `events-status`. Part A confirms these anchors before writing code (see "Confirm first" in the phase spec) and adapts to what it finds.
- [defaulted] Docs go in a new `### events-export` subsection of `docs/EVENT_LOG.md` after the `events-status` subsection, plus one README mention. Part A or B confirms the real anchor positions and adapts.
- [defaulted] Test stores are built by a helper that creates the schema through the real `EventStore` and then inserts rows directly with a writable DuckDB connection, so exact timestamps, invalid-UTF-8 BLOBs and chosen revisions are possible. The end-to-end test uses the real write path.
- [safe] The file-mode check (0o666 minus umask) is an optional POSIX-only test. No symlink behaviour is specified or tested.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. A fixture item whose raw_content is at least 100,000 characters (including multi-byte Arabic text) is exported, and reading the file back with csv.reader after decoding as utf-8-sig returns a value of exactly the original length and content. The CSV writing and reading in the tests do not depend on the csv module's default field size limit. _(data: The spec says raw_content is exported in full, but no listed test uses a value over Excel's 32,767-character cell limit or over any size boundary. A silent truncation, for example from a csv field size limit or a decode step, would lose data without any error.)_
S2. The `events-export` section of docs/EVENT_LOG.md states that Excel cells are limited to 32,767 characters, that longer raw_content may be cut off or spill into following rows when opened in Excel, and that the CSV file itself holds the full value. A docs test or grep check finds the string `32,767` in that section. _(user-impact: Excel does not handle a cell over 32,767 characters gracefully. The overflow can be dropped or spill into following rows, which shifts the row alignment of the sheet the user analyses. The PRD requires no truncation, so the CSV stays complete. The user needs a clear warning in the docs, because the file itself looks correct.)_
S3. The end-to-end test builds its store only through the real EventStore write path, with no direct INSERTs. It asserts that `events-export` exports at least one row from it, so a schema change that removes a column the export reads fails the test suite. _(maintenance: export.py hard-codes the event_items columns it reads. If the store schema changes, the export reports the misleading error 'is not a Mizan event store'. Part A's test builder also inserts rows directly, so it can drift from the real schema without anyone noticing.)_

### Explicitly out of scope

- Excel's automatic type coercion of numeric-looking text cells (leading zeros, scientific notation, long digit strings, date-like strings) is not prevented. The CSV holds the correct text, and the docs tell the user to import the columns as Text, for example through Excel's Data > From Text/CSV, when exact ids or hashes matter. No quoting tricks such as `="..."` are added. _(user-impact)_

### Noted, no action

- The default `events-export.csv` is written to the current working directory and is not added to .gitignore, because the spec does not touch it. The docs should suggest passing `--output` outside the repository for real exports. _(maintenance)_
