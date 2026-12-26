# Handover (this file is on the handover branch only)

The unfinished work is commit a7a5f0df004832bd8e03034620a0004738db2732, the parent of this one.

## The task as it was given

Repair what the first real build with KStack (Kaide-LABS/kstack) showed. You are on branch fix/first-real-run, made from main. The person asked in the T3 Code app, in an empty project, for "a small command line tool that counts the words in a text file and prints the total". Haiku built, Sonnet reviewed. The result works (36 tests pass when run by hand), but:
1. "Tests: NOT verified … Do not treat this build as tested". The test command is looked for once, before anything is built; an empty project has none, so NO new project can ever be verified, although the acceptance criteria and the spec both said `python3 -m unittest`. Repair: when none is found, the spec stage names the test command of the new project; it is shown at the approval stop as something KStack will run on this computer, is part of what the approval is bound to, and is run by KStack itself after each phase and at the end. Safety stays: only a command of a known runner in a plain form (no shell, no install, no path outside the project), nothing an AI writes later may change it, and without approval nothing runs. unittest is not known to the detection at all: add it. Also a project whose tests appear only during the build.
2. Because of 1, the pre-mortem could confirm nothing: the final message listed 5 findings as "still open" that later phases had repaired or that the spec accepts. A finding that was repaired is not "still open": say what is known (repaired, checked by the reviewer, not run by KStack), and list accepted limits apart or not at all.
3. Two extra build phases (each builder, builder, reviewer) were spent on what happens when a script closes standard error (`2>&-`), in a small tool for a person. Weigh a finding by who the thing is for and how likely it is; exotic ones become a line in the summary, not a phase. Do not weaken it for loss of data, security, or an acceptance criterion broken in ordinary use. Show on this case (use the finding texts in this brief and make the others up) and on at least 10 others what would now start a phase.
4. 9 warnings "credential-shaped content detected … in phase N turn M (…, response entry)", in every turn, though the project held no secret; the summary then told the person to "ask someone technical to check". Find what matches (probably ids, hashes or the hand-over record that every reply holds; reproduce with fake replies of the normal shape) and repair it without letting real keys through. Repeated warnings are said once, with the count.
5. The final message in the chat is for a person who does not program: first two or three plain sentences: what was made, where it is, how to try it (the example of the README), whether the tests passed; then what needs their attention, if anything; everything else (ids, hashes, internal marks such as D3_BUILD_COMPLETE_PRESENT) only in a file it names. The same for the texts of the summary.
6. The summary's title says "What Harnessify built": the program is called KStack for the person. Only texts a person sees; no command, file or folder names. BUILD_COMPLETE.md is left in the person's project: keep it with the run's files, or say why it must be there.
Another job changes src/acp/prompt.ts and src/acp/session.ts on branch feat/chat-plain-words, and one src/verify and the redo on fix/after-join: keep edits there to the lines you need. First reproduce each fault with a test that fails on the present code; at the end play the whole case through the real `acp` process with fake AI tools and put its final message in the report. Fake AI tools only; never start claude, codex, opencode or kiro-cli with a real request. No personal details: the repository is public. Work in small commits, push only fix/first-real-run. Run at most 2 test processes at a time. The online jobs of your last code commit must be green before the report.
Report: docs/osa/FIRST_REAL_RUN.md, one page in short plain English, with one table: fault, cause, before, after; the final message before and after; exact test counts as printed; what you decided; what was not tried. Commit it last, alone. Every commit message ends with this line:
Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>


You take this job over from Claude Sonnet 5.6, in the same folder with all its unfinished files (a copy of the unsaved edits: ~/jobs/b-firstrun/keep/unsaved.patch). First read ~/jobs/b-firstrun/HANDOVER.md and look at git status and the diff; trust its claims only where you see them hold, and keep what is good. The person has seen several rounds of repair and review on this work, each closing one narrow case and leaving the next. Your job is to end that: for each fault find the cause behind it, choose the simplest rule that settles the whole class, delete special cases the rule makes needless, and try your own result as a hard reviewer would before you report. Fewer lines are better than more. Build no new feature.
The part that matters most is point 1: when KStack may say that the tests passed. State the rule in one sentence in the report and make the code follow it in one place: approved command, run by KStack itself, on the final files, at least one test really run, none failed; anything else is said as it is.

