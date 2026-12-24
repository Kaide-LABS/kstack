#!/bin/bash
# Usage: trial-merge.sh <scratch dir> <branch name>   (run inside the repository, after fetching the branches; pushes nothing)
# Merges the branch into a scratch worktree of fix/swarm-finish and prints conflicts. Conflicts were then solved by hand: see the report.
set -e; git worktree add -q --detach "$1" origin/fix/swarm-finish; cd "$1"
git -c user.name=reviewer -c user.email=reviewer@localhost merge --no-edit -q "origin/$2" || { git diff --name-only --diff-filter=U; exit 1; }
npm ci --silent; npm run typecheck; npm run test:tiers
node --test --test-concurrency=2 $( (git diff --name-only "origin/main...origin/$2"; git diff --name-only origin/main...origin/fix/swarm-finish) | grep 'test\.ts$' | sort -u | xargs ls 2>/dev/null)
