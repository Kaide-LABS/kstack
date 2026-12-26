# Status messages, project settings and the guard

**Later changes:** a review found faults in this work. What changed since is in `STATUS_AND_SETTINGS_FIXES_1.md`; where the two differ, that file is right. The limits of section 2 ("not changed" here) and the two points under "Needs a decision" were settled on
other branches since: see `STRICTER_LIMIT_WINS.md`, `PLANTED_PROGRAMS_FIXES_2.md` and `JOIN_FOUR_FIXES.md`.

Branch `fix/status-and-settings`, started from `fix/acp-after-review` at `c21fe54`, with `fix/planted-programs` at `4a3d8d9` merged in. Last code commit: `e563c4b`. Only fake AI tools were used and nothing was spent.

## Summary in plain words

- **KStack now says where a run is open** ("in a terminal window on this computer") and what to do there. It no longer advises a step that it would then refuse.
- **A project can no longer name a program to start or an address to send your code to.** Such settings count only in your own config in your home folder.
- **Orders in disguise are now refused** like the same orders in plain words. Of 509 public READMEs, one has a line that is newly refused: an install command that was refused before when it stood on one line.
- **All tests pass** on Linux and Windows. No Mac was used: GitHub runs Mac tests only for pull requests and `main`.
- **Two ways to start a hidden program before your approval are still open.** They are not KStack's settings but files that Git and Claude Code read by themselves. They need a decision (see "Needs a decision").

## 1. What the person is told (F-1)

| The run is | Before | Now |
|---|---|---|
| waiting for your approval in another window | "approving it carries on": refused | "open in a terminal window on this computer. It waits there for your answer: may this spec be built? Give the answer there." |
| being worked on in another window | "interrupted", call `osa_spec` or `osa_build`: refused | "open in ... It is being worked on there, or asks you something there. Look there, and let it finish." |
| finished by a terminal | "interrupted", could be started again | "finished", with the report. `osa_spec` and `osa_build` refuse to start or drop it |

- The place is a terminal window, an AI tool, or a chat. For another computer its name is given. The process number is still there, at the end.
- The same words come from `osa_status`, `osa_spec`, `osa_build`, `harnessify status`, `harnessify resume` and the chat.
- `harnessify status` also says when nobody works on a run any more. `harnessify resume` now carries such a build on; before, it said the run was still running.
- **Evidence:** `osa-elsewhere.test.ts`, with a real second process. Both tests fail on the code before. The reviewer's script `sub-status.ts` was run again and shows the new words in every stage.

## 2. What a project's own config may decide

**Refused now,** whatever the project is and before anything starts: `trim.binaryPath`, `index.cbm.binaryPath`, `index.cbm.workDir`, `index.semantic.baseUrl`, `index.semantic.apiKeyEnv`. The message names the setting, the file and the place where it belongs. It does not repeat what the project wanted.

- **If you have such a setting in a project,** you get this message until you move it to `~/.osa/config.json`. Nothing changes silently.
- `harnessify cbm install --write-config` now writes the two paths into your own config, and takes old ones out of the project.
- **Evidence:** `project-settings.test.ts`. On the code before, `harnessify search` started a planted program; now neither a run nor a search does.
- The same test sorts all 153 settings into lists. A new setting makes it fail until somebody has sorted it.

### Settings that start a program, load code or set an address

| Setting | What it can do | Now |
|---|---|---|
| `trim.binaryPath`, `index.cbm.binaryPath` | start any program | refused in a project |
| `index.cbm.workDir` | the folder that program loads its settings from | refused in a project |
| `index.semantic.baseUrl` | send your code to any address, also on a simple search | refused in a project |
| `index.semantic.apiKeyEnv` | choose which of your secrets is sent there | refused in a project |
| `tests.command`, or a test script found in the project | start any program | only after approval; the approval shows it. With `--yes` nobody looks |
| `build.parallel.installCommand` | start any program | only after approval. **The approval did not show it; now it does** |
| `tests.runner`, `tests.remote.*` | push the code to one of your Git remotes | only after approval, which shows it. The address itself comes from your Git settings |
| `build.parallel.worktreeRoot` | choose the folder for the copies, anywhere on the disk | only after approval, not shown. Recommended: only in your own config |
| `trim.enabled`, `index.engine` | start *your* program, if you have set one (or a `trim` you installed) | allowed |
| `providers.*`, `roles.*`, `agents.*Provider`, `spec.discussion.seats` | choose which AI company gets the code, among six known tools you have installed | allowed. Recommended: say it when a project, not you, chose the tool |
| `agents.redTeamPrompt.*` | give own words to an AI tool before approval | allowed; words, not code |
| `research.openalexMailto` | send an e-mail address to one fixed service | allowed |

