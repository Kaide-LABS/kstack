# Swarm: design for a bigger swarm

Branch `docs/swarm-scale`, written 2026-12-24 against `main` at 729d347. Design and diagnosis only: no product code was changed, no real model and no paid API was called. Everything marked ESTIMATE is arithmetic on assumptions, not a measurement. The scripts behind the measured results are in `docs/osa/swarm-scale/` and can be re-run with `node docs/osa/swarm-scale/<name>.ts`.

## One-page summary, in plain words

**What the owner asked.** How should the swarm grow so that three or more builders help on ordinary requests, where the pieces depend on each other?

**The short answer.** Build dependent work in **waves**: one builder makes the shared piece first; when it is done, the builders that use it start at the same time, each with the real shared piece already in their copy of the repository; if there is an index file over all of them, one builder writes it last. This needs little new code, because the swarm on `main` can already do each step. A throw-away prototype built a five-part job this way using only functions `main` already has (section 2.4).

**Why not the unmerged `feat/interface-split` branch.** It lets all builders start together by writing down a typed promise between them, and each user of the shared piece builds against a stand-in. Its own analysis found that **0 of the 13** real specs that refused to split would have split under its rule: in all 13 the user's tests need the real shared piece, and in 10 the shared piece's builder also creates `package.json`, which no parallel part may touch. Waves remove both obstacles. The branch still merges cleanly into `main` (15 minutes, 4 small conflicts, all tests pass after one recorded file is refreshed), and two pieces of it are worth keeping: the check that finds who imports whom, and the loop check. Do not merge the rest now.

**The six findings.**

1. **"Only 2 or 3 builders at once" is a counting fault, not a swarm fault.** The benchmark reads the start and end times that each builder *model types into its own hand-over note*. The harness never corrects them. With fake builders the real swarm ran 4 at once every time, while the benchmark's count for that same run came out as 1, 2, 3 or 4 depending only on what the fake typed. Nothing in the saved records can show the true number, so the fix is to record two harness clock times per builder turn (section 1.4).
2. **The worktree error seen in CI is a real race, in git itself.** Plain `git worktree add` run several at once failed 8 times in 9,430 tries here on Linux with exactly that message. `main` already retries it (added 2026-12-23); through the product's path it failed 0 times in 9,430 tries. No further work is needed for up to 5 builders.
3. **The step after the builders is already the limit at 2 to 4 builders.** The merge itself takes under a second even for 20 parts. What costs time is the one review and the test run that follow, about 157 s of a 258 s build (ESTIMATE). Ten builders on a request of this size would save about 40 more seconds than four; twenty about 50. **10 to 20 builders is not worth it for ordinary requests.** It starts to pay at around 25 times the work of the benchmark task (roughly 100 minutes of builder work in at least 10 pieces that do not depend on each other).
4. **Combining in tiers does not help on the normal path.** It only helps find a broken join faster, and in the simulation it was slower than a single combine at 10 builders and about level at 20. The useful "tier" already exists: a reviewer per part, working beside the builders. Do not build sub-combiners now.
5. **The 370 s around the build are almost all the plan-writing stage**: 1 call to read the request, 5 calls to write and check the spec, one test run, 1 call for the summary, each a cold start. Little of it can safely overlap; two small overlaps are listed in section 4.
6. **Cost.** Four builders cost about the same tokens as building in sequence (92.9 percent, measured). Each extra builder adds an estimated 4 to 7 percent; a reviewer per part adds an estimated 10 to 15 percent each. One subscription can run at most 4 builders at once today, by a limit in the config.

**What to build first.** The wave build with one shared piece ("foundation first"), in three small steps, each off by default (section 7). Before it is switched on for anyone, fix the benchmark's clock and add two benchmark tasks with pass marks written down now (section 6).

**What I could not find out.** The run files of the 2026-12-24 benchmark are not in the repository, so I cannot say what those builders actually typed, nor split the 370 s by stage. Section 1.4 and section 4 say which files answer both.

---

## 1. Why only 2 or 3 builders at once with 4 seats free

### 1.1 What the benchmark counts

`builders_overlapped` is the larger of two numbers (`bench/lib/measure.ts:203-205`):

- `recordBuildersOverlapped`: executor turns in `measurements.json`. A part's turns are not in that list (`bench/lib/measure.ts:99-102`), so for a swarm run this is 0.
- `maxConcurrent(partSpans(...))`: `started_at` and `completed_at` of each part's hand-over record, copied to `.osa/runs/<run>/parts/<part>/handoff/` (`bench/lib/measure.ts:103-129`).

