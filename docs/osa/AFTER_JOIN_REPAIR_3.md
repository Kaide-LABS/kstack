# Third repair of `fix/after-join`

Last code commit `e5ef42c`, the merge of `origin/main` (`b1c4299`) into the branch, with no conflicts. Fake AI tools only.

| Fault | Before | After |
|---|---|---|
| **Blocker:** edit in an `assume-unchanged` file the turn did not touch | overwritten | stop. The reviewer's line works at the top and in a folder. A deleted file of this kind also stops; so does a `skip-worktree` edit that the resume copy would write over |
| 1. Edit of the same size in the same second | not kept | kept: the copied index is dated 1970, so git compares every file's content |
| 2. Your repository inside a folder that is in the way | deleted | stop, also with no commit in it or deeper down |
| 3. The shown line ends in conflicts | not said | says conflicts are likely, and shows `git show <ref>:<file>` |
| 4. Line ends change | silently | raw bytes are kept too; the warning names the files and shows the `cat-file` line |
| 5. A branch you switched to | moved | not moved: stop, naming both branches and the `git switch` line |

**Decided:** an AI tool that switches branches itself now stops the build too. Carrying a build on works as before.

**Tests, as printed**

| Run | Result |
|---|---|
| Kept-commit tests on the old code | `tests 37`, `pass 19`, `fail 18` |
| Branch tests on the old code | `tests 2`, `pass 0`, `fail 2` |
| Full suite, Linux, `e5ef42c` | `tests 4194`, `pass 4148`, `fail 1`, `skipped 45` |
| The failed one (a stall timing test, under load), its file alone | `tests 16`, `pass 16`, `fail 0` |
| Types, build, test manifest, boundary | clean |
| Online, run 51903289075 | 7 of 7 jobs passed, Linux and Windows (counts need a sign-in) |

The older docs commit `7ccffa4` had one red Windows job (run 51886970046); its log needs a sign-in, so the cause is unknown.

**Not tried:** the reviewer's 84-case set; a Mac; real AI tools; T3 Code; Git LFS; submodules; a very large repository (a redo now reads every tracked file); typing the shown lines in PowerShell or cmd; `core.ignorestat`; a file dated 1970; a turn that itself changes `.gitattributes`.
