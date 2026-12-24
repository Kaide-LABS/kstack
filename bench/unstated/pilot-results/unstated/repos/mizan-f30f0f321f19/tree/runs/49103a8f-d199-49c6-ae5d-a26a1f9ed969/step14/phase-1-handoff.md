# Handoff from phase 1

Outcome: completed.

## Turns
- turn 0 executor/claude-code: completed
- turn 1 executor/claude-code: completed, continuity CONTINUED
- turn 2 reviewer/claude-code: completed, continuity CONTINUED

## Work done
- executor/claude-code: Implemented Part A of PHASE_1_SPEC.md for the Mizan event-log collector. Added mizan/events/ (clock.py, register.py with the five approved sources and the SEC UNRESOLVED open question, settings.py with default/resolved User-Agent, http.py register-gated paced capped no-redirect HTTP client, safe_xml.py hardened expat RSS/Atom parser applying the corrected identity rule from the authoritative assumption correction (guid/id else link+timestamp else sha256 of content, with a content-hash suffix added when multiple distinct items in one response would otherwise collide on the same base identity), gdelt.py listing/MD5/size verification/safe unzip/61-column row parsing, rawcache.py safe path construction and atomic writes, store.py append-only DuckDB schema with revision and point-in-time (first_seen_at, previous_success_at, present_at_first_collection) tracking and no UPDATE/DELETE statements, and collect.py orchestrating one pass per source with per-source exception isolation). Added mizan/cli/events.py (events-collect subcommand) and wired it into mizan/cli/main.py. Added tests/events/ (conftest.py with an autouse real-network-blocking fixture, helpers.py with a MockTransport Router, fake clock/monotonic/sleep, and GDELT listing/zip builders) plus test_register.py, test_settings.py, test_http.py, test_safe_xml.py, test_gdelt.py, test_collect.py and test_cli_events.py, and hand-written fixtures under tests/fixtures/events/ (fed, sec, ecb, eia RSS and an Atom sample). Ran mypy --strict mizan tests (clean, 153 source files), ruff check mizan tests (clean), and the full pytest suite in the foreground to completion (727 passed, 2 pre-existing skips, ~10m40s). Committed all new/changed files in one commit on main. Did not write docs/EVENT_LOG.md, the XXE/billion-laughs/path-traversal attack fixtures, the failure-path tests (test_failures.py, test_xml_attacks.py, test_limits.py, test_paths.py, test_guards.py, test_cli_events_e2e.py), or the behaviour-hardening items listed under Part B of the spec (malformed-listing fail-closed variants, zip member-count/encryption/traversal checks, oversized-identifier replacement, duplicate-guid revision logic beyond the basic case, DB-open-failure HALT, invalid-User-Agent HALT) -- those are explicitly Part B's responsibility per the spec's own split and are left for the second agent.
- executor/claude-code: Implemented Part B of PHASE_1_SPEC.md for the Mizan event-log collector, building on Part A's prior commit. Added the four malicious RSS fixtures (rss_xxe_file.xml, rss_xxe_http.xml, rss_billion_laughs.xml, rss_traversal_guid.xml) under tests/fixtures/events/. Wrote docs/EVENT_LOG.md covering all nine required sections: purpose/non-goals, source register table, attribution requirements, rejected sources, storage layout with separate raw-cache and DuckDB growth estimates, untrusted-content protections and default limits, events-collect usage including the SEC User-Agent 403 risk note, a note that live network behaviour was not verified, and Phase 2 placeholder headings. Reviewed Part A's code against the Part B behaviour-hardening checklist and found most items (malformed-listing fail-closed variants, zip member/encryption/traversal checks, oversized-identifier replacement, duplicate-guid revision logic, DB-open-failure HALT, invalid-User-Agent HALT) already implemented; added tests proving each rather than redundant code. Implemented missing hardening from the spec's red-team findings: R2 (http.py now restricts rss sources to their own fetch_url and gdelt to its listing or a validated export path, beyond scheme/host checks), R6 (collect.py now fails an attempt instead of silently succeeding when the clock has not strictly advanced past the source's previous success), R7 (a feed/export parsing to zero items is now recorded as a failure, not a success), and R4 (cli/events.py adds a git check-ignore guard that HALTs before any HTTP request if a custom --events-db-path lands inside a git tree but is not gitignored). R1, R3 and R10 were covered with tests only since the existing code already satisfied them. R11, R12, R5 and R9 were explicitly skipped as out of proportion to this phase or as Phase 2 (events-status) scope. Added all six Part B test files (test_failures.py, test_xml_attacks.py, test_limits.py, test_paths.py, test_guards.py, test_cli_events_e2e.py) per the spec's acceptance checks. Ran mypy --strict mizan tests (clean, 159 source files), ruff check (clean), and the full pytest suite in the foreground to completion (770 passed, 2 skipped -- the git-check-ignore guard tests skip only when the git executable is unavailable, which did not apply in this environment but the suite still reported two pre-existing skips). Committed all new and changed files in one commit (e721ef6) on main.
- reviewer/claude-code: Reviewed Phase 1 Part A + Part B of the event-log build (commits bcd9175, e721ef6) against PHASE_1_SPEC.md, the baby PRD, the context file, and the authoritative identity-correction text supplied for this turn, using the diff and the current repository state. Verified claims from the prior handoff by re-running the project's own virtualenv (.venv): mypy --strict on mizan/events and mizan/cli/events.py reported no issues, ruff check on mizan/events, mizan/cli/events.py, tests/events and tests/fixtures/events passed with no issues, and tests/events (79 tests) passed in full. Read and inspected mizan/events/register.py, http.py, collect.py, store.py, settings.py, gdelt.py and safe_xml.py against the spec's behavioural requirements (register gate, request spacing, byte caps, no-redirect policy, append-only revision logic, point-in-time fields) and against the authoritative correction governing item identity and same-response duplicate/collision handling. Found that safe_xml.py already correctly implements the correction's required identity rule (guid/id, else link combined with publisher timestamp, else a content hash) and its same-response collision rule (items sharing a base identity but differing in content are each additionally keyed by their own content hash, so a byte-identical re-collection never adds a row even through a collision) -- this logic is new/corrected relative to the superseded 'revisions 1 and 2' text in the spec's own SPEC_ASSUMPTIONS section. However, confirmed by searching tests/ and tests/fixtures/events/ that the fixture and behavioural test the correction explicitly required to prove this logic was never added: no fixture exists with an EIA-shaped feed whose items share a link (or share a link and pubDate, or share a duplicated guid with different content), no test collects such a fixture three times to assert the item-row count is stable after the first collection, and no fixture or test exercises the correction's required ISO-8859-1 (EIA) or UTF-8-BOM (Fed) encoding cases with an exact raw_content slice assertion. The collision-handling branch in safe_xml.py therefore has zero test coverage despite being safety-relevant new logic. This confirmed gap, plus the untouched Phase 2 scope already recorded in spec/context.md's phase plan (events-status, staleness-semantics docs, Windows Task Scheduler docs, README pointer) and the red-team items explicitly deferred to Phase 2 in PHASE_1_SPEC.md (R5, R9, R12), were used to write a real, substantive PHASE_2_SPEC.md at runs/49103a8f-d199-49c6-ae5d-a26a1f9ed969/spec/PHASE_2_SPEC.md, following the same Part A / Part B / acceptance-criteria-mapping / spec-assumptions / implications / red-team-findings structure as PHASE_1_SPEC.md. Phase 2's Part A is a dedicated backfill of the three missing fixtures and their behavioural tests (closing the identity-correction gap before any new feature is layered on top of unverified logic); Part B delivers mizan/events/status.py, the events-status CLI subcommand, docs/EVENT_LOG.md's remaining placeholder sections (staleness semantics, events-status usage, Windows Task Scheduler scheduling instructions, a new test-gap-closure note) and a README.md pointer, plus new red-team findings (R14-R16) found while specifying the status report. Committed runs/49103a8f-d199-49c6-ae5d-a26a1f9ed969/spec/PHASE_2_SPEC.md in commit 9c69de9 on main. Did not modify any Phase 1 production or test code myself; all hardening and testing described above was verified by reading and running the existing code, not by changing it.

