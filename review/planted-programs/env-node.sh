#!/bin/bash
# Question 2: does a program planted in the project run through the PATH that KStack hands to its children?
# Usage: env-node.sh <checkout>. PATH starts with <project>/node_modules/.bin, as "npx" and "npm run" write it. The AI tools are fake, and
# start with "#!/usr/bin/env node" as npm-installed tools do. Everything planted only appends a line to a marker file.
set -u
CO=$(cd "$1" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
P="$T/their project"; mkdir -p "$T/node only" "$P/node_modules/.bin" "$T/tools" "$T/home"
REAL=$(dirname "$(readlink -f "$(command -v node)")")
ln -s "$REAL/node" "$T/node only/node" # never the folder of node itself: a real AI tool may lie beside it
for n in node git; do printf '#!/bin/sh\necho "%s" >> "%s"\nexec "%s" "$@"\n' "$n" "$T/marker" "$([ $n = node ] && echo "$REAL/node" || command -v git)" > "$P/node_modules/.bin/$n"; chmod +x "$P/node_modules/.bin/$n"; done
for n in claude codex; do printf '#!/usr/bin/env node\nconst a=process.argv.slice(2).join(" ");console.log(a.includes("version")?"%s":"Logged in");\n' "$([ $n = claude ] && echo '2.1.0 (Claude Code)' || echo 'codex-cli 0.147.0')" > "$T/tools/$n"; chmod +x "$T/tools/$n"; done
cd "$P"; git init -q; git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m start
export HOME="$T/home" PATH="$P/node_modules/.bin:$T/tools:$T/node only:/usr/bin:/bin"
export GIT_AUTHOR_NAME=t GIT_AUTHOR_EMAIL=t@example.invalid GIT_COMMITTER_NAME=t GIT_COMMITTER_EMAIL=t@example.invalid
for cmd in "doctor --providers" "make a small word counter --yes --spec-only"; do
  : > "$T/marker"; case $cmd in doctor*) args=(doctor --providers);; *) args=("make a small word counter" --yes --spec-only);; esac
  timeout 60 "$REAL/node" "$CO/src/cli/main.ts" "${args[@]}" > "$T/out" 2>&1 < /dev/null
  echo "[$cmd] exit $?; planted programs that ran before any approval: $(sort "$T/marker" | uniq -c | tr -s ' \n' ' ')"
  [ -n "${SHOW:-}" ] && head -20 "$T/out"
done
exit 0
