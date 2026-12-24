# Phase 1: the complete photodedupe tool

## Goal
Deliver a working `python -m photodedupe FOLDER [--dry-run]` command that recursively finds byte-identical photo files, keeps one copy per group, permanently deletes the others, and prints the files removed and the bytes recovered. It runs on Python 3.8 or later with only the standard library.

## Scope
Everything in the locked PRD's "In scope" list: recursive scan, exact-duplicate detection, keep-one-delete-rest, a removal and space report, `--dry-run`, and clear errors for missing or invalid folders. The original request wording applies: it finds duplicate photos in a folder including the folders inside it, and removes the extra copies to recover disk space.

## Shared behaviour contract (both parts must honour it)

**Command line**
- Usage is `python -m photodedupe [-n | --dry-run] FOLDER`. `FOLDER` is required. There are no other options.
- The default behaviour deletes immediately with no prompt.
- With `--dry-run`, nothing is deleted.

**Photo extensions** (case-insensitive, matched on the final suffix): `jpg jpeg png gif bmp tiff tif webp heic`.

**Data shapes** (`models.py`):
```python
@dataclass(frozen=True)
class FileRecord:
    path: str        # root string joined with relative path
    size: int
    mtime_ns: int
    dev: int
    ino: int
    nlink: int

@dataclass
class ScanResult:
    files: list[FileRecord]
    warnings: list[str]

@dataclass
class Deletion:
    record: FileRecord
    keeper: FileRecord

@dataclass
class Plan:
    deletions: list[Deletion]
    warnings: list[str]    # includes hard-link skip notes

@dataclass
class RunResult:
    removed: list[FileRecord]   # removed, or would-be-removed in dry-run
    bytes_recovered: int        # sum of size of `removed`
    warnings: list[str]
```
Use `typing.List` etc. if needed for Python 3.8 compatibility.

**Output format**
- stdout, one line per removed file: `Removed: <path>`. In dry-run it is `Would remove: <path>`. Lines appear in a deterministic order, sorted by path.
- stdout summary, always printed as the last two lines:
  - Real run: `Files removed: <N>` then `Bytes recovered: <B>`.
  - Dry run: `Files that would be removed: <N>` then `Bytes that would be recovered: <B>`.
  - `<B>` is the exact integer byte count, and it MAY be followed by a human-readable form in parentheses (for example `(1.5 MiB)`).
  - Nothing else appears on those summary lines.
- stderr: warnings as `warning: <message>` and fatal errors as `error: <message>`.

**Exit codes**
- 0: success and no warnings.
- 1: the run completed but at least one warning occurred.
- 2: invalid usage or an invalid folder. A missing path, a path that is not a directory, or a directory that cannot be listed gives `error: ...` on stderr, and nothing is scanned or removed.

**Keeper rule** (per duplicate group): oldest `mtime_ns`. Ties go to the shortest path string, then the alphabetically first path. Exactly one file per group is kept.

---

## Part A (first agent)

### Files
`photodedupe/__init__.py`, `__main__.py`, `models.py`, `scanner.py`, `grouping.py`, `planner.py`, `remover.py`, `cli.py`, `tests/helpers.py`, `tests/test_scanner.py`, `tests/test_grouping.py`, `tests/test_planner.py`, `tests/test_remover.py`, `tests/test_cli_core.py`.

### Interfaces and behaviour
```python
# scanner.py
PHOTO_EXTENSIONS: frozenset  # lowercase, with leading dot
def scan(root: str) -> ScanResult: ...

# grouping.py
CHUNK_SIZE = 1024 * 1024
def hash_file(path: str) -> str: ...                      # SHA-256 hex, chunked read
def find_duplicate_groups(files: list) -> tuple:          # (groups, warnings)
    ...                                                   # groups: list of lists of FileRecord, each len >= 2

# planner.py
def choose_keeper(group: list) -> FileRecord: ...
def build_plan(groups: list) -> Plan: ...

# remover.py
def execute(plan: Plan, dry_run: bool) -> RunResult: ...

# cli.py
def main(argv: list = None) -> int: ...                   # returns exit code; __main__ calls sys.exit(main())
```

**scanner**
- Walk the whole tree recursively with `os.walk` (`followlinks=False`).
- Include only regular files that are not symlinks, have an allowed extension, and have size > 0.
- Collect `FileRecord`s via `os.lstat`.
- Never descend into symlinked directories.
- Walk errors are added to `warnings`. The detailed handling is finished in Part B, but Part A must already pass `onerror` so that walk errors do not crash the run.

