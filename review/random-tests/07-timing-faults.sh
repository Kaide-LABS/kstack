#!/usr/bin/env bash
# usage: 07-timing-faults.sh <main checkout> <branch checkout>
# Makes the two timing faults appear at will, in throw-away copies: (a) a random wait of 0 to 0.8 s before each turn starts (token cap test);
# (b) the live file is written 2 s late (live-turn test).
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
for c in "$1" "$2"; do n=$(basename "$c"); mkdir "$t/$n"; cp -r "$c/src" "$c/package.json" "$c/tsconfig.json" "$t/$n/"; ln -s "$c/node_modules" "$t/$n/node_modules"
  sed -i 's|const attempt = (index: number, retryNote|const attempt = async (index: number, retryNote|; s|^      refuseIfCapReached(index);|      await new Promise((r) => setTimeout(r, Math.random() * 800)); refuseIfCapReached(index);|' "$t/$n/src/dispatch/run-loop.ts"
  sed -i 's|    await mkdir(dirname(reg.path), { recursive: true });|    await new Promise((r) => setTimeout(r, 2000)); await mkdir(dirname(reg.path), { recursive: true });|' "$t/$n/src/dispatch/live-turn.ts"
  diff -rq "$c/src" "$t/$n/src" | wc -l | sed "s/^/$n: files changed /"; done
cap() { b=0; for i in $(seq 12); do (cd "$t/$1" && node --test --test-reporter=tap --test-name-pattern='token cap is one total' src/dispatch/parts-limits.test.ts) > "$t/$1.out" || { b=$((b+1)); grep -m1 -oE "[0-9] !== [0-9]" "$t/$1.out"; }; done; echo "$1: token cap test with random waits: $b/12 failed"; }
live() { (cd "$t/$1" && node --test --test-reporter=tap --test-name-pattern='written throttled' src/dispatch/live-turn.test.ts) | grep -E "^(not )?ok|ENOENT" | head -2 | sed "s/^/$1 late live file: /"; }
m=$(basename "$1"); b=$(basename "$2"); cap "$m" & cap "$b" & live "$m" & live "$b" & wait
