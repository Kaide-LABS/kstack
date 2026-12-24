# Phase 1: `mizan events-export`

## Goal
`mizan events-export` writes the latest revision of each collected event to a UTF-8-with-BOM CSV that opens correctly in Excel. It filters by source id and by an inclusive UTC date range. It reports the count and path on success. Bad input or a write failure exits 1 with a clear message and leaves no file. The store is only read.

## Scope
The export engine, test helpers and fixture, the CLI subcommand, docs and `.gitignore`, and tests for all of these. See "Out of scope" below.

Before coding, read `mizan/events/store.py`, `mizan/events/register.py`, `mizan/cli/events.py` (especially `run_status` and `add_subparser`) and `tests/events/conftest.py` plus the existing `events-status` e2e test. Adjust names to the real code, but keep the contracts below.

Test running: run the tests of the files you change and of code that depends on them. Do not run the full suite repeatedly. OSA runs it once per code state (AC15).

## Part A (first agent)

### Files
`mizan/events/export.py`, `tests/events/export_helpers.py`, `tests/fixtures/events/export_items.json`, `tests/events/test_export.py`. Do not modify `store.py`, `collect.py`, `register.py` or the CLI.

### Interfaces
```python
EXPORT_COLUMNS: tuple[str, ...] = (
    "source_id", "item_id", "publisher_timestamp", "first_seen_at",
    "content_hash", "revision", "event_timestamp", "raw_content",
)

@dataclass(frozen=True)
class ExportResult:
    count: int          # data rows, excluding header
    output_path: Path   # exactly as passed in, not resolved

class ExportError(Exception):
    """str(exc) is a single-line, user-ready message with no HALT prefix."""

def export_events(db_path: Path, output_path: Path, *,
                  source: str | None = None,
                  since: str | None = None,
                  until: str | None = None) -> ExportResult: ...
```

Test helpers (`tests/events/export_helpers.py`):
```python
def make_export_store(db_path: Path, items: Sequence[dict]) -> None
# item keys: source_id, item_id, revision (int, default 1), raw_content (bytes),
# publisher_timestamp (str|None), first_seen_at (naive UTC datetime).
# Creates the schema via EventStore(db_path), closes the store properly, inserts one
# fetch_attempts row per item row (unique fetch_id) and fills every NOT NULL column of
# event_items. content_hash = lowercase sha256 hex of raw_content bytes;
# present_at_first_collection=True; previous_success_at=NULL.
def load_fixture_items(name: str) -> list[dict]
# reads tests/fixtures/events/<name>.json; first_seen_at ISO string -> naive datetime;
# raw_content str -> UTF-8 bytes; output is ready for make_export_store.
def table_row_counts(db_path: Path) -> dict[str, int]
# every table in information_schema, via a read-only connection.

EXPECTED_ALL: int                                   # 10
EXPECTED_BY_SOURCE: dict[str, int]                  # {"gdelt": 4, "fed": 3, "ecb": 3}
EXPECTED_BY_RANGE: dict[tuple[str|None, str|None], int]
EXPECTED_ORDER: list[tuple[str, str]]               # (source_id, item_id) in file order, full export
```

### Fixture `export_items.json`
The fixture has 11 stored rows covering 10 items. All dates are in 2026. `first_seen_at` is deliberately different from the publisher day, so using it by mistake fails the tests.

| source | item | rev | publisher_timestamp | first_seen_at | raw_content | event day (UTC) |
|---|---|---|---|---|---|---|
| gdelt | g-1 | 1 | `20261127231500` | 2026-12-01T00:00:00 | ASCII text | 11-27 |
| gdelt | g-2 | 1 | `20261128000000` | 2026-12-01T00:00:00 | ASCII text | 11-28 |
| gdelt | g-3 | 1 | `20261128235959` | 2026-12-01T00:00:00 | ASCII text | 11-28 |
| gdelt | g-4 | 1 | `20261129000000` | 2026-12-01T00:00:00 | ASCII text | 11-29 |
| fed | f-1 | 1 | `Sat, 28 Nov 2026 01:30:00 +0300` | 2026-12-01T00:00:00 | Arabic text (e.g. `قرار الفائدة`) | 11-27 (22:30Z) |
| fed | f-2 | 1 | `2026-11-28T10:00:00Z` | 2026-12-01T00:00:00 | `a,b "quoted" line1` LF `line2` | 11-28 |
| fed | f-3 | 1 | `2026-01-05T09:00:00Z` | 2026-12-01T00:00:00 | ASCII text | superseded |
| fed | f-3 | 2 | `2026-02-05T09:00:00Z` | 2026-12-01T00:00:00 | ASCII text | 02-05 (latest) |
| ecb | e-1 | 1 | NULL | 2026-11-28T12:00:00 | ASCII text | 11-28 (fallback) |
| ecb | e-2 | 1 | `not a date` | 2026-11-30T08:00:00 | `=1+1` | 11-30 (fallback) |
| ecb | e-3 | 1 | `20261128T231500Z` | 2026-12-01T00:00:00 | ASCII text | 11-28 |

