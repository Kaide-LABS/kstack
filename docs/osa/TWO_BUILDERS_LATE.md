# The late repairs of the two-builders review, joined with main

26 December 2026. Branch `join/two-builders-late`: `main` (`31496f5`) and `3bc44df`, one real merge. **The commit that may be merged is `546b212a8910dce4dd591de4900d852026d99c2d`.** This report comes after it and changes no code. Only stand-in AI programs ran.

**Came over.** The chat's last message, also of a stopped build, names a weakened, switched off or never written common test, and a person's change that kept the build from going back. While building, the chat says once why parts are built one after the other, and that a repair is done again. A test run that found no test or could not start no longer hides a missing common test. New here: at a usage limit in one half, the chat says that the tool is limiting requests. Main's stricter tests stay, and so does one lock test that the review branch had removed.

**The lock: `3bc44df` was not safe, so it came over changed.** It took "nobody has this process number" as proof that the holder is gone, and it dropped main's rule about another computer's lock. Main had the first fault too: a living build in another container with the same computer name lost its lock after 7 ms in a real trial. Now only a lock that is certainly from this start of this computer and this container is free at once. Any other is held while its holder touches it. In the Windows case the number is looked up again, then 30 seconds of silence are needed. If the system cannot tell when a process began, and the number stays in use, the lock is kept. In real trials the living build kept its lock, and a killed one's was free after 30 seconds.

**The red test: the test was wrong, not the product.** Research calls of one batch run side by side, and the test expected a fixed order. Under load the old test failed 1 of 240 times, with the same message as online. It now checks what is chosen and the order of the results: 300 of 300 passed.

**Tests.** Types pass. Full suite in 4 parts: 4,524 tests, 4,478 passed, 46 skipped, 0 failed (one test needs the compiled program and passed after `npm run build`). I broke the new code on purpose in 16 places, and a test failed each time. Online: [run 51990231379](https://github.com/Kaide-LABS/kstack/actions/runs/51990231379) is green on Ubuntu and Windows, Node 22; macOS and Node 24 did not run.

**Fix later**
- A build in another container, or on another computer of the same name, that is paused for over 30 seconds can still lose its lock: from outside it looks like a dead one. Main has this too.
- Locks of very old versions, and copies of one running virtual machine, cannot be told apart from local ones.
- After a restart of the computer, a left-over lock takes 30 seconds to become free, one after the other for each half.
- The Windows case was tested with a simulated process number, not a real reused one.
- The other open points of the join report.

MERGE VERDICT: YES
