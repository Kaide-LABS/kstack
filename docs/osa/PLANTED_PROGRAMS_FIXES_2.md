# Planted programs: fixes after the second review

**Later changes:** this is a report of its time. The four branches of these days were joined since; what holds now is in `JOIN_FOUR_FIXES.md`. Point 5 of "What still can start a program" is closed: a project that names such a program is refused.
**The upload program and `ext::` were not closed here, as this report says below; the last review before the merge found two ways around it.** They are closed since `JOIN_REPAIR.md`:
before the approval git fetches nothing at all, whatever the settings say.
**A folder copied with its `.git`** can still start programs before the approval (`JOIN_REPAIR_REVIEW.md`, blockers 1 and 2), so "starts nothing" below is too strong. This is a stated limit, see `JOIN_REPAIR_2.md`.

Branch `fix/planted-programs`, last code commit `81cc101`. The review is `docs/osa/PLANTED_PROGRAMS_REVIEW_2.md` on `review/planted-programs-2`. Only fake AI tools were used, on a PATH checked for real ones.

## Summary in plain words

- **The blocker H-1 is repaired.** Commit hooks find the project's own environment again.
- **H-2 to H-5 are repaired.** One H-5 line needs no test, see "Tests". Of H-6, one item is repaired.
- **A copied or unpacked `.git` starts nothing in KStack's own calls before the approval**, in the terminal, over MCP and over ACP, on Linux and Windows. The rare exceptions are listed below.
- **Claude Code's project settings are read before the first AI call.** A helper program or a dangerous variable stops the run with a clear message.
- **Still open, most important first:** project files of OpenCode, Copilot CLI and Antigravity that may start programs before the approval.
- **All tests pass** on Linux and Windows. The Mac was not tested this time.

## A. The review's findings

| Id | Now |
|---|---|
| H-1 | After the approval every git call of KStack gets the PATH as in a terminal, without relative entries. This also covers the merge of the parts and the hand-over. With the real husky, lefthook, simple-git-hooks and pre-commit, KStack commits wherever the review saw `main` do so |
| H-2, busy Git | The merge is taken back in the temporary copy, no files are left, and the next try works |
| H-2, killed during the merge | In a subfolder the message now says: do not commit, first copy what is staged in other folders, then abort. KStack does not end the merge itself |
| H-3 | A subfolder opened through a link can be built in parts, and an unfinished merge there is seen |
| H-4 | "KStack did not start claude: it was found, but it needs another program that was not found", with the system's own words and what to do. Also in the README |
| H-5 | Tests added, see below |
| H-6 | A hook that formats and stages a file no longer stops the next commit after a turn. The others are unchanged |

## B. Programs named in `.git`

**In every git call of KStack:** no file system monitor.

**Until the approval**, KStack gives git settings of its own that win over the repository's:

- hooks are off, also those from the settings of newer Git versions. This includes a hook folder of the person's own, because such hooks often start the project's
- filters, signing programs, credential helpers, ssh, askpass, git proxy, and the upload program and `ext::` addresses of a remote (these two not completely, see "Later changes"): what only the repository names is replaced by the person's own setting or Git's default
- text conversion, external diff, and Git's clean-up in the background are off
- settings from included files and from the worktree's own file are covered too
- git-lfs keeps working, also when only the repository switched it on
- the git that an AI tool starts itself in these calls gets the same settings

**Never reached in these calls:** pager and editor (no terminal, the message is given), aliases (Git ignores them for its own commands), merge drivers (nothing is merged).

`harnessify run` and `harnessify drive` start a build directly, so they count as approved.

**What an ordinary project may notice:**

- If a note of KStack itself goes through a filter that only the repository defines (for example encryption of all `*.md`), the run stops and says how to allow the filter. Without the filter the note would be saved unencrypted.
- KStack's own notes before the approval are not checked by the hooks.

## C. Claude Code's project settings

KStack reads `.claude/settings.json` and `settings.local.json` in the project's folder, and `settings.local.json` also at the top of the repository or of its main checkout. [The documentation](https://code.claude.com/docs/en/settings) names these places.

**These stop a run:**

