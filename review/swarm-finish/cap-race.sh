#!/bin/sh
# Usage: cap-race.sh <checkout with node_modules>   (edits a throw-away copy only)
# Shows that the CI failure of "the token cap is one total for the parts" is a race in the test that is on main too:
# when one part is slow to START its second turn, the other part's second turn passes the cap first, the slow turn is refused by the
# check BEFORE the slot is asked for (run-loop.ts refuseIfCapReached), and only 3 slots are ever requested.
set -e
t=$(mktemp -d); cp -r "$1/src" "$1/package.json" "$1/tsconfig.json" "$t"/; cp -r "$1/scripts" "$t"/ ; ln -s "$(realpath "$1/node_modules")" "$t/node_modules"
node -e '
const fs=require("fs"),f=process.argv[1];let s=fs.readFileSync(f,"utf8");
const a="    const attempt = (index: number, retryNote: string | null, reopenSession?: TurnSession) => {\n      refuseIfCapReached(index);";
if(s.split(a).length!==2) throw new Error("anchor not found");
s=s.replace(a,"    if (deps?.partLabel !== undefined && String(config.run_id).endsWith(process.env.SLOW_PART ?? \"-\") && turnIndex === 1) await new Promise((r) => setTimeout(r, 3000));\n"+a);fs.writeFileSync(f,s)' "$t/src/dispatch/run-loop.ts"
cd "$t"
SLOW_PART="$2" node --test --test-name-pattern="the token cap is one total for the parts" src/dispatch/parts-limits.test.ts | grep -E "^(not )?ok|!==|slot:" || true
rm -rf "$t"