Those two fields are written by the builder model. The prompt only asks for two ISO strings with `completed_at >= started_at` (`src/dispatch/prompt.ts:54-56`); the schema checks only that order (`src/domain/relay.ts:96-97`, `118`). The harness replaces the run id, the git facts and the hashes of a record, but `src/dispatch/record.ts` and `src/dispatch/turn.ts` never mention these two fields (an earlier note says the same: "copied by the model from the prompt or its clock", `docs/osa/swarm-more-parts.md:177`). A model has no clock unless it runs `date`.

### 1.2 Proof with fake providers

`docs/osa/swarm-scale/sim-builders-at-once.ts` runs the real `runParts` (real scheduler, real worktrees, real run loop and ledger) with 4 parts on one provider with 4 slots, as the benchmark did. Truth is taken with the script's own clock. Then the benchmark's own functions count the same run, for six things a model might type.

| Case | True builders at once | Benchmark's count, by what the "model" typed |
|---|---|---|
| 4 seats, worktrees made together (the pipeline's setting) | **4** | honest: 4; one clock read at the end: 1; start guessed 60 s back: 2; two honest, two guessed: 3; one honest, three guessed: 2; all copy one made-up pair: 4 |
| 4 seats, worktrees made one at a time | **4** | 4, 1, 2, 2, 2, 4 |
| 1 seat (truly one after another) | **1** | 1, 1, 1, 1, 1, **4** |

So the count can be anything from 1 to 4 for a run that truly had 4, and can say 4 for a run that truly had 1. The observed 3, 2, 2 fits builders that typed a late or guessed start. I cannot prove which they did: that needs the hand-over records of those three runs.

### 1.3 The other suspects, ruled out

| Suspect | Finding | Evidence |
|---|---|---|
| Scheduler | Grants up to the pool limit at once; one gate per provider, first in first out | `src/dispatch/scheduler.ts:49-55`, `108-123`; fake processes in flight: 4 |
| Serial worktree creation | Off since the pipeline passes `concurrentWorktrees` unless set false (`src/osa/parallel-phase.ts:344`). Even one at a time, the last builder started 227 ms after the run began (repository of 300 files) | sim output, "setup before each builder started" |
| Install | The benchmark sets no `installCommand` (`bench/lib/real.ts:72-90`) | config |
| Short parts ending before others start | Starts are within 0.25 s of each other; a builder runs for minutes | sim output |
| Fewer seats than thought | `--seats 4` gives `maxConcurrent: 4` (`bench/lib/real.ts:76-78`), the schema's maximum (`src/domain/osa-config.ts:301`) | code |

One thing remains outside what a fake can show: the provider's own service slowing four sessions of one account. That would lengthen turns, not lower the count.

### 1.4 A second fault found on the way, and exactly what to record

The harness's own clock does not answer the question either. A turn's ledger entry gets its `started_at` **before** the turn waits for a provider slot (`src/dispatch/run-loop.ts:924` against `:950`), and a part's `builderStartedAt` is taken before the slot too (`src/dispatch/parts-swarm.ts:282`, although the comment at `:276` says it includes the wait). In the one-seat case above the ledgers and the parts runner both say 4 at once while the truth is 1.

Record, per builder turn, with the harness clock:

1. `slot_granted_at`: the moment `scheduler.acquire` returns (`run-loop.ts:950`).
2. `process_ended_at`: the moment the provider process ends (the same place `ended_at` is written today).

Put both in the turn ledger entry and in the `parts_balance` rows (`src/osa/parallel-phase.ts:608-629`), and make `bench/lib/measure.ts` count from them, never from the hand-over record. Until then a rough reading of an old run is possible from its `events.jsonl`: all parts start within milliseconds of each other, so in `parts_balance` each builder ran from about `setup_ms` to `wall_ms` after the common start. That reading is right only when no part waited for a slot.

### 1.5 The CI fault `failed to read .git/worktrees/p1-a/commondir`

It is a real race, and it is git's. `git worktree add` reads the admin files of every other worktree; one that another `add` has created but not yet written is read as empty and git stops. `docs/osa/FLAKY_TESTS_2026-12-23.md:120` calls this "candidate, not reproduced" and says a natural one never happened on Linux. It did here (git 2.43, 4 cores), with `docs/osa/swarm-scale/sim-worktree-race.ts`:

| Way | Adds | Failed with that message |
|---|---|---|
| Plain git, 2 to 20 at once, no retry (two runs, 30 and 200 rounds) | 9,430 | 8 (seen at 4, 10 and 20 at once; none at 2 or 5) |
| The product's `createPartWorktree`, 2 to 20 at once (the same two runs) | 9,430 | 0, and its retry was never needed |

`main` has the retry (`src/verify/worktree.ts:216-282`, up to 5 tries, 400 ms of waiting). The product's path spaces the git calls out, which is why it did not even trigger. Not tested: Windows, where the gap may last longer than 400 ms; the chance also grows with the square of the number of parts, so re-run this script before any move past 5 parts.

---

## 2. Dependent work: three ways compared

"Dependent" here means the ordinary case that `main` refuses to split: several units share a module (a store, types, config), or an index file imports several units. Today the planner must write `Parts are not independent.` and the build goes one builder after another (`src/dispatch/phase-shape.ts:92-101`, `src/dispatch/part-split.ts:230-232`).

- **Way 1, written interface** (`feat/interface-split`): all parts start together; the spec holds a typed promise per dependency; users build against a stand-in.
- **Way 2, waves**: the shared piece first; then its users at once, from a base that contains it; then the integration part.
- **Way 3, one builder before the swarm**: the shared piece is built alone, then today's swarm runs. This is Way 2 with exactly two waves and no integration part.

### 2.1 What exists: the interface branch, judged

Read: `review/interface-split` (8 commits, 39 files), its analysis (`docs/osa/swarm-more-parts.md` section 8 on that branch), `part-interfaces.ts` (697 lines), `interface-check.ts` (552 lines).

**Merge test.** In a scratch worktree (branch `scratch/interface-split-merge`, local only, not pushed): 4 conflicts, one hunk each, all "both sides added a line" (`DEFAULT_CHANGES.md`, `events.ts`, `pipeline.ts`, `phase-shape.ts`). No type error. Targeted tests 743 of 745; the 2 failures are one recorded file (`interface-split-off.golden.json`) that is stale because `main` reworded prompts, and pass once re-recorded on `main` with the test's own switch. Full `npm test`: 3,734 pass, 2 fail (the two known unrelated ones, `watch-e2e` and `no-progress-stop`), 38 skipped. About 15 minutes of work.

**What it does well.** The refusals are exact and all in code (a missing type, `any`, "etc", a loop, a file that is not the provider's). The check after the merge reads real exports and imports and finds a renamed export or an import nobody declared. With the setting off nothing changes.

**Why I would not revive it as the answer.**

1. Its own table: of 13 refused real specs, 0 would split. 13 of 13 fail because the user's tests need the real provider; 10 of 13 because Part A creates `package.json`. Its best case is 7 of 13 and needs the planner to do two things it did not do in 6 runs per task.
2. Its main risk is the one nobody can check in code: two builders each pass their own tests against different ideas of the same promise.
3. After the merge its planner rule contradicts `main`'s newer rule when `maxParts` is above 2. `main` says units that go through one store may only be sequential or grouped (`phase-shape.ts:96-99`); the branch uses that very store as its example of a split. That is half a day of prompt work plus a real-model check.
4. JavaScript and TypeScript only.
5. Never run with a real model.

**Verdict: change, do not revive and do not replace wholesale.** Keep the branch. Take from it, into the wave design: `findCycle` (the loop check), `scanImports` and `resolveRelativeImport` (who imports whose file), and the fixtures. Leave the typed-promise machinery unmerged until a measurement shows that waiting for the shared piece costs enough to matter (stop rule in section 7).

### 2.2 The comparison

| Question | 1. Written interface | 2. Waves | 3. One builder first |
|---|---|---|---|
| What the planner writes | A typed block per dependency: provider, consumer, file, every export with types and `throws:` | One line per part that needs another: `Needs: Part A`. Files as today | The same line, allowed only toward Part A |
| How code checks the plan | 10 text rules, loop check, file ownership | Named parts exist, no self-need, no loop, at most 3 waves, file sets disjoint as today | Same, 2 waves |
| What a builder sees of the others | Nothing; a stand-in it wrote itself | The finished, committed, checked code of every earlier wave, in its own worktree. Nothing of its own wave | Same |
| Branch bases | All from the phase base | Wave k from the merge commit of wave k-1 | Users from the merge of Part A |
| Shared files (`package.json`) | Still forbidden | Allowed for a part that is alone in its wave | Allowed for Part A |
| Tests against the real provider | No (the rule forbids it) | Yes | Yes |
| Resume after a crash | As today | As today per part, plus a record per wave merge (2.5) | Same, one extra record |
| One part fails | Others finish, nothing merges, phase stops | Its wave's other parts finish, earlier waves stay merged, later waves never start | Same |
| Review and suite | One review and suite at the end; a new `interface` seam check | One review and suite at the end over the whole phase; cheap checks after each wave | Same |
| Refusing a bad plan cheaply | Before any builder, in text; one re-ask | Before any builder, in text; one re-ask; and a broken foundation is caught before any user starts | Same |
| Builder time, five-part example (ESTIMATE from 2.4) | 25 percent of sequential | 60 percent | 71 percent (no parallel help for the index) |
| Languages | JS and TS | Any | Any |
| New code | Exists: about 1,250 lines plus wiring | About 300 to 400 lines, mostly in `parallel-phase.ts` | Slightly less than 2 |

### 2.3 Recommendation

**Waves, built in two stages: first Way 3 (one foundation part, then the rest at once), then the integration wave.** Way 3 is the smallest thing that unlocks the commonest shape (a store and its commands, types and their users). The integration wave is the same loop run once more and covers the index file. A general graph of any depth is not needed: cap it at three waves and at one part in the first and last wave until someone has a case for more.

Way 1 stays on its branch as a later speed-up for the same plan: when a `Needs:` line also has a complete typed block, the users could start with the foundation. Only worth building if the foundation turns out to be a large share of the build.

### 2.4 Proof that `main` can already do it

`docs/osa/swarm-scale/sim-waves.ts` builds one phase of five parts with fake builders and the real `runPart`, `runParts`, `combineParts`, `commitCombine`, real worktrees and real git: A (store and `package.json`), then B, C, D at once from A's merge, then E (index) from their merge. Each fake builder first checks that the files it needs are really in its worktree.

- All three waves built, passed the combine checks and merged; the final tree holds all six files; three builders ran at once in the middle wave.
- The harness added about 0.47 s per wave (worktree, run loop, checks, merge, commit).
- With Part C failing: A stays merged, B and D are kept built, nothing of the middle wave is merged, E never gets a worktree or a builder.

Three workarounds were needed. They are the list of product changes:

1. `runParts` refuses fewer than 2 parts (`src/dispatch/parts-swarm.ts:26`, `152`); a one-part wave went through `runPart`.
2. A shared file such as `package.json` is refused in any part (`src/dispatch/part-split.ts:237-240`, `src/dispatch/parts-combine.ts:103-107`); it must be allowed for a part that is alone in its wave.
3. A part recorded `failed` is never run again and its worktree is not reused (`src/dispatch/parts-run.ts:235-240`, `src/verify/worktree.ts:169-171`). Keep that rule: a failed part stops the phase for a person, as today.

### 2.5 The wave design in detail

**Planner.** New rule, only with `build.parallel.waves: true`: a part may carry one line `Needs: Part A` (or several parts). The shared piece goes in a part of its own that needs nothing. An index or integration file goes in a last part that needs the units it imports. `Parts are not independent.` stays the answer for a loop, for two parts that must change one file, and for a part whose whole job is to test another's behaviour (the `t8jobs` shape in the interface analysis). The contract section stays as it is and still lists the shared names; it now describes code the users will actually have.

**Checks before any builder (pure functions, next to `planPartSplit`).** Every needed part is declared; no part needs itself; no loop; wave number = longest chain of needs; at most 3 waves; the first and last wave hold one part each when they exist alongside a middle wave; the middle wave has at least 2 parts (otherwise nothing overlaps: build in sequence and spend no worktree); a shared file only in a part alone in its wave; file sets disjoint for all pairs as today; slots checked per wave (`queueDecision`, `src/osa/parallel-decision.ts:22-45`). Any refusal gives the plain reason and the one re-ask that exists (`fixableDeclarationProblem`, `src/dispatch/part-split.ts:254-268`), then a sequential build.

**Run.** `runParallelPhase` becomes a loop over waves: build the wave from the current base; run `combineParts` (every part changed only its declared files, measured from that wave's base) and commit the merge; the merge is the next wave's base. Each part's base is already stored per worktree (`src/dispatch/worktree-registry.ts:22`) and the combine already checks it (`parts-combine.ts:269-273`), so a wave merge needs no new check, only the wave's own base passed in. After the last wave, everything from `parallel-phase.ts:392` on runs once, unchanged in kind: seal, seam checks, suite, one review over phase base to last merge, step 14.

**What a user's builder is told.** One paragraph added to the part label: the named part's finished code is in this worktree; import it and test against it; do not change it (a change is outside its files and the combine refuses it).

**Resume.** Rule: no worktree of wave k+1 is created before the merge of wave k is recorded. Write one small record per wave merge (wave, base, merge commit, parts) with the same durable write as the combine record. On a carry-on, waves are recomputed from the spec (deterministic), finished waves are verified against git (merge commit is an ancestor of HEAD, parents are the base and the parts' tips: the existing `committedMergeProblem`, `parallel-phase.ts:714-732`, called per wave), and the first unfinished wave resumes exactly as a phase does today. `phaseBase` (`parallel-phase.ts:204-214`) must return the base of the wave being resumed, not the first recorded one. The final combine record must cover phase base to last merge with every part's record: this is the hard part of the work.

**Review of the foundation.** Not reviewed before its users start. Its builder has run its own tests and the combine has checked its files. A fault in it is found by the users' tests or the final suite and review. With `partReviewers` on, its reviewer may run beside the middle wave; a fix it commits reaches the final merge because users never change the foundation's files, but users will have tested against the unfixed version. The final suite covers that.

**What it does not do.** Users of one foundation still cannot see each other. A foundation that is most of the work gives no gain (measured afterwards by `parts_balance`, not predictable in code). A foundation that is wrong wastes every user's turn; the harm benchmark in section 6 watches for that.

---

## 3. More builders

### 3.1 Limits in the code today

| Limit | Value | Where |
|---|---|---|
| Parts per phase | 5 | `src/domain/part-limits.ts:5`; letters A to E in `src/dispatch/turn-ledger.ts:48`, `turn-resume-parts.ts:91` |
| Turns at once per provider | 4 | `src/domain/osa-config.ts:301` |
| Test runs at once | 1 | `src/dispatch/scheduler.ts:116` |
| Combined reviews per phase | 1 | `src/osa/parallel-phase.ts:408-575` |

So one provider gives 4 builders, two give 5 (the part limit). Ten builders needs both constants raised and either a higher per-provider limit or three providers.

### 3.2 The combine step, measured

`docs/osa/swarm-scale/sim-more-builders.ts`, part 1: the real `combineParts` (all checks, then one octopus merge) on real worktrees, each part 4 files.

| Parts | Worktrees made | Checks and merge |
|---|---|---|
| 2 | 0.09 s | 0.13 s |
| 5 | 0.15 s | 0.27 s |
| 10 | 0.20 s | 0.55 s |
| 20 | 0.44 s | 0.97 s |

About 50 ms per part. **The merge never becomes the limit.** The octopus merge accepted 20 branches because their files are disjoint, which the checks guarantee.

### 3.3 Where the limit is (ESTIMATE)

Model: sequential build = 2F + W + R; swarm of N = F + u·W/N + R. F is a builder's cold start, W the total builder work, u the longest part over the mean, R everything after the last builder (suite, the one review turn, records, step 14). Fitted to the two benchmark medians (464.8 s and 258.5 s) with assumed F = 30 s and u = 1.15: **W = 247 s, R = 157 s**. Neither F nor u was measured; with F = 20 to 40 and u = 1.0 to 1.3, R stays between about 140 and 170 s.

| Request | Sequential | N=2 | N=3 | N=4 | N=5 | N=10 | N=20 |
|---|---|---|---|---|---|---|---|
| Ordinary (fourindep size) | 465 s | 330 | 283 | 260 | 246 | 219 | 208 |
| share that is tail | | 48% | 56% | 61% | 64% | 72% | 76% |
| 5 times the work | 1,769 s | 1,214 | 977 | 859 | 788 | 647 | 579 |
| 25 times the work | 8,292 s | 5,633 | 4,448 | 3,855 | 3,500 | 2,790 | 2,437 |

Reading: on an ordinary request the tail is already about half the build at 2 builders and 61 percent at 4. Going from 4 to 10 builders saves 41 s (16 percent); from 10 to 20 another 11 s. The bigger lever is the tail. With a reviewer per part beside the builders and the tail made in code (settings `main` has: `partReviewers`, `seamCheck: "deterministic"`, `tailOverlap`, `handover: "code"`), the same model gives 204 s at 4 builders against 260 s, more than six extra builders would. That row rests on two more assumptions (a 45 s tail, a part review at half the cost of the big review) and the benchmark ran with part reviewers off, so measure it before believing it.

### 3.4 Does tiered combining help? (ESTIMATE)

Part 3 of the same script: each part's join breaks with some chance; a break costs a repair turn (60 s plus 25 s per part it must read) and the suite again. Tiers: groups of 5 merged and tested at the same time, a break inside a group repaired there, then the final merge and suite. Half the breaks are assumed to be between groups. Mean seconds after the builders:

| A join breaks | N=5 flat / tiers | N=10 flat / tiers | N=20 flat / tiers |
|---|---|---|---|
| 2% of the time | 51 / 51 | 93 / 114 | 227 / 207 |
| 5% | 79 / 79 | 164 / 182 | 413 / 382 |
| 15% | 150 / 150 | 302 / 360 | 597 / 694 |

Tiers add a suite run on the good path and only pay back when repairs are common and stay inside a group. They are worse at 10 and within 10 percent either way at 20. The numbers that matter more are in the "flat" column: the time after the builders grows faster than the builders save, because the chance that some join breaks rises with every part (33 percent at 20 parts even at 2 percent per part).

**Answer.** No sub-combiners. The tier that pays already exists: a reviewer per part, then cheap checks in code, then one suite. Waves are also a kind of tier: each wave merge is checked before the next starts.

### 3.5 Is 10 to 20 worth it?

Not for this kind of request. An ordinary request has 2 to 5 natural units and under ten minutes of builder work; past 4 to 5 builders the model shows seconds of gain against a rising chance of a broken join and a rising bill. A request that would justify it: at least 10 units that are independent after one shared foundation, each 5 minutes or more of builder work (about 25 times the benchmark task), with its own tests, in a repository whose suite runs in well under the time of one part. Examples: 15 API endpoints over one existing data layer, 12 file-format converters behind one interface, a port of 20 independent modules. Even then several phases of 4 to 5 builders reach most of the gain.

---

## 4. The stages around the build

Total minus build was about 374 s (swarm) and 381 s (sequential): the same in both, as expected, because none of it is swarm code. The run files are not in the repository, so the split below is from the code, with ESTIMATED seconds. To get the real split read `stages[].wall_ms` in the run's `measurements.json` and the `text_call` events (`purpose`, `durationMs`) in its `events.jsonl`.

| Stage | Model calls (normal) | Other work | ESTIMATE |
|---|---|---|---|
| Set-up | 0 | git | under 5 s |
| `intake` (`pipeline.ts:1120`) | 1 | | 30 to 60 s |
| `research` | 0 (off) | | 0 |
| `spec` (`pipeline.ts:1382`): author, then 3 critics at once, then a merge, because `--seats` 2 or more turns on the spec swarm (`pipeline.ts:1421`) | 5, in 3 rounds | commit | 200 to 280 s |
| `gate` | 0 (`--yes`) | | 0 |
| `baseline` (`pipeline.ts:585`, called at `:1872`) | 0 | the whole suite once | 5 to 30 s |
| **build** | | | (measured apart) |
| `summary` (`pipeline.ts:2442`) | 1 | commit | 20 to 40 s |

Every call is a new cold process. The pipeline runs its stages strictly one after another. Inside the build stage, step 14 adds one more call per phase.

What can safely run at the same time:

1. **The summary's model call during the build.** Its inputs are the spec's assumptions and the architecture decision, fixed before the gate (`pipeline.ts:2438-2450`). Saves its whole time (20 to 40 s, ESTIMATE). Safe: it writes nothing the build reads; the summary file itself still waits for the build result.
2. **The baseline suite beside the first builders of a swarm phase.** Part builders work in their own worktrees and the main repository is not touched until the combine, so the baseline can run in the main repository meanwhile. Saves one suite run. Needs care with the single test queue and with a baseline that fails (the builders must then be told or stopped). Not safe for a sequential phase, where the builder works in the main repository.
3. **Step 14's note beside the next phase's builders**: possible only in part, because the note is committed and moves HEAD.

What cannot: intake, spec author, critics, merge and build each consume the one before. Starting any builder before the spec is merged builds against a plan that may change.

The larger lever is not overlap but fewer cold calls in the spec stage for small requests (5 calls for a four-module library). That is a process decision outside the swarm and is not designed here.

---

## 5. The bill (every figure an ESTIMATE unless marked)

Measured: 4 builders, no part reviewers: 92.9 percent of the sequential tokens (2026-12-24). 2 builders with part reviewers: 114.5 percent (an earlier benchmark, another task and provider). The repository's own figure for the sequential `fourindep` build is 580,000 tokens (`bench/tasks-large/fourindep/task.json`, an author's estimate, not a provider count).

Model: tokens = fixed + c per builder, fitted through the 92.9 percent point, with c between 4 percent (the benchmark's fake model, `bench/lib/fake.ts:37`) and 7 percent (`docs/osa/swarm-more-parts.md:68`). A reviewer per part: 10 to 15 points each, from the gap between the two measured points.

| Builders | Share of sequential, no part reviewers | With a reviewer per part | Tokens for a fourindep-sized build (no reviewers) |
|---|---|---|---|
| 2 | 79 to 85% | 105 to 115% | 460k to 490k |
| 3 | 86 to 89% | 120 to 135% | 500k to 520k |
| 4 | 92.9% (measured) | 135 to 155% | 540k |
| 5 | 97 to 100% | 150 to 175% | 560k to 580k |
| 10 | 117 to 135% | 220 to 285% | 680k to 780k |

Waves add nothing by themselves: the foundation is one of the builders counted above. A failed join adds one repair turn and one suite run.

**One subscription.**

- The product allows at most 4 turns at once on one provider (`osa-config.ts:301`). That is the hard limit today, and it is a sensible one.
- Anthropic publishes no token numbers for its plans. It describes a usage allowance per 5-hour session and weekly limits, shared by everything on the account; Max plans are 5 and 20 times Pro per session. I found no statement about several sessions at once, so I assume they draw on the same allowance.
- More builders do not use the allowance much faster per build (the table above), but they use it in a shorter time, so a limit is hit mid-build rather than between builds. A limit hit in a part gives a `rate_limit` failure; with `providers.fallback: "auto"` another provider takes the turn, otherwise the part stops and can be resumed.
- Practical reading: 3 to 4 builders per build on one subscription is fine; 10 needs either several providers in the pool or an API key with its own rate limit, and costs 1.2 to 1.35 times a sequential build before any reviewer.

Sources for the plan limits: [Anthropic help: Max plan usage](https://support.claude.com/en/articles/11014257-about-claude-s-max-plan-usage), [TechCrunch on weekly limits](https://techcrunch.com/2025/07/28/anthropic-unveils-new-rate-limits-to-curb-claude-code-power-users/).

---

## 6. Tests: what would show help, and what would show harm

Rules for all of them: real models, 3 repeats per arm, the same model on every seat, `waves` on in the swarm arm and the sequential arm as today; "builders at once" read from the harness clock of section 1.4 (so that fix comes first). Pass marks are fixed here, before any run.

`tightlycoupled` (on `fix/swarm-finish`) already covers over-splitting of work that must stay together. It is reused below, not copied.

| Task | Shape | Shows | Pass marks |
|---|---|---|---|
| `sharedstore` (new) | A notes store plus three commands (add, list, remove), each with tests that go through the real store; the store's part must set `"type": "module"` in `package.json` | Help on the ordinary case | Planner writes 1 foundation and 3 users in at least 2 of 3 runs; 3 builders at once in those runs; build time at most 75% of sequential (median); all acceptance checks in both arms; 0 extra defects; tokens at most 115% |
| `fourmods` (exists) | Four modules and an index over them | The integration wave | Planner writes 4 parts and a last part for the index in at least 2 of 3 runs; build time at most 70%; checks equal; 0 extra defects |
| `sharedstore`, hidden cross-part checks | The same task, with acceptance checks the builders never see that run two commands in a row through the store (ids after remove, list order after add) | Quality at the joins | The swarm arm fails no hidden check that the sequential arm passes, over 3 runs |
| `bigfoundation` (new) | One large core (about 80% of the lines) and two small wrappers | Harm: waves where they cannot help | Build time at most 105% of sequential; tokens at most 110%; 0 extra defects. A sequential plan from the planner is a pass |
| `tightlycoupled` (exists on `fix/swarm-finish`) with `waves` on | Files that all depend on each other | Harm: the new rule tempting the planner to split | Its existing part-count check still passes (at most 2 parts) in 3 of 3 runs |
| The five small tasks in `bench/tasks` with `waves` on | One or two files | Harm on small requests | No task slower than 105% of its sequential median; 0 extra defects |
| `fourindep` (exists) | Four unrelated modules | No regression for independent work | Within 5 points of the 2026-12-24 result (55.6% build time, 92.9% tokens), 38 of 38 |

Quality is in three of the marks: equal acceptance checks, zero extra defects, and the hidden cross-part checks. A fourth, cheaper signal needs no model: count `combine_stopped` and seam-check failures per run; more than 1 in 6 runs on `sharedstore` is a fail even when the end result passes, because each one is a person's time.

Fake-provider tests (no model) go with each build step in section 7.

---

## 7. Build plan

Each step is mergeable alone and changes nothing unless its setting is on. "Strong" means a strong reasoning model should write it; "cheap" means a cheaper model can, from the brief given.

| # | Step | Files | Tests | Risk | Stop rule | Model |
|---|---|---|---|---|---|---|
| 1 | **Read the plan.** `Needs:` line, waves, every refusal of 2.5. Pure functions, called by nobody yet. Bring `findCycle` over from the interface branch | new `src/dispatch/part-waves.ts`; `part-split.ts` (shared file allowed for a part alone in its wave, behind a parameter) | Table tests for each refusal; the interface branch's fixtures reused; `planPartSplit` unchanged when no `Needs:` line is present | Low | None: pure | Cheap. Brief: section 2.5 "Checks before any builder" |
| 2 | **Run foundation first.** Setting `build.parallel.waves` (off). `decideParallel` returns waves; `runParallelPhase` loops; a one-part wave; per-wave merge record; resume; the final combine record over the whole phase | `src/osa/parallel-decision.ts`, `src/osa/parallel-phase.ts`, `src/dispatch/parts-swarm.ts` (accept 1 part), `src/dispatch/combine-record.ts`, `src/domain/osa-config.ts`, `src/osa/events.ts` | With fake providers and real git: users find the foundation in their worktree; a failed user; a kill after the wave merge and before its record, and the carry-on; a kill inside wave 2; cancel; setting off is byte-identical (`parallel-off-baseline.test.ts` untouched). Turn `sim-waves.ts` into the first test | High: resume and the combine record are where the guarantees live | If the final combine record cannot be made to pass `sealCombineSeed` without weakening a check, stop and bring the choice to the owner | Strong |
| 3 | **Tell the planner and the builders.** The `Needs:` rule in the spec prompts, reconciled with `manyPartsLines`; the paragraph for a user's builder | `src/dispatch/phase-shape.ts`, `src/osa/spec.ts`, `src/osa/spec-merge.ts`, `src/dispatch/prompt.ts`, `src/domain/run.ts` (the `next_phase_*` key) | Recorded-prompt tests: off = unchanged; on = the rule present once and no sentence that contradicts it | Medium: prompt wording decides whether a model uses it | Run `sharedstore` once by hand: if the planner does not write a foundation in 2 of 3 runs after two wording rounds, stop and rethink the rule, do not keep tuning | Strong for the wording, cheap for the plumbing |
| 4 | **An honest clock.** `slot_granted_at` and `process_ended_at` in the ledger and in `parts_balance`; the benchmark counts from them | `src/dispatch/run-loop.ts`, `src/dispatch/turn-ledger.ts`, `src/dispatch/parts-swarm.ts`, `src/osa/parallel-phase.ts`, `bench/lib/measure.ts` | Turn `sim-builders-at-once.ts` into a test: the count is 4, 4 and 1 whatever the fake types | Low. An old ledger without the fields must still read | None | Cheap. Brief: section 1.4 |
| 5 | **Benchmark tasks and marks.** `sharedstore`, `bigfoundation`, the hidden checks, the marks of section 6 in the report | `bench/tasks-large/*`, `bench/lib/compare.ts`, `bench/README.md` | The self-checks every bench task has (reference passes, empty repository fails) | Low | None | Cheap. Brief: section 6 |
| 6 | **Measure.** Run section 6 with real models (the owner's tokens) | none | | Cost only | Marks missed on `sharedstore` or any harm task: `waves` stays off and the result is written up | The owner |
| 7 | **Integration wave.** Allow a last part that needs the middle parts | `part-waves.ts` (lift the 2-wave cap to 3), tests | `fourmods` shape with fakes; a kill between waves 2 and 3 | Low after step 2 | Only if step 6 passed | Cheap |
| 8 | **Who imports whom.** After the final merge, a part may import another part's file only if it needs that part. Bring `scanImports` and `resolveRelativeImport` over from the interface branch as a new seam check | `src/dispatch/seam-check.ts`, new `src/dispatch/import-scan.ts` | The interface branch's scanner tests; an undeclared import fails the check; other languages are "not checked" | Low: a false alarm costs one seam turn | None | Cheap |
| 9 | **The two overlaps of section 4** (summary call during the build; baseline beside the first swarm builders), each behind its own setting | `src/osa/pipeline.ts` | Fake-provider ordering tests; a failing baseline | Medium: `pipeline.ts` is strictly serial today | Drop the baseline overlap if a failing baseline cannot be handled without a new stop path | Strong |
| 10 | **More than 5 builders.** Raise `MAX_PARTS`, the letters and the pool limit | `part-limits.ts`, `turn-ledger.ts`, `turn-resume-parts.ts`, `osa-config.ts` | Re-run `sim-worktree-race.ts` at the new size | Low in code, high in cost | **Do not start** until a real request of the kind in 3.5 exists and step 6 passed at 4 to 5 builders | Cheap |

Not in the plan, on purpose: sub-combiners (3.4), the typed-promise split (2.3; revisit only if `parts_balance` shows the foundation is more than a quarter of the build on `sharedstore`), a general dependency graph, and any change to how a failed part is handled.

Steps 1 to 3 are the ones that help ordinary requests and come first. Steps 4 and 5 are small, touch other files, and can be built beside them; both must be merged before step 6.

---

## 8. What was run, and what was not

| Script | What it is | Result |
|---|---|---|
| `sim-builders-at-once.ts` | Real `runParts`, fake builders, the benchmark's own counting functions | Section 1.2 |
| `sim-worktree-race.ts` | Real git, 30 and 200 rounds | Section 1.5 |
| `sim-waves.ts` | Real swarm functions, fake builders | Section 2.4 |
| `sim-more-builders.ts` | Part 1 real git; parts 2 and 3 arithmetic | Sections 3.2 to 3.4 |

Also done: a trial merge of `review/interface-split` into `main` in a local scratch worktree with its tests and the full suite (section 2.1); nothing of it was pushed.

Not done, and not knowable from here: any real-model run; what the builders of 2026-12-24 typed as their times; the real split of the 370 s; Windows behaviour of the worktree race; whether a planner will write a `Needs:` line when told it may.
