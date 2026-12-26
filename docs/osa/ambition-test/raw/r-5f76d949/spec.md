# Phase 1: Monthly spending summary

## Goal
`python3 -m spending` reads CSV statements from two banks and shows, for each month, a total per category and an overall total. It lists spending that fits no category, and never counts a statement twice.

## Scope
Python 3.9+, standard library only, no database or saved history. Two parts, done in order, each ending with at least one real commit. Conventions and constraints are in context.md.

**Invariants**
- Only Part A parses bank files and removes repeats. Only Part B assigns categories, adds totals and prints.
- `amount` is negative for money out and positive for money in, for every bank. Money is `Decimal`, never `float`.
- The repeat key uses only bank, date, amount and description.
- No statement file is ever modified. No network calls.

## Part A (first agent)

### Files
`spending/__init__.py`, `spending/model.py`, `spending/reading.py`, `spending/dedupe.py`, `spending/banks.json`, `tests/__init__.py`, `tests/test_reading.py`, `tests/test_dedupe.py`, `tests/fixtures/bank_a.csv`, `tests/fixtures/bank_b.csv`

### Interfaces
```python
# spending/model.py
@dataclass(frozen=True)
class Transaction:
    bank: str              # layout name
    date: datetime.date
    description: str       # trimmed
    amount: decimal.Decimal  # negative = money out
    source: str            # file path
    line: int              # 1-based line where the record starts

class StatementError(Exception): ...

# spending/reading.py
def load_profiles(path: pathlib.Path | None = None) -> list: ...
def read_statement(path: pathlib.Path, profiles: list) -> list[Transaction]: ...

# spending/dedupe.py
def merge_statements(per_file: list[list[Transaction]]) -> tuple[list[Transaction], int]: ...
```

- **`Transaction`**: there is no reference column or field.
- **`StatementError`**: `str(e)` is a complete message for the person: file, line number when known, and reason.
- **`load_profiles`**: `None` loads the shipped `spending/banks.json`, found relative to the package, not the current directory. The returned items are opaque to Part B. A missing or invalid file raises `StatementError`.
- **`read_statement`**: returns rows in file order, money in and out both included. It raises `StatementError` and never returns a partial list.
- **`merge_statements`**: returns the kept rows sorted by date, and the number of repeats dropped.
  - Key: bank, date, amount, description (casefolded, whitespace runs collapsed).
  - A key is kept as many times as its **highest count within any one file**, not the sum over files.
  - Output order is deterministic. The input lists are not changed.

### `spending/banks.json`
```json
[
  {"name": "bank_a", "date": "Date", "date_format": "%m/%d/%Y",
   "description": "Description", "amount": "Amount", "spending_sign": "negative"},
  {"name": "bank_b", "date": "Transaction Date", "date_format": "%d/%m/%Y",
   "description": "Details", "debit": "Debit", "credit": "Credit"}
]
```
- The file is a JSON list. Each layout has `name`, `date`, `date_format` (strptime), `description`, and either `amount` with `spending_sign`, or both `debit` and `credit`.
- Column values are header texts, matched trimmed and case-insensitive.
- `spending_sign` is `negative` or `positive` and says how that bank writes money out. With `positive`, the value is negated.
- Invalid: bad JSON, an empty list, a missing, blank or unknown key, both or neither amount form, `spending_sign` with debit/credit, or a repeated name.

### Reading rules
- Decode as UTF-8 with or without BOM, else cp1252. If both fail, raise. Parse as CSV in strict mode; a CSV error such as an unterminated quote raises `StatementError`.
- A missing or unreadable file raises `StatementError`.
- The header is the first row containing all of one layout's columns. Lines above it are skipped. Extra and reordered columns are fine. The layout is never chosen by filename.
- A header row matching more than one layout raises.
- No matching row (including an empty file) raises. The message lists the cells found in up to the first five non-blank rows, and says to see README.md, section `Adding or changing a bank layout`.
- A header-only file gives `[]`.
- A row with no date (empty date cell) and no amounts is skipped. This covers blank lines and most footers.
- Every other row needs a date matching `date_format` and a readable amount, or it raises with the line number.
- Cells missing from a short row are empty. A non-empty cell beyond the header's width raises (an unquoted comma must not shift values); extra empty cells are fine.
- An empty description is allowed.

### Money cells
- A cell (trimmed) is digits, optionally with commas in exact groups of three, an optional dot with 1-2 decimals, one optional leading `+` or `-`, and an optional `£`, `$` or `€`.
- The sign, when present, comes before the currency symbol.
- Alternatively it is an unsigned value (with optional symbol) in parentheses, which is negative.
- Anything else, such as `12,50` or `1e3`, raises `StatementError`.