- Cell values for AC9 and AC10 do not start with `=`, `+`, `-` or `@`. Only e-2's content does.
- Constants:
  - `EXPECTED_ALL = 10`.
  - `EXPECTED_ORDER = [(fed,f-3),(fed,f-1),(gdelt,g-1),(gdelt,g-2),(fed,f-2),(ecb,e-1),(ecb,e-3),(gdelt,g-3),(gdelt,g-4),(ecb,e-2)]`.
  - `EXPECTED_BY_RANGE` has these entries:

| since | until | count |
|---|---|---|
| None | None | 10 |
| 2026-11-28 | 2026-11-28 | 5 (g-2, g-3, f-2, e-1, e-3) |
| 2026-11-29 | None | 2 (g-4, e-2) |
| None | 2026-11-27 | 3 (g-1, f-1, f-3) |
| 2026-02-01 | 2026-02-28 | 1 (f-3 rev 2) |
| 2026-01-01 | 2026-01-31 | 0 (superseded revision does not count) |
| 2027-01-01 | None | 0 |

### Behaviour of `export_events`
Validation order. Everything below happens before any output or temp file exists.
1. `since` format, then `until` format. The format is an ASCII regex `[0-9]{4}-[0-9]{2}-[0-9]{2}` (with `re.ASCII`, full match), then a real calendar-date check. `''`, `2026-1-5`, `20261128`, `2026/01/01`, `2026-13-01`, `2026-02-30` and Arabic-Indic digits are all rejected. Message: names the option (`--since` or `--until`), the offending value and `YYYYMMDD`-style hint exactly as `YYYY-MM-DD`.
2. If `since` is later than `until`, the message contains `--since`, `--until` and `later than`.
3. `db_path` must exist as a file. If not, the message contains `no events database` and mentions `events-collect`. A missing store is never created.
4. Open the store read-only (through `EventStore`'s read-only mode as `events-status` does). If `EventStore` has no read-only mode, use `duckdb.connect(..., read_only=True)` inside `export.py`. If `source` is given, it is known if it is in `SOURCE_IDS` or has at least one `event_items` row. Otherwise the message is `unknown source '<id>'`, containing the id in single quotes. A registered source with no rows is valid and gives a header-only file.
5. Output checks: the parent directory exists, the path is not a directory, and the path does not resolve to `db_path`. Failures contain `cannot write` and the path.

Selection and rows:
- Per `(source_id, item_id)` take the row with max `revision`. Apply the source filter and then the date filter to that latest row only.
- `event_timestamp` is the parsed `publisher_timestamp` converted to UTC, or `first_seen_at` if that is NULL or unparseable. It is always formatted `%Y-%m-%dT%H:%M:%S.%fZ` and is never empty.
- Parsed formats: ISO 8601 (including `Z`, offsets and date-only; naive means UTC), 14-digit `YYYYMMDDHHMMSS`, `YYYYMMDDTHHMMSSZ`, and RFC 822 (including offsets such as `+0300`).
- The date filter compares the UTC calendar date of `event_timestamp`. `since` is inclusive from 00:00:00 and `until` is inclusive through 23:59:59.999999.
- Rows are ordered by `event_timestamp`, `source_id`, `item_id`.
- `first_seen_at` is stored as naive UTC and written as `%Y-%m-%dT%H:%M:%S.%fZ`. If the column turns out to be timezone-aware, convert to UTC first. `publisher_timestamp` is written verbatim, and NULL becomes an empty cell. `revision` is an integer. `raw_content` is decoded as UTF-8 with `errors='replace'`, never truncated.
- Memory is bounded. Do not load all `raw_content` into memory at once.

CSV and write:
- One header row (`EXPORT_COLUMNS`) plus one row per event. Use `csv.writer` with `QUOTE_MINIMAL` and CRLF terminators. The file is opened with encoding `utf-8-sig` and `newline=''`, so it starts with exactly one BOM.
- Every text data cell whose first character is `=`, `+`, `-`, `@`, tab or CR gets a leading `'`. Otherwise the text is unchanged. The header and `revision` are never prefixed.
- The file is written to a temp file in the output's directory and then moved with `os.replace`. On any exception, including `KeyboardInterrupt`, the temp file is removed and any existing output is untouched. After a failure the directory listing equals what it was before.
- `OSError`, `EventStoreError` and `duckdb.Error` are wrapped as `ExportError`. The message is single-line (control characters are escaped, and `cannot write <path>: <reason>` is used for write failures). `KeyboardInterrupt` is not wrapped.
- `ExportError` is never raised after the output file has been created or replaced.
- The function never prints.

### Tests (`tests/events/test_export.py`, using the fixture and helpers)
- **AC2**: output has the header plus `EXPECTED_ALL` rows, `ExportResult.count` equals that, and row order equals `EXPECTED_ORDER`.
- **AC3**: each source gives only its rows, with counts from `EXPECTED_BY_SOURCE`. A store-only source id (seed an extra row in `tmp_path` with an id not in `SOURCE_IDS`, such as `custom-feed`) exports its rows. A registered id with no rows (pick one from `SOURCE_IDS` that has no rows in the store) gives a header-only file.
- **AC4**: all `EXPECTED_BY_RANGE` entries. Each row's `event_timestamp` date lies within the range. `until` is inclusive at 23:59:59 and `since` at 00:00:00, and the next and previous days are excluded. Also covered are RFC 822 `+0300` crossing midnight, 14-digit GDELT, `YYYYMMDDTHHMMSSZ`, NULL and garbage fallback (where `event_timestamp` equals `first_seen_at` in the fixed format), and latest-revision selection (January gives 0, February gives 1 with revision 2).
- **AC5**: `since` > `until` raises with `--since`, `--until` and `later than`, and the directory listing is unchanged.
- **AC6**: `2026/01/01`, `2026-13-01`, `2026-02-30`, `2026-1-5`, `20261128`, Arabic-Indic digits and `''` each raise with the option name and `YYYY-MM-DD`, and create no file.
- **AC7**: `nosuch` raises with `'nosuch'` and `unknown source` in the message, and creates no file.
- **AC8**: no matches gives a header-only file, count 0, and no exception.
- **AC9**: values with comma, double quote, LF and CRLF round-trip identically through `csv.reader` on a file opened with `newline=''`.
- **AC10**: the first 3 bytes are `EF BB BF` and only one BOM is present. Arabic text round-trips when decoded as UTF-8. Invalid UTF-8 bytes in a stored item become U+FFFD.
- **AC11**: all of the following raise `ExportError` containing `cannot write` and leave the listing unchanged with the old output intact:
  - a missing output parent directory;
  - an output path that is a directory;
  - an output path equal to the store (store bytes unchanged);
  - `os.replace` patched to raise `OSError`;
  - the patched `csv.writer` raising on the Nth `writerow` (and separately raising `KeyboardInterrupt`, which propagates).
- **AC13**: a full export with `socket.socket` and `socket.create_connection` patched to raise succeeds. An AST scan shows `export.py` imports none of `httpx`, `urllib`, `requests` or `socket`. The tests also run under the autouse no-network fixture.
- **AC14**:
  - before and after an export, the store file's sha256 and `table_row_counts` (all three tables) are equal;
  - a spy on `duckdb.connect` fails unless `read_only=True`;
  - a write statement on a store opened the way export opens it raises;
  - a patched store-open raising `duckdb.IOException` (simulating a collector lock) becomes `ExportError` with no output file.
- **Other**:
  - the formula prefix applies only to text cells (`e-2`'s `=1+1` is written as `'=1+1`, `revision` is untouched, the header is unprefixed);
  - two exports of the same data are byte-identical;
  - a 2 MB `raw_content` cell round-trips (raise `csv.field_size_limit` for the read and restore it afterwards);
  - helper integrity: `content_hash` equals sha256 of `raw_content`, every `event_items.fetch_id` exists in `fetch_attempts`, and the fixture yields 11 stored rows and `EXPECTED_ALL` items.
- Every failure test asserts the output directory listing is unchanged, including no temp file. Every success test asserts the store sha256 and row counts are unchanged.

Tests to run: `tests/events/test_export.py`, plus any existing `tests/events` tests that import the helpers or conftest you touch.

## Part B (second agent)

Continue from Part A's commits. Do not change `export.py`'s contract.

### Files
`mizan/cli/events.py`, `docs/EVENT_LOG.md`, `.gitignore`, `tests/events/test_cli_events_export.py`.

### CLI behaviour
Register `events-export` in the same `add_subparser` that registers `events-collect` and `events-status`. Follow the `events-status` pattern for dispatch. Verify that `main.py` needs no edit. The flags are:
- `--source ID`, dest `source`. No argparse `choices`. Optional.
- `--since YYYY-MM-DD`, dest `since`.
- `--until YYYY-MM-DD`, dest `until`. No argparse `type=` on either date flag.
- `--output PATH`, dest `output`, default `events-export.csv`.
- `--events-db-path PATH`, dest `events_db_path`, default `data/events/events.duckdb`, the same as `events-status`.

```python
def run_export(args: argparse.Namespace) -> int: ...
```
- `run_export` calls `export_events(Path(args.events_db_path), Path(args.output), source=args.source, since=args.since, until=args.until)`.
- On success it prints `events-export: exported {count} events to {output_path}` to stdout and returns 0. This includes `exported 0 events` when nothing matches.
- On `ExportError` it prints `HALT: ExportError: <message>` to stderr and returns 1. It catches only `ExportError`.
- It never opens the store, parses a date or writes a file itself.
- Missing `--events-db-path` file: exit 1, and no DuckDB file is created.
- `--help` exits 0 and lists `--source`, `--since`, `--until` and `--output`, each with a short help text.

### Docs (`docs/EVENT_LOG.md`)
Add an `events-export` section next to the other event-log command docs. It covers:
- every option and its default;
- the exit codes (0 or 1);
- the CSV columns in `EXPORT_COLUMNS` order, each described;
- the latest-revision-only rule;
- the date semantics (inclusive UTC days; `publisher_timestamp` with a fallback to `first_seen_at`, including the unparseable fallback);
- UTF-8 BOM and CRLF;
- the `'` prefix for cells starting with `=`, `+`, `-`, `@`, tab or CR;
- Excel's 32,767-character cell limit;
- that an existing output file is overwritten only on success;
- that the command is read-only.

### `.gitignore`
Add `events-export.csv`, unless an equivalent rule already exists.

### Tests (`tests/events/test_cli_events_export.py`)
Use `build_parser()` and `run_export` as the `events-status` e2e test does. Import helpers and `EXPECTED_*` from `export_helpers` and never hard-code counts. Seed a store in `tmp_path` from the fixture.
- **AC1**: parsing `['events-export','--help']` raises `SystemExit(0)`, and the help text lists `--source`, `--since`, `--until` and `--output`.
- **AC2 and AC12**: `--output out.csv` returns 0. The file has one header row plus `EXPECTED_ALL` rows. Stdout is `events-export: exported <EXPECTED_ALL> events to <path>`.
- **AC3 and AC4**: through the flags, then read the file with `csv.reader` and check every row's `source_id` and `event_timestamp` date against `EXPECTED_BY_SOURCE` and `EXPECTED_BY_RANGE`. A store-only source id such as `fed` is accepted.
- **AC5, AC6, AC7 and AC11**: each returns 1, stderr starts with `HALT: ExportError:` and contains the contract substrings, and the directory listing is unchanged. These cover:
  - since later than until;
  - `2026-1-5` and `20261128`;
  - an unknown source;
  - an unwritable output (missing parent directory).
- **AC8**: a range with no events returns 0, stdout contains `exported 0 events`, and the file contains only the header row.
- **AC13**: the tests run under the autouse no-network fixture.
- **AC14**: through the CLI, the store sha256 and `table_row_counts` are unchanged.
- **Docs drift**: the `events-export` section of `docs/EVENT_LOG.md` (from its heading to the next heading of the same or higher level) names `events-export`, every `EXPORT_COLUMNS` name and every flag. `.gitignore` contains `events-export.csv`.

Tests to run: `tests/events/test_cli_events_export.py`, the existing `events-status` CLI tests, and any test that imports `mizan.cli.events` or `mizan.cli.main` (find them with a search). Do not edit existing tests. OSA runs the full suite once for AC15.

## Acceptance-criteria mapping
- AC1: Part B (help output)
- AC2: Part A (engine) and Part B (CLI)
- AC3: Part A and Part B
- AC4: Part A and Part B
- AC5: Part A and Part B
- AC6: Part A and Part B
- AC7: Part A and Part B
- AC8: Part A and Part B
- AC9: Part A
- AC10: Part A
- AC11: Part A and Part B
- AC12: Part B
- AC13: Part A and Part B
- AC14: Part A and Part B
- AC15: Part B (no existing test edited; OSA's single full-suite run is the proof)

## Documentation sources
- none. The research report supplied no documentation sources, so no URLs are cited.

## Out of scope for this phase
- Scraping article text or fetching any URL found inside an item.
- Changes to the gate's scoring rules or thresholds.
- Signals, models or features built from events.
- Any LLM, summarisation or synthesis step.
- Paper or live trading and order placement.
- Native `.xlsx` output.
- Changing how events are collected, stored or versioned (`store.py`, `collect.py` and `register.py` stay untouched).
- Data retention or pruning.
- Any network access during export.
- Exporting full revision history.
- Creating missing output directories.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [defaulted] P1 (parts split) was tied between D2 and D3. I chose D3: Part A owns all behaviour and the test helpers, and Part B owns the CLI wiring, docs, `.gitignore` and CLI tests. Reason: Part A is then fully testable with no CLI present.
- [defaulted] P2 (seams) was tied between D2 and D3. I chose D3: the helpers are `make_export_store`, `load_fixture_items` and `table_row_counts`, the CSV has an `event_timestamp` column, and a source is known if it is registered or has rows. Reason: this makes AC4 checkable from the file alone and AC7 keyed to the store.
- [defaulted] P3 (tests) was tied between D2 and D3. I chose D3: the AC14 proof is stronger (a `duckdb.connect` spy, the store's sha256 and all-table counts), and every failure test checks that the directory listing is unchanged.
- [defaulted] The store is DuckDB (`mizan/events/store.py`), not SQLite as the PRD's first assumption says. The export reads it only through the existing `EventStore` read-only path, and any `sqlite3` wording is ignored. `--events-db-path` keeps the default `data/events/events.duckdb` used by `events-status`.
- [defaulted] All file paths and store details (table and column names, `EventStore` signature, `SOURCE_IDS`, `run_status` shape) come from project memory and the debate. Agents must read `store.py`, `register.py`, `mizan/cli/events.py` and `tests/events/conftest.py` first and adjust names to match them. Agents must not change those files except `mizan/cli/events.py`.
- [risky] Only the latest revision of each `(source_id, item_id)` is exported, chosen as max(`revision`). Source and date filters apply to that latest row only. An item whose older revision matched a date range but whose latest does not is not exported.
- [risky] The event date is `publisher_timestamp` parsed to UTC. Accepted formats are ISO 8601 (with `Z`, an offset, or naive, where naive means UTC), 14-digit GDELT `YYYYMMDDHHMMSS`, `YYYYMMDDTHHMMSSZ`, and RFC 822. A NULL value falls back to `first_seen_at`, as the PRD says. An unparseable value also falls back silently, which goes beyond the PRD's NULL-only fallback. Such an event may land on a different day than the publisher intended.
- [risky] A source id counts as existing if it is in `SOURCE_IDS` (`register.py`) or has at least one `event_items` row. A registered source with no rows exits 0 with a header-only CSV (AC8). Any other id exits 1 with `unknown source '<id>'` (AC7). The CLI uses no argparse `choices` on `--source`.
- [risky] An existing output file is overwritten without asking, but only after the whole export succeeds. A failed export leaves the old file intact.
- [risky] The command refuses (exit 1, "cannot write") if the output path resolves to the events database file. Otherwise the atomic replace would destroy the store.
- [risky] A missing parent directory of `--output` is an error. It is not created.
- [risky] An extra CSV column `event_timestamp` is added just before `raw_content`. It holds the UTC value the date filter used, so AC4 can be checked from the file. The PRD columns keep their order, and `raw_content` stays last.
- [risky] `raw_content` (BLOB) is decoded as UTF-8 with `errors='replace'`. Invalid bytes therefore become U+FFFD in the CSV, which is lossy by design. Content is never truncated, so cells over Excel's 32,767-character limit are cut off by Excel only.
- [defaulted] The formula-neutralising `'` prefix applies to any text cell whose first character is `=`, `+`, `-`, `@`, tab or CR. The PRD names only the first four, and tab and CR are added as a defensive extra. The header row and the integer `revision` are never prefixed. The AC9/AC10 test values must not start with those characters.
- [defaulted] `first_seen_at` is written in the same format as `event_timestamp` (`%Y-%m-%dT%H:%M:%S.%fZ`, UTC). `publisher_timestamp` is written verbatim, and NULL becomes an empty cell.
- [defaulted] All date and source validation lives in `export_events`, which takes raw strings. The CLI uses no argparse `type=` for dates, so every validation error exits 1 in the same format.
- [defaulted] Because `publisher_timestamp` is VARCHAR, filtering and ordering happen in Python. The implementation must still avoid holding all `raw_content` in memory, for example by selecting keys and timestamps first and then reading content in batches.
- [defaulted] The fixture contents and the `EXPECTED_*` constants (counts, order) are defined by this spec so Part B can use them without seeing Part A's work. Part A must match them exactly.
- [defaulted] `--output` defaults to `events-export.csv` in the current directory.
- [safe] CSV: UTF-8 with BOM, comma separator, CRLF line terminator, `QUOTE_MINIMAL`. Rows are ordered by `event_timestamp`, then `source_id`, then `item_id`, so repeated exports are byte-identical.
- [safe] `events-export.csv` is added to `.gitignore`, because exported feed content is third-party data.
- [safe] No new runtime or dev dependency: only stdlib `csv`, `argparse`, `datetime`, `email.utils`, `re`, `os`, `tempfile`, `hashlib`, `duckdb` (already used) and `pytest`.
- [safe] The research report is empty (research was disabled). No documentation URLs are cited, and no claim from research is relied on.
- [risky] An existing output file is overwritten, but only on success, through a same-directory temp file and `os.replace`. A missing parent directory is an error and is not created.
- [risky] If the output path resolves to the events database file, the command refuses with an error, because the atomic replace would otherwise overwrite the whole store.
- [defaulted] was risky (against-the-ask): A source id counts as existing if it is in SOURCE_IDS from register.py, not only if it has rows. A registered source with no events exports a header-only CSV (AC8). An id outside the register is an error naming it (AC7).
- [defaulted] was risky (against-the-ask): publisher_timestamp is a free-form string. It is parsed as ISO 8601, 14-digit GDELT (YYYYMMDDHHMMSS), `YYYYMMDDTHHMMSSZ`, then RFC 822, with naive values read as UTC. Anything unparseable or NULL falls back silently to first_seen_at, so such an event may land on a different day than its publisher intended.
- [defaulted] was risky (against-the-ask): The event date is `publisher_timestamp` parsed to a UTC day. It accepts 14-digit GDELT, `YYYYMMDDTHHMMSSZ`, ISO 8601 and RFC 822 formats. A NULL or unparseable value falls back to `first_seen_at`, which goes beyond the PRD's 'NULL only' fallback. A naive value is treated as UTC.
- [defaulted] was risky (against-the-ask): The latest revision of an item is the row with max(revision) for that (source_id, item_id). The columns follow `EXPORT_COLUMNS`, with `revision` as an int and `first_seen_at` as UTC ISO with Z.
- [defaulted] `--source` has no argparse `choices`. An id is known if it is in `SOURCE_IDS` or appears in `event_items`. A registered source with no rows exits 0, and anything else is an error naming the id.
- [defaulted] `raw_content` BLOB is decoded as UTF-8 with errors='replace', and written with `csv.writer(lineterminator='\r\n')` in a file opened with encoding='utf-8-sig' and newline=''.
- [defaulted] An extra column event_timestamp (UTC ISO 8601, the value the date filter used) is added just before raw_content so AC4 is checkable from the file. The PRD's columns keep their order and raw_content stays last.
- [safe] events-export.csv is added to .gitignore, because the default output sits in the cwd of a git repo and holds fetched third-party content that events-collect refuses to leave unignored.
- [safe] Formula neutralisation applies to every string cell, with a `'` prefix when it starts with `=`, `+`, `-`, `@`, tab or CR. The AC9 round-trip tests use values that do not start with these characters.
- [defaulted] raw_content BLOB bytes are decoded as UTF-8 with errors='replace' and are never truncated. Formula prefix ' applies to text cells whose first character is =, +, -, @, tab or CR; the numeric revision column is never altered.
- [safe] The CSV uses a CRLF line terminator, csv.QUOTE_MINIMAL, and is written through a temp file in the same directory followed by os.replace. The temp file is removed on any exception, including KeyboardInterrupt.
- [defaulted] The parent directory of --output is not created. A missing parent is an error (AC11). The CLI keeps the --events-db-path default `data/events/events.duckdb` shared with events-status.
- [defaulted] The store is DuckDB (`mizan/events/store.py`), not SQLite. The export opens it only through `EventStore(db_path, read_only=True)` and adds `--events-db-path` with the same default as `events-status`. This reads the PRD's 'SQLite' as loose wording and does not change the PRD.
- [defaulted] The debaters tied on Parts (D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Seams (D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Tests and risks (D2, D3); the spec writer chose between their proposals.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. Exporting a seeded store of at least 100 items with about 1 MB of `raw_content` each succeeds. Peak Python memory measured with `tracemalloc` during `export_events` stays under 25% of the total `raw_content` size. A narrow date range that matches few rows must not read `raw_content` for rows it excludes. _(performance: The date filter runs in Python, so the engine reads every latest-revision row before it can filter. If the implementation joins `raw_content` into that first query, or collects all rows before writing, a large event log (many feed items, some very large) loads every blob into memory. The spec says memory is bounded but has no test for it.)_
S2. After `export_events` returns, and after it raises `ExportError` for any cause, no connection to the store remains open. A writable `EventStore(db_path)` can then be opened on the same path in the same process and in a second process, and `events-collect`-style writes succeed. _(user-impact: The export keeps a read-only DuckDB connection open. If a failure path or the success path leaves it unclosed, the long-running or scheduled `events-collect` cannot take its write lock and fails. This happens while the operator is using the spreadsheet, or in the same process in tests, so the export would indirectly break collection.)_
S3. The temp file is created in the output directory with a fixed recognisable name pattern, either a prefix of `.events-export-` or a suffix of `.tmp`. The docs state that a hard-killed export may leave such a file and that it is safe to delete. The `.gitignore` pattern for that temp-file name is added alongside `events-export.csv`. _(maintenance: A hard kill such as SIGKILL, SIGTERM or power loss cannot run the temp-file cleanup. A hidden temp file, which holds third-party content, can be left next to the output, possibly inside a git repo, and `.gitignore` does not cover it.)_

### Explicitly out of scope

- Out of scope: the command does not split the output, warn about, or cap the row count for Excel's 1,048,576-row sheet limit. The CSV always holds every matching event. The docs state that Excel may load only the first 1,048,576 rows. _(user-impact)_
- Out of scope: the command does not force text typing for numeric-looking cells such as `item_id`, `content_hash` and `publisher_timestamp`. Only the formula-neutralising `'` prefix is applied. The docs warn that Excel may reformat long or numeric-looking ids, and that the CSV file, not an Excel re-save, is the faithful record. _(data)_

### Noted, no action

- Rows whose `publisher_timestamp` is NULL or unparseable have an `event_timestamp` equal to `first_seen_at`. The operator can find them by comparing those two columns. No warning or count is emitted. _(data)_
