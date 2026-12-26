// The spec discussion's settings: auto by default (large tasks only, see task-grade.test.ts), nothing new in the default config, unknown keys refused, ranges checked.

import { test } from "node:test";
import assert from "node:assert/strict";
import { OsaConfig, defaultOsaConfig } from "../domain/osa-config.ts";
import { OSA_EVENT_NAMES } from "./events.ts";

test("the default config has no spec key at all, so it is exactly what it was before the spec discussion existed", () => {
  const cfg = defaultOsaConfig();
  assert.equal("spec" in cfg, false);
  assert.deepEqual(Object.keys(cfg).sort(), ["agents", "build", "index", "intake", "level", "memory", "monitor", "premortem", "process", "providers", "research", "tests", "trim"].sort());
  assert.equal(JSON.stringify(OsaConfig.parse({})), JSON.stringify(defaultOsaConfig()));
  assert.equal(cfg.spec?.discussion.enabled === true, false);
});

test("a spec key with nothing set gives the discussion on auto with its defaults: 2 debaters, the stated budgets", () => {
  const d = OsaConfig.parse({ spec: {} }).spec?.discussion;
  assert.deepEqual(d, { enabled: "auto", debaters: 2, allowSingleProvider: false, maxTokens: 300_000, maxStageMs: 1_200_000, callTimeoutMs: 300_000 });
  assert.equal(OsaConfig.parse({ spec: { discussion: {} } }).spec?.discussion.enabled, "auto");
  for (const enabled of [true, false]) assert.equal(OsaConfig.parse({ spec: { discussion: { enabled } } }).spec?.discussion.enabled, enabled, "what a config says keeps its meaning");
  assert.equal(OsaConfig.parse({ spec: { discussion: { enabled: true } } }).spec?.discussion.debaters, 2);
});

test("the number of debaters is 2 to 4; seats, writer and limits are read; unknown keys are refused", () => {
  const set = (discussion: unknown) => OsaConfig.safeParse({ spec: { discussion } });
  for (const n of [2, 3, 4]) assert.equal(set({ debaters: n }).success, true, String(n));
  for (const n of [1, 5, 0, 2.5, "3"]) assert.equal(set({ debaters: n }).success, false, String(n));
  assert.equal(set({ seats: [{ provider: "claude", model: "opus" }, { provider: "codex-cli" }] }).success, true, "a provider alias is accepted");
  assert.equal(set({ seats: [] }).success, false);
  assert.equal(set({ seats: Array.from({ length: 5 }, () => ({ provider: "codex-cli" })) }).success, false);
  assert.equal(set({ writer: { provider: "codex-cli", model: "m" } }).success, true);
  assert.equal(set({ maxTokens: 999 }).success, false);
  assert.equal(set({ maxStageMs: 9_000 }).success, false);
  assert.equal(set({ callTimeoutMs: 500 }).success, false);
  assert.equal(set({ enabled: "yes" }).success, false);
  assert.equal(set({ questions: true }).success, false, "unknown key");
  assert.equal(OsaConfig.safeParse({ spec: { other: 1 } }).success, false, "unknown key under spec");
});

test("the events of the discussion are known event names", () => {
  for (const n of ["spec_discussion_started", "spec_discussion_progress", "spec_discussion_debater_dropped", "spec_discussion_settled", "spec_discussion_checks", "spec_discussion_budget_stop", "spec_discussion_fallback", "spec_discussion_done"]) {
    assert.ok((OSA_EVENT_NAMES as readonly string[]).includes(n), n);
  }
});
