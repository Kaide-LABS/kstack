#!/bin/bash
# Usage: remove-one-rule.sh <branch-checkout with node_modules>
# Takes one rule at a time out of a throw-away copy and runs the tests that should notice. "fail 0" means no test guards that rule.
B=$(realpath "$1"); T=$(mktemp -d); cd "$T" || exit 1
one() { # name file old new tests...
  local n=$1 f=$2 o=$3 w=$4 d="$T/$1"; shift 4; mkdir "$d"; cp -r "$B"/{src,scripts,bench,docs,package.json,tsconfig.json} "$d"/; ln -s "$B/node_modules" "$d/node_modules"
  O="$o" W="$w" node -e 'const fs=require("fs"),p=process.argv[1],s=fs.readFileSync(p,"utf8");if(!s.includes(process.env.O))throw new Error("anchor not found");fs.writeFileSync(p,s.split(process.env.O).join(process.env.W))' "$d/$f" || return
  (cd "$d" && node --test --test-concurrency=1 "$@" > "$T/$n.log" 2>&1); echo "$n: $(grep -E '^# fail' "$T/$n.log") $(grep '^not ok' "$T/$n.log" | cut -c1-100)"
}
J="src/osa/extract-json.test.ts src/osa/intake.test.ts"; G="src/osa/untrusted-prd-mention.test.ts src/osa/untrusted.test.ts"; I=src/osa/intake.ts; U=src/osa/untrusted.ts
{ one cutoff $I 'if (cutOff !== null && cutOff.start' 'if (false && cutOff !== null && cutOff.start' $J
  one same-object $I 'v === first || sameJson(v.value, first.value)' 'v === first' $J
  one several-in-block $I 'if (perBlock.includes("several")) throw several(" in one block");' '' $J
  one broken-prose $I 'const prose = broken === null ?' 'const prose = true ?' $J; } &
{ one list-words $U '!TURNS_THE_LIST.test(line) && ' '' $G
  one points-back $U '(direct && POINTS_BACK.test(l))' 'false' $G
  one points-ahead $U 'if (POINTS_AHEAD.test(l) && !SCOPE_HEADING.test(l)) return false;' '' $G
  one next-heading $U 'return !TURNS_THE_SECTION.test(l) || SCOPE_HEADING.test(l);' 'return true;' $G
  one unreadable $U ' && !UNREADABLE.test(line)' '' $G
  one cap-after-slot src/dispatch/run-loop.ts ', refuseAfterAcquire: () => refuseIfCapReached(index)' '' --test-name-pattern='token cap is one total' src/dispatch/parts-limits.test.ts; } &
wait; rm -rf "$T"
