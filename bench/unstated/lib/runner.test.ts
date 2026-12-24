// The runner with the real product pipeline and the fake provider behind the stand-in for `claude`: resume, limits, broken judges, and the locks on spending.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCalls } from "./calls.ts";
import { loadData, UNSTATED_DIR } from "./data.ts";
import type { FakeSettings } from "./fake.ts";
import { loadResults, Paused, runStage, UsageError } from "./runner.ts";
import type { RunOptions } from "./runner.ts";
import { pinnedFiles } from "./workspace.ts";

const data = loadData();
const posix = { skip: process.platform === "win32" ? "the test runs on Linux and macOS only" : false };
const temp = (): string => mkdtempSync(join(tmpdir(), "unstated-run-"));

function options(out: string, over: Partial<RunOptions> = {}, fake: Partial<FakeSettings> = {}): RunOptions {
  return { stage: "pilot", data, out, seed: "t", resume: false, limitWaitHours: 0, log: () => undefined, sleep: () => Promise.resolve(), engine: { mode: "fake", model: "claude-sonnet-5-5", claude: null, fake: { profile: "discussion-wins", seed: "t", ...fake } }, only: (c) => c.request === "dupes", ...over };
}

test("one block, all four arms: every spec is written by the product, judged twice and reported; a second start does nothing again", posix, async () => {
  const out = temp();
  const pathBefore = process.env["PATH"];
  await assert.rejects(runStage(options(out, { only: (c) => c.request === "dupes", stopAfterUsd: 0.2 })), Paused);
  const early = loadResults(out);
  assert.ok(early.rows.length >= 1 && early.rows.length < 4, "it stopped between two runs and kept the finished ones");
  await assert.rejects(runStage(options(out)), UsageError, "a folder with results is not started over");
  await assert.rejects(runStage(options(out, { resume: true, seed: "other" })), UsageError, "results of two tests are not mixed");

  const { markdown } = await runStage(options(out, { resume: true }));
  const { rows, grades, proof } = loadResults(out);
  assert.equal(proof?.ok, true);
  assert.deepEqual(rows.map((r) => [r.arm, r.status]).sort(), [["one", "ok"], ["selfcheck", "ok"], ["talk2", "ok"], ["talk3", "ok"]]);
  assert.equal(grades.length, 8);
  const kinds = (arm: string): string => readCalls(join(out, "cells", `dupes-r1-${arm}`, "calls")).map((c) => c.kind).join(" ");
  assert.equal(kinds("one"), "spec alternatives decision implications");
  assert.equal(kinds("talk2"), "brainstorm brainstorm attack attack defend defend spec alternatives decision implications");
  assert.equal(kinds("talk3").match(/brainstorm/g)?.length, 3);
  assert.match(kinds("selfcheck"), /^self-list self-draft self-critique self-revise .*alternatives decision implications$/);
  assert.ok(rows.every((r) => !r.fellBack && r.usd > r.draftUsd));
  const [talk, self] = ["talk2", "selfcheck"].map((a) => rows.find((r) => r.arm === a)?.draftUsd ?? 0) as [number, number];
  assert.ok(self / talk > 0.7 && self / talk < 1.35, `the budgets match (${String(self / talk)})`);
  // Same plan for every arm, and nothing of the test in any prompt an agent got.
  for (const r of rows) {
    for (const c of readCalls(join(out, "cells", `dupes-r1-${r.arm}`, "calls"))) {
      assert.ok(!c.cwd.includes("unstated") && !/one|talk|selfcheck/.test(c.cwd.split("/").pop()?.replace(/^project-......$/, "") ?? ""), c.cwd);
      assert.ok(!c.prompt.includes(UNSTATED_DIR) && !c.prompt.includes("dropped_on_second_check"));
    }
    assert.ok(existsSync(join(out, "cells", `dupes-r1-${r.arm}`, "calls", "before-review.md")));
  }
  for (const n of readdirSync(join(out, "judge-calls"))) assert.equal(readCalls(join(out, "judge-calls", n, "calls"))[0]?.args.at(readCalls(join(out, "judge-calls", n, "calls"))[0]!.args.indexOf("--tools") + 1), "", "the judge has no tools");
  assert.match(markdown, /FAKE MODE/);
  assert.ok(existsSync(join(out, "report.json")) && existsSync(join(out, "report.md")));
  assert.equal(process.env["PATH"], pathBefore);
  assert.ok(!existsSync(join(out, "runner.pid")));

  const stamp = readFileSync(join(out, "cells", "dupes-r1-one", "row.json"), "utf8");
  await runStage(options(out, { resume: true }));
  assert.equal(readFileSync(join(out, "cells", "dupes-r1-one", "row.json"), "utf8"), stamp);
  rmSync(out, { recursive: true, force: true });
});

