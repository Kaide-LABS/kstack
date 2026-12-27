import { test } from "node:test";
import assert from "node:assert/strict";
import { failedTestsIn, newFailures, nodeTestCall, parseFailedTests, passedTestsIn, rerunCommand } from "./failed-tests.ts";

const TAP = `TAP version 13
# Subtest: suite A
    # Subtest: passes
    ok 1 - passes
    # Subtest: fails one
    not ok 2 - fails one
      ---
      duration_ms: 1.2
      type: 'test'
      failureType: 'testCodeFailure'
      ...
    1..2
not ok 1 - suite A
  ---
  type: 'suite'
  failureType: 'subtestsFailed'
  error: '1 subtest failed'
  ...
# Subtest: top fail
not ok 2 - top fail
  ---
  failureType: 'testCodeFailure'
  ...
ok 3 - top ok
# tests 4
# pass 2
# fail 2
`;

test("SS3: TAP output gives the failing test names, leaves out a suite that failed only through its subtests, and reads the count", () => {
  assert.deepEqual(parseFailedTests(TAP), { names: ["fails one", "top fail"], count: 2 });
});

test("SS3: spec reporter output is read too", () => {
  const spec = "✔ ok one (0.5ms)\n✖ breaks (1.2ms)\n✖ also breaks (0.1ms)\nℹ tests 3\nℹ fail 2\n\n✖ failing tests:\n\n✖ breaks (1.2ms)\n";
  assert.deepEqual(parseFailedTests(spec), { names: ["breaks", "also breaks"], count: 2 });
});

test("SS3: a file that did not load, or output with no failure lines, gives no names (cannot compare)", () => {
  assert.equal(parseFailedTests("not ok 1 - /repo/src/a.test.ts\n# fail 1\n").names, null);
  assert.equal(parseFailedTests("Error: spawn failed\n").names, null);
  assert.equal(parseFailedTests("").count, null);
});

test("names are single-line and bounded", () => {
  const long = "x".repeat(500);
  const parsed = parseFailedTests(`not ok 1 - ${long}\n  ---\n  ...\n`);
  assert.equal(parsed.names?.[0]?.length, 200);
  assert.deepEqual(parseFailedTests("not ok 1 - a\u0007b\n").names, ["a b"]);
});

test("SS2: node --test and npm test over a node --test script can be narrowed to the failed names; anything else cannot", () => {
  const direct = rerunCommand(["node", "--test", "--test-concurrency=4", "src/**/*.test.ts"], ["fails one", "a.b (c)"], null);
  assert.deepEqual(direct.argv, ["node", "--test", "--test-name-pattern=^fails one$", "--test-name-pattern=^a\\.b \\(c\\)$", "--test-concurrency=4", "src/**/*.test.ts"]);
  const npm = rerunCommand(["npm", "test"], ["x"], "node --test --test-concurrency=4");
  assert.deepEqual(npm.argv, ["npm", "test", "--", "--test-name-pattern=^x$"]);
  // Behind a file Node takes the option for one more file, and would run every test.
  const named = rerunCommand(["npm", "test"], ["x"], "node --test --test-concurrency=4 \"src/**/*.test.ts\"");
  assert.deepEqual([named.argv, named.argv === null && named.whole], [null, true]);
  const notNode = rerunCommand(["npm", "test"], ["x"], "jest");
  assert.equal(notNode.argv, null);
  assert.match(notNode.note ?? "", /not `node --test`/);
  assert.equal(rerunCommand(["pytest"], ["x"], null).argv, null);
  assert.equal(rerunCommand(["node", "--test"], [], null).argv, null);
  assert.equal(rerunCommand(["node", "script.js"], ["x"], null).argv, null);
});

test("SS3: only failures missing from the baseline are new", () => {
  assert.deepEqual(newFailures(["a", "b"], ["a"]), ["b"]);
  assert.deepEqual(newFailures(["a"], ["a", "b"]), []);
});

// Printed by Node 22.24 into a pipe; the paths are shortened.
const TAP_NESTED = `TAP version 13
# Subtest: outer (group)
    # Subtest: a/b [x] $1 \\# y \\\\ z
    not ok 1 - a/b [x] $1 \\# y \\\\ z
      ---
      type: 'test'
      location: 'C:\\\\proj\\\\test\\\\shaky.test.mjs:3:61'
      failureType: 'testCodeFailure'
      ...
    1..1
not ok 1 - outer (group)
  ---
  type: 'suite'
  location: 'C:\\\\proj\\\\test\\\\shaky.test.mjs:3:1'
  failureType: 'subtestsFailed'
  ...
# Subtest: same
    # Subtest: child fails
    not ok 1 - child fails
      ---
      type: 'test'
      location: '/proj/test/other.test.mjs:4:37'
      failureType: 'testCodeFailure'
      ...
    1..1
not ok 2 - same
  ---
  type: 'test'
  location: '/proj/test/other.test.mjs:4:1'
  failureType: 'subtestsFailed'
  ...
not ok 3 - later # TODO
  ---
  location: '/proj/test/other.test.mjs:9:1'
  ...
`;

test("each failed test comes with its place and with the test it is nested in: TAP, with escaped names and Windows paths", () => {
  assert.deepEqual(failedTestsIn(TAP_NESTED).tests, [
    { name: "a/b [x] $1 # y \\ z", title: "a/b [x] $1 # y \\ z", file: "C:\\proj\\test\\shaky.test.mjs", above: null },
    { name: "child fails", title: "child fails", file: "/proj/test/other.test.mjs", above: "same" },
  ]);
});

