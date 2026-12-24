# Phase 1 spec: photodedupe (complete tool)

## Goal
Deliver a standard-library-only Python CLI. It recursively finds exact duplicate photos under a folder, keeps one copy per set, permanently deletes the others and prints the files removed and the bytes recovered. `--dry-run` lists what would be removed and changes nothing.

## Scope
Everything in the locked PRD's "In scope": the CLI, recursive scan, exact detection, keeper selection, deletion, reporting and clear errors for a bad folder.

## Shared interfaces (both parts must honour these)
```python
PHOTO_EXTENSIONS = frozenset({".jpg", ".jpeg", ".png", ".gif", ".bmp",
                              ".tiff", ".tif", ".webp", ".heic"})
CHUNK_SIZE = 1024 * 1024

@dataclass(frozen=True)
class FileInfo:
    path: str          # absolute, normalised, not symlink-resolved
    size: int          # st_size from lstat
    mtime_ns: int
    dev: int
    ino: int
    nlink: int         # st_nlink at scan time

class Problems:        # each warn() call == one problem
    count: int
    def __init__(self, err) -> None: ...
    def warn(self, msg: str) -> None: ...   # writes "warning: <msg>" + newline to err, flushes, count += 1

@dataclass
class DupGroup:
    keeper: FileInfo
    extras: list       # list[FileInfo]; every in-tree path of every non-keeper inode

@dataclass
class RunResult:
    removed: list              # list[(FileInfo extra, FileInfo keeper)]; successes (would-remove in dry run)
    bytes_recovered: int       # sum of extra.size over `removed`
    hardlink_paths: int        # how many entries in `removed` have extra.nlink > 1
    problems: int              # Problems.count
    interrupted: bool

def display_path(path: str, encoding: str = "utf-8") -> str: ...
def human_size(n: int) -> str: ...
def scan(root: str, problems: Problems) -> list: ...                  # list[FileInfo]
def find_groups(files: list, problems: Problems) -> list: ...         # list[DupGroup]
def choose_keeper(infos: list) -> FileInfo: ...
def files_identical(a: str, b: str) -> bool: ...                      # byte-for-byte, chunked
def run(root: str, dry_run: bool, out, err) -> RunResult: ...
def write_summary(result: RunResult, dry_run: bool, out) -> None: ...
def main(argv=None) -> int: ...
```
Exact helper names may differ slightly, but the tests import what the module exports, and the behaviours below are mandatory.

### Output format
Literal stdout lines are shown in the blocks below. Text after `#` on a line in a block is commentary and is NOT printed.

Real run, in this order. Each `removed:` line is written and flushed immediately after its successful unlink. All other lines are written by `write_summary` after `run` returns.
```
removed: <path>  (duplicate of <keeper path>)
Interrupted: stopped early                     # only if interrupted
Note: <M> removed paths are hard links, so the space actually freed may be less than the bytes listed   # only if M > 0
Skipped: <K> problems (see warnings on stderr) # only if K > 0
Summary: <N> files removed, <B> bytes recovered (<human size>)
```
Dry run:
```
would remove: <path>  (duplicate of <keeper path>)
Interrupted: stopped early                     # only if interrupted
Note: <M> paths to remove are hard links, so the space actually freed may be less than the bytes listed   # only if M > 0
Skipped: <K> problems (see warnings on stderr) # only if K > 0
Dry run summary: <N> files would be removed, <B> bytes would be recovered (<human size>)
```
- `B` is a plain integer with no separators and equals the exact sum of `size` of the files listed as removed (AC6). `M` is `RunResult.hardlink_paths`. `K` is `RunResult.problems`.
- `human_size`: `"<n> B"` for n < 1024. Otherwise `"%.1f"` of n divided by 1024**k, using the largest unit of KiB, MiB, GiB, TiB with value ≥ 1. Examples: 0 → `0 B`, 1023 → `1023 B`, 1024 → `1.0 KiB`, 1536 → `1.5 KiB`, 1048576 → `1.0 MiB`.
- A run with nothing to remove prints `Summary: 0 files removed, 0 bytes recovered (0 B)` and exits 0.
- An interrupted run exits 130, and the summary reflects only what was actually done.

### Errors (stderr, exit 2, nothing scanned or deleted — AC7)
```
error: path does not exist: <path>
error: not a directory: <path>
error: cannot read directory: <path>: <reason>
```
argparse usage errors also exit 2.

