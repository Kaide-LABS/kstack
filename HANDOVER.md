# Handover: repair of `join/four-fixes`, second round

**State: UNFINISHED.** Item 1 is done, item 2 is written, item 3 has NOT been run. No full suite, types, build or online jobs for this work. No report yet.
This branch, `handover/join-2`, holds the work as it was, on top of `join/four-fixes` at `7ec0d59`. Nothing was pushed to `join/four-fixes`.

## 1. The task, as given

> A small repair in KStack, on the branch join/four-fixes, where you are. Its last review: `git show origin/review/join-repair:docs/osa/JOIN_REPAIR_REVIEW.md`.
> The owner has decided the scope: KStack is for ordinary people with ordinary GitHub downloads. `git clone` does not bring the other side's `.git/config` or hooks, so programs planted in `.git` settings of a folder that somebody copied by hand are a stated limit, not a blocker. Blockers 1 and 2 of the review are therefore NOT to be built out. The switches that exist stay. Do only this:
> 1. The red online job (Windows, part 3): `src/osa/run-owner-lost.test.ts`, "`harnessify resume` looks at the owner before it writes anything": asynchronous activity after the test ended, `ENOENT ... utime` in the temp folder. The sign of life of a run's owner still writes after its folder is gone. Look whether this could end the real program with an unhandled error when a run folder is removed; repair it in the product if so, with a test, not only in the test.
> 2. One or two plain sentences in the README or the guide where trust is described: a project downloaded from GitHub is covered; a project folder that was copied with its hidden `.git` folder (a zip from somebody) can hold settings that start programs before the approval; open such folders only from people you trust. Correct the sentence in PLANTED_PROGRAMS_FIXES_2.md that the review found untrue.
> 3. Confirm with a real `git clone` of a made-up project that carries planted `.gitattributes`, `.gitmodules` with odd values and planted files that nothing of it starts before the approval, in chat, terminal and MCP. If something does, that IS a blocker: repair it.
> Nothing else. Full suite, types, build, and green online jobs on Linux and Windows for the last code commit. Fake AI tools and made-up data only; never start claude, codex, opencode or kiro-cli with a real request. Do not touch the branch fix/after-join.
> Report: docs/osa/JOIN_REPAIR_2.md, half a page, plain English. Commit and push it to join/four-fixes last and alone. Work and push only on that branch.
> Every commit message ends with this line:
> Co-Authored-By: Claude Sonnet 5.6 <noreply@anthropic.com>
>
> How this machine works. You run without a person at the keyboard: nobody answers questions, so decide yourself and say in the report what you decided. Several jobs share 4 cores and 15 GB: run a full test suite, or any other heavy command, only as `flock ~/jobs/heavy <command>` so that one runs at a time; small tests run freely. Wait for a long command in the foreground (up to an hour is allowed), or start it with `setsid nohup ... &` and look with a loop that ends as soon as it is done (`until [ -f DONEFILE ]; do sleep 5; done`), never one long fixed sleep; do not end your turn while something you need is still running. There is no `gh`; read online jobs from the public API without a sign-in, at most once every 4 minutes. If a command is refused, do the same step in a simpler form; never look for a way around a rule. Push with git only to the branches your job names; never force, never main, no pull request. Never open the branch labels/v1. Touch nothing outside your own folder, `/tmp` and `~/jobs/heavy`; other people's folders on this machine are not yours. No sign-in value is ever printed, copied or committed, and no personal details go into any file: the repositories are public.

(The pause order added only: write this file, keep the needed /tmp files, commit and push to `handover/join-2`, stop.)

## 2. What is done

**Item 1. The product is safe; the fault was in the test.**
- Every timer that writes into a run folder catches its errors: the owner's beat (`src/osa/run-owner.ts:174`), the lock's beat (`src/util/lock.ts:56`), the cancel watcher (`src/cli/harnessify/control.ts:73`). `release()` catches too. So no product code was changed.
- Cause: the test's own `void utimes(...)` timer had no catch. `t.after` hooks run in the order they were registered, so `planned()` removed the folder before the timer was cleared.
- `src/osa/run-owner-lost.test.ts`: added the `.catch`.
- `src/osa/run-owner.test.ts`: the same `.catch` on the same pattern (3 places; my decision, say so in the report), and a new test: a child process owns a run, the folder is removed, the child must end with exit 0 after more than two beats.

**Item 2. Written.**
- `README.md`: a new paragraph before "**Not covered yet:**" (clone is covered; a copied folder with `.git` is not).
- `docs/osa/PLANTED_PROGRAMS_FIXES_2.md`: point 4 now says submodule hooks are NOT off. I also added two lines under "Later changes" saying that "starts nothing" for a copied `.git` is too strong (review blockers 1 and 2). That line points to `JOIN_REPAIR_2.md`, which **does not exist yet**.
- Check while reading: the README paragraph speaks of `.git` only. The "Not covered yet" paragraph below it (project files of other AI tools, which a clone does bring) must stay.