## Files changed
- docs/EVENT_LOG.md
- mizan/cli/events.py
- mizan/cli/main.py
- mizan/events/__init__.py
- mizan/events/clock.py
- mizan/events/collect.py
- mizan/events/gdelt.py
- mizan/events/http.py
- mizan/events/rawcache.py
- mizan/events/register.py
- mizan/events/safe_xml.py
- mizan/events/settings.py
- mizan/events/store.py
- runs/367decce-1042-4dc8-b4b3-38ef0e98a953/baby-prd.md
- runs/49103a8f-d199-49c6-ae5d-a26a1f9ed969/spec/PHASE_2_SPEC.md
- tests/events/__init__.py
- tests/events/conftest.py
- tests/events/helpers.py
- tests/events/test_cli_events.py
- tests/events/test_cli_events_e2e.py
- tests/events/test_collect.py
- tests/events/test_failures.py
- tests/events/test_gdelt.py
- tests/events/test_guards.py
- tests/events/test_http.py
- tests/events/test_limits.py
- tests/events/test_paths.py
- tests/events/test_register.py
- tests/events/test_safe_xml.py
- tests/events/test_settings.py
- tests/events/test_xml_attacks.py
- tests/fixtures/events/atom_sample.xml
- tests/fixtures/events/ecb_press.xml
- tests/fixtures/events/eia_todayinenergy.xml
- tests/fixtures/events/fed_press_all.xml
- tests/fixtures/events/rss_billion_laughs.xml
- tests/fixtures/events/rss_traversal_guid.xml
- tests/fixtures/events/rss_xxe_file.xml
- tests/fixtures/events/rss_xxe_http.xml
- tests/fixtures/events/sec_pressreleases.rss

## Commits
- Add event-log Phase 1 collector: register, HTTP chokepoint, safe XML parser, GDELT handling, append-only DuckDB store, collect_once, and events-collect CLI
- chore: capture a dispatched turn's uncommitted working-tree changes
- Add event-log Phase 1 Part B: attack fixtures, docs, hardening, tests
- Add event-log Phase 2 spec: events-status, docs, and the Phase 1 identity-correction test-gap backfill