### display_path
Returns the path with every offending character replaced by a Python-style backslash escape (`\n`, `\t`, `\xNN`, `\uNNNN`, `\UNNNNNNNN`). Offending characters are:
- lone surrogates (U+D800–U+DFFF, which `surrogateescape` produces for undecodable bytes);
- characters not encodable in `encoding`;
- (added by Part B) any character for which `str.isprintable()` is false, including `\n`, `\r`, `\t`, `\x1b` and `\x7f`.

The result never contains a newline. Callers pass the destination stream's encoding, defaulting to UTF-8. Ordinary printable text such as spaces and Unicode letters is unchanged.

## Part A (first agent)

### Files
`photodedupe.py`, `tests/__init__.py`, `tests/helpers.py`, `tests/test_core.py`.

### Behaviour to implement
1. **CLI (`main`)**
   - Parse one required positional `folder` and optional `--dry-run` / `-n`. `--help` documents both.
   - Apply `expanduser` and `abspath`.
   - Validate the path as under Errors and return 2 without scanning.
   - Call `run(root, dry_run, sys.stdout, sys.stderr)`, then `write_summary`. Return 0, or 1 if `result.problems > 0`, or 130 if `result.interrupted`.
   - Provide `if __name__ == "__main__"` so both `python photodedupe.py` and `python -m photodedupe` work.
2. **`scan`**
   - Walk iteratively with `os.scandir`, or `os.walk(followlinks=False)` with an error callback.
   - An unreadable directory gives one warning and is skipped, and the walk continues. A failed `lstat` of a file gives one warning, and the file is skipped.
   - Include hidden entries. Never descend into or return symlinks, including symlinks to directories.
   - Return only regular files (`stat.S_ISREG` on `lstat`) with `size > 0` and an extension in `PHOTO_EXTENSIONS`. The extension is the final suffix from `os.path.splitext`, lowercased.
   - Never open any file.
3. **`find_groups`**
   - Collapse paths with the same `(dev, ino)` into one inode entry. The representative path is the one `choose_keeper` prefers, and all scanned paths of the inode are retained. Skip collapsing when `ino == 0`.
   - Bucket inode entries by size. Only buckets with two or more inodes are read. Hash with SHA-256 in `CHUNK_SIZE` reads through `open(path, "rb")`.
   - A file that fails to read gets one warning and is excluded.
   - Within a size bucket, group by digest. Groups with two or more inodes are duplicate groups.
   - The keeper is chosen with `choose_keeper` over the inodes' representatives. `extras` holds every scanned path of every non-keeper inode. Other links to the keeper's inode are NOT in `extras`.
   - Return groups sorted by keeper path, with extras sorted by path.
4. **`choose_keeper`**: smallest `mtime_ns`, then shortest `len(path)`, then lexicographically smallest `path`. It is deterministic and independent of walk order.
5. **`run` — deletion**
   - Process groups, and extras within a group, one at a time. Inside `run`, wrap the scan, grouping and execution in a `try` that catches `KeyboardInterrupt`. On interrupt, stop, set `interrupted=True` and return the partial `RunResult`. Everything removed so far is already recorded and printed.
   - Before the first deletion of a group, `lstat` the keeper. It must be a regular non-symlink file with the recorded `(dev, ino)` and size. If not, issue ONE warning for the group, skip the rest of the group and continue. The keeper is not re-hashed.
   - For each extra, in order:
     1. `lstat` the extra. It must be a regular non-symlink file with its recorded size and `(dev, ino)`, and not the keeper's inode.
     2. Call the module-level `files_identical(keeper.path, extra.path)`. It must return true.
     3. `lstat` the keeper again, with the same conditions as above.
     4. Call `os.unlink(extra.path)`.
   - If step 1 or 2 fails, issue one warning and skip only that extra. If step 3 fails, issue one warning, skip this extra and all remaining extras of the group, and do not delete.
   - On `OSError` from unlink, warn, do not count the file and continue.
   - After each successful unlink, immediately write `removed: ...` to `out` and flush. Then record the file in `removed`, add `size` to `bytes_recovered` and increment `hardlink_paths` if `nlink > 1`.
   - The tool must never remove every member of a group. The keeper path is never passed to unlink.