for (const [node, close] of [["24", "✖ outer (group) (1.9ms)"], ["20, which ends a group with another mark", "▶ outer (group) (1.9ms)"]] as const) {
  test(`each failed test comes with its place: spec reporter of Node ${node}, with colours; the text of an error is no test`, () => {
    const out = `✔ fine (0.1ms)
▶ outer (group)
  ▶ inner
    \u001b[31m✖ works (0.6ms)\u001b[39m
  ✖ inner (1.7ms)
${close}
✖ works (0.4ms)
ℹ fail 2

✖ failing tests:

test at test/a.test.mjs:3:61
✖ works (0.6ms)
  Error: the page showed
  ✖ something else

test at test\\sub dir\\b.test.mjs:9:1
✖ works (0.4ms)
  Error: x
`;
    assert.deepEqual(failedTestsIn(out).tests.map((t) => [t.title, t.file, t.above]), [["works", "test/a.test.mjs", "outer (group)"], ["works", "test\\sub dir\\b.test.mjs", "outer (group)"]]);
    assert.deepEqual(parseFailedTests(out), { names: ["works"], count: 2 });
  });
}

test("a file that failed as a whole is still told from a test whose name only looks like a path", () => {
  const block = (name: string, at: string): string => `not ok 1 - ${name}\n  ---\n  location: '${at}'\n  failureType: 'testCodeFailure'\n  ...\n`;
  assert.equal(parseFailedTests(block("test/load.test.mjs", "/proj/test/load.test.mjs:1:1")).names, null);
  assert.deepEqual(parseFailedTests(block("reads lib/a.js", "/proj/test/load.test.mjs:7:1")).names, ["reads lib/a.js"]);
  assert.equal(parseFailedTests("✖ failing tests:\n\ntest at test/load.test.mjs:1:1\n✖ test/load.test.mjs (26ms)\n").names, null);
});

test("passed tests are counted per name; a skipped one, or one to do, did not pass", () => {
  assert.deepEqual([...passedTestsIn("ok 1 - a \\# b\n    ok 1 - c\nok 2 - c\nok 3 - d # SKIP\nnot ok 4 - e\n")], [["a # b", 1], ["c", 2]]);
  assert.deepEqual([...passedTestsIn("  ✔ c (0.1ms)\n﹣ d (0.1ms) # SKIP\n✖ e (1ms)\n")], [["c", 1]]);
});

test("the node --test behind a command: options, files, and what an npm script puts before it", () => {
  const read = (script: string, windows = false) => {
    const call = nodeTestCall(["npm", "test"], script, windows);
    return call === null ? null : [call.options, call.patterns, call.script?.env];
  };
  assert.deepEqual(read("node --test"), [["--test"], [], {}]);
  assert.deepEqual(read('npm run build && NODE_ENV=test node --import tsx --test --test-concurrency=4 "src/**/*.test.ts" test/a.js'), [["--import", "tsx", "--test", "--test-concurrency=4"], ["src/**/*.test.ts", "test/a.js"], { NODE_ENV: "test" }]);
  assert.deepEqual(read("cross-env A=1 node --test test\\*.js", true), [["--test"], ["test\\*.js"], { A: "1" }]);
  for (const unsure of ["node --test $FILES", "node --test | tee out", "node --test --some-option x", "node --test --test-shard=1/2", "node --test a.js && node --test b.js", "node --test && node lint.js", "cd app && node --test", "node run.js --test", "jest"]) {
    assert.equal(read(unsure), null, unsure);
  }
  assert.deepEqual(nodeTestCall(["node", "--test", "a.js", "--test-only"], null)?.patterns, ["a.js", "--test-only"], "as Node reads it");
});

test("with the files known only they are given to Node: through npm where words added at the end are enough, else the script's own command", () => {
  const plan = (argv: readonly string[], script: string | null, files: readonly string[]) => {
    const call = nodeTestCall(argv, script, false);
    assert.ok(call !== null);
    return rerunCommand(argv, ["x"], script, { call, files });
  };
  assert.deepEqual(plan(["npm", "test"], "npm run build && node --test", ["test/a.js"]).argv, ["npm", "test", "--", "--test-name-pattern=^x$", "test/a.js"]);
  const own = plan(["npm", "test"], 'A=1 node --test --test-concurrency=4 "test/*.js"', ["test/a.js"]);
  assert.deepEqual(own.argv, ["node", "--test", "--test-name-pattern=^x$", "--test-concurrency=4", "test/a.js"]);
  assert.deepEqual("script" in own ? own.script?.env : null, { A: "1" });
  assert.deepEqual(plan(["node", "--test", "test/*.js"], null, ["test/a.js"]).argv, ["node", "--test", "--test-name-pattern=^x$", "test/a.js"]);
});

test("words added to an npm script reach its last command only: where that is not the failed one, the whole suite has to decide", () => {
  for (const script of ["node --test a.js && node --test b.js", "node --test && node lint.js", "node --test $FILES && node lint.js"]) {
    const plan = rerunCommand(["npm", "test"], ["x"], script);
    assert.equal(plan.argv, null, script);
    assert.equal("whole" in plan && plan.whole, true, script);
  }
  assert.deepEqual(rerunCommand(["npm", "test"], ["x"], "node build.js && node --test").argv, ["npm", "test", "--", "--test-name-pattern=^x$"]);
});
