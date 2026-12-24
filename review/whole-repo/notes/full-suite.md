# Full suite, run once at 729d347 (npm test)

# tests 3691
# pass 3651
# fail 2
# skipped 38
# duration_ms 353417.046408

Failures:
not ok 353 - compiled dist/cli/main.js serves watch and status --json from a temp run folder
not ok 887 - real processes: a spinning grandchild is killed with the turn's process group, and an unrelated process is left alone

353: dist/cli/main.js is missing: run npm run build first (src/cli/harnessify/watch-e2e.test.ts:12)
887: 'the spinning process was killed' true !== false (src/dispatch/no-progress-stop.test.ts:229); failed again when the file was run alone in this container.
