#!/bin/bash
# Breaks the change one way at a time in a scratch copy and runs the tests that should notice. bash mutants.sh <checkout> <scratch dir> <main checkout>
SRC=$1; W=$2; MAIN=$3; mkdir -p $W
TESTS="src/dispatch/part-waves.test.ts src/dispatch/part-balance.test.ts src/dispatch/part-split.test.ts src/osa/parallel-decision.test.ts bench/lib/builders-at-once.test.ts bench/lib/bench.test.ts bench/lib/manypart.test.ts"
run() { # name file perl-expression [tests]
  D=$W/$1; mkdir -p $D; (cd $SRC && git archive HEAD | tar x -C $D); ln -sfn $SRC/node_modules $D/node_modules
  if [ -n "$3" ]; then perl -0pi -e "$3" $D/$2; cmp -s $D/$2 $SRC/$2 && { echo "$1: MUTATION DID NOT APPLY"; return; }; else [ -n "$2" ] && cp $MAIN/$2 $D/$2; fi
  (cd $D && node --test --test-concurrency=2 $TESTS > out.txt 2>&1); echo "$1: failed $(grep -c '^not ok\|^✖' $D/out.txt | head -1) | $(grep '^# fail\|^ℹ fail' $D/out.txt) | $(grep '^not ok\|^✖' $D/out.txt | head -2 | cut -c1-110 | tr '\n' ';')"; rm -rf $D; }
export -f run; export SRC W MAIN TESTS
L=src/dispatch/run-loop.ts; V=src/dispatch/part-waves.ts; B=src/dispatch/part-balance.ts; P=src/dispatch/part-split.ts; M=bench/lib/measure.ts; D=src/osa/parallel-decision.ts; H=src/osa/parallel-phase.ts
j() { printf '%s\0' "$1" "$2" "$3"; }
{
j none "" ""
j old-run-loop $L ""
j old-measure $M ""
j slot-before-wait $L 's/(    \/\/ A turn Harnessify does itself calls no provider, so it takes)/    if (builderClock !== null) builderClock.slot_granted_at = new Date().toISOString();\n$1/; s/(acquire\(slot\.provider\);\n)    if \(builderClock !== null\)[^\n]*\n/$1/'
j end-missing-on-throw $L 's/try \{\n(\s+)return await \(meteredDeps\.runProcessFn \?\? runProcess\)\(o\);\n\s+\} finally \{\n\s+(builderClock\.process_ended_at = [^\n]*)\n\s+\}/const raw = await (meteredDeps.runProcessFn ?? runProcess)(o); $2 return raw;/'
j end-taken-at-close $L 's/(\n    ended_at: new Date\(\)\.toISOString\(\),)\n    \.\.\.builderClock,/$1\n    ...(builderClock === null ? {} : { ...builderClock, process_ended_at: new Date().toISOString() }),/'
j clock-on-every-builder $L 's/input\.partName !== undefined && slot\.archetype === "executor" \? \{ slot/slot.archetype === "executor" ? { slot/'
j not-run-turns-kept $B 's/\n\s+\.filter\(\(e\) => !\(e\.ended_at[^\n]*//'
j unreadable-ledger-as-empty $H 's/builderTurns: ledger === null \? null :/builderTurns: ledger === null ? [] :/'
j incomplete-as-complete $M 's/else complete = false;/else void 0;/'
j part-missing-ignored $M 's/if \(names\?\.some[^\n]*\n/\n/'
j four-waves-allowed $V 's/MAX_WAVES = 3/MAX_WAVES = 4/'
j two-wide-waves-allowed $V 's/if \(waves\.length > 1 && wide\.length > 1\)[^\n]*\n/\n/'
j no-loop-check $V 's/if \(cycle !== null\)/if (cycle !== null && specMd === "")/'
j no-self-check $V 's/if \(needsOf\(letter\)\.includes\(letter\)\)/if (false)/'
j everyone-alone $V 's/w\.length === 1/w.length >= 1/'
j runs-folder-allowed-alone $P 's/\? isHarnessPath : isSharedFile/? () => false : isSharedFile/'
j slots-over-whole-phase $D 's/for \(const wave of waves\)/for (const wave of [waves.flat()])/'
} | xargs -0 -n3 -P2 bash -c 'run "$1" "$2" "$3"' _
