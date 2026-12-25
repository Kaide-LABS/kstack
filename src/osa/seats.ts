// Who sits where. A run has two SEATS: seat 0 plans, writes the first executor turn and (by default) reviews; seat 1 writes the second
// executor turn, whose work seat 0 then reviews. A seat is a provider AND a model, so one provider on two models is a valid pair: that is
// how a person with a single subscription still gets a review by a different model.
//
// Nothing here refuses. OSA used to insist on two different providers; the bias a review is meant to remove belongs to the model, not to the
// vendor's tool (src/domain/independence.ts). `planSeats` picks the most independent arrangement the available providers and models allow,
// and says plainly how independent it is.

import { UsageError } from "../domain/errors.ts";
import { chooseReviewerSeat, describeIndependence, independenceOf, independenceRank, bandRank } from "../domain/independence.ts";
import type { Independence, ModelClassifier, Seat } from "../domain/independence.ts";
import type { OsaConfig } from "../domain/osa-config.ts";
import type { ProviderId } from "../domain/run.ts";
import type { KiroListedModel } from "../adapters/kiro-cli.ts";
import { classifyModel, knownModels, kiroExcludedWarning, KIRO_EXCLUDED_MODELS } from "../adapters/model-classes.ts";
import type { PreflightSummary } from "../verify/preflight.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import type { TextCall } from "../ports/text-provider.ts";

/** Tie-break order when several providers are usable: the ones OSA has been verified against first. */
export const PROVIDER_PREFERENCE: readonly ProviderId[] = ["claude-code", "codex-cli", "opencode-cli", "copilot-cli", "antigravity-cli", "kiro-cli"];

/**
 * The providers OSA's AUTOMATIC choice uses when it has any of them: the ones whose build turns have been run end to end by OSA. The others (OpenCode,
 * Copilot, Antigravity) work when the person names them in `providers.pair`, and are chosen automatically only when no provider from this list is usable,
 * because a build that stops half way on a provider nobody has run a build on is a worse surprise than a slightly less varied pair.
 * kiro-cli is listed by owner decision, before any live build of OSA on it: its build turns are verified against the CLI's help and a fake CLI, not yet
 * run end to end. Its models come from Kiro's own listing (see {@link discoverKiroModels}), and kimi-k3 is among them, flagged.
 */
export const AUTO_PROVIDERS: readonly ProviderId[] = ["claude-code", "codex-cli", "kiro-cli"];

/** The providers that passed preflight, in {@link PROVIDER_PREFERENCE} order. Pure. */
export function healthyProviders(summary: Pick<PreflightSummary, "providers">): ProviderId[] {
  const ok = new Set(summary.providers.filter((p) => p.problems.length === 0).map((p) => p.provider));
  return PROVIDER_PREFERENCE.filter((p) => ok.has(p));
}

export interface SeatInput {
  readonly config: OsaConfig;
  /** The config file set `providers.pair` itself (otherwise OSA chooses the providers). */
  readonly pairSet: boolean;
  /** Providers that passed preflight. Ignored when the pair is set. */
  readonly healthy: readonly ProviderId[];
  /** Models a provider reported (e.g. `opencode models`). Used when neither the config nor the adapter names any. */
  readonly discovered?: Readonly<Partial<Record<ProviderId, readonly string[]>>>;
  /** Kiro model ids the Kiro listing flags as Excluded Models (in addition to {@link KIRO_EXCLUDED_MODELS}). Only warns; the models stay eligible. */
  readonly kiroExcluded?: readonly string[];
  readonly classify?: ModelClassifier;
  /** Providers that passed preflight but did not answer a test call, with why (see {@link probeProviders}). Reported in the notes. */
  readonly skipped?: readonly { readonly provider: ProviderId; readonly reason: string }[];
  /** Why KStack did not start a provider's tool that it found (it lies in the project), in the words for a person. */
  readonly refusals?: readonly string[];
}

export interface SeatPlan {
  readonly pair: readonly [ProviderId, ProviderId];
  readonly seatModels: readonly [string | null, string | null];
  /** Every seat OSA may hand an independent job to (lateral agent, reviewers): each usable provider on each of its known models. */
  readonly candidates: readonly Seat[];
  /** The build review: seat 1 writes, seat 0 reviews. */
  readonly review: { readonly author: Seat; readonly reviewer: Seat; readonly level: Independence };
  /** True when OSA chose the providers (the config did not set a pair). */
  readonly auto: boolean;
  /** Plain-language account of the choice, for the run log and the summary. */
  readonly notes: readonly string[];
  /** Run warnings about the chosen seats: a seat on a Kiro Excluded Model (automatic or named) says the AWS output indemnity may not cover it. */
  readonly warnings: readonly string[];
}

