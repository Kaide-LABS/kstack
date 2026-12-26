# Two builders, step 1: built (2026-12-26)

Branch `feat/two-builders-step1`, code commit `de177a9` (`main` at `ebdd51a`, `feat/better-cut` with its finished repair, code `dd3b887`). Online run 51962607990 on that commit is **green** on Ubuntu and Windows; no Mac runs on a branch. Off by default; with it off, prompts, records and calls stay byte for byte the same (`parallel-off-baseline.test.ts`).

**Switch it on:** (1) `npm run build`; (2) `node evals/sw5/gate.ts --real --yes-spend --install-gate`, once per version of KStack (about 7 minutes, $0.18 on Haiku); (3) `"build": { "parallel": { "enabled": true } }` in `osa.config.json` or `~/.osa/config.json`. One AI tool is enough. If the project needs installed packages, also set `build.parallel.installCommand`.

**At once:** two halves of a full phase that share no file and load nothing of each other; a few tests may wait for the joining. **One after the other, with the reason in one sentence:** light runs, no sound cut, no approved test command that really starts, a pool with one place, a token limit, submodules.

**How each item was shown** (fake builders, real git, on one provider; 24 deliberate breaks of the code, each caught by a test)
1. *One provider:* both builders overlap by KStack's clock, the swarms stay off, a pool with one place is kept. A refused second session waits, the person is told, nothing fails.
2. *`After joining:`:* told to planner and builder; unsafe and unknown paths are refused; no working test command: one after the other.
3. *Repair:* a planted fault, a deleted and a switched-off test all reach the reviewer in a list made from git; expected files are marked.
4. *Carrying on:* the whole process killed in each half, after joining, during the repair, after it and in the review: each carried on. A person's commit, edit or branch on the join: nothing moves, and it says why.
5. *Safety check:* new case `fixtures/meeting`; the first join must be red, one repair must make it green, the waiting test must survive.

Full suite in four parts side by side: 4329 tests, 2 failed (a document, and a chat test that expected the old way out). Both are repaired and pass; the whole suite was not repeated here. Types pass.

**Paid check: PASS at the first and only attempt, $0.184 of $1** (`claude-haiku-5-5`, one provider, no pool; my sum from the session records at list prices). KStack's clock, UTC:

| Build | Builder A | Builder B | Whole build |
|---|---|---|---|
| 1 | 15:08:54.0 to 15:09:18.9 | 15:08:54.0 to 15:09:09.7 | 90.6 s |
| 2 | 15:10:24.3 to 15:10:43.4 | 15:10:24.4 to 15:10:42.7 | 73.4 s |
| 3 | 15:11:37.8 to 15:11:53.0 | 15:11:37.8 to 15:11:57.8 | 78.5 s |
| 4 waiting test, red join | 15:12:56.3 to 15:13:09.4 | 15:12:56.3 to 15:13:15.9 | 107.8 s |
| 5 killed, carried on | 15:14:44.3 to :52.2, :52.7 to 15:15:03.2 | 15:14:44.3 to :52.0, :52.8 to 15:15:01.6 | 82.3 s |

In build 4 builder B wrote the waiting test and did not run it. The repair named the red test, quoted the plan, changed only `src/index.ts` and no test. **The real planner was not tested:** the check's plan is fixed, `After joining:` line included.

**Where the plan was wrong**
- "Carrying on exists per half": not after a hard kill once a builder had committed; the person had to move commits first. Now git's log proves whose they are.
- A half stopped by a usage limit was recorded as failed and could not go on. Now it is stopped.
- `run-loop.ts` needed no change for item 4: each new review attempt has its own id.
- The plan refuses only cuts with waiting tests when no test command works. The order for this step says every cut, so every cut is refused.

**Not solved:** whether real planners write the line well; any real saving of time; a commit by the reviewer on the join still stops the build; a changed test with an unusual name is listed by name only; an AI tool that hides KStack's mark counts as a person (it stops, nothing is lost); no install command is suggested (plan, section 4, not one of the five items).

**Conflicts to expect** (tried with `git merge-tree`): `fix/first-real-run`: `parallel-phase.ts`, `pipeline.ts`, `acp/session.ts`, `spec-discussion.ts`; it makes "could not start" and "no tests" results of their own, so check that a waiting test still leads to the repair. `fix/costly-surprises`: `pipeline.ts` (keep both sides), `spec.ts`. `feat/task-grade`: `DEFAULT_CHANGES.md` (keep both), `acp/session.ts`.
