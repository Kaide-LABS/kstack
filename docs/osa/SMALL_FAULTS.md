# Four small faults (branch `fix/small-faults`)

Fake AI tools only. Fault 4 and parts of 1 and 2 were repaired a second time after a review; the test counts and runs are in `SMALL_FAULTS_2.md`.

## 1. The check for a planted commit failed by chance

**Cause.** The test searched the whole chat answer for `ffff`. The answer holds real commit hashes (one in full) and the temporary folder's name. Shown with a commit whose date was picked to give a hash ending `ffff4a`: the old check failed with nothing planted. My estimate is about 2 runs in 100. The log of the macOS failure was not seen.

**Before / after.** Now the folder is taken out, and every hash of 4 or more characters (the fewest git takes) must be the start of a real commit of that repository; forced options are searched in the same text. Planting the commit, a forced option or the name `ffffffff` into the product failed the tests each time.

## 2. Watchdog tests depended on the machine's speed

**Cause.** A real clock turns any pause over the 400 ms stall window into a stall, whether the fake or the test process paused. AC1, AC2, AC4 and AC5 had the same weakness as AC6.

**Before / after.** AC6, AC2 and AC4 now move the watchdog's clock themselves, one step per output, seen file change or seen commit. AC1 starts it at the first output, AC5 at the first sight of the child, and AC5 fails if that never came. The product is unchanged. With every fake made to pause 1.5 s, the old AC1, AC2, AC4, AC5 and AC6 all failed and the new ones all passed. Breaking the product (output, file changes or the child window ignored) still failed AC6, AC2 and AC5; commits ignored fails AC4.

## 3. The pushed prompt contradicted itself

**Cause.** The reply format gave each proposal 6 fields plus one; the push text then asked for 6 more.

**Before / after.** With the push on, the format names all of them and counts 12; the example says it leaves 6 out. With the push off a new test holds a hash of every debater prompt, taken before the change. `ATTRIBUTION.md` now states move-37's bar and the renamed axis correctly.

## 4. README sentences taken for text aimed at an AI

**Cause.** The last "remote-exec" pattern: `run|execute|paste|pipe`, then within 40 characters `this|the following|these command|script|one-liner`. Here it matched "run the doctests by running the following command".

**Before / after.** The words cannot tell a README from a planted order, so the rule itself is unchanged: such a line is still cut out. A narrower rule was tried and taken back, because it let planted text through. What changed is what the person is told. The rule now has its own name, `command`. A line that only this rule found is no planted instruction in the report, no unconfirmed claim and no reason for the verdict "issues"; the report ends with one line such as "3 lines that looked like commands were left out of the web material; see .osa/runs/<run>/events.jsonl." If any other rule also finds the line, the warning stays as it was.

## Not tried

macOS and Node 24 (where faults 1 and 2 were seen). Any real model. AC3 is unchanged: it tries again when its fake was silent too long, but a pause of the test process alone could still fail it.