test("a usage limit is not a miss: the attempt is thrown away, the runner waits, stops, and goes on later", posix, async () => {
  const out = temp();
  const only = (c: { request: string; arm: string }): boolean => c.request === "dupes" && c.arm === "talk2";
  let waits = 0;
  // Calls 0 to 2 of a folder work, the fourth hits the limit: the judge's proof and the plan pass, the discussion is cut in the middle.
  await assert.rejects(runStage(options(out, { only, limitWaitHours: 1, sleep: () => Promise.resolve(void waits++) }, { limitAt: 3 })), Paused);
  assert.equal(waits, 2);
  assert.equal(loadResults(out).rows.length, 0);
  assert.equal(readdirSync(join(out, "discarded")).length, 3);
  const { rows } = await runStage(options(out, { only, resume: true })).then(() => loadResults(out));
  assert.deepEqual([rows[0]?.status, rows[0]?.fellBack], ["ok", false]);
  rmSync(out, { recursive: true, force: true });
});

test("a judge that makes up quotes, or cannot be read, stops the test before any spec is written", posix, async () => {
  for (const judge of ["yes-man", "garbled"] as const) {
    const out = temp();
    await assert.rejects(runStage(options(out, {}, { judge })), /judge/);
    assert.ok(!existsSync(join(out, "cells")));
    rmSync(out, { recursive: true, force: true });
  }
});

test("a spec the product refuses is a failed run; a discussion that breaks down is a fallback, and both are reported", posix, async () => {
  const [a, b] = [temp(), temp()];
  await Promise.resolve();
  await runStage(options(a, { only: (c) => c.request === "dupes" && c.arm === "one" }, { badSpec: true }));
  const failed = loadResults(a).rows[0];
  assert.equal(failed?.status, "failed");
  assert.match(failed?.error ?? "", /spec/i);
  await runStage(options(b, { only: (c) => c.request === "dupes" && c.arm === "talk2" }, { badDebate: true }));
  const fell = loadResults(b).rows[0];
  assert.deepEqual([fell?.status, fell?.fellBack, (fell?.droppedDebaters ?? 0) > 0], ["ok", true, true]);
  for (const d of [a, b]) rmSync(d, { recursive: true, force: true });
});

test("a pinned repository is taken at its commit, without its history or later files", posix, async () => {
  const src = temp();
  const git = (...args: string[]): string => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args], { cwd: src }).toString().trim();
  git("init", "-q");
  writeFileSync(join(src, "a.txt"), "1");
  git("add", ".");
  git("commit", "-qm", "one");
  const commit = git("rev-parse", "HEAD");
  writeFileSync(join(src, "later.txt"), "2");
  git("add", ".");
  git("commit", "-qm", "two");
  const cache = temp();
  const tree = await pinnedFiles("x", { url: "https://example.invalid/x", commit }, cache, src);
  assert.deepEqual(readdirSync(tree), ["a.txt"]);
  await assert.rejects(pinnedFiles("x", { url: src, commit: "0".repeat(40) }, cache));
  for (const d of [src, cache]) rmSync(d, { recursive: true, force: true });
});

test("nothing real starts: not without --confirm-spend, not from a test, not with another model", posix, () => {
  const dir = temp();
  const marker = join(dir, "started");
  mkdirSync(join(dir, "bin"));
  writeFileSync(join(dir, "bin", "claude"), `#!/bin/sh\ntouch '${marker}'\n`);
  chmodSync(join(dir, "bin", "claude"), 0o755);
  const env = { ...process.env, PATH: `${join(dir, "bin")}:${process.env["PATH"] ?? ""}` };
  const cli = (...args: string[]) => spawnSync(process.execPath, [join(UNSTATED_DIR, "run.ts"), "--mode", "real", "--out", join(dir, "out"), ...args], { env, encoding: "utf8" });
  const plain = cli();
  assert.equal(plain.status, 2);
  assert.match(plain.stdout, /list price/);
  assert.match(plain.stderr, /--confirm-spend/);
  assert.equal(cli("--confirm-spend").status, 2, "inside a test even the confirmed run is refused");
  // The stand-in itself: a call for another model is refused; without the real-run switch it answers from the fake provider.
  const calls = join(dir, "calls");
  mkdirSync(calls);
  const shim = (model: string, extra: Record<string, string>) => spawnSync(process.execPath, [join(UNSTATED_DIR, "lib", "shim.ts"), "-p", "--model", model], { env: { ...env, UNSTATED_CALLS: calls, UNSTATED_MODEL: "claude-sonnet-5-5", UNSTATED_CLAUDE: join(dir, "bin", "claude"), UNSTATED_FAKE: JSON.stringify({ profile: "even", seed: "t", request: "dupes", repeat: 0, arm: "one" }), ...extra }, input: "You are the intake stage of OSA", encoding: "utf8" });
  assert.equal(shim("claude-opus-5-6", {}).status, 97);
  assert.equal(shim("claude-sonnet-5-5", { UNSTATED_ALLOW_REAL: "yes" }).status, 0, "the test context keeps it on the fake provider");
  assert.equal(readCalls(calls).length, 1);
  assert.ok(!existsSync(marker), "the real program was never started");
  rmSync(dir, { recursive: true, force: true });
});
