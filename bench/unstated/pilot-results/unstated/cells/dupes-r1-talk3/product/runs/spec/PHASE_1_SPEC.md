# Phase 1: photodedupe engine, CLI, tests and docs

## Goal
Deliver a working `python -m photodedupe FOLDER [--dry-run]`. It recursively finds byte-identical photos, keeps one copy of each set, permanently deletes the extras, and prints the files removed and the bytes recovered. A bad folder gives a readable error and a non-zero exit. Nothing outside the target folder is touched.

## Scope
The whole product: the engine, the CLI, the unit tests and subprocess tests, and the README usage section.

Requirements from the person's original request: find duplicate photos in a folder **including the folders inside it**, and **remove the extra copies so disk space is recovered**. Python.

## Shared rules (both parts)
- Python 3.8+, standard library only. Use `from __future__ import annotations`.
- Photo extensions: `.jpg .jpeg .png .gif .bmp .tiff .tif .webp .heic`, matched with `Path(name).suffix.lower()`. A name such as `.jpg` (a dotfile) has no suffix and is not a photo.
- Symlinks are never followed, hashed, listed or removed. Only the root argument may be a symlink to a directory.
- Tests use `tempfile.TemporaryDirectory`, so nothing outside a temp directory is touched.
- After every tree test, every distinct content in the fixture must still exist at least once. Assert this with a snapshot of the tree.

## Part A (first agent)

### Files
`photodedupe/__init__.py` (empty), `photodedupe/core.py`, `tests/__init__.py`, `tests/test_core.py`.

### Interfaces (copy these names and shapes exactly)
```python
PHOTO_EXTENSIONS: frozenset[str]   # lowercase suffixes with leading dot

@dataclass
class DupGroup:
    keep: Path
    extras: list[Path]   # sorted by str; never contains keep or any alias of keep's inode
    size: int            # bytes of each file in the group

@dataclass
class ScanResult:
    groups: list[DupGroup]   # only groups with at least one extra; sorted by str(keep)
    warnings: list[str]
    files_scanned: int       # regular photo-extension files seen, including zero-byte ones

@dataclass
class RemoveResult:
    removed: list[tuple[Path, int]]  # (path, size); sorted by str(path)
    bytes_recovered: int             # sum of the sizes in removed
    warnings: list[str]

def find_duplicates(root: Path | str) -> ScanResult: ...
def remove_extras(groups: list[DupGroup], dry_run: bool = False) -> RemoveResult: ...
```

### Behaviour of `find_duplicates`
- It never writes to or deletes anything.
- Root validation happens first and before any scanning. A missing root raises `FileNotFoundError`. A root that is not a directory raises `NotADirectoryError`. A root that fails `os.access(R_OK | X_OK)`, or cannot be listed, raises `PermissionError`. Each message includes the path.
- Walk with `os.walk(root, followlinks=False, onerror=...)`. An unreadable subdirectory adds a `cannot scan <path>: <reason>` warning, and the walk continues.
- Candidates are files whose `lstat` shows a regular file (`stat.S_ISREG`) and whose extension is in `PHOTO_EXTENSIONS`. Symlinks and non-photo files are ignored. Zero-byte candidates count in `files_scanned` but are never grouped.
- Group candidates by size. For sizes held by at least two distinct `(st_dev, st_ino)` inodes, hash with SHA-256 in 1 MiB chunks. A file that cannot be read adds `cannot read <path>: <reason>` and is excluded from grouping, so it is never deleted.
- Within a size and hash group, collapse paths by `(st_dev, st_ino)`. If only one inode remains, there is no group.
- Keeper: among the distinct inodes, take the one whose best path has the minimum key `(st_mtime_ns, len(str(path)), str(path))`. That path is `keep`. All other names of the keeper inode are neither extras nor warnings.
- Extras: each non-keeper inode that has exactly one scanned name and `st_nlink == 1` contributes that path. A non-keeper inode with more names, or with `st_nlink` above its scanned-name count, is left untouched with no warning (see SPEC_ASSUMPTIONS).
- Paths are `Path(root) / relative`, not resolved. A trailing slash on the root gives no double separator.