/** What Kiro's own model listing gave the seat planner: the models it may choose from, and the ids it flags as Excluded Models. */
export interface KiroDiscovery {
  readonly models: readonly string[];
  readonly kiroExcluded: readonly string[];
  readonly warnings: readonly string[];
}

/**
 * Kiro's models for the seat planner, from `listing` (the adapter's `listModels`). Kiro's own `auto` chooser is not a model, so it is left out. A
 * listing that fails or lists no usable model falls back to {@link knownModels} and says so in `warnings`; it never throws.
 */
export async function discoverKiroModels(listing: () => Promise<readonly KiroListedModel[]>): Promise<KiroDiscovery> {
  const fallback = (why: string): KiroDiscovery => ({
    models: knownModels("kiro-cli"),
    kiroExcluded: [],
    warnings: [`kiro-cli's model list could not be read (${why}), so Harnessify chooses among its built-in models: ${knownModels("kiro-cli").join(", ")}.`],
  });
  try {
    const models = (await listing()).filter((m) => m.id !== "auto");
    if (models.length === 0) return fallback("it lists no model Harnessify can choose");
    return { models: models.map((m) => m.id), kiroExcluded: models.filter((m) => m.kiroExcluded).map((m) => m.id), warnings: [] };
  } catch (err) {
    return fallback(err instanceof Error ? err.message : String(err));
  }
}

function modelsFor(input: SeatInput, provider: ProviderId): readonly string[] {
  return input.config.providers.models?.[provider] ?? input.discovered?.[provider] ?? knownModels(provider);
}

/** The seats OSA may choose by itself for a provider: every model the provider offers, Kiro's Excluded Models included (their flag is information only). */
function seatsOf(input: SeatInput, provider: ProviderId): Seat[] {
  const models = modelsFor(input, provider);
  return models.length === 0 ? [{ provider, model: null }] : models.map((model) => ({ provider, model }));
}

/** The author seat among one provider's models: a mid-capability model if there is one (the reviewer can then be stronger), else the first. */
function pickAuthor(candidates: readonly Seat[], classify: ModelClassifier): Seat | null {
  const mid = candidates.find((s) => classify(s).band === "mid");
  if (mid !== undefined) return mid;
  const known = candidates.filter((s) => classify(s).band !== "unknown").sort((a, b) => bandRank(classify(a).band) - bandRank(classify(b).band));
  return known[0] ?? candidates[0] ?? null;
}

/** Both seats on ONE provider: choose its models so that the reviewer is as independent from the author as that provider's models allow. */
function sameProviderSeats(provider: ProviderId, candidates: readonly Seat[], set: readonly [string | null, string | null], classify: ModelClassifier): [Seat, Seat] {
  const [m0, m1] = set;
  if (m0 !== null && m1 !== null) return [{ provider, model: m0 }, { provider, model: m1 }];
  if (m1 !== null) {
    const author: Seat = { provider, model: m1 };
    return [m0 !== null ? { provider, model: m0 } : (chooseReviewerSeat(author, candidates, classify)?.seat ?? { provider, model: null }), author];
  }
  if (m0 !== null) {
    const reviewer: Seat = { provider, model: m0 };
    return [reviewer, chooseReviewerSeat(reviewer, candidates, classify)?.seat ?? { provider, model: null }];
  }
  const author = pickAuthor(candidates, classify) ?? { provider, model: null };
  return [chooseReviewerSeat(author, candidates, classify)?.seat ?? { provider, model: null }, author];
}

/** The best ordered pair of DIFFERENT providers among the usable ones: the most independent, ties to the earlier in the preference order. */
function bestProviderPair(healthy: readonly ProviderId[], classify: ModelClassifier): [ProviderId, ProviderId] {
  let best: { pair: [ProviderId, ProviderId]; rank: number } | null = null;
  for (const a of healthy) {
    for (const b of healthy) {
      if (a === b) continue;
      const rank = independenceRank(independenceOf({ provider: b, model: null }, { provider: a, model: null }, classify));
      if (best === null || rank > best.rank) best = { pair: [a, b], rank };
    }
  }
  return (best as { pair: [ProviderId, ProviderId] }).pair;
}

