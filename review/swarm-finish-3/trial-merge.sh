#!/bin/bash
# Usage: trial-merge.sh <repository> <empty scratch directory> <branch>   Merges origin/<branch> into origin/fix/swarm-finish in a scratch worktree (nothing is pushed),
# settles the two known text conflicts as the report says, then runs the type checks, the tier check, the boundary check and the tests either side touched.
R=$1; D=$2/${3//\//-}; git -C "$R" worktree add -q --detach "$D" origin/fix/swarm-finish || exit 1; cd "$D" || exit 1
git -c user.name=r -c user.email=r@localhost merge --no-edit "origin/$3"; echo "conflicts: $(git diff --name-only --diff-filter=U | tr '\n' ' ')"
python3 - <<'P'
import re
for p, keep_ours, glue in (("scripts/test-tiers.json", True, '      "reason": "measured"\n    },\n'), ("src/dispatch/parts-limits.test.ts", False, "")):
    s = open(p).read(); open(p, "w").write(re.sub(r'<<<<<<< HEAD\n(.*?)=======\n(.*?)>>>>>>> [^\n]*\n', lambda m: (m[1] + glue if keep_ours else "") + m[2], s, flags=re.S))
P
git add -A; git -c user.name=r -c user.email=r@localhost commit -qm trial; npm ci >/dev/null 2>&1; npm run typecheck && npm run test:tiers && npm run build && node src/cli/main.ts doctor --boundary; echo "checks: exit $?"
node --test --test-reporter=tap --test-concurrency=2 $(git diff --name-only --diff-filter=AMR "$(git merge-base origin/fix/swarm-finish "origin/$3")"..HEAD | grep '\.test\.ts$') | grep -E '^not ok|^# (tests|pass|fail|skipped)'