**Item 3. A script is written, never successfully run.** See section 5.

## 3. Tested, and not

Linux, Node 22.24.0, Git 2.56.1.
- `node --test src/osa/run-owner.test.ts src/osa/run-owner-lost.test.ts`: 22 tests, 22 passed, 0 failed (about 62 s).
- Damage: with `.catch(...)` removed from the beat in `run-owner.ts`, the new test fails (1 of 1). The file was restored.
- Root cause reproduced: `order.test.mjs` (section 5) fails with `unhandledRejection ENOENT ... utime`.

**Not tested:** item 3; full suite; types; build; tiers; boundary; anything on Windows; online jobs; any doc test against the new README text.

## 4. What is left, in order

1. Item 3. Make a PATH without real AI tools (they ARE installed: `/usr/bin/claude`, `/usr/bin/opencode`), then run the script:
```
mkdir -p /tmp/jr2/bin /tmp/jr2/home
for f in /usr/bin/* /bin/*; do n=$(basename "$f"); case "$n" in claude*|codex*|opencode*|kiro*|copilot*|agy*|antigravity*|gemini*) ;; *) [ -e /tmp/jr2/bin/$n ] || ln -s "$f" /tmp/jr2/bin/$n;; esac; done
cd ~/jobs/f-join/keep && flock ~/jobs/heavy env -i PATH=/tmp/jr2/bin HOME=/tmp/jr2/home KS=$HOME/jobs/f-join/repo timeout 900 /usr/bin/node clonecheck.ts
```
   `$HOME` in `KS=` is expanded by your shell before `env -i`. A count of 0 means something only if "reached the approval true" and both controls fire. If something starts, that is a blocker: repair it.
2. Bring the work to the branch (without this file):
```
cd ~/jobs/f-join/repo && git switch join/four-fixes
git checkout handover/join-2 -- README.md docs/osa/PLANTED_PROGRAMS_FIXES_2.md src/osa/run-owner.test.ts src/osa/run-owner-lost.test.ts
```
3. Checks:
```
flock ~/jobs/heavy npm run typecheck
flock ~/jobs/heavy npm run build
node scripts/test-tiers.mjs --check
node src/cli/main.ts doctor --boundary
flock ~/jobs/heavy npm run test:full
```
4. Commit (with the Co-Authored-By line), `git push origin join/four-fixes`.
5. Online jobs (`.github/workflows/ci-tiered.yml`, Ubuntu and Windows), at most once every 4 minutes:
```
curl -s "https://api.github.com/repos/Kaide-LABS/kstack/actions/runs?branch=join/four-fixes&per_page=3"
curl -s "https://api.github.com/repos/Kaide-LABS/kstack/actions/runs/<id>/jobs"
```
6. Write `docs/osa/JOIN_REPAIR_2.md` (half a page), commit it alone, push it last.

## 5. Files outside the repository

Kept in `~/jobs/f-join/keep/`:
- `clonecheck.ts`: item 3. Builds a made-up source with planted `.gitattributes`, odd `.gitmodules`, planted programs, hook folders; clones it (variants `plain`, `recursive`, `settings`; `ONLY=` picks one); drives chat, terminal, MCP with fake tools; prints mark counts and controls.
- `order.test.mjs`: 15 lines showing the hook order fault.

`/tmp/jr2/` held these two plus `bin/` (symlinks, rebuilt by the command above), an empty `home/` and a `node_modules` link (not needed).

The first run of `clonecheck.ts` was killed when the session was shut down. It left no `/tmp/clonecheck-*` folder, so it most likely never started (waiting for the lock). **Treat the script as unproven.** Where I expect trouble:
- `--recurse-submodules` may make the clone itself fail on the odd entries. Then clone plainly and run `git submodule update --init real`.
- `git submodule add` may object to the odd `.gitmodules` entries written before it. Then append them after it.
- The `settings` variant may be refused early (project settings are checked). That is a fine result if nothing started, but its doors then do not "reach the approval".

## 6. Found out, not in the code

- No `node_modules` at the start: `flock ~/jobs/heavy npm ci` first. Without it `run-owner-lost.test.ts` fails with "Cannot find package 'zod'", which looks like a real failure.
- `npm ci` plus the 62 s tests took 16 minutes of wall time, probably mostly waiting for the lock.
- The online log of the red run (51775728964) needs a sign-in; the annotations only say "exit code 1". The test name comes from the task, not from the log.
- `~/.gitconfig` does not exist and git-lfs is not installed here.
- `folder-claim.test.ts` has a similar timer but clears it in `finally`, so it is safe.
- The review's drivers are a good model: `git show origin/review/join-repair:review/join-repair/real-runs.ts`.
- The older report's "still open" point 5 (KStack's own project settings) is closed since, by the header of `PLANTED_PROGRAMS_FIXES_1.md`; not re-checked.
