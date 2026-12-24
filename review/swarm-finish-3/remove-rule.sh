#!/bin/bash
# Usage: remove-rule.sh <branch checkout with node_modules>   Takes nine rules out of a throw-away copy, one at a time. "fail 0" = no test guards the rule.
B=$(realpath "$1"); T=$(mktemp -d); cp -r "$B/src" "$B/package.json" "$T/"; ln -s "$B/node_modules" "$T/node_modules"; for d in runs examples evals docs; do ln -s "$B/$d" "$T/$d"; done; cd "$T" || exit 1
try() { cp "$2" /tmp/r3.bak; python3 -c 'import sys; p,a,b=sys.argv[1:]; s=open(p).read(); assert s.count(a)==1,(a,s.count(a)); open(p,"w").write(s.replace(a,b))' "$2" "$3" "$4" && echo "$1: $(node --test --test-reporter=tap src/osa/extract-json.test.ts src/osa/extract-json-search.test.ts src/osa/untrusted.test.ts src/osa/untrusted-prd-mention.test.ts src/osa/spec-reply.test.ts 2>&1 | grep '^# fail')"; cp /tmp/r3.bak "$2"; }
I=src/osa/intake.ts; U=src/osa/untrusted.ts
try "nothing removed" $I "if (broken.some(mayBeTheAnswer))" "if (broken.some(mayBeTheAnswer) )"
try "broken objects are ignored" $I "if (broken.some(mayBeTheAnswer))" "if (false)"
try "whole block rule" $I "if (wholeBlock || (" "if (("
try "loose key in prose" $I "KEY_IN_AN_OBJECT.test(between + next)" "false"
try "brace that closes nothing" $I "if (block !== null || looseKey !== -1) broken" "if (false) broken"
try "json block without a value" $I 'if (block !== null && !blockStarted &&' 'if (false && !blockStarted &&'
try "example cue" $I 'if (piece.start < answer.start && EXAMPLE_CUE' 'if (false && EXAMPLE_CUE'
try "spec and context joined" src/osa/spec.ts '[parsed.specMd, parsed.contextMd]' '`${parsed.specMd}\n${parsed.contextMd}`'
try "words before a weakening" $U "if (REJECTS_IT.test(before)) continue;" ""
try "calls for all" $U '!CALLS_FOR_ALL.test(line) &&' ''
rm -rf "$T"
