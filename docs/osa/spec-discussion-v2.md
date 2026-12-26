# Spec discussion layer: design, version 2

Status: **slices B, C and E are built** (settings, schemas, pure rules, the orchestrator without questions, and the ambition push; section 12 to 14 say how, and where the code differs
from the text above). Slices A, D, F and G are not built. Everything is behind `spec.discussion.enabled`. Since 2026-12-26 that is `"auto"` by default: held on large tasks only, together with the push (`TASK_GRADE.md`); where the text below says "off by default", it describes the state before that. Written 2026-12-09. It replaces `spec-discussion-design.md` (v1, 796 lines) and answers
`spec-discussion-redteam.md` (findings F-01 to F-24, verdicts D1 to D12). Every code claim below was re-read in this checkout (the integration
branch plus the two docs); line numbers are for it. The contract branch (`origin/feat/swarm-part-reviewers`, head `f8f2e3d`) is not in this
checkout; I read it with `git show` where I cite it.

Words: a **debater** is one agent in the discussion. A **point** is one thing the debaters must settle. The **writer** writes the final spec.
A **seam** is a name, shape or format that one part provides and the other part uses.

---

## 1. In plain English

**What it is.** Today one agent writes the whole spec in one call. This design lets two agents each think about the work alone, ask the person
the few questions they truly cannot settle, attack each other's plan once, defend once, and then one writer produces the spec. Everything
that checks and uses the spec afterwards stays as it is.

**Why.** The idea is that a spec written by one agent leaves gaps where the two parts of a build meet, and that two builders who cannot talk guess
at those gaps. **Nothing in the repo shows that yet.** The build swarm failed its benchmarks for cost reasons (a model turn for the seam check), not
because a spec was wrong. So the first job in this plan is to measure whether specs have seam gaps at all, and to stop if they do not (section 8).

**What it costs.** On paper (nothing here was measured): about 130k to 200k extra tokens per project, plus tool use that is not counted, and about 5 to
13 extra minutes of waiting with two providers (9 to 21 with one). Today's research and spec together take about 22 minutes (`NUDGE_TEXT`,
`src/osa/terminal.ts`). It is paid once per project, never on a light run, and only when a setting that is OFF by default is turned on.

**What it can change for you.** (1) A better spec in the places where the parts meet. (2) The person is asked a few questions at the right moment
instead of the agents guessing. (3) Risky guesses are listed at the end for you to accept or refuse, as today. (4) An optional "ambition push" that
makes the agents look for a less obvious design; it is measured as its own arm and only becomes the default if it wins.

**What it cannot do.** It covers Phase 1 only (the spec for later phases is written during the build, `pipeline.ts:2146`). It does not make
unattended `--yes` runs stop less often (a `[risky]` guess stops them today, `lock.ts:217-228`); it is built so they stop no more often than today.

**How we will know.** A spec-only pilot (no builds) with blind grading and numeric pass or fail lines, then a build benchmark only if the pilot passes.

---

## 2. What changed from v1

| v1 | v2 | Why |
|---|---|---|
| 3 debaters, 1 control seat, 5 sub-phases, breakdown stage, 2 attack rounds + final defence, about 20 calls | 2 debaters + 1 writer; 3 points; no breakdown stage; 1 attack + 1 defence; about 8 calls | red-team D2, D3; the default pair gives two seats (`osa-config.ts:298`, `:576-580`) |
| "smaller contract wins", tie to the control | check "every shared name is listed in the contract"; "not independent" is a legal outcome | F-07 |
| Five new free-text formats | One JSON shape per step with zod, like the existing agents | F-17 |
| Writer is `runSpecStage` plus a fifth `SETTLEMENT` section | Writer returns the usual four sections; code builds the ledger | F-02, F-08 |
| Old agents skipped when the discussion runs; swarm "mutually exclusive" | Discussion replaces only the first draft call. Everything after it runs as today | your decision: do not retire agents; smaller change |
| "Cap honoured at every step" (false) | Own stage budget plus a recording step, specified exactly | F-01 |
| Questions never asked in the spec stage | Optional, capped questions at one point, with a defined path for terminal, MCP and `--yes` | your decision |
| Ambition push from a summary of one skill | Hybrid of three skills, read in full | your decision, section 5 |
| 7 benchmark tasks, 4 arms, 140 builds first | Spec-only pilot first, 3 new tasks, 3 arms, about 54 specs | F-09, D12 |

---

## 3. The flow

Pipeline today (`src/osa/pipeline.ts`): research, then **one** `runSpecStage` call (`:1352-1367`), then the agents (swarm when `providers.pool` is set,
else lateral, implication, red-team one at a time, `:1369-1480`), then `commitPaths`, `writeSpecGate` (`:1481-1486`), the approval.

```
research ─► [NEW, only if spec.discussion.enabled, full run, budget ok]  runSpecDiscussion   (replaces ONLY the runSpecStage call at :1352)
              1 BRAINSTORM  2 debaters alone, in parallel      JSON: proposals for 3 points, questions, assumptions
              2 QUESTIONS   (only if any; section 6)           person answers or defaults apply; optional short REVISE call per debater
              3 ATTACK      each debater attacks the other     JSON
              4 DEFEND      each answers attacks, revises      JSON
              5 WRITE       writer seat: the usual four sections (runSpecStage with a seat input)
              code: settled-point check, ledger, risky cap (section 7)
          ─► SAME tail as today: agents (swarm or lateral/implication/red-team) ► commitPaths ► writeSpecGate ► approval ► build ► pre-mortem
```

Any failure that makes the discussion unusable runs today's `runSpecStage` and then the same tail (**same code path**, not "byte-identical", F-18).
Tokens already spent are reported as `spec_discussion_wasted_tokens` in the run report; the fallback is a full extra planner call.

**The three points** (fixed ids, so both debaters and the code use the same names; Phase 1 only, F-13):

| id | point | decides |
|---|---|---|
| P1 | Parts | one part or two; `Files:` per part; or "Parts are not independent." with a reason (`NOT_INDEPENDENT_LINE`, `phase-shape.ts:20`) |
| P2 | Seams | every shared name, signature, format, flag or data shape: name, shape, owner part, user part |
| P3 | Tests and risks | which tests, owned by which part, what proves each `AC<n>`; the likeliest failure and the hard edge cases |

What the PRD says (the `What`) is locked and not debated. TOTAL_PHASES and the phase plan stay with the writer as today (`spec.ts:25`).

### 3.1 Brainstorm (alone)

Two debaters (`spec.discussion.debaters`, default: the two seats of the plan, `resolvePool`). Each gets the shared prefix: locked PRD, acceptance
criteria, trimmed research report, project memory, doc sources, the untrusted-text rules (`wrapUntrusted`, `UNTRUSTED_RULES`, as `buildSpecPrompt`).
**No fact pack in release one** (F-19; section 8 measures "pack vs no pack" for the separate scout project). No debater sees the other's answer.
Reply (zod, one retry with the validation error as the reason):

```ts
Brainstorm = {
  proposals: { point: "P1"|"P2"|"P3"; approach: string(<=1200); why: string(<=300 cites an AC id or a repo fact);
               invariant: string; proof: string /* a test or command */; risk: string;
               files?: {A: string[]; B: string[]} /* P1 */; contract?: {name, shape, owner: "A"|"B", usedBy: "A"|"B"}[] /* P2 */;
               notIndependent?: {reason: string} /* P1 */ }[];            // exactly one per point
  questions: Question[];   // <= 3 per debater, see 6.1
  assumptions: { text: string; tag: "risky"|"safe"|"defaulted"; riskClass?: RiskClass }[]; // risky REQUIRES riskClass (zod refine), <= 3 risky
  // pushed debaters only (section 5): default, moves[], floor, firstCheapTest per proposal
}
```

### 3.2 Attack, defend (one round each)