## Where it stands

# Note: b-firstrun, branch fix/first-real-run (NOTHING PUSHED: all commits after b1c4299 are local)

HANDOVER.md is older; its rename and "left" parts are out of date.

## Done
- bf1a7ce fault 4; 04d405c repeated warnings; 3f50898 fault 1 (spec names the command, unittest detected); f0e3288 faults 2+3 (`weigh`, 15 cases); 4da00ee fault 5 + marker kept in runs/<id>/.
- 6a25555 fault 6, rename. Texts only AIs read stay "Harnessify" (handover.ts, no-progress.ts, run-loop.ts, step14 TURN_RULES, prompt.ts).

## Last commit ("Unfinished: handed over")
Why: "passed" was decided in several places, by exit code. Now src/osa/tests-passed.ts:
- `readTestOutput` judges each run: needs a test that ran (summaries of common runners); exit 0 without one = `no_tests`; a visible failure = `failed`. node counts a file without tests as one test: deducted.
- `finalTests`, called in pipeline.ts just before writeRunSummary: gate with `ownRunOnly` (saved passes not trusted), GitHub Actions = unverified, package.json test script changed = unverified, uncommitted tracked changes = unverified.
- Answer is `report.tests`; `testsSentence` (for-a-person.ts), renderOsaRunReport, summary, status (`testsState(report, suite)`) read it. readTestsState/TestsView removed.
- Runner env: no NODE_TEST_CONTEXT, PYTHONDONTWRITEBYTECODE=1, GOFLAGS -count=1; output cap 50 MB.

## Tested
- tests-passed.test.ts: 8 pass, 0 fail. tsc -p tsconfig.json clean.
- Rename: failed files rerun 436 pass, 15 fail, 1 skipped; then fixed; parallel+premortem pipeline 46 pass, 1 fail (assertion corrected, not rerun); cancel-no-work, planted-git, test-scope, handover 55 pass, 0 fail.
- NOT run: anything else on the last commit (that run was killed, logs empty), full suite, bench types, CI.

## Left, in order
1. Run the files that use fake test commands; fix fixtures that print no summary: phase3-e2e (line ~257), git-subfolder, suite-rerun, test-limit, run-store/fixtures, test-command-e2e ("node --version" scripts), queue_timeout sentence in suite-gate-queue.
2. premortem.ts `suitePassesAtHead` still uses the exit code: use readTestOutput (no_tests -> could_not_run).
3. parallel-off-baseline: re-record with OSA_RECORD_GOLDEN=1; check only wording, layout, marker, tests differ.
4. Add e2e: final message for failed / no tests; first-real-run-acp regex `/tests passed/i` should hold.
5. Hard review of own result; full suite, `npm run typecheck`, push this branch, CI green, then docs/osa/FIRST_REAL_RUN.md last, alone (rule in one sentence, table, messages before/after, counts, decisions, not tried).

## Traps
- watch-e2e needs `npm run build` first (dist is missing on a new machine).
- Deleting NODE_TEST_CONTEXT inside a test file breaks that file's own reporting.
- python 3.10 unittest and node 22 exit 0 with no tests. No go, cargo, pytest here: their formats are from knowledge, untried.
- go without -v cannot show that all tests were skipped. An npm `pretest` added later is not noticed.
- Possible conflicts: session.ts, src/verify.
- Old final message (before): code block "FINISHED OK (run <uuid>)", "PRD: … (sha256 …)", "Build: finished after 1 phase(s) (D3_BUILD_COMPLETE_PRESENT)", "Warnings:". New one: play first-real-run-acp.test.ts with KSTACK_SHOW=<file>.

## Script: suite in parts
`bash ~/jobs/cc/heavy.sh node --test --test-concurrency=2 <globs>`, once each for: "src/osa/**/*.test.ts" (12 min); "src/dispatch/**/*.test.ts" (5); "src/{acp,cli}/**/*.test.ts" (9); the other src folders + "bench/**/*.test.ts" (7).
