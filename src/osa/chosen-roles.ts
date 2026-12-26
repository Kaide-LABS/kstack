// The roles a person chose for ONE run in a chat ("haiku builds"), kept with the run in `.osa/runs/<run-id>/chosen-roles.json`, so that every later stage and
// every carry-on uses them. osa.config.json is never written. A role that was not named stays on the seat it would have had without the choice.

import { mkdir, readFile } from "node:fs/promises";
import { dirname } from "node:path";
import { z } from "zod";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import type { Seat } from "../domain/independence.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { ProviderIdSchema } from "../domain/run.ts";
import { osaDir } from "../util/paths.ts";
import type { ResolvedRoles } from "./roles.ts";

// The model becomes an argument of an AI tool's command line.
const Choice = z.strictObject({ provider: ProviderIdSchema, model: z.string().regex(/^[a-z0-9][a-z0-9._\/-]{0,80}$/).nullable() });
export const ChosenRoles = z.strictObject({ planner: Choice.optional(), researcher: Choice.optional(), crossChecker: Choice.optional(), builder: Choice.optional(), reviewer: Choice.optional() });
export type ChosenRoles = z.infer<typeof ChosenRoles>;

export const hasChoice = (c: ChosenRoles): boolean => Object.values(c).some((v) => v !== undefined);

const pathOf = (repoDir: string, runId: string): string => `${osaDir(repoDir)}/runs/${runId}/chosen-roles.json`;

/** The roles chosen for a run; none when it has no such file. A file that cannot be read as one is an error: a run must not quietly use other models. */
export async function readChosenRoles(repoDir: string, runId: string): Promise<ChosenRoles> {
  let text: string;
  try {
    text = await readFile(pathOf(repoDir, runId), "utf8");
  } catch (err) {
    if ((err as { code?: unknown }).code === "ENOENT") return {};
    throw err;
  }
  return ChosenRoles.parse(JSON.parse(text));
}

export async function writeChosenRoles(repoDir: string, runId: string, chosen: ChosenRoles): Promise<void> {
  const path = pathOf(repoDir, runId);
  await mkdir(dirname(path), { recursive: true });
  await writeDurably(path, `${JSON.stringify(ChosenRoles.parse(chosen), null, 2)}\n`);
}

const ref = (s: Seat): { provider: Seat["provider"]; model?: string } => ({ provider: s.provider, ...(s.model !== null ? { model: s.model } : {}) });

/**
 * `config` changed so that the chosen roles run as chosen and every other role stays where `before` (the roles without the choice) has it. The two build seats
 * become the reviewer's and the builder's, so the builder writes both builder turns of a phase.
 */
export function withChosenRoles(config: OsaConfig, before: ResolvedRoles, chosen: ChosenRoles): OsaConfig {
  const planner = chosen.planner ?? (before.seats.planner as Seat);
  const builder = chosen.builder ?? before.review.author;
  const reviewer = chosen.reviewer ?? before.review.reviewer;
  const researcher = chosen.researcher ?? before.seats.researcher;
  const crossChecker = chosen.crossChecker ?? before.seats.crossChecker;
  const { rolePins: _pins, builderModel: _builder, reviewerModel: _reviewer, planner: _planner, ...providers } = config.providers;
  const { lateralArchitecture, implication, redTeam, application } = before.seats;
  // With one provider in both seats, the first builder turn of a phase runs on the FIRST seat's model. A builder on the tool's default model has no name to
  // give as `builderModel`, so that seat must name none either; the reviewer's model is then given by `reviewerModel` alone.
  const firstSeatModel = reviewer.provider === builder.provider && builder.model === null ? null : reviewer.model;
  return {
    ...config,
    providers: {
      ...providers,
      pair: [reviewer.provider, builder.provider],
      seatModels: [firstSeatModel, builder.model],
      // Exactly as chosen: no other model is picked to make the review more independent. A weak review is still reported.
      independence: "off",
      planner: ref(planner),
      ...(reviewer.provider !== builder.provider ? { rolePins: { [reviewer.provider]: "reviewer", [builder.provider]: "executor" } } : {}),
      ...(builder.model !== null ? { builderModel: builder.model } : {}),
      ...(reviewer.model !== null ? { reviewerModel: reviewer.model } : {}),
    },
    research: { ...config.research, ...(researcher !== null ? { researcher: ref(researcher) } : {}), ...(crossChecker !== null ? { crossChecker: ref(crossChecker) } : {}) },
    agents: {
      ...config.agents,
      ...(lateralArchitecture !== null ? { lateralArchitectureProvider: lateralArchitecture.provider, ...(lateralArchitecture.model !== null ? { lateralArchitectureModel: lateralArchitecture.model } : {}) } : {}),
      ...(implication !== null ? { implicationProvider: implication.provider, ...(implication.model !== null ? { implicationModel: implication.model } : {}) } : {}),
      ...(redTeam !== null ? { redTeamProvider: redTeam.provider, ...(redTeam.model !== null ? { redTeamModel: redTeam.model } : {}) } : {}),
      ...(application !== null ? { applicationProvider: application.provider, ...(application.model !== null ? { applicationModel: application.model } : {}) } : {}),
    },
  };
}
