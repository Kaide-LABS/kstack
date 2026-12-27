# Harnessify

> **Harnessify** (formerly OSA, One-Shot Anything). Lineage: LOOPR (July 2026) → multi-loopr (August 2026) → OSA (October 2026) → Harnessify.
> The full history is in this repository. Licensed under Apache-2.0; versions before 2026-12-07 were MIT. The `osa` command, the `osa` MCP server name, `osa.config.json`, the `.osa/` folder and the `OSA_*` environment variables still work unchanged; see [`docs/RENAME.md`](docs/RENAME.md).

**In short.** Harnessify is a command line tool (and a local MCP server) that builds a small software project from one plain-language prompt, using AI coding tools you already have signed in. It is for people who want to describe what they need, approve one plan, and get back code, tests and a summary they can read. A first run looks like this:

1. `harnessify "<what you want built>"` in a git repository that has at least one commit.
2. It writes a plain-language plan and a spec (this includes web research).
3. You read the plan and confirm once (`--yes` skips this when nothing risky was assumed).
4. It builds phase by phase, one model writing and another reviewing, and runs your project's tests.
5. You get `runs/<run-id>/summary.md` (all the choices are in `choices.md` beside it) and the code, committed in your repository.

It needs Node.js 22 or newer, git, and at least one supported AI coding tool installed and signed in (Claude Code, Codex CLI, Antigravity CLI, OpenCode, GitHub Copilot CLI; Kiro CLI is also supported and is chosen automatically when installed). It makes no calls to a paid API of its own, but your tools' usage counts against your own subscriptions.

**Current limits, stated plainly.**

- The command line is **v0** (package version 0.5.0): flags, files and defaults can still change, and `docs/osa/DEFAULT_CHANGES.md` lists what changed.
- The **build swarm** (two builders on one phase at the same time) is **off by default** and its speed and cost benefit is **not proven**: its safety check has passed with a real model on tiny projects (`docs/osa/TWO_BUILDERS_REAL.md` on branch `test/two-builders-real`, `docs/osa/TWO_BUILDERS_STEP1.md`), but no real project has been built with it yet.
- **Kiro CLI**: Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted. Whether Harnessify falls under that is **under review**; confirm Kiro's terms yourself before using it. Harnessify prints a notice whenever Kiro is in the plan.
- GitHub Copilot CLI support is experimental (written from its documentation, not yet run against the real CLI).
- It is not yet published to the npm registry (see Quick start), so you install from a clone.

**What it is.** Give it **one prompt**. It turns that into a plain-language plan and asks you to confirm **once**. After that it runs on its own: it researches, writes a
spec, builds with one AI model writing and a different one reviewing, runs your project's tests, checks the result like a user would, and hands you a summary you can read
without being an engineer. It runs on your machine with the AI tools you already have signed in (Claude Code, Codex CLI, Antigravity CLI, OpenCode, GitHub Copilot CLI);
**one is enough**, and it uses no paid API of its own.

```
harnessify "Build a command line tool that counts the words in text files and prints a total"
```

