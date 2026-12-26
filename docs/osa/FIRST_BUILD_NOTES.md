# First build notes: four repairs

26 December 2026, branch `fix/first-build-notes`, made from `a1b6a6e`. **Commit to review: `970cc725eb24d2211c646b5b0e29acfd3d94255f`.** This page comes after it and changes no code. Only stand-in AI programs ran.

**1. False alarms about passwords**
- Before, in the log and the research notes: `total_input_[redacted:a credential assignment] + cache_creation_input_tokens + input_tokens`. After: the line as it was written. The same holds for the other examples.
- The planted sets are in `src/util/redact-planted.test.ts`:

| | Before | After |
|---|---|---|
| Harmless texts hidden by mistake (of 32) | 24 | 0 |
| Secrets that got through (of 72) | 1 | 0 |

- The one that got through was a secret in JSON quoted inside JSON. All older redaction tests pass unchanged. When KStack is not sure, it hides.
- A real key is now one line for the whole run: "Something that looks like a password or key (a GitHub token) showed up in what was written by claude-code in phase 1 (3 times). KStack hid it in its log. If you did not put a real password or key into the project, there is nothing to do."

**2. The end summary**
- Before: every choice, more than 25 lines "(you confirmed this risky one)", and the whole note of each stage. An example I made in the size of the first build had 2,275 words. After: 313.
- It now begins with what was built, how to start it, whether the tests passed, what to look at and what is uncertain. At most five choices stay, then one sentence: "All the choices, also the 27 risky one(s) you confirmed, are in `runs/<id>/choices.md`." What a stage decided is in its own note, which is named.
- The section headings are the same, so programs that look for them go on working. New: "What is uncertain". The raw decisions of the spec moved from "For engineers" to `choices.md`.

**3. When carrying on cannot help**
- Before: "Reply `continue` to carry this build on from where it stopped." After, for example: "**`continue` cannot help here:** one of the two builders failed for good (...), and KStack does not run a failed builder again. What was built is kept. To go on, start your message with `new:` and say what you want built."
- When the person can mend it, the step is named first, for example: "Set the reviewer back to claude-code in `osa.config.json` (now: codex-cli). Then reply `continue`."
- Stops while joining, before: "One of the AI tools stopped the build on purpose". After: "The work of the two builders could not be put together and checked, so the build stopped. Everything they built is kept."

**4. The silent wait**
- Before: up to 30 seconds of silence. After, once: "KStack was cut off here before and left a lock behind, which keeps two builds from working in one folder. It is checking that no other build still uses it. This can take half a minute, or a little longer if two builders were at work. Then it goes on by itself; you do not have to do anything."

What counts as an approval is unchanged.

**Tests.** Types pass. Full suite in 4 parts side by side: 4,542 tests, 4,496 passed, 46 skipped, 0 failed. I undid each repair in turn, and its new test failed each time. Online: [run 52010629325](https://github.com/Kaide-LABS/kstack/actions/runs/52010629325) is green on Ubuntu and Windows, Node 22. That is the branch run (quick tests and those the change touches); macOS and Node 24 are not part of it.

**Open**
- A plain word after `token:` is still hidden, also in a harmless sentence. A value made only of names of token fields (`tokens = contextWindow`) is not hidden; after the review of 26 December it is hidden again when the name is that of a key (`token = contextWindow`, `access_token = ...`).
- The stops in point 3 are known by KStack's own sentences. Only the failed builder was played through in the real chat program; the others were checked with their texts. A stop nobody listed still says "Reply `continue`". (The review took some stops off the list, because `continue` does help there: see FIRST_BUILD_NOTES_REVIEW.md.)
- The five choices are picked by an AI tool. If that call fails, the first five risky ones stand there instead, as you confirmed them.
- The new wording was not tried in a real build with real AI tools.
