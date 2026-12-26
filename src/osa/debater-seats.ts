// The seats the spec discussion gets under a config: the settings and the run's own seats in, `chooseDebaterSeats` (spec-discussion-rules.ts) decides. Pure.

import type { Seat } from "../domain/independence.ts";
import { resolvePool } from "../domain/osa-config.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import { plannerSeatOf } from "./seats.ts";
import { chooseDebaterSeats } from "./spec-discussion-rules.ts";
import type { DebaterSeats } from "./spec-discussion-rules.ts";

type Discussion = NonNullable<OsaConfig["spec"]>["discussion"];

/** A seat with the model it will be asked for: its own, else the person's `providers.modelOverrides`, else null (the provider's default). */
export function seatWithModel(config: OsaConfig, s: { readonly provider: Seat["provider"]; readonly model?: string | null | undefined }): Seat {
  return { provider: s.provider, model: s.model ?? config.providers.modelOverrides?.[s.provider] ?? null };
}

/** The debaters' seats for `discussion` in a run with `config` (after the seat plan was applied). */
export function debaterSeatsFor(config: OsaConfig, discussion: Pick<Discussion, "debaters" | "seats" | "allowSingleProvider">): DebaterSeats {
  const { pair, seatModels, builderModel, reviewerModel, models } = config.providers;
  const inUse = [
    { provider: pair[0], model: reviewerModel ?? seatModels[0] },
    { provider: pair[1], model: builderModel ?? seatModels[1] },
    { provider: pair[0], model: seatModels[0] },
    { provider: pair[1], model: seatModels[1] },
    plannerSeatOf(config),
  ];
  return chooseDebaterSeats({
    count: discussion.debaters,
    explicit: discussion.seats?.map((s) => seatWithModel(config, s)),
    pool: resolvePool(config, { pair, seatModels }).map((s) => seatWithModel(config, s)),
    allowSingleProvider: discussion.allowSingleProvider,
    inUse: inUse.map((s) => seatWithModel(config, s)),
    listed: models,
  });
}
