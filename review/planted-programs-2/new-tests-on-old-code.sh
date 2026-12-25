#!/bin/bash
# Question 7: do the tests changed since d8bb639 fail without the fixes? new-tests-on-old-code.sh <throwaway checkout of d8bb639> <checkout of the branch>
cd "$1" || exit 1
for f in src/util/planted-programs.test.ts src/verify/git-osa-skip.test.ts src/verify/git-whole-commits.test.ts src/dispatch/provider-isolation.test.ts src/dispatch/install-share.test.ts src/osa/parallel-pipeline.test.ts src/dispatch/turn.test.ts src/verify/git-subfolder.test.ts; do cp "$2/$f" "$f"; done
# outsideState and outsideChanges do not exist there; with stand-ins the other tests of git-subfolder.test.ts can still say something
grep -q outsideState src/verify/git.ts || printf '\nexport const outsideState = async (_d: string): Promise<any> => null;\nexport const outsideChanges = async (_d: string, _b: any): Promise<any> => ({ files: [], committed: [] });\n' >> src/verify/git.ts
grep -q isRefusal src/util/program-path.ts || printf '\nexport const isRefusal = (t: string): boolean => t.startsWith("KStack did not start ");\n' >> src/util/program-path.ts
for f in src/util/planted-programs.test.ts src/verify/git-osa-skip.test.ts src/verify/git-whole-commits.test.ts src/dispatch/provider-isolation.test.ts src/dispatch/install-share.test.ts src/osa/parallel-pipeline.test.ts src/dispatch/turn.test.ts src/verify/git-subfolder.test.ts; do (node --test "$f" > "/tmp/$$.$(basename $f)" 2>&1; echo "$f: $(grep -E '^# (pass|fail) ' "/tmp/$$.$(basename $f)" | tr '\n' ' ')"; grep -E '^ *not ok|does not provide' "/tmp/$$.$(basename $f)" | cut -c1-200; rm -f "/tmp/$$.$(basename $f)") & [ "$(jobs -r | wc -l)" -ge 3 ] && wait -n; done; wait
git checkout -q -- .
