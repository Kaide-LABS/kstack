# Running the test suite on GitHub Actions

By default Harnessify runs the project's tests on the machine it runs on. If that machine is busy, set `tests.runner` to `"github-actions"` and the per-phase test gate hands the suite to your repository's own GitHub Actions workflow instead. This is **off by default** and sends the code under test to your git remote, so you opt in on purpose.

## Setup

1. Install the [GitHub CLI](https://cli.github.com/) and sign in: `gh auth login` (or set `GH_TOKEN`). The CLI needs permission to list workflow runs for the repository.
2. Have a git remote that points at the GitHub repository (default name `origin`) and that you may push new branches to.
3. Have a workflow that runs your tests on `push` to the branches Harnessify creates (names start with `tests.remote.branchPrefix`, default `osa-ci/`). This repository's own `.github/workflows/ci.yml` is the model: it runs `npm ci`, `npm run build` and `npm run check` on push.
4. Turn it on in `osa.config.json`:

```json
{
  "tests": {
    "runner": "github-actions",
    "remote": { "remote": "origin", "branchPrefix": "osa-ci/", "workflow": "ci.yml", "waitMs": 3600000, "pollSeconds": 20 }
  }
}
```

Only `runner` is needed; the `remote` keys are optional and shown with their defaults (`workflow` is absent by default, which waits for every run the push triggers).

Example workflow (a minimal model; adapt the test command to your project):

```yaml
name: CI
on:
  push:
    # Run on the temporary branches Harnessify pushes. Do not use `branches-ignore: ['osa-ci/**']` or a `branches:` list that leaves them out.
  pull_request:
jobs:
  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: '22' }
      - run: npm ci
      - run: npm run build
      - run: npm test
```

Run `harnessify doctor` to check the setup: with `tests.runner` set to `"github-actions"` it reports whether gh is found and signed in, whether the remote exists and whether `.github/workflows` has workflow files. It never prints a token.

## What happens on each run

For the baseline (on the starting commit) and for each phase's gate:

1. Harnessify checks that `gh` is installed and signed in, that the remote exists, and that nothing outside `.osa/` is uncommitted (only the commit at HEAD is pushed, so uncommitted changes would not be tested).
2. It pushes HEAD to `refs/heads/<branchPrefix><run id>-p<phase>` with a plain `git push` (no force, no `--no-verify`). If that branch name already exists on the remote it stops: it never pushes to an existing branch.
3. It finds the workflow runs for that exact commit and branch with `gh run list --commit <sha> --branch <branch>` and polls every `pollSeconds` until all of them have completed or `waitMs` passes. With `workflow` set, only that workflow is waited for.
4. All runs succeeded: the tests **passed**. Any run failed: the tests **failed**; the failed job names and, where `gh run view --log-failed` shows them in a form Harnessify can read (`node --test` output), the failed test names are recorded. A failed phase run is repeated once as a whole on a fresh branch; if that passes it is `flaky`, never a pass.
5. The temporary branch is deleted (`git push <remote> --delete`), also after a timeout or a cancel. If the deletion fails, the run only warns and names the command to delete it by hand. A workflow run that is still going on GitHub is not cancelled.

## Safety rules

- Opt-in only. The default `tests.runner: "local"` never contacts a remote.
- The first plan-approval summary of a run says that tests will run on GitHub Actions and which branch name and remote will be pushed to, so you approve it knowingly.
- Only a new branch with the configured prefix is pushed. Your own branches are never pushed to, changed or deleted. Nothing is forced.
- It **never** falls back to a local run. If the remote result cannot be obtained, the tests are *unverified*.
- Tokens are never printed or recorded; text taken from gh or git output is stripped of anything that looks like a token.
- Anything the push triggers (other workflows, deployments tied to push events) runs too. Keep deploy jobs off the `osa-ci/` prefix.

## What "unverified" means

The run could not say whether the tests pass, so the phase is reported as "tests unverified", with the reason, never as passed and never as failed. It does not stop the build: the next phase, and the finished project, ask again. (Tests that did run and failed stop it with exit code 26, `TESTS_NOT_PASSED`.) The reason is stored in the `note` of the entry in `.osa/runs/<id>/suite-runs.json`, and for the finished project it stands in the last message. Reasons are:

- gh is not installed or not signed in; the remote does not exist; there are uncommitted changes; the push was refused or the remote could not be reached; the branch name already exists.
- No workflow run started for the pushed commit within two minutes. The repository may have no workflow that triggers on push to branches named `<branchPrefix>*`; a `branches-ignore` or `branches` filter in `on: push` can exclude them. Fix the filter, or change `tests.remote.branchPrefix`.
- GitHub Actions did not finish within `tests.remote.waitMs`.
- A run was cancelled on GitHub (for example by a `concurrency` rule), ended in a state that is neither a pass nor a test failure, or every run was skipped.
- `gh run list` kept failing (for example the token lacks permission).
