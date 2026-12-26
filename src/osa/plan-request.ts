// The plan record of a run: `.osa/runs/<run-id>/plan-request.json`. The build carry-on (osa_build, and `harnessify resume`) needs it to know the run
// was planned and from which draft. The MCP tool osa_plan writes it; a run started from the terminal writes it itself when its plan is made, and a
// terminal run from before that (which has none) can be given one by `backfillPlanRequest`, only when everything the carry-on needs is on disk and
// consistent. The record only names the plan: it grants no approval, and every check of the carry-on (spec-gate hashes, ledger, hash attestation,
// continuity checks, commit-neutrality) still runs from the run's own files.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { sha256String } from "../util/hash.ts";
import { osaDir } from "../util/paths.ts";
import { parseBabyPrd } from "./baby-prd.ts";
import { readResumeState } from "./resume-state.ts";
import { SpecGateRecord, specGateRecordPath } from "./spec-gate.ts";

export const PlanRequestFile = z.strictObject({
  prompt: z.string(),
  files: z.array(z.string()),
  answers: z.record(z.string(), z.string()).default({}),
  plan_sha256: z.string(),
  created_at: z.string(),
  /** True for a record made afterwards from the run's files: the prompt and attachments were not kept, so they are empty. */
  backfilled: z.boolean().optional(),
});
export type PlanRequestFile = z.infer<typeof PlanRequestFile>;

export function planRequestPath(repoDir: string, runId: string): string {
  return `${osaDir(repoDir)}/runs/${runId}/plan-request.json`;
}

/** Writes the record for a run planned from the terminal. `plan` is the exact draft text that was saved. */
export async function writePlanRequest(repoDir: string, runId: string, input: { readonly prompt: string; readonly files: readonly string[]; readonly answers: Readonly<Record<string, string>>; readonly plan: string }): Promise<void> {
  const path = planRequestPath(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  const body = { prompt: input.prompt, files: [...input.files], answers: { ...input.answers }, plan_sha256: sha256String(input.plan), created_at: new Date().toISOString() };
  await writeFile(path, JSON.stringify(body, null, 2) + "\n", "utf8");
}

async function readText(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch {
    return null;
  }
}

export type BackfillResult = { readonly ok: true; readonly wrote: boolean } | { readonly ok: false; readonly message: string };

/**
 * Makes the plan record of a run that lacks it (a run started from the terminal before the pipeline wrote it). Writes nothing and says exactly what
 * is missing unless: the run's event log shows a Harnessify run started it, its plan file (runs/<id>/baby-prd.md) is present and parses, the plan is
 * the one that was locked (when a lock was recorded), and its spec record and saved resume state are present and readable. An existing record is
 * never replaced.
 */
export async function backfillPlanRequest(repoDir: string, runId: string): Promise<BackfillResult> {
  if ((await readText(planRequestPath(repoDir, runId))) !== null) return { ok: true, wrote: false };
  const refuse = (what: string): BackfillResult => ({ ok: false, message: `error: run ${runId} cannot be carried on from the command line: ${what} Nothing was changed.` });
  const eventsText = await readText(`${osaDir(repoDir)}/runs/${runId}/events.jsonl`);
  if (eventsText === null) return refuse(`its event log (.osa/runs/${runId}/events.jsonl) is missing.`);
  let started = false;
  let lockedSha: string | null = null;
  for (const line of eventsText.split("\n")) {
    if (line.trim() === "") continue;
    try {
      const e = JSON.parse(line) as { event?: unknown; data?: { sha256?: unknown } };
      if (e.event === "run_started") started = true;
      if (e.event === "prd_locked" && typeof e.data?.sha256 === "string") lockedSha = e.data.sha256;
    } catch {
      // a damaged line says nothing
    }
  }
  if (!started) return refuse("its event log has no run_started event, so it was not started by KStack.");
  const draft = await readText(`${repoDir}/runs/${runId}/baby-prd.md`);
  if (draft === null) return refuse(`its plan file runs/${runId}/baby-prd.md is missing.`);
  try {
    parseBabyPrd(draft);
  } catch {
    return refuse(`its plan file runs/${runId}/baby-prd.md cannot be read as a plan.`);
  }
  const sha = sha256String(draft);
  if (lockedSha !== null && lockedSha !== sha) return refuse(`its plan file runs/${runId}/baby-prd.md changed after it was locked (the locked hash does not match).`);
  const gateText = await readText(specGateRecordPath(repoDir, runId));
  if (gateText === null) return refuse(`it never reached the spec: .osa/runs/${runId}/spec-gate.json is missing. There is nothing to carry on from; start the build again.`);
  try {
    SpecGateRecord.parse(JSON.parse(gateText));
  } catch {
    return refuse(`its spec record .osa/runs/${runId}/spec-gate.json cannot be read.`);
  }
  if ((await readResumeState(repoDir, runId)) === null) return refuse(`its saved resume state .osa/runs/${runId}/resume-state.json is missing or cannot be read.`);
  const path = planRequestPath(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  const body = { prompt: "", files: [], answers: {}, plan_sha256: sha, created_at: new Date().toISOString(), backfilled: true };
  await writeFile(path, JSON.stringify(body, null, 2) + "\n", { encoding: "utf8", flag: "wx" }).catch((err: NodeJS.ErrnoException) => {
    if (err.code !== "EEXIST") throw err;
  });
  return { ok: true, wrote: true };
}
