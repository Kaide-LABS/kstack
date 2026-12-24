# Stage 1

## What was built

This stage is finished. Mizan can now take one snapshot from all five approved sources and save each item exactly as it arrived, with the time it was first seen. Nothing is ever changed or deleted. Every check is logged, whether it worked or failed. It also guards against harmful or broken feeds, and a written guide now exists. All automatic checks run without the internet, and they all pass.

## What was decided

- A check counts as failed if a feed comes back empty, so an empty feed can't hide a problem.
- A check counts as failed if the computer's clock hasn't moved forward, so old items can't look new.
- Collecting stops if you choose a storage location that would be shared with the project's files, to avoid leaking data.
- The next stage starts by adding missing proof tests before any new features.

## What is uncertain

- The rule for telling apart items that share a web link has never been tested. Neither has the handling of unusual text formats.
- No one has tried it against the live sources yet. The SEC may block requests that don't identify the sender in the way it expects.
- Two tests were skipped, and the reason hasn't been confirmed.
- A very slow download has no overall time limit.
- The status command and the scheduling instructions aren't built yet.
- The same AI model that built this also reviewed it, so the review wasn't independent.