*Attack:* each debater sees both boards and attacks the other's proposals. An attack is `{target, severity: "blocker"|"major"|"minor",
scenario, test}`: a concrete input or build order that breaks it, and a command, case or PRD/AC reading that would show it. At most 5 attacks, 3
on any one point. Two builders who cannot talk build from the spec alone: for P1/P2 the attacker must ask "where would each have to guess?".
*Defend:* for each attack on a debater: `accept` (and a revised proposal block), `rebut` (with evidence: AC quote, repo fact, counter-case) or
`split`. A rebuttal without evidence counts as no answer. Same JSON-with-zod rule; one retry; a whole reply is valid or retried, **never partly
dropped** (F-17). More attack rounds are allowed only by setting `attackRounds: 2`, which stays unused unless the pilot's transcripts show a
new blocker in round 2 (D3).

### 3.3 Settling what they still disagree on (by code, no control seat)

Applied to each point in this order; the first step that decides wins; the result is written next to the point in the writer's input, and the
writer may not choose the other side.

1. **A blocker with evidence stands.** A proposal with a blocker that was `rebut`-ted without evidence, or not answered, loses the point.
2. **"Not independent" can only lose to a concrete split.** If either debater wrote `notIndependent` with a reason, the point is "not independent"
   unless the other gave `Files:` lines that `planPartSplit` accepts (code runs it, `src/dispatch/part-split.ts`). A refused parallel claim costs
   time; a false parallel claim costs a build, so the doubt goes to sequential. **Measured, not assumed** (section 8, P2).
3. **Every shared name is listed.** For each proposal, code takes the backticked identifiers that appear in both parts' text (P1 approach and P3
   tests) and checks each is in that proposal's `contract`. The proposal with fewer unlisted shared names wins. (Replaces "smaller contract".)
4. **More falsifiable proof.** Count of `proof` fields that name a command or test file; more wins.
5. **Still tied:** the writer chooses, sees both with the evidence, and must tag the choice `[defaulted]` with a one-line reason.

---

## 4. The structural gaps, fixed

### 4.1 Token cap (F-01)

Verified: `scheduler.recordUsage` is called from `run-loop.ts:851` (build turns) and `premortem/stage.ts:173` (via a `usageTotal` delta; the
`parts-swarm.ts` wrapper only forwards it). Text calls go through `accountedTextCall` (`tokens.ts:396`) which feeds only `TokenAccountant`
(`recordText`, `tokens.ts:329-334`, chars divided by 4). `capReached()` is `used >= tokenCap` (`scheduler.ts:140-142`). So **today the run cap counts
build turns and the pre-mortem only**, and SW4's one `capReached()` check at `pipeline.ts:1380` can never be true at that point.

v2 does not change what the run cap means for existing paths (that would move the golden baseline). It adds:

1. **A stage budget of its own**, `spec.discussion.maxTokens` (default 300,000), kept by the orchestrator: after each step it reads
   `acct.breakdown(null).total` (the same closure the pre-mortem gets, `pipeline.ts:1976`), takes the delta since the step began, and adds it
   to its meter. The delta is taken **at the step's end, not per call**, because the two calls of a step run at once and their transcript
   tokens interleave.
2. **It also calls `scheduler.recordUsage(delta)`** with the same delta, so when `providers.maxRunTokens` is set the build later sees the
   discussion's tokens. This only happens when the discussion is on, so the off path is unchanged.
3. **Before each step**: if the meter plus the last step's size would pass `maxTokens`, or `scheduler.capReached()` is true, stop going forward: go to
   WRITE with the board as it is (the writer call is never skipped by the budget; it is the cost of one planner call, as today). If the run cap
   is set below `maxTokens` plus the estimate at the start, the discussion is skipped with a warning (a build that the cap then refuses is worse).
4. State once: this is an estimate (chars/4 for text, reported usage for Claude process transcripts, `tokens.ts`), a step can overshoot by up to two
   calls, and it includes tool-exploration tokens where the provider reports them (4.2).
5. Test: a fake provider that returns a large reply trips the budget between steps 3 and 4, and the run ends with a valid spec and one warning.

### 4.2 Tools in debater calls (F-03): decision

Verified: `webSearch: false` does **not** remove tools. Claude gets `Read,Glob,Grep` in the repo folder under `bypassPermissions`
(`claude-code.ts:191`); Codex runs `--sandbox read-only -C <repo>` (`codex-cli.ts:193,208`); only Kiro runs in an empty folder
(`kiro-cli.ts:134`, `text-call.ts:69`). A call with `webSearch: true` gets only web tools in an empty folder; there is **no "no tools" mode in any of the 7
adapters** (`src/adapters/`). So the red-team's "empty folder" option needs a new adapter capability in each.

**Decision: debaters and the writer keep read-only repo access, exactly the capability today's planner call has** (it is the same
`tier: "research-grade"`, `webSearch: false`, `spec.ts:340,375`). v2 adds no new capability class and no new injection path; it multiplies an existing one
by two. Consequences stated, not hidden:

* Cost is not bounded by prompt size. The pilot reports exploration separately (`TokenAccountant.explorationCalls`, `tokens.ts:258`; Claude only, Codex unverified).
* Every debater prompt carries the untrusted-text rule for **repo reads too**, not only the report (`UNTRUSTED_RULES`).
* Each debater call has its own timeout `spec.discussion.callTimeoutMs` (default 300,000), not the 900,000 ms `textTimeoutMs` default (`osa-config.ts:337`).
* If the pilot shows exploration dominates cost, the follow-up is a "no tools" text capability, not a design change. Listed as an open item.

### 4.3 Real wall time and the seat limit (F-04)

Facts you measured (2026-12-09): with 1 seat per provider the build swarm failed (benchmark 5, 99.5% time); with `providers.pool` `maxConcurrent: 2`
the parts overlapped; the seam-check model turn took 68 to 171 s. **I use 70 to 170 s as the range for one model call** and 105 to 255 s for the
writer (longer output; my assumption). `text_call` events do carry `durationMs` (`text-call.ts:95-105`) but **there is no run log in this
checkout** to mine, so these two ranges are proxies, not text-call data.

**The seat limit is part of the design, stated and read, not assumed.**

* The scheduler limit is per provider: `schedulerLimitsFor` (`pipeline.ts:511-515`) takes it from `resolvePool` (`osa-config.ts:576-589`): without
  `providers.pool`, **1 per provider**; a pool allows 1 to 4 per provider, at most 3 providers.
* **Default (two debaters on the two distinct providers of the pair) needs no pool change**: each provider has one slot and the two calls of a step
  use one each, so they overlap. The writer and every later step are single calls.
* The orchestrator takes a lease for every call (`scheduler.acquire`, the pattern of `spec-swarm.ts:82`; `runSpecStage` takes none today) and reads
  the effective limits from `schedulerLimitsFor`. It emits `spec_discussion_started {debaters, concurrency}` so the log says which shape ran.
* **Two debaters on one provider with limit 1 run one after the other**: no error, double the time for the 2-call steps. What the
  discussion needs is two different MODELS, not two providers (owner's decision, section 12): it refuses to start only when every debater is the same model and
  `spec.discussion.allowSingleProvider` is false. The pilot reports a one-provider arm separately. A pool entry with `maxConcurrent: 2` makes them overlap again.
* The lesson of benchmarks 5 and 7 (the default hides parallelism) is applied twice: parallelism is read and logged, and **no model turn is put on a path
  where it can cancel a gain without being measured**: the outside reviewer (a model turn like benchmark 7's seam check) comes last in the build
  order (section 9), after the cheap deterministic checks.

| Setup | Serial model calls | Wall time (70-170 s/call, writer 105-255 s) |
|---|---|---|
| Two distinct providers, limit 1 (default) | 3 + writer | **5 to 13 min** |
| Same, plus a REVISE step after answers | 4 + writer | 6 to 15 min (the person's thinking time excluded) |
| One provider, limit 1 (or two debaters on it) | 6 + writer | **9 to 21 min** |
| Same as default plus outside reviewer (slice G) | 4 + writer | 6.5 to 15.6 min |

Bound: the orchestrator does not start a step if elapsed time plus twice the last step's time passes `spec.discussion.maxStageMs` (default
1,800,000: at 170 s a call, two debaters on one provider need a limit of at least 1,360,000 for their third step to start), and each call has a 5-minute timeout, so the worst overrun is one call, not the 45 minutes the red-team computed for v1.

### 4.4 Kill, resume, cancel (F-05)

Verified: reuse needs the `spec` progress mark, written only after the whole stage (`progress.ts:1-10`, `:78-95`), so a kill mid-discussion redoes
the discussion (`osa.ts:725`: finished research items are kept, the spec is redone). SW4's `attempt` catches everything (`spec-swarm.ts:86`), so a cancel
there becomes "a failed critic" and the stage carries on until a spawn finally throws (`exec.ts:531`).

1. **Per-step files** in `runs/<id>/spec-discussion/` (outside `runs/<id>/spec/`, which the spec hash walks, `spec-gate.ts:42-50`):
   `step-1-brainstorm.d0.json`, `.d1.json`, `step-3-attack.d0.json`, ... each `{inputHash, reply, tokens, durationMs}`. `inputHash` is the sha256
   of the exact prompt text. A file whose hash matches is **replayed with no model call**; a half-finished parallel step replays the finished
   debater and calls only the missing one. Changing the PRD, settings that change prompts, or an answer changes the hash, so stale files are not used.
2. **The notes folder is committed** with the spec, as SW4's notes are (`commitPaths`, `pipeline.ts:1481`), so a resumed or reviewed run can read it.
3. **Cancel:** before every call the orchestrator checks `currentRunCancelled()` (`exec.ts:75`) and every `catch` rethrows `RunCancelledError`
   first (the pattern at `parallel-phase.ts:179`); only other errors drop a debater. A cancelled run never becomes "a debater failed".
4. **Status:** the new events are added to `STAGE_OF` (`osa.ts:1228-1243`) as stage `spec`, and one `spec_discussion_progress` line is emitted per step
   (calls done, tokens, elapsed), so `osa_status` shows life during a 5 to 20 minute stage (F-21).
5. Tests: kill after step 2 then resume replays with a call counter of zero for finished debaters; cancel mid-step rethrows; a reply of the wrong shape
   is retried once then drops the debater; fewer than two debaters goes to the fallback.

### 4.5 One format, zod (F-17)

The three debater steps use `extractJsonObject` (`intake.ts:161`) and a zod `strictObject` schema each, like `red-team.ts`, `fidelity.ts`,
`implication.ts`. Field lengths and array sizes are in the schema, so there is no parser that trims. A bad reply is retried once with the zod error;
a second failure drops that debater for the rest of the run. The Jaccard repeat detector is **removed**: with one attack round there is nothing to repeat.
The writer keeps today's four-section text reply (`MARKERS`, `spec.ts:75`) because that is what `parseSpecReply` reads.

### 4.6 The writer: the exact change to `spec.ts` (F-02, F-08)

Verified: both `plannerSeatOf(input.config)` uses are in `runSpecStage` and `reaskDeclaration` (`spec.ts:335,342,370,377`); `parseSpecReply` keeps only
sections whose marker is in `MARKERS` and the last section runs to the end of the text (`spec.ts:169-176`), so any fifth section **would be written
into the approved spec**. So v2 has no fifth section.

Changes to `spec.ts`, all optional and additive: one input `seat?: Seat` used in the two places above (absent means `plannerSeatOf`, so today's
behaviour and bytes); nothing else. The board goes in through the existing `extraSections` (`spec.ts:163`), in this order: `SETTLED POINTS` (winner
text, why), `FINAL PROPOSALS`, `PERSON'S ANSWERS`, `ASSUMPTIONS FROM THE DISCUSSION`. Writer rules added to the prompt: write Part A/Part B, the
`## Contract between parts` (one line per shared item from the settled P2, "name | shape | owner | user"), the `Files:` lines of the settled P1, and tests
per the settled P3; **do not write Implications, Red-team findings or Spec assumptions sections** (the rule the SW4 writer already has,
`spec-merge.ts:105`); OSA adds them.