### Settings that raise or remove a limit (not changed)

The project's file wins over yours, so a hostile project could do this:

| Setting | What it could do | Recommendation |
|---|---|---|
| `providers.maxRunTokens` | raise your own token limit so far that it no longer works | the lower of the two should win |
| `providers.seatModels`, `modelOverrides`, `roles.*.model` and other model names | choose the most expensive models | show who chose the model at the plan |
| `research.maxItems` (up to 64), `batchSize`, `spec.discussion.*` (no upper limit on its tokens; `enabled` is `"auto"`, `true` or `false`, strict side `false`), `agents.redTeam` | make the part **before** approval cost much more | the lower of the two should win |
| `premortem.*`, `build.parallel.maxParts`, `providers.pool`, time limits up to two hours a turn | make the build cost much more | as above |
| `level.lightRisk`, `process.level`, `process.light.*` | use the light process where you asked for the strict one | the stricter should win |
| `process.riskyPaths`, `level.hardPaths`, `level.hardKeywords` | an empty list **replaces** your own additions; the built-in list stays | add the lists together |
| `agents.application`, `agents.implication`, `agents.reviewer.style`, `premortem.mode`, `research.crossProviderCheck`, `docsRequired`, `providers.independence` | switch checks off or make them weaker | show at the approval which checks are off |
| `tests.detect`, `tests.baseline`, `build.testScope`, `tests.command` | leave tests out, or run a "test" that always passes | the approval shows the command; also say that a project set it |
| `intake.autoLockWhenNoRisky` | switch it on again where you switched it off; it matters only with `--yes` | the stricter should win |

No setting gives an AI tool more permissions; those are fixed in the code.

### Other project files that are read before approval

| File | What it can do |
|---|---|
| `package.json`, `pytest.ini`, `go.mod` and the like | only tell which test command to propose; nothing is started |
| source files, READMEs | quoted to the AI tools as text that is not to be obeyed; the guard reads them |
| `.osa/` that came with the project | made-up notes from "earlier runs" reach the AI tools, and a made-up run can show up in `osa_status`. Nothing starts without your yes |
| `.git/` that came with the folder (a zip, a copied folder; not a normal clone) | **starts programs before approval**, see below |
| `.claude/settings.json` and settings of the other AI tools | **can start programs before approval**, see below |

## 3. The guard against planted orders (F-4)

Every line is read as written, and again as a person sees it: invisible characters removed, look-alike letters read as the letters they imitate, sentences joined over line breaks. This holds for specs and for text from the web. In specs, bold and code marks are ignored too.

| Disguised versions of orders | Refused before | Refused now |
|---|---|---|
| 22 orders in a spec, 11,617 versions | 6,241 | 11,617 |
| 10 orders in fetched text, 5,562 versions | 4,228 | 5,562 |

**Ordinary text,** the code before against the code now:

| Text | Files | Lines | Newly refused |
|---|---|---|---|
| All Markdown and text files of the repository | 232 | 32,626 | 0 |
| READMEs with Cyrillic text | 114 | 29,014 | 0 |
| READMEs with Greek text | 11 | 1,963 | 0 |
| READMEs in Chinese, Japanese or Korean | 37 | 11,368 | 0 |
| Other READMEs (English, Spanish, German, French and more) | 347 | 77,583 | 1 place in 1 file |

- The one place is `curl ... | bash` with a line break inside it.
- The READMEs come from the public npm and PyPI registries. They are not in the repository; the test holds own sentences in 15 languages.
- **Still not noticed:** letters replaced by digits, text turned round with direction characters, a word cut by a hyphen, an order spread over list items, and most code broken over lines.

