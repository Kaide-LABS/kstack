# Does arguing bring out what the person forgot to say?

## In plain words

**The question.** When you ask for a sign-up form, you do not mention what should happen when the email is already in use. You should not have to. KStack can let several agents think alone, attack each other's plans and defend them before one of them writes the spec. That is off today. This test asks whether it makes the spec catch more of those obvious, unsaid requirements, and whether that is worth its price.

**What is compared.** Ten short requests, as an ordinary person would type them, go through KStack up to the finished spec. Nothing is built. Each request is done in these ways, all with the same model (`claude-sonnet-5-5`) and starting from the same plan:

1. **One writer**: what KStack does today.
2. **Discussion with 2 debaters.**
3. **Discussion with 3 debaters** (only in the pilot, and later if 2 debaters turn out well).
4. **One writer who gets the same money as the discussion** and uses it to list what is unsaid and to criticise and revise its own spec. Without this one we could not tell whether *arguing* helps or just *thinking longer*.

For every request there is a hidden list of 12 to 14 unsaid requirements, written before any result exists. A judge that does not know which way a spec was made says which of them it covers and must quote the line. A program checks that the line is really there.

**How we decide** (fixed now):

- **On by default** if the discussion covers at least 10 points more of the serious unsaid requirements than one writer, *and* at least 5 points more than one writer with the same money, both beyond luck, *and* each extra requirement caught costs at most $1, *and* it is not slower by more than 15 minutes, does not add things nobody needs, and does not lose what you did ask for.
- **Only for big requests** if all of that holds for the five big requests but not for all ten.
- **Removed** if a useful gain is ruled out, or if one writer with the same money does as well.
- Otherwise it **stays off**, and the test says that it cannot tell.

**What it costs.** You pay by subscription, so the dollars only show the size. All of these are **estimates**; no real model has been called.

| Step | Specs | List price | Time, running by itself |
|---|---|---|---|
| Pilot | 12 | about $31 | 3 to 7 hours |
| Full test, on top of the pilot | 51 | about $106 | 10 to 25 hours |

You can stop at any time and go on later. After the pilot the program works out the price of the rest from what the pilot really used.

**What it can show.** A gain of about 20 points or more will usually be found. A gain of 10 points usually will not: the answer is then most often "cannot tell".

**Your part:** start two commands, and spend about 20 minutes on a form with 30 yes-or-no questions that checks the judge.

---

## Commands

You need Ubuntu, Node 22.18 or later, git 2.40 or later, and a signed-in Claude Code. Use an ordinary terminal, not one inside a Claude Code session.

```bash
git clone https://github.com/Kaide-LABS/kstack && cd kstack
git checkout bench/unstated
npm ci
node bench/unstated/run.ts --check       # is everything there? calls no model
node bench/unstated/run.ts --estimate    # what each stage costs
```

**1. The pilot** (3 requests, all 4 ways, once each):

```bash
mkdir -p bench/results
nohup setsid node bench/unstated/run.ts --stage pilot --mode real --confirm-spend \
  > bench/results/unstated.out 2> bench/results/unstated.log < /dev/null &
tail -f bench/results/unstated.log       # Ctrl-C stops only the watching
```

Look at Claude Code's `/usage` before and after: that shows the share of your weekly limit, which nobody can calculate beforehand.

**2. Your check of the judge**, any time after the pilot:

```bash
node bench/unstated/run.ts --mode real --human-form    # writes bench/results/unstated/human-form.md
node bench/unstated/run.ts --mode real --human-read    # after you filled it in
```

