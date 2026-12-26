// What the first real build with KStack showed (docs/osa/FIRST_REAL_RUN.md): unittest was unknown, ordinary replies were reported as holding
// passwords, and the summary spoke to a programmer.

import { saidOnce } from "./plain-warnings.ts";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectCredentialShapedContent } from "../dispatch/chat-log.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import { samplePrd } from "./fixtures.test.ts";
import { renderRunSummary } from "./summary.ts";
import { resolveTestCommand } from "./test-command.ts";

const HEX40 = "3f9c1a7b2e8d4c6f0a1b9e8d7c6b5a4f3e2d1c0b";
const HEX64 = `${HEX40}9a8b7c6d5e4f3a2b1c0d9e8f`;
const ID = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const SIGNATURE = "EqQBCkYIBxgCKkDsR2m1nq0q3yTtV5pP0m7aJc9dQb1S4w8XoYhKfLz2eHnGUiRsA6vMtB3jC7xWkZ5lEoDdFg9Tq4YpN8rI1uVhSmOaEgxQ2bLc0k==";
const usage = { input_tokens: 3, cache_creation_input_tokens: 123456, cache_read_input_tokens: 4567, output_tokens: 4321 };
const reply = (result: string): string => JSON.stringify({ type: "result", subtype: "success", is_error: false, result, session_id: ID, usage, modelUsage: { "claude-haiku-4-5-20251001": { inputTokens: 123456, maxOutputTokens: 32000 } }, uuid: ID });

test("the replies an AI tool gives in the normal course are not reported as holding a password or key", () => {
  const ordinary = {
    "a commit id on its own line": reply(`Committed:\n${HEX40} add the word counter\n`),
    "a file's checksum on its own line": reply(`Checksums:\n${HEX64}  wordcount.py`),
    "the hand-over record": reply(`\`\`\`json\n${JSON.stringify({ run_id: ID, repo: { head_before: HEX40, head_after: HEX40, commits: [HEX40] }, artifacts_read: [{ path: "wordcount.py", sha256: HEX64 }] }, null, 2)}\n\`\`\``),
    "code that counts tokens": reply("```python\nfor token in tokens:\n    total_words += 1\n```"),
    "a full message list with thinking": JSON.stringify([{ type: "assistant", message: { id: "msg_01XFDUDYJgAACzvnptvVoYEL", content: [{ type: "thinking", thinking: "plan", signature: SIGNATURE }, { type: "tool_use", id: "toolu_01A09q90qw90lq917835lq9", name: "Bash", input: { command: "git log" } }] } }]),
    "one message per line": `${JSON.stringify({ type: "item.completed", item: { id: "item_1", type: "reasoning", encrypted_content: SIGNATURE } })}\n${JSON.stringify({ type: "item.completed", item: { id: "item_2", type: "agent_message", text: `done\n${HEX40}` } })}\n`,
  };
  for (const [what, stdout] of Object.entries(ordinary)) assert.equal(detectCredentialShapedContent([stdout, ""]), false, what);
});

test("a real key in a reply is still reported, wherever it stands", () => {
  const keys = [`sk-ant-api03-${"aB3".repeat(12)}`, `ghp_${"a1B2".repeat(9)}`, "AKIAIOSFODNN7EXAMPLE", `AIza${"Sy1b".repeat(9)}`, "xoxb-123456789012-abcdefghij", "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY1", "Zq3xT9vLm2Kp8RsW4yBn6CdE1fGh5JjU0aQ7"];
  for (const key of keys) {
    assert.equal(detectCredentialShapedContent([reply(`The key is\n${key}\n`)]), true, `on its own line: ${key.slice(0, 6)}`);
    assert.equal(detectCredentialShapedContent([reply(`use ${key} here`)]), true, `in a sentence: ${key.slice(0, 6)}`);
    assert.equal(detectCredentialShapedContent([JSON.stringify([{ type: "tool_use", name: "Bash", input: { command: `export KEY=${key}`, signature: key } }])]), true, `in a tool call: ${key.slice(0, 6)}`);
  }
  assert.equal(detectCredentialShapedContent([reply('config:\n{"password": "hunter2-hunter2"}')]), true);
  assert.equal(detectCredentialShapedContent([reply("auth_token:\n    9f8e7d6c5b4a39281706")]), true);
  assert.equal(detectCredentialShapedContent(["not JSON at all: password=hunter2xyz"]), true);
});

test("a project with unittest tests has its test command found", async () => {
  const config = OsaConfig.parse({});
  const python = process.platform === "win32" ? "python" : "python3";
  const testFile = "import unittest\n\nclass T(unittest.TestCase):\n    def test_x(self):\n        pass\n";
  const at = async (files: Record<string, string>) => {
    const dir = await mkdtemp(join(tmpdir(), "kstack-unittest-"));
    for (const [path, text] of Object.entries(files)) {
      await mkdir(join(dir, path, ".."), { recursive: true });
      await writeFile(join(dir, path), text);
    }
    const r = await resolveTestCommand(dir, config);
    return r.status === "detected" ? r.argv : r.status;
  };
  assert.deepEqual(await at({ "test_wc.py": testFile }), [python, "-m", "unittest"]);
  assert.deepEqual(await at({ "tests/__init__.py": "", "tests/test_wc.py": testFile }), [python, "-m", "unittest"]);
  assert.deepEqual(await at({ "tests/test_wc.py": testFile }), [python, "-m", "unittest", "discover", "-s", "tests"]);
  assert.equal(await at({ "test_wc.py": "from unittest import mock\n\ndef test_x():\n    pass\n" }), "none");
  assert.deepEqual(await at({ "pytest.ini": "", "test_wc.py": testFile }), ["python", "-m", "pytest"]);
});

test("the summary is called KStack's, and what a person reads first holds no ids", () => {
  const text = renderRunSummary({
    prd: samplePrd(), outcome: "finished", stoppedBecause: null, stages: [{ phase: 1, ok: true, summary: "## What was built\n- a counter" }],
    lockedRiskyAssumptions: [], specDecisions: [], research: null,
    testLines: [{ phase: 1, line: `Tests: passed at ${HEX40.slice(0, 12)}.` }],
    warnings: [`The pre-mortem of stage 1 could not be carried out (D3_BUILD_COMPLETE_PRESENT ${ID}).`],
  });
  assert.match(text, /^# What KStack built\n/);
  assert.doesNotMatch(text, /Harnessify/);
  const plain = text.split("## For engineers")[0] as string;
  assert.ok(!plain.includes("D3_BUILD") && !plain.includes(ID) && !plain.includes(HEX40.slice(0, 12)), plain);
  assert.match(text, /## For engineers[\s\S]*D3_BUILD_COMPLETE_PRESENT/);
});

test("a warning that repeats is said once, with the count, in words for a person", () => {
  const credential = (turn: number): string =>
    `chat log: credential-shaped content detected in phase 1 turn ${String(turn)} (builder/claude, response entry). The matching text was replaced with a [redacted:...] marker in the log file.`;
  const said = saidOnce([credential(1), "The check was switched off.", credential(2), credential(3), "The check was switched off."]);
  assert.equal(said.length, 2);
  assert.equal(said[0], "The check was switched off. (2 times)");
  assert.match(said[1] ?? "", /password or key[^\n]*\(3 times\)[^\n]*nothing to do/);
  assert.doesNotMatch(said.join(" "), /turn|entry|credential-shaped|technical/);
});
