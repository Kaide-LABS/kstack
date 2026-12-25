# Review of the repair of `join/four-fixes`

Head `7ec0d59`, changes since `29101d8`. Fake AI tools and harmless planted files only; nothing was spent. Scripts: `review/join-repair/`.

**Not ready for `main` as it is.** The blocker of the last review is closed, but a copied project can still start its program before the approval, and the online run for the head is red. The branch is still safer than `main`.

## Blockers

**1. A project's program runs before the approval, in KStack's own git calls. CONFIRMED** (`real-runs.ts`). A filter or hook name in `.git/config` holds a byte that is not UTF-8. KStack reads it as another name, so its "off" switch misses.

| Starts before the approval was answered | Chat | Terminal | MCP plan and spec |
|---|---|---|---|
| Filter | 1 | 1 | 0 |
| Hook in the settings | 33 | 33 | 0 |

The same on `29101d8` and `main`: the repair did not cause it. **Smallest repair:** run nothing when such a name is not valid UTF-8. I tried one line in `repositorySwitches` on a copy: KStack's own calls then started nothing (`doors.ts`). An AI tool's git still did, so starting the AI tool must be refused too.

**2. An AI tool's own git still starts project programs before the approval. CONFIRMED with a stand-in tool; no real tool was tried.**

- `diff.external` and `textconv`: on `git diff`, `log -p`, `show`, `blame` (`doors.ts`).
- A hook in a submodule's settings: on `git status` (`subhook.ts`). `PLANTED_PROGRAMS_FIXES_2.md` says hooks are off there; they are not.
- A submodule's filter on `git status`: already listed as a limit.

**3. The online run for the head is red. CONFIRMED:** run 51775728964, Windows part 3 of 3 failed. The head adds only a document to `b6d8cea`, which passed (run 51772820539), so a test is probably unsteady. Which one is **unknown**: the log needs a sign-in.

## Fix later

- No test notices if the random name in `GIT_ALLOW_PROTOCOL` becomes a fixed one.
- A submodule with a changed file stops the build partway. `main` does the same.

## Checked

- **Closed:** with `doors.ts`, no start in KStack's calls for includes, `includeIf`, worktree settings, alternates, hooks, monitor, signing, pager, editor, aliases, remote helpers, `ext::`, ssh, upload and receive programs, bundle address and missing files in partial clones. A submodule's filter no longer runs in KStack's calls (`submodule.ts`; on `29101d8` it did).
- **Ordinary use** (`ordinary.ts`): clean, with an uncommitted change and complete partial clone: runs finish as on `29101d8`. After the approval `cat-file` (fetching a missing file), `ls-remote` and `fetch` work; before it they are refused.
- **One intended change:** a partial clone missing a needed file now stops before the approval. The message is clear, and its `git fetch --refetch --no-filter` did fetch the missing file.
- **Formerly unsteady test** ("several builders in a folder of a larger repository"): 20 of 20 passed while the full suite ran.
- **Full suite:** `tests 4116`, `pass 4071`, `fail 0`, `cancelled 0`, `skipped 45`, `todo 0`.
- Types and build clean; `manifest ok: 376 test files`; `boundary: 269 file(s) scanned, 0 violation(s)`.
- **Damages** (`planted-git` and `planted-transports`, 21 tests each time):

| Damage | Noticed |
|---|---|
| The no-fetch variables are not set | yes, `fail 3` |
| `status` looks into submodules again | yes, `fail 1` |
| No message about missing history | yes, `fail 6` |
| A fixed name in `GIT_ALLOW_PROTOCOL` | **no**, `pass 20`, `fail 0` |

## Not checked

Real AI tools; a Mac; Windows here; an older Git (only 2.56.1); git-lfs, including its own transfer and extension programs; the code index program; MCP after the spec is shown for blocker 1.

MERGE VERDICT: NO