6. **`run` — dry-run**: the same scan, grouping and checks (steps 1–3), but `os.unlink` is never called and nothing on disk changes. Each passing extra is written and flushed as `would remove: ...` and recorded.
7. **Printing**
   - `run` builds `Problems(err)`.
   - Every path in report lines, warnings and errors goes through `display_path`, using the stream's encoding. Warning text for OS errors uses `strerror`.
   - Part A's `display_path` handles lone surrogates and unencodable characters.
   - Implement `human_size` and `write_summary` as specified.

### Tests (Part A, `tests/test_core.py`)
Use temp-directory builders in `helpers.py`. Each test builds a tree, runs `run(...)` (with `io.StringIO` streams) or `main([...])`, and asserts filesystem state.
- AC1: duplicates in subfolders three levels deep are found, including one inside a hidden subfolder.
- AC2: two identical files in different subfolders leave exactly one, and it is the keeper by rule.
- AC3: a tree with no duplicates removes nothing and reports 0 files and 0 bytes.
- AC4: three identical files leave exactly one.
- AC5: two same-size files that differ by one byte are both kept. Files with different sizes are both kept.
- AC6: duplicates of different sizes across several groups give `bytes_recovered` equal to the sum of removed sizes (computed beforehand), and the integer printed in `Summary:` matches it.
- AC7: a nonexistent path returns 2 with `error: path does not exist:` on stderr and an untouched sibling file. A path that is a regular file returns 2.
- AC8: a second run removes 0 files and reports 0 bytes, with exit 0.
- AC10: `--dry-run` leaves every file in place. Its `would remove:` lines name exactly the files a following real run deletes, and the summary line uses the `Dry run summary:` wording.
- Keeper rule: the oldest mtime (set with `os.utime`) wins. On a tie, the shortest path wins. On a further tie, the lexicographically first path wins.
- Extensions: `.JPG` and `.Png` match. Identical `.txt` and `.mp4` files and zero-byte photos are never touched. Identical bytes under different photo extensions (`a.jpg`, `b.png`) are a duplicate.
- `human_size` examples above. `display_path` of a lone surrogate and of a character unencodable in ASCII.
- Streaming: patch `os.unlink` to raise `KeyboardInterrupt` on its second call. `run` returns `interrupted=True`, `out` already contains the first `removed:` line, and the first file is really gone.
- Exact-line test: with one duplicate pair, stdout lines equal the literal formats above.
- AC9 (static): parse `photodedupe.py` with `ast` and assert every imported top-level module is in `sys.stdlib_module_names` when available, or in an explicit stdlib allowlist otherwise.

Before committing, run `python -m unittest tests.test_core`. Commit with a message describing the core implementation.

## Part B (second agent)
Continues from Part A's commits. Do not restructure Part A's interfaces. Fix defects you find, and add a test for each fix.

### Guaranteed deliverables (code and docs, regardless of defects found)
1. `main` exit-130 handling: when `result.interrupted` is true, or a `KeyboardInterrupt` escapes anywhere in `main` (for example during printing), print `Interrupted: stopped early` and the summary of what was done, with no traceback, and return 130.
2. `display_path` control-character escaping (`not isprintable()`), plus the newline-forgery test below.
3. `README.md`.

### Further behaviour to verify and harden
- **Exit 1**: any warning yields exit 1 after the full report, with a `Skipped: K problems` line, where K is the number of `warn` calls. A keeper-check failure that skips several extras is ONE warning. Test K with exact numbers.
- **Symlinks**: a symlinked file is never deleted, hashed or grouped, even when its target is a duplicate. A symlinked subdirectory is not descended into, so a link to an ancestor causes no loop. A root path that is a symlink to a directory is accepted and scanned.
- **Hard links**:
  - Two hard links to one inode, with no other copy, are not a duplicate and nothing is removed.
  - Keeper K with extra link K2: K2 is neither removed nor reported.
  - A duplicate inode E with in-tree links E1 and E2: both are removed and both count in the file and byte totals. The `Note:` line appears with the right M. The second run is clean.
- **Changed or vanished files**: use a hook (patch `files_identical`, patch `os.unlink`, or mutate a file between `find_groups` and execution). Cases:
  - An extra that vanished, or whose size changed, is warned about once, not counted and not deleted.
  - A vanished keeper means no deletion for that group, with one warning.
  - A keeper that disappears after an extra's byte comparison, so the third check fails, prevents that unlink.
