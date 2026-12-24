#!/usr/bin/env bash
# usage: mutation-after-slot-cap.sh <checkout with node_modules>     Use a scratch checkout: it edits, and then restores, src/dispatch.
# Switches off the token-cap check a turn makes AFTER it gets its provider slot (src/dispatch/run-loop.ts) and runs the cap tests.
# At 729d347 two tests fail. At 5eb15d5 all pass, so nothing protects the check. With after-slot-cap.patch applied, one test fails again.
set -u
here=$(cd "$(dirname "$0")" && pwd)
cd "$1" || exit 1
f=src/dispatch/run-loop.ts
t=src/dispatch/run-loop-token-cap.test.ts
git diff --quiet -- "$f" "$t" || { echo "$f or $t has local changes"; exit 1; }
trap 'git checkout -q -- "$f" "$t"' EXIT
run() { echo "## $1"; shift; node --test "$@" 2>&1 | grep -E '^not ok|^# (tests|pass|fail)'; }
sed -i 's/^        input\.refuseAfterAcquire();$/        void input.refuseAfterAcquire;/' "$f"
git diff --quiet -- "$f" && { echo "the check was not found"; exit 1; }
run "check switched off, tests as they are" "$t" src/dispatch/parts-limits.test.ts src/dispatch/parts-retry.test.ts
git apply "$here/after-slot-cap.patch" && run "check switched off, with the proposed test (one file)" "$t"
