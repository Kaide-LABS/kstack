#!/bin/bash
# The watcher shell: what it costs, no /bin/sh, no free file handles, and a process number used again. Linux, as root (namespaces). Usage: 05-watcher.sh <checkout> <checkout of main>
H=$(cd "$(dirname "$0")" && pwd); B=$1; M=$2; N=$(command -v node)
cost() { echo "one empty AI call: branch $("$N" "$H/stand.ts" "$B" /tmp quick 200) ms, main $("$N" "$H/stand.ts" "$M" /tmp quick 200) ms; watcher shells left: $(ps -A -o args= | grep -c '^/bin/sh -c read.*kstack-guard')"; }
nosh() { # /bin/sh cannot be started; the tool itself is another program
  for c in "$B" "$M"; do d=$(mktemp -d); cat > "$d/s.ts" <<T
const { runProcess, runCancelScope } = await import("$c/src/util/exec.ts");
const { spawn } = await import("node:child_process");
const stop = new AbortController(), kill = process.argv[2] === "kill";
const p = runCancelScope(stop.signal, () => runProcess({ command: "/bin/sleep", args: [kill ? "77" : "1"], cwd: "/", env: {}, timeoutMs: 30000, ownGroup: true }));
if (kill) setTimeout(() => process.kill(process.pid, "SIGKILL"), 700);
console.log("call without /bin/sh:", JSON.stringify((await p).exitCode));
T
    unshare -m bash -c "touch $d/none; mount --bind $d/none \$(readlink -f /bin/sh); '$N' $d/s.ts; '$N' $d/s.ts kill"; echo "  left after kill -9: $(pgrep -fc '^/bin/sleep 77')  ($( [ "$c" = "$B" ] && echo branch || echo main))"; pkill -f '^/bin/sleep 77'; done; }
handles() { # the tool starts, but there are no handles left for the watcher
  for c in "$B" "$M"; do d=$(mktemp -d); for free in 4 5 6 7 8 9 10 11 12; do cat > "$d/s.ts" <<T
const { runProcess, runCancelScope } = await import("$c/src/util/exec.ts"); const { openSync } = await import("node:fs");
const keep = []; try { for (;;) keep.push(openSync("/dev/null", "r")); } catch {} const { closeSync } = await import("node:fs"); for (let i = 0; i < $free; i++) closeSync(keep.pop());
try { const r = await runCancelScope(new AbortController().signal, () => runProcess({ command: "/bin/sleep", args: ["66"], cwd: "/", env: {}, timeoutMs: 1000, ownGroup: true })); console.log("ok", r.timedOut, r.stderr); } catch (e) { console.log("THREW", String(e).slice(0, 90)); }
process.exit(0);
T
    echo "$( [ "$c" = "$B" ] && echo branch || echo main) $free free: $(ulimit -n 64; "$N" "$d/s.ts" 2>&1 | tail -1); tools left $(pgrep -fc '^/bin/sleep 66')"; pkill -f '^/bin/sleep 66'; done; done; }
reuse() { # The tool leaves a helper that left its group and holds its output, and ends. Its number is then given to a program of the person, which leads a group.
  for c in "$B" "$M"; do for how in kill9 stop; do d=$(mktemp -d); cat > "$d/s.ts" <<T
const { runProcess, runCancelScope } = await import("$c/src/util/exec.ts"); const { writeFileSync } = await import("node:fs");
const stop = new AbortController(); setTimeout(() => ("$how" === "stop" ? stop.abort() : process.kill(process.pid, "SIGKILL")), 4000);
await runCancelScope(stop.signal, () => runProcess({ command: "/bin/sh", args: ["-c", "echo \$\$ > $d/tool; setsid sleep 20 & sleep 0.3; exit 0"], cwd: "/", env: { PATH: "/usr/bin:/bin" }, timeoutMs: 30000, ownGroup: true }));
T
    unshare --pid --fork --mount-proc bash -c "'$N' $d/s.ts & sleep 2; T=\$(cat $d/tool); for i in 1 2 3 4 5; do echo \$((T-1)) > /proc/sys/kernel/ns_last_pid; setsid bash -c 'sleep 9; :' & P=\$!; [ \$P = \$T ] && break; kill \$P; done; echo \"  the tool had number \$T, the person's program has \$P\"; sleep 4; if kill -0 \$P 2>/dev/null; then echo \"  $how: the person's program still runs\"; else echo \"  $how: THE PERSON'S PROGRAM WAS KILLED\"; fi" 2>/dev/null; echo "  ($( [ "$c" = "$B" ] && echo branch || echo main))"; done; done; }
for w in ${3:-cost nosh handles reuse}; do echo "--- $w"; $w; done
