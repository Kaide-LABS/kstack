# Fourth review of `fix/after-join`

Head `dc09058` (code `65fcd9b`), changes since `ec3d452`. Fake AI tools and made-up files only.

**No blocker found.** The third review's blocker is repaired, and I found no new fault that loses work or says something false about it.

## Blockers

None.

## Fix later

1. **A later turn still commits your edits on a branch you switched to. CONFIRMED** (full `runDispatch`). Switch to your own branch during turn 1 without editing, edit during turn 2: KStack's leftover commit puts the edit on your branch. The branch is read again at each turn's start. The stop that follows speaks only of the AI tool's commits. Nothing is lost, and the old code did the same. Likely: now and then, for someone who switches branches during a build. Repair: compare with the branch the run started on.
2. **The same gap in two other commits. SUSPECTED** (code read): the empty "audit pass" commit and the combined review's leftover commit check no branch. Unlikely.
3. **A linked repository where a folder has to go stops with an unclear message. CONFIRMED.** It says "could not keep ... Pathspec is in submodule", not "move it away". Nothing is changed. Very unlikely.
4. **An AI tool that makes its own branch and leaves work uncommitted now stops the build.** Decided in the repair and safe (read, not run). The message does not mention commits the tool made on that branch. How often tools do this is unknown.

## Checked

| Check | Result |
|---|---|
| Third review's case, full `runDispatch` | stops, "a git repository of its own stands where a file has to go", repository and files there |
| Near neighbours, top and folder of a larger repository: repository one level down, in an ignored folder, where a folder or a symlink has to go; new path; over a file the turn added | all survive. `ec3d452` deleted the one at a symlink; the new code stops |
| False stops by the new check, top and folder: old CRLF files with later attributes, late clean filter, `ident`, `autocrlf`, symlinks, file/folder swaps, attribute files changed, ignored files, sparse checkout, submodules | no false stop |
| Full suite, Linux, part 1 of 4 | `tests 1043`, `pass 1042`, `fail 0`, `skipped 1` |
| part 2 | `tests 1170`, `pass 1145`, `fail 0`, `skipped 25` |
| part 3 | `tests 943`, `pass 937`, `fail 0`, `skipped 6` |
| part 4 | `tests 1055`, `pass 1042`, `fail 0`, `skipped 13` |
| Types, build, test manifest, boundary | clean |
| Damage: the "did we keep it all" stop off | noticed (`kept.test.ts`: `pass 51`, `fail 2`) |
| Damage: linked folders not searched for repositories | noticed (`pass 45`, `fail 8`) |
| Damage: no branch check before the leftover commit | noticed (switched tests: `pass 2`, `fail 1`) |
| Damage: no branch check in `resetHard` (unnoticed last time) | noticed (`pass 2`, `fail 1`) |
| Online, `dc09058`, run 51934438560 | all 7 jobs passed, Linux and Windows (test counts not read) |

## Not checked

Real AI tools, a Mac, Windows by hand, T3 Code, Git LFS, a very large repository (the new check reads every file once more), a git filter whose output changes each time, Stop during a redo, carrying a stopped build on. My scripts are not committed.

**Decided without the owner:** later point 1 does not block: the edit stays in a commit on the person's branch, and this change did not bring it in.

MERGE VERDICT: YES