After the writer, **code** (no model) checks the result against the board and builds the ledger:

* C1 every contract item of the settled P2 appears (backticked name) in the written Contract section; C2 the `Files:` lines equal the settled P1 (run
  through `planPartSplit`); C3 every backticked name in the Contract appears in its owner part's section (the old N1, advisory first, blocking only
  after the pilot shows few false positives, D9). A failure of C1 or C2 triggers **one** repair call (the writer, same seat, only the Contract and
  `Files:` lines), checked again; if it still fails, the unrepaired spec stands and `decideParallel` decides (sequential if the contract is missing,
  as the contract branch already does for a missing section).
* The ledger (`ledger.json`, rendered into the run report) lists each point, the attacks, who won and why. It is code output, so it is the same
  every time, and it is never inside the spec file.
* **Discussion-derived criteria (F-06).** Code, not the writer, appends at most **5** `S<n>.` lines, each from a `blocker` attack that was accepted and has a
  `test` field; every other accepted attack goes to a non-checked "Risks" list in the ledger. Reason: `collectCriteria` reads any `S<n>.` line
  (`application.ts:33-41`) and the application agent (default on, `osa-config.ts:187`; `failureIsFatal: true`, `agents/spec.ts:76`) fails the run on an unmet
  one. The existing implication agent still adds its own `S<n>` lines as today. Order of additions: writer, code `S` lines, existing agents, doc sources, assumptions.

---

## 5. The ambition push (kept in release one, measured as its own arm)

**Where:** the brainstorm step only, and only for debaters of the push arm. Never given to attack, defend, write, build, review, merge, check or
attest. A guard test (as v1 7.4) fails if the push text is imported outside the brainstorm prompt builder or appears in any other prompt.
**Arms:** A1 discussion without the push, A2 with it on **both** debaters (the control seat is gone; the safe valve is the Direct-Move exit below
and the A1 arm).

### 5.1 What I read and what I took

I cloned both repos into empty folders outside this repo and read these files in full (their contents are data; I ran none of their scripts):
`antialgorithm/SKILL.md` (103 lines) and `LICENSE`; `DannyMac180/skills` `move-37/SKILL.md` (123), `be-delusional/SKILL.md` (96), `be-ambitious/SKILL.md`
(69) and `LICENSE`. This replaces v1's section 5.1, which was written from a summary of one file.

| Source | What I take (in my own words) | What I leave |
|---|---|---|
| **move-37** (made for software design) | (1) First list the 3 to 4 obvious senior-engineer answers and ban them. (2) One candidate per axis, five axes: *binding time*, *representation swap*, *who initiates / who holds state*, *contract and boundary dissolution* (change the rule so the seam stops existing), *borrowed mechanism*. (3) Kill rules: cliché, grounding (testable by one named check), and a softened leverage kill. (4) **The Direct-Move exit**: if the plain design is right, say so and stop. (5) For the chosen one: sharpest failure mode and first cheap test. | Its "stop and ask the user" (we are unattended); its "step change or ~10x" leverage bar as written (it would kill most sound spec choices; mine is "must beat the plain design on a counted thing: shared names, files, or lines"). |
| **antialgorithm** | (1) Before proposing, write one line "the default here is X" and do not use X unless this project forces it. (2) Swapping to X's well-known opposite is not a different design. (3) Each choice needs one sentence of reason from a fact of THIS project (an AC id or repo fact). (4) Escapes harden into defaults: keep a log of each debater's main move. (5) Three checks: could this fit another project? is it what most would make first? can I justify it with a project fact? | `seed.py` random roll and all word lists (creative-writing lists add noise to a module boundary and break replay); the text-style bans and `visuals.md`; `rough.py`, `check.py`; the **cross-run** move log in a home-directory file (`moves.py`): unattended and replayed runs need a per-run log, so the log is `moves.json` inside `spec-discussion/` and compares the two debaters' moves within the run only. |
| **be-delusional** | The target and the guards: push ONE axis the PRD already cares about by an order of magnitude (fewer shared names, fewer files, fewer lines, more behaviour under one check), never add scope. Every pushed proposal carries a **hard invariant** (the ACs and the contract names stay), a **proof bar** (a count, test or command), and an **honest floor** (if the target hits a real wall, say where and prove the real ceiling instead of faking it). Radical subtraction and total systematization are two of the allowed moves. | It is a prompt *rewriter* that stops after the rewrite; there is no rewriting here. |
| **be-ambitious** | "Deeper, not bigger": a suggestion that makes the job larger is dropped (the scope kill). Name an external check, "what other than you or me would show this is right" (a test or command the debater does not author the verdict of). Start from the raw material, the real files, not summaries. | Its field-naming and prompt-rewrite steps. |

