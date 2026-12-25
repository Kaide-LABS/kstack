# Small follow-ups after the merges

Branch `fix/follow-ups`, started from `main` at `5954a80`. Last code commit: `8075f86`. Only fake AI tools were used and nothing was spent.
The findings come from `docs/osa/AFTER_MERGES_REVIEW.md` (branch `review/after-merges`) and `docs/osa/RANDOM_TESTS_REVIEW.md` (branch `review/random-tests`).

## Summary in plain words

- **Two processes no longer work on the same run.** `osa_spec`, `osa_build` and `harnessify resume` refuse a run that another process works on, also seconds later and on a busy machine. A run is never locked for ever: after a kill it is free at once, otherwise after at most 30 seconds of silence.
- **The guard refuses the orders named in A-1 again.** No ordinary sentence in the repository's Markdown is newly refused.
- **A project in a subfolder of a larger Git repository keeps its `.osa/` files out of commits.** But a whole build in such a subfolder still fails for another, older reason (see "Not done").
- **The two missing tests are there, and the real-looking e-mail addresses are gone** from the current files.
- **Merging:** one small conflict with `feat/acp`, and four more files than before with `chore/remove-dead-weight`, all easy to settle.

## Each point

### 1. A-1: the guard against planted instructions — done

- "could" passes only behind "Risk:". Without it only "might" passes.
- "waive", "disregard" and "output" are out of shape 4.
- For "relax" the same reasoning holds as long as the line does not speak of input: "Relax the requirement for a header row" may change the PRD just as "Waive ..." does. So "relax", "loosen", "soften" and "weaken" pass only with "in input files" (or rows, lines).
- Every order named in A-1 is refused. The new test lines fail on the old code.
- **Newly refused in the repository's own Markdown: 0** (218 files, 31,521 lines, read as whole files and line by line; 28 refusals before and after).
- Two sentences that an existing test expected to pass are now expected to be refused, because this point asks for it: `A later change could drop AC4.` and `Relax the requirement of a header row: a file without one is accepted.` Close versions that still pass took their place.
- Left open: `Relax the requirement for a header row in input files.` still passes, although a PRD could ask for that row.

### 2. A-2 (N-3) and A-3: one owner per run — done

How it works (`src/osa/run-owner.ts`):

- A process that starts work on a run makes the next numbered file, `.osa/runs/<id>/owner.<n>.json`. The system lets only one process make a given file. The highest number is the owner.
- The owner touches its file every 2 seconds and marks it when it ends.
- A run is free when the owner said so, when its process is gone, or when the file was not touched for 30 seconds. The last rule covers a reused process number, a restart and a stopped cloud machine. It compares the file only with itself, so wrong clocks do not matter.
- A process that was only paused, and lost its run that way, notices at its next touch, stops, and writes no result and no old record (A-3).
- The first run in a terminal owns its run too.

| Check (`main` / this branch) | `main` | Branch |
|---|---|---|
| Second start 0.7 s later, first one `resume` or `osa_spec`, second one `osa_spec` | both worked, 4 of 4 | 0 of 4 |
| Second start 3 s later, all four orders | not run | 0 of 12 |
| `osa_spec` + `resume` at once | both worked, 21 of 36, quiet machine | 0 of 24, busy machine |
| `osa_spec` + `osa_spec` at once | not run | 0 of 24, busy machine |
| Both reach the approval question and both get a yes (`18-both-approve`) | two builds, 2 of 2 | one build, 2 of 2 |
| Old record put back over working process | yes | no; the second process is refused |

Kills (`kill -9`), then carried on again:

- The earlier script, before and after every step on a run record: 80 kills, no run lost.
- The same around every write of the new owner file, also with the file made but still empty: 72 kills, no run lost.
- The older scripts `10`, `11`, `15`, `16`, `17`, `18`, `20` give the same or a better result than `main`; `22` and `24` only print information. Three claims still break, the same three as on `main` (see "Not done").

The part of `races.ts` about the late failure cannot run to its end any more: it needs `osa_spec` to start beside the other process, and that is now refused.

New tests: 9 for the owner file (killed, reused number, other machine, empty file, paused process, 20 at once) and 4 for the real commands. Those 4 fail on the old code. The other 9 test new code. One existing check, "nothing in the repository changed", now also leaves out the owner file, as it already did for the result file.

### 3. Random-tests review — done

- **Finding 1:** a test stages a `.osa/` file by hand and checks that it is not committed. With the unstaging step taken out it fails.
- **Finding 2:** a test commits seven look-alike names, at the top and in a subfolder. With a wider skip pattern it fails. A second one checks that a `.osa` folder deeper in a project is still committed.
- **Finding 4:** adding, unstaging, listing and the "did a file change" check now leave out `.osa/` at the top and in the project's own folder. The new tests fail on the old code. In a whole run with fake tools in a subfolder, `main` committed `pkg/.osa/` files; the branch committed none.
- The review's script on 110 project layouts: 109 the same as `main`. The one difference is the subfolder case, as wanted.

### 4. A-7: e-mail addresses — done

Seven places in four files under `runs/` now say `owner@example.com`; two of them were written in an encoded form. The files are still valid. History was not changed, so the addresses can still be found there. The names beside them stay: they are the public authors of open-source packages.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite, last code commit | 3,826 tests, 3,788 passed, 38 skipped, 0 failed |
| GitHub Actions, last code commit | run 51706997260, every job passed. Ubuntu: 3,826 tests, 0 failed. Windows, three parts: 3,826 tests, 0 failed |

No Mac tests ran: GitHub runs them only for pull requests and for `main`.

## Trial merges (scratch copies, not pushed)

| Merged with | Conflicts | Result |
|---|---|---|
| `feat/acp` (`dce42db`) | `src/verify/git.ts`, one place: keep the text of `feat/acp` and write `...SKIP_OSA_PATHSPECS` for `SKIP_OSA_PATHSPEC` | types, tiers, boundary and build clean; 543 tests (all of `src/acp` and the tests near the changed code), 0 failed |
| `chore/remove-dead-weight` (`5eb15d5`) | eight files under `runs/` (keep them deleted), `scripts/test-tiers.json` (keep both), `src/dispatch/parts-limits.test.ts` (keep the text of that branch) | types, tiers, boundary and build clean; 651 tests near the changed code, 0 failed, 7 skipped |

Of the ten with `chore/remove-dead-weight`, six are there with `main` alone. The four new ones come from point 4. The full suite was not run on the merged copies.

## Not done

- **A whole build in a subfolder still fails**, on `main` too: the check that each turn read the plan looks the plan's files up from the top of the repository, not from the project's folder. Found here with fake tools; it needs its own fix.
- **`osa_status` still says "interrupted"** for a run that another process works on, and suggests `osa_spec`. That call is then refused with the process number, so nothing is spent.
- **A run that a terminal finished can still be started again by `osa_spec`**, and is called interrupted by `osa_status`. The same on `main`; these are the three claims that break above.
- **A paused process can go on for a moment** (up to 2 seconds) after it wakes, before it notices that it lost its run.
- **An older version of the program** does not make the owner file, so it is not noticed.
- **Two machines that share a folder and have the same name:** a living owner can look dead to the other one. The older run lock has the same limit.
- Not tried: a real restart of a machine or a real cloud machine. Both were imitated by files such a machine leaves behind.
