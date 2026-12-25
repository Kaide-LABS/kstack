#!/usr/bin/env bash
# usage: 06-slow-machine.sh <main checkout> <branch checkout>   Each git start is delayed 0.2 s (then 0.45 s) by a wrapper on PATH; runs the "four parts" test.
real=$(command -v git); d=$(mktemp -d)
for s in 0.2 0.45; do mkdir -p "$d/$s"; printf '#!/bin/sh\nsleep %s\nexec %s "$@"\n' "$s" "$real" > "$d/$s/git"; chmod +x "$d/$s/git"; done
run() { (cd "$2" && PATH="$d/$1:$PATH" node --test --test-reporter=tap --test-name-pattern='^four parts' src/dispatch/turn-resume-parts.test.ts | awk -v n="$(basename "$2") git +$1 s:" '/duration_ms/&&!x{x=$2} /error:/{e=$0} /^# (pass|fail|cancelled)/{r=r" "$2"="$3} END{print n, r, x/1000 " s", e}'); }
run 0.2 "$1" & run 0.2 "$2" & run 0.45 "$2" & wait; rm -rf "$d"
