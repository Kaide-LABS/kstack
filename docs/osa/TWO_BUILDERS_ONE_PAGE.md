# Two builders on every project: the short version (corrected 2026-12-26)

This is still a plan; nothing has been built. A second reader checked it. The idea is good. The promise was too big and the first version too large.

**What changes for you**

- On larger jobs KStack already uses two builders, one after the other. In future they work at the same time where the job allows it. Small jobs keep one builder.
- KStack then joins the two halves, runs all tests and lets one builder repair what does not fit. One reviewer still checks everything, as today.
- It will work with one AI provider. Where two builders cannot work at once, KStack says why in one sentence.

**How much faster?** Your 17 real plans took about 22 hours. The savings are estimates, not measurements.

| | First step | After the second step |
|---|---|---|
| Clearly faster, of 17 | **5** | **11** |
| About the same / slower | 12 stay as today | 4 / 2 |
| Time saved, expected | about 2 hours (9%) | about 3 hours (15%) |
| Time saved, bad case | about 1 hour (5%) | about 1 hour (4%), and 8 of the 17 get slower |

- The earlier page said 5 hours. That assumed that two builders never slow each other down, and half of it came from plans whose times had been filled in by guess.
- If one half must be built again, that job loses about half an hour, sometimes more than an hour. Two of those wipe out the bad-case gain.
- "All projects" is not true at first. A brand-new project mostly has to wait for the second step.

**Extra cost:** about 13% more AI use on the jobs of the first step, about 20% later (guesses). You reach a subscription limit sooner.

**The risks**

- The halves may not fit together. All tests run on the joined work, and one reviewer sees all of it.
- The repair could "fix" a test instead of the fault. It will be forbidden, and the reviewer gets a list of every changed test.
- Two builders on one computer or one account may slow each other down. Nobody has measured this on a real job.

**What to decide**

1. **Build the smaller first step?** It reuses the joining, testing and repairing that KStack already has. *I suggest yes.*
2. **Pay for the $2 trial?** *I suggest no.* With three tries it could pass or fail by luck. Instead, repeat KStack's own safety check (it cost $0.14 last time; allow up to $1) and use two builders on your next five larger jobs. KStack records the times.
3. **When to stop?** *I suggest:* go on to the second step only if at least 3 of those 5 jobs save 15% or more and no fault from the joining slips past the review.
4. **Switch it on for everyone?** *I suggest no, not yet.* Let people choose it.
