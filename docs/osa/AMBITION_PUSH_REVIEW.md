# Review: the ambition push (`feat/ambition-push` at `a8248c7`, against `join/four-fixes`)

Fake models only. No paid call.

## Blockers

None found.

## Fix later

1. **SUSPECTED: the pushed prompt contradicts itself.** The text before it says a reply may have no field the format does not list, that other fields are thrown away, and that each proposal has 6 fields plus one (`spec-discussion-prompts.ts:93,119,190`). The push then asks for 6 more. A real model may leave them out. That costs one more call per debater, and then the fields are dropped with a warning. Say the extra fields in the format itself when the push is on.
2. **The scope ban is only an instruction.** The pushed plan itself goes to the spec. Whether a real model stays in scope is untried (the build report says so).
3. A pushed debater with no `proof` or `invariant` stays and can win; the writer then sees `(none given)`. Without the push it is dropped. This is documented.
4. `ATTRIBUTION.md` overstates move-37 a little: its bar is "a step change", with "~10x" as one example. It does not say that move-37's "change the product rule or SLA" axis became the narrower `remove-seam`.
5. `moves.json`, rejected ideas included, is committed with the spec, so a builder that reads the repository can see it. A light run skips the push without a message.
6. One Windows job failed online on `88efb2d`; the failing test is unknown. The public API shows success for `347133b` and `a8248c7`.

## Checked

| Run | tests | pass | fail | skipped |
|---|---|---|---|---|
| Full suite | 4136 | 4090 | 1 | 45 |
| `watch-e2e.test.ts` after `npm run build` | 1 | 1 | 0 | 0 |
| New push tests | 19 | 19 | 0 | 0 |
| Discussion, golden baseline, domain, project settings | 283 | 283 | 0 | 0 |

- The one full-suite failure was "`dist/cli/main.js` is missing": I had not built. I did not rerun the whole suite after building. Typecheck exit 0; `manifest ok: 377 test files`.
- **Off is as before:** base and branch, whole fake runs without the build stage (no setting, disabled, 2, 3 and 4 debaters, a run cap). Prompts, events, files, committed tree and report were equal with a fixed clock, after masking random ids and names, hashes made from them, and durations. Default and empty config equal. `push: false` equals no key. Notes written by the base replay on the branch with 0 calls (2, 3, 4).
- **Reach:** the push text is only in the brainstorm prompt. The new reply fields reach no later prompt, spec or criterion.
- **Kill and resume**, push on, with missing fields, planted text and a fake key in replies: killed at every call (9, 13, 16 points for 2, 3, 4 debaters), all resumed to the same spec, `moves.json` and settled points; a third run made 0 calls. The planted text and key were not in the notes I read.
- **Budget:** estimate on/off 81,412/78,694, 116,327/112,250, 151,242/145,806 (2, 3, 4). The run cap guard counted and refused calls; a small `maxTokens` stopped after step 1. A retry is not in the estimate (documented).
- A project file that alone turns the push on is listed as a weaker setting. 19 ordinary push-field sentences were not taken for planted directives.
- **Damage tests:** 6 of 7 noticed. Leaving the push keys in the reply before the format check failed no test; by reading, the strict format removes them anyway.
- **Sources** (a helper agent cloned both): both MIT with the copyright lines as credited; the named commits and files exist. A search for shared runs of 4 or more words found one in the push text ("mechanism from another field"). No sentence is copied; the axis list follows move-37 closely and is credited.
- **Not asked for:** nothing of substance. The extra warning, events and `axis` field are disclosed.

## Not checked

Any real model, so not the push's worth or its reply rate. macOS, Node 24, online job logs. A run with the build stage. A light run or a pipeline-level resume with the push on beyond the existing tests. The build report's note about memory on the build machine.

MERGE VERDICT: YES
