# Phase 1: the complete duplicate-photo remover

## Goal
Deliver `python -m photodedupe FOLDER [-n|--dry-run]`. It scans FOLDER and all its subfolders for photos, finds byte-identical copies, keeps one per set, deletes the rest (or only lists them with `--dry-run`), and prints the files removed and bytes recovered. It is Python 3.9+ standard library only. It must never remove the last remaining copy of any photo.

## Scope
Everything in the locked PRD's "In scope" list. Behaviour that applies to both parts:

- **Photo extensions** (final suffix, case-insensitive): `jpg jpeg png gif bmp tiff tif webp heic`. Other files are ignored.
- **Regular files only.** Symlinks (to files or to directories) are neither followed, hashed nor deleted. The root argument may itself be a symlink to a directory.
- **Detection**: group by size, then full-file SHA-256 (1 MiB chunks), then collapse by `(st_dev, st_ino)`. A group needs at least two identities to have extras.
- **Keeper**: oldest `st_mtime_ns`. Ties go to the shortest path string, then the alphabetically first path string. A hard-link set is ranked by its best path using the same tie-break. Extras are all in-tree paths of every non-keeper identity.
- **Verification before each deletion**: see the Remover section. The tool deletes nothing in a case where any check fails.
- **Output (stdout)**: `Removed: <path>` is printed as each file is deleted. Normal-run summary lines, exactly:
  ```
  Files removed: <N>
  Bytes recovered: <B>
  ```
  In dry-run mode each extra is printed as `Would remove: <path>`. The summary is `Dry run: no files were removed.`, then `Files that would be removed: <N>`, then `Bytes that would be recovered: <B>`.
- **Warnings and errors**: stderr, with the prefix `warning:` or `error:`.
- **Exit codes**: 0 means success with no problems. 1 means the run finished with problems. 2 means an invalid folder or usage. 130 means interrupted.

## Shared interfaces
Names and shapes are a contract between Part A and Part B and must not be renamed.

```python
# scanner.py
@dataclass(frozen=True)
class PhotoFile:
    path: str        # root as supplied joined with the relative path
    size: int        # st_size from lstat
    mtime_ns: int
    dev: int
    ino: int

PHOTO_EXTENSIONS: frozenset[str]   # lowercase, no dot
def scan(root: str, on_problem: Callable[[str], None]) -> list[PhotoFile]: ...

# hashing.py
CHUNK_SIZE: int  # 1 << 20
def hash_file(path: str, chunk_size: int = CHUNK_SIZE) -> str: ...        # sha256 hexdigest; raises OSError
def files_identical(a: str, b: str, chunk_size: int = CHUNK_SIZE) -> bool: ...  # byte compare; raises OSError

# planner.py
@dataclass(frozen=True)
class DuplicateGroup:
    keeper: PhotoFile
    extras: tuple[PhotoFile, ...]   # never contains the keeper identity
def plan(files: Sequence[PhotoFile], on_problem: Callable[[str], None]) -> list[DuplicateGroup]: ...
# Groups are ordered by keeper path. Extras are ordered by path.

# remover.py
@dataclass
class RemovalResult:
    files_removed: int
    bytes_recovered: int
    removed: list[PhotoFile]
    problems: int
def remove_extras(groups: Sequence[DuplicateGroup], dry_run: bool,
                  on_item: Callable[[PhotoFile], None],
                  on_problem: Callable[[str], None]) -> RemovalResult: ...
# on_item is called per file removed, or per file that would be removed in dry-run.

# cli.py
def main(argv: Optional[Sequence[str]] = None) -> int: ...
```

---

## Part A (first agent)
Part A builds the core engine and a minimal working CLI. It must end with at least one commit.

### Files
`photodedupe/__init__.py`, `__main__.py`, `scanner.py`, `hashing.py`, `planner.py`, `remover.py`, `cli.py` (happy path only). Tests: `tests/helpers.py`, `test_scanner.py`, `test_hashing.py`, `test_planner.py`, `test_remover.py`, and a small `test_cli.py` for the happy path.