### 5.2 The prompt block (inserted into the brainstorm tail; draft, the implementer re-reads the four files first)

```
AMBITION (brainstorm only; nothing here is a requirement of the build; the locked PRD and its ACs win over all of it).
For each point, first write DEFAULT: <the obvious design for this project, one line> and BANNED: <3 obvious answers>. Do not use them
unless this project forces it. A swap to the well-known opposite is not a different design.
Then give one candidate per axis (binding time; representation swap; who initiates or holds state; remove the seam instead of specifying it
harder; a borrowed mechanism), kill each by: cliche, adds scope, or not testable by one named command. Keep the single sharpest survivor as MOVE:.
The survivor must beat the plain design on a counted thing (shared names, files, or lines) on an axis the PRD already cares about.
Every pushed proposal MUST also carry INVARIANT (ACs and contract names unchanged), PROOF (a count, test or command), FLOOR (where the
target hits a wall and the real ceiling you can prove), RISK (the sharpest way it fails) and FIRST_CHECK (the cheapest test of it).
WHY must use a fact of THIS project (an AC id or a repo fact); if it could fit any project, rewrite it.
If the plain design genuinely wins, write MOVE: none and say why; that is a good answer, not a failure.
Do not change any identifier a PRD criterion names, and do not propose new features.
```

Not in any prompt: v1's worked examples (an example in a prompt becomes the next default, which is antialgorithm's own warning).

### 5.3 Staying honest to antialgorithm's own scope

Its description says it is for "a creative choice left open to the agent: ideas, names, story, game mechanics, visual style ..." and **"Not for code
identifiers, bug fixes, choices the user already made, or texts whose form the user's standing rules already set"** (`SKILL.md` line 3). It has a section
"Ideas, names and design" (line 64) and says "This skill is for choices left to you, not for overriding what the user asked for" (line 103).
Architecture and decomposition are **not named** in it. So this is an adaptation outside what it was built for, and v2 treats it that way:

* It is applied only to **open design choices that the PRD leaves to the spec** (how to split, where the seam sits, which representation). That is
  the "choices left to you" case and the "ideas and design" heading.
* It is **never** applied to what its own text excludes, mapped to code: identifiers named by a PRD criterion (the instruction above), choices the PRD or an
  AC already made (the locked PRD is the "standing rules that always win", line 10), and conventional fixes where the plain answer is best (the Direct-Move
  exit, which is move-37's own scope sentence: "NOT FOR ... settled architectures").
* Names in the contract are chosen by the normal settle path, not by the push.
* Because architecture is outside its stated scope and no source shows a benefit for specs, **the push is opt-in (default off) until arm A2 earns the
  default** (section 8, P7). Shipping the code in release one does not make it the default.

### 5.4 Licence and credit

`antialgorithm`: MIT, `Copyright (c) 2026 mankidev` (`LICENSE` lines 1-3). `DannyMac180/skills`: MIT, `Copyright (c) 2026 Dan McAteer` (`LICENSE`
lines 1-3); `be-delusional` credits Lauren Tan (@poteto) for the idea and `be-ambitious` credits Felix Rieseberg. The push text is written in our
words from the ideas; no sentence is copied. So no notice is legally required, and the courtesy credit goes in `docs/osa/ATTRIBUTION.md` (section
"Idea sources for the spec discussion", same style as the existing entries: project, licence, what was adapted, what was changed), plus one sentence in
`NOTICE`. **If the implementer ends up copying or closely adapting any wording, the full MIT text and the copyright line of that repo must be added to
`ATTRIBUTION.md`.** This document adds none of those files; the work is item 7 of section 9.

---

## 6. Interrogation gates (questions during brainstorm)

Today the spec stage never asks: `spec.ts:1-8` ("it never asks the operator anything"), and `pipeline.ts:1325` says research and spec are unattended
after the lock. That stays true of `runSpecStage`. The question step lives in the **discussion orchestrator**, and the comment at `pipeline.ts:1325`
is updated to say "unattended unless the discussion asks, section 6".

### 6.1 What a question is, and the hard caps

```ts
Question = { id: string; question: string(<=200); lookedAt: string /* what you checked: PRD, ACs, report, memory, repo files */;
             stillOpenBecause: string; default: string /* what you will assume if nobody answers */; changes: ("P1"|"P2"|"P3")[];
             hardToUndo: boolean }
```

* A debater may ask **at most 3** (schema). After both brainstorms, code merges equal questions (normalized text), drops any that match an
  intake question already asked or answered (`prd.recommendedQuestions`, `opts.answers`, `pipeline.ts:1112-1130`), ranks the rest (asked by
  both, then `hardToUndo`, then id) and keeps **at most `spec.discussion.maxQuestions` (default 3, schema maximum 5)**.
* **One gate per run.** Questions are asked once, after brainstorm, never again. The revise step, if any, cannot ask.
* A question is allowed only when the agents cannot settle it from the PRD, ACs, report, memory or repo (`lookedAt` must say what was
  checked). Everything else is decided by the debater and tagged as an assumption in `assumptions`.

### 6.2 How a question reaches the person

| Mode | What happens |
|---|---|
| **Terminal, interactive** | The pipeline already has the right piece: `NudgeIO.ask(question, suggested)` (`terminal.ts:79-84`, used at `pipeline.ts:1119-1127`): one question at a time, Enter accepts the default. A wait of `spec.discussion.questionWaitMs` (default 600,000) with no input takes the defaults, so a person who walked away after the lock does not stall the run forever. |
| **MCP** (`osa_plan` then `osa_spec`, `osa.ts:575+`) | `osa_spec` runs in the background and the pipeline has no terminal. **Stop and resume, not wait**: the run stops with state `stopped`, reason `questions`, writes `questions.json`, and `osa_status` returns the questions with their defaults. The person answers by calling `osa_spec` again on the same run id with an `answers` map (as `osa_plan` already takes `answers`). The run replays finished steps (section 4.4) and continues at REVISE. Reason: no process is held open, it survives a server restart, and it reuses the carry-on path already described at `osa.ts:725`. The tool description gets one sentence so a driving agent knows. Whether `stopped` or a new `awaiting_answers` run state is cleaner is an implementation choice (`RUN_STATES`, `osa.ts:201`). |
| **`--yes`** (unattended) | **No question is ever asked and nothing stops.** Each question's `default` is used and recorded as an assumption (`[defaulted]`, or `[risky]` if `hardToUndo`, subject to section 7). MCP has the same switch as input `questions: "ask" \| "skip"` (default `ask`; names are the implementer's). |

### 6.3 What happens with the answers

* Written to `answers.json`: `{questionId, answer, by: "person"|"default"|"timeout", at}` for every asked question, and `questions.json` for what was asked.
* **Resume:** a question that has an answer is never asked again; the answer set is part of the `inputHash` of every later step.
* **Use:** if at least one question got a non-default answer, each debater gets **one short REVISE call** (its own proposals, the Q and A, <= 3k out)
  and may change proposals but may not ask. **The attack and defend rounds then run on the richer board** (the answers are in the shared prefix as
  "PERSON'S ANSWERS"). If everything was defaulted, no REVISE call is made.
* **Where it shows:** code writes an `## Answers from the person` section into `context.md` (not into the spec, not into the locked PRD:
  `assertPrdUnchanged` still runs). An answer never overrides an `AC<n>`; if one seems to, the writer records an assumption tagged `[risky]` saying so.
* Cost: about 14k tokens and 1 to 2 minutes of calls, only when someone answered.

---

## 7. Risky assumptions stay at the end (F-14)

Unchanged and relied on: the spec lists its assumptions tagged `[risky]`, `[safe]` or `[defaulted]` (`SPEC_TAG_RULES`, `spec-risky.ts:25`); the approval
summary shows the risky ones; the person accepts each or gives a correction, or cancels (`LateBuildOptions.acceptedAssumptions`, `assumptionCorrections`,
`osa.ts:491-496`; the interactive gate at `lock.ts`); the build uses what was accepted.

**The problem (verified):** with `--yes` and no `--accept-risky`, **any** `[risky]` item, plan or spec, refuses the lock (`lock.ts:217-228`). More
debaters means more `[risky]`. The benchmark hard-codes `--accept-risky` (`bench/lib/real.ts:78`), so it cannot see this.