**grouping**
- Bucket by size. Only buckets with 2 or more files are hashed.
- Hash with SHA-256 in 1 MiB chunks. Files with the same (size, digest) form a group.
- A group must contain at least 2 files, and each group is a list of `FileRecord`s.
- A file that cannot be hashed is dropped from grouping and a warning is added.
- Part A treats each path as a separate file. Hard-link collapsing is added in Part B.

**planner**
- `choose_keeper` implements the keeper rule.
- `build_plan` produces one `Deletion` per non-keeper in each group.
- The keeper is never in `deletions`.
- The plan is deterministic, sorted by path.

**remover**
- A real run calls `os.remove` for each deletion and records it only on success.
- A dry run performs no filesystem changes and returns the would-be-removed list.
- `bytes_recovered` is the sum of `record.size` over `removed`.
- A failed deletion adds a warning and is not counted. Detailed error tests are in Part B.

**cli**
- Parse the arguments with `argparse`.
- Validate that the folder exists and is a directory. Otherwise print `error: ...` to stderr and return 2 without scanning.
- Run scan, group, plan and execute, then print the output format above and return the exit code.
- A folder with no duplicates, or an empty folder, prints `Files removed: 0` and `Bytes recovered: 0` and exits 0.

### Tests for Part A (run: `python -m unittest tests.test_scanner tests.test_grouping tests.test_planner tests.test_remover tests.test_cli_core`)
Tests use `tempfile.TemporaryDirectory` and helpers that build trees with given bytes and mtimes (`os.utime`).
- Scanner:
  - It finds photos in nested subfolders (AC1).
  - It matches extensions case-insensitively (`A.JPG`).
  - It ignores `.txt`, extensionless files and zero-byte files.
- Grouping:
  - Same size with different content gives no group (AC5, including a one-byte difference at the last byte).
  - Identical content gives one group.
- Planner:
  - The oldest mtime wins.
  - On an mtime tie, the shorter path wins.
  - On a further tie, the alphabetically first path wins.
- Real run via `cli.main`:
  - Two identical photos in different subfolders leave exactly one (AC2).
  - A tree with no duplicates removes nothing (AC3).
  - Three identical photos leave exactly one (AC4).
  - Near-identical files are both kept (AC5).
  - The bytes figure printed equals the sum of the removed files' sizes, and the file count is correct (AC6).
  - A nonexistent path returns non-zero, prints `error:` to stderr, and leaves a sibling tree untouched (AC7).
  - A second run removes nothing and prints `Files removed: 0` (AC8).
  - `--dry-run` leaves all files in place and lists `Would remove:` lines for exactly the files a real run then removes (AC10).
- A test asserts that no module imports a non-stdlib package (scan the package source for top-level imports against `sys.stdlib_module_names` where available, or an explicit allowed list) (AC9).

Commit Part A when these pass.

---

## Part B (second agent)

Continue from Part A's commits. Do not rewrite Part A modules wholesale. Extend them and add the tests and docs listed here.

### Files
Extend `scanner.py`, `grouping.py`, `planner.py`, `remover.py` and `cli.py`. Add `tests/test_edge_cases.py`, `tests/test_cli_e2e.py` and `README.md`.

### Behaviour to add

**1. Hard links** (`grouping.py` and `planner.py`)
- Records sharing (dev, ino) collapse to one representative before duplicate comparison, so hard-linked paths are never reported as duplicates of each other.
- If a non-keeper's inode has `nlink > 1`, do not delete it. Add a note to `Plan.warnings` that it was skipped because it is hard-linked.
- This skip is informational. Decide in the code whether it counts toward exit code 1, and document the choice in the README and the assumptions comment. The recommended choice is that it does NOT change the exit code.
- A second run must still remove nothing.

**2. Verification before delete** (`remover.py`)
- Immediately before removing each file, do a fresh `os.lstat`. The path must still be a regular non-symlink file with the same size as recorded.
- Compare it byte-for-byte with the keeper in chunks. Both files must be readable.
- If any check fails, skip the deletion, add a warning, and do not count it.
- In dry-run the same verification runs, and a failure means the file is not listed as removable.
- The keeper must be confirmed to still exist before any of its duplicates are removed. If the keeper has vanished, delete nothing from that group.

**3. Error handling**
- An unreadable subdirectory: a warning, the scan continues, the exit code is 1.
- An unreadable file: it is excluded from grouping with a warning.
- A deletion failure (such as `PermissionError`) leaves the file in place with a warning, is not counted in the totals, and the exit code is 1. The other deletions continue.
- A directory that cannot be listed at the root level exits 2.

**4. CLI hardening**
- The folder argument may be relative.
- A path that exists but is a file prints `error: not a directory: <path>` and exits 2.
- A missing path prints `error: folder not found: <path>` and exits 2.
- An empty `FOLDER` string is handled as a missing path, not as the current directory.
- Make sure that `python -m photodedupe` with no arguments exits 2 through argparse.