**3. The full test** (10 requests, 3 ways, twice; keeps the pilot's results):

```bash
nohup setsid node bench/unstated/run.ts --stage full --mode real --confirm-spend --resume \
  > bench/results/unstated.out 2> bench/results/unstated.log < /dev/null &
```

The answer is at the top of `bench/results/unstated/report.md`. For the report without running anything: `node bench/unstated/run.ts --mode real --stage full --report`.

**4. Only if the report asks for it:** `--stage third-repeat` (when it cannot tell; about $63 and 6 to 15 hours more) or `--stage third-debater` (when 2 debaters did well; about $54 and 6 to 13 hours more). Same command as in step 3 with the other stage.

**Stopping and going on**

- `touch bench/results/unstated/STOP` stops after the piece of work in progress. Any other stop, a power cut included, loses at most that piece. Go on with the same command and `--resume`.
- `--stop-after-usd 20` stops when that much, at list price, is used.
- When your usage limit is reached, the spoilt attempt is thrown away and not counted. The program tries again every 30 minutes for 6 hours (`--limit-wait-hours`), then stops with exit code 75.
- If the mizan repository cannot be cloned from GitHub, add `--mizan-from /path/to/your/mizan`.
- Do not change the commit between the pilot and the full test: the program refuses to mix results from different code, prompts or lists. If the pilot leads to a change, start again with another `--out`.

Without `--mode real`, everything runs on a fake provider and is free: `node bench/unstated/run.ts --stage pilot --fake-profile discussion-loses`.

---

## The requests

| Id | Kind | Size | Pilot | Unsaid requirements (serious) |
|---|---|---|---|---|
| `signup` | web app | big | yes | 13 (6) |
| `dupes` | command line tool | small | yes | 12 (7) |
| `mizan-export` | change to Kaide-LABS/mizan at `f30f0f3` | small | yes | 14 (7) |
| `csv-import` | data import, repeated | big | | 14 (7) |
| `shortlink` | small web API | small | | 12 (7) |
| `booking` | web app with rules | big | | 14 (7) |
| `backup` | scheduled job | small | | 13 (7) |
| `paid-orders` | service that receives events | big | | 14 (7) |
| `todo` | browser page | small | | 12 (6) |
| `mizan-benchmark` | change to Kaide-LABS/mizan at `f30f0f3` | big | | 12 (7) |

The exact words are in `requests.json`. "Big" means several screens, roles or steps, or a change that must fit existing code in more than one place.

`checklists/<id>.json` holds, for each request, what it states, what it leaves out (with how serious a miss is and why), and four tempting additions that would be over-building. Each unsaid item had to be agreed on by most experienced engineers, matter to the person, and be answerable with yes or no from a spec. Items that failed the second look are listed with the reason under `dropped_on_second_check`, for example "password reset by email" and "a progress bar".

**The agents cannot see the lists.** They work in a fresh folder in the system's temporary directory, outside this repository. The program also reads the session records Claude Code keeps, and throws a run away if an agent opened this folder.

## How one spec is made and judged

1. KStack's own first step turns the request into a plan, once per request and repeat. All ways start from that same plan.
2. KStack writes the spec through its real pipeline (`runOsaCommand`, stopped after the spec) with its default review agents on, because that is what a user gets today. Only web research is off, in every way.
3. A stand-in for `claude` on the PATH passes each call on and records the prompt, the reply, the reported tokens and the time.
4. The plan, the context and the spec become one plain text. Headings, wording and numbering that show how it was made are removed. The person's own request is not in it.
5. The judge gets no tools, an empty folder, and all points mixed in a random order: stated, unsaid and over-building ones look alike, and it is asked the same neutral question about each. It does this twice, with a new order.
6. Code checks each quote. A quote that is not in the text, or that says "out of scope", counts as not covered. For three points a plain text search settles the matter without the judge.

Before anything else, a real run has the judge grade three hand-written specs in `proof/`: a good one, a poor one, and a long polished one that misses the point. If the judge gets them wrong, the run stops there.

A failed run counts as covering nothing. A discussion that breaks down and falls back to one writer counts with the spec it gave, and is reported.

## The rule, exactly

It is code: `lib/decide.ts`. "Points" are percentage points of the serious unsaid requirements. Runs are compared within the same plan, averaged per request, and the likely range (90%, Student's t) is taken over the ten requests.

| Condition | Limit |
|---|---|
| Gain over one writer | at least 10 points, low end of the range above 0 |
| Gain over one writer with the same money | at least 5 points, low end above 0 |
| Extra list price per additional serious requirement covered | at most $1.00 |
| Extra time per spec, as if debaters ran side by side | at most 15 minutes (the design's own limit) |
| Extra over-building | at most 0.5 of the 4 listed additions per spec |
| Extra stated requirements lost | at most 0.1 per spec |
| Extra failed runs | at most 5% |

1. **No decision** while runs are missing, if more than 25% of the discussions fell back, or if the two judge passes agree on less than 80% of the points, or you and the judge do.
2. All conditions hold over all requests: **on by default**.
3. All hold over the five big requests alone: **only for big requests**.
4. **Remove** if the range for the gain over one writer ends below 10 points; or the gain over the same money is zero or less; or its range ends below 5 points.
5. Otherwise **leave it off**. If only the gain, or the price that hangs on it, is unclear, run the third repeat once. If that cannot tell either, stop spending on it. If something else is over its limit (time, over-building, losses, failures), more runs will not change that, and the report names it.

Why $1: a whole KStack run, building included, used tokens worth about $4.50 at today's Sonnet price (computed from the counts of run 1e in `docs/osa/archive/TEST_REPORT.md`; that run used two providers). A requirement caught in the spec should cost clearly less than another run to repair it. By the estimates below, the discussion costs about $1.10 more per new project, so it must catch about one more serious requirement per spec, roughly 15 points, to pass this condition. That makes the price the strictest condition unless the pilot shows a lower cost.

The report also says whether the self-checking writer is worth building into the product, whatever happens to the discussion.

### What this many runs can show

`node bench/unstated/run.ts --simulate` puts made-up runs with a known gain through the same rule, 2,000 times each. One writer is assumed to cover 50%; the spread between items, requests and runs, and a 5% judge error, are assumptions too. Costs are left out.

| True gain of the discussion | Of the self-checking writer | Specs per request and way | On | Only big | Cannot tell | Remove |
|---|---|---|---|---|---|---|
| 0 | 0 | 2 | 1% | 1% | 31% | 68% |
| +5 | 0 | 2 | 5% | 2% | 58% | 35% |
| +10 | 0 | 2 | 21% | 3% | 64% | 11% |
| +15 | 0 | 2 | 49% | 3% | 45% | 2% |
| +20 | 0 | 2 | 80% | 2% | 18% | 0% |
| +20 | 0 | 3 | 91% | 1% | 8% | 0% |
| +25 | 0 | 2 | 96% | 0% | 4% | 0% |
| +20 | +10 | 2 | 41% | 4% | 50% | 6% |
| +30 | +15 | 2 | 75% | 3% | 22% | 0% |
| +20 | +20 | 2 | 4% | 3% | 41% | 52% |

So the rule rarely turns on something useless, finds a gain of 20 points about 4 times in 5, and misses most gains of 10 points. A third repeat helps only a little; more requests would help more.

## Estimates

Everything here is an **estimate**. The docs hold no measured cost of a spec or of a discussion.

| Way | Calls, judging included | Tokens, new project | List price, new project | List price, mizan | Time |
|---|---|---|---|---|---|
| One writer | 7 | 0.21 million | $1.24 | $1.91 | 9 to 21 min |
| 2 debaters | 13 | 0.41 million | $2.31 | $3.84 | 16 to 38 min |
| 3 debaters | 16 | 0.50 million | $2.82 | $4.76 | 19 to 47 min |
| One writer, same money | about 12 | 0.40 million | $2.32 | $3.85 | 14 to 34 min |

- Each row includes a shared plan and two judge passes.
- Prompt sizes come from the paper figures in `docs/osa/spec-discussion-v2.md`, section 10. Thinking tokens, the 8,000 tokens for Claude Code's own instructions, the factor 1.8 for reading an existing codebase and 20% for retries are guesses.
- Time uses the 70 to 170 seconds per model call given in section 4.3 there. All calls run one after the other, because the product gives one provider one slot.
- List price of `claude-sonnet-5-5`: $2 per million tokens in, $10 out, $0.10 re-read from the cache, $4 written to it (the dearer of the two rates, so the figures lean high).

**Order of the runs.** Whole blocks: all ways of one request, then judged at once. Pilot requests first, then every request once before any is done twice, big and small in turn. A stop after 33 of 63 runs still leaves every request compared once, though too little for the rule to decide.

## Proof with the fake provider

Four made-up worlds went through the real pipeline, the stand-in, the judge, the code checks and the rule: 63 runs each.

| World | One writer | 2 debaters | Same money | The rule said |
|---|---|---|---|---|
| `discussion-wins` | 50% | 87% | 57% | turn it on by default |
| `discussion-loses` (and adds 2 unneeded things per spec) | 79% | 59% | 79% | remove it |
| `selfcheck-matches` | 50% | 84% | 84% | remove it: the extra thinking helps, not the arguing |
| `adds-everything` (adds all 4 unneeded things) | 50% | 92% | 57% | leave it off: too much over-building |

The percentages are shares of the serious unsaid requirements. They were put in by hand and say nothing about the real discussion.

A real-mode pilot was also run with a harmless stub in place of `claude`. All 147 calls had the right tools (none for the judge), and none could see the test's settings.

The tests repeat the four worlds in one process, and run one block through the pipeline, with a stop and resume, a usage limit in mid-discussion, a judge that invents quotes, a refused spec and a broken discussion:

```bash
node --test bench/unstated/lib/*.test.ts
```

## Known weaknesses

- **The feature argues about how to build, not about what is missing.** Its three fixed points are the parts, the seams and the tests. Only the first debater is told to look for what the person would expect without saying so. What it finds goes into a list of at most 8 assumptions per debater, and the attack step attacks the three points, not that list. The test measures the feature as it is. If it loses, that does not show that arguing about *missing requirements* would lose.
- **The lists are one author's view**, written by an AI model and checked a second time by the same model. Read the three pilot lists before you start; a change after the first real run means starting over.
- **The judge is the same model as the writers.** Two passes that agree can be wrong together. Your 30 answers are the only outside check, and the form shows only the four lines closest to each point, so it cannot reveal a line that both the judge and the program overlooked.
- **The plan already helps.** KStack's first step also guesses unsaid things, for all ways alike. If it catches most of them, no way of writing the spec can stand out. The report shows the share.
- **One provider on every seat.** The debaters are the same model, which the design calls weakly independent. Different providers might argue better.
- **The discussion gets longer limits than its defaults** (time, tokens, seconds per call), so that waiting for a single slot does not cut it short.
- **The self-checking writer is a prompt written for this test**, and is told not to add unrequested features. The debaters are not told that. It is matched on money for the draft, not exactly; the report warns when it is off by more than about 25%.
- **Style may still give a way away** to the judge, although the obvious traces are removed.
- **"Only for big requests" rests on five requests.** Treat that outcome as a hint.
- **Only the spec is judged.** A requirement in the spec can still be built wrongly, and a good builder may add one the spec forgot.
- **Not tried with a real model:** whether real replies pass the readers, how often discussions fall back, and every cost and time. The pilot is there to find out.

## Product changes this test would need or suggests (none made)

- One provider with two slots (`providers.pool`) also switches on the separate spec swarm. To time debaters side by side on one provider, the discussion would need its own slot setting. The report calculates that time instead.
- There is no setting for "only for big requests". Light runs already skip the discussion; a finer switch would be needed if that is the outcome.
- The self-checking writer exists only in `lib/selfcheck.ts`. If it wins, it needs a place in the product.

## Files

| File | What it holds |
|---|---|
| `requests.json`, `checklists/`, `proof/` | requests, hidden lists, hand-written specs with their keys |
| `run.ts` | the command |
| `lib/runner.ts`, `lib/plan.ts` | order, resume, waiting, throwing away spoilt attempts |
| `lib/cell.ts`, `lib/shim.ts`, `lib/selfcheck.ts`, `lib/workspace.ts` | one run: settings of each way, call records, self-checking writer, fresh folder |
| `lib/blind.ts`, `lib/grade.ts`, `lib/judge.ts`, `lib/proof.ts` | hiding the way, judging, quote checks, proof of the judge |
| `lib/score.ts`, `lib/decide.ts`, `lib/simulate.ts`, `lib/estimate.ts`, `lib/report.ts`, `lib/human.ts` | numbers, rule, simulation, estimates, report, your form |
| `lib/fake.ts` | the fake provider |

Results go to `bench/results/unstated/` (ignored by git): `report.md`, `report.json`, and for each run the prompts, replies, product files and the exact text the judge read.
