# Phase 6: B4a, worktree safety and the parallel-parts design go/no-go

## Goal
Lay the safe foundation for parallel parts and decide, in writing, whether parts can keep exact-turn resume. Nothing in this phase runs parts in parallel: the sequential build path is the only path that builds code, and it must behave exactly as today.
- A `build.parallel` config section exists, off by default, with a part limit of 2 (AC28).
- OSA can create a part worktree under a short, recorded root outside the main tree, from a recorded commit, with no shared writable `node_modules`, and can refuse repositories with submodules.
- Worktree cleanup never deletes recursively through a junction or symlink, proved by a sentinel test (AC32). Every worktree OSA creates is recorded before it exists, so a crash can never leave one unrecorded.
- `docs/osa/PARALLEL_PARTS.md` compares git worktrees with per-part clones, chooses the integration method (merge or cherry-pick) from the official git docs, defines failure handling, and gives a go or no-go on per-part exact-turn resume (AC33). If it says no-go, Phase 7 only hardens the sequential fallback.
- The Phase 5 review findings are fixed (carry-overs below): a light run's risky-area stop can actually be carried on, an acknowledgement covers only the paths the person saw, and the remaining Phase 5 tests are added.

## Scope
- `src/domain/osa-config.ts`: a new optional `build` section.
- New `src/verify/worktree.ts`: create, list, and junction-safe remove of part worktrees, all git calls through `runProcess` (`src/util/exec.ts`), argument arrays only.
- New `src/osa/worktree-registry.ts` (or under `src/dispatch/`, matching where the ledger code lives): the durable worktree registry.
- `src/util/paths.ts`: path builders for the registry and the default worktree root.
- `docs/osa/PARALLEL_PARTS.md` (new), `docs/osa/DEFAULT_CHANGES.md` (Phase 6), README, `docs/osa/MEASURING.md` (only if a field is added).
- Phase 5 carry-overs: `src/osa/pipeline.ts`, `src/osa/process-level.ts`, `src/osa/light-risk-check.ts`, `src/mcp/tools/osa.ts`, research result handling.

Must not change: the sequential build (slot plan, retries, continuity, attestation, hashing, stall monitor, exact-turn resume, suite gate, spec mapping check, light/full behaviour except the carry-over fixes), the locked PRD format, and existing test assertions. A config with no `build` section parses and behaves exactly as today. No new runtime dependency.

## Interfaces and contracts (shared by both parts)

**Config.** All optional, defaults shown:
```
build: {
  parallel: {
    enabled: false,          // AC28: off by default
    maxParts: 2,             // integer 1..2 in this version (AC28: default limit 2)
    worktreeRoot?: string,   // absolute path; absent = the default root below
    installCommand?: string[] // argv; absent = parts never install anything (no node_modules)
  }
}
```
In this phase `enabled: true` changes nothing about how a phase is built: the pipeline records one warning ("Parallel parts are not available in this version; the build runs sequentially.") and builds sequentially. `installCommand` is parsed and validated only; nothing runs it in this phase. It is never taken from model text.

**Default worktree root.** `<os.tmpdir()>/osa-wt/<first 8 hex chars of the OSA run id>`, resolved to a real path. Rules, checked before any worktree is created:
- The root must not be inside the main working tree, and the main tree must not be inside the root (compare real paths, case-insensitively on Windows).
- On Windows a root longer than 60 characters gives a warning naming the length (Windows path limits); it is not refused.
- The resolved root is recorded in the registry before first use, and a later process uses the recorded root, never a recomputed one.

**Worktree registry.** `.osa/runs/<osa-run-id>/worktrees.json`, written with `writeDurably`, zod-validated, never overwritten when it exists but does not parse (the operation stops with an error naming the file):
```
{ schema_version: 1, run_id, root: string,
  entries: { part: string; path: string; branch: string; base_sha: string;
             state: "intended" | "created" | "removing" | "removed" | "kept";
             reason: string | null; updated_at: string }[] }
```
- An entry is written in state `intended` before `git worktree add` runs, then `created` after it succeeds. A crash between the two leaves an `intended` entry, so every worktree that can exist is recorded.
- Removal writes `removing` first and `removed` only after the directory is gone and git no longer lists it. A worktree that cannot be removed safely (uncommitted changes, unpushed commits not on the phase branch, a removal error) becomes `kept` with a plain reason, and is reported; it is never deleted.
- `reconcileWorktrees(repoDir, runId)` compares the registry with `git worktree list --porcelain` and returns: recorded-and-present, recorded-but-missing, and present-under-the-root-but-unrecorded. It changes nothing; callers report its findings.

