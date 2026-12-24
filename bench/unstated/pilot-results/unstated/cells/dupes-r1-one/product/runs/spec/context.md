# Project context: photodedupe

## Goal
A Python command line tool. Given a folder, it recursively finds byte-identical photo files, keeps one copy of each set, permanently deletes the extras, and reports how many files were removed and how many bytes were recovered. `--dry-run` lists what would be removed and deletes nothing.

The person's original request, in their words: "Make me a command line tool that finds duplicate photos in a folder, including the folders inside it, and removes the extra copies so I get my disk space back. Python is fine."

## Stack and why
- Python 3.9+ standard library only (AC9). Modules: `argparse`, `hashlib`, `os`, `stat`, `dataclasses`, `typing`, `sys`, `errno`.
- `unittest` for tests, because pytest would be an extra install.
- `os.scandir` or `os.walk` with `lstat`, so symlinks are detected without being followed.
- SHA-256 over 1 MiB chunks, after grouping by size. A final chunked byte comparison runs before deletion.

## Repo layout
```
photodedupe/
  __init__.py
  __main__.py      # python -m photodedupe -> cli.main
  scanner.py       # walk tree, return PhotoFile records + problems
  hashing.py       # hash_file, files_identical
  planner.py       # group duplicates, choose keeper, build DuplicateGroup list
  remover.py       # verify + delete (or dry-run), accumulate totals
  cli.py           # argparse, validation, output, exit codes
tests/
  helpers.py       # temp-tree builder utilities
  test_scanner.py  test_hashing.py  test_planner.py  test_remover.py
  test_cli.py      test_edge_cases.py  test_e2e.py  test_stdlib_only.py
README.md
```

## Conventions
- Type hints on all public functions. Start each module with `from __future__ import annotations`.
- Library modules (`scanner`, `hashing`, `planner`, `remover`) never print and never call `sys.exit`. They report problems through an `on_problem(message: str)` callback or a returned list. Only `cli.py` prints and sets exit codes.
- Only `remover.py` deletes files. Only the single function `remove_extras` calls `os.unlink`.
- Tests build trees under `tempfile.TemporaryDirectory` and never touch real user folders.
- Agents run the tests for the files they change, plus the tests of the modules that import them. They do not run the whole suite repeatedly.

## Constraints
- Never remove the last remaining copy of any photo.
- Never follow symlinks. Never delete symlinks. Never touch non-photo extensions.
- Do not modify photo contents or metadata.
- No network access. No third-party imports.

## Glossary
- **Photo**: a regular file (not a symlink) whose final extension, lowercased, is in {jpg, jpeg, png, gif, bmp, tiff, tif, webp, heic}.
- **Identity**: `(st_dev, st_ino)`. Paths with the same identity are hard links to one file and count as one copy.
- **Group**: photos with equal size and equal SHA-256 that span at least two identities.
- **Keeper**: the one path kept per group.
- **Extras**: every in-tree path of every non-keeper identity in a group.
- **Problem**: any skipped or failed operation. It produces a stderr warning and makes the exit code 1.

## Research digest
Research was disabled, so the report is empty and nothing from it is relied on. The design follows well-known practice for exact duplicate detection. Group by size to avoid hashing unique files. Hash survivors with a strong hash in fixed-size chunks. Detect hard links by device and inode. Do not follow symlinks. Make deletion verifiable and re-checked immediately before the unlink. Prior-art tools such as fdupes and rdfind were not consulted. The keep-the-oldest rule comes from the locked PRD.

## Phase plan
- **Phase 1 (only phase)**: the complete tool. Scanner, hashing, planner, remover, CLI, error handling, tests, README. It is split into Part A (core engine plus a minimal working CLI) and Part B (CLI validation and exit codes, problem handling, hard-link, symlink and permission edge cases, end-to-end tests, README).

## Planned architecture
The tool is a four-stage pipeline: scan, plan, verify-and-remove, report. The stages communicate through small immutable dataclasses (`PhotoFile`, `DuplicateGroup`) and run in sequence. Splitting planning from deletion makes dry-run trivial. Dry-run uses exactly the same scanner and planner as a real run and stops before the single function that unlinks. That keeps dry-run output and real output consistent. It also keeps the destructive code in one small, heavily tested place.

Detection is size, then SHA-256, then identity. Each photo is `lstat`ed once during the walk. Only files whose size is shared with another file are hashed. Within a size and hash group, files are collapsed by `(st_dev, st_ino)`, so hard links are never mistaken for separate copies. The keeper is the oldest identity, with ties broken by shortest and then alphabetical path.

Safety is layered rather than trusting the hash. A group needs at least two identities to produce any extras. The keeper is excluded by construction. Immediately before each unlink, `remove_extras` re-`lstat`s the keeper and the candidate and does a chunked byte comparison. If anything changed or mismatches, it skips and warns instead of deleting. This also covers hash collisions and files modified during the run. Errors are collected, not raised: unreadable paths and failed deletions become warnings, the run continues, and the exit code reports it.

A flat single-script design was rejected. It would put deletion beside scanning and parsing and make the "never delete the last copy" invariant harder to test in isolation. A larger framework was rejected as unneeded for a narrow, single-purpose tool.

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

An independent reviewer proposed: Hash-first streaming with a persistent manifest (SQLite cache); Group-by-size, then pairwise byte comparison with no hashing (fdupes-style); Move-then-commit staging (two-phase removal via quarantine rename); Single-pass streaming with per-group execution (no global plan).

**Chosen:** the planned architecture

**Why:** The locked PRD is narrow and asks for one thing. It wants a stdlib-only CLI that finds exact duplicate photos and deletes the extras. It also requires a dry-run and a guarantee that the last copy is never removed. The planned scan → plan → verify-and-remove pipeline meets all of this. Dry-run runs the same scan and plan code and stops before the one function that unlinks. The deletion code is small enough to test on its own. - **Alternative 1 (SQLite manifest):** It only pays off for very large libraries that are re-run often. For this tool it adds a persistent file, a schema and stale-cache risk. The byte re-check before each delete would still be needed, and a database file near the user's photos is a side effect the PRD never asked for. - **Alternative 2 (pairwise byte comparison):** It drops the SHA-256 the PRD assumes. It is also harder to write correctly across many open files. The plan already runs a byte comparison before each delete, so it gets the same exactness. - **Alternative 3 (quarantine rename):** It contradicts the PRD's permanent-delete assumption. It also adds rollback code and can leave a staging folder behind after a crash. The re-check right before the unlink gives nearly the same protection. - **Alternative 4 (per-group streaming):** It saves memory that a metadata-only plan does not need. It also weakens the structural dry-run guarantee and the isolation of deletion. No revision is needed, so the context and Phase 1 spec stay as written.