### Behaviour

**Scanner**
- Walk the whole tree depth-first without following symlinks.
- Use `lstat`, and include only entries that are regular files with a photo extension.
- Skip symlinks and symlinked directories entirely.
- Photos in the root folder itself are included.
- On an `OSError` for a directory or entry, call `on_problem` with a message containing the path, then continue.
- Result order must not matter for correctness. Sort it by path for determinism.

**Hashing**
- `hash_file` streams in chunks. `files_identical` compares chunk by chunk and returns False immediately on a size or content difference.

**Planner**
- Bucket by `size`. Skip buckets with a single file. Hash the rest.
- If hashing a file raises `OSError`, call `on_problem` and leave that file out of the plan.
- Within each `(size, digest)` bucket, collapse files by `(dev, ino)`. If `ino == 0`, each path is its own identity.
- Rank identities by `(mtime_ns, len(best_path), best_path)`. The best path of an identity is its path with the smallest `(len, str)`. The lowest-ranked identity is the keeper. The keeper's `PhotoFile` is its best path.
- Extras are every path of the other identities.
- A bucket with only one identity yields no group.

**Remover**
- In dry-run mode, call `on_item` for each extra, count it, add its size, and do not touch the filesystem. No deletions happen in dry-run mode.
- In real mode, process each group as follows.
  1. Re-`lstat` the keeper. It must be a regular file, not a symlink, with the same `(dev, ino)` and size. Otherwise warn, skip the whole group and count a problem.
  2. For each extra, re-`lstat`. `(dev, ino, size, mtime_ns)` must match the scan, and the file must not be a symlink. Then `files_identical(keeper.path, extra.path)` must be True.
  3. Only then unlink it. On any failed check or `OSError`, warn, count a problem, and move on. Do not count it as removed.
  4. On success, call `on_item` and add the lstat size to the total.
- `bytes_recovered` is exactly the sum of `size` over `removed`.
- The keeper and its hard links are never passed to unlink.

**Minimal CLI**
- `folder` positional argument and `-n/--dry-run`.
- Run scan, plan, remove, and print the lines specified in Scope.
- Return 0. Full error handling is Part B.

### Tests (Part A)
Run `python -m unittest tests.test_scanner tests.test_hashing tests.test_planner tests.test_remover tests.test_cli`.
- Scanner:
  - Finds photos in the root and in nested subfolders (AC1).
  - Matches extensions case-insensitively (`.JPG`, `.Tif`).
  - Ignores `.txt`, extensionless files, and `.mp4`.
  - Reports a problem for an unreadable directory, simulated with `unittest.mock` raising `PermissionError`, because tests may run as root.
- Hashing:
  - Equal content gives equal digests.
  - Content differing by one byte gives different digests and `files_identical` False (AC5).
  - Multi-chunk files work, using a small `chunk_size`.
- Planner:
  - Two identical files in different subfolders give one group with one extra (AC2).
  - Three identical files give one group with two extras (AC4).
  - No duplicates gives an empty plan (AC3).
  - Same size but different content gives no group (AC5).
  - Keeper selection: oldest mtime wins. A tie on mtime goes to the shorter path. A tie on both goes to the alphabetically first path.
  - Two paths hard-linked to one inode give no group.
- Remover:
  - Real run leaves exactly one file per group on disk (AC2, AC4).
  - Dry-run leaves the tree byte-for-byte unchanged and still calls `on_item` (AC10).
  - `bytes_recovered` equals the combined size of the removed files (AC6).
  - Keeper changed between scan and removal: nothing is deleted and a problem is counted.
  - Candidate modified between scan and removal: it is not deleted.
  - Invariant test: for randomized small trees, at least one copy of every distinct content always remains.