**Worktree operations** (`src/verify/worktree.ts`):
```
createPartWorktree(input: { repoDir; root; runId; part; baseSha }): Promise<{ path; branch }>
removePartWorktree(input: { repoDir; path; branch; phaseBranch }): Promise<{ removed: true } | { removed: false; reason: string }>
listWorktrees(repoDir): Promise<{ path; head; branch | null }[]>
repositoryHasSubmodules(repoDir): Promise<boolean>
```
- Create: `git worktree add -b <branch> <path> <baseSha>` with branch `osa/<run8>/part-<part>`. `part` is an OSA-generated identifier matching `^[a-z0-9-]{1,32}$`; any other value is refused before git runs. The path is `<root>/<part>`. An existing path or branch is refused, never reused or overwritten.
- No `node_modules` is created, copied, linked or junctioned into a worktree by OSA.
- Submodules: a `.gitmodules` file at `baseSha`, or any gitlink entry in `git ls-tree -r baseSha`, means the repository is refused for parallel parts with a reason. (The fallback is sequential; nothing is created.)
- Junction-safe remove, in this order:
  1. Refuse (state `kept`) if `git -C <path> status --porcelain` is not empty, or if the part branch has commits not reachable from `phaseBranch`.
  2. Walk the worktree directory with `lstat`, never `stat`, and never descend into an entry that is a symbolic link or a junction. For each such link, remove the link itself only: `unlink` for a file link, `rmdir` for a directory link or junction (both remove only the link on Windows and POSIX). Never call `rm` with `recursive: true` on any path that is or contains a link.
  3. Then `git worktree remove <path>` without `--force`. If git refuses, the entry becomes `kept` with git's reason (first line only); OSA does not retry with `--force` and does not delete the directory itself.
  4. Then `git branch -d <branch>` (not `-D`); a failure leaves the branch and is reported as a warning.
- Every git call uses `runProcess` with an argument array and no shell (boundary rules B10 to B12).

**Errors.** No new exit code in this phase. Refusals in the worktree module are returned values with reasons; only an unreadable registry raises (an existing internal-error path).

**Design note** (`docs/osa/PARALLEL_PARTS.md`), required sections:
1. Worktrees versus per-part clones: setup cost, disk use, shared object store and its locking, behaviour on Windows (long paths, junctions, locked files), cleanup risk, and how each keeps git verification and continuity. A clear choice with reasons (this is the deferred architecture-decision alternative 3).
2. Integration method: merge or cherry-pick onto the phase branch in a fixed part order, chosen from the official `git merge` and `git cherry-pick` documentation; how a conflict is detected (`git merge --no-commit` or the cherry-pick exit status), aborted (`--abort`), and how no work is lost (part branches and worktrees kept and recorded, run stops for the person).
3. Failure handling table with one row each for merge conflict, failed part, stall, cancel, and crash/resume: what OSA records, what it keeps, what it tells the person, how the run carries on. "Restart an unfinished part from its starting commit" must not appear as a fallback.
4. Per-part exact-turn resume: how a per-part ledger (keyed by phase run id and part), per-part continuity, attestation, handoff paths and the stall monitor would work, and what in the current ledger and `turn-resume.ts` must change. Then a single line `Decision: GO` or `Decision: NO-GO`, followed by the reasons. NO-GO is required if any of those guarantees cannot be shown to hold as strongly as for a sequential phase.
5. Declared-versus-actual files and overlap: how parts declare files, how the actual changed files are read (`changedPaths`), and why overlap or out-of-declaration changes block automatic integration (AC30 in Phase 7).
6. What Phase 7 will build if GO, and what it will do if NO-GO (harden the sequential fallback only: config `enabled: true` keeps warning and running sequentially).
Research claims are untrusted; the note cites the official git docs by name and states which research points it does not rely on.

## Part A (first agent)

### Files
- `src/domain/osa-config.ts`: `build.parallel`.
- `src/verify/worktree.ts` (new) with tests; registry module (new) with tests; `src/util/paths.ts` builders.
- `src/osa/pipeline.ts`: the sequential-build warning when `enabled: true`.
- Phase 5 carry-overs 1 to 3.

