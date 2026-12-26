# Phase 1: Monthly spending summary

## Goal
"A program that reads the statement files downloaded from two banks and shows how much was spent each month in each category."

The person puts every download into `statements/` and runs `python3 -m spending`. Each month shows category totals, an Uncategorized line and a Total, followed by a Needs sorting list. The person adds a line to `rules.csv` and runs again.

## Scope
The complete program, built by two agents in sequence. Python 3.10+, standard library only. Each agent must finish with at least one real commit. Run the tests relevant to the files you change and the tests of code that depends on them; do not run the whole suite repeatedly.

## Part A (first agent)

### Files
`spending/__init__.py`, `spending/statements.py`, `banks.json`, `tests/__init__.py`, `tests/test_statements.py`

### Interfaces
Imported as `from spending.statements import load_transactions, Transaction, StatementError`.

```python
@dataclass(frozen=True)
class Transaction:
    date: datetime.date
    bank: str              # profile name
    description: str       # trimmed, whitespace runs collapsed, original case
    spent: decimal.Decimal # > 0 money out, < 0 money in; 2 decimal places

class StatementError(Exception): ...   # str(e) is ready to show

def load_transactions(paths: list[str | Path], banks_path: str | Path) -> list[Transaction]: ...
```

### `banks.json` format (repository root, shipped content)
```json
{"banks": [
  {"name": "bank_a", "date_column": "Date", "date_format": "%Y-%m-%d",
   "description_column": "Description", "amount_column": "Amount", "money_out": "negative"},
  {"name": "bank_b", "date_column": "Transaction Date", "date_format": "%d/%m/%Y",
   "description_column": "Details", "out_column": "Money Out", "in_column": "Money In"}
]}
```

| Field | Meaning |
|---|---|
| `name`, `date_column`, `date_format` (strptime), `description_column` | required; `name` is unique |
| `amount_column` or the pair `out_column` + `in_column` | exactly one of the two forms |
| `money_out` | `"negative"` or `"positive"`: the sign of a normal payment in the file. Required with `amount_column`; defaults to `"positive"` with out/in columns |
| `delimiter` | optional, one character, default `,` |
| `decimal` | optional, `"."` (default) or `","` |
| `account_column` | optional; adds the account to the duplicate key |
| `extra_columns` | optional list of headers that must be present but are not read |
| `skip_descriptions` | optional list of descriptions of amount-less lines to skip |

An unreadable or invalid banks file (bad JSON, missing required field, both or neither amount form, only one of out/in, bad value, duplicate name, unknown key) raises `StatementError`. The file is validated even when `paths` is empty, and an empty `paths` returns `[]`.

### Behaviour

**Paths.** A folder means its regular `*.csv` files: suffix in any case, not recursive, hidden files (leading `.`) skipped. A named file is always read. A missing path, or a given folder with no CSV, raises.

**Encoding.** `utf-8-sig`, falling back to `cp1252`. A file readable as neither, or one the CSV parser rejects, raises.

**Header detection.**
- Only the first 20 rows are searched, parsed with each profile's delimiter.
- The header is the first row holding all columns of at least one profile. Names are compared trimmed, case ignored. Preamble lines before it are fine.
- A profile's columns are date, description, amount or out and in, account, and `extra_columns`.
- If several profiles match that row, the one naming the most columns wins. A tie raises.
- If a column the chosen profile reads appears twice in the header, raise.
- If no row matches, the error shows the file and each of the first 20 rows with line numbers, so the person can edit `banks.json`.

**Rows after the header.**
- A row with every cell empty is skipped. A short row's missing cells are empty.
- A row whose amount cells are all empty is skipped only if its description equals a `skip_descriptions` entry (case ignored, whitespace collapsed). Otherwise it raises, so a cut-off download or a figure in an unnamed column cannot lower a total.
- Any other unreadable row (bad or empty date, bad amount) raises with file and line number.

