# Repair after the second review of the first real run

26 December 2026. Code commit **`80922cc`**. Online run [51967042851](https://github.com/Kaide-LABS/kstack/actions/runs/51967042851): green, Ubuntu and Windows (branch tier, not the full suite; no Mac job in it). `main` (`ebdd51a`) is merged in.

## Repaired

1. **Libraries in `.venv` or `venv`.** The approved command runs with it, as `activate` would: its `bin` or `Scripts` first in `PATH`/`Path`, `VIRTUAL_ENV` set, for that command only. The command is unchanged. A folder or `bin` that links out of the project, or holds no Python, is ignored. This runs a program from the project's folder, as your own `activate` does.
2. **A listed library that is installed nowhere** is "cannot say", with its name. A missing module of the project, an unlisted one, or a real failure beside it stays red.
3. **The lock** saves when its process began. If another program has the number and nobody touches the lock for 30 s, it is taken over. Old locks are treated as before.

## Copies the builders work in

KStack runs no approved test command there; the builder AI runs the tests itself, with the computer's Python. Chosen: tell each builder and reviewer in a copy where the project's environment is, and not to install the copy into it. Nothing is created or linked, and the AI tool's environment is unchanged. The pre-mortem's copy (npm test scripts only) now gets the environment too; no test of its own.

## Shown

New tests play the real `acp` command with fake AI tools and real Python: unittest and pytest, new and existing project, green and red. On `56e0766` the green `.venv` cases, the two-parts note, the missing-library cases and the lock case fail; the red cases pass on both. Types and boundary check pass. Full suite here once, in 2 parts, on `d6038ea`: 4,358 tests, 4,312 passed, 46 skipped, 0 failed. After it only one test file changed (it failed online on Windows); that file passes, 9 of 9.

## Not solved

- **pytest was skipped online** (the runners do not have it): the pytest cases ran only here, on Linux.
- With Python before 3.13, a `.venv` that git does not ignore makes a build in parts stop as "changes that are not committed". Older behaviour, seen on Windows; not changed.
- Builders' copies: not tried with a real AI tool, or whether its sandbox lets it run that Python. An editable install may make a copy's tests read the main folder's code.
- A missing library still reads as failed tests if its module name differs unexpectedly from its package, or it is listed only in a subfolder. Jest was tried with a written sample only.
- Not tried: real AI tools, macOS, Windows by hand. The other "fix later" points of the review are untouched.
