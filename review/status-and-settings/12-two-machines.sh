#!/bin/bash
# Two computers with the same name share one folder (two containers or virtual machines). Each has its own process numbers and its own name for its start.
#   ROOT=<checkout> two-machines.sh <work folder>
D=$1; mkdir -p $D/repo; H=$(cd $(dirname $0) && pwd)
cd $D/repo && git init -q -b main . && echo hi > README.md && git add -A && git commit -qm init
cat > osa.config.json <<J
{"providers":{"pair":["codex-cli","claude-code"]},"agents":{"application":false},"memory":{"global":{"capture":false,"reuse":{"enabled":false}}},"tests":{"detect":false}}
J
git add -A; git commit -qm c
for n in A B; do
  echo "00000000-0000-4000-8000-00000000000$n" > $D/boot-$n
  /usr/bin/unshare --pid --fork --uts --mount --mount-proc bash -c "/usr/bin/hostname dev 2>/dev/null || echo dev > /proc/sys/kernel/hostname; /usr/bin/mount --bind $D/boot-$n /proc/sys/kernel/random/boot_id; exec node $H/machine.ts $D/repo $n $D/log" 2> $D/err-$n &
done; wait; cat $D/log