### Tests (Part A)
Run the tests of the files you change and the modules that import them. OSA runs the full suite before the review.
1. Config: an existing config without `build` parses with `enabled: false` and `maxParts: 2` (AC28); `maxParts: 3`, `0` and a relative `worktreeRoot` are rejected; `installCommand` must be a non-empty argv array.
2. Root: a root inside the repository, and a repository inside the root, are refused; the default root is under the temp directory and contains the run's 8-character prefix; the recorded root is reused by a second call.
3. Create: in a temp git repo, a part worktree is created from a given SHA on branch `osa/<run8>/part-a`, its HEAD equals that SHA, the registry shows `created`, and it has no `node_modules`; a second create with the same part is refused with the first left intact; a bad part identifier is refused before git runs.
4. Crash between intent and creation: with the git call made to fail after the `intended` write, the registry holds the `intended` entry and `reconcileWorktrees` reports it.
5. Sentinel junction (AC32): a worktree containing a directory junction (Windows, `symlink(target, path, "junction")`) or a directory symlink (POSIX) pointing at a sentinel directory outside both trees with a file inside; `removePartWorktree` removes the worktree; the sentinel directory and its file still exist; the registry shows `removed`. A second case nests the link two directories deep. Skip only the symlink variant when the platform refuses to create one, and say so in the test name.
6. Unsafe removal: a worktree with an uncommitted file, and one whose branch has an unintegrated commit, both become `kept` with a reason, and the directory and the commit still exist.
7. Submodules: a repo with a `.gitmodules` at the base SHA is refused and nothing is created.
8. Reconcile: a worktree created under the root by plain git (not through OSA) is reported as unrecorded.
9. Pipeline: `enabled: true` gives exactly one warning and a byte-identical sequential slot plan.

## Part B (second agent)

### Files
- `docs/osa/PARALLEL_PARTS.md` (new), with the decision.
- Phase 5 carry-overs 4 to 7.
- Docs: `DEFAULT_CHANGES.md` Phase 6, README.
- End-to-end checks for this phase.

### Tests (Part B)
1. A docs test (pattern of existing docs/template tests) that `PARALLEL_PARTS.md` exists, has the six section headings, contains exactly one `Decision: GO` or `Decision: NO-GO` line, and that the failure table names merge conflict, failed part, stall, cancel and crash/resume (AC31 design, AC33).
2. The Phase 5 carry-over tests below.
3. Finally: `npm run typecheck`, the full suite once (foreground with a timeout, or in chunks), and `node src/cli/main.ts doctor --boundary`. The adapter tests must pass unchanged (AC36).

### Docs
- `DEFAULT_CHANGES.md` `## Phase 6`, each entry with previous behaviour, new behaviour, justification and opt-out: the `build.parallel` section (off, limit 2, no behaviour change in this version); the worktree registry and default root (used only when parallel parts ship); and each Phase 5 carry-over that changes behaviour (carry-on fields, acknowledgement scope, sources-per-target cut).
- README: a short "Parallel parts" paragraph saying it is off, what the config means, and pointing at `PARALLEL_PARTS.md` and its decision.