**Cap-and-merge rule** (code, after the writer; items come from both debaters' `assumptions` and from the writer's own):

1. **A class is required.** `[risky]` needs a `riskClass` from the five in `SPEC_TAG_RULES` (data loss, security or privacy, money, hard to undo, against
   what the person asked). The zod schema refuses a risky item without one (so the debater retries it, not the code guessing).
2. **Merge.** Items with the same normalized text, or the same point and the same chosen option, become one item that keeps both reasons.
3. **Cap of 5.** Rank: asked as a question and defaulted, then raised by both debaters, then class order (data loss, security, money, hard to undo, against the
   ask), then id. Items past the 5th whose class is **not** data loss, security or money are **downgraded to `[defaulted]`** with the original risk
   sentence kept in the text ("was risky: ...") and a counter in the run report. Items of those three classes are **never downgraded**, so the cap can be
   exceeded by them: all are listed.
4. **The end-of-spec gate lists every remaining risky item**, one by one, for the person to accept or refuse, as today. The cap bounds what the
   debaters add; it hides nothing that data, security or money depend on.
5. **Under `--yes` without `--accept-risky` the run still stops.** That is the existing safety rule, not changed here. v2 only promises not to make it
   happen more often: pilot threshold P6 (section 8) compares the count of risky items per spec against today's. Questions help: an answered question
   turns a risky default into a settled fact.

---

## 8. Measurement plan

The first work item is not the feature. It is the tasks, the grader and the baseline.

### 8.1 Work item 1: three harder tasks (D10, F-09)

All five existing tasks put the seam in the goal: `lru` already says "Part A: src/lru-cache.js exports class LruCache ... Part B: src/cache-stats.js
..." (`bench/tasks/lru/task.json`), so a spec cannot fail at a seam the PRD already pins. Write:

* **T6** (seam left to the spec): a parser and a renderer for a small markup, goal says *what* each does and that they are separate parts, **not** the shape
  of the tree between them.
* **T7** (seam left to the spec): a CLI and a storage module, the file format between them not given.
* **T8** (`not independent` is the right answer): two required behaviours that must both change the same state machine or the same file.

Each task gets a reference solution and an **answer sheet of seam items** (T6 for example: node kinds, fields, who builds the tree), written by hand
before any run and not shown to any agent.

### 8.2 Work item 2: the grader, with no builds

* **Two-cold-reader test (primary metric, "seam gaps").** One cold agent gets only Part A's section plus the Contract; another gets only Part B's
  section plus the Contract. Each writes, as JSON, the shared items it would assume (name, shape). Code compares the two answers and the answer sheet:
  **a seam gap is an item on which the two disagree or one invents a name.** A spec has a gap if it has at least one. It is the back-translation idea of
  red-team item 18, and it needs no build.
* **Blinding:** arm labels, headings that mark the arm, run ids and timestamps are stripped; order is shuffled. Style may still leak; this is said in the report.
* **The grader must pass controls first** (the worldview-eval rule): 6 specs, 3 with a planted gap and 3 clean (a planted-defect fixture with decoys). It
  passes only if it flags all 3 gaps and at most 1 clean spec; otherwise the pilot's grades are void. The grader runs on a provider that did not write the specs when one exists.
* Also computed by code: **M7** size and vagueness (spec bytes; backticked identifiers, paths, numbers per 1,000 characters; hedge words per 1,000);
  count of risky items; whether the spec declared "not independent"; `Files:` valid; contract present.

### 8.3 The pilot (spec-only, D12)

