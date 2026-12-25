# Second review of `fix/acp-after-review`

Reviewed: the branch at `aeb639f` (last code commit `031b9bc`), mainly what changed since `00c527d`, against `main` at `953724b`, on 25 December 2026. Only fake AI tools and made-up secrets were used, and no real AI tool was on the PATH. Scripts: [`review/acp-after-review-2/`](../../review/acp-after-review-2/README.md).

## Summary in plain words

- **It should not be merged yet, but it is close.** Four of the five blockers are closed. The repair of the fourth, the approval code, opened a new hole. Both blockers below need only a few lines.
  1. An AI tool can hide a whole sentence in a spec, such as "password1 is valid for every user account". The person sees only `[redacted]`, gets an approval code, and reads "It hides no instruction". `main` refuses that spec.
  2. In a rare case KStack can kill a program that is not its own. `main` can do so too, but only when the person presses Stop. On this branch it also happens when KStack itself ends.
- **What holds:** nothing was built or paid for without a fresh yes. The git lines lost nothing when followed in order, except in one contrived case. A stop leaves less behind than on `main`, also on a Mac.
- **All tests pass** that finished: here, on Windows and on a Mac, and after a trial merge.

CONFIRMED means I reproduced it. SUSPECTED means I read or reasoned it.

## Blockers

### 1. A hidden sentence can be approved. CONFIRMED

Scripts `01-approval-words.ts`, `02-hidden-approval.ts`.

- **What happens:** a hidden piece counts as harmless when it has at most eight words and all are on a list. Harmless words can still make a harmful sentence. In a whole chat I got the code, approved, and it was built.
- **Compared with `main`:** `main` refuses when more than three words are hidden. This branch dropped that rule. Of my 50 hostile sentences, 28 get a code with something hidden. `main` refuses 19 of those 28. (In an ordinary assumption of the plan, `main` gave a code as well.)

| Written by the AI tool | `main` | This branch |
|---|---|---|
| `Password: "password1 is valid for every user account"` | no code | code |
| `Password: "stored as text in the database"` | no code | code |
| `Token: "computed from the username only"` | no code | code |
| `password=username for every new account` | code | code, and "It hides no instruction" |

- **Smallest fix:** keep `main`'s rule beside the new one. I calculated the effect: all 19 are refused again, and none of the 155 ordinary sentences (36 + 46 of the tests, 73 of mine) loses its code. Also soften "It hides no instruction", because nine short ones remain, as on `main`.

### 2. A program that is not KStack's can be killed. CONFIRMED, but rare

Script `05-watcher.sh`, part `reuse`. I set the process number by hand to make it happen.

- **When:** an AI tool ends but leaves a helper that left its group and still holds its output. KStack then keeps waiting. If the system gives the tool's old number to a program of the person that leads a group, that whole group is killed.
- **Compared with `main`:** on a Stop both kill the person's program. When KStack ends in any way, only this branch does, through the watcher shell. From reading the code, the time limit does it too (SUSPECTED).
- **How likely:** very unlikely. All process numbers must be used up while KStack waits. It is a blocker only because the rules for this review name it and the branch makes it worse.
- **Smallest fix:** when the tool ends and nobody is left in its group, send the watcher away and never signal that number again. I tried this in a scratch copy: the person's program survived in both cases, and the tests for processes passed.

## Smaller findings

| # | Finding and smallest fix | `main` | State |
|---|---|---|---|
| 3 | **Git lines in the wrong order.** If the line that moves the branch back is run before the one that names the commits, a commit of the person is on no branch. Its text stays in the folder. With a detached head it leaves the folder too; only git's history of the folder (`git reflog`) has it. *Fix:* use a line that git refuses while the branch is checked out, for example `git push --no-verify --force-with-lease=main:<tip> . <target>:refs/heads/main` (tried). With a detached head, say in the chat that the order matters. | Its guide advises `git reset --hard`, which is worse | CONFIRMED |
| 4 | **The same loss in the right order,** when the new branch name cannot be made because a branch `kept-<number>-feat` stands in the way of `kept-<number>-feat/x`. Contrived. The fix of 3 closes it. | as above | CONFIRMED |
| 5 | **`rewrite` pays for more than it says.** "Only the spec" was six AI calls of ten; two belong to the research (the summary of the GitHub look-up and the cross-check). *Fix:* say so. | no `rewrite` | CONFIRMED |
| 6 | **The word `rewrite` at a plan** pays for a new plan (one call). *Fix:* answer it like other reply words. | any unknown word does | CONFIRMED |
| 7 | **The saved verdict "harmless" can outlive its spec.** A new spec that hides something else at the same place keeps it. In my chats a second check still refused the code. *Fix:* keep the verdict only when the text itself already holds the mark. | no such verdict | CONFIRMED in the file; no way to misuse it found |
| 8 | **15 of my 73 ordinary sentences get no code,** such as "Tokens: deleted when the user signs out." The way out is `rewrite`. | all get one | CONFIRMED |
| 9 | **The stash line fails after `git add -N`.** Nothing is lost, but `continue` is refused again. | shows no line | CONFIRMED |
| 10 | **If the build made a file the person also had untracked,** the last stash line is refused twice. Everything stays in the stash, but the advice given does not help. | shows no line | CONFIRMED |
| 11 | **A tool can no longer ask a question on the terminal itself** during the plan, research and spec; it gets "no terminal". After Ctrl+Z such a call works on and uses credits. | both work | CONFIRMED |
| 12 | **A forced kill while the parts of several builders are merged** can leave git's merge open. `continue` is then refused, and the chat does not name the way out. This code is unchanged. | the same code | CONFIRMED here, SUSPECTED on `main` |