**5. README.md** covers:
- Install-free usage and the Python version.
- The `--dry-run` flag and the output format.
- The exit codes.
- The keeper rule.
- The permanent-deletion warning, with a recommendation to run `--dry-run` first.
- Hard-link and symlink behaviour.
- Zero-byte file behaviour.
- How to run the tests.

### Tests for Part B (run: `python -m unittest tests.test_edge_cases tests.test_cli_e2e`, plus Part A's test modules for any module changed)
- **Symlinks:**
  - A symlink to a photo is never removed or counted, and neither is its target.
  - A symlinked directory is not descended into.
  - Skip on platforms where symlinks cannot be created.
- **Hard links:**
  - Two paths to the same inode are not treated as duplicates, and both remain.
  - A hard-linked non-keeper duplicate is skipped with a note.
  - A plain duplicate of a hard-linked file is still removed.
  - The second run removes nothing.
- **Verification:**
  - Monkeypatch or craft a case where the loser's content changes after planning. It is not deleted and a warning is raised.
  - The keeper is never deleted, even when the planner is handed adversarial input.
  - A group of 3 never ends with zero copies, for any failure injected on any single deletion.
- **Permission errors** (skip when root or on non-POSIX):
  - An unreadable subfolder gives a warning, the other duplicates are still removed, and exit code 1.
  - A non-writable directory containing a duplicate: the deletion fails, the file is not counted, and exit code 1.
- **Extension and name edge cases:**
  - `.JpG`, `.HEIC`, and `.tif` and `.tiff` are matched.
  - `photo.jpg.txt` is not matched.
  - A directory named `x.jpg` is ignored.
  - Names with spaces and unicode characters work.
- **mtime ordering:**
  - Equal mtimes resolve by the path rule, and the result is stable between dry-run and the real run.
- **End-to-end** (`subprocess` running `sys.executable -m photodedupe` on a temp tree, with `cwd` set outside the temp tree):
  - A mixed tree with duplicates, uniques and non-photos removes the correct files.
  - The stdout summary matches the bytes actually freed.
  - The exit codes are 0, 1 and 2 in the matching scenarios.
  - Dry-run followed by a real run gives the identical removal list.
  - A missing path exits non-zero with a readable stderr message and no deletions.
  - No-argument invocation exits 2.

Commit Part B when these pass. Also run the Part A tests for any module that Part B modified.

---

## Acceptance-criteria mapping
- AC1: Part A scanner and the nested-folder tests, plus an end-to-end check in Part B.
- AC2: Part A CLI core test with two identical photos in different subfolders.
- AC3: Part A test with a no-duplicates tree, plus the Part B end-to-end test.
- AC4: Part A test with three identical photos.
- AC5: Part A grouping and CLI tests with a one-byte difference.
- AC6: Part A summary output and the bytes-equals-sum-of-sizes test. Part B verifies it end-to-end, including when some deletions fail.
- AC7: Part A validation in `cli.py`. Part B covers the exact messages and the subprocess exit code.
- AC8: Part A second-run test. Part B repeats it with hard links and errors present.
- AC9: Standard-library-only design and the Part A import test. Part B documents the Python version in the README.
- AC10: Part A dry-run tests. Part B adds the dry-run versus real-run equivalence test.

## Documentation sources
- None. Research was disabled and the report lists no documentation sources, so no URLs are cited. Agents should use the standard library documentation shipped with their installed Python (for example `help(os.walk)` or `pydoc hashlib`).