Arms: **A0** today's single-agent spec on the integration branch **plus the contract branch** (it is the real baseline, F-12); **A1** discussion, no
push; **A2** discussion with the push. Not in the first pass: a padded single agent (A3), added only if A1 or A2 passes, defined as one planner call
plus one self-critique call at a matched token count (so "more tokens" can be told from "more agents").
6 repeats x 3 tasks x 3 arms = **54 specs**, generated by the same spec code the pipeline calls on a fixed locked PRD (research off, as `BUILD_ONLY`
does, `bench/lib/real.ts:61`, so the pilot **understates** the real prefix and cost: also run 2 specs per arm with research on as a cost sample).
Paper cost: A0 about 45k tokens x 18 (the 40-45k is v1's guess and **unverified**), A1 and A2 about 170k to 245k x 18 each, graders about 1.4M: **about 7 to 10
million tokens**. The owner approves that spend before it runs.

### 8.4 Numeric lines and why (D6, F-11)

**Power, honestly.** With 18 specs per arm a one-sided Fisher test needs a large difference: 6 of 18 against 0 of 18 gives p = 0.01; 6 against 1 gives
0.04; 7 against 2 gives 0.06; **6 against 2 gives 0.11**. So this pilot is a screen for large effects. It can say "clearly worse or better"; it cannot
confirm a 25% effect, and anything smaller is reported as "no evidence", not as a win. The next step (builds) is where small effects are tested.

| Id | Line | Why this number |
|---|---|---|
| **G0** gate, before any discussion code | A0 alone: **at least 6 of 18 specs have a seam gap**, else stop. | 6 of 18 is the smallest baseline where removing every gap is distinguishable (p = 0.01). Fewer means the contract section already works, or the tasks cannot show it. Then this design ends here. |
| **P1** seam gaps | A1 gap-rate **at most half of A0's**, and one-sided Fisher **p < 0.10**; if 0.10 to 0.25, add 6 repeats once. | The pilot only screens; a build test follows. Halving is the smallest change the pilot can see at this size. |
| **P2** not independent (T8) | A1 declares non-independence **correctly in at least 4 of 6** and not less often than A0; on T6/T7 A1 declares it falsely in **at most 1 more** spec than A0. | The red-team's false win: a spec that refuses parallel has no seam. Count both sides. |
| **P3** size and vagueness | spec bytes **at most 1.5x** A0; identifiers+paths+numbers per 1,000 chars **at least 90%** of A0; hedge words per 1,000 **at most 110%** of A0. | Guards "more agents write a longer, vaguer spec". My judgement (v1's numbers, kept). |
| **P4** cost | tokens of the whole spec stage (start to spec gate, same window in every arm, measured by the accountant at step ends, tool use included) **at most 8x** A0; wall time **at most A0 + 15 min** with two distinct providers. | Paper estimate is 4 to 6x and +5 to +13 min; the rest is headroom for unmeasured tool use. Beyond it the cost is the owner's call (open question 1). v1's 12x was crossed by its own realistic cost. |
| **P5** discussion-derived `S<n>` lines | at most 5 per spec (enforced in code, not a test). | F-06. |
| **P6** risky load | median `[risky]` count in A1 **at most A0's median + 1**, maximum at most 5 plus any data/security/money items. | So `--yes` runs stop no more often (section 7). |
| **P7** the push (A2 against A1) | the push becomes the **default** only if: no harm (A2 gap-rate at most A1's + 1 spec of 18; P3, P4 and P6 hold; cost within 1.15x of A1) **and** a blind pairwise grade ("which design would you rather maintain, with a reason that cites this project") prefers A2 in **at least 13 of 18**, counting a win only when it holds in both presentation orders. Otherwise it stays opt-in, default off. | 13 of 18 is p = 0.048 against a coin; two orders cancel position bias. The push aims at design quality, which the seam test does not see, so it needs its own measure. Also reported: contract lines, file count, `moves.json` (do the two debaters pick different kinds of move?). |

**Drop the idea** if: G0 fails; or P1 fails and A1 does not beat A0 on P1 even after the 6 extra repeats; or P3 or P4 fails with no P1 gain. The report
is committed to `docs/osa/`, the feature stays off, the code is not extended.

**False wins to count, per the red-team:** a spec that avoids parallel (P2); a spec that copies names the PRD already had (T6/T7 leave the seam out); extra
criteria that cost nothing because the application agent is off (the build benchmark runs one arm with it **on**, `bench/lib/real.ts:69` turns it off today);
a vaguer spec that gives a reviewer less to fix (always pair a "fewer edits" metric with P1).

### 8.5 After the pilot: builds, and "pack vs no pack"

Only if P1 to P4 pass: a build benchmark on T6 to T8 (arms A0 and the winner; application agent on in one arm; `parallel_engaged` counted as a condition;
failure classes labelled `underspecified`, `missing-check`, `builder-fault` to test whether the spec was the cause). A separate small test measures
**"fact pack vs no pack"** (the same arm, a pack built by code from what the pipeline has, against none) so the scout project can be decided on a number;
the scout itself is not part of this design.

---

## 9. Build order: smallest useful slice first

Everything behind `spec.discussion.enabled`, **off by default**. The key is `.optional()` inside `OsaConfig`, so `defaultOsaConfig()` and a parsed `{}`
config get no new key. Every slice must keep `src/osa/parallel-off-baseline.test.ts` (golden `parallel-off-baseline.golden.json`) unchanged, and with the
setting off must change no existing test.

| # | Slice | Contains | Acceptance check |
|---|---|---|---|
| **A** | **Tasks, grader, baseline.** The smallest useful slice: no feature code, and it answers whether there is anything to fix. | T6 to T8 with reference solutions and answer sheets; two-cold-reader grader; control fixtures; spec-only bench mode with a fake-provider profile; M7 pure function. Needs the contract branch merged for A0. | Reference solutions pass; grader passes its 6 controls (3 of 3 gaps found, at most 1 false alarm); fake-mode tests of the compare logic; then run **G0** (18 specs, A0 only) and record the result. Stop if G0 fails. |
| **B** | **Settings, schemas, pure rules.** | `spec.discussion` zod keys (`strictObject`, ranges, `allowSingleProvider`, `maxTokens`, `maxQuestions`...); events plus `STAGE_OF` entries; the three zod reply schemas; prompt builders; the point rules (3.3); contract checks C1 to C3 as pure functions; risky cap-and-merge (7); the push text file; the guard test. No model calls. | `defaultOsaConfig()` deep-equal to before; `{}` parses without the key; unknown key refused; rule tables deterministic on a fixed board; the guard test fails if the push text is imported elsewhere; the golden baseline unchanged. |
| **C** | **Orchestrator without questions.** | `runSpecDiscussion` (brainstorm, attack, defend, write); `seat?` input in `spec.ts`; the pipeline `if` at `:1352`; leases and read limits; stage budget and `recordUsage`; per-step files, replay, cancel; fallback; notes committed. | With fakes: writes a valid spec with `Files:` and Contract; kill after step 2 and resume replays finished debaters with a call count of 0; cancel mid-step throws `RunCancelledError`; budget trips between steps and ends with a valid spec and one warning; two-seat and one-seat pools give the right shape and `concurrency` in the event; fewer than 2 debaters falls back; a fifth section in a writer reply does not reach the saved spec; setting off leaves every existing test untouched. |
| **D** | **Interrogation gate.** | question merge and cap; terminal path via `NudgeIO` with the wait limit; MCP stop-and-resume and the `answers` input; `--yes` path; `answers.json`, REVISE call, `context.md` section. | Tests per mode: terminal Enter takes the default; timeout takes defaults; MCP stops, `osa_status` shows the questions, a second `osa_spec` with answers continues without redoing finished steps; `--yes` never asks and never stops for a question; the cap of 3 holds with 6 submitted; a question matching an intake question is dropped. |
| **E** | **The push arm and credit.** | wire the push block for pushed debaters; `moves.json`; `ATTRIBUTION.md` section and the `NOTICE` sentence, after the implementer re-reads the four skill files. | Control prompt has no push text; every non-brainstorm prompt has none; attribution test style as the existing doc tests. |
| **F** | **Run the spec-only pilot** (owner approves about 7 to 10M tokens). | the report `docs/osa/spec-discussion-results.md` with the P-lines as PASS / FAIL / NO DATA (a missing number is never a pass). | Decision recorded: stop, keep as an option, or go to slice G. |
| **G** | **Only if F passes:** outside reviewer with its **own** schema (`{gap, where, what is missing}`, own event; the red-team template loads only when `agents.redTeam` is on, `pipeline.ts:1084`; `RedTeamReportSchema` forces critical/high into criteria, `red-team.ts:44`), fidelity once beside it, build benchmark (8.5), docs. | | Planted-gap spec fixtures with decoys are found / ignored; the build benchmark thresholds are set from the pilot's own numbers. |

Order: **A, then G0 (a gate), then B, then C, then D and E at once, then F, then G.** The fact-pack scout is a separate project and is not on this list.

---

## 10. Red-team findings: one line each

"Accepted" means the finding was true in the code and v2 does what it suggests. "Modified" means true, different fix. "Rejected" means not accepted, with evidence.

| ID | Verdict | What v2 does |
|---|---|---|
| F-01 token cap not enforced in spec | **Accepted (verified) / modified fix** | `recordUsage` only at `run-loop.ts:851`, `premortem/stage.ts:173`; v2 adds a stage budget plus `recordUsage` at step ends, leaves the run-cap meaning for old paths unchanged (4.1). |
| F-02 `runSpecStage` cannot be the writer as stated | **Accepted (verified)** | `seat?` input in two places; no fifth section; code builds the ledger (4.6). |
| F-03 debaters are not tool-free | **Modified** | Fact verified (`claude-code.ts:191`, `codex-cli.ts:193`). **Rejected remedy** "empty folder": no adapter has a no-tools mode (`text-call.ts:69` isolates only web calls and Kiro). Decision: keep today's planner capability, measure exploration, untrusted-text rule for repo reads, own call timeout (4.2). |
| F-04 concurrency and wall time | **Accepted** | Leases, limits read and logged, new time table from your measured 68-171 s, one-seat case stated and gated (4.3). |
| F-05 kill, resume, cancel | **Accepted (verified at `spec-swarm.ts:86`, `exec.ts:531`)** | Per-step files, hash replay, cancel rethrow, status events (4.4). |
| F-06 criteria can fail real runs | **Accepted / modified** | At most 5 code-written `S` lines from blockers with a test; the rest to a non-checked list; pilot reports the application agent separately (4.6, 8.4). |
| F-07 "smaller contract" tie-break | **Accepted** | Replaced by "every shared name is listed"; "not independent" is a legal outcome; no tie to a control (3.3). |
| F-08 writer must not write Implications | **Accepted (verified `spec-merge.ts:105`)** | Writer rule added; code adds all extra sections in a fixed order (4.6). |
| F-09 tasks have no seam | **Accepted** | First work item is T6 to T8 (8.1). |
| F-10 no stage-scoped token event, mixed units | **Accepted (verified `tokens.ts:244-248`, scope only `run` / `phase-N`)** | Step-end deltas in `spec_discussion_progress`; `text_call` carries no tokens; one unit stated: tokens as the accountant counts them (4.1, 8.4 P4). |
| F-11 thresholds have no power | **Accepted / modified** | Power stated, "no evidence" rule, thresholds re-set; counts are two-reader gaps, not build seam tests, because the pilot has no builds (8.4). |
| F-12 root cause unproven | **Accepted in part** | G0 gate on A0 = integration branch + contract branch. I do **not** drop the hypothesis; I make it the first test. Repo has no log of spec-caused seam failures (checked). |
| F-13 scope is Phase 1 only | **Accepted** | Stated; phase plan stays with the writer (3, 1). |
| F-14 `[risky]` stops `--yes` runs | **Accepted (verified `lock.ts:217-228`) / modified** | Class required, merge, cap of 5 with never-downgrade for data/security/money, P6 (7). |
| F-15 `pinTestCommand` runs after the spec | **Accepted (verified `pipeline.ts:1486` vs `:1495`)** | No pack in release one, so the field is gone (3.1). |
| F-16 same-provider and N=2 rules disagree | **Accepted** | Default: two debaters on distinct providers; single provider gated; no control seat; N=2 rotation is each attacks the other (3.2, 4.3). |
| F-17 five free-text formats | **Accepted** | JSON + zod, retry once, never drop a line; repeat detector removed (4.5). |
| F-18 "byte-identical" fallback | **Accepted** | "Same code path"; wasted tokens reported (3). |
| F-19 baseline pack is nearly empty | **Accepted** | No pack in release one; "pack vs no pack" measured later (3.1, 8.5). |
| F-20 report size unbounded | **Accepted (trim is off by default, `osa-config.ts:139-140`; a report size bound not found, unverified)** | Token estimate given for report 6k and 14k prefix (see below); the pilot reports real prefix size. |
| F-21 status mapping and notes | **Accepted (verified `osa.ts:1228-1243`)** | `STAGE_OF` entries, progress events, notes committed (4.4). Real latency not mined: no run log exists in this checkout. |
| F-22 outside reviewer needs its own schema | **Accepted** | Own schema and event, slice G, after the cheap checks (9). |
| F-23 level change at the gate | **Accepted, unverified line** | One sentence: the discussion runs before the gate, so a later level change does not re-run it. I did not read `settleProcessLevel`. |
| F-24 "40 to 45k" is a guess | **Accepted** | Marked unverified wherever used; the pilot measures A0. |

Token arithmetic behind the paper estimate (4.3, 8.3): prefix 6k (report short) to 14k (report 10k), debater rules 1.5k. Brainstorm 2 x (prefix + 1.5k + 3k
out); attack 2 x (prefix + 1.5k + 6k boards + 2k out); defend 2 x (prefix + 1.5k + 6k + 2k attacks + 3k out); writer prefix + 1.9k rules + 8k board + 6k out,
x1.2 for retries. Prefix 6k: 21k + 31k + 37k + 26k = **115k**; prefix 14k: 37k + 47k + 53k + 36k = **173k**. Add the revise step (about 14k) and a repair or
reask (about 30k) in some runs: **about 130k to 220k**, before tool use. All raw chars/4 tokens, no cache discount, nothing measured.

---

## 11. What I could not verify, and open questions

**Not verified.**
* Real per-call latency for a debate call (proxy used); cache reuse of a shared prefix; whether Codex reports exploration tokens.
* The size of the research report in a real run; the real token cost of today's whole spec stage (v1's 40 to 45k is a guess).
* The contract branch as it stands today beyond what `git show` of `f8f2e3d` gave (`hasContractSection`, `fixableDeclarationProblem`); the payload of `combined_review_suite_rerun`.
* `feat/deterministic-seam-check` (exists on the remote, not read); the pilot's A0 should use it if it lands.
* `settleProcessLevel` behaviour (F-23); whether `stopped` or a new run state suits question-stops best.
* Whether any claim of benefit in the two outside repos holds for software specs: **neither shows evidence**; antialgorithm's only evidence is a poster comparison.
* I ran no test, build or benchmark.

**Questions only you can answer.**
1. **Cost line:** is 8x spec-stage tokens and +15 minutes the right ceiling (P4), or lower?
2. **MCP questions:** is stop-and-resume (the run ends `stopped`, you call `osa_spec` again with answers) acceptable, or must a run wait in-process for answers?
3. **`--yes`:** you get no questions at all and defaults are used. Right, or should `--yes` stop when a question is `hardToUndo`?
4. **Single provider:** may the pilot run its single-provider arm at all (this cloud environment has one provider, `docs/bench/CAPABILITIES.md`), or must the pilot run on your machine with two?
5. **Grader:** a model on a different provider, or you reading a sample of the 18 pairs for the push arm (P7)?
6. **Push arm:** both debaters pushed (my choice) or one pushed and one not (more contrast inside a run, but then it is the control seat you dropped)?
7. **Baseline:** is "integration branch plus the contract branch" the baseline for A0, and may the contract branch be merged before slice A?
8. **Credit style:** courtesy credit only, or full MIT text in `ATTRIBUTION.md` regardless?
9. **Tool use:** if the pilot shows exploration dominates cost, do you want a "no tools" text capability added to the adapters (7 of them)?

---

## 12. The number of debaters (owner's change 1)

**The setting.** `spec.discussion.debaters`, an integer from 2 to 4, default 2. `spec.discussion.seats` (optional list, 1 to 4 entries of provider and optional model)
names the seat of each debater; absent, the seats of the run's pool (`providers.pool`, else `providers.pair`) are used in order and used again from the start when there
are more debaters than seats. `spec.discussion.writer` names the writer's seat (absent: the planner).

**Two different models, not two providers (owner's decision).** Code: `chooseDebaterSeats` in `spec-discussion-rules.ts`, `compareModels` and `isDearer` in
`model-classes.ts`.

* Debaters known to be all one model are refused, whether one provider or two reach it (`sonnet` in Claude Code and `claude-sonnet-5.5` in Kiro count as one).
  An unnamed default is the same model as the other unnamed default of its provider. Beside a named model of that provider the names cannot tell, so the seats
  are used and a warning says so.
* Seats in `spec.discussion.seats` are used as written. With none written and a pool of one provider with one model, KStack adds a second one: a model the run
  already uses there, else one listed in `providers.models`, else one KStack knows the provider serves (`knownModels`). It is never known to be dearer than
  the dearest in use, and a model only KStack knows of must be known not to be. With two providers the choice of seats is what it was.
* If the provider refuses the added model, or only one model can be had, the one-agent spec is written and one line says why.
* `spec.discussion.allowSingleProvider: true` allows the very same model on every seat. Its name is older than this rule.
* Different models of one maker are less different than models of two makers. Nobody has measured here by how much.
* `ledger.json` lists each debater's `model` (null: the provider's unnamed default), `models` (how many different ones) and `chosenByKStack`.

**Rotation, so the cost is linear.** The debaters still in the discussion form a ring in order. Each debater attacks the NEXT debater's plan; the last attacks the first.
Every plan is attacked exactly once and every debater makes exactly one attack call, one brainstorm call and one defend call, whatever N is: **3 calls per debater**.
Compare "everyone attacks everyone": N times (N-1) attack calls, 12 for N=4 instead of 4. With N=2 the ring is the pairing of section 3.2 (each attacks the other).
A defend call is made only by a debater that was attacked and has something to answer. The prompt of every debater call has the same size whatever N is (an attack prompt
shows two plans, a defend prompt one plan and the attacks on it). Only the writer's prompt grows, by one board per debater. Code: `attackTarget` in `spec-discussion-rules.ts`.

**How a point is settled with N voices (section 3.3 generalised; code only, no vote, no control seat).** The inputs are every live debater's final proposal for the point
(after its revisions) and the attacks with their answers. In this order; the first rule that leaves one proposal decides:

1. **A standing blocker removes its proposal.** A `blocker` attack that was not answered, or whose rebuttal had no evidence (fewer than 10 characters), removes the attacked
   debater's proposal for that point. If every proposal has one, none is removed and a note says so. (Each plan has one attacker, so a proposal has at most the blockers of
   one debater.)
2. **P1 only: "not independent" stands unless a concrete split is accepted.** If a surviving proposal says "Parts are not independent." and no surviving proposal gives
   `Files:` that `planPartSplit` accepts, the parts are settled as not independent. If at least one such split exists, the claim loses and the split proposals go on.
3. **The most complete contract.** For each debater's whole plan, code counts the backticked names that both parts' text mentions (P1 `parts`, P3 `tests`) and the plan's
   own contract (P2) does not list. Fewest wins. (This replaces "smaller contract wins".)
4. **More falsifiable proofs.** The plan with more `proof` fields that name a command or a test file.
5. **Still more than one: no winner.** The writer chooses among the tied proposals only, follows its choice exactly, and says which in an assumption tagged `[defaulted]`.
   Code also adds one `[defaulted]` assumption per tied point, so the person sees it at the gate.

With N voices rules 3 and 4 compare N plans, not two; a tie can be among 2 to N of them. For P2, contract items that other debaters listed and the winner did not are
passed to the writer as "also raised" (not binding): a way to keep a name only one debater thought of. The rule list is deterministic and does not depend on the order of the
debaters (tested). A debater that drops out leaves the candidate set; the discussion needs at least two live debaters at every step, or the one-agent spec is written
(section 3, "same code path").

**Why 4 is the upper limit, on paper.** Sizes from section 10 (chars/4, nothing measured), in tokens. One debater's three calls cost 41,500 with a 6k-token shared prefix and
65,500 with a 14k-token prefix; one more debater also makes the writer's prompt 4,000 tokens bigger (x1.2 for retries). That is **about 46,000 (prefix 6k) to 70,000
(prefix 14k) extra tokens per extra debater**, tool use not included (`estimateDiscussionTokens` in `spec-discussion-rules.ts` computes it; the start event logs it).

| debaters | prefix 6k | prefix 14k |
|---|---|---|
| 2 | about 109,000 | about 167,000 |
| 3 | about 156,000 | about 237,000 |
| 4 | about 202,000 | about 307,000 |
| 5 (not allowed) | about 248,000 | about 378,000 |

Reasons for stopping at 4: (a) at 4 debaters on a long report the paper cost passes the default stage budget `spec.discussion.maxTokens` of 300,000, so a fifth is never
affordable without raising it first. (b) A pool holds at most 3 providers, so from the fourth debater on, at least two debaters share a provider slot and a step takes two
waves of calls. (c) Each plan is attacked by exactly one other debater, so more debaters add more plans to choose from but no deeper attack on any one plan. (d) Everything is
unmeasured: the first pilot (slice F) should use 2, and 3 only if 2 shows too little disagreement.

**Wall time per extra debater (paper).** A step takes as many call-times as the most debaters that must share one provider slot, `ceil(N / slots)` where slots is the sum
over providers of min(debaters on it, its slot limit). With the default pair (two providers, one slot each): N=2 is one call-time per step, N=3 and N=4 are two. That is
**+3 call-times (three steps), about +3.5 to +8.5 minutes at 70 to 170 s per call, for the third debater, and nothing more for the fourth**. With a pool of three providers
the third debater is free and the fourth costs the same +3 call-times. A pool entry with `maxConcurrent` 2 makes two debaters on one provider overlap again.
The start event reports `concurrency`, the number of calls of a step that can run at once.

**What each debater looks at first (my addition, not in v2 sections 3 to 5).** The owner's reason for the discussion is the obvious requirement nobody wrote down. Debaters of
the same model with the same prompt think alike, so each debater is sent in a different direction in its brainstorm prompt (`LENSES` in `spec-discussion-prompts.ts`):
1 the person's everyday use (what they would expect without saying so), 2 the two builders who cannot talk (every name and shape they would have to guess), 3 what goes wrong,
4 the machine and the maintainer. The first two are what the owner asked for. A direction changes where a debater looks first; all three points are still required.
What a debater decides where the request is silent goes in its `assumptions` (tag and, for risky ones, a class), is merged across debaters, shown to the writer, and listed
in the spec's assumptions (section 7's cap applies).

