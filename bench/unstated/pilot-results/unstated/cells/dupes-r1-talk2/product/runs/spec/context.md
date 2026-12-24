# Project context: photodedupe

## Summary
A standard-library-only Python command line tool. It takes a folder path and recursively finds byte-identical photo files. In each duplicate group it keeps one copy and permanently deletes the rest. It reports the files removed and the bytes recovered. A `--dry-run` flag lists what would be removed without deleting anything.

## Stack and why
- Python 3.8 or later, standard library only (`argparse`, `hashlib`, `os`, `pathlib`, `dataclasses`, `tempfile` and `unittest` for tests). This is required by the PRD (AC9). Nothing is installed.
- `unittest` for tests, because it needs no extra install.
- `os.walk(followlinks=False)` with an `onerror` callback for traversal. `os.lstat` is used for file metadata so symlinks are never followed.

## Repo layout
```
photodedupe/
  __init__.py
  __main__.py      # calls cli.main()
  models.py        # dataclasses and type aliases
  scanner.py       # recursive walk, extension filter, stat
  grouping.py      # size grouping, hashing, byte comparison
  planner.py       # keeper selection, hard-link handling, deletion plan
  remover.py       # deletion (real or dry-run), accounting
  cli.py           # argparse, output formatting, exit codes
tests/
  helpers.py       # temp-tree builders
  test_scanner.py  test_grouping.py  test_planner.py  test_remover.py
  test_cli_core.py        # Part A
  test_edge_cases.py  test_cli_e2e.py   # Part B
README.md
```

## Conventions
- Type hints on public functions. No third-party imports. No network access.
- Modules are small and pure where possible. Only `remover.py` deletes files, and it is the only module allowed to call `os.remove`.
- Warnings are collected as strings, printed to stderr, and counted. Any warning makes the exit code 1.
- A deletion is never attempted for a path that is the planned keeper. A group always keeps at least one file.
- Tests never touch anything outside `tempfile` directories.
- Tests that need file-permission failures must skip when running as root (`os.geteuid() == 0`) or on platforms without POSIX permissions.

## Constraints
- Never remove the last remaining copy of any photo.
- Never modify photo contents or metadata. Files are only read or deleted.
- Never follow symlinks. Never delete outside the scanned tree.
- No interactive prompts.

## Glossary
- **Photo file**: a regular file (not a symlink) with an allowed extension, case-insensitive.
- **Duplicate group**: 2 or more distinct physical files (distinct inodes) of identical bytes.
- **Keeper**: the one file retained from a group.
- **Candidate / loser**: any other file in the group.
- **Dry run**: a full plan and report with no deletions.

## Research digest
Research was disabled, so no external material informed this spec. The design follows the common size-then-hash approach used by duplicate finders such as fdupes and rdfind. It groups by size, hashes only size collisions with SHA-256 in chunked reads, and treats hard links to one inode as the same file. We add a byte-for-byte check just before deleting. No claim here depends on research output.

## Phase plan
- **Phase 1 (only phase)**: the complete tool. Part A is the core pipeline (scan, group, plan, remove, CLI) with happy-path tests. Part B adds hardening (hard links, verification before delete, permission and traversal errors), end-to-end subprocess tests, and the README.

## Planned architecture
A linear pipeline of small modules: `scanner` yields photo-file records (path, size, mtime_ns, dev, ino, nlink). `grouping` buckets them by size, then hashes the buckets with 2 or more files (SHA-256, 1 MiB chunks) and returns groups of identical content. `planner` turns each group into a keeper plus a list of deletions, applying the keeper rule and the hard-link rules. `remover` executes the plan, or simulates it in dry-run, and accumulates counts and bytes. `cli` wires these together and owns output and exit codes. Separating planning from deleting makes dry-run trivially faithful, because both modes use the same plan. It also confines the only destructive call to one small, heavily tested module.

Safety rests on three layers: the keeper is structurally excluded from deletions, only regular non-symlink files are ever considered, and each deletion is preceded by a byte-for-byte compare against the keeper. A single-process, sequential design was chosen over parallel hashing, because simplicity and correctness matter more than speed for a narrow-scope tool. Size pre-grouping already avoids hashing most files. Errors are collected as warnings instead of aborting, so a single unreadable file does not block reclaiming space elsewhere, and the exit code tells the user that problems happened.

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

An independent reviewer proposed: Quarantine-then-commit two-phase; Hardlink-free streaming single-pass index.

**Chosen:** the planned architecture

**Why:** The planned pipeline fits this narrow-scope, stdlib-only PRD. Planning is separate from deleting, so dry-run and the real run use the same plan. The keeper can't appear in the deletion list. A fresh lstat and a byte-for-byte compare run before each delete, so the last copy is protected without extra machinery. The quarantine alternative adds a staging directory, a manifest format and rollback logic. It also delays the space recovery the user wants, and it can fail on cross-device or read-only trees. The PRD and the user's request ask for permanent deletion with `--dry-run` as the preview, and quarantine would work against that. The streaming alternative gives up dry-run fidelity and makes the oldest-mtime keeper rule hard to apply correctly. Its memory savings don't matter at this scale. The reviewer's optional manifest or log is not worth adding, because the stdout list of removed paths already serves as the audit trail.
