#!/bin/bash
# Question 3: runs the existing build, stop and carry-on tests with every test project moved into a subfolder ("mein prøjekt ä") of a larger repository.
# Usage: suite-in-subfolder.sh <checkout> <empty scratch folder> <test files...>. A failure is a lead to look at, not yet a fault: some tests read
# the top of the repository themselves.
set -u
CO=$(cd "$1" && pwd); W=$2; shift 2
mkdir -p "$W"; (cd "$CO" && tar -c --exclude=node_modules --exclude=.git .) | tar -x -C "$W"; ln -sfn "$CO/node_modules" "$W/node_modules"
cd "$W" && python3 - <<'PY'
p = "src/osa/fixtures.test.ts"; s = open(p, encoding="utf8").read()
old = '  await seedRepoInto(dir, { email: "osa-test@example.com", name: "osa-test", readme: "# fixture\\n" });\n  return dir;\n'
assert old in s
s = s.replace(old, old.replace("  return dir;\n", '''  const sub = `${dir}/mein prøjekt ä`;
  const { execFileSync: run } = await import("node:child_process");
  const { mkdirSync, writeFileSync } = await import("node:fs");
  mkdirSync(sub); writeFileSync(`${sub}/README.md`, "# the project\\n"); writeFileSync(`${dir}/outside.txt`, "outside\\n");
  run("git", ["add", "-A"], { cwd: dir }); run("git", ["commit", "-q", "-m", "subfolder"], { cwd: dir });
  return sub;\n'''))
open(p, "w", encoding="utf8").write(s)
PY
node --test --test-reporter=tap --test-concurrency=4 "$@" > out.tap 2>&1
grep -E "^# (tests|pass|fail)" out.tap
grep -E "^not ok" -A22 out.tap | grep -E "^not ok|location|error:|^    [A-Za-z].{20}" | cut -c1-230
