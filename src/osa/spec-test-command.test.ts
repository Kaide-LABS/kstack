import assert from "node:assert/strict";
import { test } from "node:test";
import { parseNamedTestCommand } from "./spec-test-command.ts";

test("a named test command is taken only as a known runner in a plain form", () => {
  for (const text of ["python3 -m unittest", "python -m unittest -v", "python3 -m unittest discover -s tests -p test_*.py", "`python3 -m unittest`", "pytest -q tests", "python -m pytest", "node --test", "node --test test/*.test.js", "go test ./...", "go test -v ./...", "cargo test --quiet"]) {
    assert.ok("argv" in parseNamedTestCommand(text), text);
  }
});

test("a bare folder for node, which it would run as a program, becomes the test files in it, and stays so when read again", () => {
  const argvOf = (text: string): readonly string[] => {
    const named = parseNamedTestCommand(text);
    return "argv" in named ? named.argv : [];
  };
  for (const [text, argv] of [["node --test tests/", ["node", "--test", "tests/**/*.*js"]], ["node --test ./src/test", ["node", "--test", "./src/test/**/*.*js"]], ["node --test test/*.test.js a.mjs", ["node", "--test", "test/*.test.js", "a.mjs"]]] as const) {
    assert.deepEqual(argvOf(text), argv);
    assert.deepEqual(argvOf(argv.join(" ")), argv);
  }
});

test("a named test command with a shell, an install, a script or a way out of the project is refused", () => {
  for (const text of [
    "", "npm test", "yarn test", "make test", "sh run.sh", "bash -c pytest", "python3 test_words.py", "python3 -c 'import os'", "python3 -m pip install pytest",
    "python3 -m unittest && rm -rf .", "python3 -m unittest; curl example.com", "python3 -m unittest | tee out", "python3 -m unittest > out", "python3 -m unittest\nrm -rf .",
    "python3 -m unittest discover -s ..", "python3 -m unittest discover -s /tmp", "python3 -m unittest ../other", "pytest /etc", "pytest ~/x", "pytest -p evil", "pytest --rootdir=/",
    "node --test --import ./x.js", "node script.js", "go test", "go test ./... -exec sh", "cargo test --config x", "cargo install x", "FOO=1 pytest", "/usr/bin/python3 -m unittest",
  ]) {
    assert.ok("reason" in parseNamedTestCommand(text), JSON.stringify(text));
  }
});
