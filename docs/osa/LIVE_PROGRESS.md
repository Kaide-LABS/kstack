# Live progress in the chat

**Why nothing was shown.** Claude Code was started in the form that prints one object when a turn is over. The calls for the plan, the research, the spec and its checks were not watched at all, for any AI program. What was known of a builder stood inside its entry, and T3 Code shows only the title until you open it.

**What a person sees now.** Every AI turn is one entry. Its title says what it does now, and at the end how long it took. Opened, it shows the last 8 steps and the short text the AI wrote.

| Stage | Entries |
|---|---|
| Plan, research | "Planning: ...", "Researching: reads the documentation of X", one per topic; "Checking the research ..." |
| Debate, spec | "Debate, AI 1: works out a plan of its own"; "Writing the spec"; "Checking the spec: looks for weak points" and the other checks |
| Build, repair, review | "Phase 1 · Builder", "Builder, fixing the tests", "Reviewer", or "Part A", "Part B". With several at work, the checklist also says what each does |
| Tests | "Running the tests after phase 1 · running, 3 passed, 0 failed so far" |
| Final check | "Looking for hidden faults after phase 1", "Final check: tries out what was built", "Summing up phase 1" |

After 10 seconds without news the title says so ("thinking for 40 s"), in steps of 10, later 30 seconds. `harnessify watch` and `status` use the same words.

**Example** (real chat program, slow stand-in for Claude Code; seconds since the request, shortened):

```
BEFORE                                 AFTER
 0.1  Reading your request ...          0.5  Planning: ... · starting
      (nothing)                         1.3  Planning: ... · reading README.md · “I look at what is there first.”
                                        2.5  Planning: ... · searching the files for "count"
 3.2  The plan                          3.2  Planning: ... · done after 3 s
 3.6  Research                          4.4  Researching: reads the documentation of Node.js · searching the web for "word counting rules"
      (nothing)                         5.6  Researching: ... · reading the web page docs.example.com/words
 6.9  Write and check the spec          7.6  Writing the spec · reading README.md
      (nothing for 14 s)               18.1  Writing the spec · thinking for 10 s
20.5  Ready to build?                  20.1  Writing the spec · done after 14 s
23.4  Phase 1 · Builder                21.4  Running the tests before the build · running, 1 passed, 0 failed so far
      (nothing)                        26.2  Phase 1 · Builder · running npm test · “I write the counter, then I test it.”
```

A step stood in the chat 0.5 to 1.2 seconds after the program printed it.

**Which AI programs give live news.** Claude Code, Codex: yes. OpenCode: each step when it has ended. Antigravity: the kind of step only. Kiro, Copilot: no, so only the time is shown. A Claude Code version without the live form is started again as before, and then shows only the time.

**How the result stays safe.** Claude Code's live output is brought back, as it arrives, to the one object it printed before. Answer, cost, tokens, limits and chat log read that object. News do not count as a sign of life, so a stuck turn is stopped as before. Text from an AI, a file or the web is cleaned of secrets before it is cut; titles hold nothing that a chat can turn into a link or picture, and a text that sounds like a request for approval stays out of them, inside a quote bar. Approval is unchanged. The live file keeps the running turns and the last 40.

**What was tried.** Lines cut at every place, a 60 MB line, 30 MB of news before the result, unknown and broken lines, a program that dies, a cut result, a used-up limit, an old version, the time limit, a stall, a stop, a listener that throws. The answer, the failures and the token figures were compared with the old form: the same. How T3 Code draws entries was read in its source (commit `fa0ad82b`).

**Tests.** Full suite on Linux: 4,570 tests, 4,524 passed, 0 failed, 46 skipped. Type check clean. Online tests of the last code commit (`241263f`, Linux and Windows): still running when this was written. With the old code the new chat test fails: no entry says what the AI does.

**What is left.**
- Not tried with any real AI program (no paid calls) and not seen in T3 Code's own window. The first real build should confirm the live form of Claude Code. The OpenCode fields come from knowledge of its public source, not from a run.
- The trial call of a model named in the chat has no entry yet. (Those KStack makes when it chooses the AI programs itself have one since the review: "Trying out codex-cli".)
- `harnessify run` in a terminal prints nothing new; use `harnessify watch` beside it. The pre-mortem's own test run and tests on GitHub show no count.
- `test-runner.ts` and `failed-tests.ts` were not touched; the count listens from outside (`src/osa/live-suite.ts`).

READY FOR REVIEW: NO