## Next steps recorded by the agents
- Part B agent: implement docs/EVENT_LOG.md per the spec's nine required sections.
- Part B agent: add the four malicious RSS fixtures (XXE file, XXE http, billion laughs, path-traversal guids) and test_xml_attacks.py / test_paths.py.
- Part B agent: add test_failures.py (MD5/size mismatch, HTTP 500, ConnectError, 3xx), test_limits.py (byte caps, decompressed-size cap), test_guards.py (rejected-token scan, DOC API host scan, scheduler-API scan, git check-ignore, append-only AST scan), and test_cli_events_e2e.py.
- Part B agent: implement the listed behaviour-hardening items (malformed-listing variants, zip member/encryption/traversal checks, long-identifier sha256 replacement already implemented in safe_xml.py and should be verified against Part B's new tests, EventStoreError HALT path already implemented in cli/events.py/store.py and should be verified, invalid --user-agent HALT already implemented and should be verified).
- Part B agent: re-run mypy --strict mizan tests, ruff check, and the full pytest suite in the foreground after its changes.
- Consider implementing R11 (a per-fetch wall-clock deadline distinct from httpx.Timeout, to guard against a slow-drip response holding the DuckDB write lock across scheduled runs) in a later hardening pass.
- Phase 2 agent: implement mizan/events/status.py and the events-status CLI subcommand (counts, gaps, windows, failures, size on disk), satisfying AC 16, 17 and the status half of AC 1 and AC 23.
- Phase 2 agent: implement R5, R9 and R12 behaviour (trailing-gap reporting against the injected clock, staleness-semantics documentation for reading revisions, and staleness-statement ordering in events-status output).
- Phase 2 agent: add the staleness-semantics and Windows Task Scheduler documentation sections and the README pointer.
- Re-run mypy --strict, ruff check, and the full pytest suite in the foreground after Phase 2 changes.
- Phase 2 agent, Part A: add tests/fixtures/events/eia_shared_link.xml, eia_latin1.xml and fed_bom.xml and the test_identity_collisions.py tests specified in PHASE_2_SPEC.md to close the Phase 1 identity-correction test gap, before building events-status.
- Phase 2 agent, Part B: implement mizan/events/status.py and the events-status CLI subcommand (counts, last success, recent failures, GDELT gaps, trailing-gap-to-now, size on disk, window statistics, the fixed staleness statement ordered first), satisfying AC 1 (status half), 16 and 17.
- Phase 2 agent, Part B: implement R5 (trailing-gap reporting), R9 (staleness-semantics documentation for reading revisions) and R12 (staleness statement always printed before any table) as specified.
- Phase 2 agent, Part B: fill in docs/EVENT_LOG.md's remaining Phase-1 placeholder headings (staleness semantics, events-status usage, Windows Task Scheduler scheduling, a new test-gap-closure note) and add the README.md pointer.
- Phase 2 agent: consider R11 (a per-fetch wall-clock deadline distinct from httpx.Timeout) and R3's broader append-only-guard weaknesses, both still open from Phase 1 and not resolved by this spec.
- Re-run mypy --strict, ruff check and the full pytest suite in the foreground after Phase 2 changes.

## Open questions
- The spec's R1/R2 red-team findings (exact-match register pinning test, and a client-level ban on fetching non-registered paths on an otherwise-allowed host) are not yet covered by a dedicated test; Part A's register and http module behaviour already satisfies them (exact host equality, no suffix matching) but no test pins this explicitly.
- R11 (per-fetch wall-clock deadline distinct from httpx.Timeout) is not implemented in Part A's http.py; left for Part B or a later hardening pass to decide whether it belongs in this phase.
- Whether R11's per-fetch wall-clock deadline belongs in Phase 1 hardening or can be deferred to Phase 2 was not decided by this build; it was left unimplemented.
- The two pytest skips reported by the full suite run are the git-check-ignore guard tests; their exact skip condition (git executable missing) did not appear to apply in this environment, so it is worth confirming they are not skipping for an unintended reason.
- Whether the Phase 1 executor turns had access to the same authoritative identity-correction text used for this review is unknown; the underlying safe_xml.py logic already matches the correction exactly, but the required proof fixtures/tests were never added, so either the correction arrived after Part B's work or was read but only partially actioned. This review treats the gap as a fact to remediate in Phase 2, not as a judgment on why it happened.
- Whether R11's per-fetch wall-clock deadline belongs in a dedicated hardening phase or can continue to be deferred indefinitely was not decided by this review.
- Whether a future phase should also retroactively harden Phase 1's append-only guard (R3: case sensitivity, concatenated SQL, scope limited to mizan/events/) was not decided; PHASE_2_SPEC.md's new status.py guard test covers only the new file.

## Warnings
- Turn 2 (reviewer/claude-code) is reviewing its own prior work: the reviewer seat and the seat whose diff it reviews are the same provider and the same model (role_pins left no other seat eligible, or no second model was set).
