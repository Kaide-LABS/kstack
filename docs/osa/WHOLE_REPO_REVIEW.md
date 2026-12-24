# KStack: whole-repository review

- **Commit reviewed:** `729d347d606606509c3e3cbad4bc95de6d5ecb30` (`main`, 24 December 2026).
- **Scope:** a review and a plan. No product code was changed. Test scripts and raw results are in `review/whole-repo/`.
- **Limits:** no real model, paid API or network call was made; every run used fake providers. The full test suite was run once.
- **Section numbers:** the brief's seven tasks are sections 1 (map), 2 (seams), 3 (bugs), 4 (dead weight), 6 (target shape), 7 (plan) and
  8 (defaults). Section 5 lists the docs that are wrong.

# Part 1. One page in plain words

**What you have.** KStack takes one request, writes a short requirements page, locks it, researches, writes a build plan (the "spec"), asks you
once, then has AI coding tools build it in stages, with a second AI checking each stage, the project's tests run between them, and a final check
that the result does what was asked. That main road works. With fake AI tools I ran it end to end 28 different ways; the plain road finished
every time, and stopping, cancelling and carrying on worked on it. The safeguards on the main road (the locked requirements, the approved plan,
the checks on each AI turn) held up: I tried to find a way round the approval and did not.

**What is wrong is at the joins.** Each feature was reviewed alone, and each works alone. Together:

1. **The parallel builders (the "swarm") can leave a build stuck.** There are six situations (a failed test run, a pause, a cancel at the wrong
   moment, a failed install and others) after which a build made in parallel cannot be carried on, and is not allowed to fall back to the normal
   way either. Also, in any project that already has one finished build, the swarm quietly does not switch on for the first stage, and gives a
   wrong reason. The swarm is off by default, so none of this touches a normal run today.
2. **The spending limit does not do what it says.** It restarts from zero each time a run is continued, so a run done in steps, or resumed, can
   spend several times the limit. And when the limit is hit at the very end, the final check is skipped and the run still reports success.
3. **The terminal and the app connection (MCP) each keep their own idea of what a run is doing.** They can disagree, and one can start a second
   build on top of a run the other is still doing. `harnessify resume` starts a build that cannot be cancelled. This matters most for the next
   step: a third front end (ACP, for T3 Code) would be a third opinion.
4. **One setting switches on three things.** Setting the list of providers that may work in parallel also changes how the plan is reviewed and
   how research is done. Nothing tells you.
5. **A few checks are missing on one road and present on the other.** Text that comes back from the web, or from a file you attach, can reach
   the plan without the scan for planted instructions that the rest of the plan gets.
6. **Some reports are not true.** With the swarm, the run says the review was independent when the reviewer wrote half the work. The
   measurement record says "not parallel" for every run, including parallel ones.

**Is anything dangerous today?** With the settings as shipped, I found no fault that should stop you using it. I found 46 defects; 27 are
rated important, most of them in features that are off unless you turn them on. Section 3 lists each with file, line and a way to reproduce it.

**How much is unused?** The code itself is tightly connected; there are few orphan files. But more than a quarter of it (about 15,000 of 55,600
lines) sits behind switches that are off, and the repository carries about 7 MB of old run output and result files that nothing reads. The oldest
commands (`run`, `drive`, `evidence`) are a second way to run the AI tools that skips every safeguard, and the main road does not use them.

**What has been measured with real AI models?** Less than the amount of code suggests. One feature has solid evidence: the "adversarial"
reviewer found a planted bug 16 times out of 16 where the old reviewer found it 0 times. Two features were measured and found not worth it
(trim-1 and "quote stated rules"). The swarm has figures quoted in the notes (about 80-87% of the time, for about 115% of the cost, short of its
own target) but no result files, and other docs say it was never run. The pre-mortem, which is on by default and can add two whole extra stages
to a build, has no measurement at all.

**Is it ready for T3 Code and then a terminal screen?** Not yet, but the gap is small and well defined. A front end today has to keep re-reading
files to learn what is happening. There is no "run finished" signal, no "stage started", no "turn started", and the approval question is loose
text with a yes/no answer. Two pieces of work fix this (steps 4 and 5 of the plan): one owner for a run's state, and a proper stream of events
including the approval question. They are best done before the ACP branch merges, so that it is built on them and not beside them.

**What I would do, in order.**

1. Make the spending limit real (small).
2. Stop KStack's own housekeeping commits being mistaken for AI work, which is what breaks the swarm in used projects and after a pause (small).
3. Fix the retry counting so that a dropped network connection does not use up a build's one repair attempt (small).
4. Give a run one owner and one status, shared by terminal, MCP and ACP (medium).
5. Add the missing events and make approval a proper question-and-answer (medium).
6. Close the screening gaps (small).
7. Only then make every swarm stop resumable (large), and only after that consider more parallel builders.
8. Then the tidying: honest reports, clearer settings, deleting the dead data and the old commands, splitting the one very long file, the name.

**Settings I would change for one person on one subscription:** set a spending limit; turn the pre-mortem down to "report only" until it has been
measured; turn off the second-opinion architecture review and the academic-paper search; leave the swarm, the pool and everything else that is
off, off. The table is in section 8.

**Where I am unsure.** Everything was run with fake AI tools, so I can say what the code does, not how good real models make it. Findings marked
SUSPECTED were read, not run. One of the two failing tests may be this test machine and not the code. I did not look inside the three branches
in progress beyond noting where the plan touches them.

---

# Part 2. Detail for engineers

How to read the citations: `pl` = `src/osa/pipeline.ts`, `cfg` = `src/domain/osa-config.ts`. "C07" and the like name a scenario in
`review/whole-repo/combos/results.md`. Every line number is at commit `729d347`.

How this was checked:

- I read the main path (`src/cli/main.ts`, all of `src/osa/pipeline.ts`, `src/osa/build-resume.ts`) myself.
- Six area reviews ran in parallel, read-only, each with file-and-line citations and its own repro scripts (`review/whole-repo/repros/`).
- 28 combination scenarios ran the real pipeline with fake providers (`review/whole-repo/combos/`).
- The full suite ran once: 3,691 tests, 3,651 pass, 38 skipped, 2 fail (see BUGS, T-1 and T-2). It took 5 min 53 s.
- No real model, paid API or network call was made.

Where a finding rests on a sub-review's reading and I did not re-run it, it is marked SUSPECTED or "confirmed by reading".

## 1. MAP

### 1.1 One full run, from prompt to finished build

The path below is the terminal one-shot (`harnessify "<prompt>"`), with the config at its defaults.