**Debit/Credit layouts**
- The column gives the direction and the written sign is ignored: Debit is `-abs(value)`, Credit is `+abs(value)`.
- A zero cell beside a filled one counts as empty.
- Two non-zero cells raise. A dated row with neither raises.
- A single zero, or two zeros, gives amount 0.

### Fixtures
`tests/fixtures/bank_a.csv`:
```
Date,Description,Amount
01/05/2026,TESCO STORE,-20.00
01/05/2026,TESCO STORE,-20.00
01/10/2026,SALARY,1000.00
02/03/2026,MYSTERY SHOP,-7.50
```
`tests/fixtures/bank_b.csv`:
```
Transaction Date,Details,Debit,Credit
13/01/2026,SHELL FUEL,40.00,
02/02/2026,TESCO STORE,15.25,
```

### Tests
- **AC1**: both fixtures through `read_statement`, checking bank names, dates, signs and amounts.
- **AC4**:
  - Read both fixtures, pass `[a, a, b]` to `merge_statements`, and get exactly the rows of `a` plus `b`, with a repeat count of `len(a)`.
  - A renamed copy and overlapping downloads are not counted twice.
  - Two identical purchases in one file are both kept.
  - Case or spacing differences in the description still match.
- **Money**: `1,234.56`, `£5.00` and `(5.00)` are accepted. `"12,50"` and `1e3` raise with the line number.
- **Debit/Credit**: Debit `-40.00` gives amount `-40.00`; Debit `40.00` with Credit `0.00` reads; both non-zero raises; a dated row with neither raises.
- **File handling**: BOM, cp1252, lines above the header, blank and footer lines skipped, bad date, unknown header (the message lists headers), header-only file gives `[]`, empty file, missing file, unterminated quote, unquoted comma that adds a filled cell.
- **Layouts**: `spending_sign: positive` flips the sign; an invalid layout file raises.

Part A is done when `test_reading.py` and `test_dedupe.py` pass, and the work is committed.

## Part B (second agent)

Build on Part A's commits. Do not change Part A's tests. If you find a defect in Part A's code, fix it and add a new test.

### Files
`spending/categories.py`, `spending/report.py`, `spending/__main__.py`, `tests/test_report.py`, `tests/test_cli.py`, `README.md`, `.gitignore`

### The seam with Part A
Call `load_profiles` once, `read_statement` once per file, then `merge_statements` on the **list of per-file lists**. Do not flatten them first, or a re-read statement is counted twice. Do not read statement CSV cells or reinterpret signs.

### Interfaces
```python
# spending/categories.py
class CategoryError(Exception): ...   # message names the file, and the line when known
@dataclass(frozen=True)
class Rule:
    keyword: str
    category: str
    line: int
def ensure_category_file(path: pathlib.Path) -> bool: ...  # True if it created the file
def load_rules(path: pathlib.Path) -> list[Rule]: ...
def categorize(description: str, rules: list[Rule]) -> str | None: ...

# spending/report.py  (all sums are positive "amount spent" Decimals)
@dataclass(frozen=True)
class MonthSummary:
    month: str                       # YYYY-MM
    categories: dict[str, Decimal]
    uncategorized: Decimal
    total: Decimal
    ignored: Decimal
@dataclass(frozen=True)
class Report:
    months: list[MonthSummary]
    unsorted: list[Transaction]
    ignored: list[Transaction]
    money_in_count: int
def build_report(transactions: list[Transaction], rules: list[Rule]) -> Report: ...
def format_report(report: Report, file_count: int, repeat_count: int, categories_path: pathlib.Path) -> str: ...

# spending/__main__.py
def main(argv: list[str] | None = None) -> int: ...
```

### Category file
- Default `categories.csv` in the current directory.
- Header `keyword,category` (trimmed, any case). UTF-8 with or without BOM, else cp1252. Cells are trimmed. Rows with all cells empty are skipped. Trailing empty cells are fine.
- A blank keyword or category, a wrong or missing header, or an extra filled cell stops the run: exit 2, file and line, no totals. So do a category named `Uncategorized` or `Total` (any case), and a file that cannot be read, decoded, parsed or created.
- If the file is absent, create it with a few starter keywords (for example `tesco` Groceries, `shell` Transport, `netflix` Subscriptions) and say so on stderr. No starter keyword uses `ignore`. An existing file is never overwritten.
- Matching is a case-insensitive substring of the description, with whitespace runs collapsed on both sides. The longest keyword wins, then the earlier line.
- Category names differing only in case are one category, shown with the first spelling.

