# Review of the live progress in the chat

Reviewed: `feat/live-progress` (code `241263f7`) against `main` (`adc1f7a5`, still the newest at the end). Repairs: `1693b70c`. No paid AI call; stand-in programs only.

**What I tried and saw**

1. *The result of a turn.* The same stand-in `claude` was run through the code of `main` and of this branch in 16 cases: a normal answer, a 20 MB line, two results, a usage limit (exit 0 and 1), an error result, a program that dies, is killed, says nothing, hangs until the time limit, answers of 9 and 11 MB, and others. Answer, cost and token figures, failure kind and what is kept of the output were the same; only one internal sentence about an unreadable result is worded differently. Another 756 runs cut the output at different places: all the same. 300 MB of news took no extra memory. The branch's own test shows that a silent turn is still stopped as before.
2. *What gets into a title.* This was not safe; see blockers 1 and 2. The approval itself was never at risk: it does not read titles.
3. *Flooding.* Memory stays flat. The messages were too many; see blocker 3.
4. *Entries that stay "running".* One real case, and one that existed before; see blocker 4.
5. *Words.* Clear on the whole. One was untrue; see the smaller repairs.

**Blockers found, all repaired, each with a test that fails without the repair**

1. A title could sound like KStack or hold a live address: `**KStack**: ...`, `Reply **a**pprove` and `https:\/\/...` were checked before the signs in them were removed, and became real afterwards.
2. Part of a secret could show: a long path was cut before it was cleaned, and commands such as `curl -u name:password` or `mysql -ppassword` were shown whole. Such commands now show only the program's name.
3. Two AIs working for an hour sent about 9,000 to 11,000 messages to the chat, and an app may keep each one. Now it is under 2,500. News are as quick as before at first, then every 3 and later every 10 seconds. The end is still told at once.
4. While the plan is made, a slow app could get an old "running" after the "done" of the same entry, which then stayed.

**Smaller repairs**

- With several steps at once, the wrong one was marked "failed", and the title said "thinking" while a command still ran.
- After KStack was killed and the run carried on, the old turn was shown as running beside the new one.
- The short trial calls before the plan now have an entry: "Trying out codex-cli".
- The repeated test run is called "running tests once more", which stays true with `fix/rerun-hang`.

**What is left**

- Not seen with a real AI program or in T3 Code's window. Watch the first real build.
- A password that looks like an ordinary word, in a command or text KStack does not know, cannot be recognised. A secret an AI splits over two texts shows as two halves, one after the other.
- The trial of a model named in the chat has no entry yet.
- If no AI tool answers the trial calls, a small run folder with only the live file may remain.
- An older fault, also in `main`: when KStack is killed in the short moment after a part is noted as started and before its list of turns exists (`src/dispatch/parts-run.ts`), that part cannot be carried on. The online test `killed in half a` hit it once. With that moment made longer, `main` fails with the same message. This change does not touch that code; it needs a repair of its own.
- `fix/rerun-hang` was not merged yet. I joined it as a trial: no conflict, type check clean, 98 tests of the shared places run, 0 failed.

**Tests.** Full suite on Linux, in two parts, with an empty home: 4,576 tests, 4,528 passed, 0 failed, 48 skipped. Type check clean. Online tests of `1693b70c` on Linux and Windows: one test failed on Linux, `killed in half a`; the Windows parts and a re-run are not finished as this is written, so the verdict is still NO.

MERGE VERDICT: NO