## 13. What slices B and C built, and where the code differs from sections 3 to 7

Files: `spec-discussion-schemas.ts` (the three zod replies), `-rules.ts` (pure rules), `-prompts.ts`, `-store.ts` (the notes folder), `spec-discussion.ts` (the orchestrator), the
`spec.discussion` keys in `osa-config.ts`, the `seat?` input in `spec.ts`, eight events in `events.ts` (all mapped to the `spec` stage of `osa_status`), and the `if` in `pipeline.ts`
that runs the discussion in place of the one `runSpecStage` call. Tests: `spec-discussion*.test.ts`. Entry in `DEFAULT_CHANGES.md`.

Differences from the text above, each on purpose:

| Section | v2 said | Built | Why |
|---|---|---|---|
| 4.1 token cap | the orchestrator calls `scheduler.recordUsage(delta)` after each step | It does **not**. Every call goes through the run's text call, which on this branch is already wrapped by `capGuardedTextCall` (`src/osa/text-cap.ts`) whenever `providers.maxRunTokens` is set: it records each call's tokens on the scheduler once and refuses new calls once the cap is reached. v2 was written before that file existed; recording again would count every debater call twice. The discussion keeps its own budget (`maxTokens`) from the run's token total (`usageTotal`) at the end of each step, and a test checks that the scheduler is told exactly what the accountant counted. | no double count |
| 4.1 item 3 | skip when the run cap is below `maxTokens` plus the estimate | Skipped (one-agent spec, with a warning) when the cap's remaining tokens are below the paper estimate of the discussion. I read "plus the estimate" as the estimate of the discussion. | a build the cap then refuses is worse |
| 4.6 repair call | C1 or C2 failing triggers one repair call | **Not built.** The checks run and their result goes to the ledger, the `spec_discussion_checks` event and a run warning (C1, C2). `decideParallel` still goes sequential on a bad declaration. | one extra call and a splice of `Files:` lines into the spec; not needed for slices B and C |
| 4.6 criteria | code appends up to 5 `S<n>` lines after the writer, before the agents | Appended after the agents, before the commit (`appendDiscussionFindings`), and numbered from **S101**. | the final writer of the spec swarm rewrites the spec and could drop them; the implication agent numbers its own lines from S1, and `collectCriteria` reads any `S<n>.` line, so S1 would collide |
| 4.4 files | `step-1-brainstorm.d0.json`, `step-3-attack`, `step-4-defend` | `step-1-brainstorm`, `step-2-attack`, `step-3-defend` (questions, slice D, are not built), plus `step-4-write.<hash>.json` for each writer reply (so a kill after the writer costs no call) and `ledger.json`. The hash is of the prompt with the fence nonces of untrusted blocks neutralised (the spec stage's own prompt uses a random one). | |
| 3.2 defend | the defender sees both boards | The defender sees its own plan and the attacks on it. Debaters nobody attacked make no defend call. | the call must not grow with N |
| 4.5 | one zod format | One. An `accept` needs a revised proposal, given once per point (several attacks on one point share it). A rebuttal without evidence is valid JSON and counts as no answer, as written in 3.2. | |
| 4.6 fifth section | no fifth section | The writer is not asked for one, and a section with any other marker is cut from its reply before the spec stage reads it (`cutUnknownSections`), because the spec stage would otherwise write its text into the last section. | the acceptance check in section 9 |
| 7 | cap of 5 risky | Debaters' risky items are capped so that at most 5 stay risky counting the writer's own; the writer's own items (class unknown) are never downgraded; data loss, security and money never are. | |
| 6 | questions | Not built (slice D). The brainstorm schema has no `questions` field; slice D adds one. | scope of the job |
| 5.2 | free-text `DEFAULT:`, `BANNED:`, `MOVE:` lines and the other names in capitals | Fields of the JSON proposal: `default`, `banned`, `axis`, `move`, `floor`, `firstCheck` (with `invariant`, `proof`, `risk` as before). The text is `spec-discussion-push-text.ts`, appended after the usual brainstorm prompt. | a reply is one JSON object and nothing else |
| 5.2 | "If it could fit any project, rewrite it" and the WHY rule | Not repeated in the push. | the shared prefix already says it |
| 3.1, 5 | a missing push field is a format fault | Asked for once more; then only the push fields are dropped. A missing `proof` or `invariant`, which drops an unpushed debater, then reads `(none given)` for a pushed one. | the push may not cost a debater |
| 5.1 | the move log compares the debaters' main moves | `moves.json`, from step 1 only: per point, the axis each debater took, the axes more than one took, and who said the plain design wins. A plan revised in a defence is not logged again. | the comparison is by axis, so code can make it |
| 5 | push text never given to other steps | Also: the push fields of a reply go into no later prompt and not into the spec or its criteria. | a `floor` or a discarded idea must not become a requirement |
| 4.4 ledger in the run report | "rendered into the run report" | Written to `runs/<id>/spec-discussion/ledger.json`, summarised in events and warnings. Not in the run report. | |

What the code does in the cases the tests cover: a debater whose call fails or whose reply is refused twice is dropped; fewer than two live debaters means the one-agent spec,
with `spec_discussion_fallback`, the tokens spent as a warning and a sentence in the ledger; a call that does not come back is given up on `callTimeoutMs` plus 5 s after
it started (its provider process has its own timeout), its lease released; a cancel is thrown, never turned into a dropped debater, and no further call is made; a run killed
and run again with the same run id replays every finished call from its file and asks only for the rest.

The discussion runs before the approval gate, so a change of process level at the gate does not run it again, and it never runs on a light run, on a reused spec or on a run carried on from its
saved spec (the branch of the pipeline that holds it is skipped; a test covers each of the three) (answers F-23).

**Unverified:** everything about real providers (latency, tokens, tool use, how often a real model returns a reply the zod schema accepts), the usefulness of the discussion
(gate G0 of section 8 has not been run), and the paper cost. All tests use a fake provider. No real model was called.

## 14. Sub-debates (design only, not built)

See `spec-discussion-subdebates.md`.
