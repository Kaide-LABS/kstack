# Review: the re-run of a failed test must not hang

Reviewed: `fix/rerun-hang` (code 3e85bce) against `main` adc1f7a, which it already contains. The work is on `review/rerun-hang`. No paid AI call was made.

**What I tried.** 37 small real projects, each under Node 22.24 and 24. They cover every case that was asked for: tests that always fail or fail every second time, same names, nested tests, failing hooks, files that do not load, scripts of several commands, `pretest` and `posttest`, runs that are cut off, and tests that depend on another file. The hanging re-run beside a detached server was tried through the branch's own test: it is ended, and so is the server. Windows paths I checked by reading; the online Windows tests are green too.

**Blockers found, all repaired.** A "shaky" project is never called passed, but the build carries on. These broken projects were called shaky:
- A `posttest` script that always fails: the re-run was started without npm, so `posttest` never ran.
- All test files in one process, where loading one file breaks another: only one file was loaded.
- `export X=1 && node --test "..."`: the re-run lost the setting. A script that changes the shell is no longer narrowed.
- The other way round, a merely shaky test was called failed when `pretest` or an earlier command had to prepare something first. The whole suite now decides.

**Older or smaller points, also repaired.**
- Two failing tests of the same name in different parents (Node 24): one could hide the other.
- A first run that was cut off before its summary: the whole suite now decides.
- A failing `after()` of a group: Node 22 itself reports success, so KStack said "passed". It now says failed, for Node 22's default (TAP) output.
- A failed test that the re-run did not reach was listed as recovered.
- The chat said "running only that one again" while npm ran everything, when the script names its files. It now says that the whole suite runs.
- At the time limit, the second kill signal could reach a stranger that had been given the number of a program already ended. Ended programs are now left alone.
- `untrusted.ts`: 400,000 line breaks took 2.2 s here, now 0.2 s. Only steps that could find nothing on blank lines are left out. The old speed test is unchanged; a new one compares blank lines with short ones.

Each repair has a test that fails without it.

**The other questions.**
- *Is a pass after loading one file honest?* Only partly. If a test fails because another file ran or was loaded first and left something on disk, it passes alone and is called shaky. For "ran first" `main` does the same; for "was loaded first" this is new. It is never called passed. The chat now says that such a failure would not show, and the reviewer is asked to look for it.
- *Does the time limit change other callers?* Two others use it: the install command and the GitHub check. After a time limit or a cancel they too now end detached programs they started, and no longer wait for ever for one that holds the output. Calls that finish in time are unchanged.

**What is left (no blocker).**
- The disk case above. The only certain cure is a whole run after every shaky test.
- A test file that loads other test files under a computed name is not noticed.
- With Node 22 and the "spec" output, a failing `after()` of a group is still missed when nothing else fails.
- With Node 24, a failing `after()` outside any group is recorded under the file's full path.
- A test that really fails in a script such as `tsc && node --test "..."` costs one more whole run.
- macOS has not been tried, and Node 24 only with the trial projects and the five changed test files.

**Test numbers.** Full suite on Linux, Node 22, in four parts: 4,577 tests, 4,531 passed, 46 skipped, 0 failed. Type check and boundary check clean. Online, Linux and Windows, Node 22 (the branch selection, not the full suite): all jobs green for the last code commit 331e943 (run 52050580846).

MERGE VERDICT: YES
