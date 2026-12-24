# Baby PRD -- Finding and safely removing exact duplicate image files in a directory tree with Python

## TL;DR
- You'll get a command line program written in Python that you point at a folder.
- It looks through that folder and every folder inside it for photos that are exact copies of each other.
- It keeps one copy of each photo and removes the extras to free up disk space.
- You'll know it works when a test folder with known copies ends up with one copy of each photo and the disk space is recovered.

## Scope
narrow

## Baby PRD

### Problem
Photo collections accumulate exact duplicate copies across folders and subfolders, wasting disk space. The user wants a command line tool that finds these duplicates, including in nested folders, and removes the extra copies so the space is recovered.

### Users / who it's for
A person with a messy photo library who is comfortable running a Python command line tool and wants to reclaim disk space.

### In scope
- A Python command line tool that takes a folder path as input
- Recursively scanning the given folder and all folders inside it for photo files
- Detecting duplicate photos
- Keeping one copy of each set of duplicates and removing the extra copies
- Reporting which files were removed and how much disk space was recovered
- Clear error messages for a missing or invalid folder

### Out of scope
- A graphical interface or web interface
- Cloud photo libraries or remote storage
- Finding similar but not identical photos, such as resized or edited versions
- Video, document or other non-photo file types
- Editing or modifying photo contents or metadata

### Acceptance criteria
1. Running the tool with a folder path scans that folder and all of its subfolders
2. In a test folder containing two byte-identical photos in different subfolders, exactly one of them remains after the tool runs
3. In a test folder with no duplicates, no files are removed
4. A set of three identical photos ends with exactly one remaining copy
5. Photos that differ by even one byte are not treated as duplicates and are both kept
6. The tool prints the number of files removed and the total bytes recovered, and the bytes figure equals the combined size of the removed files
7. Running the tool with a path that does not exist exits with a non-zero status and a readable error message, and removes nothing
8. Running the tool a second time on the same folder removes nothing and reports zero files removed
9. The tool runs on Python 3 using only the standard library, with no extra installs needed
10. In dry-run mode, no files are removed and the tool lists the files it would remove

### Constraints
- Written in Python
- Command line interface
- Runs on Python 3 with only the standard library
- Must never remove the last remaining copy of any photo

### Research plan
- Topic: Finding and safely removing exact duplicate image files in a directory tree with Python
- Time range: last 3 years
- Items:
  1. duplicate-detection-approach | Efficient exact duplicate detection | What is the standard efficient approach for finding byte-identical files, such as grouping by size first and then hashing, and which hash and read chunk size are appropriate? | modules: general-web, stackoverflow
  2. recursive-traversal | Recursive directory traversal | How should the folder tree be walked in Python, including symlink handling, unreadable folders and file extension matching? | modules: general-web, stackoverflow
  3. safe-deletion | Safe deletion behaviour | How should extra copies be removed safely, including choosing which copy to keep, handling hard links and symlinks, and permission errors? | modules: general-web, github-debug
  4. cli-design | Command line interface design | How should the argument parser, dry-run flag, output summary and exit codes be designed with argparse? | modules: general-web
  5. prior-art | Existing duplicate finder tools | How do existing tools such as fdupes and rdfind decide what to keep and what to report? | modules: general-web, github-debug
- Official docs to read:
  - Python
  - argparse
  - hashlib
  - pathlib
  - os
  - shutil
- Academic searches:
  - (none)
- Prior-art searches:
  - python duplicate file finder hash
  - find duplicate photos python command line
  - fdupes
  - rdfind

## Assumptions
- [risky] Duplicates means exact byte-for-byte identical files, found by comparing file size and then a content hash (SHA-256), not visually similar images.
- [risky] Photo files are identified by extension, case-insensitively: jpg, jpeg, png, gif, bmp, tiff, tif, webp, heic.
- [risky area] Extra copies are permanently deleted rather than moved to a trash or quarantine folder, because the user wants disk space back.
- [risky] The tool offers a dry-run option that lists what would be removed without deleting anything, and the dry-run option is available alongside the default behaviour.
- [risky] Files that cannot be read or deleted because of permissions are skipped with a warning and the tool continues, exiting with a non-zero status if any problems occurred.
- [risky area] The tool deletes immediately without an interactive confirmation prompt, because the person will not be available for follow-up and the dry-run option exists for previewing. A flag can be added later to ask before deleting.
- [safe] Within each group of duplicates, the copy kept is the one with the oldest modification time, with ties broken by the shortest then alphabetically first path.
- [safe] Symbolic links are not followed and are never treated as duplicates, and hard links to the same file are not counted as separate copies, since removing them would not free space.

## Recommended questions
- (none)

## Original request (authoritative)

The person's own words, unedited. Where anything above differs from this, this request wins.

> Make me a command line tool that finds duplicate photos in a folder, including the folders inside it, and removes the extra copies so I get my disk space back. Python is fine.