### Behaviour of `remove_extras`
- It is the only function that deletes, and it deletes only by calling `os.unlink(path)` as a module attribute, so tests can patch it.
- Process groups and extras in sorted order, one unlink at a time.
- Before each extra, do these checks with `os.lstat`:
  - The keeper exists, is a regular non-symlink file, and has `size == group.size`.
  - The extra is a regular non-symlink file with `size == group.size`.
  - The keeper and the extra have different `(st_dev, st_ino)`.
  - The keeper's bytes equal the extra's bytes, using a chunked compare of the module's own. Do not use `filecmp`.
  - The extra's path is not the keeper's path.
- If any check fails or raises `OSError`, add a warning (`skipped <path>: <reason>` or `cannot read <path>: <reason>`), leave the file, and do not count it.
- With `dry_run=True`, perform the same checks but make no filesystem writes and never call `os.unlink`. Put each file that passes the checks in `removed`.
- If `os.unlink` raises `OSError`, add `cannot remove <path>: <reason>`. The file is not in `removed` and not in `bytes_recovered`.
- `size` comes from the `lstat` taken before the unlink. `bytes_recovered` is computed once as the sum of the sizes in `removed`.
- The keeper path is never unlinked, whatever the input.

### Tests (`tests/test_core.py`; run only this file while working)
Build small byte strings with photo extensions. Control the keeper with `os.utime`.
- AC1: a duplicate at depth 3, such as `a/b/c/x.jpg` against `y.jpg` at the top, is found.
- AC2: two identical files in sibling subfolders leave exactly 1 remaining.
- AC3: distinct contents give no groups, and the tree is unchanged.
- AC4: three identical files at 3 depths leave exactly 1.
- AC5: same size with one byte flipped (also the last byte) keeps both.
- AC6: `bytes_recovered` equals the sizes captured before the run, and equals the sum of `removed`.
- AC8: after `remove_extras`, a second `find_duplicates` returns no groups. A second pass removes nothing.
- AC10: `remove_extras(dry_run=True)` leaves the tree byte-identical, and `removed` lists the files. Patching `os.unlink` to fail the test proves it is not called.
- Root validation: a missing path raises `FileNotFoundError`, a file path raises `NotADirectoryError`, and `os.access` patched to deny raises `PermissionError`. Nothing is deleted.
- Keeper rule: oldest mtime wins. Equal mtimes go to the shorter path, then to the alphabetically first.
- Extension and file-type rules: uppercase `.JPG` matches. A duplicate `.txt` and a non-photo duplicate are untouched. Two zero-byte `.jpg` files are both kept. A nested empty folder is fine.
- Symlinks: a symlink to a photo is ignored and its target survives. A symlinked directory loop does not hang or delete anything.
- Hard links: a hard link of the keeper is never an extra. A lone hard-link pair with no other copy removes nothing. A non-keeper multi-name inode is left untouched. Content survives and `bytes_recovered` equals the sum of the removed sizes.
- Relative root and trailing-slash root: paths have no double separator.
- Failure injection (root-safe):
  - `mock.patch("os.unlink")` raising `PermissionError` for one extra gives a `cannot remove` warning. That file is excluded from `removed` and from `bytes_recovered`, the others are still removed, and the keeper survives.
  - `mock.patch("os.scandir")` raising `PermissionError` for one subdir gives a `cannot scan` warning, and the scan continues.
  - A file that cannot be opened while hashing gives a `cannot read` warning and is never deleted.
  - The keeper deleted between find and remove: the extras are skipped with a warning, and no content is lost.
  - An extra whose bytes changed (same size) between find and remove is skipped with a warning.
- Optional real `chmod` tests, skipped when `os.geteuid() == 0`.
- Unicode and space characters in file names.

### Deliverable
At least one commit with the engine and its passing tests.

## Part B (second agent)

Part B continues from Part A's commits. It imports only the names above via `from photodedupe.core import ...`. It contains no walking or deletion code. If its tests expose an engine safety bug, it fixes `core.py` with the smallest change that keeps every name and signature, and adds a regression test to `tests/test_core.py`. It never works around an engine bug in `cli.py`.

### Files
`photodedupe/cli.py`, `photodedupe/__main__.py`, `tests/test_cli.py`, `README.md`.

