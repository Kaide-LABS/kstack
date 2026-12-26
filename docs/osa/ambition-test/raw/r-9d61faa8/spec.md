# Phase 1 spec: Durations from text

## Goal
A small dependency-free Python library that reads duration text into seconds and writes seconds back as duration text.

## Scope
`durations.py`, `test_durations.py` and `README.md`, all at the repository root.

Parts are not independent.
Reason: Reading and writing are inverses over one unit table and AC3 needs both, in about 50 lines.

Build Part A first and Part B after it. There is no cross-part contract: Part A builds both directions.

## Part A (first agent)

### Files
- `durations.py`: the whole library.
- `test_durations.py`: the whole test suite.

### Interfaces
All in `durations.py`:

```python
class DurationError(ValueError): ...

def parse_duration(text: str) -> int: ...

def format_duration(seconds: int) -> str: ...
```

One ordered unit table, largest first (d=86400, h=3600, m=60, s=1), is used by both functions.

### Reading: `parse_duration`
**Whitespace.** One constant `WS = " \t\n\r\f\v"` (exactly what `\s` matches under `re.ASCII`) is the only whitespace accepted anywhere. Never call `strip` or `rstrip` without `WS`.

**Empty text.** Text with `text.strip(WS) == ""` is empty and is an error.

**Scanning.**
- Scan left to right with the pattern `\s*([0-9]+)([a-z]*)`, compiled with `re.ASCII | re.IGNORECASE`.
- Each step matches one pair, anchored at the current position. Never skip over unmatched text.
- Scanning ends at `len(text.rstrip(WS))`.
- The result is the sum of each number times its unit's size.

**Accepted form.**
- Units are d, h, m, s in either case, each at most once, largest first. Any may be left out.
- Spaces between pairs are optional. Leading and trailing `WS` is allowed.
- Values are not capped: "90m" is 5400.

**Errors.** Every failure on a `str` raises `DurationError`, and nothing else.
- Message: `cannot read duration {text!r}: {reason} at {piece!r}`
- `piece` is the first run of non-`WS` characters from where the failing step began: the match of `\S+` (compiled with `re.ASCII`), searched from that position. For "1d 2h 3x 4s 5m" it is `3x`.
- Empty text has no piece. Its message is `cannot read duration {text!r}: empty text`.

| Reason | When |
|---|---|
| `expected a number` | No pair matches at this step |
| `unexpected character` | Digits with no letters, followed by something other than `WS`, a digit or the end |
| `missing unit` | Digits with no letters, otherwise |
| `unknown unit` | The letters are not exactly one of d, h, m, s (either case) |
| `repeated unit` | The unit was already used |
| `unit out of order` | The unit is larger than the one before it |
| `number too large` | `int()` raises `ValueError` because the number is past the digit limit |

Check in this order: pair match, missing letters, unknown unit, repeated unit, order, number conversion. So "1h 1h" reports `repeated unit`.

Input that is not a `str` raises `TypeError`.

### Writing: `format_duration`
- Divide down the same unit table, skip zero parts, and join the parts with one space. 5400 gives "1h 30m".
- 0 gives "0s". Days are the largest unit.
- A negative int raises `ValueError`.
- A float or a bool raises `TypeError`, as does any other non-int. `bool` needs its own check, because it is a subclass of `int`.
- A number whose day count is past Python's digit limit raises `ValueError`. Let the conversion error propagate.

### Invariants
- `parse_duration(format_duration(n)) == n` for each non-negative int `n` that Python can print.
- No bad text returns a number.
- Every error for non-empty text names the failing piece.

### Tests (`test_durations.py`)
Use standard `unittest`, with one test group per criterion. The tests import only the standard library and `durations`. AC1 and AC2 are tables run with `subTest`.

**AC1 (literal expected values).**

| Text | Seconds |
|---|---|
| `'1h 30m'` | 5400 |
| `'1d 2h 3m 4s'` | 93784 |
| `'1H30M'` | 5400 |
| `'90m'` | 5400 |
| `'  2d  '` | 172800 |
| `'0s'` | 0 |

**AC2.** Each case must raise `DurationError`, and the test must also assert a fragment of the message. Asserting only that an error is raised is not enough. Inputs are written as Python string literals.

| Input | Fragment to assert |
|---|---|
| `''` | `empty text` |
| `'   '` | `empty text` |
| `'abc'` | `expected a number` |
| `'90'` | `missing unit` |
| `'1.5h'` | `unexpected character` |
| `'-1h'` | `expected a number` |
| `'1 h'` | `missing unit` |
| `'1w'` | `unknown unit` |
| `'1h junk'` | `expected a number at 'junk'` |
| `'1h 1h'` | `repeated unit` |
| `'30m 1h'` | `unit out of order` |
| `'1h,30m'` | `expected a number` |
| `'\u0661h'` (Arabic-Indic digit) | `expected a number` |
| `'1\u017f'` | `unexpected character` |
| `'9' * 5000 + 's'` | `number too large` |
| `'1h\x1c'` | `expected a number` |
| `'1h\xa0'` | `expected a number` |
| `'\x1c1h'` | `expected a number` |
| `'1d 2h 3x'` | `at '3x'` |
| `'1d 2h 3x 4s 5m'` | `at '3x'` |

Also assert that `parse_duration` raises `TypeError` for a non-str. The `number too large` case relies on Python's default digit limit.