## Out of scope for this phase
- Any GUI or web interface.
- Cloud or remote storage.
- Similar-image detection, such as resized or edited copies.
- Non-photo file types, including video and documents.
- Modifying photo contents or metadata.
- Trash or quarantine folders.
- Interactive confirmation prompts.
- Options to change the keeper rule or the extension list.
- Parallel hashing.
- Packaging or distribution.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Extra copies are permanently deleted with no trash or quarantine, and there is no confirmation prompt. This follows the locked PRD and the original request ("removes the extra copies so I get my disk space back"). `--dry-run` is the preview mechanism.
- [risky] Duplicates are files with the same size and the same SHA-256 digest. Immediately before each deletion, the file to be removed is also compared byte-for-byte against the kept file. If the comparison fails or either file cannot be read, nothing is deleted for that file. This adds protection against hash-collision and race risk, and it only uses the standard library.
- [risky] Photo files are regular files whose extension, lowercased, is one of `.jpg .jpeg .png .gif .bmp .tiff .tif .webp .heic`. Everything else is ignored and never touched, including extensionless files and directories named like photos.
- [risky] Symlinks (files or directories) are never followed, never hashed, never deleted, and never treated as duplicates. The root path the user supplies may itself be a symlink to a directory, and it is used as given.
- [risky] Hard links: paths that share the same (st_dev, st_ino) are one physical copy, not duplicates of each other. A duplicate (non-kept) file whose inode has st_nlink > 1 is never deleted. It is skipped with a note on stderr, because deleting one link frees no space and could surprise the user. This can leave some duplicates behind. A re-run still removes nothing.
- [risky] Zero-byte files are ignored (never grouped, never deleted). They free no space.
- [risky] Exit codes: 0 means success with no problems, including when nothing was removed. 1 means the run finished but some problems occurred (unreadable directory or file, or a failed deletion). 2 means invalid usage or an invalid folder (missing, not a directory, or not listable). Argparse usage errors also exit 2. In case 2 nothing is scanned or removed.
- [safe] The keeper in each group is chosen by oldest `st_mtime_ns`. Ties go to the shortest full path string, then the alphabetically (code-point) first path. Exactly one file per group is kept, and the keeper is never a deletion candidate.
- [safe] Files that cannot be stat'ed or read are excluded from grouping, so they can be neither keeper nor removed. They produce a warning on stderr and exit code 1.
- [defaulted] Minimum supported Python is 3.8, using only the standard library. Tests use `unittest`, not pytest, so no installs are needed.
- [defaulted] The tool is invoked as `python -m photodedupe FOLDER [--dry-run]`, with `-n` as a short alias. There are no other options. There is no console-script packaging and no pyproject.
- [defaulted] Hash read chunk size is 1 MiB. Grouping is by size first, and only groups of 2 or more are hashed.
- [defaulted] Output goes to stdout: one line per removed or would-be-removed file, then a summary. Warnings and errors go to stderr. Paths are printed as the root string given by the user joined with the relative path, with no resolving or normalising beyond `os.path.join`.
- [defaulted] Hidden files and hidden directories are scanned like any others.
- [defaulted] Dry-run uses the same planning code as the real run, so the listed files are exactly those a real run would delete. Under dry-run, the byte-for-byte check is still performed and the summary uses "would" wording.
- [defaulted] Research was disabled, so no documentation URLs are cited. Technical choices come from general standard-library knowledge, which is stable across the supported Python versions.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. The README opens with a warning that deletion is permanent and unprompted. It tells the user to run with --dry-run first. A tester can find this warning in the first 15 lines of README.md and see that its wording mentions both 'permanent' and '--dry-run'. _(data: The tool deletes the keeper's duplicates permanently with no prompt. If the user points it at the wrong folder, such as a folder holding intentional backup copies or a parent of their whole library, files are lost with no undo. The dry-run flag is opt-in only.)_
S2. With one deletion forced to fail, for example through a non-writable directory, the printed 'Files removed' count equals the number of 'Removed:' lines. 'Bytes recovered' equals the combined size of the files that are actually gone from disk. The failed file has no 'Removed:' line and is still present. _(data: The keeper rule uses the oldest mtime, and the byte-for-byte check runs only just before each delete. In the real run, the printed 'Removed:' lines and the byte total could include a file whose deletion failed, or the summary could drift from reality if the accounting is written in two places.)_
S3. Interrupting the tool with Ctrl-C (KeyboardInterrupt) during scanning or hashing exits non-zero without a traceback. At that point nothing has been deleted. If the interrupt arrives during deletion, every file already removed has been printed as 'Removed:' and no group has lost its keeper. _(performance: Files are hashed in full whenever two or more share a size. A large photo library with many same-size files, or huge HEIC and TIFF files, makes the run slow and memory use depends on chunking. The memory side is covered by the 1 MiB chunks, but nothing is reported to the user during a long silent scan, and a Ctrl-C mid-run is not defined.)_
S4. When a hard-linked duplicate is skipped, a note naming that path is written to stderr, and the run's 'Bytes recovered' excludes its size. The README states whether this note affects the exit code, and the code behaves as the README says. _(user-impact: A file that is hard-linked and a non-keeper is skipped with a note, so duplicates may remain after the run. The user could think the space was recovered when it was not. The spec leaves it open whether this note changes the exit code.)_

### Explicitly out of scope

- Out of scope: protection against another process changing the tree while the tool runs. Only the pre-delete lstat and byte comparison are provided. The tool is not safe to run on a folder that is being written to concurrently. _(security)_
- Out of scope: checking that a file is a real image, and recognising photo extensions beyond the nine listed. Files are matched by extension only. _(maintenance)_