**The build swarm (optional, off by default).** Normally each phase is built one part after another. With the swarm on, a full phase whose spec splits into two independent
parts is built by two builders **at the same time**, each in its own git worktree, then combined and reviewed once. It is off unless you turn it on, and it needs two things (one AI tool is enough; the other conditions are under [Parallel parts](#parallel-parts)):

1. a passed **safety check** (the swarm gate record) for the exact build of Harnessify you run. In the folder of your clone, after `npm ci` and `npm run build`:
   `node evals/sw5/gate.ts --real --yes-spend --install-gate`. It builds five tiny projects with Claude Code on Haiku (for another tool add `--provider <its id> --model <one of its models>`), takes about 7 minutes
   and **spends real provider tokens** (`evals/sw5/README.md`). It works only when its last lines say `GATE PASS`. It needs **Node.js 22.18 or newer**: with an older one it stops with `ERR_UNKNOWN_FILE_EXTENSION`;
2. set `"build": { "parallel": { "enabled": true } }` in `osa.config.json` (one project) or in `~/.osa/config.json` (every project). `~` is your home folder, on Windows `%USERPROFILE%`. Then start
   the app or chat that uses Harnessify again.

After every update of Harnessify, run `npm run build` and the safety check again. In the chat, the message before you approve a build says whether two builders can be used, and if not, why.

Without the record, or when a spec's parts are not independent, the build stays sequential and the run's warnings say why. The other settings (`maxParts`, `secondPass`,
`worktreeRoot`, `installCommand`) and what is and is not measured are under [Parallel parts](#parallel-parts). Its speed and cost benefits are not proven: no real-provider result is committed.

**Where the docs are.**

| You want | Read |
|---|---|
| Install, flags, configuration, MCP tools | the rest of this README |
| What changed in behaviour, and how to opt out | [`docs/osa/DEFAULT_CHANGES.md`](docs/osa/DEFAULT_CHANGES.md) |
| What exists today and what does not | [`docs/osa/CURRENT_STATE.md`](docs/osa/CURRENT_STATE.md) |
| How parallel parts work and were decided | [`docs/osa/PARALLEL_PARTS.md`](docs/osa/PARALLEL_PARTS.md), [`evals/sw5/README.md`](evals/sw5/README.md) |
| Run measurements, the review-independence rules, memory | [`docs/osa/MEASURING.md`](docs/osa/MEASURING.md), [`docs/osa/INDEPENDENCE.md`](docs/osa/INDEPENDENCE.md), [`docs/osa/MEMORY.md`](docs/osa/MEMORY.md) |
| One provider's setup | [`ANTIGRAVITY.md`](docs/osa/ANTIGRAVITY.md), [`COPILOT.md`](docs/osa/COPILOT.md), [`OPENCODE.md`](docs/osa/OPENCODE.md) in `docs/osa/` |
| Contributing | [`CONTRIBUTING.md`](CONTRIBUTING.md) |

## Quick start

You need **Node.js 22 or newer**, **git**, and at least one AI coding tool already signed in (Claude Code, Codex CLI, Antigravity CLI, OpenCode, or
GitHub Copilot CLI). One is enough.

```
# install from a clone (this gives you the `harnessify` command, and `osa` as the same command)
git clone https://github.com/Kaide-LABS/kstack && cd kstack && npm ci && npm run build && npm link
#   Planned, not available yet: `npm install -g @kaide-labs/harnessify` (the package name in package.json; the npm registry
#   returned "not found" for it on 2026-12-08). No GitHub release package is documented here because none could be verified.

harnessify doctor                                 # shows which of your tools Harnessify can use
harnessify doctor --live                          # also makes one tiny real call to each, to catch an expired sign-in
cd your-project                            # a git repository with at least one commit
harnessify "Build a command line tool that counts the words in text files and prints a total"
```

Harnessify shows a plain-language plan and asks you to confirm once; after that it runs on its own.

Install your AI tools and git outside the project: one that lies only in the project's repository (`npm install --save-dev`, then `npx`) is not
started, because a project can hold a harmful program under that name. The same holds for a `node` that lies only in the project: a tool that needs it
does not start.

Until you approve a build, Harnessify switches off what the repository itself could start through git: its hooks, its file system monitor, and the
filters and signing programs that only its own `.git/config` names (git-lfs keeps working). Git fetches nothing until then either. If the folder is a partial clone in
which something needed is missing, the run stops and says how to get it. After the approval your commit hooks run as at a commit by hand. If the project's own `.claude/settings.json` or `settings.local.json` names a helper program, or sets a variable that loads code or sends the talk
elsewhere (for example `ANTHROPIC_BASE_URL`), a run with Claude Code stops before the first AI call and names the entry. If you trust the folder, add it
to your own `~/.osa/config.json`, never to the project's config: `{ "allowProjectSettings": ["/full/path/of/the/folder"] }`.

This protection is made for a project that you download from GitHub: `git clone` brings no settings or hooks of the other side's `.git` folder.
A project folder that somebody copied with its hidden `.git` folder (for example in a zip) can hold settings that start programs before you approve
anything; open such folders only from people you trust.

**Not covered yet:** project files of OpenCode, Copilot CLI and Antigravity (for example `.opencode/plugins/`, `.github/hooks/`, `.agents/hooks.json`) may start
programs before you approve anything. Look at them before you use one of these tools in a project that somebody else wrote.

In a subfolder of a larger repository Harnessify commits and resets only that
folder; if a builder changed files beside it, you are told which ones. `.osa/` is never committed, in whatever folder it lies.

If you commit while a build runs, Harnessify does not reset over your commit: if a turn then has to be done again, it stops and says so, and the build can
be carried on. (An AI tool that rewrites history, with a rebase or a squash, makes your commit look like its own; see the next paragraph.) An install command
that you were not shown at the approval does not run.

**When a turn is done again**, Harnessify puts the project back to how it was before that turn. Changes of yours may have gone into that turn's commit, so
what is taken away, files and commits, is first kept as one commit under `refs/kstack/kept/`, and the run's warnings show the line that brings it back
(`git cherry-pick --no-commit`, which also brings back the AI tool's rejected work and refuses to write over a change that is not committed). It stops
instead, and resets nothing, while a merge, rebase, cherry-pick or revert is unfinished, when you edited or deleted a file that git was told not to look
at, when a git repository of your own stands where a file has to go, when you have switched to another branch since the build started, or when it cannot
keep the files. The turn done again usually writes the same files, so the line often ends in conflicts; `git show <ref>:<file>` shows a kept file as it
was. Where git would write a file with other line ends than it had, the warning says so and shows how to get the exact bytes. A file that git still does not know, or ignores, is left where it is, and is kept only if a file has to be written in its place. Inside a
submodule nothing is changed. Not covered: a change made in the moment between keeping and putting back; and if you press Stop while the turn is being
done again, the line may not be shown (`git for-each-ref refs/kstack/kept` lists what was kept). Harnessify never removes these refs
(`git update-ref -d <name>` does), an ordinary `git push` does not send them, and they hold copies of your files.

To tell its commits from yours, Harnessify switches git's log of the branch (reflog) on for its own and the AI tools' git calls, also if your settings
switch it off.

## Use Harnessify from your AI tool (MCP)

Harnessify is also a local MCP server, so you can build from inside Claude Code, Cursor, VS Code or any MCP client instead of the terminal.

```
# (after the install from a clone above)
harnessify setup            # registers the server with Claude Code (user scope); safe to run twice
harnessify mcp-config       # any other client: prints the entry to paste into its MCP settings
```

Then, in a git project, ask your assistant: *"Use Harnessify to build a command line word counter"*. Four tools do the one-shot flow:

| Tool | What it does |
|---|---|
| `osa_plan` | Turns the request into a plain-language plan (TL;DR, `scope`, acceptance criteria, risky, defaulted and safe assumptions). **Builds nothing.** For a broad request ("build me the next Instagram") it also returns up to 3 `recommended_questions`, each with a best-guess default. Answering them is **highly recommended**, because it saves redoing a run that takes about 20 minutes, but it is never required: skipped questions become `defaulted` assumptions. To answer, call `osa_plan` again with `answers`. |
| `osa_spec` | Locks the plan automatically and runs research and the spec **in the background**; it returns at once. The run then **waits** for you. |
| `osa_status` | State (`running`, `awaiting_confirmation`, `finished`, `stopped`, `interrupted`, ...), stage, recent events and, at the end, the report and the plain-language summary. When the spec is ready it shows `awaiting_confirmation` at stage `spec` with the **TL;DR**, a `spec_sha256`, and the risky and defaulted assumptions. |
| `osa_build` | The one confirmation, after the spec: pass the `spec_sha256` from `osa_status`. It refuses if that is not the spec you were shown, or if a spec file changed after you saw it. Risky assumptions must be accepted explicitly (`accept_risky_assumptions`; the assistant must never set it itself). `decision: "cancel"` ends the run without building. The build then runs **in the background** (30 to 60 minutes). |

The run lives inside the MCP server process, so keep the client open until it finishes. If the server is restarted mid-build, `osa_status` reports `interrupted` and the files written so far stay under `runs/` and `.osa/runs/`. The server also offers `run`, `drive`, `evidence`, `doctor`, `code_search`, `memory_read` and `memory_append`.
`npm install -g github:Kaide-LABS/harnessify` does not work: the compiled files are not committed.

## Use Harnessify inside an ACP app (T3 Code and others)

`harnessify acp` runs Harnessify as an agent for apps that speak the [Agent Client Protocol](https://agentclientprotocol.com). In T3 Code, add it under **Settings → Providers → Add provider → Show more → Local ACP command** with the executable `harnessify` and the argument `acp` (on Windows: the path of `node.exe` as the executable, and the path of `dist\cli\main.js` and `acp` as two arguments). You type your request in the chat, reply `go` to the plan and `approve` to the spec (a few seconds after each appears), and watch the build there. You can say there which model does which job, such as `haiku builds, opus reviews`. Use only one of terminal, MCP or ACP in a folder at a time. Step-by-step setup, what works and how approval works: [docs/osa/ACP.md](docs/osa/ACP.md).

## What happens, in order

| # | Stage | What you see / get |
|---|---|---|
| 1 | **Intake** | A TL;DR (3-5 plain lines) and a *baby PRD*: problem, who it's for, in/out of scope, falsifiable acceptance criteria, constraints, research plan, and every **assumption** Harnessify had to make, tagged `[risky]` (would change scope, architecture, data, cost or security if wrong -- listed first), `[defaulted]` (a suggested answer you did not give) or `[safe]`. For a **broad** request intake also suggests up to 3 questions with defaults; answering them is optional but highly recommended (a wrong direction costs a full research and spec run again). Nothing blocks. |
| 2 | **The lock** | **Automatic.** The PRD is hashed (`prd_locked`) and committed, with no prompt and no refusal. It is immutable from here: any later change is a hard failure (exit 20). |
| 3 | **Research** | Runs unattended against the **locked** PRD: official documentation for every library/framework/API named (mandatory), arXiv + OpenAlex papers, public prior-art repos on GitHub -- then a **second AI model** (a different provider when you have two, otherwise a different model) checks the report against its sources. |
| 4 | **Spec** | `context.md` + `PHASE_1_SPEC.md`, with documentation sources (a spec with none fails the phase). Gaps become logged *spec decisions*, never questions. |
| 5 | **Agents** | A *lateral architecture* agent (the most independent model available) proposes a materially different design and the planner records which it chose and why; an *implication* agent turns second-order consequences into extra acceptance criteria / out-of-scope lines **in the spec** (never the PRD). |
| 6 | **Confirm** | **The one human decision.** You see a TL;DR built from the spec, its logged decisions, what research could not confirm, and the risky and defaulted assumptions -- assembled without another model call -- tied to a hash of the spec. Approve or cancel. `--yes` approves only when nothing is risky (otherwise exit **19**); `--yes --accept-risky` approves everything and records each risky and defaulted item in the summary. |
| 7 | **Build** | The dispatcher: per phase, executor / executor / reviewer turns across two seats (two providers, or two models of one), verified through git, file hashes and continuity checks. Around every phase: the PRD hash is re-verified, and **step 14** writes a trimmed handoff for the next phase plus a plain-language note for you. |
| 7b | **Pre-mortem** | *On by default, not run at the light level (`premortem.mode: "off"` disables it).* After each finished build phase a separate agent assumes the build failed and tries to prove why, with commands, in a disposable copy. Proven findings go into the next phase, or into up to `premortem.fixPhases` extra fix phases after the last one; a finding closes only when its repro passes and the project's tests pass at that commit. Its own failures are warnings; a failed fix phase stops the build. Ported from [Harness Anything](https://github.com/AJ-505/harness-anything) (MIT). See [docs/osa/PREMORTEM.md](docs/osa/PREMORTEM.md). |
| 8 | **Application check** | An agent *runs the finished project* in a disposable copy and tries each acceptance criterion. Unmet criteria **fail the run** (exit 24); a "met" without evidence doesn't count. |
| 9 | **Summary + memory** | `runs/<id>/summary.md` (what was built, how to start it, whether the tests passed, what to look at, what's uncertain, at most five choices made for you), `choices.md` (all the choices) and facts saved to `.osa/memory/` for next time. |

Everything it produces for a run lives in `runs/<run-id>/` in your repo (committed): `baby-prd.md`, `research/`
(`outline.yaml`, `fields.yaml`, `results/*.json`, `report.md`), `spec/`, `step14/`, `premortem/`, `application/`, `summary.md`, `choices.md`.

### Flags

```
harnessify "<what you want built>" [--file <path>]... [--repo-dir <path>] [--yes [--accept-risky]] [--spec-only] [--json]
```

- `--file` attaches a file to the prompt (links in the prompt or files are noted; anything Harnessify can't open becomes an assumption).
- `--yes` is **unattended mode**: the PRD is locked automatically, research and the spec run, and the build starts **only if
  there are zero `risky` assumptions** (`defaulted` ones are accepted and listed); otherwise it stops after the spec at the
  confirmation and exits **19** with a clear message. Without `--yes` a terminal is required.
- `--accept-risky` (only with `--yes`) is the fully hands-off mode: it also proceeds past risky assumptions, and every risky
  and defaulted item is written to the run summary.
- `--spec-only` stops after research and the spec: nothing is built and there is no confirmation.
- For a broad request in a terminal, intake may offer up to 3 questions with a suggested answer each (Enter accepts it).
  `--yes` never asks.
- The target directory must be a git repository with at least one commit (Harnessify verifies every phase through git).

## Configuration -- `harnessify.config.json` (or `osa.config.json`)

The project config is read from `harnessify.config.json` if that file exists, otherwise from `osa.config.json` (the old name, still fully supported). If both exist, `harnessify.config.json` wins and a one-line notice says `osa.config.json` is ignored. Commands that write the config (for example `harnessify cbm install --write-config`) update the file that already exists, and create `osa.config.json` when neither exists. Everything below applies to either name.

Every key is optional; these are the defaults. A typo'd key is an error, not silently ignored.

**Only in your own config.** Six settings name a program to start, an address to send to or a folder to build in: `trim.binaryPath`, `index.cbm.binaryPath`, `index.cbm.workDir`,
`index.semantic.baseUrl`, `index.semantic.apiKeyEnv` and `build.parallel.worktreeRoot`. A seventh, `allowProjectSettings` (see "Quick start"), is your word for a folder. They count only in your own config in your home folder, `~/.osa/config.json` (the same shape as the
project's file). A project that sets one is refused with a message that names the setting: a project is often written by somebody else, and these work before you
have approved anything. If you had one in a project, move it.

**For limits and checks the stricter value wins.** A project may lower a limit (cost, time, how much runs at once), but not raise it above yours, or above the default where you set none.
It may switch a check on, but not off against your config. The lists `process.riskyPaths`, `level.hardPaths` and `level.hardKeywords` are joined. No run is refused for this: the stricter value is
used, and the warnings name the line for your own config if you want more. The approval says which commands, AI tools and weaker checks the project chose. Flags for one run win as before.
All rules: [docs/osa/STRICTER_LIMIT_WINS.md](docs/osa/STRICTER_LIMIT_WINS.md).

```jsonc
{
  "intake":   { "autoLockWhenNoRisky": true, "quoteStatedRules": false },
  "research": { "enabled": true, "docsRequired": true, "academic": true, "openalexMailto": "",
                "semanticScholar": false, "githubLookup": true, "crossProviderCheck": true,
                "maxItems": 20,   // questions and documentation together; the plan says what is read and what is left out
                "batchSize": 4 },
  "trim":     { "enabled": false, "engine": "trim1", "binaryPath": "", "point": "balanced", "budgetTokens": 6000 },
  "agents":   { "implication": true, "lateralArchitecture": true, "application": true,
                "reviewer": { "style": "adversarial" } },   // "adversarial" | "standard"; see "Adversarial review"
  // optional: "lateralArchitectureProvider" + "lateralArchitectureModel" (default: Harnessify picks the most independent model)
  "index":    { "enabled": true, "embedder": "local", "topK": 8, "engine": "lexical",   // "lexical" | "hybrid" (semantic) | "cbm"
                "semantic": { "baseUrl": "", "model": "", "apiKeyEnv": "OSA_EMBEDDINGS_API_KEY", "candidateLimit": 300 },
                "cbm": { "binaryPath": "", "workDir": "", "indexMode": "full" } },
  "memory":   { "enabled": true, "maxFactsPerFile": 200, "readBudgetChars": 3000 },
  "providers": { "independence": "auto", "turnTimeoutMs": 7200000, "turnStallMs": 600000, "turnBusyChildMs": 2400000, "turnChildChurnMs": 3600000, "textTimeoutMs": 900000 },
  "tests":     { "detect": true, "baseline": true, "runner": "local" },   // "local" | "github-actions"; "timeoutMs" is optional, see below
  "monitor":   { "stallSeconds": 120 },                // seconds of no output before a running turn is marked quiet (watch only)
  "build":     { "testScope": "touched", "reviewDuringSuite": false,       // testScope: "touched" | "full"
                 "parallel": { "enabled": false, "maxParts": 2, "secondPass": "when-blocked" } },
  "level":     { "lightRisk": "warn", "hardPaths": [], "hardKeywords": [] }   // "warn" | "refuse"; see "Light and full process"
  // optional: "spec": { "discussion": { "enabled": "auto" } }   "auto" (default, large tasks only) | true | false; "push": true | false
  // optional: "providers.pair", "providers.seatModels", "providers.models", "providers.rolePins", "providers.modelOverrides",
  //           "agents.implicationProvider", "agents.applicationProvider"  (see "Providers, models and review independence")
  //           "tests.command": ["npm", "test"]  (an argv array; no shell text)
  //           "tests.timeoutMs": 10000 to 14400000  (optional; absent = 30 minutes for the baseline, max(30 minutes, 2 x baseline) per phase, at most 240 minutes)
  //           "providers.pool": up to 3 entries { provider, model?, maxConcurrent 1 to 4 }  (see "Parallel parts")
  //           "build.parallel.worktreeRoot", "build.parallel.installCommand", "build.parallel.partReviewers", "build.parallel.seamCheck", "build.parallel.handover"
}
```

**User-level defaults.** A file `~/.osa/config.json` (or the file named by the environment variable `OSA_USER_CONFIG`, an absolute path) holds the same keys as `osa.config.json` and applies to every project. Each project's `osa.config.json` is merged over it: objects merge key by key, arrays and single values in the project file replace the user file's, and the project wins, except for limits and checks (above). A missing user file is ignored; one that is not valid JSON or has a typo'd key stops Harnessify with an error naming the file. When it applies, the run's warnings say so, and `harnessify features` / `harnessify doctor --json` report a switch only it sets as `user-config`. For example, `{"build":{"parallel":{"enabled":true}}}` turns the build swarm on for every project (it still needs the passing gate record for the exact build). A `providers.pair` or `roles` in the user file counts as set, so Harnessify no longer chooses the seats from what is installed.

**The usage limit of your account.** When an AI provider answers that your usage limit is reached ("You've hit your 5-hour limit, resets 3:10am"), the run starts no further AI call. What is running may end, what is finished is kept, and the run ends like one the token cap stopped (exit 11). It says when the limit lifts, if the provider said so, and `harnessify resume <run-id>` (or `continue` in the chat) carries it on from there. KStack does not wait for the limit by itself. A provider that is only busy is not this. With `providers.fallback: "auto"` only that provider gets no further call, and another one may take over as before.

**Token cap (off by default).** `"providers": { "maxRunTokens": 2000000 }` is one ceiling, in estimated tokens, for a whole run: plan, spec, build and every resume draw on it. Once it is reached no new model call or turn starts, a finished build whose final check it stops is not reported as ok, and a later session of the run says what was used and how to raise the limit. A run it stops in research or spec is carried on with `harnessify resume <run-id>` or `osa_spec` after the limit is raised. A call cut off before it returned, and work a provider CLI does not print, cannot be counted; see "Run token cap" in `docs/osa/DEFAULT_CHANGES.md`. A run with a cap does not use parallel parts.

**Spec discussion (by default on large tasks only).** `spec.discussion.enabled` is `"auto"` (the default: held when the task is graded large and the run is full), `true` (every full run) or `false` (never); see "How big the task is". It makes 2 to 4 debaters (`debaters`, default 2) think about how Phase 1 is built before the spec is written: each alone, then each attacks the next debater's plan, then each answers, then code settles what is open and one writer writes the spec through the usual spec stage. The aim is to surface obvious requirements nobody wrote down. Each debater makes 3 calls whatever the number; the debaters keep the read-only repository access of the planner call, so tool use is not counted. The debaters are at least two different models. One provider is enough, and Harnessify picks the two models itself; several providers are possible, never required. Seats you write in `seats` are used as written. If you write none and the run has one provider with one model, Harnessify adds a second model of that provider, one that costs no more where there is one, and says so. If there is no second model, or the provider refuses the added one, one AI writes the spec and one line says why; `allowSingleProvider: true` lets the very same model sit on every seat. Different models of one maker are less different than models of two makers; nobody has measured here by how much. `maxTokens` (300,000), `maxStageMs` (30 minutes), `callTimeoutMs` and `writer` are the other keys; its calls count toward `providers.maxRunTokens`. A full run only. If it cannot give a spec, the one-agent spec is written as before. The push for a bolder design always comes with the discussion, unless you write `push: false`: every debater is asked, in its first step only, for a less obvious design without new scope, and their moves are written to `runs/<id>/spec-discussion/moves.json`. It adds no calls of its own. It is not shown that it makes specs better. The benefit of the discussion is not measured; design, settings and paper cost: `docs/osa/spec-discussion-v2.md` (sections 12 and 13), `docs/osa/DEFAULT_CHANGES.md`.

The test command is the project's own: `tests.command` if you set one, otherwise detected from `package.json` `scripts.test` or the pytest, go and cargo markers, or from unittest test files. For a new project that has none yet, the spec names one, and only a known runner in a plain form is taken. It is shown in the approval summary and runs only after you approve; for the rest of that run no other command does, whatever the run's saved files say later. Once approved it runs once on the starting commit as a baseline, so an existing failure is reported as pre-existing (`tests.baseline: false` turns this off). If you set `tests.timeoutMs` (10 000 to 14 400 000 ms), every run is limited to it as is. If you do not, the baseline run is limited to 30 minutes and each phase run to the larger of 30 minutes and twice the baseline's measured time (at most 240 minutes); the plan warns when the suite last took 60% or more of the limit. Editing `tests.timeoutMs` before you carry a run on takes effect without a new approval. A run's whole process tree is stopped at its limit; no output-silence limit applies. Harnessify secrets and provider credentials are removed from its environment. Set `tests.detect: false` to stop detection, in which case tests are reported as unverified.

**Tests on GitHub Actions (opt-in).** If this machine is too busy to run the suite, `"tests": { "runner": "github-actions" }` pushes the commit under test to a temporary `osa-ci/` branch on `origin`, lets your own workflow run the tests there, reads the result with `gh`, and deletes the branch. Keys under `tests.remote`: `remote` (`"origin"`), `branchPrefix` (`"osa-ci/"`), `workflow` (optional workflow file), `waitMs` (one hour, at most four), `pollSeconds` (20). The plan summary says so before you approve, `harnessify doctor` checks `gh` and the remote, and a result that cannot be read is "tests unverified", never a local run. Setup, safety rules and what unverified means: [docs/osa/REMOTE_TESTS.md](docs/osa/REMOTE_TESTS.md).

Before each phase's review, Harnessify runs the approved command itself, once for each state of the code, and tells the reviewer the result and the commit it was run on; a phase is accepted only on a pass for the code being accepted. A failing run gets one fix turn from the existing retry budget; if it still does not pass, the run stops with exit code 26 (`TESTS_NOT_PASSED`), all work is kept, and carrying the build on runs the tests again. A project with no command, or one Harnessify cannot determine, is reported as "tests unverified", never as passed. The same holds when nobody can say: a test program that is not installed is no failure, starts no fix turn and does not stop the build. At the end KStack says that the tests passed only when the approved command, run by KStack itself on the final files, ended well and its output shows at least one test that ran and none that failed; anything else is said as it is, and so is the number of tests that were skipped. Agents are asked to run only the tests relevant to the files they change. See `docs/osa/DEFAULT_CHANGES.md` (Phase 3) and `docs/osa/MEASURING.md`.

### Build-turn monitoring

A build turn is no longer cut off at a fixed time. It is stopped only after `providers.turnStallMs` (default 600000 = 10 minutes) with no sign of life, or when it reaches `providers.turnTimeoutMs`.

- **`turnTimeoutMs` now means the hard ceiling** on one build turn's total time (default 7200000 = 2 hours, whatever the turn is doing). It used to be a fixed 30-minute turn limit. Existing configs that set it keep loading unchanged, and an explicitly set value now caps each build turn at that value.
- Both settings range from 1000 to 7200000 ms. A stall window larger than the ceiling means the ceiling decides.
- Signs of life: process output; changed or new non-ignored repository files (`.osa/` and `node_modules/` are excluded); new commits; growth of the provider's own session log (Claude Code `~/.claude/projects/...` or `CLAUDE_CONFIG_DIR`, including the session's subagent logs in `<session-id>/subagents/`; the OpenCode data directory, `~/.local/share/opencode` on every platform including Windows, or `$XDG_DATA_HOME/opencode`, or `OPENCODE_DATA`; Codex `CODEX_HOME/sessions`; Copilot `COPILOT_HOME`; none for Antigravity); and child processes of the provider that are doing something, such as a long silent test suite (a child that was just started, or that uses at least 5% of a CPU core and at least 1 s of CPU time since the last check that showed progress).
- Claude Code's JSON output prints only at the end, so its stdout is not relied on.
- Non-build calls (intake, research, spec, review agents, the final check) still use `textTimeoutMs` as a fixed limit. The final check asks for at most 8 requirements in one call, and each call has the whole limit. Calls that only put something into plain words, such as step 14, stop after 5 minutes at most.
- Cost: a turn that keeps showing activity can run up to the ceiling, 2 hours by default, and a phase has 3 turns, so up to 6 hours of provider time. Lower `providers.turnTimeoutMs` to cap spend.

A stopped turn reports why, for example:

```
claude-code: The build turn stalled: no sign of life for 10m 0s (stall window 10m 0s), so it was stopped. Last sign of life: file change in the repository (files changed: src/a.ts) at 2026-01-01T09:30:00.000Z.
claude-code: The build turn hit the hard ceiling of 2h 0m 0s (providers.turnTimeoutMs) and was stopped. Last sign of life: process output (stdout (+120 bytes)) at 2026-01-01T11:29:58.000Z.
```

On a stop the whole provider process tree is killed (`taskkill /T /F` on Windows, including the `cmd.exe` shim; the process group on Linux and macOS, also when Harnessify itself is interrupted). Files and commits the turn made are left in place; nothing is reset or deleted.

Known limitations:

- A provider child that never exits (a helper such as an MCP or language server) makes a hung turn look alive until the ceiling.
- Child processes that are only there are not a sign of life. A test watcher, a dev server or an open prompt that the agent left running uses no CPU and starts nothing new, so it no longer holds a silent turn until the hard ceiling: while the provider's only sign of life is such idle children, the stall window is three times `providers.turnStallMs` (30 minutes by default) instead of unlimited. The message then says "while child processes were running but idle" and names them. If the process table gives no CPU figures on your platform, children count as busy as before.
- Child processes that only burn CPU are not progress for ever. A command that spins (a loop that never ends, a test run that hangs on an open handle) uses CPU, so the rule above counts it as a sign of life on every check. `providers.turnBusyChildMs` (default 2400000 = 40 minutes) bounds that: when the only sign of life is child processes using CPU, and for that long there was no output, no commit, no file change in the repository and no new or finished command, the turn is stopped as having made no real progress. `providers.turnChildChurnMs` (default 3600000 = 60 minutes) is the same when the children also start and end commands (a loop that keeps launching short commands). Each is never shorter than `turnStallMs`. Set either to `0` to switch it off: that window is then not applied and the turn is kept alive until the hard ceiling, as before. The stop kills the turn's process group and the processes below it, logs a `turn_no_progress` event, and the swarm runs the stopped part, or the combined review, once more (see `docs/osa/DEFAULT_CHANGES.md`). The message names the processes, the time and the setting. On a platform where `ps` gives no CPU figures nothing can tell work from waiting, so the children are not bounded by these windows.
- A turn is never declared stalled while Harnessify cannot tell whether the provider has child processes running (the process-table query failed, for example during a long silent test run). While that check cannot run, only the hard ceiling can stop the turn; the stall window then counts only from the first check that works again. If the ceiling is what stopped it, the message says that the process check could not run and no stall was declared. A failed check is never shown as a sign of life.
- The file-change check looks at the first 2000 changed or untracked non-ignored paths; activity beyond that, or in untracked build-output directories not covered by `.gitignore`, is not distinguished.
- A stop can kill the provider in the middle of a git write and leave a `.git/index.lock`, a partial commit or a half-written file. Harnessify does not remove a lock; delete a stale `.git/index.lock` yourself before running again.
- Session-log locations are best effort and may differ between provider versions; when none is found a long silent turn with no file, commit or child-process activity is stopped at the stall window, and the stop message says that no session log was found (and where Harnessify looked).

### Build-turn sessions

Before each build turn starts, Harnessify records the turn's slot, provider, conversation (session) id, state and starting commit in `.osa/runs/<run-id>/build-turns.json`. The entry is written and flushed to disk before the provider process is started, and updated when the turn ends (`completed`, `failed`, or `stopped` for a stall or ceiling stop, with the commits it made and `head_after`, the HEAD at the moment the attempt stopped). A turn that Harnessify never saw finish, because Harnessify itself was killed, stays `started`; that is how a resume finds the unfinished turn (see below). Every attempt (a retry after a network outage, a missing hand-over record or a continuity failure) gets its own entry and its own new session id. `resume-state.json` is not changed.

| Provider | Session support | Flag used | Verified against (installed help) |
|---|---|---|---|
| `claude-code` | caller-chosen (Harnessify picks a UUID) | `--session-id <uuid>`; `--resume <uuid>` to reopen | claude 2.1.211: `--session-id <uuid>  Use a specific session ID for the conversation (must be a valid UUID)`; `-r, --resume [value]  Resume a conversation by session ID, or open interactive picker with optional search term` |
| `opencode-cli` | caller-chosen (Harnessify picks a `ses_` id) | `--session <id>` (creates it if missing, continues it if present) | opencode v2.1.1, `opencode run --help`: `--session, -s string  Session ID to continue, or to create if it does not exist` |
| `codex-cli` | none | none | codex-cli 0.160.0: `resume` takes an id Codex generated itself; no flag starts a new session under a given id |
| `copilot-cli` | none | none | not installed on the verifying machine |
| `antigravity-cli` | none | none | agy 1.5.19: `--conversation  Resume a previous conversation by ID` (an existing conversation only) |

The table is the `SESSION_SUPPORT` constant in `src/adapters/session-support.ts` (checked on 2026-11-29 with `--help` and `--version` only); re-check it when a provider CLI is upgraded.

- A provider marked `none` starts a new session for each turn, with no session flag. When a turn is resumed (see below), such a provider runs in a new session on the kept files, with a note saying so.
- OpenCode 1.x does not create a session under a given id. If a turn's `--session` is refused before the provider did any work (no commit, no file change), Harnessify runs that turn once more with no session; the refused attempt stays in the ledger as `failed` with `failure_kind` `session_rejected`. A refusal after work was done is not retried.
- Session ids are not secrets, but they identify local conversation files of the provider, and the ledger lives under `.osa/`; keep that directory out of version control.

### Resuming a build at the unfinished turn

An interrupted or errored build is carried on with `osa_build` (same `run_id`, the `spec_sha256` from `osa_status`). A build that stopped part-way through a phase (a stall, the hard ceiling, a provider failure, a crash or a server restart; not a run stopped with `osa_cancel`, which stays final) restarts at the **turn that did not finish**:

- The turns that finished are not run again: their reconciled hand-over records are reused. A turn counts as finished only when its record is completed, its commit is still on the branch and it passes the continuity checks against the turn before it.
- Nothing is reset, cleaned or checked out. Every commit and every uncommitted file the cut-off turn left stays where it is, and the turn is told so. If a resumed turn then fails the continuity checks, the repository is rewound only to where the resume began, never past the cut-off turn's work, and what the rewind takes away is kept as described under "When a turn is done again".
- **A cut-off turn that had already committed** is reconciled as one turn from where it first started (the previous turn's `head_after`, or the phase's first `head_before` for the first turn): its hand-over record, the continuity checks C1 to C5, the commit-neutrality check and the reviewer's diff all cover the commits it made before it was cut off, exactly as for a turn that was never interrupted. (Reconciling from the HEAD at the resume instead hashed the files the previous turn handed over after the cut-off turn had already changed them, and C5 failed on every attempt.) A retry after a continuity failure still rewinds only to where the resume began, so it keeps those commits, and its record is reconciled from where the turn first started as well.
- **Harnessify only counts those commits when it can show they are the turn's own.** The ledger records where every attempt started and where it stopped (a stall, the ceiling or a failure). The commits are the turn's when the attempts chain from the turn's start to the HEAD that is there now. When Harnessify cannot show that (HEAD moved after the recorded stop, Harnessify or the server crashed so no stop was recorded, or the run was recorded before the ledger kept `head_after`), the resume is **refused before any provider is called and nothing is changed**. The refusal lists the commits (short id and subject), says why, and appears in `osa_status` (the build stays resumable). If you have reviewed them and they are that turn's work, call `osa_build` again with the same `run_id` and `spec_sha256` and **`accept_cut_off_head`** set to the full id of the current HEAD commit the refusal names. A stale or wrong id is refused the same way, so an acceptance only ever covers the state you reviewed. After that the resume works as above; the build's warnings and a `build_turn_commits_accepted` event record which commits were accepted and that a person accepted them, and the commits go through the same neutrality check as every other commit of the turn. A cut-off turn that made no commits needs none of this. `accept_cut_off_head` is ignored, and the warnings say so, when there is nothing to accept.
- The unfinished turn **reopens its recorded conversation** (`--resume <id>` for `claude-code`, `--session <id>` for `opencode-cli`) with a short fixed note: it was cut off, why, that its work is still in the repository, and that it should carry on and write its hand-over record. When the conversation cannot be reopened (the provider is marked `none`, no id was recorded, a different provider now holds that seat, or the provider refuses the id) only that turn runs in a **new session** on the kept files, with a note saying so. An id counts as refused only when the provider clearly said it cannot find that conversation (and the attempt changed nothing); any other failure leaves the id to be reopened again. A refused id is not lost: it stays in `build-turns.json` (the refused attempt's entry, `failure_kind: session_rejected`), the resume note and the build's warnings name it, and you can give it again as `session_id` to try it once more. Later turns run normally. Harnessify records the resume as a `build_turn_resumed` event and says so in the build's warnings.
- A run recorded before the turn ledger existed has no recorded id: it still resumes at the first unfinished turn, which Harnessify finds from the phase's hand-over records, in a new session. To reopen a conversation for that turn, pass `session_id` to `osa_build` (a UUID for `claude-code`, a `ses_` id for `opencode-cli`). Harnessify refuses an id in the wrong format, one for a provider that cannot reopen by id, and one that contradicts the ids the run recorded for that turn (any id the ledger holds for that turn, including one the provider refused earlier, is accepted). `session_id` is ignored, and the warnings say so, when the build is not carried on at a turn.

**Safety check.** Before anything is planned, a read-only check looks at the repository. It refuses, says why and changes nothing (HEAD, refs, index and working tree stay as they were) when: a merge, rebase, cherry-pick, revert or bisect is in progress; `.git/index.lock` exists; the index has unmerged files; HEAD is detached or the branch has no commits; a commit the resume relies on (the commit that closed the phase before, or a finished turn's) is no longer on the branch; or the working tree is missing. What to do: finish or abort the git operation, delete a stale `.git/index.lock` yourself only when no git process is running (Harnessify never deletes it), switch back to the build branch, then call `osa_build` again.

Provider names accept `claude`/`codex`/`antigravity`/`opencode`/`copilot` as short aliases. **`providers.modelOverrides`** matters if a
provider CLI's own default model has gone stale (e.g. `{"codex-cli": "gpt-6-luna"}`): it applies to every Harnessify call and build turn.

**Semantic code search** is available as `"index": { "engine": "hybrid" }` with an embeddings endpoint you name (a hosted API with a key, or a
local server such as Ollama with none): the lexical index proposes candidates and an embeddings model re-ranks them by meaning. It is off by default,
falls back to the lexical index whenever the endpoint is unset or fails, and was tested against a fake embeddings server only; run
`node scripts/embeddings-smoke.ts` against your endpoint first. See `docs/osa/SEMANTIC.md`.

Optional environment variables (see `.env.example`; none is required, each feature degrades gracefully):
`OSA_GITHUB_TOKEN` (or `GITHUB_TOKEN`; raises GitHub limits and enables code search; prefer `OSA_GITHUB_TOKEN`, because a global `GITHUB_TOKEN` also takes over the `gh` command's login), `OPENALEX_API_KEY` (OpenAlex now gives unauthenticated
callers only a small shared daily budget; `mailto` no longer raises it), `S2_API_KEY` (only with `research.semanticScholar`), `OSA_EMBEDDINGS_API_KEY` (only with `index.engine: "hybrid"` and a hosted embeddings API).

## Providers, models and review independence

Harnessify does **not** require two providers. A run has two *seats*: seat 0 plans, writes the first turn and reviews; seat 1 writes
the second turn, whose work seat 0 then reviews. A seat is a provider **and a model**, so one subscription is enough.

- **Nothing set** (no `providers.pair` in `osa.config.json`): Harnessify checks which of the five tools are installed and signed in
  (OpenCode's `auth list` check is tried a second time if it fails once, before its state is reported as undetermined; a clear signed-out answer is not retried)
  and chooses. Two or more: the pair from the most different model families (e.g. Claude + GPT). One: both seats on it, with
  different models (Claude Code: a mid-size model writes, the strongest reviews).
- **Your own choice**: `providers.pair` (the same provider twice is fine), `providers.seatModels` (a model per seat),
  `providers.models` (the models a provider may use, for providers whose models differ per account). `"independence": "off"`
  uses exactly what you wrote.
- **It never refuses.** How independent the review is gets logged (`review_independence`), shown in the run report and
  summary, and, when weak (the same model, or an unverifiable default), accompanied by advice. The ladder, strongest first:
  *different model family* > *different capability class* > *different provider (families unknown)* > *different model* >
  *unverified (a default model on one side)* > *same model*. A model tends to favour its own output, which is why a
  different family or a stronger model is better, and why Harnessify tells you when it could not arrange one.
- The same rule picks the **lateral architecture** agent's seat, the research cross-check's reviewer, and the other agents.
- **Your personal instructions stay out.** Harnessify does not load your personal memory files (for Claude Code: `~/.claude/CLAUDE.md`, or `CLAUDE.md` in `CLAUDE_CONFIG_DIR`, your `~/.claude/rules`, and its saved auto-memory notes) into the agents it runs, because a personal rule written for chat can derail a headless turn that nobody can answer. The project's own instructions (`CLAUDE.md` and `.claude/rules` in the repository) still load.

### Per-role assignment (`roles`) and the red team

`roles` assigns a provider and a model to each job separately. It is expanded into the lower-level keys above, and wins over them
(Harnessify warns if you set both).

```jsonc
{
  "roles": {
    "planner":      { "provider": "claude", "model": "opus" },    // writes the plan and spec
    "researcher":   { "provider": "claude", "model": "sonnet" },  // needs a provider with web search
    "crossChecker": { "provider": "claude", "model": "opus" },    // checks the research report against its sources
    "builder":      { "provider": "codex" },                      // writes the code in every build phase
    "reviewer":     { "provider": "claude", "model": "sonnet" },  // reviews each phase's diff
    "lateralArchitecture": { "provider": "codex" },
    "implication":  { "provider": "claude", "model": "opus" },
    "redTeam":      { "provider": "claude", "model": "opus" },    // naming it switches the red team on
    "application":  { "provider": "claude", "model": "opus" }
  }
}
```

Every role is optional; one you leave out behaves as before. Each role may be on any provider: the build runs on the builder's and the
reviewer's seats, and a planner on a third provider simply plans without taking part in the build. The planner and the reviewer can share
a provider on different models (`providers.reviewerModel`). `osa_status` / `osa_plan` show every role as `provider (model)` under
`seats.roles`.

**Pre-mortem** (`premortem`, on by default, off at the light level). Config keys `premortem.mode` (`"on"` / `"off"`), `maxHypotheses`, `fixPhases`, `timeoutMs`, `provider`, `model`; `roles.premortem` pins its provider and model. See [docs/osa/PREMORTEM.md](docs/osa/PREMORTEM.md).

**Red team** (`agents.redTeam`, off by default). After the spec and the implication review it tries to BREAK the spec; material findings become
`R<n>` acceptance criteria or out-of-scope lines in the spec, and the application check verifies the `R<n>` criteria after the build. Its prompt
has four layers: a fixed frame, the **role** (customisable), a fixed JSON contract, and the fixed inputs. Customise the role with
`agents.redTeamPrompt`: `templateFile` (a repo-relative file replacing the built-in role prompt; keep `{{FOCUS_AREAS}}` and
`{{EXTRA_INSTRUCTIONS}}` in it), `focus` (areas to attack hardest) and `extraInstructions`. The built-in template is
`DEFAULT_RED_TEAM_TEMPLATE` in `src/agents/red-team.ts`; copy it to start. A missing or oversized template fails before any work starts.

| Tool | Notes |
|---|---|
| Claude Code | web search; model aliases `opus`/`sonnet`/`haiku` known to Harnessify |
| Codex CLI | web search; name your models in `providers.models` |
| Antigravity CLI | no web search; long outputs have timed out on some runs |
| OpenCode | any vendor's model (`opencode models --standalone`); `docs/osa/OPENCODE.md` (verified against v2.1.1); no web search tool that works headless |
| GitHub Copilot CLI | **experimental**: written from GitHub's documentation, not yet run against the real CLI (`docs/osa/COPILOT.md`) |

## Research, without a paid API

Research runs on **each provider's own built-in web search** (Claude Code `WebSearch`/`WebFetch`, Codex web search); if
a seat's provider has none (Antigravity, OpenCode, Copilot) research is routed to the other seat and logged. With no web-capable seat
at all, research stops with a message (set `research.enabled` to false, or use Claude Code or Codex for one seat). Academic search uses
the public **arXiv API** (>= 3 s between calls, one connection) and **OpenAlex**, de-duplicated by DOI, then arXiv id,
then title; "nothing relevant" is a valid, logged result. Prior art uses the **GitHub REST API** (READMEs and key
files; rate-limit headers honoured). One research agent runs per outline item, results are validated against
`fields.yaml` (every field covered, `[uncertain]` values listed), and a re-run skips items that already validate. The
pattern is adapted from [Deep-Research-skills](https://github.com/Weizhena/Deep-Research-skills) (MIT) with every human
stop removed -- see `docs/osa/ATTRIBUTION.md`.

The one place Harnessify touches the network itself is `src/research/net/` -- the only directory exempt from the old "zero
network calls" boundary rule, and held to a stricter one (global `fetch` only, no HTTP library, no dependency).

## Optional plug-ins: CBM code index, trim-1, quoted stated rules (all OFF by default)

Three features are plug-ins with **one switch each**. When a switch is off, **none of that feature's code runs**: its
modules are not imported (a test proves no entry point can reach them), no binary is probed or spawned, no index or
session is built, and nothing is written. Turning them off breaks and nags nothing: code search and the build-context
injection use Harnessify's own lexical index, handoffs use the no-op trimmer, step 14 still writes the plain-language
summary, and `harnessify doctor` neither fails nor warns about a missing binary. **Token instrumentation is not a feature and
is always on** (`token_breakdown` per phase and per run).

| Feature | Switch (`osa.config.json`) | Flag for one command | Why it is off |
|---|---|---|---|
| codebase-memory-mcp code index | `index.engine: "lexical" / "cbm"` (default `lexical`) | `--index-engine lexical / cbm` | ranked search plus a model-written query rewrite: the right file is in the top 5 for 79 % of 70 labelled queries (lexical index: 37 % on the 30 held-out ones). Retrieval only: token savings and answer quality are measured in `docs/osa/CBM_NOTES.md` section 6; little to save on greenfield builds |
| trim-1 context trimmer | `trim.enabled: true / false` (default `false`) | `--trim` / `--no-trim` | saved 0.3-2.8 % of a run (Suite 1, 9) |
| quote the person's stated rules into the acceptance criteria | `intake.quoteStatedRules: true / false` (default `false`) | `--quote-stated-rules` / `--no-quote-stated-rules` | most quoted criteria were trivial noise (Suite 9) |

`harnessify features` lists each switch with its state and **where it was set** (`flag`, `config` or `default`); precedence is
**flag > config > default**. The flags are accepted by `harnessify "<prompt>"`, `harnessify search`, `harnessify doctor` and `harnessify features`, so you can
opt in, run the eval, and turn it off again without touching code or config (`harnessify "<prompt>" --trim --index-engine cbm`).
Each run logs one `feature_state` event per switch (`feature`, `state`, `value`, `source`). To use CBM, run **`harnessify cbm install --write-config`**:
it downloads the one pinned release (version and SHA-256 are in the code; a download that does not match is discarded; only GitHub's release hosts are contacted),
unpacks it into `~/.osa/cbm`, checks the version, proves it can start there, switches the engine on in the project's config and writes where the program is into your own (`~/.osa/config.json`). `harnessify cbm status` re-checks it later.
It never runs CBM's own installer or touches any other tool's configuration. See `docs/osa/CBM_NOTES.md` section 6 for what it does for search and what is not measured.

## Context trimming (trim-1, off by default)

Handoff text between stages (research -> spec, phase N -> phase N+1) can be shortened by
[trim-1](https://github.com/caveman-ai/trim-1) (Apache-2.0, ~1 MB, local, no network) when `trim.enabled` is true and
you have installed it (`go install github.com/caveman-ai/trim-1/cmd/trim@latest`, or set `trim.binaryPath` in `~/.osa/config.json`). Without it
(or with trim off) Harnessify uses a no-op trimmer and logs `trim_skipped` -- nothing is faked. The **locked PRD, the spec, acceptance criteria and `context.md`
are never trimmed**, and paths, hashes, errors, URLs and test names always survive. Details: `docs/osa/TRIM1_NOTES.md`.

## Code index and project memory

- `harnessify index` / `harnessify search "<query>"` and the `code_search` MCP tool: a local, incremental, offline index of your
  repo (`.osa/index`, git-ignored). It is lexical-semantic (identifier-aware, with related-concept expansion), **not** a neural
  embedding. Build agents get the ranked "where to look first" list in their context before each phase. This is the
  default engine; the codebase-memory-mcp engine is the optional plug-in above.
- `harnessify memory` and the `memory_read` / `memory_append` MCP tools: `.osa/memory/{decisions,conventions,failures,preferences}.md`,
  one fact per line, written at the end of each run from its record and read at the next intake. **Secrets are rejected**
  and reported, never stored.


## harnessify: follow and inspect runs from the terminal

`harnessify` is the preferred command name and `osa` the original one; both are the same program (both point to `dist/cli/main.js`). A goal runs the same one-shot flow; four verbs work on a run that already exists.

```
harnessify "<what you want built>" [same flags as osa]   # the one-shot flow, unchanged
harnessify watch <run-id> [--json] [--notify]            # follow the run's events live
harnessify status <run-id> [--json]                      # one short summary
harnessify resume <run-id> [--accept-risky]              # carry on a failed or cancelled build
harnessify cancel <run-id>                               # stop a run started from this terminal
```

- `watch` prints the existing events, then new ones as they are written (polled every 300 ms). When the run ends it prints one last line: `DONE <run-id> | tests: <...> | typecheck: <...> | review: <...> | folder: <path>` or the same with `FAILED`. Exit codes: 0 completed, 1 failed, cancelled or unknown run, 2 usage error.
- `--json` prints one JSON object and nothing else. `watch --json` does not stream: it waits for the end, then prints `runId`, `status`, `verification`, `folder` and `eventCount`. An unknown run prints `{"error": "unknown run <id>"}` on stdout and exits 1.
- A run with no final-state file counts as running. So does a stopped run that `resume` carries on: what the stopped attempt left on disk no longer counts, and `status` shows the phase and what each AI turn does now. When nobody works on the run any more, `status` says `stopped` and how to carry it on. `watch` waits until the file appears, or ends with exit code 1 and says how to carry on when nobody works on the run any more (its window or program was closed). A run that does not say who works on it is given up after three hours without an event.
- `resume` and `cancel` work; see "resume, cancel and notifications" below.
- Run ids match `^[A-Za-z0-9_-]{1,100}$`. Anything else is reported as an unknown run.
- Both `osa` and `harnessify` print a plan summary to **stderr** before the first stage call: the seats, their provider and model, an `opt-in provider:` line for opt-in providers, a `note:` line for providers with a caveat, and, only when kiro-cli is in the plan, a notice that Kiro's pricing page says third-party automation harnesses that route requests outside Kiro's native interfaces are not permitted, so you should confirm Kiro's terms. stdout is unchanged.

**Routing.** A command is a run command when the first word is `watch`, `status`, `resume` or `cancel`, a second word follows that does not start with `-`, and every word after it starts with `-`. Allowed flags: `watch`: `--json`, `--notify`; `status`: `--json`; `resume`: `--accept-risky`; `cancel`: none. An unknown or repeated flag is a usage error (exit 2) and nothing is built, so `harnessify watch abc --yes` never starts a build. `osa status page` is `status` of a run named `page`. A bare verb (`harnessify watch`) or a verb followed by more plain words (`osa status page for my app`) is a goal.

### resume, cancel and notifications

- `harnessify resume <run-id> [--accept-risky]` carries on a failed or cancelled build through the same carry-on as `osa_build`. A run started with `--spec-only` that stopped before its spec goes on up to the spec and ends there; it needs no terminal, because nothing is approved. It refuses (exit 1) a run that is not failed or cancelled, a run another window or program still works on, a run whose event log has no `build_started` (a run waiting at the approval gate over MCP is approved with `osa_build`, because approving it here would build a spec nobody was shown), and a run with no `plan-request.json`: a run started from the command line can be carried on once it has a saved plan record. Two kinds of run without `build_started` are carried on, to the approval gate, where resume shows the spec and asks (in an interactive terminal): one whose terminal window was closed before the approval, and one the token cap stopped before its build, after `providers.maxRunTokens` is raised or removed. `--accept-risky` accepts every risky assumption, as on the goal path; without it resume never accepts any. While a resumed run builds, `watch` in another terminal still sees the earlier `mcp-result.json` until the job writes a new one.
- `harnessify cancel <run-id>` stops a run that was started from this terminal on this machine. It writes `cancel-request.json`; the running process sees it within about 500 ms and stops its provider process trees. If the run has not ended after a 30 s grace and its process name contains `node`, the process tree is stopped by force (`taskkill /PID <pid> /T /F` on Windows, SIGTERM then SIGKILL after 5 s elsewhere). Runs started through MCP are stopped with `osa_cancel`. `status` and `watch` then report cancelled.
- `--notify` (on `watch`, or on a goal run of either command) or `"notify": true` in `osa.config.json` sends one desktop notification when the run ends: title `Harnessify run completed`, `failed` or `cancelled`, body `<run-id> | tests | typecheck | review`. The goal text is never sent. It uses PowerShell on Windows, `osascript` on macOS and `notify-send` on Linux, with an argument array and no shell, and any failure or a 10 s timeout is ignored. A non-boolean `notify` value is treated as false with a warning.
- New run files in `.osa/runs/<run-id>/`: `cli-run.json` (`{runId, pid, host, startedAt}`, written before a terminal run starts), `cli-result.json` (same shape as `mcp-result.json`, written when it ends, so `watch` ends for terminal runs) and `cancel-request.json`. Status precedence: the final state is `mcp-result.json`, else `cli-result.json` (the later `finished_at` wins when both exist). A completed final state is completed whatever a cancel request says; a cancel request with no final state, or a non-completed one, is cancelled; otherwise failed, cancelled or running as recorded.
- The start-of-run summary also lists every resolved role (`role <name>: provider ..., model ...`), and the Kiro notice appears when kiro-cli holds any seat or role. The liveness probes and the Kiro model listing that decide the plan run before the summary is printed, so the summary precedes the first stage call, not every provider call.

**Run files read.** Runs root: `<current folder>/.osa/runs/<run-id>/` (not `<cwd>/runs`, which holds only tracked artifacts).

| Logical name | File and field |
|---|---|
| event log | `events.jsonl`, one `{schema_version, at, run_id, event, data}` object per line |
| final state | `mcp-result.json` `{finished_at, report, error, cancelled}`; only the MCP path writes it, so a run started from the command line has none |
| tests | `report.tests.state` of the final state; before that, the last phase run in `suite-runs.json`, where a pass is still `unverified` because the files were not the final ones; `not recorded` when there is no record. Only `passed` is a pass. |
| typecheck | no existing record: always `not recorded` |
| review verdict | `report.review.level` in `mcp-result.json`, verbatim |
| stage | `report.stage` in `mcp-result.json`, else the latest stage in `progress.json` |

`watch` and `status` only read these files. A missing item is shown as `not recorded`.

### Watching a run

While a build runs, `watch` shows one live line for each running agent, and `status` lists the same lines under `running turns:`. A line looks like this:

```
Part A | kiro-cli | builder | 42s | editing src/lru.js | 3 tool calls
```

- It reads the output the provider CLI already streams while its turn runs. It only reads: it never changes, stops or restarts a turn, and if it fails the turn goes on.
- The line shows the part (if any), the provider, the role (or, outside the build, what the call is for, such as `Writing the spec`), the time so far, what the agent is doing (`reading src/a.ts`, `running npm test`, `thinking for 40 s`), the number of tool calls and the last short text the agent wrote. A command is cut, and shown without its arguments when they may hold a secret. Prompts, file contents and command output are never shown.
- Test runs have a line too, with the number of tests that passed or failed so far when the output tells it.
- On a terminal the lines update in place. In a pipe or a log file a line is added only when something changed.
- A turn with no provider output for `monitor.stallSeconds` (default 120) is marked `no output for 120 s`, and one `turn_quiet` event is logged. That is a note, not a verdict: an agent may think for a long time.
- Claude Code, Codex CLI, OpenCode and Antigravity show the action and the tool-call count (OpenCode when a tool has ended). A Claude Code version without `--output-format stream-json --verbose --include-partial-messages` is started again without them, and shows only the time. Kiro CLI shows only the time and the last event type, because only its start, metadata and finish events are known. Copilot CLI prints its answer once, at the end.
- Events in `events.jsonl`: `turn_activity` (at most every 15 s per turn), `turn_quiet`, `turn_failed` (provider, reason, first line of the error) and `turn_retried` (attempt and reason). The live data is in `.osa/runs/<run-id>/live-turns.json`; `status --json` adds a `liveTurns` list while the run is running.

## Logs, exit codes

Every stage logs a stable event to `.osa/runs/<run-id>/events.jsonl` (`assumptions_generated`, `prd_locked`,
`research_item_done`, `research_validated`, `research_crosscheck`, `academic_query`, `github_lookup`, `trim_applied`,
`trim_skipped`, `implication_done`, `lateral_arch_done`, `application_check`, `index_updated`, `memory_written`, ...).
Exit codes (`ExitCode` in `src/domain/errors.ts`):

| Code | Meaning |
|---|---|
| 0 | OK |
| 1 | internal error (also a failed turn-ledger read or write) |
| 2 | usage error: unknown command or flag, or flags that exclude each other |
| 3 | preflight failed (toolchain, git or a provider CLI) |
| 4 | a hand-over record did not match its schema, or a turn ended without writing one |
| 5 | a transcript-shaped key was found in a hand-over payload (isolation leak) |
| 6 | continuity check failed |
| 7 | a hard-boundary rule (B1 to B6, B8) fired |
| 8 | the run lock (`.osa/run.lock`) is held by a live process |
| 9 | boundary rule B7: a concrete model name outside `src/adapters/` |
| 10 | a turn's process ran past its time limit and was killed |
| 11 | the run halted and its work is kept: a turn's hand-over said `blocked` or `halted`, or the token cap (`providers.maxRunTokens`) or the usage limit of your AI account stopped it, a finished build whose final check did not run included |
| 12 | a turn did not engage with the locked PRD, context or spec, or the reviewer produced no real next-phase spec |
| 13 | `harnessify evidence` could not derive every acceptance check from the persisted records |
| 14 | driver halted: a phase left neither a next spec nor `BUILD_COMPLETE.md` |
| 15 | driver halted: a phase left both a next spec and `BUILD_COMPLETE.md` |
| 16 | driver halted: the maximum number of phases was reached |
| 17 | driver start incoherent: `BUILD_COMPLETE.md` already existed |
| 18 | `harnessify setup` failed |
| 19 | stopped at the confirmation after the spec (risky assumptions, unattended without `--accept-risky`) |
| 20 | the locked PRD changed |
| 21 | intake failed |
| 22 | cancelled at the confirmation |
| 23 | a stage's own contract failed (e.g. zero documentation sources) |
| 24 | the application check failed |
| 25 | the run was cancelled while running |
| 26 | the project's tests did not pass for the commit being accepted (`TESTS_NOT_PASSED`) |
| 27 | acceptance criteria not all mapped to a phase (`AC_MAPPING_INCOMPLETE`) |
| 28 | a light run touched a risky area or an undeclared file (`LIGHT_RISK_STOP`) |

`harnessify watch` and the other run verbs use their own small set (0, 1, 2) described above.

A failed run prints its end state, the exit code, the first problem line and the next command (usually `harnessify resume <run-id>`, which works for runs started from the terminal). A finished run whose tests were not run or were inconclusive prints `FINISHED, TESTS NOT VERIFIED`, never a pass.

## Acceptance-criterion IDs and the mapping check

Every acceptance criterion of the locked PRD has a stable ID: `AC<n>` is the n-th item of its acceptance-criteria list. The spec author maps each ID to a phase in an "Acceptance-criteria mapping" section, and `context.md` lists every ID with its phase. Harnessify checks that mapping deterministically: the spec stage fails if an ID is not mapped to any phase, and after each later phase spec the reviewer writes, the same check runs. A reviewer whose next spec leaves an ID out gets one corrective attempt, and if that does not fix it the run stops with exit code 27 and all work kept. The check reads only IDs, never criterion text, and it does not judge the size of a spec.

## Light and full process

Harnessify chooses a process for each run. **Full** is today's process: the configured research, the spec, and two executor turns and a reviewer turn per phase. **Light** is used only when the classifier finds positive evidence that the work is small, easy to reverse, and touches no risky area. Light caps research (3 free items, 3 docs targets, 3 sources per target), limits the spec to 2 phases, and gives each phase one executor turn and one independent reviewer turn. The decision and its reasons are shown before approval and saved to `.osa/runs/<id>/process-level.json`.

To override it, use `--level light` or `--level full` (or `level` in the MCP start input).

**How big the task is.** The same first call that makes your plan also grades the task small, medium or large by difficulty and size, which is not its risk. KStack's code checks that grade against what the plan holds. Only on a large task do several AIs debate the plan before the spec is written, which costs more. You see one line with the grade, the reason and whether the debate will run, and can change it: `--discussion on` or `--discussion off` in a terminal (which also asks before a debate that KStack chose itself), `discussion` on `osa_plan` or `osa_spec` over MCP, or `debate` / `no debate` in a chat app. The line also names the AIs. Two different models of one provider are enough, and KStack picks them itself; if there is only one model, one AI writes the spec. To switch it off for good, set `"spec": { "discussion": { "enabled": false } }`. The rule: `docs/osa/TASK_GRADE.md`.

**Risk on a light run.** By default (`level.lightRisk: "warn"`) a light run **continues**. Risk is scored from evidence: declared paths against the risky-area map, the size of the change, whether tests exist for the touched area, the intake's own risky areas and any plan assumption flagged as touching a risky area (`[risky area]`). A risk keyword in the PRD only adds a little weight and can never decide alone. The plan shows the reasons at the one confirmation, and approving the plan accepts them (recorded in `process-level.json` as accepted by the plan). The plain `[risky]` tag means "look at this assumption"; it no longer counts as a light-run risk. Light is **refused** only for a short hard list: secrets or credentials paths, destructive git operations or data migrations, and CI or release configuration (`level.hardPaths` and `level.hardKeywords` add to it). A refusal never throws the plan away: the plan is returned with the risk note, and one confirmation continues it, either `--accept-light-risk` with `--level light` (CLI; in a terminal Harnessify asks once instead), or `accept_light_risk: true` with `level: "light"` on `osa_build` (MCP), or just continue as full. With `level.lightRisk: "refuse"` (in `osa.config.json` or the user config) every flagged risk is refused this way, as before. In a light run, a change to a risky area, or to a file outside the paths the intake declared, still stops the phase with exit code 28 before it is accepted. Carry the build on through `osa_build` (MCP) with `level: "full"`, or with `accept_light_risk: true` to accept exactly those paths and keep the run light; the command line has no carry-on, so a stopped build is carried on through the MCP tool. Runs from before this change have no record and stay full.

At the approval gate, `osa_build` with `level` switches the build's level: research and the spec are not redone, and only the build's slot plan and risk check follow the new level. Light over work on the hard list still needs `accept_light_risk` (and, with `level.lightRisk: "refuse"`, so does any flagged risk). The command-line gate stays a yes or no, so the command line sets the level only with `--level` at the start. A switch to light also warns when the spec declares no paths (the first changed file will stop the light phase) or has more phases than the light limit (all of them still run light).

### Test scope during a build

`build.testScope` is `"touched"` by default: the builder and fix agents run only the test files that cover the files they changed, and Harnessify runs the project's full test suite once at the end of each phase (the suite gate), giving the reviewer the result. Set `"build": { "testScope": "full" }` to let agents run the whole suite as before. A phase keeps the value it started with when a build is resumed. See `docs/osa/DEFAULT_CHANGES.md`.

`build.reviewDuringSuite` is `false` by default (opt-in). Set `"build": { "reviewDuringSuite": true }` to run a phase's full suite and its reviewer turn at the same time instead of one after the other; a phase takes about the longer of the two. The reviewer is told the suite is running and Harnessify applies its result; a failed suite still gets the fix turn and the phase is not accepted, and a reviewer that commits code makes the suite run again on the new HEAD before acceptance. See `docs/osa/DEFAULT_CHANGES.md`.

### Adversarial review

`agents.reviewer.style` is `"adversarial"` by default. Every code reviewer (the phase review, the combined review of parallel parts, each part's own reviewer, and the early review of a part) is told to assume the code is broken and the tests pass anyway, to take the acceptance criteria one by one, and to report a defect only after it has run a throwaway script that shows it. A reviewer that may edit code fixes each demonstrated defect with a regression test that fails without the fix, then commits; the suite then runs again on the new code before the phase can pass. A reviewer that must not edit (the early review) reports its defects instead. Each defect is one `DEFECT: <file> | <criterion> | <failing input> | <expected, then actual>` line in the reviewer's hand-over record, and `NO DEFECTS FOUND` says none was demonstrated; Harnessify logs the counts in a `reviewer_defects` event. The model seam check that follows a combine where every part had its own reviewer gets the section with a note that limits its criteria to the seams. Scripts are written outside the repository, and a new throwaway-looking file a reviewer leaves inside it is moved under `.osa/` instead of being committed. Set `"agents": { "reviewer": { "style": "standard" } }` to get the earlier reviewer prompt exactly. See `docs/osa/DEFAULT_CHANGES.md`.

### Parallel parts

**Read this first.** Parallel parts are **off by default** (`build.parallel.enabled`). When on, a phase is still built one part after another unless every condition below holds, and the run's warnings give the reason. The speed benefit is **not proven**: the harness in `bench/` (five tiny tasks) has never been run with real providers and no results file is committed, so this README quotes no speed or cost number. With `build.parallel.enabled` true, a full phase whose spec has two independent parts is built by two builders at the same time, each in its own git worktree, then combined and reviewed once. The settings are `enabled`, `maxParts` (2 unless your own config allows more), `secondPass`, `worktreeRoot`, `installCommand` and the opt-in `partReviewers`. A parallel build also needs a passed swarm gate record for the exact Harnessify build (`evals/sw5/README.md`). Because the record is tied to the build stamp, a person must re-run the gate on a new build before real use.

**Part shape.** A phase spec has exactly the parts the build runs. A light phase has one builder turn and one part, with no Part A / Part B split. A full phase has Part A and Part B. When parallel parts are enabled, every prompt that writes or rewrites a full phase's spec asks for either independent parts, each with exactly one `Files:` line (comma-separated repo-relative paths that do not overlap), or the line `Parts are not independent.` with a reason. Before it gives up, the author is told to look for one other sound cut into two, and not to make a cut whose halves are very unequal. The reason must name the file or function that prevents every cut; one that names neither counts as missing and is asked about at most once, inside the spec stage's one retry. A build that is not split says so in one sentence with that reason. A missing or invalid declaration never fails the spec: the phase is built one part after another, and the run warns with the reason.

**Contract between parts.** When parallel parts are enabled, a split spec must also have a `## Contract between parts` section. It lists every name, signature, export, file format, flag or data shape that one part provides and the other uses, and says which part owns it. Each builder works alone against it. A spec without the section is sent back once. If it is still missing, the phase is built one part after another, and the run says why.

**Tests that need both halves.** Neither half may load code that the other half makes. A few tests may need both: the plan names them in one more line of the part that writes them, `After joining: <test files>`. Its builder writes these tests and is told not to run them; they run with the whole suite once the parts are joined. A path in the line that Harnessify refuses in `Files:`, or that is not in the same part's `Files:` line, is refused like any wrong declaration (one more ask, then one part after the other).

**When the first test run after joining is red.** One repair turn runs, then the suite again, then one review of the whole change. The repair is told to say for each red test which side was wrong, to quote the plan's sentence that decides it, and never to delete, skip or loosen a test. Harnessify itself compares the code before and after the repair and gives the reviewer every changed test file with its difference; files named in `After joining:` are marked as expected, unless the repair deleted them, switched them off or took away lines that check something. You get a warning that names the unexpected ones. A test of that line that nobody wrote counts as red too. Still red: the work is reviewed, the phase ends as not passed, and all work is kept.

**Carrying on after a stop.** A build that stopped during or after that repair goes back to the joined work and repeats the test run, the repair and the review. The commits of the earlier repair are kept on a branch `osa/<run>/repair-p<phase>-<n>`. This happens only when every commit on the joined work is the build's own and the reviewer has not committed. Otherwise nothing is moved and the run says why.

**Reviewer changes after the suite.** A combined review runs the suite once before it reviews. If the reviewer then changes code, Harnessify commits any leftovers and runs the suite again on the new commit. The run fails only if that rerun fails. A `combined_review_suite_rerun` event is written when this happens.

**Reviewer per part (opt-in).** `build.parallel.partReviewers` is `false` by default. When `true` (with `enabled`), each part gets its own reviewer as soon as its builder finishes. It runs in that part's worktree, on a provider other than the part's builder when one is free, and reviews only that part's files against the spec and the contract. It may fix them and runs the part's tests. After the merge, when every part was reviewed, the seams are checked in code first (`build.parallel.seamCheck`, `"deterministic"` unless set to `"model"`): the suite on the merge, each part's declared files, the contract's declared names, and no open problem from a part reviewer. If all pass, the turn that follows only writes the next phase's spec and the hand-over record, and with `build.parallel.handover` (`"code"` unless set to `"model"`) Harnessify writes the record itself from git, the parts' own records and the seam results: in the last phase it also writes `BUILD_COMPLETE.md` and runs no model turn, in any other phase the model is asked for the next spec only (a fact it cannot establish runs the turn as before, with a `handover_fallback` event); if any fails, ONE short model turn checks the seams, as before. If a part's reviewer was skipped, the full combined review runs for that part. With `providers.pool` `maxConcurrent` 1 a part's review is skipped whenever its provider is busy, so Harnessify warns and suggests 2. It replaces `build.parallel.overlapReview` when both are set. Speed settings, all under `build.parallel` and all needing `enabled`: `tailOverlap`, `similarSizedParts`, `concurrentWorktrees` and `sharedInstall` are on unless set to `false`; `partSpecFocus` is off unless set to `true`. What each does and its risk: `docs/osa/swarm-more-parts.md` section 6 and `docs/osa/DEFAULT_CHANGES.md`. Their effect is estimated on paper only. Its speed and cost effect is not measured yet (`node bench/run.ts --part-reviewers`).

**Second builder turn.** Each part has one builder turn. `build.parallel.secondPass` sets whether it gets a second: `"when-blocked"` (default, only after a first turn that ended "blocked"), `"never"`, or `"always"`.

**Turn counts and break-even (a paper estimate, not a measurement).** Before: 4 builder turns + 1 review in parallel, against 2 + 1 sequential. Now: 2 builder turns in parallel + 1 review. With W one part's builder-turn time, R the review time and O the overhead of worktrees and combining, a parallel phase takes at most 75% of the sequential time when W >= 0.5R + 2O. The speed, token and missed-defect targets are unmeasured.

**Provider slots.** Each part's first builder turn is planned on a building seat, and a seat whose provider is pinned to the reviewer role (a `roles.reviewer` on another provider) is not a building seat (`partTurnPlan` in `src/dispatch/parts-run.ts`, `planTurnSequence` in `src/dispatch/plan.ts`). Two different building providers (neither pinned to the reviewer role, for example by `roles.reviewer`) with one slot each run the two parts in parallel, one part per provider. When both builders sit on one provider and you set no `providers.pool`, that provider gets two places for the builders, and only for them: the research and spec swarms stay off. A pool you set is kept as written: with `maxConcurrent` 1 for the only building provider the parts are built one after another, with a reason. If a provider refuses a second session, or limits requests while two builders run, the second builder waits until the first has ended and then goes on; the run says so and nothing fails. A builder that the provider still refuses is stopped, not failed, so the build can be carried on later.

A phase is also built one part after another, with the reason in a warning, when: the gate is not passed for this build; the run or phase is light; the phase already started building sequentially; the spec says the parts are not independent; a part has no `Files:` line, more than one, or a path Harnessify refuses (absolute, drive letter, backslash, `..`, glob, repository root); there are fewer than two parts; a part names a manifest, lockfile, `tsconfig*.json` or a path under `runs/` or `.osa/`; the parts' paths overlap; the repository has submodules; the worktree root cannot be used; there are more parts than `maxParts`; there is no test-suite gate; no approved test command is known, or it could not be started in the test run before the build; an `After joining:` line is not valid; or the run has a token cap.

Once parts are built in parallel, real runs can reach known faults that are not yet fixed (audit findings F4 to F14), such as a part that cannot be resumed or a leftover worktree. The design note `docs/osa/PARALLEL_PARTS.md` records the original design and its decision at that time.

## Measurements

Each run also writes a local timing and test record to `.osa/runs/<run-id>/measurements.json`. It is never committed and holds no prompts, secrets or test output. How to read it and how to compare two versions fairly is in [docs/osa/MEASURING.md](docs/osa/MEASURING.md); changed defaults are listed in [docs/osa/DEFAULT_CHANGES.md](docs/osa/DEFAULT_CHANGES.md).

## The lower-level commands (unchanged)

`harnessify run --config <path>` dispatches one phase's turn sequence; `harnessify drive --config <path>` dispatches phases
sequentially; `harnessify evidence --repo-dir <path> --run-id <uuid>` re-derives AC1/AC2/AC3 from persisted records;
`harnessify doctor` health-checks toolchain, providers and the boundary scan; `harnessify mcp` starts the stdio MCP server
(`run`, `drive`, `doctor`, `evidence`, `code_search`, `memory_read`, `memory_append`); `harnessify setup` registers it in
Claude Code at user scope.

Guarantees that were never weakened: the reviewer is a different seat from the author (a different model whenever one is
available, and a weak review is reported, never silent); git verification of every commit (neutral messages, no AI attribution trailers); SHA-256
attestation of every artifact read and written; verbatim JSONL chat logs; resume.

Antigravity CLI requires operator-configured authentication via either headless mode (`modelProvider: "gemini"` and
a non-empty `GEMINI_API_KEY`) or a signed-in Google account (subscription) session; Harnessify only observes that state.
See `docs/osa/ANTIGRAVITY.md` for the status of Antigravity dispatch.

### Persistent chat log

Every `harnessify run` / `harnessify drive` invocation appends a log of each prompt and response to
`.osa/chat-log/<id>.jsonl` in the target repo (failed, halted and timed-out turns included), gitignored by
default via a managed `.gitignore`. Secret-shaped text (API keys, tokens, bearer headers, `password=` assignments, private
keys, connection strings with passwords) is replaced with `[redacted:<reason>]` before it is written, and Harnessify says so once for the
whole run: what kind of secret, and where it came up. Counts of tokens and names of fields (`total_input_tokens = ...`) are kept. The match is by pattern, so it is not a guarantee: read a log before you set `"chat_log_gitignored": false` in a
`run`/`drive` config to make it trackable.

## Documentation

`docs/osa/` -- `CURRENT_STATE.md` (the code as found), `CONFLICTS.md` (every place the directive and the code
disagreed, and every judgement call), `ATTRIBUTION.md`, `TRIM1_NOTES.md`, `ANTIGRAVITY.md`, `OPENCODE.md`, `COPILOT.md`, `INDEPENDENCE.md`, `SEMANTIC.md`, `archive/RUN_REPORT.md` (what
was done per workstream, what was deferred and why, open risks).

## Requirements and scripts

- Node.js `>=22.0.0` (the tests run the TypeScript directly and need 22.18 or newer); git; at least one of Claude Code / Codex CLI / Antigravity CLI / OpenCode / GitHub Copilot CLI installed and signed in (two from different model families make the review more independent).
- `npm run typecheck`, `npm test`, `npm run check` (typecheck + test + boundary scan).