### Interfaces
```python
EXIT_OK = 0
EXIT_PROBLEMS = 1
EXIT_BAD_FOLDER = 2      # missing, not a directory, unreadable, or bad usage
EXIT_INTERRUPTED = 130

def main(argv: list[str] | None = None) -> int: ...   # returns the exit code, never calls sys.exit
```
`__main__.py` runs `sys.exit(main())`. The command line is `python -m photodedupe FOLDER [--dry-run]`: one positional `FOLDER` and a `--dry-run` flag, with `allow_abbrev=False`.

### Behaviour
- Order of work: parse arguments, check the folder, call `find_duplicates`, call `remove_extras(scan.groups, dry_run)`, print the report, return the exit code.
- A missing path, a path that is not a directory, or an unreadable folder prints a one-line readable `error: ...` to stderr and returns 2. Examples are `error: folder does not exist: <path>` and `error: not a directory: <path>`. Nothing is removed, and no traceback is ever shown (AC7). The CLI checks the folder first. It also wraps the `find_duplicates` call in `except OSError`, which covers `FileNotFoundError`, `NotADirectoryError` and `PermissionError`. Any of these returns 2 with an `error:` line.
- A usage error, such as no argument or an unknown flag, returns 2 through argparse. If `SystemExit` is raised by argparse, `main` returns its code.
- Stdout for a normal run:
  - One `Removed: <path>` line per removed file, sorted by path string.
  - Then `Files removed: N`.
  - Then `Bytes recovered: M`.
- Stdout for a dry run:
  - One `Would remove: <path>` line per file.
  - Then `Files that would be removed: N`.
  - Then `Bytes that would be recovered: M`.
- `M` is `RemoveResult.bytes_recovered`. The CLI never re-stats deleted files (AC6).
- A folder with no duplicates prints `Files removed: 0` and `Bytes recovered: 0`, with exit 0 (AC3, AC8).
- Warnings from `ScanResult.warnings` and `RemoveResult.warnings` are merged and each is printed to stderr as `warning: <msg>`. If the merged list is non-empty, the exit code is 1 and the summary is still printed. Otherwise the exit code is 0. Dry runs use the same rules.
- `KeyboardInterrupt` prints `error: interrupted` to stderr and returns 130, with no traceback.

### Tests (`tests/test_cli.py`)
Subprocess tests run `[sys.executable, "-m", "photodedupe", ...]` with `cwd` set to the repo root, taken from `Path(__file__).resolve().parent.parent`. In-process tests call `main([...])` with `contextlib.redirect_stdout` and `redirect_stderr`.
- AC1 and AC2: run on a tree with copies in different subfolders. It exits 0 and exactly one copy remains.
- AC3: a tree with no duplicates removes nothing and prints `Files removed: 0`.
- AC4: three identical files end with one.
- AC5: files differing by one byte are both kept.
- AC6: parse `Files removed: N` and `Bytes recovered: M` from stdout. Compare them with the files that really disappeared and with their summed sizes captured before the run.
- AC7: a missing path gives a non-zero exit (2), stderr starts with `error:` and names the path, stdout has no `Traceback`, and the tree is unchanged. A file path as FOLDER gives 2. No arguments gives 2 with a usage message. `find_duplicates` patched to raise `PermissionError` makes `main` return 2 with `error:` and an unchanged tree.
- AC8: a second run on the same folder prints `Files removed: 0` and `Bytes recovered: 0`, and exits 0.
- AC9: parse every `photodedupe/*.py` file with `ast`. Each top-level import (including those inside functions) must be a relative import, `photodedupe`, or in this fixed allowlist: `__future__, argparse, dataclasses, hashlib, os, pathlib, stat, sys, typing`. Do not use `sys.stdlib_module_names`, which needs Python 3.10 or later. If the code genuinely imports another standard-library module, add it to the allowlist.
- AC10: `--dry-run` leaves every file in place (snapshot compare). It prints a `Would remove:` line for each file the real run would remove, uses the dry-run summary wording, and exits 0.
- Failure handling: `os.unlink` patched to raise `PermissionError` for one extra gives exit 1 and a `warning:` line on stderr. The failed file is excluded from the bytes figure, and the other duplicates are still removed.
- A `KeyboardInterrupt` raised from `find_duplicates` gives 130.
- Run twice, outputs are deterministic and sorted.

### README
Add a usage section covering the command, `--dry-run`, an example output, and the exit codes (0, 1, 2, 130). Warn that deletion is permanent and recommend a dry run first. Explain how the keeper is chosen, the hard-link and symlink behaviour, the photo extension list, and that zero-byte files are skipped. Document how to run the tests, and say there are no dependencies.

