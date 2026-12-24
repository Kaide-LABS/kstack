# Is KStack worth using instead of plain Claude Code?

**In short, for the owner.** This folder holds a fair test of that one question. Nothing has been run with a real model yet, so there is no answer yet.

**What is compared.** Six programming tasks, two small, two medium and two large. Three are new programs and three are changes to mizan. Four ways of working get the same request, the same model (claude-sonnet-5-5), the same starting files and the same time limit:

- **A**: plain Claude Code, one session.
- **A2**: plain Claude Code, then a second fresh session that is told to review and fix the work. Without this we could not tell whether KStack helps, or whether any second look helps.
- **B**: KStack as it comes.
- **C**: KStack with the swarm on.

**How we decide.** Each task has hidden checks, written before any result: 132 in all. A program runs them on the finished work; no person or model judges it. The main number is the share of checks passed, and a run that crashes or stops scores 0. KStack is **worth it** if it passes at least 10 points more of the checks than A and at least 5 more than A2, clearly beyond chance, at no more than 3 times the cost of A (5 times if it gains 20 points or more). It is also worth it if it is just as good in at most three quarters of the time. It is **not worth it** if those gains are ruled out or it costs too much. Anything else is **unclear**, and the report says so.

**What it costs (estimates; the truth may be half or double).** The pilot is 8 runs: about 4 to 5 hours and $52 at list price. The full test is 72 runs, the pilot included: about 32 hours and $380. You pay by subscription, so read the dollars as "how much of the weekly limit", not as a bill.

**What to expect.** On the few numbers we have, KStack may cost 5 times plain Claude Code or more. If the pilot confirms that on both of its tasks, the report says "You can stop here": under this rule no quality gain could then make up for it. If you would accept a higher price, change the limit **before** the pilot, never after.

---

## Commands

On Ubuntu, not as root, with Node 22.18 or later, git 2.40 or later, Python 3.11 or later with `venv`, and Claude Code signed in. Clone mizan next to this repository, or add `--mizan DIR`.

```
git checkout bench/versus
npm ci && npm run build
node bench/versus/check-tasks.ts                      # about 2 minutes, no model: proves the hidden checks on this machine
node bench/versus/run.ts --pretend kstack-wins        # optional, no model: the whole test with a pretend claude
node bench/versus/run.ts --pilot                      # shows the plan and the price, starts nothing
```

**Pilot** (tasks `perf` and `sheet`, once by each arm), started so that it goes on when you log out:

```
nohup setsid node bench/versus/run.ts --pilot --confirm-spend > ~/versus.log 2>&1 &
```

**Full test.** I suggest two steps, because the first already gives a useful picture:

```
nohup setsid node bench/versus/run.ts --full --repeats 1 --confirm-spend >> ~/versus.log 2>&1 &    # every task once: 24 runs, 8 of them from the pilot
nohup setsid node bench/versus/run.ts --full --confirm-spend >> ~/versus.log 2>&1 &                # every task three times: 72 runs in all
```

- **Follow it:** `tail -f ~/versus.log`. The report is rewritten after every run: `bench/versus/results/real/report.md`, with the data in `results.json` and the raw output of each run in `raw/`.
- **Stop it:** `kill $(node -p 'require("./bench/versus/results/real/running.json").pid')`. Only the run in progress is lost.
- **Go on:** give the same command again. Finished runs are kept, failed ones included; a failure is a result and is not repeated.
- **Weekly limit reached:** the test stops by itself (exit code 3), throws the run in progress away without blaming the arm, and goes on when you give the same command after the reset.
- **Changed conditions:** if a task, the rule, the KStack build or the Claude Code version changes, the runner refuses to add to old results. So do not update Claude Code halfway (the runs switch its self-update off; your own use of it does not). The pilot counts towards the full test only if nothing changed.

**Order of the runs.** One task is done by all four arms before the next one starts, and every task is done once before any is done twice. The order of the tasks and of the arms is shuffled. A stop at any moment therefore leaves complete comparisons.

## The tasks

| task | size | what | checks | files that depend on each other |
|---|---|---|---|---|
| `split` | small, new | who owes whom after a trip, from a CSV file | 15 | |
| `evjson` | small, mizan | `events-status` as JSON and for chosen sources | 15 | |
| `rooms` | medium, new | room bookings with repeats, conflicts and free slots | 23 | |
| `perf` | medium, mizan | a limit per token and performance figures: backtest, report and command | 17 | yes |
| `sheet` | large, new | a spreadsheet: formulas, copying, inserted rows, undo | 37 | yes |
| `paper` | large, mizan | a paper portfolio: trades, costs, gains, corrections, report | 25 | yes |