| # | Step | Code | Model calls | State written |
|---|---|---|---|---|
| 0 | Parse arguments. A prompt is "more than one word that is not a command". | `src/cli/main.ts:354-435`, `:702` | none | none |
| 1 | Foreground wrapper: mint the run id, record the owner, watch for a cancel file, open the cancel scope. | `main.ts:989-1008`; `src/cli/harnessify/control.ts:108-168` | none | `.osa/runs/<id>/cli-run.json`; the run index in the home folder |
| 2 | Load config, apply the three feature flags, plan the seats (which provider and model does what). When the config file names no pair, every installed provider is checked and asked one tiny question. | `pl:1019-1037`, `pl:786-811`; `src/osa/seats.ts` | 1 probe per healthy provider (not counted by the token cap) | events `run_started`, `config_loaded`, `seats_resolved`, `review_independence`, `feature_state` in `.osa/runs/<id>/events.jsonl`; `measurements.json` |
| 3 | Read project memory. | `pl:1114-1115` | none | none |
| 4 | **Intake**: one call turns the prompt into a short requirements document (the "baby PRD") with tagged assumptions. A broad prompt in a real terminal gets up to 3 optional questions; answers cost a second intake call. | `pl:1125-1166`; `src/osa/intake.ts` | 1 (+1 retry, +1 if questions are answered) | `runs/<id>/baby-prd.md` (tracked), `plan-request.json` |
| 5 | **Process level**: classify the work as light or full. **Decision point**: light refused for risky work unless accepted. | `pl:1168-1221`; `src/osa/process-level.ts` | none | `process-level.json` |
| 6 | **Lock**: the PRD is locked automatically, hashed, and committed. The hash is also kept in memory so an agent cannot rewrite both file and record. | `pl:1250`, `pl:1279-1283`; `src/osa/lock.ts:85-95` | none | `runs/<id>/prd.lock.json`; commit "lock baby PRD" |
| 7 | **Research**: outline, one web-search agent per item, arXiv, OpenAlex and GitHub lookups, a cross-check by the other seat. | `pl:1359-1378`; `src/research/stage.ts` | about 5 at the defaults for a small request (C01: 1 summariser, 3 items, 1 cross-check); up to `research.maxItems` = 8 items | `runs/<id>/research/**`; commit; `progress.json` |
| 8 | **Spec**: the planner writes `PHASE_1_SPEC.md` and `context.md`. | `pl:1380-1408`; `src/osa/spec.ts` | 1 (+1 retry) | `runs/<id>/spec/` |
| 9 | **Reviews of the spec**, one after another: an independent architecture alternative and the planner's decision on it; an "implications" pass. (The red team is off.) | `pl:1436-1521`; `src/agents/*.ts` | 3 | the spec file is appended to or rewritten |
| 10 | Commit the spec, hash it (`spec-gate.json`), detect and pin the test command, build the approval text, save `resume-state.json`. | `pl:1525-1620` | none | commit "spec"; `spec-gate.json`, `test-command.json`, `resume-state.json` |
| 11 | **Approval gate**. **Decision point**: a person says yes or no once. `--yes` approves only when no assumption is risky; `--yes --accept-risky` approves all. The spec is re-hashed after the yes and again just before the build. | `pl:1729-1847`, `pl:1888`; `src/osa/lock.ts:200-240` | none | events `prd_locked` (again), or `prd_lock_refused` / `prd_lock_cancelled` |
| 12 | Baseline test run on the starting commit (never blocks). | `pl:1870-1874`, `pl:573-601` | none | `suite-runs.json`, `suite-output/*.log` |
| 13 | Code index refresh; the first "where to look" context is written and committed. An earlier build's `BUILD_COMPLETE.md` is moved aside and committed. | `pl:1904-1927`, `pl:2035-2043`, `pl:2143-2153` | none | `.osa/index/`; commit "initial phase context"; maybe a commit moving the old marker |
| 14 | **Build, per phase** (`runDrive` -> `runDispatch`): builder A, builder B, then the test suite, then the reviewer (who also writes the next phase's spec, or `BUILD_COMPLETE.md` on the last phase). Each turn is a provider CLI run as a child process. **Decision points**: continuity retry, one fix turn after a failed suite, next-spec mapping check, parallel decision. | `pl:2370-2397`; `src/dispatch/driver-loop.ts`; `src/dispatch/run-loop.ts`; `src/dispatch/turn.ts` | 3 turns per phase (C01), more on retries | `.osa/run.lock`; `.osa/runs/<id>/build-turns.json` (turn ledger), `live-turns.json`; `.osa/runs/<phase-run-id>/handoff/<phase>/*.json`; `.osa/runs/<driver-id>/driver-log.jsonl`; `.osa/chat-log/*.jsonl`; the agents' commits |
| 15 | **After each phase**: check the PRD hash; **pre-mortem** (one agent tries to prove the build fails, in a sandbox copy; on the last phase it may add up to 2 fix phases); then "step 14", which writes the hand-over note and summary and commits them. | `pl:2170-2236`; `src/premortem/stage.ts`; `src/osa/step14.ts` | 1 pre-mortem + 1 summary per phase | `runs/<id>/premortem/`, `runs/<id>/step14/`; commits; event `step14_done` |
| 16 | **Application check**: one agent runs the finished project against each acceptance criterion in a sandbox clone. This is the only check that can fail a finished build. | `pl:2403-2434`; `src/agents/application.ts` | 1 | `runs/<id>/application/`; commit |
| 17 | Summary in plain words, token totals, memory. | `pl:2436-2486`; `src/osa/summary.ts`; `src/memory/derive.ts` | 1 | `runs/<id>/summary.md`; commit; `token-totals.json`; `.osa/memory/*.md`; `~/.osa/memory.db` |
| 18 | The wrapper prints the report and writes the result. | `control.ts:132`; `main.ts:1004` | none | `cli-result.json` |

Counted in C01: a one-phase build at the defaults makes 14 model text calls and 3 build turns.

Three things about this path matter for everything below:

1. **Resume reads the event log as its database.** Which phases are finished (`src/osa/build-resume.ts:40-61`) and which seats the build started
   with (`pl:856-896`) are parsed out of `events.jsonl`. Anything that replaces or loses that file changes what resume does.
2. **There are three id spaces.** The run id; a phase run id per dispatched phase (hand-over records, `src/util/paths.ts:89`); a driver run id per
   session (`pl:1964`, `pl:2159`; driver log and chat log). No event links them.
3. **Phase boundaries are found by commit message** (`pl:537-542`, `build-resume.ts:63-66`). Any commit KStack itself makes between two boundaries
   counts as "work of the interrupted phase". Two bugs below come from this.

### 1.2 Entry points

| Entry | Reaches the pipeline? | Approval | Cancel |
|---|---|---|---|
| Terminal one-shot | yes, through the foreground wrapper (`main.ts:989-1008`) | terminal y/N, or `--yes` | cancel file polled every 500 ms (`control.ts:64`) |
| `harnessify resume <id>` | yes, but through the MCP tool's code, **without** the foreground wrapper (`control.ts:336-368`) | none (auto-confirm) | none |
| `harnessify watch / status / cancel` | no; they read files | – | – |
| MCP `osa_plan` -> `osa_spec` -> `osa_build` | yes; the pipeline is parked inside the gate's `confirm()` (`src/mcp/tools/osa.ts:538-562`), with stop-and-restart as the fallback after a server restart | hash-bound, per-item accept and corrections | in-process abort (`osa.ts:1178-1209`) |
| MCP `osa_status`, `osa_cancel` | no | – | – |
| Legacy `run` / `drive` / `evidence` (terminal and MCP) | **no**: they call `runDispatch` / `runDrive` directly (`src/cli/run.ts:102`, `src/cli/drive.ts:95`) | none | none |
| `index`, `search`, `memory …`, `cbm …`, `features`, `doctor`, `setup`, `mcp-config` | no | – | – |

The legacy `run` and `drive` commands skip everything the pipeline adds: the PRD lock, the approval gate, the pinned test command and suite gate
(`pl:1878-1881`), the token cap wrapper, the pre-mortem, the application check, the event log and memory. They are the oldest part of the code and
the one-shot path does not use their command files at all (import graph, `review/whole-repo/repros/graph.mjs`).

### 1.3 Where each feature plugs in

"Tests" counts are name-pattern counts from the config review and are rough. "Measured" means the docs record a run with real models.

| Feature | Plugs in at | Default | How to switch | Tests | Measured with real models (per the docs) |
|---|---|---|---|---|---|
| Project memory | step 3 (read), step 17 (write); also given to the spec (`pl:1395`) | on (`cfg:264`) | `memory.enabled` | 3 files, ~24 | Only the secret and injection filters. No benefit measured. |
| Global memory (SQLite in the home folder) | step 7 (reuse of docs research), step 17 (capture) | on (`cfg:273`, `:278`) | `memory.global.capture`, `.reuse.enabled` | 10 files, ~71 | One run: docs lookup was 27-28% of research input tokens (`docs/osa/MEMORY.md:64`). Reuse hit rate not measured. |
| Code index, lexical | step 13 and after each phase (`pl:1905-1927`) | on (`cfg:207`, `:217`) | `index.enabled` | 9 files, ~59 | 37% right file in top 5 on 30 held-out queries; plain grep scored 43% (`docs/osa/CBM_NOTES.md:57`). |
| Code index, CBM | same seam, other engine | off | `index.engine: "cbm"` + binary + work dir | 8 files, ~53 | Yes: first round failed its bar; second round 78.6% top-5 on 70 queries (`CBM_NOTES.md:60`). Retrieval only, no run-level gain shown. |
| Code index, hybrid (embeddings) | same seam | off | `index.engine: "hybrid"` + endpoint | 2 files, ~13 | None (`docs/osa/SEMANTIC.md:46`). |
| Query rewrite seat | inside CBM search | key on, **inert** unless CBM is on (`src/code-index/searcher.ts:76`) | `index.rewrite.enabled` | 3 files, ~12 | 64.3% -> 78.6% (`CBM_NOTES.md:59-60`). |
| Research | step 7 | all on (`cfg:117-128`) | `research.*` | 24 files, ~177 | Live end-to-end runs; no per-module quality or cost verdict. |
| trim-1 | hand-over texts (`pl:1286`, `pl:1384`, step 14) | off (`cfg:144`) | `trim.enabled`, `--trim` | 3 files, ~31 | Yes: removed 0.3-2.8% of a run. Verdict: not worth it. |
| Quote stated rules | intake | off (`cfg:113`) | `--quote-stated-rules` | in intake tests | Yes: "mostly trivial". |
| Process level (light / full) | step 5; changes steps 7, 8, 14, 15 | auto (`cfg:85`) | `--level`, `process.level` | 9 files, ~115 | None. |
| Architecture review | step 9 | on (`cfg:179`) | `agents.lateralArchitecture` | ~20 | None. |
| Implication review | step 9 | on (`cfg:156`) | `agents.implication` | few | None. |
| Red-team review of the spec | step 9 | off (`cfg:162`); naming `roles.redTeam` switches it on (`cfg:664`) | `agents.redTeam` | 3 files, ~17 | None. |
| Fidelity critic | **only inside the spec swarm** (`src/osa/spec-swarm-stage.ts:176-184`) | no key of its own | set `providers.pool` | 1 file, ~6 | None. |
| Spec swarm | replaces step 9 (`pl:1421-1434`) | off, **switched by `providers.pool`** | set `providers.pool` | 4 files, ~59 | None. |
| Research swarm | step 7 (`src/research/stage.ts:237`) | off, **switched by `providers.pool`** | set `providers.pool` | in research tests | None. |
| Spec discussion (arguing agents) | before step 8 (`pl:1403-1408`) | off (`cfg:527`) | `spec.discussion.enabled` | 9 files, ~91 | One trial: 32 of 40 brainstorm replies were refused by the format checks (`docs/osa/DEFAULT_CHANGES.md:809`). Its pilot gate was not run. |
| Pre-mortem | step 15 | **on** (`cfg:288`) | `premortem.mode` | 4 files, ~71 | **None.** The cost is documented (one call of up to 30 min per phase, up to 2 extra phases); the benefit is not. |
| Parallel builders (the swarm) | step 14 (`pl:2274-2368`) | off (`cfg:429`) | `build.parallel.enabled` **and** a passed gate record **and** provider slots | 38 files, ~536 | Numbers are quoted without committed records: 79.5-87% of sequential wall time at 114.5% of the tokens, one 2-hour hang (`DEFAULT_CHANGES.md:644-697`, `docs/osa/swarm-more-parts.md:68-74`). Other docs say it was never run with real providers (`README.md:20`, `bench/README.md:11`). The 75% target was missed. |
| Provider pool / scheduler | everywhere a model is called | off | `providers.pool` | 4 files, ~57 | None. |
| Provider fallback | step 14 | off (`cfg:367`) | `providers.fallback: "auto"` | 3 files, ~26 | None. |
| Token cap | text calls and build turns | off (`cfg:369`) | `providers.maxRunTokens` | 4 files, ~24 | None. |
| Suite gate + baseline | steps 12, 14 | on (`cfg:408`, `:410`) | `tests.*` | 14 files, ~137 | No before/after numbers. |
| Remote test runs (GitHub Actions) | step 14 | off (`cfg:417`) | `tests.runner` | 3 files, ~30 | None. |
| Test scope "touched" | builder prompts | "touched" (`cfg:512`) | `build.testScope` | 3 files, ~18 | "Not yet measured" (`DEFAULT_CHANGES.md:460`). |
| Review during the suite | step 14 | off (`cfg:518`) | `build.reviewDuringSuite` | 3 files, ~17 | None. |
| Reviewer style "adversarial" | reviewer prompt | adversarial (`cfg:201`) | `agents.reviewer.style` | 4 files, ~33 | **Yes, the best evidence in the repository**: 8 seeded-bug tasks twice; the old reviewer left the bug in 16 of 16, the adversarial one fixed 16 of 16; it also edited clean code 6 of 8 times against 2 of 8 (`DEFAULT_CHANGES.md:739`). The raw data is not committed. |
| Application check | step 16 | on (`cfg:189`) | `agents.application` | no file of its own | Ran in the live end-to-end suite only. |
| Turn-level resume | steps 14-15 | always on | `harnessify resume`, `osa_build` | 14 files, ~174 | "Not tried against a real provider" (`docs/osa/IMPROVEMENTS.md:39`). |
| Live progress (`watch`, `status`), monitor | reads files | on (`cfg:559`) | – | 6 files, ~42 | n/a |
| Measurements record | all stages | always on | – | 4 files, ~33 | n/a |
| MCP server | entry point | on demand | `harnessify mcp` | 10 files, ~136 | Used in live runs. |
| Benchmark harness | `bench/`, by hand | – | `node bench/run.ts` | 4 files, ~69 | See the swarm row. |
| Tiers | two unrelated things: abstract model tiers (`src/domain/tiers.ts`, always on) and test tiers (`scripts/`, `src/tiering/tiers.test.ts`) | – | `npm run test:fast` | 1 file | n/a |

### 1.4 What no normal run reaches

"Normal run" = terminal one-shot or the three MCP tools, config at its defaults.

| Never reached | Why | Size (source lines) |
|---|---|---|
| The swarm (`src/osa/parallel-*.ts`, `src/dispatch/part*.ts`, `parts-*.ts`, `combine-record.ts`, `handover.ts`, `seam-check.ts`, worktrees) | off by default; and even when on it needs a gate record that only `evals/sw5/gate.ts` or the bench writes (`src/osa/parallel-gate.ts:129-140`). That script is not in the published package (`package.json:37-42`), and in a development checkout without a fresh `dist/` there is no build stamp, so the gate refuses. **In this checkout the swarm cannot engage at all.** | ~8,200 |
| Spec swarm, research swarm, fidelity critic, fallback | need `providers.pool` | ~900 |
| Spec discussion | off | ~2,100 |
| CBM, hybrid index, query rewrite, `harnessify cbm` | off | ~1,850 |
| trim-1 | off | ~310 |
| Red-team spec review | off | ~250 |
| Remote test runs | off | ~500 |
| Legacy `run` / `drive` / `evidence` | separate commands | ~960 + ~170 in `main.ts` |
| Interactive PRD lock (`lockBabyPrd`, editor support) | the pipeline only auto-locks (`pl:1250`); test-only callers | ~120 |
| Worktree removal and reconcile | no production caller (`src/verify/worktree.ts:358`, `:412`) | ~100 |
| `--from-spec` on the terminal | refused as "not available yet" (`main.ts:385-387`) while MCP uses the same option | 3 |

More than a quarter of the non-test source (about 15,000 of 55,600 lines) is behind a switch that is off by default.

## 2. SEAMS

### 2.1 Combinations tried

All with fake providers, through the real pipeline. Full output: `review/whole-repo/combos/results.md`. Re-run with
`node review/whole-repo/combos/run-combos.ts` (about 45 s). "Swarm" = `build.parallel.enabled` with a passed gate record.

| # | Combination | What happened | Verdict |
|---|---|---|---|
| C01 | Defaults, sequential, 1 phase | Finished. 14 text calls, 3 turns. | as designed |
| C02 | Swarm, 1 phase | Finished. Two builders side by side, one review. The reviewer was one of the two builders; the run reports the review as "different-family" independent and separately warns that the reviewer "is reviewing its own prior work". Both part worktrees were still on disk afterwards. | **fault** (S-8, S-10) |
| C03 | Swarm, 2 phases | Both phases built in parts. Pre-mortem ran once per phase. | as designed |
| C04 / C04s | Swarm or sequential + pre-mortem that keeps confirming a problem | Two fix phases were added (6 more turns), the problem was still open, and the run ended **ok, exit 0** with warnings. Fix phases are always sequential, because their spec has no `Files:` lines. | as designed, but note the cost and the "ok" |
| C05 | Swarm + memory + pre-mortem + stop + resume, second run in a repository | Memory reached the intake and spec prompts, not the builder prompts. **The swarm did not engage at all**: phase 1 was "already started building one part at a time". | **fault** (S-1) |
| C06, C24 | Swarm, second run in a repository that holds an earlier finished build | Same: phase 1 always sequential, with a wrong reason. | **fault** (S-1) |
| C07 | Swarm + token cap (5,000,000) | Swarm refused for every phase: "not used on a run with a token cap". One warning. | by design; contradicts the advice to set a cap |
| C08 | Tiny cap (1,000) | The run **throws** before research; no report object. | minor (B-10) |
| C08b, C23 | Cap reached before or during the build | Turns are refused correctly. When the cap is reached by the last turn: the pre-mortem is skipped, the summary call is refused, **the application check is skipped, and the run ends ok, exit 0, stage "done"**. | **fault** (B-6) |
| C09 | Swarm + light | Swarm refused (by design). Light still ran the architecture review, the decision and the implication review. | inconsistent (P-6) |
| C10 | `providers.pool` set, swarm build off | The spec reviews changed: the research swarm, the spec swarm, a fidelity critic and a merge call ran in place of the sequential reviews. Nothing in the config names these. | hidden switch (K-2) |
| C11 | Spec discussion + pool + swarm | The discussion fell back (the fake debaters do not answer in its format), then the spec swarm ran over the one-agent spec, then the build ran in parts. Finished. | as designed; see P-4 for the real-reply case |
| C12 | Swarm + cancel during a part + resume | Cancel returned a report (exit 25). Resume rebuilt only the cancelled part, then combined and reviewed. Finished. | works |
| C13 | Sequential + cancel during a builder turn + resume | Cancel **throws** `RunCancelledError` instead of returning a report. Resume finished. | works; inconsistent with C12 (B-10) |
| C14 | Swarm run stops, resumed with the swarm switched off | Refused, exit 23, "cannot be carried on as one builder. Nothing was changed." | clear and safe |
| C15 | Sequential run stops at the reviewer, resumed with the swarm switched on | Carried on sequentially at the reviewer turn. Finished. | works |
| C16 | Swarm, 2 phases, pause after phase 1, resume | Phase 2's parts were built, then the combine **refused**: "The main repository has staged files outside .osa". The build cannot go on. | **fault** (S-2) |
| C16s | The same, sequential | Finished. (The paused run's summary file was folded into the next builder's first commit.) | works, with a side effect |
| C17 | Swarm + part reviewers + pool of 2 | Finished: each part reviewed by the other provider, then a combined review. | works |
| C18 | Swarm + a failing test suite, then the tests are fixed and the build resumed | First run stops with "all work is kept and it can be carried on". The resume is **refused**: "An earlier combined-review attempt of phase 1 committed … does not run a second review". | **fault** (S-7) |
| C18s | The same, sequential | Resume re-ran the suite, passed, finished. | works |
| C19 | Sequential + cancel during the reviewer + resume | Pre-mortem ran exactly once (on the resume). Finished. | works |
| C20 | Swarm + fallback + pool | Finished (no failure was injected, so the fallback itself was not exercised). | not conclusive |
| C21 | Swarm with every optional feature off | Finished with 4 text calls. | works |
| C22 | Resume of a run that had already finished | The application check ran again, memory was written again, and a second summary commit was made. | minor fault (B-7) |

Not tried, and why: the spec discussion with replies in its real format (needs scripted debaters; its own tests cover it); remote test runs (needs a
fake `gh`); a fallback after a real provider failure; anything with real models.

### 2.2 Features that undo, repeat or contradict each other

1. **The spec discussion is re-argued by the reviews that follow it.** After the debaters settle the design and a writer writes the spec, the
   architecture review (or the spec-swarm merge) runs anyway and may replace `context.md` and the spec wholesale (`pl:1408`, `pl:1428`,
   `pl:1436-1470`). The discussion's own "settled point" checks ran before that and are not run again. Both later prompts tell the planner "you wrote
   the draft" (`src/osa/spec-merge.ts:99-100`) when the discussion's writer may have. (P-4)
2. **The token cap and the swarm exclude each other** (`src/osa/parallel-decision.ts:91`, C07). The swarm carries its own, unreachable, cap code
   whose header says the opposite (`src/dispatch/parts-swarm.ts:2`, `:187-225`).
3. **Light and the swarm exclude each other** (by design, C09), but light still runs up to four sequential spec-review calls (P-6).
4. **`providers.pool` is three switches in one** (C10): provider slots for the build, the spec swarm (`pl:1421`) and the research swarm
   (`src/research/stage.ts:237`). A person who sets a pool to let two builders run side by side also changes how the spec is reviewed.
5. **Pre-mortem fix phases undo the swarm**: a fix phase's spec never has `Files:` lines, so it is always sequential (C04).
6. **KStack's own commits are mistaken for agent work.** Phase boundaries are found by commit message, so the commit that moves an old
   `BUILD_COMPLETE.md` aside (S-1) and the summary commit of a paused run (S-2) both count as "the phase already started".
7. **Two per-part review flows** (`src/dispatch/part-early-review.ts`, `part-reviewer.ts`), with a warning when both are set (`pl:2278-2281`), and
   **four different endings after the merge** (full review, model seam check, deterministic check plus a narrowed turn, code-made hand-over).

### 2.3 Two implementations of one thing

| Thing | Copies | Keep |
|---|---|---|
| "What state is this run in?" | `readRunSnapshot` (`src/cli/harnessify/run-store.ts:196`, 4 states, stage from `progress.json`) and `runStatusWithoutSeats` (`src/mcp/tools/osa.ts:1300`, 7 states, stage from an event table). At the gate one says "awaiting confirmation / spec", the other "running / agents". | the MCP one, moved out of `mcp/` |
| Result file | `cli-result.json` and `mcp-result.json`, same shape | one |
| Run launcher | `runForeground` (`control.ts:108`) and `launchRunJob` (`osa.ts:795`) | one `startRun` |
| Owner of a run | `cli-run.json` (pid, host) and an in-memory map (`osa.ts:482`) | one durable owner record |
| Cancel | file poll and in-process abort | abort in process; the file as the cross-process request |
| Event-log readers | six ad-hoc parsers (`osa.ts:317`, `:657`, `:912`; `pl:856`; `run-store.ts:122`, `:181`) plus `EventTailer` | one typed reader |
| Resume mechanics | `src/dispatch/turn-resume.ts`, `turn-resume-parts.ts`, the review-attempts file (`src/osa/parallel-phase.ts:245-292`), and the phase-level soft reset (`build-resume.ts:264-266`) | leave for now (see "would not do") |
| Schedulers | the run's (`pl:1034`) and a second one per parts phase (`parts-swarm.ts:270`) | the run's |
| Seat and model choice | about 30 keys: `providers.pair`, `seatModels`, `models`, `modelOverrides`, `planner`, `rolePins`, `builderModel`, `reviewerModel`, `pool[].model`, `roles.*`, `agents.*Provider/*Model`, `premortem.provider/model`, `research.researcher/crossChecker`, `spec.discussion.seats/writer`, `index.rewrite.provider/model` | `roles.*` as the one documented way; the rest as internals |
| Risk settings | two top-level sections, `process` and `level` (`cfg:83-101`) | one |
| Near-identical files | `src/osa/test-scope.ts` and `review-during-suite.ts` | one helper |

### 2.4 State written by one part and misread by another

- **`events.jsonl` is both the display stream and the resume database** (1.1 above). A caller that passes its own event sink replaces the file sink
  (`pl:1039`); the run then writes no log, and afterwards status says "awaiting confirmation" and resume finds no finished phase. I hit this in the
  first version of the combination harness, and the entry-point review reproduced it. Today only tests inject a sink; an in-process ACP agent is the
  first real caller that would. (E-4)
- **A terminal run is invisible to the MCP side** and the other way round: MCP reads only `mcp-result.json` and its own memory (`osa.ts:904-917`).
  A terminal run that is alive is shown as "interrupted", and `osa_build` will start a second pipeline on it. (E-1)
- **The token total** is written to `token-totals.json` at the normal end of a session (`pl:2455`) and never read back into the cap (`pl:1034`). (B-3)
- **The measurement record says `parallel_parts: false` for every run** (`src/osa/measurements.ts:243`, never set elsewhere), and the part builders'
  turns live in the worktrees' own ledgers, which the measurement sync never reads (`pl:643-660`). The benchmark reads this record. (S-9)
- **The suite gate treats any path under a top-level `runs/` as "not code"** (`src/osa/suite-gate.ts:54-58`), because KStack keeps its own tracked
  files there. A project with its own `runs/` folder gets test results reused across real code changes. (B-8)
- **The roles table shown to the person is computed without the pool** (`src/osa/roles.ts:92-108`), while the spec swarm routes the same roles
  round-robin over the pool (`src/osa/spec-swarm-routing.ts:58-71`). (P-3)

### 2.5 Cost caps that miss calls

The cap is `providers.maxRunTokens`. Counting is by estimate (characters / 4 for most providers).

- **Reset on every session** (B-3): plan, spec and build started as separate calls, and every resume, each get the full budget.
- **Not counted:** the provider probes (`pl:791`); everything run through legacy `run` / `drive`; most of the real usage of a build turn on Kiro,
  OpenCode, Copilot and Antigravity, where only the prompt and the printed output are counted (`src/osa/tokens.ts:346-366`; not run, SUSPECTED).
- **Not stopped:** a turn or call already running; the one or two calls inside a pre-mortem that started under the cap (`pl:1111`,
  `src/premortem/stage.ts:148`). This is bounded and, I think, acceptable.
- **Counted and refused correctly** (C08b, C23): every build attempt including retries, fallback, fix turns; every pipeline text call.
- **When the cap is reached the run can still end "ok"** with the final check skipped (B-6).

There is no cap on time or on the number of phases a pre-mortem may add beyond `premortem.fixPhases` (default 2).

### 2.6 Safety checks that one path skips

| Check | Skipped where |
|---|---|
| Planted-instruction scan of the spec | the sequential architecture rewrite (`src/osa/spec.ts:616-644`), while the first draft (`spec.ts:364`) and the swarm merge (`spec-merge.ts:188`) are scanned (P-1) |
| Screening of outside text before it enters a prompt | cross-check output from a browsing model (`src/research/stage.ts:338`, `spec.ts:179`); implication and red-team text written into the approved spec (`src/agents/implication.ts:101`, `red-team.ts:202`); project memory in the spec prompt (`spec.ts:181`); `--file` attachments in intake (`src/osa/intake.ts:131-134`) (P-2) |
| Review and light risk check of the last change | with `build.reviewDuringSuite`, a fix turn that runs after the review (B-1) |
| Scratch-file guard of the adversarial reviewer | a reviewer attempt that failed and was re-run (B-9) |
| PRD-unchanged check | between the turns of a phase: only at phase edges (`pl:2168`, `pl:2176`). A builder that edits the PRD is caught after the reviewer has read it. Design gap, not a defect. |
| Everything the pipeline adds | legacy `run` / `drive` (1.2) |
| Commit-neutrality and artifact checks | any attempt whose provider call failed (`src/dispatch/turn.ts:328-330`); its commits stay unless a later attempt rewinds over them (SUSPECTED, not run) |

Checks I looked for a gap in and did not find one: the approved spec against the built spec (hashed after every rewrite, `pl:1523-1532`, re-checked
after the yes and before the build); the PRD hash kept in process memory; the per-part checks inside worktrees (each part runs an ordinary
`runDispatch`); the gate record that an agent could forge inside the project (ignored; existing test).

### 2.7 Retry, resume and cancel across features

What works (run): cancel and resume of a builder turn, sequential (C13) and in parts (C12); cancel during the reviewer (C19); resume across a
changed swarm setting (C14, C15); the run lock is released on cancel in every case tried.

What does not:

- A phase built in parts has **six stop points it can never be carried on from**, and by design it cannot fall back to sequential either
  (`pl:2319`): S-2, S-3, S-4, S-5, S-6, S-7 below.
- `harnessify resume` runs **without** the cancel watcher and owner record (E-3): the resumed build cannot be cancelled and `status` shows "failed"
  while it runs.
- A terminal run whose process died is "running" for ever (E-2).
- One turn can spawn up to 10 provider processes in the worst case (1 first attempt, 2 session rejections, 3 network re-runs, 2 hand-over repairs,
  1 fallback, 1 continuity retry; `src/dispatch/run-loop.ts:1867-1985`, `:2150-2164`), and each resume grants these again (SUSPECTED, B-11).
- The opposite error: a network re-run is counted as "the corrective attempt is spent" (B-4).

## 3. BUGS

Status: CONFIRMED-run = I ran it. CONFIRMED-sub = an area review ran it with the named script in `review/whole-repo/repros/`. CONFIRMED-read =
established by reading only. SUSPECTED = not run.

**No BLOCKER was found for a normal run at the default settings.** E-1 and E-4 become blockers the day a second front end (ACP) runs beside the
terminal or injects its own event sink.

### Build core

| Id | Sev | Status | Where | Defect and repro |
|---|---|---|---|---|
| B-3 | IMPORTANT | CONFIRMED-read | `pl:1034`, `pl:2455`; `src/dispatch/scheduler.ts:136-141`; `cfg:368` | The token cap ("for one whole run") starts from zero in every session. Repro: set `providers.maxRunTokens`, run to the gate through `osa_spec`, then `osa_build`: the usage before the gate is not counted. |
| B-4 | IMPORTANT | CONFIRMED-sub, and re-run by me (`agentA-specfix-budget.ts`) | `src/dispatch/run-loop.ts:687-694`, `:1429`, `:1597` | One network drop on the reviewer turn uses up the one corrective "fix the mapping" attempt: the build stops with exit 27 where it would otherwise repair itself. The same count removes the test-fix turn after two resumes. Default path. |
| B-5 | IMPORTANT | CONFIRMED-sub (`agentA-fix-resume-note.ts`) | `run-loop.ts:1840`, `:1859`; `src/dispatch/turn-resume.ts:72-86` | A fix turn resumed in a new session is told only "you are resuming"; the instruction to fix the failing tests and the path of the test log are gone. |
| B-6 | IMPORTANT | CONFIRMED-run (C23) | `pl:2408-2409`, `pl:2488-2494` | When the cap is reached at the end of the build, the application check is skipped and the run reports ok, exit 0, stage "done". |
| B-1 | IMPORTANT (needs `build.reviewDuringSuite`, off by default) | CONFIRMED-sub (`agentA-rds-fix-resume.ts`) | `run-loop.ts:1724-1740`, `:1557-1559`, `:1504-1510`; `turn-resume.ts:383-405` | A fix turn that ran after the overlapped review is never reviewed or risk-checked; the resume accepts the phase with no provider call. |
| B-2 | IMPORTANT (same setting) | CONFIRMED-sub (`agentA-rds-retry.ts`) | `run-loop.ts:2152-2157`; `src/osa/suite-gate.ts:172-178` | A reviewer continuity retry marks a passing suite "cancelled"; a fix turn is spent and the phase ends exit 26. |
| B-7 | MINOR | CONFIRMED-run (C22) | `pl:2374`, `pl:2410-2430`, `pl:2477`, `pl:2482` | Resuming a run that already finished repeats the application check, writes memory twice and makes a second summary commit. |
| B-8 | MINOR | CONFIRMED-sub | `src/osa/suite-gate.ts:54-58`; `src/osa/light-risk-check.ts:6` | Changes under a project's own `runs/` folder count as "same code" for test reuse and are skipped by the light risk check. |
| B-9 | MINOR | CONFIRMED-sub (`agentA-scratch-retry.ts`) | `src/dispatch/turn.ts:261-262`, `:328-330` | The reviewer's throwaway repro script is committed when the attempt that wrote it failed and was re-run. |
| B-10 | MINOR | CONFIRMED-run (C08, C12, C13) | `pl:384-390` | A stop is sometimes a report and sometimes an exception: cancel in parts returns exit 25, cancel in a sequential turn throws, a cap stop before research throws. Every front end must handle both. |
| B-11 | MINOR | SUSPECTED | `run-loop.ts:2150-2152` | Retry budgets are not checked against the ledger, so each resume grants them again. |
| B-12 | MINOR | SUSPECTED | `src/osa/step14.ts:74-90` | Step 14 reads every hand-over record in the phase folder, including attempts that were reset away. |
| B-13 | MINOR | SUSPECTED | `src/util/exec.ts:842-847`; `src/dispatch/failure-kind.ts:136-140` | A cancelled turn whose pipes stay open 5 s is labelled "CLI missing", which is a kind the fallback acts on. |

### Swarm (parallel builders)

| Id | Sev | Status | Where | Defect and repro |
|---|---|---|---|---|
| S-1 | IMPORTANT | CONFIRMED-run (C06, C24) | `pl:2035-2039` then `pl:2143-2149`; `pl:550-561` | In any repository that holds an earlier finished build, phase 1 is never built in parts. The commit that moves the old `BUILD_COMPLETE.md` aside lands after the "initial phase context" commit, so the phase looks "already started". The warning gives that wrong reason. Repro: run twice in one repository with the swarm on. A fresh benchmark repository never shows this. |
| S-2 | IMPORTANT | CONFIRMED-run (C16; C16s as control) | `pl:2477`; `src/osa/build-resume.ts:264-266`; combine check in `src/dispatch/parts-combine.ts:284-293` | Pause after a phase, then resume, with the swarm on: the paused run's summary commit is "folded back" and left staged; the next phase's parts are built and then the combine refuses. |
| S-7 | IMPORTANT | CONFIRMED-run (C18; C18s as control) | `src/osa/parallel-phase.ts:251-270`; `run-loop.ts:1722-1740` | A phase built in parts that stops because the tests fail says "can be carried on", and the resume is refused for good. Way out today: a hand-made `git reset --hard <merge>`, which nothing tells the person. |
| S-6 | IMPORTANT | CONFIRMED-sub (existing test `parallel-phase.test.ts:729` plus reading) | `parallel-phase.ts:251-256`; `pl:2194-2228`; `build-resume.ts:53` | The combined review passes, then the run stops before `step14_done` (the window holds the whole pre-mortem call): every resume is refused. The sequential path recovers from the same window. |
| S-3 | IMPORTANT (needs `partReviewers`) | CONFIRMED-sub (`agentB-repro1.ts`) | `src/dispatch/part-reviewer.ts:176-196`; `part-early-review.ts:169-173` | Cancel during a part reviewer leaves its half-made edits in a part recorded "built"; every later combine is refused. |
| S-4 | IMPORTANT (needs `installCommand`) | CONFIRMED-sub (`agentB-repro3.ts`) | `src/dispatch/parts-run.ts:324-326`, `:238-239` | A cancel, timeout or network failure during the install records the part "failed", which is final. |
| S-5 | IMPORTANT (narrow window) | CONFIRMED-sub (`agentB-repro2.ts`) | `src/verify/worktree.ts:169-171`, `:307-313` | Cancel during `git worktree add` records the entry "kept"; the part can never be created or reused. |
| S-10 | IMPORTANT | CONFIRMED-run (C02) | `pl:1096`, `pl:1099`, `pl:1642`; `src/dispatch/parts-review.ts:62-113` | With two providers, the combined reviewer of a swarm phase is one of its builders. The report's `review` field and the `review_independence` event still say "different-family", while a separate warning says the reviewer reviews its own work. |
| S-9 | IMPORTANT for the benchmark | CONFIRMED-read | `src/osa/measurements.ts:243`; `pl:643-660`, `pl:2232` | Measurements record `parallel_parts: false` always and miss every part builder turn. I did not check how far `bench/lib/measure.ts` depends on these fields for real runs. |
| S-8 | MINOR | CONFIRMED-run (C02, C12) and grep | `src/verify/worktree.ts:358`, `:412` | Part worktrees (with their installed dependencies) and branches are never removed; the removal code has no production caller. |
| S-11 | MINOR | SUSPECTED | `pl:2307` | After resuming a build that started light, every later full phase is refused parts with the reason "light run". |
| S-12 | MINOR | CONFIRMED-read | `src/osa/parallel-gate.ts:87-90`, `:129-140`; `package.json:37-42` | The gate cannot be passed from an installed package (the gate script is not shipped), nor in a checkout without a fresh `dist/`. |

### Plan, research and spec

| Id | Sev | Status | Where | Defect and repro |
|---|---|---|---|---|
| P-1 | IMPORTANT | CONFIRMED-sub (`agentD-demo.ts`) | `src/osa/spec.ts:616-644` against `:364` and `spec-merge.ts:188` | The architecture rewrite of the spec skips the planted-instruction scan: a revised spec containing `curl … \| sh` is written and goes to the gate; the same text is rejected in a first draft. |
| P-2 | IMPORTANT | CONFIRMED-sub (same script) | see 2.6 | Cross-check output, implication and red-team text, project memory (spec prompt) and `--file` attachments reach prompts or the approved spec unscreened. |
| P-3 | IMPORTANT | CONFIRMED-sub (same script) | `src/osa/roles.ts:92-108`; `spec-swarm-routing.ts:58-71`; `spec-swarm-stage.ts:93-99` | With a pool, the roles table told to the person is wrong for the spec reviewers; `agents.*Model` without a provider is dropped. |
| P-4 | IMPORTANT (design) | CONFIRMED-read | see 2.2 item 1 | The discussion's result is re-argued and can be overwritten. |
| P-5 | MINOR | CONFIRMED-read | `pl:1590`, `pl:1609-1610` | Red-team additions are not in the report, the saved state or the approval text; criteria it adds can later fail the application check unseen. |
| P-6 | MINOR | CONFIRMED-run (C09) and read | `pl:1404`, `pl:1436-1521`; `src/research/stage.ts:237` | Light still runs the sequential spec reviews and the research swarm; it skips the discussion without a warning. |

### Entry points, events and state

| Id | Sev | Status | Where | Defect and repro |
|---|---|---|---|---|
| E-1 | IMPORTANT now, BLOCKER for a second front-end process | CONFIRMED-sub (`agentC-e3.ts`), with one caveat | `src/mcp/tools/osa.ts:904-917`, `:1468-1487`, `:1025`, `:1112` | A run alive in another process is reported "interrupted", and `osa_build` starts a second pipeline on it (phases dispatched again, HEAD moved, the first run then failed). Caveat: the test used a fake dispatch, which skips the run lock; with real turns the lock should stop the second build's first turn, but the soft reset and the writes before it still happen. |
| E-3 | IMPORTANT | CONFIRMED-sub (`agentC-e2.ts`) | `src/cli/harnessify/control.ts:336-368` against `:108-139` | `harnessify resume` builds without the foreground wrapper: no cancel, no owner record, a stale result file. During the resumed build `status` says "failed" and `cancel` refuses. |
| E-2 | IMPORTANT | CONFIRMED-sub (`agentC-e3.ts`) | `src/cli/harnessify/run-store.ts:74-75`, `:207`; `index.ts:109-112` | A terminal run whose process died is "running" for ever and `resume` refuses it. Workaround: `cancel` first. |
| E-4 | IMPORTANT for ACP | CONFIRMED-run (my first harness) and CONFIRMED-sub | `pl:1039` | Passing an event sink replaces the file log; resume and status then misread the run. |
| E-5 | IMPORTANT for front ends | CONFIRMED-read (grep) | `src/osa/events.ts:62` | `run_finished` is declared and never emitted. There is no event for the end of a run, a cancel, an error, the start of a stage or phase, the start or end of a turn, or an approval request. |
| E-11 | IMPORTANT (cost) | CONFIRMED-read | `src/cli/harnessify/index.ts:113-118`; `main.ts:385-387` | From the terminal, a "no" at the gate, a `--yes` refusal for risky items, or `--stop-after-spec` cannot be continued: the next run pays for research and spec again. MCP can continue the same run. |
| E-6 | MINOR | CONFIRMED-sub | `pl:1057-1066` | A caller that supplies its own gate is still refused unless it also claims an interactive terminal. The default gate prints the plan to stdout even with `--yes` (`pl:1757`, `pl:1794`), which would corrupt a stdio protocol. |
| E-7 | MINOR | CONFIRMED-read | `osa.ts:808-826`; `pl:1022` | Feature flags given on the command line are not saved; a resumed build runs without them. |
| E-8 | MINOR | CONFIRMED-read | `src/mcp/tools/run.ts:25`; `osa.ts:565-573` against `main.ts:941`, `:1031` | MCP results and error stacks are not redacted; the terminal redacts the same content. |
| E-9 | MINOR | CONFIRMED-sub | `osa.ts:1231`; `src/osa/lock.ts:238` | `osa_status` shows stage "locked" for all of phase 1: `prd_locked` is emitted for the plan lock and again for the build approval, and nothing tells them apart. |
| E-10 | IMPORTANT | SUSPECTED | `osa.ts:968`, `:1106`; `pl:1283` | Nothing stops two processes from running pre-build stages (which commit) in one repository; the run lock is taken only at dispatch. |

### Settings and tests

| Id | Sev | Status | Where | Defect |
|---|---|---|---|---|
| K-1 | MINOR | CONFIRMED-read | `cfg:107`, `src/osa/lock.ts:95`; `cfg:209` | `intake.autoLockWhenNoRisky` and `index.embedder` are read by nothing. The README lists the first as a working setting (`README.md:137`). |
| K-2 | IMPORTANT (surprise) | CONFIRMED-run (C10) | `pl:1421`; `src/research/stage.ts:237` | `providers.pool` silently switches on the spec swarm, the research swarm and the fidelity critic. |
| T-1 | MINOR | CONFIRMED-run | `src/cli/harnessify/watch-e2e.test.ts:12` | `npm test` fails on a clean checkout: one test needs `dist/`, which only `npm run build` makes. |
| T-2 | MINOR | CONFIRMED-run twice here (once in the full run, once alone); cause not established | `src/dispatch/no-progress-stop.test.ts:229` | "a spinning grandchild is killed with the turn's process group" fails in this container (it runs as root in a sandbox). It may be this environment and not the code; `docs/osa/FLAKY_TESTS_2026-12-23.md` is the place to compare. |

## 4. DEAD WEIGHT

Method: a static import graph from the entry points, a symbol-level reference count, and `tsc --noUnusedLocals` once
(`review/whole-repo/repros/graph.mjs`, `exports.mjs`, `ko_run.mjs`). The headline: **the source is tightly connected. The weight is in tracked
data, the legacy commands and the plug-ins that are off, not in orphan files.**

### 4.1 Could go now (high confidence)

| Item | Evidence that nothing uses it | Saved |
|---|---|---|
| `runs/` at the repository root (15 old run folders) | no code or test reads these ids; `evals/sw5/estimate.ts:32-35` cites three as prose only | 196 files, 3.3 MB, ~22,000 lines. Add `/runs/` to `.gitignore`. |
| `evals/code-search/results/*.json` | nothing reads them; only two `.md` summaries are cited | 13 files, 3.6 MB |
| `docs/previous-builds/` | written by the pipeline in *target* repositories; nothing reads these three | 170 lines |
| `evals/redteam/live-result.json`, `docs/adaptation-signals.md` ("Nothing here is built"), `scripts/code-search-embed-eval.ts`, `scripts/report-tables.mjs` | no reference from code, `package.json`, CI or a current doc | ~570 lines |
| Interactive PRD lock: `lockBabyPrd` (`src/osa/lock.ts:107`), `makeTerminalLockIO`, `parseLockAnswer`, `resolveEditorCommand` (`src/osa/terminal.ts:11-60`), `runInteractive` (`src/util/exec.ts:1015`), and the dead key `intake.autoLockWhenNoRisky` | test-only callers; the pipeline only auto-locks (`pl:1250`) | ~120 source + their tests |
| `src/agents/spec.ts` | imported by two tests only | 78 |
| YAML *reader* (`parseBlock`, `fromYaml`, `parseScalar`, `splitEntry` in `src/research/yaml.ts`; `readOutlineFiles`) | production only writes YAML | ~130 |
| Small dead symbols: `SetupError`, `PreflightError`, `TierWeldingError` (`src/domain/errors.ts`), `hasLiveParser`, `parseIntakeReply`, `levelOf`, `otherExecutorProvider`, `listProjects`, `isProcessAlive`, `isPidAlive`, `hasRiskyAssumption`, `effectiveTurnLimits`, `riskNoteLines`, `premortemNotes`; 7 unused locals | no reference outside tests | ~120 |
| The unreachable token-cap code in the swarm (`src/dispatch/parts-swarm.ts:187-225`, `:473-504`) and its test | a cap refuses parts before this code can run | ~80 + test |
| `index.embedder` (`cfg:209`); the `--from-spec` stub (`main.ts:385-387`); the duplicate `test:full` script | see K-1; `package.json:45-46` | few |
| Test helpers that ship in the published package: `src/adapters/conformance.ts`, `src/cli/harnessify/fixtures.ts` | only tests import them; `tsconfig.build.json:21` excludes only `*.test.ts` | rename, do not delete |
| `src/code-index/eval-score.ts` and its test | used by `scripts/` only | move to `scripts/lib` (206 lines out of `src`) |

Total now: about 500 lines of source, about 300 of tests, about 700 of scripts and docs, and **about 6.9 MB / 155,000 lines of data**.

### 4.2 Could go after a decision

| Item | Evidence | Saved | My view |
|---|---|---|---|
| Legacy `run` / `drive` / `evidence`, terminal and MCP: `src/cli/run.ts`, `drive.ts`, `evidence.ts`, `src/mcp/tools/run.ts`, `drive.ts`, `evidence.ts`, `src/mcp/temp-config.ts`, `src/dispatch/acceptance.ts`, `examples/toy-build/` | the one-shot path imports none of these files; all eight die whole in the knock-out | ~1,130 source, ~2,500 tests after the `RunConfig` schema tests are moved to `src/domain/` | Remove. They skip every protection (1.2) and are a second, unprotected way to run agents. |
| trim-1 (`src/trim/*`, `evals/trim/`) | off; measured at 0.3-2.8% | ~310 source, ~650 tests | Remove the engine, keep the no-op seam (40 tests import it). |
| Quote stated rules | off; measured "mostly trivial" | small | Remove. |
| Hybrid index and embeddings (`src/code-index/hybrid.ts`, `src/research/net/embeddings.ts`) | off; never measured | ~270 source, ~220 tests | Remove or measure; nothing in between. |
| CBM (`src/code-index/cbm/*`, `src/cli/cbm-cmd.ts`, `src/research/net/cbm-download.ts`, rewrite seat, `evals/code-search`) | off; measured for retrieval only | ~1,575 source, ~900 tests | Keep for now: it has the only real retrieval numbers. Decide after one run-level measurement. |
| One of the two per-part review flows (`part-early-review.ts`, 189 lines, `overlapReview`) | superseded by `partReviewers` with a warning (`pl:2278-2281`) | ~190 + tests | Remove the older one once the swarm is stable. |
| Worktree removal (`removePartWorktree`, `reconcileWorktrees`) | no production caller | ~100 | **Do not remove: wire it in** (S-8). |

### 4.3 Should stay although it looks unused

- The `osa` command name, the `.osa/` folders, `OSA_*` environment variables and "OSA run" commit messages: saved runs and existing MCP
  registrations depend on them (`docs/RENAME.md`). Renaming them would break resume of every old run.
- `fromSpec` in the pipeline: the terminal flag is a stub, but MCP `osa_build` uses it.
- `writeParallelGate`, `MemoryEventSink`, `writeBuildStamp`: called only from `evals/sw5`, `bench` and the build script, which the import graph
  from `src/` cannot see.
- The test seams in `src/mcp/tools/osa.ts` (`waitForJobs` and friends), `clearSearchCache`, `withLiveContext`.
- All six provider adapters: all are registered (`src/adapters/registry.ts:20-25`).
- The golden files and the spec-discussion reply fixtures: each is read by a test.
- `evals/sw5/`: it is the only installer of the swarm's gate. It is also outside `npm test` and the typecheck; it should be brought in, not removed.
- Schema versions and the "older run" branches in the pipeline (`pl:458-470`, `pl:816`): they are what lets an old run be carried on.

### 4.4 Tests

80,000 lines of tests against 55,600 of source. I found no copy-paste duplication (2 repeated titles in 3,617). The layered duplication is in the
legacy commands (4.2). 163 test files (34,500 lines) are scenario suites around `run-loop.ts` and `pipeline.ts` with no single subject file; I could
not show redundancy among them mechanically and I would not cut them on impression.

## 5. Docs that are wrong

| Doc | Verdict | What the code contradicts |
|---|---|---|
| `README.md` | partly stale | `:137` lists the dead `autoLockWhenNoRisky`; `:494` says `maxParts` "up to 2" (code: 1 to 5, `cfg:434`); `:20`, `:494` "never been run with real providers" against `docs/osa/DEFAULT_CHANGES.md:644-697`; `:253` "five tools" (six providers, `src/domain/run.ts:40`); `:523` omits MCP tools `osa_cancel`, `memory_save`, `memory_search`; `:334-338` omits the `hybrid` engine; `:136-163` "these are the defaults" omits the pre-mortem, process level, global memory, fallback, spec. The spec swarm, research swarm and fallback are not documented for users anywhere. `watch`, `status`, `resume`, `cancel` exist but `--help` lists none (a code gap). |
| `docs/osa/CURRENT_STATE.md` | obsolete: archive | Version, Node floor, "does not author specs", three providers, 540 tests, "no `osa` command", the whole "absent" table. It cites `OSA_DIRECTIVE.md`, which is not in the repository. `README.md:545` still points readers to it. |
| `docs/osa/PARALLEL_PARTS.md` | obsolete as a description | `:57`, `:81` say "NO-GO … leave the parallel path unbuilt"; it is built. File headers in `src/dispatch/parts-swarm.ts:6`, `parts-run.ts:2`, `parts-review.ts:2` say "not wired into the pipeline"; they are. |
| `bench/README.md`, `docs/bench/CAPABILITIES.md` | partly stale | "never run with real providers"; "needs two different providers" against the one-provider `--seats` mode. |
| `docs/osa/DEFAULT_CHANGES.md` | the best current source, but contradicts itself | `:390` "never run" against `:644`, `:697`, `:755` (real numbers); `:297` repeats the NO-GO. |
| `docs/TESTING.md` | partly stale | "about 3,200 tests" (3,691 ran); slow-test threshold "10 s" (manifest: 5 s). |
| `docs/RENAME.md` | accurate for OSA -> Harnessify | Silent on KStack: the name **KStack appears nowhere in the tree**. `package.json` is `@kaide-labs/harnessify`, its URLs point to `Kaide-LABS/harnessify`, its description names three CLIs. |
| `docs/modernization_log.md` | obsolete | defers to an `OSA-PRD.md` that is not in the repository. |
| `docs/osa/CBM_NOTES.md` | accurate; section 5 superseded by section 6 | `src/features/features.ts:81` still tells the old "missed its bar" story. |
| `src/features/features.ts:1`, `CONTRIBUTING.md` | wrong claim | "each feature has exactly one switch": CBM needs three keys, the swarm needs a key plus a gate record plus slots, and three features have no key at all. |
| `docs/osa/CONFLICTS.md`, the `spec-discussion-*.md` files, `swarm-*.md`, `IMPROVEMENTS.md`, `PLANNER_REPAIR_*`, `FLAKY_TESTS_*`, `archive/*` | historical records: keep as they are | They promise `docs/osa/spec-discussion-results.md`, which does not exist. |
| `docs/osa/MEASURING.md`, `PREMORTEM.md`, `MEMORY.md`, `SEMANTIC.md`, `INDEPENDENCE.md` | accurate where checked | – |

Dangling references in source comments: `OSA_DIRECTIVE.md` (25 files, including `cfg:2`), `docs/osa/TEST_REPORT.md` (moved to `archive/`),
`docs/osa/memory-phase1` and `-phase2` (only phase 3 exists), and `PHASE_<n>_SPEC.md §…` about a thousand times. They explain where a rule came
from, but the documents are gone. `docs/osa/REMOTE_TESTS.md` was only scanned, not checked.

## 6. TARGET SHAPE

### 6.1 What is good and should be left alone

- **The layering**: `domain/` (schemas and pure types), `ports/`, `adapters/` (one file per provider CLI), `util/exec.ts` as the only place that
  starts a process, `verify/` for git and preflight. The boundary rules are checked by code (`harnessify doctor --boundary`).
- **Injected collaborators**: every outside effect of the pipeline is a dependency (`pl:218-270`). That is why 28 combinations could run in 45
  seconds with no model. Keep this property above all.
- **The sequential turn loop** (`src/dispatch/run-loop.ts`, `turn.ts`): large, but its checks apply uniformly to every kind of attempt (2.6).
- **Fail-soft side channels**: measurements, memory and the event log never change a run's outcome.
- **The approval binding**: hash of the PRD and of the spec, checked three times. I could not break it.
- **Two runtime dependencies** (`zod` and the MCP SDK).

Do not restructure these.

### 6.2 What to change

The fault is not the folders. It is that **there is one pipeline function of 1,500 lines and three partial owners of "a run"** (the terminal
wrapper, the MCP job map, and the pipeline itself), and that features attach by `if (config.x)` inside that one function.

The simplest shape that keeps everything of value:

```
front ends (thin)          cli/            mcp/            acp/  (feat/acp)       later: tui/
                              \              |               /
one door                    run/session.ts   startRun(request, hooks) -> RunHandle
                                             RunHandle = { runId, events (subscribe), approve(decision), cancel(), done }
one owner of run state      run/store.ts     everything under .osa/runs/<id>/: owner record (pid, host, front end),
                                             ONE result file, the typed event log (write, tail, read), the run index,
                                             ONE status reader (the state machine now in mcp/tools/osa.ts)
stages (each a function     run/stages/      plan.ts   intake, level, lock                      (pl:1117-1283)
of a RunContext)                             spec.ts   research, spec, reviewers, gate record   (pl:1289-1620)
                                             approve.ts the gate                                (pl:1729-1869)
                                             build.ts  resume plan, drive, per-phase hooks      (pl:1887-2401)
                                             finish.ts application check, summary, memory       (pl:2403-2513)
the build engine            dispatch/        as today, plus dispatch/parts/ holding what is now
                                             src/osa/parallel-*.ts and src/dispatch/part*.ts
optional features           three lists, not a plug-in framework:
                              spec reviewers   (architecture, implication, red team, fidelity; run one by one or together)
                              after-phase checks (pre-mortem)
                              context sources  (memory, code index)
unchanged                   domain/ ports/ adapters/ verify/ util/ research/ memory/ code-index/ premortem/ agents/
```

What each owns:

- **`run/session.ts`** owns the life of one run in one process: the run id, the cancel scope, the scheduler and token cap, the event sink, and the
  order of the stages. It is the *only* caller of the stages. Terminal, MCP and ACP differ only in how they render events and how they answer
  `approve`.
- **`run/store.ts`** owns the files. Nothing else parses `events.jsonl`. It refuses to start a run that another live process owns.
- **Stages** take a `RunContext` (config, seats, sinks, scheduler, paths) and return a typed result that is also what gets saved for resume. The
  stop-and-continue flow MCP needs then becomes "run the stages up to X, save; later load and run from X", which is what `fromDraft` / `fromSpec` /
  `resumeBuild` already mean, spread through one function today.
- **The approval** is a request object out and a decision object in (accepted, corrections, level, stop after phase), replacing the yes/no callback
  plus property getters (`src/mcp/tools/osa.ts:830-835`).

What goes away: the foreground wrapper and the MCP job map as separate things; the second result file; six event parsers; the legacy commands; the
second scheduler; `providers.pool` as a hidden switch.

What I would **not** add: an event bus or daemon process; a plug-in loader; a database. One process per run and files on disk are enough for one
person, and they are what makes a run inspectable.

### 6.3 Is the event and state model ready for two front ends?

**Not ready for a front end that subscribes; nearly ready for one that polls and tails files** (which is what `watch` and `osa_status` are).

| A front end needs | Today |
|---|---|
| Run started / finished / cancelled / failed | started only. `run_finished` is never emitted (E-5). Poll two result files. |
| Current stage, phase, turn | stage *ends* only; phase start only by inference from `prd_integrity_verified`; no turn start or end events |
| What an agent is doing | counters and a "last action" in `live-turns.json`, rewritten at most once a second; `turn_activity` at most every 15 s; Claude Code reports nothing until a turn ends (`src/adapters/live-activity.ts:13`). No output stream. |
| An approval request and a way to answer | no event. Free text through `GateIO.show`, answer is a boolean. In-process it works (MCP parks the pipeline in `confirm()`), so ACP does **not** need the two-step restart. |
| Parallel parts | good: `parts_started`, `part_*`, `combine_*`, `combined_review_done` |
| Tokens | `token_breakdown` per phase, after the fact, estimates; no live count, no money |
| Tests | `test_suite_run` events; output in files |
| Ordering and identity | no sequence number; turn events are written without waiting, so they can land late; three id spaces with no link (1.1) |
| Types | event *names* are a typed list (`src/osa/events.ts:12-137`); payloads are untyped |

The smallest set of changes (steps 4 and 5 of the plan):

1. Compose sinks instead of replacing: the file log is always written (`pl:1039`). Add a sequence number.
2. Emit `run_finished {ok, exit_code, stage, cancelled, error}` from the wrapper (`pl:380-390`).
3. Emit `stage_started` / `stage_finished` where the measurement recorder is already told (18 call sites), `phase_started` / `phase_finished` in the
   two hooks (`pl:2165`, `pl:2170`), `turn_started` / `turn_finished` in `src/dispatch/turn.ts` with `{turn_id, phase, role, part, provider}`.
4. Emit `approval_requested` with the structured content, and `approval_resolved`; change the gate to request-in, decision-out.
5. Put the driver run id on `build_started`. Give each payload a zod schema next to its name.
6. One owner record, one result file, one status reader (fixes E-1, E-2, E-3).

That is enough for T3 Code through ACP. The terminal screen needs one thing more, later: optional `turn_output` pieces from the adapters' stream
parsers. It should be built on the same subscription, not on file polling, or there will be a third status reader.

## 7. PLAN

Each step is one pull request that leaves the suite green. Model class: **strong** = a strong reasoning model; **cheap** = a cheaper model with
the brief given here. Sizes: small (under a day), medium (a few days), large (a week or more).

### 7.1 Steps, most risk removed first

| # | Step | Gain | Risk | Size | How to check | Model | Touches |
|---|---|---|---|---|---|---|---|
| 1 | **Make the cap mean what it says.** Seed the scheduler from `token-totals.json` at the start of every session and write the total on every exit path (B-3). A cap that skips the application check ends the run as not ok (B-6). | The only spend guard works across plan/spec/build and resume. | Low. Old runs have no totals file: treat as zero. | small | New test: two sessions on one run id share one budget. C23 then reports not ok. | cheap | – |
| 2 | **KStack's own commits are not phase work.** Move the old-marker archive before the "initial phase context" commit (S-1). Do not let a paused run's summary commit be folded back: write the paused summary under `.osa/` as the parts-stop case already does (`pl:2474-2477`), or teach the resume to skip known bookkeeping subjects (S-2). | The swarm engages in a repository with history; pause and resume work with it. | Low for S-1 (order change). Medium for S-2: resume code. | small | C06, C24, C16 become "PARTS" and "ok". Add both as tests. | strong | `fix/swarm-finish` edits nearby swarm code; rebase after it merges. |
| 3 | **Retry accounting.** Count only real corrective attempts as "spent", not network re-runs or resumed attempts (B-4). A resumed fix turn gets its fix notice and test-log path again (B-5). | Builds repair themselves after a network drop instead of stopping at exit 27. | Medium: the retry logic is dense. | small | `agentA-specfix-budget.ts` and `agentA-fix-resume-note.ts` become tests. | strong | `fix/swarm-finish` has a "missing-mapping re-ask": same area of `run-loop.ts`. Check it does not already change `slotsWithSpentRetry`. |
| 4 | **One owner of a run.** New `run/store.ts`: owner record (pid, host, front end) written by every path; one result file (read both old names); one status reader moved out of `mcp/`; a live-owner check before any start; `harnessify resume` goes through the same wrapper as a new run. | Fixes E-1, E-2, E-3, E-9; removes six parsers and one result file. Required before a second front-end process. | Medium: touches status output that tests pin. Keep the old file names readable for old runs. | medium | The three `agentC-*.ts` experiments become tests; `status` and `osa_status` agree on every state. | strong | **`feat/acp`**: do this before ACP merges, or ACP becomes the third owner. |
| 5 | **Events a front end can subscribe to.** The six items of 6.3. | T3 Code can show stage, phase, turn, approval and the end of a run without polling. | Low: additive. One golden event list in tests changes. | medium | A test subscribes in process and reconstructs C01's whole timeline from events only; `events.jsonl` exists when a sink is injected. | cheap for the emits (clear brief), strong for the gate change | **`feat/acp`** should consume this, not `GateIO.show` text. |
| 6 | **Close the screening gaps.** Scan the architecture rewrite like a first draft (P-1); screen and fence cross-check output, implication and red-team text, memory in the spec prompt, attachments (P-2). | An instruction planted in a web page or an attachment cannot reach the approved spec unseen. | Low. A scan can refuse a legitimate spec: reuse the existing re-ask. | small | `agentD-demo.ts` cases become tests. | cheap | `fix/swarm-finish` fixes a *false alarm* in the same scan. Merge it first, then add the missing scans. |
| 7 | **Every stop of a parts phase is resumable.** One rule in `parallel-phase.ts`: a part is "failed for good" only by its own builder's verdict; install failures, a cancelled reviewer, a refused `worktree add`, a failed suite after the merge, and "review passed but not recorded" all leave a state the resume accepts (S-3 to S-7). Wire in worktree removal after a recorded phase (S-8). | The swarm stops being a way to get stuck. | High: the most intricate code in the repository, and its "never retry on its own" rule must hold. | large (split into five small pull requests, one per stop point) | The three `agentB-repro*.ts`, C18, and `parallel-phase.test.ts:729` flipped. | strong | **`fix/swarm-finish`** first. **`docs/swarm-scale`**: more builders multiply these stop points; do this before building that design. |
| 8 | **Say what happened truthfully.** Swarm phases report the real independence of their review (S-10); the roles table follows the pool (P-3); measurements record `parallel_parts` and the part turns (S-9); red-team additions appear at the gate (P-5). | The person and the benchmark stop being told things that are not so. | Low. | small | C02's report text; a measurements test on a parts run. | cheap | S-9 before any new benchmark run. |
| 9 | **Settings.** Give the spec swarm and the research swarm their own keys, default off, and stop reading `providers.pool` as a switch (K-2). Remove the dead keys (K-1). Merge `level.*` into `process.*` with the old names still read. Apply the default changes of section 8. Make `--help` list `watch`, `status`, `resume`, `cancel`. | No hidden switches; fewer knobs. | Medium: a config that relied on the pool to get the spec swarm changes behaviour. Print one warning for a release. | small | C10 shows no spec-swarm events without the new key. | cheap | – |
| 10 | **Delete the data and the dead symbols** of 4.1. Rename the two test helpers so they leave the published package. Add `noUnusedLocals`. | 6.9 MB and about 1,500 lines gone; a smaller clone. | None for data. Low for code. | small | Suite green; `npm pack --dry-run` lists no test helper. | cheap | – |
| 11 | **Retire the legacy `run` / `drive` / `evidence` commands and tools.** Move the `RunConfig` schema tests to `src/domain/`. | About 3,600 lines gone and the unprotected door closed. | Medium: they are public MCP tool names. Anyone still using them loses them; announce in the README. | medium | Import graph shows the eight files gone; suite green. | cheap | – |
| 12 | **Split `pipeline.ts` into the five stage functions** of 6.2 behind `startRun`, with no behaviour change. Terminal, MCP and ACP call `startRun`. | New features and front ends stop growing one 1,500-line function; resume becomes "start at stage X". | High if done early; moderate after steps 4 and 5, because the combination matrix and the event timeline test pin the behaviour. | large (five pull requests, one stage each, last stage first) | `review/whole-repo/combos` output identical before and after each pull request. Promote that harness to a real test first. | strong | **`feat/acp`** lands on `startRun` once it exists; until then ACP should call `runOsaCommand` with its own gate, as MCP does. |
| 13 | **Name.** `package.json` name, description, URLs and a `kstack` command beside `osa` and `harnessify`; `brand.ts`. Leave `.osa/`, `OSA_*` and the commit messages. | The product is called what the owner calls it. | Low. | small | `kstack --version`; old commands still work. | cheap | – |
| 14 | **Docs.** One `docs/STATUS.md` (what exists, defaults, what is measured) generated partly from the config schema; move `CURRENT_STATE.md`, `PARALLEL_PARTS.md` and `modernization_log.md` to `archive/`; fix the README lines of section 5; delete the "not wired" file headers. | The docs stop contradicting the code. | None. | small | The doc tests that already exist (`measuring-doc.test.ts`, `parallel-parts-doc.test.ts`) still pass or are updated. | cheap | `docs/swarm-scale` should cite STATUS for what is built. |
| 15 | **Get the missing evidence** (section 8): a seeded-defect pilot for the pre-mortem like the reviewer's; one committed swarm benchmark with three repeats; bring `evals/sw5` into the typecheck and the suite. | Defaults rest on numbers. | Costs model usage: the owner must choose to spend it. | medium | Results files committed under `docs/bench/`. | strong to design, cheap to run | `fix/swarm-finish` (the over-splitting benchmark) overlaps: extend it, do not add a second harness. |

Steps 1, 2, 3, 6 and 10 are independent and can go in any order or in parallel. Step 4 before step 5. Steps 4 and 5 before `feat/acp` merges, if
that is still possible; if ACP merges first, step 4 must include moving it onto the shared owner record.

### 7.2 Steps I would not do

- **Rewrite or "simplify" `run-loop.ts` and `turn.ts`.** They are long because they handle real cases, and their checks are uniform. Fix B-4 and
  B-5 in place.
- **Unify the three resume mechanisms** (turn ledger, parts ledgers, review attempts) into one. It is tempting and it is where the dead ends are,
  but each encodes a deliberate "never retry on its own" rule. Fix the dead ends (step 7) and leave the structure.
- **Rename `.osa/`, the environment variables or the commit subjects.** Resume finds phase boundaries by those subjects; old runs would break.
- **Build more parallel builders (`docs/swarm-scale`) before step 7 and before a committed benchmark.** The measured result so far is 79.5-87% of
  the time for 114.5% of the tokens, on anecdote, and each added part multiplies the stop points.
- **Add an event bus, a daemon, or a database.** Composed sinks and one store module are enough.
- **Add a plug-in framework for features.** Three plain lists (6.2) carry every feature that exists.
- **Remove CBM now.** It is off and costs nothing at run time, and it has the only real retrieval measurements. Decide after one run-level number.
- **Cut scenario tests on impression** (4.4).
- **Make the pre-mortem or the swarm smarter** before there is one measurement of what they buy.

## 8. DEFAULTS for a single owner on one subscription

"One subscription" means one provider account: every parallel call shares one rate limit, and the "second provider" for independent review is a
second model of the same family.

| Feature | Default now | Recommend | Why | Evidence that is missing |
|---|---|---|---|---|
| Token cap | off | **on**: set `providers.maxRunTokens` (after step 1) | the only spend guard | a typical run's total, to pick the number |
| Suite gate and baseline | on | on | the correctness gate; no model cost | – |
| Reviewer style | adversarial | adversarial | the one feature with a pilot (16 of 16 against 0 of 16) | the raw pilot data; the cost of its edits to clean code (6 of 8) |
| Application check | on | on | the only "does it work" check | its false-fail rate |
| Process level | auto | auto | light halves the build turns on small work | how often it misclassifies |
| Research: docs and cross-check | on | on | the spec requires doc sources | token share per module |
| Research: papers and GitHub prior art | on | **off**, or `research.maxItems` 4 | each item is a web-search agent call; small builds rarely need papers | usefulness per module |
| Project memory | on | on | no model call | whether it changes plans |
| Global memory | on | on | local file; can save repeated docs research | hit rate over several runs |
| Code index, lexical | on | on (weakly held) | free and offline | it scored below plain grep (37% against 43%); whether builders use it |
| Implication review | on | on (weakly held) | one call | any measurement |
| Architecture review | on | **off** | two calls; on one provider the "independent" view is the same family | any measurement that it changes an outcome |
| Pre-mortem | **on**, 2 fix phases | **on with `fixPhases: 0`** (report only) until piloted, or off | one call of up to 30 minutes per phase and up to two whole extra phases (C04: 6 more turns, problem still open, run "ok"), with no recorded benefit | a seeded-defect pilot |
| Swarm (parallel builders) | off | off | one account means one rate limit; measured slower than its target and dearer; six ways to get stuck | a committed benchmark; step 7 |
| `providers.pool` | unset | unset | today it also switches on two swarms (K-2) | – |
| Spec swarm, research swarm, fidelity critic | off (hidden) | off | extra calls, never measured | any run |
| Spec discussion | off | off | cannot run on one provider unless `allowSingleProvider`; its one trial fell back | its pilot gate |
| Red-team spec review | off | off | never measured | any run |
| Fallback | off | off | there is no second provider to fall back to | – |
| Remote test runs | off | off | needs GitHub setup | – |
| Review during the suite | off | off | two confirmed defects (B-1, B-2) | fix first |
| Test scope | touched | touched | less agent time on tests | the "a third off the phase time" estimate is unmeasured |
| CBM, hybrid index, rewrite | off | off | extra binary or endpoint | a run-level gain |
| trim-1, quote stated rules | off | remove | measured: not worth it | none needed |
| Seats | automatic | automatic, `independence: "auto"` | picks two models of the one provider | whether a mid builder with the strongest reviewer beats the reverse |
| Notify | off | on if wanted | free | – |
