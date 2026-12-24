# Phase 2: event-log status (`mizan events-status`) and documentation

## Goal
Deliver `mizan events-status`: a read-only report of per-source item counts, last successful
fetch, recent failures, GDELT gaps (including the trailing gap to "now"), size on disk, and the
availability-window distribution, always preceded by the fixed staleness statement. Complete
`docs/EVENT_LOG.md`'s staleness-semantics, status-usage, scheduling and README-pointer sections.
Close out the two concrete test-coverage gaps left open by Phase 1's authoritative identity
correction (Part A below), since that correction is still in force and nothing in Phase 1
discharged it.

## Review of Phase 1
Phase 1 (commits `bcd9175`, `e721ef6`) delivered the full collector stack and passes
`mypy --strict mizan tests`, `ruff check`, and `tests/events` (79 passed) when re-run against the
current tree. `mizan/events/safe_xml.py` already implements the authoritative identity
correction delivered to this build: item identity is `guid`/`id` if present, else
`link + "\x00" + timestamp` (not link alone), else `"sha256:" + content_hash`; when two or more
items in one response share a base identity but differ in content, each gets an extra
`#<content_hash>` suffix so a byte-identical re-collection never adds a row, including through
that collision. That is correct and did not need a code fix.

What the correction also required, and what Part B did not add, is the fixture and behavioural
test proving it: a hand-written EIA-shaped fixture with no guid, two different items sharing one
link, a variant pair sharing both link and `pubDate`, and a duplicated guid with different
content, collected at least three times with an assertion that the `event_items` row count does
not change after the first collection. No such fixture exists under `tests/fixtures/events/`, and
no test in `tests/events/` ever constructs two items that collide on base identity — the
`collides` branch in `safe_xml.py` (the `#<content_hash>` suffix logic) is therefore live code
with zero test coverage. The correction's encoding fixtures (an EIA body declared ISO-8859-1 with
non-ASCII bytes, a Fed body starting with a UTF-8 byte order mark, both with an exact-slice
assertion on `raw_content`) are likewise absent. Part A of this phase closes both gaps before any
new Phase 2 feature is built on top of unverified identity logic.

## Scope
In scope:
- Part A: the two missing Phase-1 fixture/test obligations above (no production code change is
  expected; if the new tests reveal a real bug in the `collides` path, fix it there, not by
  weakening the test).
- `mizan/events/status.py`: pure query functions over an `EventStore` opened read-only.
- `mizan/cli/events.py`: add the `events-status` subcommand next to `events-collect`.
- Docs: staleness semantics, `events-status` usage, Windows Task Scheduler instructions
  (documentation only — no script, task or service is created), and a `README.md` pointer.
- All tests listed below.

Not in scope: any change to `events-collect`'s collection behaviour, the register, the HTTP
client, the parsers, or the DuckDB schema (Phase 2 only reads `fetch_attempts` and `event_items`;
it adds no column and no table). No LLM, signal, model, gate or trading change. No scheduled task,
service or daemon is created, installed or started.

Global rules for both agents:
- Do not edit the locked PRD.
- Do not add dependencies.
- Do not edit `.gitignore`.
- Do not touch candle ingestion, the gate, or fiqh parameters.
- Do not restructure Phase 1's public interfaces (`register.py`, `http.py`, `safe_xml.py`,
  `gdelt.py`, `rawcache.py`, `store.py`, `collect.py`); Part A may only add tests and fixtures,
  plus a fix inside `safe_xml.py`'s existing collision logic if a new test finds a real defect
  there.
- No new directory may be named `data`.
- Never run real network requests.
- Never invoke schtasks, the Task Scheduler COM API, or any service installer.
- `mizan/events/status.py` never writes to the database: open `EventStore(..., read_only=True)`.
- Run `mypy --strict mizan tests`, `ruff check`, and the **full** pytest suite in the foreground
  and wait for it (it takes 10 minutes or more). Never background it.
- Finish with at least one real commit.

---

## Part A (first agent): close the Phase 1 identity-correction test gap

### Files

#### `tests/fixtures/events/eia_shared_link.xml`
A hand-written EIA-shaped RSS 2.0 fixture, no `<guid>` anywhere, matching the real EIA shape
(absolute `https://www.eia.gov/todayinenergy/detail.php?id=...` links, since the real feed uses
absolute URLs even though the Phase 1 `eia_todayinenergy.xml` fixture uses a relative one for a
different test). It must contain, inside one `<channel>`:
- Two `<item>`s with different `<title>`/`<description>` that share the exact same `<link>`
  (mirroring the real `detail.php?id=68504` collision) and no `<pubDate>`.