### Totals and report
- Only money out (`amount < 0`) is spending. Money-in rows (`amount > 0`) are counted and reported, not subtracted. Zero rows affect no total or count.
- Each spending row goes to exactly one of: a category, `Uncategorized`, or ignored (category `ignore`, any case).
- In every month, the category lines plus `Uncategorized` sum exactly to `Total`. Ignored rows are not in Total.
- Months with at least one transaction appear, oldest first, as `YYYY-MM`.
- Each month lists its categories with spending (alphabetical), then `Uncategorized`, `Total` and `Ignored (not in Total)`, the last three shown even when `0.00`.
- After the months:
  - the unsorted list, with a hint naming the category file to add keywords to;
  - the ignored list;
  - then `Files read: N`, `Repeated rows not counted again: N` and `Money-in rows not counted: N`.
- Each listed row shows date (`YYYY-MM-DD`), bank, description and amount spent, on one line. An empty list says `none`.
- Amounts have two decimals, no currency symbol and no thousands separator.
- A character the terminal cannot encode must not crash the run.

### Command line
`python3 -m spending [--categories FILE] [--banks FILE] [PATH ...]`

- With no `PATH`, use `statements/`. A folder is searched (not recursively) for `*.csv` in any letter case, in name order. A file path is read as given. Paths given twice are read twice; repeat removal handles it.
- `--banks FILE` is passed to `load_profiles`.
- Exit 0 on success, with the report on stdout.
- Exit 2 on a `StatementError`, a bad category file, or no statements found. Print the message to stderr, with no traceback and nothing on stdout.
- The no-statements message says where to put the files.
- Folder or file access errors are reported the same way.

### README and `.gitignore`
The README covers:
- how to run it, where to put statements, and how to run the tests;
- a section titled exactly `Adding or changing a bank layout` that documents every `banks.json` field and `--banks`;
- a warning to check `date_format` and the sign convention before trusting totals;
- sorting unsorted spending with `categories.csv`, the matching rule, and `ignore` for transfers and card payments between the person's own accounts;
- limits:
  - identical rows in different files count once, including two accounts at one bank;
  - pending-then-posted changes can count twice;
  - refunds are not subtracted;
  - a negative Debit counts as spending;
  - one currency, dot decimal mark.

`.gitignore` keeps real statements and the category file out of git: all CSV files in any letter case, `statements/`, `categories.csv` and `__pycache__/`. It excepts `tests/fixtures/*.csv`. Confirm with `git check-ignore` that `categories.csv` and `statements/jan.csv` are ignored and the fixtures are not.

### Tests
CLI tests run `python3 -m spending` as a subprocess from a temporary directory, with the repository root on the import path. Use a temporary category file (`TESCO,Groceries` and `SHELL,Transport`) over both fixtures unless stated.

- **AC2**: 2026-01 Groceries 40.00, Transport 40.00, Total 80.00. 2026-02 Groceries 15.25, Uncategorized 7.50, Total 22.75.
- **AC2, unit**: month order across a year boundary, exact cents, category lines plus Uncategorized equal Total, a month with only money in.
- **AC3**: `MYSTERY SHOP` appears in the unsorted list; adding a keyword for it moves it out. `SALARY` is in no total.
- **AC4**: giving `bank_a.csv` twice changes no month figure and reports 4 repeats.
- **Ignore**: with `mystery,Ignore` added, February shows Total 15.25 and Ignored 7.50, and the row is listed.
- **Category file**:
  - line `,Transport` gives exit 2 and no totals;
  - a blank row and a BOM are accepted;
  - the longest keyword wins;
  - the file is created once and later edits are kept;
  - wrong header, extra filled cell and reserved name are rejected.
- **Errors**: no statements found gives exit 2 and says where to put them. A `StatementError` prints its message with no traceback and no totals.
- **Default folder**: a run with no path reads `statements/`, including a `.CSV` file.

## Acceptance-criteria mapping
- AC1: Part A layouts and `read_statement`; fixture tests with two different column sets.
- AC2: Part B `build_report` and `format_report`; January 80.00 and February 22.75 end to end.
- AC3: Part B unsorted list; `MYSTERY SHOP` tests.
- AC4: Part A `merge_statements` and Part B's per-file call; unit test and command-line test with a repeated file.

## Documentation sources
- None. Research was disabled, so there are no URLs to cite.

