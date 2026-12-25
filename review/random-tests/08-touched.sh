#!/usr/bin/env bash
# usage: 08-touched.sh <merged checkout> <other branch>   Runs every test file changed by the reviewed branch or by the other branch, in the merged tree.
cd "$1" || exit 1
fs=$( (git diff --name-only 729d347...2661d45; git diff --name-only "729d347...$2") | grep -E '\.test\.ts$' | sort -u | while read -r f; do [ -f "$f" ] && echo "$f"; done)
out=$(node --test --test-reporter=tap --test-concurrency=2 $fs 2>&1); echo "$(basename "$1") + $2: $(echo "$fs" | wc -l) files, $(echo "$out" | grep -E '^# (tests|pass|fail|cancelled) ' | tr '\n' ' ')"; echo "$out" | grep -E '^not ok' | cut -c1-200; true