- Two more `<item>`s that share both the same `<link>` and the same `<pubDate>`, but differ in
  `<description>`.
- One pair of `<item>`s with the same `<guid>` (`isPermaLink="false"` style UUID) but different
  `<description>` — a duplicated-guid-with-different-content case, independent of the link-based
  collision above.

#### `tests/fixtures/events/eia_latin1.xml`
An EIA-shaped fixture whose XML declaration states `encoding="ISO-8859-1"` and whose body contains
at least one non-ASCII Latin-1 byte (e.g. an em dash `\x97` or an accented character) inside an
item's `<title>` or `<description>`, not as valid UTF-8.

#### `tests/fixtures/events/fed_bom.xml`
A Fed-shaped fixture whose raw bytes begin with the UTF-8 byte order mark (`\xef\xbb\xbf`)
followed by the XML declaration and at least one item.

### Tests (Part A)
- `tests/events/test_identity_collisions.py`:
  - `parse_feed` on `eia_shared_link.xml` returns one `ParsedItem` per `<item>` in the fixture
    (not fewer — nothing is silently dropped), with **distinct** `item_id`s for every pair that
    shares a base identity, and identical `item_id`s are never produced for two items with
    different `content_hash`.
  - For the two items that are a genuine duplicate (same link, same content) — add exactly one
    such pair to the fixture alongside the colliding ones — `parse_feed` returns both records
    with the **same** `item_id`.
  - Collecting `eia_shared_link.xml` as the EIA feed through `collect_once`, three times in a row
    with `FakeClock` advancing between runs: the `event_items` row count after run 1 equals the
    row count after run 3 (AC 11, re-verified for the collision case specifically); `fetch_attempts`
    grows by one EIA row per run; every row's `item_id` is stable across the three runs (byte-equal
    on re-query, not just equal in count).
  - The duplicated-guid-with-different-content pair produces two distinct `event_items` rows (not
    revisions 1 and 2 of one row — they are different items that happen to share a guid), each
    with `revision == 1`, confirming the authoritative correction's "key each of them additionally
    by its content hash" rule rather than the superseded "revisions 1 and 2" text in Phase 1's own
    `SPEC_ASSUMPTIONS`.
  - `parse_feed` on `eia_latin1.xml` decodes the declared `ISO-8859-1` encoding without raising,
    and the returned `raw_content` byte slice is an exact `bytes` slice of the *original* input
    bytes (not re-encoded, not decoded-then-re-encoded) — assert equality against a hand-computed
    slice of the fixture file's raw bytes read with `"rb"`.
  - `parse_feed` on `fed_bom.xml` succeeds (the BOM is inside Expat's implicit encoding detection,
    not inside any item), and the first item's `raw_content` slice is exact and does not include
    the BOM bytes.
  - If any of the above reveals that `safe_xml.py`'s `collides` branch mis-handles a case (for
    example: order-dependence, where which record keeps the bare `base` identity and which gets
    the `#<hash>` suffix is unstable across runs on the same bytes), fix it in `safe_xml.py` and
    add a regression assertion that the mapping from `(order in document, content_hash)` to
    `item_id` is deterministic — same bytes in, same `item_id`s out, every time.

---

## Part B (second agent): `events-status`

### Files

#### `mizan/events/status.py`
```python
class SourceStatus(MizanBaseModel):
    source_id: str
    item_count: int
    last_success_at: datetime | None          # naive UTC, as stored
    last_success_byte_count: int | None
    recent_failures: tuple[FailureRecord, ...]  # most recent first, capped at `failure_limit`
    gdelt_gaps: tuple[GdeltGap, ...]            # () for non-gdelt sources
    trailing_gap_seconds: float | None          # R5: now - last ingested interval/success; None if never succeeded
    window_seconds: WindowStats | None          # None if the source has zero items

class FailureRecord(MizanBaseModel):
    fetch_id: int
    completed_at: datetime
    http_status: int | None
    error_text: str | None

class GdeltGap(MizanBaseModel):
    missing_from: str   # 14-digit interval, exclusive of the last ingested interval
    missing_to: str     # 14-digit interval, exclusive of the next ingested interval
    missing_count: int  # number of 15-minute intervals strictly between the two ingested ones

class WindowStats(MizanBaseModel):
    min_seconds: float
    median_seconds: float
    max_seconds: float
    present_at_first_collection_count: int   # R12: items never observed live, however small their window
    item_count: int

class EventsStatusReport(MizanBaseModel):
    generated_at: datetime
    sources: tuple[SourceStatus, ...]       # register order
    db_size_bytes: int
    raw_cache_size_bytes: int

def compute_status(
    store: EventStore, settings: EventsSettings, *, clock: Clock = system_clock,
    failure_limit: int = 20,
) -> EventsStatusReport: ...

def format_status(report: EventsStatusReport, *, live_window_threshold_seconds: float | None = None) -> str: ...
```