## Out of scope for this phase
- Graphical or web interface, database or import history, interactive sorting.
- Non-CSV formats (PDF, Excel, OFX) and bank connections.
- Currency conversion and comma decimal marks.
- Netting refunds against spending, budgets, charts and exports.
- Guessing layouts or date order.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] The two banks are not named, so two generic layouts ship in an editable `spending/banks.json`: a signed Amount column with month/day/year dates, and Debit/Credit columns with day/month/year dates. Real exports may match neither, in which case the run stops and shows the headers found.
- [risky] Date order comes from the layout and is never guessed. A real bank with the same headers but the other date order would be misread without an error when every day is 12 or lower, so the README says to check `date_format` first.
- [risky] Rows in different files with the same bank, date, amount and description are counted once, keeping the highest count found in any one file. Identical purchases from two accounts at one bank, or split across partial exports, are merged. The report prints how many repeats it dropped.
- [risky] A purchase whose date or description changes between downloads (pending, then posted) is counted twice.
- [risky] Spending means money out. Salary, refunds and other money in are not subtracted from any total, and the report says how many money-in rows it left out.
- [risky] In Debit/Credit layouts the column gives the direction and the written sign is ignored, so a reversal written as a negative Debit counts as spending.
- [defaulted] The category name `ignore` (any case) keeps spending such as transfers between the person's own accounts out of Total, while still showing it.
- [defaulted] The program is a Python 3.9+ command-line tool using only the standard library, run as `python3 -m spending`, printing a text report.
- [defaulted] With no path given, it reads every CSV file in `statements/` under the current directory.
- [safe] There is no database or saved history. Each run reads every statement it is given and recomputes.
- [safe] The person sorts unlisted spending by adding `keyword,category` lines to `categories.csv` and running again. The file is created with starter keywords only when absent and is never overwritten.
- [defaulted] `--categories FILE` chooses another category file, and `--banks FILE` replaces the shipped layout file.
- [defaulted] Category matching ignores case and repeated spaces; the longest matching keyword wins, then the earlier line.
- [defaulted] Category names differing only in case are one category, shown with the first spelling in the file.
- [safe] A category named `Uncategorized` or `Total` is rejected as a bad category file, so report lines cannot be confused.
- [safe] Any unreadable row, unrecognised file or bad category line stops the whole run, rather than showing totals that are quietly short.
- [safe] A row with filled cells beyond the header's width, or a file matching two layouts at once, is an error rather than a guess.
- [defaulted] All statements are in one currency with a dot as the decimal mark. No conversion is done.
- [defaulted] Every month with at least one transaction is shown. Only categories with spending that month are listed, while `Uncategorized`, `Total` and `Ignored (not in Total)` always appear.
- [safe] Real statements and the person's category file are kept out of git by `.gitignore`, and the program makes no network calls.
- [defaulted] was risky (against-the-ask): No sample statements or bank names were given, so the two layouts are invented: Date/Description/Amount (ISO dates) and Transaction Date/Details/Debit/Credit (DD/MM/YYYY). They sit in one table in spending/statements.py, the README says how to change them, and an unrecognised header stops the run instead of guessing.
- [defaulted] was risky (against-the-ask): Rows equal in bank, date, description and amount across different files are treated as the same transaction (kept at the highest count found in one file). Two accounts at one bank with identical rows, or equal same-day purchases split across partial exports, would be counted once.
- [defaulted] was risky (against-the-ask): Rows in different files with the same bank, date, amount, description and reference are one transaction. Repeats within one file are all counted. Two accounts at one bank with identical rows would be merged; the number of repeats ignored is printed.
- [defaulted] was risky (against-the-ask): Spending means money out. Money in (salary, refunds) is not subtracted, and the report says how many such rows it left out. Transfers and card payments between the person's own accounts can be excluded by giving them the category ignore.
- [defaulted] was risky (against-the-ask): The two banks are not named, so two generic layouts ship (signed Amount with month/day dates; Debit/Credit with day/month dates) in an editable layout file. Date order comes from the layout and is never guessed. A file matching no layout stops the run and shows its headers.
- [defaulted] A command-line program in Python 3 using only the standard library, printing a text report. By default it reads every CSV in a statements/ folder.
- [defaulted] All statements are in one currency, with a dot as the decimal mark. No currency conversion.
- [safe] Any unreadable row or unrecognised file stops the whole run with the file and line, rather than showing totals that are quietly short.
- [defaulted] Both banks use the same single currency, with a dot as the decimal mark; no conversion is done.
- [defaulted] Categories come from a hand-edited categories.json of keywords. The person sorts an uncategorised purchase by adding a keyword and running again; there is no interactive prompt.
- [defaulted] Spending means money out. Salary, refunds and other money in are left out and do not reduce category totals.
- [defaulted] The category name Ignore is reserved: matching purchases, such as transfers between the person's own two banks, are left out of category and overall totals and listed separately so nothing is hidden.
- [safe] The person sorts unlisted spending by adding keyword,category lines to categories.csv, editable in a spreadsheet, and running again. It is created with starter keywords only when absent and never overwritten.
- [safe] The program is a Python 3 command-line tool that prints text, keeps no database and writes no files. Every run recomputes from the files given.
