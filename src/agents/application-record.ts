// What the final check found, kept with the run, so that a build that was cut off after the check does not pay for it again
// (docs/osa/LATER_LIST.md). Only a passed check is taken over, only when no builder has worked since, and only for the very files and requirements it
// was made for; the reply is judged again by the same rules (evaluateEvidence), so the record can never say more than the reply did.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { sha256String } from "../util/hash.ts";
import { osaDir } from "../util/paths.ts";
import { redactJson } from "../util/redact.ts";
import { committedFiles } from "../verify/git.ts";
import { ApplicationReportSchema, evaluateEvidence, type ApplicationReport, type ApplicationVerdict, type Criterion } from "./application.ts";

const CheckRecord = z.strictObject({ schema_version: z.literal(1), project_sha256: z.string().min(1), criteria_sha256: z.string().min(1), report: ApplicationReportSchema });

const recordPath = (repoDir: string, runId: string): string => `${osaDir(repoDir)}/runs/${runId}/application-check.json`;
const criteriaHash = (criteria: readonly Criterion[]): string => sha256String(JSON.stringify(criteria.map((c) => [c.id, c.text])));
/** The committed files of the project, by content, without what KStack itself writes after a build. */
async function projectHash(repoDir: string): Promise<string> {
  return sha256String((await committedFiles(repoDir)).filter((f) => !/^(?:runs|\.osa)\//.test(f.path) && f.path !== "BUILD_COMPLETE.md").map((f) => `${f.id} ${f.path}`).sort().join("\n"));
}

/** Before any builder starts, and before a check: what an earlier check found does not count any more. */
export async function dropCheck(repoDir: string, runId: string): Promise<void> {
  await rm(recordPath(repoDir, runId), { force: true });
}

export async function keepCheck(repoDir: string, runId: string, criteria: readonly Criterion[], report: ApplicationReport): Promise<void> {
  const path = recordPath(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(redactJson({ schema_version: 1, project_sha256: await projectHash(repoDir), criteria_sha256: criteriaHash(criteria), report }), null, 2) + "\n", "utf8");
}

/** The passed check of this very project, or null. Anything unread, changed or not passed is null: the check is then made. */
export async function passedCheck(repoDir: string, runId: string, criteria: readonly Criterion[]): Promise<ApplicationVerdict | null> {
  try {
    const saved = CheckRecord.parse(JSON.parse(await readFile(recordPath(repoDir, runId), "utf8")));
    if (saved.criteria_sha256 !== criteriaHash(criteria) || saved.project_sha256 !== (await projectHash(repoDir))) return null;
    const verdict = evaluateEvidence(criteria, saved.report);
    return verdict.passed ? { ...verdict, fromEarlier: true } : null;
  } catch {
    return null;
  }
}
