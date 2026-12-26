# Review: the debate on large tasks

Reviewed: `872aa2b`, joined with main `e9ba165`. **May be merged: `b8a97be`** (branch `review/large-debate`), not `872aa2b`. Only fake AI tools were used: how well real models grade or debate is still unknown.

**Blockers found, all repaired in `b8a97be`, each with a test that fails without the repair**
1. *Paid twice.* After a stop or a kill, `continue` has the research checked and summed up again. A real model words that differently, and then every finished debate call was asked again. The run now keeps the research its debate began with, while the findings are the same.
2. *No way to say no after a stop.* The chat offered only `continue`, which pays for the rest of the debate. `no debate` and `continue without debate` now work there. Naming another model there shows who would debate.
3. *"No, thanks" held the debate.* In the terminal only `n`, `no`, `off` and `no debate` counted as no. Now only Enter or a plain yes holds it. The chat now also understands "don't debate" and "no debate, thanks"; before, they paid for a new plan.
4. *A pointer to nothing.* When a debate gave no spec, the summary said "see the warnings", which chat and MCP do not show. It now gives the reason.

**What I checked**
- *Grade:* 30 requests of my own through `osa_plan`'s code. With honest facts, 10 of 10 large ones got a debate and no other did, also when every grade was one too high. A missing or broken grade never caused one. The reasons shown were true.
- *Money:* `acp`, a real terminal and the MCP server name both models, the extra cost and the way to say no before the debate. Six calls told, six made. A dearer second model is announced. After a stop or kill in the attack, the defence, the spec or the review after it, only unfinished calls were asked again (in the plans' own step: not tried).
- *Models:* one provider with two models, one model, two providers, a model that is gone, and a limit during the debate only: a spec was always written.
- *Unchanged work:* with the debate off, prompts, calls and records are those of main. Small and medium tasks differ only in the plan prompt (about 230 tokens), the grade in the records, and one line shown.
- *Old settings and runs:* ten old and new config shapes gave what they say. Plans and a killed run made by main carry on, without a debate.

**The join.** Conflicts: `src/acp/session.ts` (imports) and `docs/osa/DEFAULT_CHANGES.md` (two new entries); both sides kept. No hidden break that stops a run.

**Fix later**
- *An AI that says "large" and also invents the facts* still causes a debate on medium tasks (10 of my 10, and 2 of 10 small ones). It is shown first and can be refused, but with `--yes` it is paid for. Counted, not built: also requiring one sign in the plan itself cuts this from 12 to 1 of the author's 12 medium examples, but loses 4 of 13 truly large ones. That is the owner's choice.
- A limit that also stops the spec writer ends the run; the one way on is a new request, which pays for the research again. That part of the code is not new.
- With parallel parts on, a debate that settles "not independent" without naming a file can cost one more spec call, and the writer may then look for another cut. Read in the code, not run.
- After "continue" with another model, a finished answer of the old model is used under the new one's name in the notes.
- `` `no debate` `` typed with its backticks, "no debates" and "cancel the debate" are still read as a change to the plan.

**Tests.** Types clean. Full suite once, in two parts side by side, on `b8a97be`: 4,362 tests, 4,315 passed, 46 skipped, 1 failed because that copy had no build; it passed after `npm run build`. Online on `b8a97be`: green on Ubuntu and Windows, Node 22 (fast tests and those the change touches), [run 51969166549](https://github.com/Kaide-LABS/kstack/actions/runs/51969166549). macOS and Node 24 run only for a pull request or on main.

MERGE VERDICT: YES