- CLI happy path, in-process with captured stdout:
  - A tree with duplicates prints the `Files removed:` and `Bytes recovered:` lines with the right numbers (AC1, AC6).
  - Dry-run prints `Would remove:` lines (AC10).

---

## Part B (second agent)
Part B continues from Part A's commits. It adds validation, error handling, edge-case and end-to-end tests, and docs. It must end with at least one commit.

### Files
`photodedupe/cli.py` (hardening), fixes to other modules as tests reveal, `tests/test_cli.py` (extended), `tests/test_edge_cases.py`, `tests/test_e2e.py`, `tests/test_stdlib_only.py`, `README.md`.

### Behaviour

**Folder validation (AC7)**
- If the path does not exist, print `error: folder does not exist: <path>` to stderr, exit 2, and delete nothing.
- If the path is not a directory, print `error: not a directory: <path>`, exit 2, and delete nothing.
- If the path is a directory that cannot be read, print an `error:` line, exit 2, and delete nothing.
- Validation happens before any scanning, hashing or deletion.
- Argparse usage errors (missing folder argument, unknown flags) exit 2.

**Exit codes and problems**
- `main` collects problems from the scan, plan and remove stages. Each problem is printed to stderr as `warning: <message>`.
- The summary is always printed. The exit code is 1 if any problem occurred, otherwise 0.
- A run with no duplicates prints `Files removed: 0` and `Bytes recovered: 0` and exits 0 (AC3, AC8).
- Catch `KeyboardInterrupt`. Print `error: interrupted` to stderr and exit 130. Files already deleted stay deleted, and each one was already reported by its `Removed:` line.

**Output encoding**
- Reconfigure stdout and stderr to `errors="backslashreplace"` so filenames with undecodable bytes never crash the tool.

**Idempotence (AC8)**
- A second run on the same folder removes nothing and prints `Files removed: 0`. This must also hold when hard-linked paths existed in the first run, which is why all in-tree paths of a removed identity are removed.

**README.md** covers:
- What the tool does and the permanent-delete warning.
- Usage examples: `python -m photodedupe ~/Pictures --dry-run`, then the same without the flag.
- Recognised extensions.
- How the kept copy is chosen.
- Symlink and hard-link behaviour.
- Output format and exit codes.
- Running tests with `python -m unittest discover -s tests -t .`.
- The Python 3.9+ and standard-library-only requirement.

### Tests (Part B)
Run only the files you changed plus their dependants, for example `python -m unittest tests.test_cli tests.test_edge_cases tests.test_e2e tests.test_stdlib_only`.
- **CLI, in-process**:
  - A nonexistent path returns 2, with a readable stderr message and an empty stdout (AC7).
  - A parent tree snapshot is unchanged after the failed run.
  - A path that is a file returns 2.
  - A missing argument returns 2.
  - Problems produce `warning:` lines, a printed summary, and exit 1. Simulate them with `mock` raising `PermissionError` on open and on `os.unlink`; do not rely on chmod because tests may run as root.
  - A failed deletion is not counted in `Files removed`.
- **Edge cases**:
  - Symlinked file duplicates of a real photo are untouched and never listed.
  - A symlinked directory is not descended into.
  - A symlink loop does not hang.
  - Two hard links to one inode are both kept.
  - A hard-link pair of a non-keeper identity: both paths are removed and the keeper stays.
  - A second run after that case reports zero removed.
  - A `.jpg` and a `.txt` with identical bytes: the `.txt` is untouched.
  - Mixed-case extensions are treated as duplicates of each other.
  - Photos differing by one byte, same size, are both kept (AC5).
  - Empty photo files, identical, leave one behind.
  - Filenames with spaces and unicode.
  - Files nested several levels deep.
  - Hidden directories are scanned.
  - Same-mtime tie-break is deterministic across runs.
