#!/bin/bash
# Type checks, tier check, and the tests either branch touches, in one merged copy. bash merge-check.sh <merged checkout> <other branch>
cd $1; export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
npm run -s build >/dev/null 2>&1; B=$?; npm run -s typecheck > tc.txt 2>&1; T=$?; node scripts/test-tiers.mjs --check > ti.txt 2>&1; I=$?
F=$( { git diff --name-only 729d347 e51ed89; git diff --name-only 729d347 $2; } | sed -n 's/\(\.test\)\?\.ts$//p' | sort -u | while read f; do [ -f $f.test.ts ] && echo $f.test.ts; done; ls src/osa/parallel-off-baseline.test.ts src/dispatch/parts-swarm.test.ts src/dispatch/turn-ledger.test.ts src/dispatch/run-loop.test.ts 2>/dev/null )
F=$(echo "$F" | sort -u); timeout 560 node --test --test-concurrency=2 $F > t.txt 2>&1
echo "$2: build $B, type checks $T, tier check $I ($(head -1 ti.txt)); $(echo "$F" | wc -l) test files: $(grep -E '^# (tests|pass|fail|skipped)' t.txt | tr '\n' ' ')"; grep '^not ok' t.txt; head -5 tc.txt