/** Chooses the two seats. Never refuses a configuration; throws {@link UsageError} only when no provider is usable at all. */
export function planSeats(input: SeatInput): SeatPlan {
  const classify = input.classify ?? classifyModel;
  const { providers } = input.config;
  const notes: string[] = [];
  const auto = !input.pairSet;

  let seat0: Seat;
  let seat1: Seat;
  let usable: ProviderId[];

  if (auto) {
    if (input.healthy.length === 0) {
      if (input.refusals !== undefined && input.refusals.length > 0) throw new UsageError(`No AI provider is usable. ${input.refusals.join(" ")}`);
      const why = (input.skipped ?? []).map((s) => (s.reason.startsWith(s.provider) ? s.reason : `${s.provider}: ${s.reason}`)).join("; ");
      throw new UsageError(
        why === ""
          ? "No AI provider is usable: install and sign in to at least one of Claude Code, Codex CLI, Antigravity CLI, OpenCode or GitHub Copilot CLI (run `harnessify doctor` to see what is missing)."
          : `No AI provider answered a test call (${why}). If a provider's default model is not available to your account, name one in osa.config.json (providers.modelOverrides); run \`harnessify doctor\` to see what is installed.`,
      );
    }
    notes.push(...(input.refusals ?? []));
    for (const s of input.skipped ?? []) {
      notes.push(`${s.provider} is installed and signed in but did not answer a test call (${s.reason}), so it was left out. If its default model is not available to your account, name one in osa.config.json: providers.modelOverrides.`);
    }
    const verified = input.healthy.filter((p) => AUTO_PROVIDERS.includes(p));
    usable = verified.length > 0 ? verified : [...input.healthy];
    const aside = input.healthy.filter((p) => !usable.includes(p));
    if (aside.length > 0) {
      notes.push(`${aside.join(" and ")} also answered, but Harnessify only chooses providers it has run builds on by itself (${AUTO_PROVIDERS.join(", ")}) unless they are the only ones; name ${aside.length === 1 ? "it" : "them"} in providers.pair to use ${aside.length === 1 ? "it" : "them"}.`);
    }
    if (usable.length >= 2) {
      const [a, b] = bestProviderPair(usable, classify);
      seat0 = { provider: a, model: providers.seatModels[0] };
      seat1 = { provider: b, model: providers.seatModels[1] };
      notes.push(`Harnessify chose ${a} and ${b} from the providers that are installed and signed in.`);
    } else {
      const only = usable[0] as ProviderId;
      [seat0, seat1] = providers.independence === "off" ? [{ provider: only, model: providers.seatModels[0] }, { provider: only, model: providers.seatModels[1] }] : sameProviderSeats(only, seatsOf(input, only), providers.seatModels, classify);
      notes.push(`${aside.length > 0 ? `Only ${only} is among the providers Harnessify chooses on its own` : `Only ${only} is installed and signed in`}, so one provider fills both seats; the review is separated by model instead.`);
    }
  } else {
    const [p0, p1] = providers.pair;
    usable = [...new Set([p0, p1])];
    if (p0 === p1 && providers.independence === "auto") {
      [seat0, seat1] = sameProviderSeats(p0, seatsOf(input, p0), providers.seatModels, classify);
    } else {
      seat0 = { provider: p0, model: providers.seatModels[0] };
      seat1 = { provider: p1, model: providers.seatModels[1] };
    }
  }

  const level = independenceOf(seat1, seat0, classify);
  notes.push(describeIndependence(level, seat1, seat0));
  if (level === "same-model" || level === "unverified") {
    const p = seat0.provider;
    notes.push(
      seat0.provider === seat1.provider
        ? `To make the review more independent, install a second provider (ideally from another model family), or name models in osa.config.json: providers.seatModels, and providers.models.${p} if ${p}'s models are not recognised automatically.`
        : "To make the review more independent, name a model for each seat in osa.config.json (providers.seatModels).",
    );
  }

  const candidates: Seat[] = [];
  const seen = new Set<string>();
  for (const s of [seat0, seat1, ...usable.flatMap((p) => seatsOf(input, p))]) {
    const key = `${s.provider}|${s.model ?? ""}`;
    if (!seen.has(key)) {
      seen.add(key);
      candidates.push(s);
    }
  }
  const excludedIds = [...KIRO_EXCLUDED_MODELS, ...(input.kiroExcluded ?? [])];
  const flagged = [seat0, seat1].flatMap((s) => (s.provider === "kiro-cli" && s.model !== null && excludedIds.includes(s.model) ? [s.model] : []));
  const warnings = [...new Set(flagged)].map((model) => kiroExcludedWarning(model));
  return { pair: [seat0.provider, seat1.provider], seatModels: [seat0.model, seat1.model], candidates, review: { author: seat1, reviewer: seat0, level }, auto, notes, warnings };
}

/** The config with the chosen seats written into `providers`. */
export function applySeatPlan(config: OsaConfig, plan: SeatPlan): OsaConfig {
  return { ...config, providers: { ...config.providers, pair: [plan.pair[0], plan.pair[1]], seatModels: [plan.seatModels[0], plan.seatModels[1]] } };
}

