// The usage limit of the person's account with an AI provider ("You've hit your 5-hour limit, resets 3:10am"). It is no fault of a debater, a builder or the
// project, and trying again within seconds runs into it again. So at the first such answer the run starts no new AI call: what is running may end, what is
// finished is kept, and the run ends as one the token cap stopped, able to be carried on. A provider that is only busy (429, overloaded) is not this.
//
// `providers.fallback: "auto"` is the person's word that another provider may take over. Then only the provider that said so gets no further call.

import { InternalError } from "../domain/errors.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";

export interface UsageLimit {
  readonly provider: ProviderId;
  /** When it lifts, as the provider said it, ready to stand after "it lifts": `at 3:10am`, `in 4 hours`. Null when it did not say. */
  readonly resets: string | null;
}

const BUSY = /\b(?:per[- ](?:second|minute)|rate[ _-]?limit(?:s|ed|ing)?)\b/i;
const USAGE_TEXT = [
  /\b(?:hit|reached) your (?:[\w-]+ ){0,2}limit\b/i,
  /\b(?:usage|daily|weekly|monthly|hourly|session|\d+-hour) limit (?:has been )?(?:reached|exceeded)\b/i,
  /\byou['’]?re out of (?:extra )?usage\b/i,
  /usage_limit_(?:reached|exceeded)\b/i,
  /\bquota (?:exceeded|exhausted|reached)\b|\bexceeded your (?:current )?quota\b/i,
];

/** Whether a line of the provider's own message says that the account's usage limit is reached, as opposed to the provider being busy. Pure. */
export function saysUsageLimit(text: string): boolean {
  return text.split(/\r?\n/).some((line) => USAGE_TEXT.some((re) => re.test(line)) && !BUSY.test(line.replace(/\b429\b[^:]*:/, "")));
}

const CLOCK = String.raw`\d{1,2}(?::\d{2})?\s?(?:am|pm)|\d{1,2}:\d{2}`;
const DAY = String.raw`(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?|today|tomorrow)|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?(?:,? \d{4})?`;
const ZONE = String.raw`(?: ?\([A-Za-z][\w/+-]{1,30}\)| (?:UTC|GMT|[A-Z]{2,4}T)\b)?`;
const DURATION = String.raw`(?:\d+ ?(?:d|h|m|s|days?|hours?|hrs?|minutes?|mins?|seconds?)\b[ ,]*(?:and )?){1,4}`;
const RESETS = new RegExp(String.raw`\b(?:resets?|try again|available again|lifts)(?: (?:at|on|in|after))?:? (?:(${DURATION})|((?:(?:${DAY})(?:,? (?:at )?(?:${CLOCK}))?|(?:${CLOCK})(?: (?:on )?(?:${DAY}))?)${ZONE}))`, "i");

/** The time the provider gives for the end of the limit, only in forms that are a time and nothing else. Pure. */
export function resetTimeIn(text: string): string | null {
  const epoch = /limit reached\|(\d{10})\b/i.exec(text)?.[1];
  if (epoch !== undefined) return `at ${new Date(Number(epoch) * 1000).toISOString().slice(0, 16).replace("T", " ")} UTC`;
  const m = RESETS.exec(text);
  if (m === null) return null;
  if (m[1] !== undefined) return `in ${m[1].trim().replace(/[ ,]+(?:and)?$/, "")}`;
  const when = (m[2] ?? "").trim();
  return /^\d/.test(when) ? `at ${when}` : /^to/i.test(when) ? when : `on ${when}`;
}

/** The usage limit a labelled failure (`labelFailure`) carries, or null for any other failure. */
export function usageLimitOf(failure: unknown): UsageLimit | null {
  const found = (failure as { readonly details?: Readonly<Record<string, unknown>> } | null | undefined)?.details?.["usageLimit"];
  return found === undefined ? null : (found as UsageLimit);
}

const liftsAt = (l: UsageLimit): string => (l.resets === null ? "The provider did not say when it lifts." : `The provider says it lifts ${l.resets}.`);
const REACHED = "The usage limit of your account with";

/** What a run stopped by the limit says. It says nothing about how to carry on: that depends on where the run is. */
export const usageLimitMessage = (l: UsageLimit): string =>
  `${REACHED} ${l.provider} is reached, so KStack stopped and starts no further AI call. ${liftsAt(l)} Nothing is wrong with your project, and what is finished is kept.`;
/** The same for one failed call, where the run may not stop (`providers.fallback: "auto"`). */
export const usageLimitFailure = (l: UsageLimit): string => `${REACHED} this AI provider is reached. ${liftsAt(l)}`;

/** The limit a text of KStack's own ({@link usageLimitMessage}) tells of, with the time in it, or null. */
export function usageLimitTold(text: string): { readonly resets: string | null } | null {
  const at = text.indexOf(REACHED);
  return at < 0 ? null : { resets: /The provider says it lifts ([^\n]{1,80}?)\. Nothing is wrong/.exec(text.slice(at))?.[1] ?? null };
}

/** One per run: remembers the first usage limit an AI provider answered with. */
export class UsageLimitGate {
  private readonly limited = new Map<ProviderId, UsageLimit>();
  private readonly othersMayTakeOver: boolean;
  private stopped: UsageLimit | null = null;

  constructor(othersMayTakeOver = false) {
    this.othersMayTakeOver = othersMayTakeOver;
  }

  /** The limit that stops the run: no new call starts. */
  get hit(): UsageLimit | null {
    return this.stopped;
  }

  /** The last limit met, also where another provider may take over: why a stage that failed after it failed. */
  get met(): UsageLimit | null {
    return this.stopped ?? [...this.limited.values()].at(-1) ?? null;
  }

  /** Whether a call to `provider` must not start. */
  refuses(provider: ProviderId): UsageLimit | null {
    return this.stopped ?? this.limited.get(provider) ?? null;
  }

  /** Notes what a failure says. `final`: nobody takes the work over, so the run stops, whatever the setting. */
  note(failure: unknown, final = false): UsageLimit | null {
    const l = usageLimitOf(failure);
    if (l === null) return null;
    if (!this.limited.has(l.provider)) this.limited.set(l.provider, l);
    if (final || !this.othersMayTakeOver) this.stopped ??= l;
    return l;
  }
}

/** Every call of the run that is not a build turn goes through here: none starts once the limit is reached, and the first that meets it is noted. */
export function limitGuardedTextCall(inner: TextCall, gate: UsageLimitGate): TextCall {
  return async (provider, req, purpose) => {
    const l = gate.refuses(provider);
    if (l !== null) return { provider, durationMs: 0, outcome: { ok: false, text: null, failure: new InternalError(`${provider}: ${usageLimitFailure(l)}`, { provider, failureKind: "rate_limit", usageLimit: l, notStarted: true }) } };
    const r = await inner(provider, req, purpose);
    if (!r.outcome.ok) gate.note(r.outcome.failure);
    return r;
  };
}
