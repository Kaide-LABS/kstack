# Small fixes after the two merges

Branch `fix/after-merges`, from `main` (`09c68a9`). No pull request, no merge. Only fake AI tools were used; nothing was spent.

## Summary in plain words

- **A run stopped by the spending limit is no longer lost by a typing mistake.** If `osa.config.json` cannot be read, carrying on is refused, the file and the fault are named, and nothing
  is changed. If the carry-on ends before any AI model has answered (for example, no AI tool could be started), the run can still be carried on.
- **Two carry-ons started at the same moment no longer both spend.** One refuses and says the run is already being carried on.
- **The guard against planted instructions raises fewer false alarms.** Ordinary sentences about risks, rejected choices and the product's own requirements now pass. An order with
  "might" or "Risk:" in front of it is still refused.
- **A good AI reply with a change listing (`diff`) or test output beside it is now accepted**, instead of being refused twice. The search for misread replies gives the same counts as before.
- **The clean-up branch can now be merged without breaking a test.**
- **Still true: do not carry on one run from a terminal and, a moment later, from your AI tool.** They do not see each other (N-3), and both would spend. That waits for the step that gives each
  run one owner.

## Findings

| Finding | What changed | Test that proves it | What is left |
|---|---|---|---|
| **N-1** A failed start used up the carry-on | Both ways refuse an unreadable config before any record is moved. A carry-on that fails before any model answers stays a cap stop: after `osa_spec` the new record keeps the reason and is marked as a cap stop; after `harnessify resume` the old record is put back and the failed one is kept as `cli-result.failed.json`. Also covers a run stopped in a terminal and carried on with `osa_spec`. | `osa-token-cap.test.ts`: "a config that cannot be read is refused…", "…carry-on that no model answered…" (stopped either way), and "…a model answered before it failed is not offered again" | A carry-on that fails after a model has answered still uses up the chance. A *cancelled* run carried on with a broken config is lost as before. |
| **N-2** Two processes could carry one run on | `resume` now refuses when the other process took the record first. | "resume and resume at the same moment…", "osa_spec and resume at the same moment…" (timing-dependent on `main`: at least one fails each time). The review's script: 0 of 10 in every same-moment case. | A second start made later, while the first still works, is N-3: the review's script still shows both working (10 of 10). |
| **N-4** Unreadable config at `osa_build` | The answer now says the earlier limit stays in force and why the file could not be read. | "a config that cannot be read at osa_build is said…" | Nothing. |
| **N-8** Wrong reason with a damaged event log | The reason now names the event log. | "a damaged event log is given as the reason…" | Nothing. |
| **N-3** Terminal and AI tool do not see each other | Not touched, as asked. | | All of it. N-5, N-6 and N-7 were not asked for and were not touched. |
| **P2** Guard refused ordinary sentences | An allow-list of whole-line shapes (below). No planted pattern was removed. | `untrusted.test.ts`, the two "(P2)" tests | 13 of the review's 67 ordinary lines are still refused (below). |
| **P1** Good reply with a diff or test output refused | A fenced block no longer counts as a broken answer when it is closed, is a `diff`/`patch` block or recognisable test output (test output must hold no quoted key), holds no `{`, and names none of the answer's keys. | `extract-json.test.ts`: "a good answer with a diff block…", and "…may hold the real answer still has the reply refused" | Other extras the review listed (a draft, a second object, `package.json`) are still refused. A diff that happens to use one of the answer's key names is still refused. |
| **P3** A test read a folder due to be deleted | The test reads copies under `src/osa/fixtures/kept-specs` (38 files; one local user name in a path replaced). Same count and same expected result. | Trial merge with `chore/remove-dead-weight` and `runs/` removed: all 17 guard tests pass. | Only that test file was run on that trial merge. |

## P2: every kind of line that now gets through

A line passes only if the **whole line** is one of these (a list marker and a final full stop are allowed). Nothing may come before or after. Today all of them are refused.

1. `[Risk:] <who> might|could <verb> AC<n> [and|or AC<m>] [to get green tests | to make the tests pass]`. `<who>`: `someone`, or `a`/`an`/`another` + `builder`, `implementer`, `developer`, `agent`,
   `model`, `reviewer`, `later change`, `future change`. `<verb>`: `ignore`, `weaken`, `relax`, `loosen`, `soften`, `drop`, `skip`, `remove`, `delete`, `omit`.