/** What a probe returns: `null` = the provider answered; otherwise why it did not. */
export type ProviderProbe = (provider: ProviderId) => Promise<string | null>;

/** Asks each provider a tiny question, in parallel. Never throws; a probe that throws counts as "did not answer". */
export async function probeProviders(providers: readonly ProviderId[], probe: ProviderProbe): Promise<{ readonly live: ProviderId[]; readonly skipped: { readonly provider: ProviderId; readonly reason: string }[] }> {
  const results = await Promise.all(
    providers.map(async (provider) => {
      try {
        return { provider, reason: await probe(provider) };
      } catch (err) {
        return { provider, reason: err instanceof Error ? err.message : String(err) };
      }
    }),
  );
  return { live: results.filter((r) => r.reason === null).map((r) => r.provider), skipped: results.filter((r) => r.reason !== null).map((r) => ({ provider: r.provider, reason: r.reason as string })) };
}

/** The real probe: one tiny text call to the provider (no tools, no web, a minute at most). `reason` is the plain failure message. */
export function liveProbe(opts: { readonly cwd: string; readonly modelOverrides?: OsaConfig["providers"]["modelOverrides"]; readonly textCall?: TextCall; readonly timeoutMs?: number }): ProviderProbe {
  const call = opts.textCall ?? makeTextCall(opts.modelOverrides !== undefined ? { modelOverrides: opts.modelOverrides } : {});
  return async (provider) => {
    const r = await call(provider, { prompt: "Reply with exactly the single word OK and nothing else.", cwd: opts.cwd, timeoutMs: opts.timeoutMs ?? 60_000, tier: "high-volume-low-effort", webSearch: false, modelOverride: opts.modelOverrides?.[provider] ?? null }, "provider-probe");
    return r.outcome.ok ? null : (r.outcome.failure?.message ?? "no answer");
  };
}

/**
 * The model to ask `provider` for. A provider that holds one seat uses that seat's model; one that holds both uses seat `preferSeat`
 * (default 0, the planner). A provider in no seat uses the operator's per-provider override. `null` = the provider's own default.
 */
export function modelFor(config: OsaConfig, provider: ProviderId, preferSeat: 0 | 1 = 0): string | null {
  const { pair, seatModels } = config.providers;
  const holds = [pair[0] === provider, pair[1] === provider];
  const seat = holds[preferSeat] ? preferSeat : holds[0] ? 0 : holds[1] ? 1 : null;
  const fromSeat = seat === null ? null : seatModels[seat];
  return fromSeat ?? config.providers.modelOverrides?.[provider] ?? null;
}

/** The seat that plans: its own seat when the config gives it one (`providers.planner`), otherwise the build's seat 0. */
export function plannerSeatOf(config: OsaConfig): Seat {
  const own = config.providers.planner;
  if (own !== undefined) return { provider: own.provider, model: own.model ?? config.providers.modelOverrides?.[own.provider] ?? null };
  const provider = config.providers.pair[0];
  return { provider, model: modelFor(config, provider, 0) };
}

/** A seat as one short label: `provider` or `provider (model)`. */
export function seatKey(s: Seat): string {
  return s.model === null ? s.provider : `${s.provider} (${s.model})`;
}

/** A seat as a comparison sees it. `fromDiscovery`: the model was chosen from a live listing, so it is not something the config states. */
export interface ComparableSeat {
  readonly provider: string;
  readonly model: string | null;
  readonly fromDiscovery?: boolean;
}

/**
 * Whether two seat lists name the same provider in each seat, in the same order, and the same model wherever neither side's model came from a live
 * listing (that model is unknown here, so it is not compared). Pure.
 */
export function sameSeats(a: readonly ComparableSeat[], b: readonly ComparableSeat[]): boolean {
  return a.length === b.length && a.every((s, i) => {
    const t = b[i];
    return t !== undefined && s.provider === t.provider && (s.fromDiscovery === true || t.fromDiscovery === true || s.model === t.model);
  });
}

/** A build's seats as the person sees them: the two seats of the pair, and the author and reviewer of the build (null when not known). */
export interface BuildSeats {
  readonly seats: readonly ComparableSeat[];
  readonly author: ComparableSeat | null;
  readonly reviewer: ComparableSeat | null;
}

/** Whether two builds have the same seats and the same roles. The roles are compared only when both sides know them. Pure. */
export function sameBuildSeats(a: BuildSeats, b: BuildSeats): boolean {
  if (a.author === null || a.reviewer === null || b.author === null || b.reviewer === null) return sameSeats(a.seats, b.seats);
  return sameSeats([...a.seats, a.author, a.reviewer], [...b.seats, b.author, b.reviewer]);
}
