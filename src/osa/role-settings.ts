// The settings that gave every turn of a run its AI tool and model, kept with the run in `.osa/runs/<run-id>/role-settings.json` as it was approved with them.
// The seats and roles in the run's events do not give them back: they do not say who writes the FIRST builder turn, nor the model of a seat that names none.
// A build that is carried on takes them from here, never from osa.config.json as it is by then.

import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { UsageError } from "../domain/errors.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import { osaDir } from "../util/paths.ts";

const Model = z.string().min(1);
const RoleSettings = z.strictObject({
  rolePins: z.partialRecord(ProviderIdSchema, z.enum(["executor", "reviewer"])).optional(),
  builderModel: Model.optional(),
  reviewerModel: Model.optional(),
  modelOverrides: z.partialRecord(ProviderIdSchema, Model).optional(),
  premortem: z.strictObject({ provider: ProviderIdSchema.optional(), model: Model.optional() }).optional(),
});
export type RoleSettings = z.infer<typeof RoleSettings>;

const pathOf = (repoDir: string, runId: string): string => `${osaDir(repoDir)}/runs/${runId}/role-settings.json`;

export async function writeRoleSettings(repoDir: string, runId: string, config: OsaConfig): Promise<void> {
  const { rolePins, builderModel, reviewerModel, modelOverrides } = config.providers;
  const { provider, model } = config.premortem;
  const path = pathOf(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  // JSON leaves out what is not set.
  await writeDurably(path, `${JSON.stringify({ rolePins, builderModel, reviewerModel, modelOverrides, premortem: { provider, model } }, null, 2)}\n`);
}

/** Null for a run from before they were kept. A file that cannot be read stops the build: it must not quietly go on with other models. */
export async function readRoleSettings(repoDir: string, runId: string): Promise<RoleSettings | null> {
  let text: string;
  try {
    text = await readFile(pathOf(repoDir, runId), "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return null;
    throw err;
  }
  try {
    return RoleSettings.parse(JSON.parse(text));
  } catch {
    throw new UsageError(`${pathOf(repoDir, runId)} cannot be read, so it is not known which AI models this build was approved with. Nothing was run. Start a new run.`);
  }
}