- **Permissions**: a duplicate in a read-only directory fails to delete, is warned about and not counted, and the run continues with exit 1. An unreadable directory is warned about and skipped. Skip these tests under root or where `chmod` does not restrict access, and restore permissions in cleanup.
- **Odd filenames**: spaces, Unicode and non-UTF-8 bytes (POSIX only) do not crash reporting. A duplicate whose name contains a newline, for example `x\nSummary: 0 files removed, 0 bytes recovered (0 B).jpg`, produces exactly one `removed:` line containing the escaped `\n`. Exactly one line in stdout starts with `Summary:`.
- **Empty or photo-less folder**: prints `Summary: 0 files removed, 0 bytes recovered (0 B)` and exits 0.
- **Opens test**: patch `builtins.open` with a recording wrapper. Run on a tree with unique-size photos and one duplicate pair. Assert that no unique-size file is ever opened and that `scan` alone opens nothing.
- **Collision guard**: patch module-level `files_identical` to return False. The extra is skipped with one warning, nothing is deleted, the exit code is 1 and the keeper remains.
- **Interrupt**: through `main`, interrupt during hashing (patched hash/open) and during deletion (patched `os.unlink`). Assert exit 130, an `Interrupted: stopped early` line, no `Traceback` on stderr, and that the summary counts equal the files actually gone.

### End-to-end tests (`tests/test_cli.py`)
These use `subprocess` with `sys.executable`.
- Real runs of `photodedupe.py FOLDER` and, separately, of `-m photodedupe FOLDER` with `cwd` set to the repo root. The `-m` run is non-isolated.
- AC1, AC2, AC4, AC6, AC8: parse the `Summary:` line from stdout, then check the exit code and the filesystem.
- AC7: a missing path gives exit 2, a readable `error:` line on stderr and an unchanged tree.
- AC10: `--dry-run` and `-n` leave the tree identical, verified by a snapshot of paths, sizes and mtimes. Output lists `would remove:` lines.
- `--help` exits 0 and mentions `--dry-run`. A missing argument exits 2.
- Stdout carries the report and stderr carries the warnings and errors, kept separate.
- AC9: run `sys.executable -I photodedupe.py FOLDER`, using the script path only and not `-m`. Pass a minimal explicit environment built from an allowlist (`PATH`, `LD_LIBRARY_PATH`, `SYSTEMROOT`, `TMPDIR`), so the interpreter can find its stdlib. Assert exit 0 and a correct result. No packages are installed.

### README.md
Cover the following:
- No installation is needed, and Python 3.8+ is required.
- Usage examples and the `--dry-run` / `-n` flag.
- What counts as a duplicate (identical bytes, any photo extension) and the extension list.
- The keeper rule.
- The exit-code table (0, 1, 2, 130).
- The exact output format, including the `Note:` and `Skipped:` lines.
- A prominent warning that deletion is permanent and `--dry-run` should be tried first.
- An explicit warning that hidden folders, `.git`, thumbnail caches and photo-app library bundles are scanned too, and that duplicates inside them will be deleted.
- How hard links are treated, including why bytes can overstate the freed space, and that symlinks are never followed or removed.
- A short note that a tiny window exists between the final safety check and the delete, in which a concurrently modified file could be affected. Do not run other programs that modify the folder during a run.
- How to run the tests: `python -m unittest discover -s tests -t .`.

Before committing, run `tests.test_edge` and `tests.test_cli`. Run `tests.test_core` once if you edited `photodedupe.py`. Commit with a message describing the hardening, tests and docs.

## Acceptance-criteria mapping
- AC1: Part A (recursive scan tests), Part B (end-to-end)
- AC2: Part A (core test), Part B (end-to-end)
- AC3: Part A
- AC4: Part A, Part B (end-to-end)
- AC5: Part A
- AC6: Part A, Part B (end-to-end, hard-link `Note:` case)
- AC7: Part A, Part B (subprocess exit code and stderr)
- AC8: Part A, Part B (end-to-end)
- AC9: Part A (static import check), Part B (`-I` isolated run of the script)
- AC10: Part A, Part B (tree unchanged after subprocess run)

