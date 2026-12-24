#!/bin/sh
# Check 5: one way the test that failed on Windows can fail with nothing wrong in the product. In a temporary copy, the provider's own process id equals
# the fourth scripted child id (9000 + 3) in the test's second run. Usage: ROOT=<checkout> sh 23-pid-collision.sh
cd "$ROOT" || exit 1
T=src/dispatch/zz-collide.test.ts
sed -e 's#pid: 9000 + Math.floor(elapsed / (400 \* k)), cpuMs: 0#pid: BASE.v + Math.floor(elapsed / (400 * k)), cpuMs: 0#' \
    -e 's#  let provider = 0;#  let provider = 0; const nth = ++BASE.n;#' \
    -e 's#      provider = c.pid ?? 0;#      provider = c.pid ?? 0; if (nth === 2) BASE.v = provider - 3;#' \
    -e 's#^const ROOT = 100;#const ROOT = 100; const BASE = { v: 9000, n: 0 };#' src/dispatch/no-progress-stop.test.ts > $T
node --test-reporter=tap --test-name-pattern="a command that starts or ends restarts" $T 2>&1 | grep -E "^(not )?ok|actual|undefined$|child_activity'|duration_ms: |zz-collide.test.ts:[0-9]+:12"
rm $T
