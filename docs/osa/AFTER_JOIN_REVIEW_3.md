# Third review of `fix/after-join`

Head `ec3d452` (code `e5ef42c`), changes since `7ccffa4`. Fake AI tools and made-up files only.

**One way is left in which a redo destroys a person's work and says nothing was lost.** It is narrow, and it is not new in this repair. The faults of the second review are otherwise repaired.

## Blocker

**A redo deletes a person's own git repository that stands where a file has to go, once git has noted it as a folder link. CONFIRMED.**

- **Trigger:** a turn removes the file `a.txt`. Meanwhile the person makes a folder `a.txt` with its own repository and at least one commit. The turn is then done again. The turn's work need not be committed: KStack's own commit of leftovers takes the folder in as a link (only an id, no files, no history).
- **Seen:** in a full `runDispatch` run the build ended `ok: true`, with the repository, its history and its files gone. The note said "Nothing it took away is lost". Function level: the same at the top and in a folder, also when the link was only staged. Uncommitted files in that repository are gone too.
- **Why:** `src/verify/kept.ts` looks for repositories only under paths git does not know. A linked one is known.
- **Repair (tried in a throwaway copy):** also pass to `repositoriesUnder` every file of the target (not its links) that is a folder now. The run then stopped with everything in place, both layouts; `kept.test.ts` 37 of 37. A test is needed.
- **How likely:** very unlikely (the person has to use the very name of a file). It is a blocker because the loss is complete and the note is wrong.

## Fix later

1. **No test notices if the hard reset loses its branch check. CONFIRMED.** With the check removed from `resetHard`, 2,818 tests passed and none failed (dispatch, verify, osa, acp, mcp), and a run of mine moved the person's branch. The test "a turn is done again" switches to an older branch, so it only reaches the check in `resetSoft`. Switch to a new branch at the tip instead. The code as it is stops correctly.
2. **Line ends, folder of a larger repository. CONFIRMED** (function level). A rejected turn added `*.txt text eol=crlf`. After the redo the restored files keep CRLF, `git status` shows them changed, the shown line is refused, and the kept copy of a person's CRLF edit has LF. The note does not mention line ends. The text is not lost.
3. **A switched branch gets the person's uncommitted edits as a commit. CONFIRMED.** The person switches to their own branch during a turn and edits. KStack's leftover commit puts the edit on that branch, then stops. Nothing is lost, but the message speaks only of the AI tool's commits.

## Checked

| Check | Result |
|---|---|
| 21 kinds of uncommitted work, top and folder, left or committed by the turn (my own 84 cases; the earlier scripts are not in the repository) | 80 byte for byte, 4 stops (rightly, `assume-unchanged`) |
| Same-second edit; repository deeper down; untracked repository in the way | kept; stop; stop |
| Merge with main | the tree of `e5ef42c` equals git's automatic merge of its two parents |
| Full suite, Linux, `ec3d452` | `tests 4194`, `pass 4148`, `fail 1`, `skipped 45` |
| The failed one: `dist` was not built yet (my order). Its file after the build | `tests 1`, `pass 1`, `fail 0` |
| Types, build, test manifest, boundary | clean |
| Damage: index copy not dated 1970 | noticed (`kept.test.ts`: `pass 35`, `fail 2`) |
| Damage: no search deeper for repositories | noticed (`pass 33`, `fail 4`) |
| Damage: no branch check in `resetSoft` | noticed (both branch tests fail) |
| Damage: no branch check in `resetHard` | **not noticed** (later point 1) |
| Online, `ec3d452`, run 51910699064 | 7 of 7 jobs passed, Linux and Windows (test counts not read) |

## Not checked

Real AI tools, a Mac, Windows by hand, T3 Code, submodules, Git LFS, a very large repository, Stop during a redo. Carrying a stopped build on and combining parts: code read and suite run, no cases of my own.

**Decided without the owner:** the repository loss blocks although it is rare; later points 2 and 3 do not, because the text survives.

MERGE VERDICT: NO
