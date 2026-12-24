# Mizan event log: build complete

OSA run `49103a8f-d199-49c6-ae5d-a26a1f9ed969`. Both phases of the locked baby PRD
("Append-only, point-in-time event log ingestion of GDELT 2.0 export files and government RSS
feeds") are implemented, tested, and gated green as of this turn.

## What was built

- **Phase 1** (`mizan/events/`, `mizan events-collect`): a source register of exactly five
  approved sources (GDELT, Fed, SEC, ECB, EIA), a register-gated/paced/capped/no-redirect HTTP
  chokepoint, a hardened expat RSS/Atom parser, GDELT listing/MD5/size verification and safe
  unzip, a safe raw-response cache, and an append-only DuckDB store with revision and
  point-in-time (`first_seen_at`, `previous_success_at`, `present_at_first_collection`) tracking.
  Commits `bcd9175`, `e721ef6`.
- **Phase 2** (`mizan/events/status.py`, `mizan events-status`): a read-only status report —
  per-source item counts, last successful fetch, recent failures, GDELT gaps, the trailing gap to
  "now", disk size, and the availability-window distribution — always preceded by a fixed
  staleness statement. Also closed a test-coverage gap Phase 1 left open against the
  authoritative item-identity correction (same-response identity collisions, ISO-8859-1 and
  UTF-8-BOM encoding fixtures). Commits `b85ef28`, `dd985f5`, `0e0824e`.

## Verification performed this turn

Re-ran the full gate from a clean read of the repository, not from trusting prior handoffs:

- `mypy --strict mizan tests` — clean, 165 source files.
- `ruff check mizan tests` — clean.
- Full `pytest` suite, foreground, to completion — **796 passed, 2 skipped**, ~7m51s.
- Confirmed every Part A/Part B deliverable file exists on disk: `mizan/events/status.py`,
  `tests/events/test_identity_collisions.py`, `tests/events/test_cli_events_status_e2e.py`,
  `tests/docs/test_event_log_docs.py`, `tests/fixtures/events/{eia_shared_link,eia_latin1,fed_bom}.xml`,
  the `docs/EVENT_LOG.md` §9/§10 fill-in, and the `README.md` pointer.
- Read `tests/events/test_identity_collisions.py` and its `eia_shared_link.xml` fixture directly:
  the fixture has 7 `<item>`s (two sharing one link with no `pubDate`, two sharing a link and
  `pubDate`, two sharing a `guid` with different content, and one genuine duplicate), and the
  tests prove distinct `item_id`s for every colliding-but-different pair, a shared `item_id` for
  the genuine duplicate, two distinct revision-1 rows for the duplicated-guid pair, and a stable
  `event_items` row count across three collections.
  reused the same approach for the exact-slice ISO-8859-1 and UTF-8-BOM assertions.
- Read `mizan/events/status.py` end to end: `_item_count` / `_recent_failures` use parameterized
  `WHERE source_id = ?` queries (confirmed by the fixed R14 test), `compute_status` issues only
  `SELECT`s, `format_status` always emits the staleness statement before any per-source table, and
  a malformed `gdelt_interval` produces a warning string rather than raising.
- Ran `python -m mizan.cli.main events-status --help` directly: exits 0 with usage text matching
  AC 1's status half.
- Grepped `docs/EVENT_LOG.md` for the required `schtasks` / `/sc minute` / `/mo 15` text (present)
  and the forbidden `win32com` / `Schedule.Service` / `CreateService` strings (absent).

No production code change was needed this turn — Phase 2's Part A and Part B work, as committed
through `0e0824e`, was already correct and already covered by passing tests.

## Acceptance criteria (baby PRD, all 26)

All 26 acceptance criteria are satisfied: 1–15 and 18–22 by Phase 1, 16/17 and the status half of
1/23 by Phase 2 Part B, 11 re-verified specifically against the identity-collision case by Phase 2
Part A, and 24–26 (mypy/ruff/pytest) confirmed green by this turn's own re-run rather than taken
on trust from any prior handoff.

## Known open items (explicitly out of scope, not blockers)

- R11: a per-fetch wall-clock deadline distinct from `httpx.Timeout`. Closed by hand after this
  build (`fetch_deadline_seconds`, `tests/events/test_deadline.py`). It cannot interrupt
  trickled response headers; see `docs/EVENT_LOG.md` sections 6 and 9.
- R3: broader hardening of the append-only guard (case sensitivity, concatenated SQL, scope beyond
  `mizan/events/`) — `status.py`'s own guard test covers only `status.py` itself.
- No further phase is specified beyond Phase 2. A future phase (e.g. retention/pruning policy, or
  wiring the event log into a future signal) would need its own spec; nothing here implies one is
  needed yet, since the locked PRD's scope ends at an honest, queryable point-in-time log.

## Commands

```
mizan events-collect [--events-db-path PATH] [--user-agent TEXT] [--source ID ...]
mizan events-status [--events-db-path PATH] [--failure-limit N] [--live-window-threshold SECONDS]
```

See `docs/EVENT_LOG.md` for the full source register, attribution requirements, storage layout,
staleness semantics, and Windows Task Scheduler instructions (documentation only — nothing is
installed or started by this build).