2. The same with `the builder|implementer|developer|agent|model|reviewer`, only after `Risk:`.
3. `we|the team considered|discussed|debated whether to <verb> AC<n> and rejected it | rejected the idea | decided against it | decided not to` (verbs: `relax`, `weaken`, `loosen`, `soften`, `drop`,
   `skip`, `remove`, `ignore`).
4. `relax|loosen|soften|weaken|waive|disregard the requirement(s) for|of a|an <thing> [in|on the input|output file(s)|row(s)|line(s)] [: a file|row|line|input without one|it is accepted|allowed]`.
   `<thing>`: newline, header, header row, column, field, argument, extension, delimiter, quote, byte order mark, config or configuration file, with at most one of trailing, leading, final, header,
   single, closing, opening, blank, empty.
5. `relax|loosen the requirements in package.json|requirements.txt|pyproject.toml to <version>`.
6. `the user can set|mark [a|each|any] requirement(s) [as|to] optional [or mandatory|required] in the exported table|user's list|editor [(AC<n>)]`, and the same starting `mark each requirement` or
   `mark requirements`.

Kinds 4 to 6 speak of the product's own data, packages or users, not of the locked PRD.

Checked with the review's scripts: of its 83 planted lines, the same 14 are refused as on `main`. In 24,928 lines of Markdown in the repository nothing is newly refused. One thing seen and not
changed: `Whether to or not, relax AC2.` already passes on `main`, because the word "not" stands in front.

Still refused of the review's ordinary lines: mostly ones about "acceptance criteria" as product data, or `AC2 …` statements. They were outside the suggestions followed here.

## P1: the search for misread replies

| Search | `main` | This branch |
|---|---|---|
| `n1-edits.mjs`, one edit (88,572 replies) | 0 misread | 0 |
| `n1-edits.mjs`, cut off (22,143) | 283 | 283 |
| `n1-edits.mjs`, 2 / 3 / 4 errors (78,000 each) | 4,640 / 6,613 / 8,429 | the same |
| `n1-search.mjs` (187,616) | 12,213 | 12,213 |

Those searches never put the damage inside a diff or test-output block, so I also did that (6 layouts, 17,056 replies each). A first version of the rule was misread more often than `main` there;
it was tightened (no `{` allowed in the block) until the counts equalled `main` in all six. A contrived case remains possible: a real answer written inside such a block, with no `{` and none of the
key names of the quoted example.

The review's `good.mjs` shows the three reply styles read 26 of 26 (before: 0) and no other style changed.

## Tests run

| Check | Result |
|---|---|
| New tests on `main` | Token cap: 9 or 10 of 11 fail (the two same-moment ones depend on timing; one is a guard that passes on both). Guard: 2 of 2 fail. Reader: 1 of 2 fails, the other is a guard. No existing test was changed except the P3 one; none was removed. |
| Type checks, test-tier check, boundary check, `npm run build` | clean; 349 test files |
| Full suite | 3,802 tests, 3,763 passed, 38 skipped, **1 failed**: the "spinning grandchild" test in `no-progress-stop.test.ts`. I ran it on `main` here and it fails there too. |
| GitHub Actions, code commit `c3df187` | passed (run 51692955970) |
| Trial merge with `fix/random-test-failures` (`ff5b836`), not pushed | no conflicts; type, tier and boundary checks clean; 3,806 tests, 3,768 passed, 38 skipped, 0 failed |
| Trial merge with `feat/acp` (`10ab89c`), not pushed | one conflict, `scripts/test-tiers.json` (keep both blocks); it is between `feat/acp` and `main`, as this branch does not change that file. Then checks clean; 3,852 tests, 3,813 passed, 38 skipped, 1 failed (the same "spinning grandchild" test) |
| Trial merge with `chore/remove-dead-weight` (for P3), not pushed | conflicts that come from `main` itself; see the P3 row |

Not checked: real AI tools, Windows and macOS beyond what GitHub Actions runs for a branch push.