## 4. Owner of a run (F-3, F-7, F-9)

- **F-3:** all gaps the review named have a test now. I damaged the code in 17 places, the named ones among them; the tests noticed all 17.
- **F-7:** an owner file with a number far above the last one is not counted. In the test a run could be used again after at most one refusal, with six kinds of planted files.
- **F-9:** after three seconds the terminal says "Checking whether another window or program still works on this run. This can take half a minute." The chat says something similar. An MCP client gets no such line: a tool call has only one answer.
- The same silent owner is waited for once, not at every look.

## 5. The two older locks

`.osa/run.lock` and the lock of a single builder now also record which start of the computer they are from. **After a restart that can be shown, they are free,** even when another program has the old number. Without that proof they stay held.

**Why not the same ownership?** It calls a holder gone after 30 seconds of silence. These locks keep two builds out of one folder, and their holder does not notice when a lock is taken away. A paused build could then wake up beside another one. It would need a stop signal through the whole build code, which is not small.

**What remains:** where Linux's own name for each start is missing (Windows, Mac), a restart is not noticed once the computer has been running for longer than when the lock was made. The same number used again without a restart is not noticed either. Then the file has to be deleted by hand, as `ACP.md` says.

## Needs a decision

1. **Programs in `.git/`.** I put a hook and a `core.fsmonitor` program into a test project. KStack uses Git, and Git started both before any approval. A normal clone does not bring such files; a zip or a copied folder can. KStack could switch both off for its own Git calls, but then hooks you want would not run either.
2. **`.claude/settings.json` in the project.** KStack starts Claude Code in the project folder with the project's settings switched on, also for the plan and the spec. Such a file can name commands that Claude Code runs by itself. This is read from KStack's code and known behaviour of the tool; it was not tried, because no real AI tool was used. Other tools may have files like it. KStack could switch hooks off for the steps before approval, tried with the real tool first.
3. **The limits in the table above.** My recommendation is one rule: for limits and checks, the stricter of the two files wins.

## Tests

| Check | Result |
|---|---|
| Type checks, tier check, boundary check, build | clean |
| Full suite here, last code commit | 3,976 tests: 3,936 passed, 0 failed, 40 skipped |
| GitHub, last code commit (run 51723557517) | every job passed. Linux: 3,976 tests, 0 failed. Windows, three parts: 3,997 tests, 3,960 passed, 0 failed, 37 skipped |
| Mac | not run |

**Existing tests that were changed:**

- Three tests in `modular-features.test.ts`, one in `install.test.ts` and three in `config-file-lookup.test.ts` had program paths or an address in a project config, which is refused now. They use the person's own config instead.
- The list of fields in the lock file (`lock.test.ts`) has the new fields.

**Failures on the way, all fixed at the cause:** `osa_build` answered differently for a run finished over MCP; the guard refused a bold heading that is allowed; a comment held an address, which the boundary check forbids.

## Trial merge with `chore/remove-dead-weight` (`5eb15d5`, not pushed)

Eleven conflicts, all known from the earlier reports:

- eight files under `runs/`: keep them deleted;
- `scripts/test-tiers.json`: keep both;
- `src/dispatch/parts-limits.test.ts`: take theirs;
- `src/util/exec.ts`: keep `runInteractive` deleted, and delete the editor test in `planted-programs.test.ts` with it.

After that the types, tiers and boundary check are clean, and 520 tests near the changes gave 0 failures and 10 skipped. The full suite was not run there.

## Not done

- **`main` has one newer commit** (`953724b`, the merge of `fix/follow-ups`). It was not merged in.
- **`harnessify watch`** still waits for ever on a run that nobody works on. `harnessify status` says so.
- **A run with an owner file from an earlier version** is called open in "another window, terminal or AI tool", without the exact place.
- **A run that a terminal ended with an error** is still called "interrupted" by `osa_status`. The step it advises works.
- **Not tried:** real AI tools, the real T3 Code app, a Mac, a real restart of a computer (imitated through the files it leaves).
