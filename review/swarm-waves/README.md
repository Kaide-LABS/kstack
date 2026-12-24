Scripts of the review of `feat/swarm-waves` (report: `docs/osa/SWARM_WAVES_REVIEW.md`). No model is called; builders are fakes.
`NEW` is a checkout of e51ed89 with `npm ci` done, `MAIN` one of 729d347 with the same `node_modules`.

- `node probe-waves.ts NEW`: bad and good plans, and every graph of 2 to 5 parts (about 25 s)
- `node probe-clock.ts NEW`: the recorded clock against the fake's own times, 12 situations
- `bash probe-versions.sh NEW MAIN`: cancel or kill, then resume, with each pair of versions
- `bash mutants.sh NEW SCRATCH MAIN`: 17 ways to break the change, and whether a test notices
- `bash merge-check.sh MERGED BRANCH`: build, type checks, tier check and touched tests of a trial merge
- `keep-tmp.mjs`, `compare-records.mjs`: keep the files two versions leave after the same tests, then compare them

`probe-versions.sh` with `kill` leaves a fake builder process behind (`node -e setInterval...`); end it by hand.
