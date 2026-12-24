#!/usr/bin/env bash
# usage: merges.sh <repo> <scratch-dir> <name> <commit>...   Trial merges in a detached scratch worktree, starting at main (729d347).
set -u
repo=$1; dir=$2; name=$3; shift 3
export GIT_AUTHOR_NAME=trial GIT_AUTHOR_EMAIL=trial@example.invalid GIT_COMMITTER_NAME=trial GIT_COMMITTER_EMAIL=trial@example.invalid
here=$(cd "$(dirname "$0")" && pwd)
cd "$repo" || exit 1
git worktree add -q --detach "$dir/$name" 729d347 || exit 1
cd "$dir/$name" || exit 1
for b in "$@"; do
  echo "[$name] merge $b"
  git merge --no-ff -q -m "trial merge $b" "$b" >/dev/null 2>&1
  for f in $(git diff --name-only --diff-filter=U); do
    echo "[$name]   CONFLICT $f"
    cp "$f" "$dir/$name.$(basename "$f").conflict"
    case $f in
      scripts/test-tiers.json) python3 -I "$here/union.py" "$f" && git add "$f" && echo "[$name]     resolved: both sides' entries kept";;
      src/dispatch/parts-limits.test.ts) git checkout --"${LIMITS_SIDE:-theirs}" -- "$f" && git add "$f" && echo "[$name]     resolved: took ${LIMITS_SIDE:-theirs}";;
      *) echo "[$name]     NOT RESOLVED"; exit 2;;
    esac
  done
  git rev-parse -q --verify MERGE_HEAD >/dev/null && git commit -q --no-edit
done
echo "[$name] done $(git rev-parse --short HEAD) tree $(git rev-parse --short 'HEAD^{tree}')"
