# Baby PRD -- Adding a read-only CSV export command to the existing Mizan events CLI

## TL;DR
- A new command, `mizan events-export`, will write the events Mizan has collected into a CSV file that opens in Excel.
- You choose which source to export and a start and end date. Only events from that source and date range end up in the file.
- If nothing matches, or an option is wrong, the command says so clearly and doesn't leave a broken file behind.
- You will know it works when you run the command, open the resulting file in Excel, and see the right columns and rows, including non-English text, displayed correctly.

## Scope
narrow

## Baby PRD

### Problem
Mizan stores collected events in a local event log, but there is no easy way to look at them outside the tool. The user wants to export them to a CSV file, filtered by source and date range, so they can open and analyse them in Excel.

### Users / who it's for
The Mizan operator (the person running the CLI), who wants to inspect or analyse collected events in a spreadsheet.

### In scope
- New CLI subcommand `mizan events-export` that writes collected events to a CSV file
- Option to pick the source (by source id) to export
- Option to pick a date range (start and end)
- Option to choose the output file path
- CSV output that opens correctly in Excel, including non-ASCII text
- Clear error messages and non-zero exit codes for bad input
- Tests using fixture data and no network access, in the `tests/events/` package
- Short documentation of the command, with its options and CSV columns, alongside the existing event-log command docs

### Out of scope
- Scraping article text or fetching any URL found inside an item
- Changes to the gate's scoring rules or thresholds
- Signals, models or features built from events
- Any LLM, summarisation or synthesis step
- Paper or live trading and order placement
- Writing native .xlsx files (CSV only)
- Changing how events are collected, stored or versioned
- Data retention or pruning
- Any network access during export

### Acceptance criteria
1. Running `mizan events-export --help` succeeds and lists the source option, the date range options and the output path option
2. Running `mizan events-export --output out.csv` against a store with events creates out.csv with one header row and one row per exported event
3. When a source is given, every row in the CSV has that source id and no events from other sources are present
4. When a date range is given, every row's event timestamp is on or after the start date and on or before the end date, and no events outside it are present
5. A start date that is later than the end date makes the command exit non-zero, print an error message naming the problem, and create no output file
6. A date that is not in YYYY-MM-DD format makes the command exit non-zero with an error message and creates no output file
7. A source id that does not exist in the store makes the command exit non-zero with an error message that names the source id and creates no output file
8. When no events match the filters, the command exits zero, writes a CSV containing only the header row, and prints that 0 events were exported
9. A field containing a comma, double quote or newline is written as a quoted field that reads back as the identical original value when parsed with Python's csv module
10. The CSV file starts with a UTF-8 byte order mark, and a non-ASCII value in an event (such as Arabic text) reads back identically when the file is decoded as UTF-8
11. If the output file cannot be written, the command exits non-zero with an error message and leaves no partial file
12. The command prints the number of events exported and the output path on success
13. Running the command makes no network requests, and the new tests pass with the network blocked
14. The command only reads from the event store; the row counts of the store's tables are the same before and after an export
15. The existing test suite still passes after the change

### Constraints
- No new runtime or dev dependency: use the Python standard library `csv` module and `argparse`/the existing CLI framework
- Code goes in the existing `mizan/events/` package, not under `mizan/data/`, because `.gitignore` ignores every directory named `data`
- Tests go in `tests/events/` with fixtures in `tests/fixtures/events/`, and the autouse no-network fixture applies
- Read-only access to the event store
- Must follow the existing CLI conventions of the other `events-*` commands (for example `events-status`)

### Research plan
- Topic: Adding a read-only CSV export command to the existing Mizan events CLI
- Time range: last 3 years
- Items:
  1. existing-cli-conventions | Existing CLI and event store conventions | How are existing `events-*` commands registered, how do they open the event store, and how do they report errors and exit codes? | modules: general-web
  2. event-schema | Event store schema and columns | Which tables and columns hold events, sources and revisions, which timestamp is the event time, and which revision is the current one? | modules: general-web
  3. excel-csv-compat | Excel-compatible CSV | What encoding, byte order mark, line ending and quoting settings make Excel open UTF-8 CSV files correctly? | modules: general-web, stackoverflow
  4. csv-formula-injection | Spreadsheet formula injection | How should cells beginning with =, +, - or @ be handled when exporting untrusted feed text to CSV that is opened in Excel? | modules: general-web, academic-papers
  5. python-csv-module | Python csv module behaviour | How do csv.writer, newline handling and quoting behave, and how can the output be written atomically so no partial file remains on failure? | modules: general-web, stackoverflow
  6. date-range-semantics | Date range parsing and timezone handling | How should YYYY-MM-DD inputs be parsed and compared against stored UTC timestamps, and is the end date inclusive? | modules: general-web
  7. sqlite-readonly | Read-only SQLite access | How can the store be opened read-only and streamed in batches so a large export does not use much memory? | modules: general-web, stackoverflow
- Official docs to read:
  - Python csv module
  - Python argparse
  - Python sqlite3
  - Python datetime
  - Python pathlib
  - pytest
  - Microsoft Excel
- Academic searches:
  - CSV injection formula injection spreadsheet exports
- Prior-art searches:
  - python sqlite export to csv utf-8-sig excel cli
  - csv formula injection sanitize python export

## Assumptions
- [risky] Events are stored in the local SQLite event log built by earlier runs, with items identified by (source_id, item_id) and revisions stored separately. The export reads this store and does not collect anything.
- [risky] The date range uses `--since` and `--until` options in YYYY-MM-DD format, both optional. Both dates are inclusive and are read as UTC days, so --until covers the whole of that day.
- [risky] The date filter applies to the publisher timestamp, falling back to first_seen_at when the publisher timestamp is NULL, so every event has a date to filter on.
- [risky] The export includes only the latest revision of each item, one row per item, not the full revision history.
- [risky] CSV columns are source id, item id, publisher timestamp, first seen timestamp, content hash and revision number, plus the raw content as its last column. If the schema has other useful fields, they are added in a consistent, documented order.
- [risky] The output path is set with `--output`, defaulting to `events-export.csv` in the current directory. An existing file is overwritten without asking, which is consistent with typical export tools.
- [risky] Cell values beginning with =, +, - or @ are prefixed with a single quote so Excel does not run them as formulas. The original text is otherwise unchanged.
- [risky] Raw content can be large and is exported in full, with no truncation.
- [safe] The source is picked with a `--source` option that takes a source id, and is optional: if omitted, events from all sources are exported.
- [safe] The file is written as UTF-8 with a byte order mark, comma separators and standard quoting, which is what Excel needs to read non-English text correctly.
- [safe] The file is written to a temporary file and moved into place only on success, so a failed export leaves no partial file.
- [safe] Rows are ordered by timestamp ascending, then by source id and item id, so repeated exports of the same data are identical.
- [safe] Excel limits a cell to 32,767 characters, so longer raw content will be cut off when opened in Excel, though the CSV file itself has the full value.
- [safe] No links or attachments were provided in the prompt, so nothing needs to be opened.
- [safe] File paths for the code, tests and docs are inferred from project memory and not verified against the repository, so declared paths may need adjusting.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Add a command `mizan events-export` that saves the collected events to a CSV file so I can open them in Excel. I want to be able to pick the source and a date range.
