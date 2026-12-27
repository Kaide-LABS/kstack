// What the final check found, kept with the run, so that a run that is carried on does not pay for it again (docs/osa/LATER_LIST.md): a passed check, and the
// answers of a check that did not get through. They are taken over only when no builder has worked since, and only for the very files and requirements they
// were made for; the replies are judged again by the same rules (evaluateEvidence), so the record can never say more than the replies did.

import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { sha256String } from "../util/hash.ts";
import { osaDir } from "../util/paths.ts";
import { redactJson } from "../util/redact.ts";
import { committedFiles } from "../verify/git.ts";
import { ApplicationReportSchema, evaluateEvidence, seenFailing, type ApplicationReport, type ApplicationVerdict, type Criterion } from "./application.ts";

const CheckRecord = z.strictObject({ schema_version: z.literal(1), project_sha256: z.string().min(1), criteria_sha256: z.string().min(1), report: ApplicationReportSchema });

const recordPath = (repoDir: string, runId: string): string => `${osaDir(repoDir)}/runs/${runId}/application-check.json`;
const criteriaHash = (criteria: readonly Criterion[]): string => sha256String(JSON.stringify(criteria.map((c) => [c.id, c.text])));
/** The committed files of the project, by content, without what KStack itself writes after a build. */
export async function projectHash(repoDir: string): Promise<string> {
  return sha256String((await committedFiles(repoDir)).filter((f) => !/^(?:runs\/[0-9a-f]{8}-[0-9a-f-]{27}|\.osa)\//.test(f.path) && f.path !== "BUILD_COMPLETE.md").map((f) => `${f.id} ${f.path}`).sort().join("\n"));
}

/** Before any builder starts: what an earlier check found does not count any more. */
export async function dropCheck(repoDir: string, runId: string): Promise<void> {
  await rm(recordPath(repoDir, runId), { force: true });
}

/** `project`: the {@link projectHash} of what the check was given, taken before its copy was made. Files saved while it runs are not in that copy. */
export async function keepCheck(repoDir: string, runId: string, criteria: readonly Criterion[], report: ApplicationReport, project: string): Promise<void> {
  const path = recordPath(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify(redactJson({ schema_version: 1, project_sha256: project, criteria_sha256: criteriaHash(criteria), report }), null, 2) + "\n", "utf8");
}

/** What an earlier session left: nothing, the answers for this very project, or that the project is not the one the run left (then no answer counts). */
export type EarlierCheck = { readonly kind: "none" } | { readonly kind: "changed" } | { readonly kind: "same"; readonly report: ApplicationReport };

export async function earlierCheck(repoDir: string, runId: string, criteria: readonly Criterion[]): Promise<EarlierCheck> {
  try {
    const saved = CheckRecord.parse(JSON.parse(await readFile(recordPath(repoDir, runId), "utf8")));
    if (saved.project_sha256 !== (await projectHash(repoDir))) return { kind: "changed" };
    if (saved.criteria_sha256 !== criteriaHash(criteria)) return { kind: "none" };
    // Something was seen failing: that check had its result. Made again, it is made whole.
    return evaluateEvidence(criteria, saved.report).unmet.some(seenFailing) ? { kind: "none" } : { kind: "same", report: saved.report };
  } catch {
    return { kind: "none" };
  }
}

/** The passed check of this very project, or null. Anything unread, changed or not passed is null: the check is then made. */
export async function passedCheck(repoDir: string, runId: string, criteria: readonly Criterion[]): Promise<ApplicationVerdict | null> {
  const earlier = await earlierCheck(repoDir, runId, criteria);
  if (earlier.kind !== "same") return null;
  const verdict = evaluateEvidence(criteria, earlier.report);
  return verdict.passed ? { ...verdict, fromEarlier: true } : null;
}
