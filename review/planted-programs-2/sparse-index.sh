#!/bin/bash
# Question 2: a sparse checkout with a sparse index, and the exact git commands of a KStack commit. Usage: sparse-index.sh [git program]
G=${1:-git}; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; $G --version
for how in "whole index (as at the top of a repository, and on main)" "named folder (this branch in a subfolder)" "named file"; do
  rm -rf "$T/r"; $G init -q "$T/r"; cd "$T/r"; $G config user.name t; $G config user.email t@example.invalid
  mkdir -p app far/deep other; echo a > app/a; echo b > far/deep/b; echo c > other/c; $G add .; $G commit -qm start
  $G sparse-checkout set --cone --sparse-index app other; cd app; echo new > n; $G add -A -- . ':(exclude,glob).os[a]/**'; $G reset -q -- ':(literal).osa'
  case $how in whole*) $G commit -qm turn;; "named folder"*) $G commit -qm turn -- . ':(exclude).osa';; *) $G commit -qm turn -- n;; esac
  echo "[$how] exit $?; the commit names: $($G show --format= --name-status HEAD | tr '\n\t' ', '); fsck: $($G fsck 2>&1 | grep -E 'error|missing' | head -1)"; $G ls-tree -r HEAD | cut -f2 | tr '\n' ' '; echo
done