**Amounts.**
- Accept: surrounding spaces; a leading `+` or `-`, or surrounding parentheses meaning negative; a currency symbol (`$`, `£`, `€`) before or after the number; plain digits or correctly grouped thousands (groups of exactly three, using the separator that is not the profile's `decimal`); an optional decimal part of 1 or 2 digits.
- Reject everything else. `12,50` under decimal `.` raises.

**Sign.** Never take an absolute value. An empty cell counts as 0 when the other amount cell is filled.

| Layout | `spent` |
|---|---|
| `amount_column`, `negative` | `-v` |
| `amount_column`, `positive` | `v` |
| out/in, `positive` | `out - in` |
| out/in, `negative` | `-out - in` |

So under the default, a Money Out of `-25.00` gives `spent == Decimal('-25.00')`: a reversal, not more spending. Zero rows are returned with `spent` of `0.00` (never negative zero).

**Duplicates.**
- Key: (bank, account, date, spent, description with whitespace collapsed and case ignored). Account is empty without `account_column`.
- The number kept for a key is the **maximum** number of times it occurs in any single file, not the sum.
- If spellings of one key differ only in case, pick one deterministically, independent of file order (e.g. the smallest string).

**Result.** Sorted by (date, bank, description, spent). A header-only file gives no rows. The function writes nothing and prints nothing.

### Edge cases and tests (`tests/test_statements.py`, own temporary profiles and CSVs)
- Both example layouts, fed together, give the expected dates, banks, descriptions, values and signs.
- Out/in signs: Money Out `-25.00` gives `spent` of `-25.00`; with `money_out` negative, a negative out cell gives positive `spent`.
- **AC4 table-driven invariance.** The same known rows as: one file; the same path twice; a renamed copy; two overlapping slices; reversed order. Each equals the one-file result. The rows include a genuine same-day identical repeat purchase, which stays two.
- `StatementError` for: empty folder; missing path; bad row (message has file and line); last row cut to `15/01/2026,TESCO STO` under an out/in day-first profile; a figure only in an unnamed column; `12,50` under decimal `.`; day above 12 under a month-first format; unknown header after a preamble line (header containing `Posted`, which appears in the message); tied profiles; invalid banks file.
- A three-column file and a four-column file (`Balance` in `extra_columns`) each pick the right profile.
- A `skip_descriptions` row is skipped.
- BOM, cp1252, `.CSV` suffix, thousands separator, parentheses, decimal comma profile, blank rows. Header-only gives `[]`.
- `load_transactions([], <shipped banks.json>)` returns `[]` (the shipped file is valid).

Run: `python3 -m unittest tests.test_statements`.

## Part B (second agent)

### Files
`spending/report.py`, `spending/__main__.py`, `rules.csv`, `README.md`, `.gitignore`, `tests/test_report.py`, `tests/test_cli.py`

Build on Part A's interfaces. Do not open or parse statement files here. If you find a loader defect, fix it in `spending/statements.py` with a test and keep the signatures.

### Interfaces
```python
@dataclass(frozen=True)
class Rule:
    keyword: str
    category: str

class RulesError(Exception): ...   # str(e) is ready to show

def load_rules(path: str | Path) -> list[Rule]: ...
def render_report(transactions: list[Transaction], rules: list[Rule]) -> str: ...
def main(argv: list[str] | None = None) -> int: ...   # in spending/__main__.py
```

### Category rules (`rules.csv`)
```
keyword,category
supermarket,Groceries
cafe,Eating out
```
- The `keyword,category` header line is optional. Blank rows are skipped. Cells are trimmed. A keyword containing a comma is quoted as usual in CSV. Encoding as for statements.
- Matching: keyword is a substring of the description, case ignored, whitespace collapsed. The first matching rule in file order wins.
- A row that is not two non-empty cells raises `RulesError` with the line number. An empty keyword must never match everything.
- Category `ignore` (any case) removes the row from totals and from Needs sorting.
- `Total` and `Uncategorized` (any case) are rejected as category names.
- Category names differing only in case are one category, shown with its first spelling.
- A missing rules file means no rules: everything is Uncategorized. An unreadable one is a `RulesError`.
- The starter file has a few harmless examples and no active `ignore` rule.

### Report format
```
2026-01
  Groceries        50.00
  Uncategorized    12.25
  Total            62.25

Needs sorting
  2026-01-09  bank_a  12.25  MYSTERY SHOP

Money in rows not counted: 1
Spending rows ignored by rules: 0 (0.00)
```
- Months are `YYYY-MM`, oldest first. A month appears if it has any transaction, even with Total `0.00`.
- Per month: categories with spending that month, sorted by name ignoring case; then `Uncategorized` (always shown, even `0.00`); then `Total`.
- Only rows with `spent` above zero and not ignored are spending. Money in is never subtracted. Rules do not change the money-in count.
- `Total` always equals the sum of the category lines above it, including `Uncategorized`.
- Needs sorting lists every Uncategorized spending row of all months: date, bank, amount, description, ordered by (date, bank, description, amount). Identical purchases appear once each. The section is omitted when empty.
- The two closing lines always appear.
- Amounts have 2 decimals, no currency symbol, no thousands separator. Column spacing is free.
- An empty transaction list gives a message that no transactions were found, with no month blocks.
- Non-printable characters from a statement are replaced before printing, and printing must not fail on a character the terminal cannot show.

### Command line
- `python3 -m spending [PATH ...]`. Paths are files or folders; the default is `statements`.
- `banks.json`, `rules.csv` and `statements/` are resolved against the current directory.
- With no path arguments, before loading anything, check that `statements/` exists and holds a CSV (same folder rule as Part A). If not, print a message saying to put the bank downloads in `statements/` and exit non-zero. Print no report.
- Success: report on stdout, exit 0.
- `StatementError` or `RulesError`: `error: <message>` on stderr, nothing of the report on stdout, exit 1. No traceback.
- Nothing is saved between runs. No file is written by the program's own logic.

### README and `.gitignore`
- `.gitignore` excludes `statements/`.
- README covers: where to put downloads and how to run; what counts as spending (money in is not subtracted); adding rules, including `ignore` for own-account transfers and card payments, which are otherwise counted as spending; editing `banks.json` for a real bank, explaining every field; checking `date_format` and `money_out` first, since a wrong value can go unnoticed; `skip_descriptions` for balance lines; the duplicate rule and its limits (identical purchases only in separate files merge; a rewritten description counts twice); one currency assumed.

### Edge cases and tests
`tests/test_report.py` (builds `Transaction` values directly):
- Two months in order with exact per-category and Total values.
- Exact Decimal addition (0.10 + 0.20 = 0.30).
- Total includes Uncategorized.
- First matching rule wins, case ignored.
- `ignore` rows left out and counted in the closing line.
- Money in not subtracted and counted; a month with only money in shows Total `0.00`.
- Empty list prints a message.
- Invalid rule rows and reserved names raise `RulesError`.

`tests/test_cli.py` (temporary directory as working directory, own `banks.json`, `rules.csv` and statements; run the module in a subprocess with the repository root on the import path):
- Both banks' files in one run give exact category and Total values for two months.
- Adding a copy of one statement gives byte-identical output; a second run also gives identical output, and the statement files are unchanged.
- A 25.00 purchase and its `-25.00` Money Out reversal total `25.00`, not `50.00`.
- An unsorted purchase is listed under Needs sorting and leaves it after its rule is added.
- `StatementError` goes to stderr, non-zero exit, no totals.
- A missing rules file means all Uncategorized.
- No arguments with `statements/` absent, then empty: the message names `statements/`, no traceback, non-zero exit.

Run: `python3 -m unittest tests.test_report tests.test_cli` (add `tests.test_statements` if you changed the loader).

## Acceptance-criteria mapping
- AC1: Part A parses both layouts (signed amount; money out/in columns) with profile detection; Part B's end-to-end test feeds both at once.
- AC2: Part B prints each month's category totals and overall Total; tests check exact values for two months.
- AC3: Part B lists every unmatched purchase under Needs sorting; a test shows it leaving after a rule is added.
- AC4: Part A's maximum-count duplicate rule and invariance table; Part B's end-to-end run with a copied statement.

## Documentation sources
- None: research was disabled and supplied no documentation sources.

## Out of scope for this phase
- Graphical or web interface, charts, exports to other formats.
- Database, import history or any saved state.
- Connecting to banks, downloading statements, or any network use.
- Non-CSV statement formats (PDF, OFX, QIF, spreadsheets).
- Currency conversion, budgets, subtracting refunds from categories, automatic transfer matching, machine-learned categorisation.
- An interactive sorting prompt (sorting is done by editing `rules.csv`).

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [defaulted] P1 tie: chose D1 (split at one list of normalised transactions), because its single signed record keeps all bank knowledge in Part A and lets Part B show the source bank.
- [defaulted] P2 tie: chose D1 (`load_transactions` returning signed `spent`), because it matches the chosen split and handles account columns, preamble lines and nested column sets.
- [defaulted] P3 tie: chose D1 (temporary-folder tests with an AC4 invariance table), because it tests D1's interfaces and does not depend on the person's editable files.
- [risky] The request names neither bank nor its columns, so `banks.json` ships two invented example layouts; for real banks the person will likely have to edit column names, date format and sign.
- [risky] A wrong `date_format` (dd/mm read as mm/dd) parses silently for days up to 12, and a wrong `money_out` shows purchases as money in; the README says to check both first.
- [risky] Duplicates: identical rows (bank, account, date, amount, description) are counted as often as in the single file with the most of them, so two real identical purchases that only appear in separate files (e.g. two accounts with no account column) count once.
- [risky] If a bank rewrites a description or date between two overlapping downloads (e.g. pending to posted), that purchase is counted twice.
- [risky] Only money out is spending: salary, refunds and reversals are not subtracted, and the report states how many money-in rows were left out.
- [risky] Transfers between own accounts and card payments are counted as spending (as Uncategorized) until the person gives them a rule with category `ignore`.
- [risky] All amounts are in one currency; no conversion or currency check is done, so mixed currencies would be added together.
- [safe] `statements/` is git-ignored so bank data is not committed, and the program sends nothing over the network.
- [safe] Nothing is stored between runs; the report covers only the files present or named on that run.
- [defaulted] An unknown header or unreadable row stops the whole run with the file and line, rather than skipping it and showing totals that are too low.
- [defaulted] A command-line program in Python 3.10 or later, standard library only, printing plain text, run from the repository root as `python3 -m spending`.
- [defaulted] Sorting means adding a `keyword,category` line to `rules.csv` (case-insensitive substring of the description, first match wins) and running again.
- [defaulted] A month is listed if it has any transaction, even if its Total is 0.00; zero-amount rows add nothing.
- [defaulted] The report also states how many rows, and what sum, were left out by `ignore` rules, so an over-broad rule is visible.
- [defaulted] `Total` and `Uncategorized` are reserved category names in `rules.csv`; category names differing only in case are one category.
- [defaulted] Unknown or invalid keys in `banks.json` are an error, so a mistyped setting is not silently ignored.
- [defaulted] Hidden files (name starting with `.`) inside a statements folder are not read.
- [defaulted] was risky (against-the-ask): A repeat is the same bank, date, amount and description across files; the highest count within any single file is kept. Identical real purchases split across files or across two accounts at one bank would be merged.
- [defaulted] was risky (against-the-ask): Duplicates: identical rows (bank, account, date, amount, description) are counted as many times as they appear in the single file that has most of them. Two real identical purchases that only ever appear in separate files, e.g. from two accounts with no account column, count once.
- [defaulted] was risky (against-the-ask): Only money out is spending. Salary and refunds are not subtracted; the report notes how many money-in rows were left out. A rule with category `ignore` removes transfers between own accounts and card payments, which would otherwise be counted as spending.
- [defaulted] was risky (against-the-ask): Spending means money out. Money-in rows, including refunds, are left out and do not reduce a category.
- [defaulted] was risky (against-the-ask): The request names neither bank nor its columns. Two layouts are assumed (signed Amount; separate Debit/Credit) and kept in an editable banks.json; a file matching neither stops with an error instead of being guessed at.
- [defaulted] was risky (against-the-ask): The two banks and their columns are not named, so the program ships two example layouts in `banks.json`, picked by header row. For real banks the person will likely have to edit column names, date format and sign there.
- [defaulted] A command-line program in Python 3 using only the standard library, printing a plain text report.
- [defaulted] A command-line program in Python 3 with only the standard library, printing plain text to the terminal; run from the repository root as `python3 -m spending`.
- [safe] All amounts are in one currency. `statements/` is git-ignored so bank data is not committed, and the program sends nothing over the network.
- [defaulted] Both banks use the same currency; no conversion is done.
- [defaulted] Categories are keyword matches on the description, held in an editable categories.json; the first matching category wins.
- [safe] Nothing is stored between runs and no file is modified; the person passes all the statements they want summarised each time.
- [safe] Nothing is stored between runs. The person keeps all downloads in `statements/` (or names files or folders on the command line); removing a file removes its rows from the report.
- [defaulted] Sorting means editing `rules.csv` (`keyword,category`, case-insensitive substring of the description, first match wins) and running again. A starter file has a few examples; with no matching rules, everything is listed as Uncategorized and still counted in the month's Total.
- [defaulted] Transfers between own accounts and card payments are not spending: the person lists their keywords under the reserved category ignore. Until then they show as Uncategorized.
- [defaulted] The debaters tied on Parts (D1, D2); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Seams (D1, D2); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Tests and risks (D1, D2); the spec writer chose between their proposals.