Each folder in `tasks/` holds the request (`request.md`, which the arms get word for word), the hidden checks, a reference solution, and three or more wrong or partial solutions. `check-tasks.ts` proves that the reference passes every check and that each wrong solution fails exactly the checks it should. Checks use only the commands and files that the request names. They come in three kinds: `feature`, `edge` (what a careful engineer would handle) and `regression` (what worked before).

mizan is pinned at commit `f30f0f3`. For every arm I take out what earlier KStack runs left there (specs, `runs/`, `osa.config.json`), because KStack refuses to start beside an old `BUILD_COMPLETE.md` and would otherwise not run on its default settings. I also take out `tests/test_cli_gate.py`, which fails without PyTorch.

## What makes it fair

- **Same model everywhere.** By default KStack picks Opus for some seats. Its settings name claude-sonnet-5-5 for all of them, and a small wrapper in front of `claude` enforces it for every arm and records what was asked for.
- **Approval and questions.** KStack runs with `--yes --accept-risky` on every task. It then asks nothing, uses its own suggested answers, and approves its own plan and spec. It gets no text beyond the request.
- **Every session is counted.** The same wrapper records each `claude -p` call: KStack's intake, research, spec, critics, builders, reviewer, pre-mortem and final check, and the plain sessions alike. Tokens and cost come from the CLI's own report. For a session that was killed they come from its session file and the list price.
- **Plain means plain.** A and A2 use the default tools and no permission questions. Your personal instructions and MCP servers are left out for all arms, because KStack leaves them out too.
- **The checks stay hidden.** Work happens in a temporary folder outside this repository, and KStack runs from a copy without `bench/`. Each check file carries a marker; a run whose transcript holds the marker scores 0.
- **No learning between runs.** Every run gets a fresh copy, its own Python environment and an empty KStack memory.
- **Same time limit:** 60 minutes for a small task, 90 for a medium one, 150 for a large one. Both sessions of A2 share it.
- **Swarm settings.** C allows up to 4 parts and 4 sessions at once, the setting of your measured `fourindep` run. KStack may still decide not to split, and the report says how often it did.

## The rule, exactly

The numbers are in `lib/rule.ts` and were fixed on 2026-12-24. A point is one hundredth of the hidden checks. Every task counts the same. The range is the 90% range for running the same six tasks again. Each KStack arm is judged on its own:

- **Worth it on quality:** at least +10 points over A and at least +5 over A2, both ranges entirely above 0, and cost at most 3 times A (5 times if the gain over A is 20 points or more).
- **Worth it on time:** a loss of 5 points or more against A and against A2 is ruled out, time at most 75% of A, and cost at most 3 times A.
- **Not worth it:** the time route is closed, and one of these holds: cost above 5 times A; cost above 3 times A with a 20-point gain ruled out; a 10-point gain over A ruled out; a 5-point gain over A2 ruled out.
- **Unclear:** everything else.

The answer is WORTH IT if either KStack arm is, NOT WORTH IT if both are not, and UNCLEAR otherwise. A final answer needs all six tasks, three times each by every arm. Before that the report says "NO FINAL ANSWER YET".

A run that did not finish scores 0; the report also shows what it left behind. One exception: when KStack ran to its end but its own last check was not satisfied, the work is graded as it is.

## How much this many runs can show

From `node bench/versus/power.ts`, which puts made-up results through the real rule. This is the smallest true gain over A that ends in WORTH IT at least 80 times in 100, if KStack stays within the cost limit and a simple review gives a third of that gain:

| if runs of one arm differ by | 2 repeats | 3 repeats | 5 repeats | 8 repeats |
|---|---|---|---|---|
| 8 points | 13 | 12 | 11 | 11 |
| 15 points | 20 | **17** | 14 | 12 |
| 25 points | 35 | 29 | 22 | 17 |

So three repeats show a large gain, about 17 points, and will often miss a real gain of 10. With differences of 15 points and 3 repeats, the rule says:

| the truth | WORTH IT | UNCLEAR | NOT WORTH IT |
|---|---|---|---|
| no gain, 2.5 times the cost | 1% | 48% | 51% |
| 10 points better, 2.5 times the cost | 41% | 57% | 2% |
| 20 points better, 2.5 times the cost | 94% | 6% | 0% |
| 20 points better, but so is A2 | 8% | 78% | 14% |
| 20 points better, 8 times the cost | 0% | 0% | 100% |
| as good, half the time, 2 times the cost | 22% | 78% | 0% |

