# The "Fix later" list, cleared

27 December 2026, branch `fix/later-list`. Last code commit: `16e5d47`. Only stand-in AI programs ran. What changes for a user is in `DEFAULT_CHANGES.md`.

| Point | State | What, or why not |
|---|---|---|
| Secrets that got through: `api key: X`, `=>`, `:=`, Markdown, tables, lists, XML, passphrases | Done | Hidden. `design tokens:` and `tokens[i]` are no longer hidden by mistake |
| A link or file outside the project stops the joining each time | Done | The chat names the step that helps |
| `continue` was offered where `continue with risks` is needed | Done | The right words are named at once |
| Commit numbers under "What is uncertain"; "reviews its own work" said of another model | Done | |
| Two builders: a clear sentence on why one builds after the other | Done | One test of it was wrong and made the last online run red; corrected |
| Final check: "did not pass" when nothing was seen failing | Done | Report, summary, status and chat say it could not be carried out |
| Final check: `resume` and `continue` refused | Done | Only the check is made, as often as needed. If the project was changed since, it says so and checks everything |
| Final check: 39 requirements in one call | Done | Groups of at most 8, each with its own limit. Answers are kept, only what is missing is asked again. What counts as passed is the same |
| Usage limit: debaters dropped, builds "failed" | Done | At the first such answer no new AI call starts. The run ends as at the token cap, names the time if the provider gave one, and goes on with `harnessify resume <run>` or `continue`. "Busy" is handled as before |
| `resume --accept-risky` of a `--spec-only --yes` run | Done | Goes on to the spec and ends there, without a terminal. Runs started before this version still need one: they did not note `--spec-only` |
| Every research topic fails at a limit; a builder that failed at a limit was not run again | Done | Both are carried on now |
| Waiting for the limit to lift | Not done | No setting for it exists, so the run always stops |
| Groups of the final check at the same time | Not done | They would share ports and files of one copy. With many slow groups the check can take long |
| After a stop while the spec is written, two calls that sum up and check the research are paid again | Not done | Needs a saved record of both; larger |
| A pre-mortem skipped at a cap or limit is not made later | Not done | It is said in the warnings; making it later changes the order of a build |
| A missing model named as a limit or sign-in problem | Not done | Only guessable from the tool's words |
| Nobody checks that the test command runs the waiting test | Not done | Larger; the reviewer is told to look |
| A missing test program counts as red | Not done | Belongs to `review/rerun-hang` |
| The terminal and the MCP tools do not say the cost before the start | Not done | Larger; the chat does |
| `osa_status` calls a run that ended with an error in a terminal "interrupted" | Not done | The step it names works |
| Left-over locks (Windows and WSL, a paused container, a `.taking` file); a `.venv` git does not ignore, before Python 3.13 | Not done | Doubtful: KStack would have to guess |
| `package.json` and one README line name the repository `harnessify` | Not done | The owner's decision |

**Tests.** Types pass. Full suite in 6 parts side by side: 4,578 tests, 4,532 passed, 46 skipped, none failed. It was started on `b8e320d`; `16e5d47` only adds one test, which passed. Online: [run 52052839726](https://github.com/Kaide-LABS/kstack/actions/runs/52052839726) on `16e5d47` is green on Ubuntu and Windows, Node 22 (the quick tests and those the change touches).

Not tried: real AI tools, a Mac, Windows by hand.

READY FOR REVIEW: YES