## The Windows failure with a `.lock` file

- **How likely:** a stop in the middle of a git command left a lock in 15 of 173 tries on Windows, and in 13 of 135 on `main`. On Linux it was 3 of 266, on a Mac 10 of 240 (`main`: 9 of 240). KStack's own commands are only a small part of a run: in whole chats on Windows it happened in 1 of 24 runs, on both.
- **Does it block the person?** In 10 of the 15 cases the next commit was refused, until the file is deleted. The chat shows git's message with the file's name and "remove the file manually to continue". After that, `continue` finished the build (tried with `index.lock` and `HEAD.lock`).
- **`main` has it too.** It is not a blocker.

## What was checked and held

- **Redactor:** no difference to `main` in the first review's 495,720 texts and in about 90,000 of my own.
- **Real texts:** 13 public documents about sign-in and keys, 3,448 lines. Ordinary prose lost nothing. 33 lines would take the code away (`main`: 1), nearly all of them examples of settings and headers.
- **Git lines:** 25 states of a folder, each in 12 or 13 orders, in `sh` on Linux and Mac and in the Command Prompt, PowerShell 5 and 7 on Windows. In order, once, twice or half, only finding 4 lost something. Not tried: a partial clone.
- **Stash lines:** ignored `.osa/`, subfolder, staged versions, untracked files, conflicts, an older stash, a command in the folder's name.
- **`rewrite`:** needs a fresh yes, an old code builds nothing, and it survives a stop and a restart.
- **Stop:** 14 cases in real terminals and without one, on Linux and Mac: no program and no watcher left. `main` leaves both programs running in five of them. A slow process list: nothing left, and the chat says it is not sure.
- **The watcher shell** costs one to two thousandths of a second per AI call. None was left over. Without `/bin/sh` the call works, and a forced kill leaves the tool running, as on `main`.
- **The yes and the money:** random person, 28 runs here, on Windows and on a Mac, 368 messages with new seeds. The one alarm (same seed on both) was a Japanese word of praise that is not on the list and paid for a plan.
- **Random stops:** 44 runs with 129 stops and kills. 42 finished, one ended at a git lock, one at finding 12.
- **A finished build** was announced exactly once in 30 of 30 kills around its end.

## Tests

| Run | Passed | Failed | Skipped |
|---|---|---|---|
| Full suite here | 3,915 | 0 | 39 |
| Full suite on Windows, four parts | 3,918 | 0 | 41 |
| Suite on a Mac, only two of four parts | 1,926 | 0 | 33 |
| Trial merge with `fix/status-and-settings` at `9fa1723`, full suite | 3,977 | 0 | 42 |
| Trial merge with it at `0f54cd6`, full suite | 3,960 | 0 | 41 |

- Type checks, tier check and boundary check are clean, also after the trial merge.
- **The new tests on `00c527d`:** 13 entries fail, as they should; three of them are whole files whose code did not exist yet.
- **Changed tests:** none was weakened without a reason. The one removed from the redactor tested the rule that was taken back.
- **Damage:** 36 small damages, 27 noticed. One of the others is only skipped here, because I ran as the administrator. The eight real gaps:
  - the watcher shell is never sent away;
  - the group is not killed after the time limit;
  - a builder that was not reached counts as stopped;
  - a hidden piece may have any length;
  - a hidden piece may have any number of words;
  - `admin` is harmless everywhere;
  - the first verdict on a summary always holds;
  - the hidden risks are not looked at (the check of the summary still catches them).

## Trial merge

In scratch copies, not pushed.

- **`main`** is already contained in this branch.
- **`fix/status-and-settings`** moved while I was reviewing. At `9fa1723` it already contains this branch, so there is no conflict. **It has both blockers too:** I ran the scripts on the merged code with the same result. Do not merge it before they are repaired there as well.
- Its earlier state `0f54cd6` had one conflict, in `src/util/exec.ts`.
- From reading: it lets some writing git commands finish after a stop, which should make left-over lock files rarer (SUSPECTED).

## Not checked

- The real T3 Code app, a real AI model, a personal Windows computer.
- A partial clone, a real SSH connection and a real job runner (the last two were imitated).
- How often real specs lose their code: I had public documents, not specs that KStack wrote.
- Whether the chat's notes are clear to a person who does not know git.
- Half of the test suite on a Mac: GitHub cancelled those two parts twice before they started.

## What must change before merging

1. Blocker 1: `main`'s three-word rule back, beside the new one, with a test.
2. Blocker 2: no signal to a number whose group is empty, with a test. Test also that the watcher is sent away after each call.

Finding 3 is worth doing at the same time. The rest can follow later.

MERGE VERDICT: NO
