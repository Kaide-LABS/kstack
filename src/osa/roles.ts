// Who does what in a run, as it will REALLY run. Reads the final config (after `roles` has been expanded and the seats chosen) and answers, for
// each role, which provider and model it lands on -- using the same functions the pipeline uses to decide (the build's turn planner, research
// routing, the lateral/application choosers), so the table cannot drift from what runs. Pure: no I/O.

import { ADAPTER_REGISTRY } from "../adapters/registry.ts";
import { classifyModel } from "../adapters/model-classes.ts";
import { chooseApplicationProvider } from "../agents/application.ts";
import { chooseLateralProvider } from "../agents/lateral-architecture.ts";
import { planTurnSequence } from "../dispatch/plan.ts";
import type { TurnPlan } from "../dispatch/plan.ts";
import { independenceOf } from "../domain/independence.ts";
import type { Independence, Seat } from "../domain/independence.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import type { ProviderId } from "../domain/run.ts";
import { isTextCapable } from "../ports/text-provider.ts";
import { chooseResearchProviders } from "../research/routing.ts";
import { modelFor, plannerSeatOf, seatKey } from "./seats.ts";

/** Every role a run assigns. */
export const ROLE_NAMES = ["planner", "researcher", "crossChecker", "builder", "reviewer", "lateralArchitecture", "implication", "redTeam", "application"] as const;
export type RoleName = (typeof ROLE_NAMES)[number];

/** What {@link resolveRoles} needs to know about the providers. Defaults read the real adapters. */
export interface RoleProbe {
  readonly hasWebSearch: (p: ProviderId) => boolean;
  readonly hasNoFileAccess: (p: ProviderId) => boolean;
  readonly canExecute: (p: ProviderId) => boolean;
}

export const DEFAULT_ROLE_PROBE: RoleProbe = {
  hasWebSearch: (p) => {
    const a = ADAPTER_REGISTRY[p];
    return isTextCapable(a) && a.textCapabilities.webSearch;
  },
  hasNoFileAccess: (p) => {
    const a = ADAPTER_REGISTRY[p];
    return isTextCapable(a) && a.textCapabilities.webContainment === "no-file-access";
  },
  canExecute: (p) => {
    const a = ADAPTER_REGISTRY[p];
    return isTextCapable(a) && a.textCapabilities.execute;
  },
};

/** The resolved assignment of every role. A role that is switched off, or that cannot be resolved, is `null`. */
export interface ResolvedRoles {
  readonly seats: Readonly<Record<RoleName, Seat | null>>;
  /** The build's author (the seat whose diff is reviewed) and reviewer, and how independent that review is. */
  readonly review: { readonly author: Seat; readonly reviewer: Seat; readonly level: Independence };
  /** Who writes the first builder turn of a full phase, when that is not the builder (the author): by default the two seats take one turn each. */
  readonly firstBuilder?: Seat;
}

/** The roles as plain text (`provider (model)`), for the run log and the plan summary. `withFirst`: with `firstBuilder` where there is one, which only a chat asks for. */
export function describeRoleSeats(r: ResolvedRoles, withFirst = false): Readonly<Record<RoleName, string | null> & { firstBuilder?: string }> {
  const out = {} as Record<RoleName, string | null> & { firstBuilder?: string };
  for (const name of ROLE_NAMES) out[name] = r.seats[name] === null ? null : seatKey(r.seats[name] as Seat);
  if (withFirst && r.firstBuilder !== undefined) out.firstBuilder = seatKey(r.firstBuilder);
  return out;
}

/** Resolves every role from the final config. `candidates` are the seats OSA may pick a lateral reviewer from. */
export function resolveRoles(config: OsaConfig, candidates: readonly Seat[], probe: RoleProbe = DEFAULT_ROLE_PROBE): ResolvedRoles {
  const { pair, seatModels } = config.providers;
  const seatOf = (provider: ProviderId, model: string | null): Seat => ({ provider, model: model ?? config.providers.modelOverrides?.[provider] ?? null });

  // The build: the same turn planner the dispatch uses. Slot 1 writes the diff under review; slot 2 reviews it.
  const turns: readonly TurnPlan[] = planTurnSequence({
    executor_providers: pair,
    seat_models: seatModels,
    reviewer_provider: null,
    ...(config.providers.rolePins !== undefined ? { role_pins: config.providers.rolePins } : {}),
    ...(config.providers.builderModel !== undefined ? { builder_model: config.providers.builderModel } : {}),
    ...(config.providers.reviewerModel !== undefined ? { reviewer_model: config.providers.reviewerModel } : {}),
  });
  const author = seatOf((turns[1] as TurnPlan).provider, (turns[1] as TurnPlan).model ?? null);
  const reviewer = seatOf((turns[2] as TurnPlan).provider, (turns[2] as TurnPlan).model ?? null);
  const first = seatOf((turns[0] as TurnPlan).provider, (turns[0] as TurnPlan).model ?? null);

  const own = plannerSeatOf(config);
  const planner = seatOf(own.provider, own.model);

  let researcher: Seat | null = null;
  let crossChecker: Seat | null = null;
  if (config.research.enabled) {
    const pin = (r: { readonly provider: ProviderId; readonly model?: string | undefined } | undefined) => (r === undefined ? undefined : { provider: r.provider, model: r.model ?? config.providers.modelOverrides?.[r.provider] ?? null });
    try {
      const routing = chooseResearchProviders(pair, probe.hasWebSearch, probe.hasNoFileAccess, seatModels, { researcher: pin(config.research.researcher), reviewer: pin(config.research.crossChecker) });
      researcher = seatOf(routing.researcher, routing.researcherModel);
      crossChecker = seatOf(routing.reviewer, routing.reviewerModel);
    } catch {
      // No provider with web search: the research stage will fail loudly itself; the table just leaves these empty.
    }
  }

  let lateral: Seat | null = null;
  if (config.agents.lateralArchitecture) {
    const c = chooseLateralProvider(config.agents, planner, candidates);
    lateral = seatOf(c.provider, c.model);
  }

  let implication: Seat | null = null;
  if (config.agents.implication) {
    const provider = config.agents.implicationProvider ?? pair[1];
    implication = seatOf(provider, config.agents.implicationModel ?? modelFor(config, provider, 1));
  }

  let redTeam: Seat | null = null;
  if (config.agents.redTeam) {
    const provider = config.agents.redTeamProvider ?? pair[1];
    redTeam = seatOf(provider, config.agents.redTeamModel ?? modelFor(config, provider, 1));
  }

  let application: Seat | null = null;
  if (config.agents.application) {
    try {
      const provider = chooseApplicationProvider(config.agents, pair, probe.canExecute);
      application = seatOf(provider, config.agents.applicationModel ?? modelFor(config, provider, 1));
    } catch {
      // Nobody can run commands: the application check will fail loudly itself.
    }
  }

  return {
    seats: { planner, researcher, crossChecker, builder: author, reviewer, lateralArchitecture: lateral, implication, redTeam, application },
    review: { author, reviewer, level: independenceOf(author, reviewer, classifyModel) },
    ...(seatKey(first) !== seatKey(author) ? { firstBuilder: first } : {}),
  };
}