Behaviour:
- `compute_status` opens no connection itself; it is given an already-open `EventStore`. It issues
  read-only `SELECT`s only — no `INSERT`, `UPDATE`, `DELETE`, `CREATE`, `ALTER` or `DROP` anywhere
  in `status.py` (checked by the same AST-literal guard style as Phase 1's append-only guard).
- `item_count`: `COUNT(*)` over `event_items` for that `source_id` (counts every revision row,
  not distinct items — state so in the docstring).
- `last_success_at` / `last_success_byte_count`: the `fetch_attempts` row with
  `is_source_success` true and the greatest `completed_at` for that source.
- `recent_failures`: the `failure_limit` most recent `fetch_attempts` rows with
  `outcome = 'failure'` for that source, newest first.
- `gdelt_gaps` (gdelt only): derive the sequence of successfully ingested `gdelt_interval` values
  (from `fetch_attempts` where `source_id='gdelt'` and `is_source_success`), parse each as
  `datetime.strptime(interval, "%Y%m%d%H%M%S")`, sort, and emit one `GdeltGap` for every pair of
  **consecutive ingested intervals** whose difference exceeds 15 minutes — this reuses Phase 1's
  existing `Implications` note (`gap = a 15-minute interval missing between two successfully
  ingested intervals`) and needs no new acceptance criterion beyond AC 16.
- `trailing_gap_seconds` (R5, new in this phase): for every source, `clock() − last_success_at`
  in seconds if `last_success_at` is not None, else `None`. For `gdelt` specifically this also
  covers the case AC 16's gap definition misses entirely: a collector that stopped running and
  never ingested again produces zero *internal* gaps, so the trailing distance to "now" is the
  only way such an outage becomes visible. Documented explicitly as distinct from `gdelt_gaps`.
- `window_seconds`: computed only over items with `previous_success_at IS NOT NULL` (items
  `present_at_first_collection` have no defined window — there is nothing before them to measure
  from); `present_at_first_collection_count` is counted separately and always shown, never folded
  into the window statistics, so a source whose first-ever collection dominates the item count
  does not get a misleadingly tight "typical window" figure from items that were never observed
  live at all.
- `format_status` prints the fixed staleness statement **before any per-source table, count line,
  or per-item listing, in every call, regardless of arguments** (R12): a sentence stating that an
  item may be treated as observed live only when its availability window is small, that the
  threshold is always the caller's choice (never defaulted silently), and that items flagged
  `present_at_first_collection` were never observed live regardless of their window. If
  `live_window_threshold_seconds` is given, each source's line additionally reports how many of
  its windowed items fall at or under that threshold; if omitted, no live/not-live count is shown,
  only the raw distribution.
- Nothing in `status.py` makes an HTTP request, imports `httpx`, or imports anything from
  `mizan.events.http`.

#### `mizan/cli/events.py` (extend, do not restructure)
```python
def run_status(
    args: argparse.Namespace, *, clock: Clock | None = None, environ: Mapping[str, str] | None = None,
) -> int
```
- Adds `events-status [--events-db-path PATH] [--failure-limit N] [--live-window-threshold SECONDS]`
  to the same `subparsers` object, via the same `add_subparser` function Phase 1 already defines
  (one function registers both subcommands now, matching `mizan/cli/main.py`'s existing single
  `events_cli.add_subparser(subparsers)` call — no change needed in `main.py`).
- Opens `EventStore(Path(args.events_db_path), read_only=True)`. If the DB file does not exist,
  print `HALT: EventStoreError: no events database at <path>; run events-collect first` and
  return 1, making no attempt to create one (status must never have the side effect of creating
  the store Phase 1's `collect_once` otherwise creates on first write).
- Computes `db_size_bytes` via `Path(args.events_db_path).stat().st_size` and
  `raw_cache_size_bytes` via a recursive walk of `settings.raw_root` summing `stat().st_size` for
  every file (0 if the directory does not exist yet).
- Prints `format_status(report, live_window_threshold_seconds=args.live_window_threshold)` to
  stdout and returns 0. `events-status` has no failure exit condition beyond the DB-missing HALT
  above — it is a read-only report, so a source with zero items or all-failures is still reported,
  not treated as a CLI error.
- Its help text mentions "per-source counts, gaps, failures and disk size; makes no network
  request".

#### `docs/EVENT_LOG.md` additions
Fill in the three Phase-1 placeholder headings (do not rename them) plus a new §10, and extend
§2's register table with nothing (it is unchanged):

9. **Staleness semantics (filled in)**:
   - States the availability-window definition already used in code (`first_seen_at −
     previous_success_at`) and that `events-status` never chooses a liveness threshold for the
     caller.
   - **R9**: states explicitly that each revision's content may be used only together with that
     *same* revision's own `first_seen_at` — joining an earlier revision's `first_seen_at` with a
     later revision's `raw_content` is lookahead — and that items flagged
     `present_at_first_collection` were never observed live, whatever their window turns out to
     be, because there is no prior successful fetch to bound how long they had already existed.
   - Cross-references the identity correction from Phase 1 (§2 of this phase's review above):
     states in one sentence that two different items can share a feed-level identity (same guid,
     or same link and timestamp) and are still stored as distinct items, keyed internally by
     content hash, never as revisions of one item.
   - **events-status (filled in)**: full `--help`-equivalent usage, the staleness statement's
     fixed position (always first), the trailing-gap figure and what it means for a stopped
     collector, and worked example output for one all-green source and one source with a gap.
   - **Scheduling (filled in)**: a worked `schtasks /create /sc minute /mo 15 ...` command line
     (AC 23's docs half) with an **absolute** `--events-db-path`, the trigger's "Start in" /
     working-directory requirement spelled out (S4 from Phase 1's `Implications`: a relative
     default path plus Task Scheduler's default `System32` working directory can silently start a
     second, disconnected history), "run task as soon as possible after a scheduled start is
     missed" for a laptop that is often off, and an explicit statement that this documentation
     does not create, install or start anything.
   10. **Phase-1 test-gap closure note**: one paragraph recording that Part A of this phase added
     the identity-collision and non-UTF-8-encoding fixtures/tests that the authoritative
     correction to Phase 1 required but Phase 1 itself did not add, so a future reader does not
     need to rediscover this from git history.

#### `README.md`
One short pointer, matching the existing style of the two-speed-design line already in the
`## What it does` or `## What is not built` section: that an event log now records world/policy
events point-in-time (`mizan events-collect` / `mizan events-status`), with a link to
`docs/EVENT_LOG.md`, and that it feeds no signal or trade yet.

### Tests (Part B)
- `tests/events/test_status.py`:
  - **AC 17**: build a small fixture history through `collect_once` (one all-success pass, one
    pass with a Fed HTTP 500, one pass with a GDELT MD5 mismatch), then `compute_status`; assert
    per-source `item_count`, `last_success_at`, `recent_failures` (containing the 500 and the MD5
    mismatch rows with their `error_text`), and that `format_status`'s output contains the fixed
    staleness-threshold sentence.
  - **R12**: assert the staleness statement's string position in `format_status`'s output is
    strictly before the first occurrence of any per-source count or table line, for calls both
    with and without `live_window_threshold_seconds`.
  - **AC 16**: a fixture GDELT history ingesting intervals `...T00:00:00`, `...T00:15:00`, then
    skipping to `...T01:00:00` (two missing 15-minute steps) produces exactly one `GdeltGap` with
    `missing_count == 2`.
  - **R5**: a `FakeClock` reading two days after the last successfully ingested GDELT interval
    produces a `trailing_gap_seconds` of approximately `2 * 86400`, distinct from and in addition
    to any `gdelt_gaps` entries (which stay empty here, since there is no second ingested interval
    to form an internal gap against — demonstrating the exact blind spot R5 closes).
  - `window_seconds` excludes `present_at_first_collection` items from min/median/max but still
    reports their count; a source whose only collection pass so far was its first has
    `window_seconds is None` and `present_at_first_collection_count` equal to its `item_count`.
  - `db_size_bytes` and `raw_cache_size_bytes` (through `run_status`, not `compute_status`, since
    sizing is a CLI/filesystem concern) are positive integers after a real `collect_once` pass
    against a `tmp_path` database and raw cache, and `raw_cache_size_bytes` increases after a
    second pass that caches a new feed snapshot.
  - `run_status` against a path with no existing database prints `HALT: EventStoreError:` and
    returns 1, and does not create a file at that path (contrast with `events-collect`, which
    does).
  - An AST or source-text scan of `mizan/events/status.py` finds no `INSERT `, `UPDATE `,
    `DELETE `, `CREATE `, `ALTER ` or `DROP ` SQL-literal substring, and no import of `httpx` or
    `mizan.events.http` (append-only / read-only guard, extending Phase 1's `test_guards.py`
    style).
- `tests/events/test_cli_events_status_e2e.py`:
  - `build_parser().parse_args(["events-status","--help"])` raises `SystemExit(0)` with `usage:`
    in the captured output (AC 1, status half).
  - A full round trip: `run_collect` against a fixture router, then `run_status` against the same
    `--events-db-path`, returns 0 and stdout contains each registered source id at least once.
  - `--live-window-threshold` accepts a float and changes the printed per-source line (presence
    of a live-count phrase) without changing exit code or the staleness statement's position.
- `tests/docs/test_event_log_docs.py` (or extend an existing docs test if one already exists for
  Phase 1 — check before adding a new file): a text-level assertion that `docs/EVENT_LOG.md`
  contains the literal substring `schtasks` together with `/sc minute` and `/mo 15`, built from
  concatenated string fragments in the test (matching Phase 1's `test_guards.py` convention for
  not writing sensitive tokens as a bare literal), and that it does **not** contain `win32com`,
  `Schedule.Service` or `CreateService` (AC 23 docs half, mirroring the Phase 1 code-side guard).
- Finally run `mypy --strict mizan tests`, `ruff check` and the full pytest suite in the
  foreground, waiting for completion (AC 24–26).

---

## Acceptance-criteria mapping
| AC | Part | Concrete check |
|---|---|---|
| 1 | P2-B | `events-status --help` exits 0 with `usage:` |
| 11 | P2-A | `test_identity_collisions.py` triple-collect row-count check, specific to the collision case |
| 16 | P2-B | `test_status.py` GDELT gap fixture |
| 17 | P2-B | `test_status.py` full status-output assertions |
| 23 | P2-B | `test_event_log_docs.py` schtasks text; code-side already closed in Phase 1 |
| 24 | P2 | `mypy --strict mizan tests` clean at the end |
| 25 | P2 | `ruff check` clean |
| 26 | P2 | full pytest in the foreground passes |

## Documentation sources
Reuse Phase 1's list; no new external source is needed for Part B's report logic (it is pure
SQL/arithmetic over Phase 1's own schema). For Part A's encoding fixtures:
- https://docs.python.org/3/library/codecs.html#standard-encodings
- https://www.w3.org/TR/xml/#sec-guessing (BOM / encoding detection background, informational
  only — `xml.parsers.expat` does its own detection; nothing here is implemented by hand)
- https://docs.python.org/3/library/pyexpat.html (already used in Phase 1)

## Out of scope for this phase
- Any change to `events-collect`'s collection, retry, or scheduling behaviour.
- A chosen live/not-live window threshold baked into the code as a default.
- Backfilling missed GDELT intervals (still never done, by design).
- Pruning, compaction, or any `DELETE`/`UPDATE` of stored data.
- Any LLM, signal, model, gate or trading change.
- Creating, installing or starting any scheduled task, service or daemon.
- R6 (clock-regression guard), R7 (zero-item success as failure), R2/R4 (host and path
  restriction) — already implemented and tested in Phase 1; not revisited here except where
  Part A's new tests incidentally exercise them.
- R11 (a wall-clock deadline distinct from `httpx.Timeout` spanning a whole streamed request) —
  still open; left for a future hardening pass, noted again below.
- R3's broader append-only-guard weaknesses (case sensitivity, concatenated SQL, scope limited to
  `mizan/events/`) — `status.py`'s own guard test in this phase covers only `status.py` itself and
  does not retroactively harden Phase 1's existing guard.

## Spec assumptions
- `events-status` is read-only in every sense: it opens the store with `read_only=True`, never
  creates the database file if absent, and never writes a row. A missing database is reported as
  a `HALT`, not silently initialized — initializing it is `events-collect`'s job and doing it from
  `events-status` would let a status check accidentally start a second, empty history.
- `item_count` counts `event_items` rows (every revision), not distinct `(source_id, item_id)`
  pairs; this is simpler, matches "item counts" as used loosely in the PRD, and is documented
  explicitly in `status.py`'s docstring so nobody mistakes it for a distinct-item count later.
- GDELT gap detection and the new trailing-gap figure are two separate numbers, computed two
  different ways (consecutive-interval difference vs. now-minus-last-success), because they catch
  two different failure shapes (a hole in the middle vs. the collector having stopped entirely).
  Neither is allowed to stand in for the other in `format_status`'s output.
- Window statistics are computed only from items that have a `previous_success_at`; this matches
  Phase 1's own `present_at_first_collection` flag rather than introducing a second, divergent rule
  for "has no meaningful window."
- `--live-window-threshold` is always an explicit, optional CLI argument with no default; passing
  nothing prints the raw distribution only, never a silently-thresholded live/not-live count.
- Disk-size reporting walks the filesystem directly (`Path.stat()`), not DuckDB's own
  storage-introspection functions, since the raw cache lives outside the DuckDB file entirely and
  a single combined "size on disk" figure needs both numbers anyway.
- Part A's new fixtures are added under the existing `tests/fixtures/events/` directory and follow
  Phase 1's naming convention (`<source>_<scenario>.xml`); no new fixtures directory is created.

## Implications
Second-order consequences found while writing this spec; this section only adds to the spec, the
locked PRD is unchanged.

I1. Because `item_count` counts every revision row rather than distinct items, a source with many
revisions (for example, if a future feed change makes an agency edit items after publication
unusually often) will show a growing count that does not correspond 1:1 with "how many distinct
announcements exist." `format_status`'s per-source line states this explicitly next to the count
so it is not misread as a distinct-item count. _(report-clarity)_

I2. `raw_cache_size_bytes`, computed by walking the filesystem on every `events-status` call, scales
linearly with the number of files in the raw cache (one file per fetch attempt whose body was
cached, forever, per Phase 1's no-pruning design). On a laptop that has run every 15 minutes for
months this walk is a real, growing cost on every status check, not just on `events-collect`.
Noted here with no action: Phase 2 does not add caching or a maintained running total, since doing
so correctly would require `events-collect` to update a counter transactionally and that is a
schema change explicitly out of scope for this phase. _(performance, noted — no action)_

## Red-team findings
Weaknesses found by an adversarial review of this spec before it is built; this section only adds
to the spec, the locked PRD is unchanged.

R14. A test confirms that `compute_status`'s SQL for `recent_failures` and `last_success_at`
filters by `source_id` using a parameterized query (`WHERE source_id = ?`), not any form of string
interpolation, and that calling `compute_status` with a `source_id` value containing a SQL
metacharacter (for example `o'r'1'='1`) — even though every real caller only ever passes a
registered id from `SOURCE_IDS` — returns an empty, not an error-raising or inflated, result.
_(medium, data-provenance: `status.py` is new code touching the same tables as `store.py`'s
already-parameterized queries. Nothing currently requires its queries to stay parameterized if a
future editor cuts a corner; a report-only module is an easy place for that not to be noticed
immediately, because the failure mode is silently wrong counts rather than a crash.)_

R15. A test exercises `compute_status` against a database that has `fetch_attempts` rows but zero
`event_items` rows for a source (every attempt on that source has failed so far). `SourceStatus`
for that source has `item_count == 0`, `window_seconds is None` (not a crash from an empty-set
median), and `recent_failures` populated. _(medium, correctness: an all-failure source is a
realistic early state — for example the SEC 403 risk documented in Phase 1 §7 — and is exactly the
case a status command exists to surface; it must not be the one input that makes
`compute_status` raise instead of report.)_

R16. The GDELT gap calculation in Part B parses `gdelt_interval` with
`datetime.strptime(interval, "%Y%m%d%H%M%S")` inside `compute_status`. A test confirms this raises
a clear, caught error — reported as a status-level warning in the output, not an unhandled
exception that crashes `events-status` — if a `gdelt_interval` value stored by some future code
path is not exactly 14 digits, since `status.py` must stay correct against the schema as declared
(`VARCHAR`, no format constraint) and not just against what today's `collect.py` happens to write
into it. _(low, robustness)_