- a helper command: `apiKeyHelper`, `awsAuthRefresh`, `awsCredentialExport`, `gcpAuthRefresh`, `otelHeadersHelper` and similar names
- a variable that can load code: `PATH`, `NODE_OPTIONS`, `LD_*`, `BASH_ENV`, `GIT_SSH_COMMAND` and others
- a variable that can send the talk elsewhere: `*_BASE_URL`, proxies, certificates, a foreign API key and others
- a file that is not JSON

**The message** names the file, the entry and what it could do, never its value. The person can allow the folder in their own `~/.osa/config.json`: `{ "allowProjectSettings": ["/full/path"] }`. The message prints this line ready to copy. The same entry in a project's config is refused.

**Good to know:**

- The list of variables is my choice from the documentation. An unknown dangerous one passes.
- Teams that keep a proxy, an API key or a Vertex project in these files must add the entry once.
- KStack starts Claude Code with `--setting-sources project`, so by the documentation the local file is not used in those calls. It is checked anyway, as decided.
- If the settings need the person's word, KStack asks about the login from the home folder and not from the project.

### The other AI tools

Their documentation pages could not be opened from here. This comes from search results only and must be checked before anything is built.

| Tool | Files in a project | Before the approval |
|---|---|---|
| Codex CLI | `.codex/config.toml`, hooks | Skipped unless the person trusted the project |
| OpenCode | `.opencode/plugins/` (code), `opencode.json` | Plugins load at the start; no question about trust was found. **Probably open** |
| Copilot CLI | `.github/hooks/*.json`, `.github/copilot/settings.json`, `.mcp.json`, `.github/mcp.json` | Unclear for calls without a terminal. **Possibly open** |
| Antigravity | `.agents/hooks.json`, `.agents/mcp_config.json` | Unclear. **Possibly open** |
| Kiro CLI | `.kiro/settings/mcp.json` | Not reached: these calls run in an empty folder |

Nothing was built for them. These files have other shapes and would not fit the same small function.

## What still can start a program before the approval

1. The project files of OpenCode, Copilot CLI and Antigravity, as above.
2. `harnessify doctor` asks the installed AI tools for version and login in the folder it was started in. For Claude Code this is guarded, for the others not.
3. git-lfs has settings of its own for programs that transfer files. KStack's calls transfer nothing, but the git of an AI tool might.
4. An AI tool's own git inside a submodule: the monitor is off there, but not a hook or a filter that the submodule's settings name. The same if an AI tool removes KStack's settings from the environment. (KStack's own calls no longer look into a submodule, see `JOIN_REPAIR.md`.)
5. Project settings of KStack itself, listed under P-8 in `PLANTED_PROGRAMS_FIXES_1.md` (`index.cbm.binaryPath`, `trim.binaryPath`).
6. As before: `\\localhost\c$\...` in PATH, a project without Git, and `--repo-dir` from elsewhere.
7. If Git learns a new setting that names a program, KStack does not know it.

## Tests

| Check | Result |
|---|---|
| Type, tier and boundary checks, build | clean |
| Full suite, Linux, last code commit | 3,987 tests, 3,943 passed, 44 skipped, 0 failed |
| GitHub Actions, last code commit, run 51748555679 | all jobs passed. Ubuntu: 3,978 tests, 0 failed. Windows, three parts: 3,999 tests, 3,963 passed, 36 skipped, 0 failed |
| One whole run at the top of an ordinary repository, `main` against the branch | the same commits, files and events. The builders were stand-ins |

**Damages:** I broke the new and repaired code in 36 small ways, on Linux. 30 were noticed at once and five more after I improved the tests. The last one, from H-5 ("the list of uncommitted files looks at the whole repository"), changes no result: the next step limits the list to the project's folder anyway.

**Failures on the way:** eleven older tests in four files relied on hooks without an approval, three of them waited forever, and the first push had this fault. They now say that the build is approved. A first full run here also failed in many places because of a wrong setting in my own test environment, not because of the code.

**Not checked:** real AI tools; the Mac; Git's hooks from settings with a Git version that has them (only the switch itself is tested); the review's long stop-and-carry-on runs were not repeated.