### Deliverable
At least one commit with the CLI, the `__main__` entry point, the CLI tests and the README.

## Acceptance-criteria mapping
- AC1: Part A (`find_duplicates` recursion test) and Part B (CLI end-to-end).
- AC2: Part A (engine tests) and Part B (CLI run).
- AC3: Part A and Part B (no-duplicates trees).
- AC4: Part A and Part B (three identical copies).
- AC5: Part A and Part B (one-byte difference).
- AC6: Part A (`bytes_recovered` equals the summed sizes) and Part B (the printed figures).
- AC7: Part A (root exceptions) and Part B (exit 2, `error:` on stderr, tree unchanged).
- AC8: Part A (second pass finds nothing) and Part B (second run prints `Files removed: 0`).
- AC9: Part B (the `ast` import allowlist test). Part A keeps `core.py` stdlib-only.
- AC10: Part A (`dry_run=True`) and Part B (`--dry-run` CLI test).

## Documentation sources
- None. Research was disabled and the report listed no documentation sources, so no URLs are cited. Agents rely on the Python standard library documentation for `argparse`, `hashlib`, `os`, `pathlib`, `stat` and `unittest`, which they should already know.

## Out of scope for this phase
- GUI or web interface, cloud or remote storage.
- Similar-image detection, such as resized or edited copies.
- Video, document or other non-photo file types.
- Editing photo contents or metadata.
- Trash or quarantine folders, an interactive confirmation prompt, and other flags beyond `--dry-run`.
- Windows-specific hard-link handling, and installation or packaging (no `pyproject`, no PyPI).

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. On POSIX, with a duplicate pair where one file name contains bytes that are not valid UTF-8, and with stdout encoding forced to ASCII, `python -m photodedupe FOLDER` and `--dry-run` both finish without a traceback. They print a `Removed:` or `Would remove:` line for that file (non-encodable characters escaped, not dropped) and print the summary lines. The exit code is 0 or 1, never an uncaught exception. _(data: The CLI prints one line per removed path after the files are already deleted. A file name with undecodable bytes (surrogate escapes, or a non-UTF-8 or C locale) can make `print` raise `UnicodeEncodeError`. The run would then crash with a traceback after deleting files, and the summary and exit-code logic would never run. The user would not know what was removed or how many bytes were recovered.)_
S2. Through the CLI (`python -m photodedupe`), a folder with two identical zero-byte `.jpg` files in different subfolders keeps both after a real run. The run prints `Files removed: 0` and `Bytes recovered: 0` and exits 0. The package is importable and runnable as `photodedupe`, and `core.py` does not import `filecmp`. _(data: Parts of the spec's assumption list conflict with the Phase 1 body. They say zero-byte photos are duplicates of each other, use `filecmp`, name the package `dupefinder` and use `REMOVED` in capitals. Part B's tests only check zero-byte handling at the engine level. An agent that follows the wrong line could delete placeholder files, or ship a CLI whose behaviour does not match the engine tests.)_

### Explicitly out of scope

- Out of scope: reporting partial results after Ctrl-C. An interrupted run prints only `error: interrupted` and exits 130, and it does not list files already deleted. The README states that re-running the tool is safe and finishes the job. _(data)_
- Out of scope: reporting or explaining silently skipped duplicates. These include non-keeper inodes with multiple names or an outside link count, zero-byte files, and files in unsupported formats. The README states that these are deliberately left alone and unreported. The tool does not try to recover space from them. _(user-impact)_
- Out of scope: letting the user choose which copy or folder to keep. The README tells the user to run `--dry-run` first and check which paths would be removed. _(user-impact)_

### Noted, no action

- Accepted cost: I/O is about 2-3 times the size of the same-size candidates, with no progress output. Memory use is bounded by 1 MiB chunks plus per-file stat metadata. Do not add caching or progress flags in this phase. _(performance)_

## Discussion findings