- **End-to-end (subprocess, `python -m photodedupe`)**:
  - Build a tree of ten or more photos with a mix of duplicate pairs, a triple, near-misses and unique files. Check the survivors, the printed numbers, `bytes recovered` equal to the byte sum of the deleted files, and exit 0 (AC1, AC2, AC4, AC6).
  - Dry-run on the same tree changes nothing and lists the expected paths (AC10).
  - A second real run removes nothing and exits 0 (AC8).
  - A tree with no duplicates removes nothing (AC3).
  - A missing path gives non-zero exit and a stderr message (AC7).
- **Stdlib only (AC9)**:
  - Statically parse every `.py` file under `photodedupe/` with `ast`.
  - Assert every imported top-level module is in an explicit allowlist: `__future__, argparse, collections, dataclasses, errno, hashlib, os, stat, sys, typing`. Relative imports of `photodedupe` modules are allowed.
  - Assert the file `requirements.txt` does not exist.

---

## Acceptance-criteria mapping
- AC1: scanner and CLI, covered by A (scanner tests, CLI happy path) and B (e2e).
- AC2: planner, remover and e2e leave exactly one of two identical photos.
- AC3: no duplicates means an empty plan, nothing removed, exit 0.
- AC4: a triple of identical photos leaves exactly one.
- AC5: size-then-hash-then-byte-compare means a one-byte difference is never a duplicate.
- AC6: summary lines, with bytes equal to the sum of the removed sizes.
- AC7: Part B folder validation, exit 2, nothing removed.
- AC8: idempotence, including the hard-link case, tested in Part B.
- AC9: stdlib-only import test and a no-install README.
- AC10: dry-run lists `Would remove:` lines and changes nothing.

## Documentation sources
- None were supplied, because research was disabled. Agents rely on the Python standard library behaviour of `argparse`, `hashlib`, `os`, `stat`, `dataclasses` and `unittest`, which they can check locally with `python -m pydoc`. Do not invent or fetch URLs.