How much real runs differ is not known. The report prints it once there are repeats.

## The estimates

All of these are estimates. Tokens include cache reads, which are most of them and cost little.

| | runs | tokens | list price | hours |
|---|---|---|---|---|
| Pilot | 8 | 81 million | $52 | 4.4 |
| of which A / A2 / B / C | 2 each | 13 / 20 / 25 / 23 million | $4 / $6 / $22 / $20 | 0.7 / 1.1 / 1.5 / 1.1 |
| Every task once, pilot included | 24 | 191 million | $128 | 10.8 |
| Full test, pilot included | 72 | 572 million | $384 | 32.4 |

- **KStack** rests on measured runs: `docs/osa/archive/TEST_REPORT.md`, Suite 9, a small tool, 21 to 25 minutes, 0.9 to 1.8 million input, about 0.2 million output and 4 to 5.7 million cache-read tokens. They used an older version and two providers. Medium and large tasks are scaled by 1.5 and 2.5, which is a guess.
- **The swarm** uses your measured ratio on `fourindep`: 749,000 against 806,000 tokens and 632 against 846 seconds.
- **Plain Claude Code** has never been measured here. Its numbers are guesses, and so is the cost ratio between the arms. The pilot replaces them.
- **Prices:** per million tokens $2 input, $10 output, $2.50 cache write, $0.10 cache read (list price of claude-sonnet-5-5, December 2026).

## Known weaknesses

- **Six tasks are few**, all of them command line programs in Node or Python. The ranges say nothing about other kinds of work, such as web interfaces, or about much larger projects.
- **I wrote the tasks, the checks and the reference solutions**, and I am a Claude model too. No one has tried the tasks with a real model, so they may turn out too easy. If A passes more than 90%, a 10-point gain is impossible and the report says so.
- **The checks see behaviour only.** Readable code, good tests and good documentation are not scored, and KStack may be better or worse at those.
- **A person at the gate is missing.** Someone who corrects KStack's plan could get more out of it than `--accept-risky` does. This tests KStack unattended.
- **Effort differs.** KStack asks for `--effort high` or `low` depending on the stage; plain Claude Code uses its own default.
- **The swarm needs a stand-in permit.** KStack refuses the swarm without a record of three passed runs of the same build. The runner writes one for its own runs, as `bench/lib/real.ts` does. So C measures a swarm that has not earned its permit.
- **The agents are not locked in.** They run without permission questions as your user. They are not told where the checks are and the marker would catch them, but nothing physically stops them from looking.
- **mizan's own test suite is slow** (about 2.5 minutes here, mostly deliberate waiting). KStack runs it about three times, which adds 7 minutes or so to its time on the three mizan tasks.
- **Some waste is not counted.** A run cut off by the weekly limit is thrown away, and what it used does not appear in the totals.
- **Real sessions are unproven.** The path was tested with a pretend `claude` whose output I modelled on the documented format. The pilot's first run is the first real proof; look at its line in the log before leaving it alone.

## What was tried without a model

- Both answers come out: `--pretend kstack-wins` ends in WORTH IT and `--pretend plain-wins` in NOT WORTH IT, each over all 72 runs with the real grading.
- The real KStack program, default and swarm, ran end to end on the pretend `claude`, on `split` and on a mizan task.
- Covered by tests: crashes, a hang that hits the time limit, a usage limit, an agent that saw the checks, a stop and a kill followed by going on, and the refusal without `--confirm-spend`.

Tests: `node --test "bench/versus/**/*.test.ts"`. The three mizan proofs are skipped when mizan or its Python packages are missing.

## Changes to KStack that would help (described, not made)

1. **A label on each session** (for example an environment variable with the stage). The runner now recognises stages by the wording of KStack's prompts. If the wording changes, sessions are still counted in full but listed as "other".
2. **One setting for "this model on every seat".** Today it takes `pair`, `seatModels` and `models` together; with `models` left out, KStack may use Opus for the critics.
3. **An official way to measure the swarm** without a stand-in permit.
4. **Keep `.osa/` out of commits in a new project.** While testing I saw a run stop with CONTINUITY_FAILED because the pretend builder used `git add -A`, which also committed KStack's own changing records. A real builder could do the same; whether it does is not known.
