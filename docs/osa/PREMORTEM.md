# Pre-mortem (on by default; off at the light level; set `premortem.mode` to `"off"` to disable)

Ported from Harness Anything (https://github.com/AJ-505/harness-anything, MIT): the pre-mortem of its pull request 7
(`fix/premortem-safety`, built on `feat/premortem`). See `NOTICE` for the commit ids. This page describes it as it
works in Harnessify, including what Harnessify changed.

To turn it off, set `"premortem": { "mode": "off" }` in `osa.config.json`. A light run (`process.level` light) never
runs it, whatever `premortem.mode` says.

## Beside the red-team, the suite gate and the role table

- The red-team agent (`agents.redTeam`, off by default) attacks the *spec* before approval and adds criteria. The
  pre-mortem attacks the *built code* after each phase and proves its findings with commands. They do not replace
  each other; both can be on.
- The per-phase test-suite gate runs inside each phase, before the phase is accepted. The pre-mortem runs after an
  accepted phase. A pre-mortem fix phase is a phase like any other: the gate checks it, and if its tests do not pass
  the build stops with exit code 26 (`TESTS_NOT_PASSED`) and no further fix phase is added. A final phase whose
  tests do not pass gets no fix phase.
- `roles.premortem` (`{ "provider": ..., "model": ... }`) pins who runs it, the same as `premortem.provider` and
  `premortem.model`; it does not switch the pre-mortem on or off. It is not part of the role table that is saved at the
  start of a run.

## What it does

After each build phase that finished (and is not stopped), one agent imagines that the built system has failed and
writes up to `premortem.maxHypotheses` reasons why. It then tries to prove each reason against the committed code. It
works in a disposable `git clone` of the repository whose `origin` remote is removed, with a shell (Claude Code or Codex
CLI can run commands) and no file-edit tool. It works the same for the sequential build and for a phase built in parts
(`build.parallel`): the pre-mortem looks at the phase after its parts were combined and reviewed.

**The agent is not sandboxed, and Harnessify does not prevent it from changing the real repository.** The shell can reach any
path, including the real repository. Harnessify only *detects* a change. Before the call it records the real repository's HEAD
commit, its refs and its `git status --porcelain`; after the call it records them again. If anything differs, the
pre-mortem's verdict is discarded (it records no findings, and earlier findings stay open), a `premortem_repo_changed`
event names what changed, and a warning is printed. Detection comes after the change, not before it.

When Codex runs the pre-mortem, the run shows the same warning as for any Codex run: Codex loads a global
`AGENTS.override.md` / `AGENTS.md` from its home folder, so personal instructions may reach the pre-mortem's agent.

- A hypothesis is **confirmed** only with a command and its output. A "confirmed" with no evidence is downgraded to
  unverified.
- **Secret-looking evidence is withheld whole.** If the command or output of some evidence looks like a credential, both
  are replaced by `[withheld: looks like a secret]` everywhere they would be written: reports, the handoff, fix specs,
  events and warnings. A finding whose evidence is withheld cannot be closed.
- A confirmed finding is **closed** only when a later pre-mortem's recheck reports it `fixed` with the same repro
  command, exit code 0 and its output, **and** the project's tests pass at that commit:
  - When the run has a test-suite gate (a saved, approved test command), the answer is the gate's: a pass already
    recorded for the same code state is reused, any other run goes through the shared test queue. A gate that cannot
    tell (no command, not approved, queue timeout) leaves the finding open.
  - When the run has no test-suite gate (a run recorded by an earlier version), the project's `test` script is run in a
    fresh copy of the committed HEAD (not in the agent's copy), through the same test queue, with a 10-minute limit of
    its own. If the project has no `package.json` with a `test` script, npm cannot be found, or the script needs
    dependencies that the fresh copy does not have, the finding stays open.
  Harnessify does not re-run the repro command itself: it relies on the exit code and output the agent reported.
- **It is one of the run's provider calls.** It takes a lease of its provider like a build turn does, its tokens count
  toward `providers.maxRunTokens` (a call is not started once the cap is reached; that is a warning, not a stop), and
  its test runs wait in the shared test queue.
- A pre-mortem call that times out is **not repeated**.
- **Failures of the pre-mortem itself are warnings.** A missing sandbox, a provider that fails or cannot be chosen, an
  unreadable reply, a report or commit that cannot be written, a token cap already reached: each becomes a warning in
  the run summary, the earlier findings stay open, and the build goes on. Nothing the pre-mortem itself does stops a
  build.
- **A fix phase that fails stops the build,** as any phase that fails does: its tests did not pass at the suite gate, or
  the token cap refused its next turn. No further fix phase is added after a failed one, and the findings stay in the
  report.

## How the rework works

The seats do not change. The implementers fix, the pre-mortem only proves.

- **After a phase that is not the last:** open findings go into the next phase's executor context, under "Confirmed
  pre-mortem findings: fix these first", with the repro and a regression test.
- **After the last phase:** if findings are open, Harnessify writes a fix phase spec (Part A fixes, Part B adds the regression
  tests), removes `BUILD_COMPLETE.md`, and runs one more phase with the same two executors and the reviewer. This
  happens at most `premortem.fixPhases` times. Findings still open after that are warnings in the run summary.
  A proven problem that is unlikely or harmless in normal use, or that the plan accepts, is one line in the summary and starts no stage (`weigh` in
  `src/premortem/premortem.ts`); loss of data and security always do. How the proof was run (a memory limit, a closed
  stream) decides only when the agent did not say how likely the problem is, and never for one it called high or critical.
- **Finding text is untrusted.** A finding's claim, command, output and regression test are the agent's account of code
  it read. They are quoted to the coding agents as untrusted data, and any line that reads as an instruction is removed
  first.

Reports are in `runs/<run-id>/premortem/phase-<n>.md` and `.json`, and are committed.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `mode` | `"on"` | `"on"` runs the pre-mortem after each phase (never at the light level); `"off"` disables it |
| `maxHypotheses` | `8` | Most hypotheses per phase (1 to 30) |
| `fixPhases` | `2` | Most extra fix phases after the last phase (0 to 4) |
| `timeoutMs` | `1800000` | Time limit for one pre-mortem call. A call that times out is not repeated. |
| `provider` | seat 1, else seat 0 | Who runs it; it must be able to run commands. If it cannot, the pre-mortem is skipped with a warning. |
| `model` | that provider's model in the run's seats | The model it runs on (also set by `roles.premortem`) |

## Carrying on a stopped build (`--resume-build`)

- A phase that already finished is not checked again: only phases the carried-on build runs get a pre-mortem.
- The open findings of the last finished phase are read back from its report and go into the next phase, and the fix
  phases already used count against `premortem.fixPhases`. A build interrupted during a fix phase carries on with that
  fix phase.
- A build that had already finished all its phases carries on straight to the final check and the summary; the open
  findings of its last report are listed in the summary's warnings.
- If the run wrote pre-mortem reports but the last finished phase's report is missing, unreadable or malformed, the
  pre-mortem refuses to run for the rest of the carried-on build and a warning says why. It does not assume that there
  are no findings. A run that never wrote any pre-mortem report (it started with the pre-mortem off, or at the light
  level) carries on with no findings and the pre-mortem on.
