#!/bin/bash
# Questions 1 and 6: node lies only in an environment inside the project (pixi, devbox, conda -p ./env, nodeenv), the AI tool outside. What does a person read?
# node-in-project.sh <checkout> <full path of a node program>
CO=$1; N=$2; T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; P=$T/project; mkdir -p "$P/env/bin" "$T/tools" "$T/home"; ln "$N" "$P/env/bin/node" 2>/dev/null || cp "$N" "$P/env/bin/node"
for n in claude codex; do printf '#!/usr/bin/env node\nconst a=process.argv.slice(2).join(" ");console.log(a.includes("version")?"%s":"Logged in");\n' "$([ $n = claude ] && echo '2.1.0 (Claude Code)' || echo 'codex-cli 0.147.0')" > "$T/tools/$n"; chmod +x "$T/tools/$n"; done
cd "$P"; git init -q; git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m start; export HOME=$T/home PATH=$P/env/bin:$T/tools:/usr/bin:/bin
type -P node; "$N" "$CO/src/cli/main.ts" doctor --providers 2>&1 | grep -iE "claude|codex|node" | cut -c1-260 | head -12
echo "--- a run"; timeout 30 "$N" "$CO/src/cli/main.ts" "make a word counter" --yes --spec-only < /dev/null 2>&1 | tail -3 | cut -c1-400