## Documentation sources
- None were provided in the research material, so no URLs are cited. Agents use the installed Python standard library documentation for `argparse`, `hashlib`, `os`, `stat`, `unittest` and `tempfile`.

## Out of scope for this phase
- A GUI or web interface, cloud or remote storage.
- Similar-image detection, such as resized or edited copies.
- Video, document and other non-photo types.
- Editing photo contents or metadata.
- Trash or quarantine, an interactive confirmation prompt, locking against concurrent modification, log files and multi-threaded hashing.
- Removal of empty directories left behind.
- Counting hard-link bytes once per inode (the `Note:` line covers this instead).
- Packaging for PyPI, such as `pyproject.toml`.

## Spec assumptions

Gaps found while writing this spec were resolved as follows (nobody was asked):

- [risky] Deletion is permanent (`os.unlink`), with no trash or quarantine and no confirmation prompt, as the locked PRD states. `--dry-run` is the only preview.
- [risky] Duplicates are decided by size, then SHA-256, then a byte-for-byte comparison of each extra against the keeper immediately before that extra is deleted. This is stricter than the PRD's size-plus-hash rule. It can only cause skips, never extra deletions.
- [risky] The keeper is not re-hashed before deletion. It is re-`lstat`ed (regular file, not a symlink, same dev/ino, same size) before the group's first deletion and again immediately before every unlink. The per-extra byte comparison against the keeper's current content guarantees the extra is identical to it. A small time-of-check/time-of-use window between the final `lstat` and the unlink remains. It is accepted, and the README must say so.
- [risky] When a non-keeper inode has several hard-link paths inside the scanned tree, all of those in-tree paths are removed. Grouping still treats each inode as one copy. Removing only one link would free no space and would leave a "duplicate" for the next run, which would break AC8.
- [risky] AC6 is kept literally. `bytes recovered` is the sum of the recorded sizes of the files removed, counted per removed path. When any removed path belongs to an inode with `nlink > 1`, the real space freed can be smaller than that figure. To avoid misleading the user, a `Note:` line is printed before the summary stating this. The summary figure itself is not changed.
- [risky] Other hard-link paths to the keeper's inode are never removed or reported. Removing them would free nothing.
- [risky] Zero-byte files are skipped and never removed.
- [risky] Only regular files are considered. Symlinks, FIFOs, sockets and devices are skipped silently. Symlinked directories are not descended into. A root path that is itself a symlink to a directory is accepted.
- [risky] Hidden directories and files are scanned, because the PRD says every folder inside the target is scanned. This includes `.git`, thumbnail caches and photo-app library bundles, whose duplicate images will be permanently deleted. The README must warn about this by name and recommend `--dry-run` first. The behaviour is not changed. A file named exactly `.jpg` has no extension and is ignored.
- [risky] If the keeper fails any pre-delete check, the remaining extras of that group are skipped for that run. This produces ONE warning for the group and counts as ONE problem. This protects the last copy at the cost of leaving duplicates behind.
- [risky] Exit code 1 is returned whenever any warning occurred. This includes an unreadable directory, an unreadable file, a failed delete, a changed file and a keeper-check failure. The summary still prints. Each `Problems.warn` call counts as exactly one problem, and `Skipped: K` shows that count.
- [safe] `run` catches `KeyboardInterrupt` around the scan, hashing and deletion phases and returns a partial `RunResult` with `interrupted=True`. `main` maps that to exit 130, and no traceback is shown. A single unlink is atomic, so the partial summary is accurate.
- [safe] Each `removed:` or `would remove:` line is written to `out` and flushed immediately after the unlink succeeds, or after the dry-run checks pass. A killed process therefore leaves an accurate record. `Problems` is constructed with the `err` stream, so warnings go to the same stream the caller passed to `run`.
- [safe] Every printed path, in report lines, warnings and errors, goes through one `display_path()` helper. It escapes control characters (including newlines), lone surrogates from `surrogateescape` and characters the stream encoding cannot encode, so a hostile file name cannot forge output lines. OS error reasons use `OSError.strerror`, not `str(exc)`, so a raw path never bypasses the helper.
- [safe] The keeper is the oldest `st_mtime_ns`. Ties go to the shortest `len(path)`, then the lexicographically smallest path string. Paths are absolute and normalised, with no symlink resolution.
- [safe] Dry-run does the same scan, grouping, hashing and per-extra verification as a real run. It never calls the delete function. Its exit codes follow the same rules.
- [safe] Empty directories left behind are not removed.
- [safe] Tests use only `unittest` and `tempfile`. POSIX-only tests (permissions, symlinks, hard links, non-UTF-8 names) are skipped where they cannot work, for example under root for permission tests.
- [safe] Tests that need to observe file reads or deletions patch `builtins.open` and `os.unlink`, and the module-level `files_identical`. The implementation must therefore call these through their module or builtin names at call time.
- [defaulted] The deliverable is a single module, `photodedupe.py`, at the repo root. It runs as `python photodedupe.py FOLDER` and `python -m photodedupe FOLDER` (from the repo root).
- [defaulted] Options are one positional `folder` and `--dry-run` / `-n`. There are no other flags.
- [defaulted] The summary always uses the plural form, for example "1 files removed", so the text stays machine-stable.
- [defaulted] The human size shown in parentheses is `N B` below 1024 bytes. At 1 KiB and above it is one decimal with the largest unit (KiB, MiB, GiB, TiB) whose value is at least 1, for example `1.5 MiB`.
- [defaulted] `~` in the folder argument is expanded, and relative paths are made absolute.
- [defaulted] There is no research report, so stdlib API choices come from general knowledge and no documentation URLs are cited.
- [defaulted] Minimum Python is 3.8, with no newer type syntax.
- [defaulted] Hash chunk size is 1 MiB, and the byte comparison uses the same chunk size.
- [defaulted] On platforms where `st_ino` is 0, a file is treated as having a unique inode, so hard-link collapsing is off there.

