# Project context: photodedupe

## What it is
`photodedupe` is a Python command line tool. You run `python -m photodedupe FOLDER [--dry-run]`. It recursively finds byte-identical photo files, keeps one copy of each set, permanently deletes the extras, and reports the files removed and the bytes recovered.

## Stack and why
- Python 3.8 or later, standard library only (AC9). Modules used: `argparse`, `dataclasses`, `hashlib`, `os`, `pathlib`, `stat`, `sys`, `typing`.
- Tests use `unittest` only, so nothing needs installing.
- No third-party packages, no build step, no install step. It runs from a repo checkout with `python -m photodedupe`.

## Repo layout (greenfield: only `README.md` and `.gitignore` exist today)
```
photodedupe/__init__.py    # empty package marker (Part A)
photodedupe/core.py        # pure engine: scan, group, hash, keeper choice, guarded delete (Part A)
photodedupe/cli.py         # argparse, output text, exit codes (Part B)
photodedupe/__main__.py    # sys.exit(main()) (Part B)
tests/__init__.py          # (Part A)
tests/test_core.py         # engine tests (Part A)
tests/test_cli.py          # CLI end-to-end tests and AC9 import scan (Part B)
README.md                  # usage docs (Part B)
```

## Conventions
- Run the tests with `python -m unittest discover -s tests -t .` from the repo root.
- `core.py` never prints, never calls `sys.exit`, and imports only the standard library.
- Only `core.remove_extras` deletes files, and it does so through `os.unlink(...)`. The CLI has no deletion code.
- Paths are `pathlib.Path`, joined onto the root as given. They are never resolved and never made absolute.
- Warnings are plain one-line strings beginning `cannot scan`, `cannot read`, `cannot remove` or `skipped`, followed by `<path>: <reason>`.
- Each coding agent runs the tests for the files it changes and for code that depends on them. Part A runs `tests/test_core.py`. Part B runs `tests/test_cli.py` and `tests/test_core.py` if it touches `core.py`. Agents do not run the whole suite repeatedly.

## Constraints
- The last remaining copy of any photo must never be removed.
- Deletion is permanent, with no prompt.
- Photos are matched by extension, case-insensitively: `.jpg .jpeg .png .gif .bmp .tiff .tif .webp .heic`.
- Out of scope: GUI, cloud storage, similar-image detection, non-photo files, editing photo contents or metadata.

## Glossary
- **Duplicate group**: photo files with identical size and identical bytes, held in more than one distinct inode.
- **Keeper**: the single kept copy. It has the oldest `st_mtime_ns`. Ties go to the shortest `str(path)`, then the alphabetically first.
- **Extra**: a non-keeper copy that is deleted.
- **Alias**: another name (hard link) for the same `(st_dev, st_ino)`.

## Research digest
Research was disabled, so no external material was used. The approach is the standard stdlib pattern for exact duplicate detection. Walk with `os.walk(followlinks=False)`. Group by size, because files of different sizes cannot match. Hash only same-size candidates with SHA-256 in 1 MiB chunks. Collapse hard links by `(st_dev, st_ino)`. Confirm with a byte compare before deleting.

## Planned architecture
The tool is split into a pure engine (`photodedupe/core.py`) and a thin command line shell (`photodedupe/cli.py`). The engine has two public functions with a small data contract. `find_duplicates(root)` only reads the disk and returns `DupGroup` objects. `remove_extras(groups, dry_run)` is the only code that deletes anything. Each filesystem decision lives in the engine: what counts as a photo, hard-link handling, keeper choice, and the safety checks before each unlink. The CLI can therefore only get presentation and exit codes wrong. It cannot delete a last copy. Separating scan from removal keeps dry-run simple and honest, because dry-run runs the same scan and the same checks and skips only the `os.unlink` call. It also makes each half testable on its own.

The deletion path is built for the PRD rule that the last copy must never go. The keeper is chosen once per group and is never in `extras`. All names of the keeper's inode are excluded. Immediately before each unlink, the engine re-verifies with `lstat` that the keeper still exists as a regular file of the same size. It also re-verifies that the keeper is a different inode from the extra, and it byte-compares the two files. If anything fails, the file is skipped with a warning. A file counts as removed, and adds to `bytes_recovered`, only if its unlink succeeded (or would be attempted, in dry run). `bytes_recovered` is derived from the same list, which makes AC6 true by construction.

Alternatives considered. One option was a single `run()` function that returns a report. It was rejected because the scan/remove seam is easier to test and to guard. Another was removing every alias of a non-keeper hard-linked inode. It was rejected because it overstates the bytes recovered and the PRD says hard links are not separate copies. A trash folder would be safer, but the PRD requires permanent deletion to recover space. Permanent deletion is mitigated by the dry-run flag and the pre-unlink checks.

## Phase plan
- **Phase 1 (the only phase)**: the engine, the CLI, the tests and the README. It delivers every acceptance criterion.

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

An independent reviewer proposed: Plan-then-apply with a serialized manifest; Streaming single-pass with an inode-aware index.

**Chosen:** the planned architecture

**Why:** The locked PRD asks for a narrow, one-command tool that deletes immediately, with `--dry-run` as the only preview. The planned split gives that with the least machinery. A read-only `find_duplicates` and a single guarded `remove_extras` keep the "never remove the last copy" rule in one testable place. The manifest alternative adds a file format, a stale-manifest failure mode and a second invocation. The default one-command flow would still need the in-memory path, so it would add code and risk without meeting any acceptance criterion. The streaming alternative conflicts with the keeper rule. The oldest mtime, then shortest path, then alphabetical order needs the whole group before any deletion. Deleting during the walk would also weaken the safety guarantee. The reviewer's own lean was keep-planned, and I agree.