## Carried over from the Phase 5 review
1. **A light run's risky-area stop (exit 28) cannot be carried on.** The `plainStop` text and README tell the person to carry on with `--level full` or `--accept-light-risk`, but the CLI has no carry-on command and the MCP `osa_build` input (used for carry-on) has no `level` or `accept_light_risk` field; `launchRunJob` never sets them. Add `level` (only `"full"` is accepted for a build already under way; `"light"` is the existing usage error) and `accept_light_risk` to the `osa_build` input for a carried-on build and pass them through to `OsaCommandOptions` (`acceptLightRiskBy: "mcp"`). On a carry-on, `accept_light_risk` does not require `level: "light"`. Fix the `plainStop` sentence, the CLI help and the README so they name what actually works. Test through `osa_build` with a fake `run`: both fields reach the options; `level: "light"` on a carry-on is refused.
2. **The acknowledgement after a stop is too broad.** The risk-check wrapper in `pipeline.ts` acknowledges any failing check during a resumed build with `acceptLightRisk`, including later phases whose paths the person never saw. Record the stop: when the drive returns `LIGHT_RISK_STOP`, write `risk_stop: { phase, paths, at }` (new optional field) to `process-level.json`. On carry-on with `accept_light_risk`, acknowledge exactly `risk_stop.paths` for `risk_stop.phase`, clear `risk_stop`, and leave every later check strict. Without a recorded `risk_stop`, `accept_light_risk` on carry-on acknowledges nothing and adds a warning. Tests: a later phase with a new risky path stops again with exit 28 after an accepted stop; a carry-on with the flag but no recorded stop warns and acknowledges nothing.
3. **Carry-on to full skips the risk check even when the stop was not a risk stop.** With `--level full` the resumed phase keeps its light slot plan and gets no risk check, so a light phase cut off mid-build would finish unchecked. Skip the check for the resumed phase only when `risk_stop.phase` equals that phase; otherwise run the light risk check on it as before (it still runs light). Test both cases at `runDispatch` or `runDrive` level with the fake provider.
4. **Gate switch not implemented.** Phase 5 asked that the person can switch the level at the approval gate. Add `level` and `accept_light_risk` to the `osa_build` lock decision (the gate): a switch writes the record with `source: "gate"` and keeps `classified`; light over flagged work still needs `accept_light_risk`; research and the spec are not redone, and only the build's slot plan and the risk check follow the new level. The interactive CLI gate stays yes/no; the CLI switches only with `--level` at the start (state this in README). Tests: a switch to full at the gate gives three slots and no risk check; a switch to light on flagged work without acknowledgement is refused and nothing is built.
5. **Sources-per-target cap is only a prompt line.** `maxSourcesPerTarget` is sent to the research agent as an instruction ("Cite at most N sources"), not enforced. Find where a documentation item's sources are collected into its result and cut them deterministically to the first N in order for a light run, recording a warning with the cut count; a full run is unchanged. Test with a fake research reply that cites more than N sources.
6. **Missing Phase 5 pipeline tests.** Add, in the pattern of `src/osa/phase3-e2e.test.ts`: (a) a two-phase light run through `runOsaCommand` with the caps observed and exactly one executor and one reviewer attempt per phase (AC24); (b) a legacy run directory with no `process-level.json`, resumed through the pipeline, runs full with three slots (AC34); (c) the carry-on paths of carry-overs 1 to 3 through `runOsaCommand` with `resumeBuild`.
7. **Record shape note.** `process-level.json` gained `declared_paths` in Phase 5 and gains `risk_stop` here. List both in `DEFAULT_CHANGES.md` and in the record's doc comment; both are optional so older records still parse (test: a Phase 5 record without them parses).

## Acceptance-criteria mapping (this phase)
| AC | Check |
|---|---|
| AC28 | Part A test 1. |
| AC32 | Part A test 5. |
| AC33 | `PARALLEL_PARTS.md` decision; Part B test 1. Built and tested in Phase 7 if GO. |
| AC31 | Design only here (failure table, Part B test 1); tests in Phase 7. |
| AC23 | Carry-overs 1, 2 and 4. |
| AC24 | Carry-overs 5 and 6(a). |
| AC25 | Carry-overs 1 to 3. |
| AC34 | Carry-over 6(b) and 7; a config without `build` parses unchanged. |
| AC35 | `DEFAULT_CHANGES.md` Phase 6. |
| AC36, AC37, AC38 | Adapter tests unchanged; typecheck, full suite and boundary scan; no new dependency. |

Planned for Phase 7: AC29, AC30, AC31 (tests), AC33 (implementation if GO).

## Edge cases
- Temp directory itself inside the repository (unusual `TMP` setting): the default root is refused like any root inside the tree; the person must set `worktreeRoot`.
- Paths with spaces or non-ASCII characters in the root: passed as single argv elements, never joined into a string.
- A junction whose target no longer exists: `lstat` still identifies it as a link and only the link is removed.
- A read-only file inside the worktree: removal fails in git, the entry becomes `kept`, nothing is forced.
- `git worktree list` showing a worktree under the root that the registry marks `removed`: reported by reconcile, not deleted.
- Two OSA processes on the same run: the existing run lock already prevents this; the registry relies on it.
- A light run with `TOTAL_PHASES` 1 that stops at the risk check: carry-over 2's `risk_stop` is still written and the carry-on works the same.

## Out of scope for this phase
- Running parts concurrently, per-part ledgers, integration, the integrated suite run and the combined review (Phase 7, only if GO).
- Running `installCommand`.
- Any change to what a sequential full or light phase does, beyond the carry-over fixes.

## Spec assumptions
- The default root uses the user temp directory rather than a drive root, because creating folders at a drive root may need rights the person does not have; it is short and recorded, and configurable.
- `maxParts` is capped at 2 in this version; raising the cap is a later, measured decision.
- Removal never uses `--force` or recursive deletion: a worktree that cannot be removed cleanly is kept and reported, because losing work is worse than leaving a recorded directory.
- The Phase 5 carry-on fixes belong here because exit 28 must be resolvable for AC25's "asks the person" to mean anything.