## Out of scope for this phase
- Any graphical or web interface.
- Cloud or remote libraries.
- Similar, resized or edited image detection (perceptual hashing).
- Video, documents or other non-photo types.
- Editing photo contents or metadata.
- Trash or quarantine folders, interactive confirmation prompts, and `--ask` flags.
- JSON output, config files, multiple folder arguments, include or exclude patterns, parallel hashing, packaging or installation.
- Further phases. This project has only Phase 1.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Duplicates are exact byte-for-byte copies. Detection groups files by size, then by full-file SHA-256, and a final chunked byte-for-byte comparison against the kept file must pass before any file is deleted. The hash alone is never enough to delete.
- [risky] Photo files are matched by the final extension, case-insensitively: jpg, jpeg, png, gif, bmp, tiff, tif, webp, heic. Everything else is ignored and never touched, whatever its content.
- [risky] Extra copies are permanently deleted with no trash or quarantine, and the tool never asks for confirmation. Preview is done with `--dry-run`. Both come from the locked PRD.
- [risky] Safety invariants: the kept file is never in the removal list. Just before each deletion the tool re-checks the kept file (still a regular file, same device and inode, same size) and the candidate (same device, inode, size and mtime as at scan time, and byte-identical to the kept file). If any check fails, the tool deletes nothing in that case, warns, and counts a problem.
- [risky] A hard-link set (same device and inode) counts as one copy. If every photo in a size/hash group shares one inode, nothing is removed. If a non-kept inode has several paths inside the scanned tree, all of those paths are removed. Otherwise a second run would find one of them and break AC8. Links to the kept inode are never removed.
- [risky] `bytes recovered` is the sum of `st_size` over every path actually removed, which matches AC6 literally. When a removed inode had several in-tree paths, or links outside the tree, this can be more than the space the filesystem really frees.
- [risky] Symlinks are never followed and never treated as photos. This covers symlinked files and symlinked directories inside the tree, and they are never deleted. The root folder argument may itself be a symlink to a directory, and it is accepted.
- [risky] Unreadable directories or files, and failed deletions, produce a `warning:` line on stderr. The tool continues, still prints the summary, and exits 1. A failed deletion is not counted as removed.
- [risky] Zero-byte files with a photo extension are treated like any other file. Byte-identical empty photo files are duplicates, one is kept, and they add 0 bytes to the total.
- [safe] The kept copy in each group is the one with the oldest `st_mtime_ns`. Ties go to the shortest path string, then the alphabetically first path string. Paths are compared as built from the user-supplied root. For a hard-link set, its best path is used for ranking.
- [defaulted] Exit codes: 0 means success with no problems, including "nothing to remove". 1 means the run finished but some problems occurred. 2 means an invalid folder or invalid usage; argparse already uses 2 for usage errors. 130 means interrupted.
- [defaulted] Invocation is `python -m photodedupe FOLDER [-n|--dry-run]`, run from the repo root. There is no packaging or install step, so no extra installs are needed.
- [defaulted] Minimum Python is 3.9, and only the standard library is used. Tests use `unittest`, so pytest is not needed.
- [defaulted] Hidden files and folders are scanned. Only one folder argument is accepted.
- [defaulted] Hashing reads in 1 MiB chunks. Files with a unique size are never hashed.
- [defaulted] Output goes to stdout (`Removed:`, `Would remove:` and summary lines). Warnings and errors go to stderr. stdout and stderr use `backslashreplace` so odd filenames cannot crash printing.
- [defaulted] Windows is best effort. POSIX is the tested platform. If `st_ino` is 0, each path is treated as its own identity.
- [defaulted] The research report is empty because research was disabled. No documentation URLs were supplied, so none are cited. Technical choices rely only on standard-library behaviour the agents can check locally.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. README.md contains a section, placed before the usage examples, that states deletion is permanent with no trash and recommends running with --dry-run first. A test reads README.md and asserts it contains the words 'permanent' and '--dry-run'. _(data: Deletion is permanent and immediate with no prompt. The spec re-checks before each unlink, but a real run on a wrong folder, such as a home directory, deletes photos with no undo. The README warning is the only guard, and the spec does not require the warning to be visible at run time.)_
S2. A test runs the tool with the same folder given as a relative path and as an absolute path, on identical copies of a tree where the duplicates have equal mtime and the same relative layout. In both runs the same relative paths survive. _(data: Group order and keeper choice use path strings built from the supplied root. The same tree passed as 'photos' versus '/abs/photos' can rank paths differently when lengths tie or differ. A user who dry-runs with one spelling and runs for real with another may lose a different copy than the one previewed.)_
S3. README.md states that 'Bytes recovered' is the sum of the sizes of the removed paths and can exceed real freed space when removed files had other hard links. A test that removes a hard-linked non-keeper pair asserts the reported bytes equal the sum of both paths' sizes. _(user-impact: The bytes figure is the sum of st_size over removed paths. When a removed identity has several in-tree hard links, or links outside the tree, it can exceed the space the filesystem really frees. A user who wants disk space back could be misled by the figure.)_
S4. Paths printed in Removed:, Would remove:, and warning: lines have ASCII control characters (code below 0x20 and 0x7f) replaced with backslash escapes. A test with a file name containing a newline and an ESC byte checks that the output has no raw newline or ESC inside the path and that exactly one line is printed for that file. _(security: Filenames are printed to a terminal. Names with control characters or escape sequences are printed as-is, because backslashreplace only handles undecodable bytes. A crafted filename could inject terminal escape sequences into the output.)_

### Explicitly out of scope

- Out of scope: progress output, parallel hashing, and caching of hashes between runs. Expect a full read of every same-size photo, plus a second read of each duplicate before it is deleted. This is documented in README.md. _(performance)_

### Noted, no action

- Identity collapse by (dev, ino) already protects aliased paths. No extra criterion needed. _(data)_
- The byte compare against the current keeper makes a keeper edit safe. No extra criterion needed. _(data)_
- The allowlist is intentionally strict. Adding a module means editing the test on purpose. _(maintenance)_