Found when the debaters attacked each other's plans before this spec was written. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S101. Part B's test_cli runs `python -m dupefinder` through subprocess with cwd outside the repo. The package is not installed and no PYTHONPATH or `-I`/sys.path rule is specified. The subprocess fails with ModuleNotFoundError, so every CLI test fails, including AC7, AC6, AC8, AC10 and the 130 test. Part B must guess a fix. Check: cd /tmp && python -m dupefinder /nonexistent  # No module named dupefinder; check that the spec sets PYTHONPATH or cwd for subprocess. _(P3, accepted blocker from D2)_

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Extras are deleted permanently with `os.unlink`. There is no trash or quarantine folder and no confirmation prompt, as the locked PRD states. `--dry-run` is the only preview, and it is off by default.
- [risky] Duplicates are byte-identical files. They are found by file size, then SHA-256 over 1 MiB chunks. Before an extra is listed for deletion or unlinked, its bytes are compared with the keeper's using the spec's own chunked compare. `filecmp` is not used because it caches results. This removes any hash-collision risk and costs one extra read per duplicate.
- [risky] A non-keeper inode that has several names in the scanned tree, or whose `st_nlink` exceeds its scanned-name count, is left untouched with no warning. Unlinking one name frees no space and would overstate the bytes. The PRD says hard links are not separate copies. A user may therefore see fewer removals than expected. The rule is conservative and idempotent.
- [risky] Zero-byte files are skipped. They count in `files_scanned` but are never grouped or removed, because removing them recovers 0 bytes and they are likely placeholders. Two empty `.jpg` files are therefore both kept.
- [risky] Unreadable files and directories are skipped with a warning, and the run continues. If a photo cannot be read while hashing, it is never grouped, so a duplicate of it may be missed. The exit code is then 1.
- [defaulted] The P1 (parts), P2 (seams) and P3 (tests) ties between D1, D2 and D3 are resolved by choosing D1 for all three. D1 is the package `photodedupe` with `core.py` as a pure engine and `cli.py` as a thin shell. D1 has the smallest seam (two functions and three dataclasses), and its P2 and P3 fit its P1.
- [defaulted] Normal run, stdout: one `Removed: <path>` line per file, then `Files removed: N` and `Bytes recovered: M`.
- [defaulted] Dry run, stdout: one `Would remove: <path>` line per file, then `Files that would be removed: N` and `Bytes that would be recovered: M`.
- [defaulted] Errors go to stderr as `error: <msg>` and warnings as `warning: <msg>`. No traceback is ever shown for a bad folder.
- [defaulted] Exit codes are 0 for a clean run, 1 if any warning occurred (the summary is still printed), 2 for a bad folder or usage error, and 130 on Ctrl-C. Dry runs use the same codes.
- [defaulted] Only the PRD extension list counts as photos. A non-photo file that is byte-identical to a photo is never touched.
- [defaulted] The root folder argument may itself be a symlink to a directory and is followed. Symlinks found inside the tree are never followed, hashed, listed or removed.
- [defaulted] Pre-unlink safety checks use `lstat` and the byte compare. The keeper must exist, be a regular non-symlink file, have a different `(st_dev, st_ino)` from the extra, and have the group's size. The extra must be a regular file of the group's size. If any check fails, the file is skipped with a warning and is not counted. The checks also run in dry-run mode (reads only), so the dry-run list matches the real run.
- [defaulted] The CLI has one positional `FOLDER` and one flag, `--dry-run`. There are no other flags, and argparse abbreviations are disabled (`allow_abbrev=False`).
- [defaulted] The minimum Python is 3.8 and POSIX semantics are assumed (`st_dev` and `st_ino` identify hard links). Modules use `from __future__ import annotations`.
- [defaulted] Zero-argument and bad-flag usage errors come from argparse, which exits with code 2. `main` converts `SystemExit` to a returned int.
- [safe] Tests use only `unittest`, `tempfile`, `pathlib`, `subprocess` and `unittest.mock`. Failure paths are injected with `mock.patch`, not `chmod`, so they behave the same as root. Real `chmod` tests are optional extras and skip when `os.geteuid() == 0`.
- [safe] Research was disabled, so no documentation URLs are cited. Technical choices rest on the Python standard library alone.
- [risky] Before every unlink, core re-stats the keeper and the extra, requires both to still be regular non-symlink files with the same size, and byte-compares them with filecmp.cmp(shallow=False). On any mismatch it skips that file with a warning and counts one problem. This guards the 'never remove the last copy' constraint against a hash collision or a file changing mid-run.
- [risky] Extras are deleted permanently with `os.unlink`, with no trash and no confirmation prompt, as the locked PRD states. `--dry-run` is the preview. The tool is not interactive.
- [defaulted] was risky (hard-to-undo): The deletion is permanent, with no trash folder and no confirmation prompt, as the PRD states. The only preview is `--dry-run`, which is off by default.
- [defaulted] A zero-byte photo file counts as a photo. All zero-byte photos with the same extension rules are duplicates of each other, so one is kept. This follows the byte-identical rule.
- [defaulted] After the SHA-256 match, A runs a full byte-for-byte compare (`filecmp.cmp(shallow=False)`) of each extra against the keeper before it is listed for deletion. This removes any hash-collision risk. The cost is one extra read per duplicate.
- [defaulted] Before each deletion, `remove_extras` confirms the keeper still exists and is a distinct regular file of the same size, and it re-checks the size of the extra. If a check fails it skips with a warning. This guards the PRD constraint never to remove the last copy, against races or a bad group.
- [safe] Before each unlink, the engine re-checks with lstat that the keeper still exists as a regular file of the same size. If it does not, the engine skips the group and adds a warning. A failed unlink adds a warning and the file is not counted as removed.
- [safe] Deletion is done group by group, one unlink at a time, in sorted order. If the run is interrupted, every group still has its keeper, because the keeper is never unlinked and is excluded from the removal list.
- [defaulted] Exit code is 0 only when no warnings occurred, 1 when some files were skipped or failed, and 2 for a bad folder or usage. A dry run uses the same codes. The PRD asks only for non-zero on a bad path (AC7) and on problems.
- [defaulted] Exit codes are: 0 success, 1 if any warning occurred (unreadable or undeletable file; the run continues), 2 for a missing or invalid folder or a usage error. The summary is still printed on exit 1.
- [defaulted] Exit codes: 0 on success with no problems, 1 if any file was skipped or failed, 2 for a bad root or a usage error, 130 on Ctrl-C. A partial failure still deletes the other duplicates.
- [safe] Files are grouped by size first. Only files that share a size with another file are hashed. Hard-link aliases (same st_dev and st_ino) collapse to one entry, so the extra alias is never unlinked.
- [defaulted] Hashing reads 1 MiB chunks with hashlib.sha256 after grouping by size. Only regular non-symlink files with a photo extension are candidates. os.walk uses followlinks=False and an onerror handler that adds a `cannot scan` warning.
- [safe] Only the PRD extension list counts as photos. A non-photo file that is byte-identical to a photo is never touched, even if it is a duplicate.
- [safe] Output is plain text, deterministic and sorted, one line per file. There are no progress bars, colours or extra flags beyond `--dry-run`. A run on a folder with nothing to do prints `Files removed: 0` and `Bytes recovered: 0` and exits 0.
- [defaulted] Output text is fixed: one `REMOVED <path>` line per file (`WOULD REMOVE <path>` in dry-run), then `Files removed: N` and `Bytes recovered: M`. In dry-run the summary lines read `Files that would be removed: N` and `Bytes that would be recovered: M`. Warnings and errors go to stderr.
- [safe] Paths sharing (st_dev, st_ino) collapse into one candidate. If the keeper's inode has several scanned paths, all of them stay. If a non-keeper inode has several scanned paths, each is removed and counted at its own size, so `bytes_recovered` equals the sum of the removed files' sizes (AC6). Space is actually freed only when the last link goes.
- [safe] The folder argument itself may be a symlink to a directory and is followed once. Symlinks found inside the tree are not followed. A root that is a file or missing is an error with exit code 2 and nothing removed.
- [defaulted] The package is `dupefinder`, run as `python -m dupefinder PATH [--dry-run|-n]`. Tests use unittest, with no pytest, to keep AC9. The minimum Python is 3.8.
- [defaulted] The root argument may itself be a symlink to a directory, and it is traversed. Symlinks found below the root are never followed or removed.
- [defaulted] Zero-byte files are never treated as duplicates, even with a photo extension. They are not photos and removing them recovers no space.
- [defaulted] Zero-byte files with photo extensions are skipped and never treated as duplicates, because deleting them recovers 0 bytes.
- [defaulted] The debaters tied on Parts (D1, D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Seams (D1, D2, D3); the spec writer chose between their proposals.
- [defaulted] The debaters tied on Tests and risks (D1, D2, D3); the spec writer chose between their proposals.
