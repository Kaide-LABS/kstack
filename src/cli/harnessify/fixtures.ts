import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestsState } from "../../osa/tests-passed.ts";
import type { HarnessifyDeps } from "./index.ts";

export interface FakeRun {
  runsDir: string;
  folder: string;
  runId: string;
  appendEvent(event: string, data?: unknown): Promise<void>;
  finish(final: { ok?: boolean; error?: string | null; cancelled?: boolean; review?: string; stage?: string; tests?: TestsState }): Promise<void>;
  suite(result: string): Promise<void>;
  cleanup(): Promise<void>;
}

export async function makeFakeRun(runId = "run-1"): Promise<FakeRun> {
  const runsDir = await mkdtemp(join(tmpdir(), "harnessify-"));
  const folder = join(runsDir, runId);
  await mkdir(folder, { recursive: true });
  const events = join(folder, "events.jsonl");
  await writeFile(events, "", "utf8");
  return {
    runsDir,
    folder,
    runId,
    appendEvent: async (event, data = {}) => {
      await writeFile(events, JSON.stringify({ schema_version: 1, at: new Date().toISOString(), run_id: runId, event, data }) + "\n", { flag: "a" });
    },
    finish: async (f) => {
      const report = f.error !== undefined && f.error !== null ? null : { ok: f.ok ?? true, stage: f.stage ?? "done", ...(f.review !== undefined ? { review: { author: "a", reviewer: "b", level: f.review, text: "t" } } : {}), ...(f.tests !== undefined ? { tests: { state: f.tests, reason: null } } : {}) };
      await writeFile(join(folder, "mcp-result.json"), JSON.stringify({ finished_at: new Date().toISOString(), report, error: f.error ?? null, cancelled: f.cancelled ?? false }), "utf8");
    },
    suite: async (result) => {
      await writeFile(join(folder, "suite-runs.json"), JSON.stringify({ schema_version: 1, run_id: runId, runs: [{ kind: "phase", phase: 1, result }] }), "utf8");
    },
    cleanup: () => rm(runsDir, { recursive: true, force: true }),
  };
}

export type CapturingDeps = HarnessifyDeps & { outText(): string; errText(): string };

export function capturingDeps(runsDir: string, pollIntervalMs = 100): CapturingDeps {
  let out = "";
  let err = "";
  return {
    runsDir,
    pollIntervalMs,
    now: () => 0,
    out: { write: (c: string) => void (out += c) },
    err: { write: (c: string) => void (err += c) },
    runFlow: () => Promise.reject(new Error("runFlow must not be called")),
    resume: () => Promise.reject(new Error("resume must not be called")),
    cancel: () => Promise.reject(new Error("cancel must not be called")),
    hostName: () => "test-host",
    notify: () => Promise.reject(new Error("notify must not be called")),
    notifyConfig: false,
    outText: () => out,
    errText: () => err,
  };
}