**AC3.**
- Round trip every integer in `range(200_000)`, exhaustively rather than sampled, plus `10**18`.
- Literal writer outputs: 0 gives `'0s'`, 5400 gives `'1h 30m'`, 86400 gives `'1d'`, 3601 gives `'1h 1s'`.
- A negative int raises `ValueError`. A float and `True` raise `TypeError`.

**AC4.** Read `durations.py` with `ast`. Assert that the top-level name of every import is in `sys.stdlib_module_names`. A relative import fails the test.

### Done when
`python -m unittest -v test_durations` passes and both files are committed.

## Part B (second agent)

Start from Part A's commits.

### Deliverable 1: check against the criteria
- Run Part A's tests.
- Compare `durations.py` and `test_durations.py` with AC1 to AC4 and with every rule, table row and invariant in Part A.
- Fix real gaps in those two files only.
- Do not add features or loosen the grammar. Never remove or weaken an assertion that matches this spec.

### Deliverable 2: `README.md`
This is required, and gives Part B its own commit even if the check finds no gap. Keep it short and cover:
- The required Python version, and `import durations` from the repository root.
- Both functions and `DurationError`.
- The accepted grammar: units, either case, order, no repeats, optional spaces between pairs, none between a number and its unit.
- What is rejected: empty text, bare numbers, decimals, signs, unit words, weeks.
- The written form: zero parts omitted, `'0s'` for zero, days as the largest unit, and "90m" coming back as "1h 30m".
- Which calls raise `DurationError`, `ValueError` and `TypeError`.
- Interactive-session (`>>>`) examples of a successful read, a successful write and one error with its real message.

### Tests
- Part B has no test list of its own. Add a case to `test_durations.py` only where one of AC1 to AC4 is left unproved.
- Check the README examples with `python -m doctest README.md`. Leave a blank line after each example's output, before the closing code fence, so that doctest does not read the fence as output.

## Acceptance-criteria mapping
- AC1: `parse_duration` with the unit table (Part A), proved by the AC1 literal cases.
- AC2: `DurationError` with a reason and the failing piece (Part A), proved by the AC2 table.
- AC3: `format_duration` and `parse_duration` sharing one table (Part A), proved by the exhaustive round trip.
- AC4: standard library imports only (Part A), proved by the `ast` import check.

## Documentation sources
- None. Research was disabled, so there is no URL to cite.

## Out of scope for this phase
- Weeks, months, years and units smaller than a second.
- Unit words, decimals, signed or negative durations.
- `timedelta` conversion, localisation and configurable output formats.
- A command line, packaging files or a package directory.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [defaulted] The library is written in Python 3.10.7 or newer and tested with `unittest`, because the request names no language. That version has both the integer digit limit and `sys.stdlib_module_names`.
- [defaulted] The library is one module, `durations.py`, at the repository root, exposing `parse_duration`, `format_duration` and `DurationError`, with no packaging files or command line.
- [defaulted] Accepted text is whole numbers with the units d, h, m, s in either case. Spaces between number-unit pairs are optional, and none is allowed between a number and its unit.
- [defaulted] Unit words such as "hour", weeks, decimals and signs are errors.
- [defaulted] Each unit appears at most once, largest first, so "1h 1h" and "30m 1h" are errors rather than sums.
- [defaulted] A value may exceed the next unit up: "90m" reads as 5400 and is written back as "1h 30m". The round trip preserves the number, not the original text.
- [safe] Empty or blank text and a bare number such as "90" are errors, never 0 or assumed seconds.
- [defaulted] Written text omits zero parts, separates parts with one space, uses days as the largest unit, and writes zero as "0s".
- [safe] Durations are non-negative whole seconds. The writer rejects negative numbers, floats and booleans instead of rounding them, and the reader rejects non-text input with `TypeError`.
- [safe] Only ASCII digits and the six ASCII whitespace characters are accepted.
- [safe] Numbers past Python's integer digit limit are refused with an error in both directions.
- [safe] The second agent adds a short `README.md` with usage examples, so that it has a deliverable of its own, although the design discussion proposed no README.
- [defaulted] Accepted text is whole numbers with the units d, h, m, s in either case, optional spaces between pairs and none between a number and its unit. Words such as 'hour', weeks, decimals and signs are errors.
- [safe] Durations are non-negative whole seconds. The writer rejects negative numbers, floats and booleans instead of rounding them; the reader rejects non-text input with TypeError.
- [defaulted] Each unit appears at most once, largest first. '1h 1h' and '30m 1h' are errors, not sums, because a repeat is likely a typo. Loosening this later breaks no caller.
- [safe] Phase 1 ships the two files only, with no CLI or packaging, because the request asks for a small library.
- [defaulted] Seconds are non-negative whole numbers. Negative numbers raise DurationError; floats and bools raise TypeError.
- [defaulted] The language is Python 3 (standard library only, tests with unittest); the request names none and the repository holds no source.
- [defaulted] The library is Python 3.10 or newer, one module with no packaging files. The request names no language; Python integers keep large values exact for the round trip.
- [defaulted] Units are only the lowercase letters d, h, m, s. No words such as 'hour', no weeks, no decimals, no signs.
- [defaulted] Units must appear in the order d, h, m, s, each at most once; spaces between pieces are optional; values are not capped, so '90m' is valid.
- [safe] Zero is written as '0s', and empty text is an error, not zero.
