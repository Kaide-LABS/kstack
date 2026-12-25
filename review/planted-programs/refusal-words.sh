#!/bin/bash
# Question 1: what a person reads when the AI tool lies only inside the project (npm install --save-dev, then npx), and odd accounts. refusal-words.sh <checkout>
set -u; CO=$(cd "$1" && pwd); T=$(mktemp -d); trap 'rm -rf "$T"' EXIT; chmod 755 "$T"; P="$T/app"; B="$P/node_modules/.bin"; mkdir -p "$B" "$T/home"
printf '#!/bin/sh\ncase "$*" in *version*) echo "2.1.250 (Claude Code)";; *) echo "{\\"loggedIn\\":true,\\"authMethod\\":\\"x\\"}";; esac\n' > "$B/claude"; chmod +x "$B/claude"
cd "$P"; git init -q; git -c user.name=t -c user.email=t@example.invalid commit -q --allow-empty -m s; N="$T/node only"; mkdir -p "$N"; REALNODE=$(readlink -f "$(command -v node)"); ln -s "$REALNODE" "$N/node" # never the folder of node itself: a real AI tool may lie beside it
export HOME="$T/home"; echo "-- doctor"; for t in claude codex opencode copilot agy kiro-cli; do PATH="$N:/usr/bin:/bin" command -v $t && { echo "a real $t is reachable, stopping"; exit 1; }; done; PATH="$B:$N:/usr/bin:/bin" node "$CO/src/cli/main.ts" doctor --providers 2>&1 | grep -iE "claude|did not start" | cut -c1-420
echo "-- a run"; PATH="$B:$N:/usr/bin:/bin" node "$CO/src/cli/main.ts" "make a small word counter" --yes --spec-only 2>&1 < /dev/null | cut -c1-420 | head -5
echo "-- git only through a relative entry"; mkdir -p "$T/g"; ln -s "$(command -v git)" "$T/g/git"; PATH="../g:$N" node "$CO/src/cli/main.ts" doctor --providers 2>&1 | grep -iE "^git|git .*(not|outside)|did not start git" | cut -c1-420
echo "-- an account without a home folder (containers)"; cat > "$T/h.mjs" <<JS
const { runProcess } = await import(process.argv[2]); try { const r = await runProcess({ command: "git", args: ["--version"], cwd: process.argv[3], timeoutMs: 9000 }); console.log(r.exitCode, r.stdout.trim(), r.stderr) } catch (e) { console.log("THREW", e.message) }
JS
chmod -R a+rX "$T" ; mkdir -p "$T/src/util"; cp -r "$CO/src/." "$T/src/"; echo "{\"type\":\"module\"}" > "$T/package.json"; cp -rL "$CO/node_modules/zod" "$T/zod"; mkdir "$T/node_modules"; mv "$T/zod" "$T/node_modules/zod"; chmod -R a+rX "$T"; (unset HOME; cd /; setpriv --reuid 54321 --clear-groups "$REALNODE" "$T/h.mjs" "$T/src/util/exec.ts" "$P" 2>&1 | tail -6)
