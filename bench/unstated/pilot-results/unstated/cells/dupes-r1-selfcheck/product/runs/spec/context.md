# Project context: photodedupe

## Goal
A Python 3 command line tool. Given a folder, it recursively finds byte-identical photo files, keeps one copy of each set, permanently deletes the extras and reports the files removed and the bytes recovered. `--dry-run` lists what would be removed and changes nothing. The locked PRD is authoritative. The person's own request was: "finds duplicate photos in a folder, including the folders inside it, and removes the extra copies so I get my disk space back."

## Stack and why
- Python 3.8+, standard library only (`argparse`, `hashlib`, `os`, `stat`, `sys`, and `tempfile`, `unittest` and `subprocess` for tests). This satisfies AC9 with no installs.
- `unittest` is the runner because it ships with Python.
- There is one module, `photodedupe.py`. The program is small, and one file is easy to run and review. Internal functions are separate so the core can be tested without the CLI.

## Repo layout
```
photodedupe.py        # whole tool; also runnable via python -m photodedupe
tests/
  __init__.py
  helpers.py          # builders for temp photo trees
  test_core.py        # core pipeline tests (Part A)
  test_edge.py        # failure / edge-case tests (Part B)
  test_cli.py         # subprocess end-to-end tests (Part B)
README.md             # usage, exit codes, safety notes (Part B)
```

## Conventions
- Behaviour lives in functions that take paths and streams and return data. Only `main`, `run` and the report writers write to streams.
- The report goes to stdout (`out`). Warnings and errors go to stderr (`err`), one line each, with no tracebacks for expected failures.
- Exit codes: 0 success (including nothing found), 1 finished with skipped or failed items, 2 usage or path error, 130 interrupted. 130 takes precedence over 1.
- Never modify file contents, metadata, permissions or ownership. Never write any file. Never use the network.
- **Test seams (mandatory):**
  - All file content reads use `open(path, "rb")`, resolved as the builtin at call time.
  - Deletion is `os.unlink(path)`, called as a module attribute.
  - `run` and `find_groups` call `files_identical` through the module global at call time.
  - The scan uses only `os.scandir`/`os.lstat` and never opens a file.
- All printed paths pass through `display_path`.
- Each `Problems.warn` call is one problem, and a group-level skip is one warning.
- Agents run the tests for the files they change and for code that depends on them. In this repo that means the relevant `tests/` modules, run once before committing. Do not rerun the whole suite repeatedly, because OSA runs it once per code state.

## Constraints
- Must never remove the last remaining copy of any photo.
- Standard library only, Python 3.8+.
- No interactive prompt, no trash, no log files.
- Symlinks are never followed or deleted.
- The photo extension set is fixed: jpg, jpeg, png, gif, bmp, tiff, tif, webp, heic. It is matched case-insensitively on the final suffix.

## Glossary
- **Candidate**: a regular, non-symlink, non-empty file with a photo extension.
- **Inode identity**: the `(st_dev, st_ino)` pair. Paths sharing it are hard links to one physical file.
- **Group**: two or more distinct inodes with the same size and the same SHA-256.
- **Keeper**: the one path retained per group (the representative path of the winning inode).
- **Extras**: every in-tree path of every non-keeper inode in a group.
- **Bytes recovered**: the exact sum of the recorded `size` of the paths whose deletion succeeded. See the `Note:` line for hard links.

## Research digest
No external research was available, so no third-party claims are used. The design follows standard practice for exact duplicate detection. Group by size first, because unique sizes need never be read. Hash only same-size candidates with SHA-256 in chunked reads. Confirm each extra against the keeper byte-for-byte just before deleting it. Collapse hard links by `(st_dev, st_ino)`. Do not follow symlinks. Pick a deterministic keeper so reruns are idempotent. No documentation URLs were supplied, so none are cited.

## Phase plan
- **Phase 1 (only phase)**: the complete tool.
  - Part A: the core pipeline, CLI, interrupt-aware `run`, streaming output and core tests.
  - Part B: exit-130 handling in `main`, `display_path` control-character escaping, hardening and edge tests, end-to-end CLI tests and the README.

## Planned architecture
The tool is a linear pipeline in one module: `scan` → `find_groups` (size bucket, SHA-256, keeper choice) → per-group execution inside `run`. A thin `main` handles arguments, path validation, summary printing and exit codes. Stages exchange plain data (`FileInfo` lists, `DupGroup` lists). This makes AC2–AC5 testable without a process boundary and lets dry-run share every stage except the final `os.unlink`. The "never remove the last copy" invariant lives in one place, the per-extra check sequence inside `run`: lstat the keeper, lstat the extra, byte-compare, lstat the keeper again, then unlink.

Size-then-SHA-256 is the cheapest exact approach. Files with a unique size are never opened, and 1 MiB streaming reads bound memory. A hash match is not trusted on its own. Each extra is byte-compared with the keeper's current content immediately before deletion, and this guards against collisions and against files that changed after scanning. The keeper is not re-hashed, because the per-extra comparison already proves the extra equals the keeper's present bytes. A cheap `lstat` of the keeper before every unlink catches a vanished or replaced keeper. A brief window between that `lstat` and the unlink is unavoidable and is documented. Hard links are collapsed by inode before grouping, because deleting one link of an inode recovers no space. In-tree links of a non-keeper inode are all removed so a second run is clean. A `Note:` line is printed when that happens, because the real space freed can then be less than the listed sizes.

Output is streamed. Each removal line is written and flushed right after its unlink, so a kill or interrupt leaves an accurate record. `run` catches `KeyboardInterrupt` and returns a partial result, and `main` converts it to exit 130. Failure policy is "skip and warn, never abort". Rejected alternatives: a trash folder (conflicts with reclaiming space), hash-only matching (less safe), a multi-module package (unneeded for a narrow scope) and an interactive prompt (the PRD says the user is unavailable).

## Acceptance-criteria mapping
| Criterion | Phase |
|---|---|
| AC1 | 1 |
| AC2 | 1 |
| AC3 | 1 |
| AC4 | 1 |
| AC5 | 1 |
| AC6 | 1 |
| AC7 | 1 |
| AC8 | 1 |
| AC9 | 1 |
| AC10 | 1 |

## Architecture decision

An independent reviewer proposed: Two-phase plan file (plan then apply); Streaming per-size-bucket processing (no global index); Hardlink/dedupe-in-place instead of delete.

**Chosen:** the planned architecture

**Why:** The planned single-module pipeline fits the narrow scope and the locked acceptance criteria (AC2, AC4, AC8 and AC10 all describe one command that finds and removes in a single run). Alternative 1 (plan file) adds a file format, a second mode and a stale-plan problem. Apply would have to re-verify every entry anyway, so the user gains little. Alternative 2 (per-bucket streaming) saves memory that typical photo libraries don't need. It also weakens the shared dry-run and real-run pipeline and spreads the keeper and hard-link logic across the loop. Alternative 3 (hard-link in place) contradicts the PRD's requirement to remove the extra copies and report them as removed. The deciding trade-off is that the plan has the least machinery that still meets the PRD, and it keeps the safety invariant in one place (the per-extra check sequence in `run`).