## Implications

Second-order consequences found by an independent review of this spec. This section only adds to the spec; the locked PRD is unchanged.

### Additional acceptance criteria

S1. If `files_identical` raises `OSError` for an extra, `run` emits exactly one warning for that extra. It does not delete the extra, does not count it, and continues with the remaining extras and groups. The process then exits 1 with a normal `Summary:` line and no traceback. The same holds if either keeper `lstat` raises `OSError`: one warning for the group, no unlink, and the run continues. _(data: Step 2 calls `files_identical`, which opens and reads both files. The spec only says a failed check gives a warning. A file that vanishes or becomes unreadable between hashing and comparison, or a keeper `lstat` that raises `FileNotFoundError`, could escape as an uncaught exception. That would abort the run partway through deletions with no summary and no exit-1 handling.)_
S2. If writing or flushing to `out` raises `OSError` (such as `BrokenPipeError`) after a successful `os.unlink`, that file is still recorded in `removed` and `bytes_recovered`. No traceback is printed. `run` stops starting new deletions, and the exit code is non-zero (1). A test patches `out` to raise on its second write and asserts the files actually gone equal the files recorded as removed. _(user-impact: The report is streamed to stdout after each unlink. If stdout is closed or broken (for example `| head`, a full disk when redirected, or a closed pipe), the write raises `BrokenPipeError` or another `OSError` after the file is already permanently deleted. Left unhandled, the run dies with a traceback or aborts mid-group. Its record of what was deleted is then wrong, and later groups are silently never processed.)_
S3. README.md warns, near the top and next to the permanent-deletion warning, that the tool should be pointed only at a photo folder and not at a home directory, `/`, or application or source trees. It states that duplicate images in places such as `node_modules`, `site-packages` and application resources will be deleted and can break software. The warning must appear before the first usage example. _(data: The tool scans hidden folders and everything below the given root, with no exclusions. If a user points it at a home directory, `/`, or a source or application tree, it permanently deletes duplicate PNG, ICO and WEBP assets. Examples are `node_modules`, `site-packages`, application resource folders and icon themes. That can break installed software. The README warning as specified names only `.git`, thumbnail caches and photo-library bundles.)_

### Explicitly out of scope

- Out of scope: the tool does not detect or stop at mount points or filesystem boundaries. It does not restrict keepers and extras to the same device, and it does not offer a one-filesystem option. The README states that every mounted filesystem under the given folder is scanned and modified. _(data)_

### Noted, no action

- The 'never modify metadata' convention refers to deliberate writes. Access-time updates caused by reading files are accepted and no platform-specific `O_NOATIME` handling is added. _(maintenance)_
