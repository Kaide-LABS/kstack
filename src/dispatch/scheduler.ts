// Dispatch scheduler (SW2, step 1): caps how many provider processes run at once, per provider; serialises the test phase through one
// shared slot; rejects waiting calls when the run is aborted; and keeps the running token total against an optional cap. In memory
// only: no files, no processes, and no import from the provider adapters.

import type { ProviderId } from "../domain/run.ts";
import type { UsageLimitGate } from "./usage-limit.ts";

export interface Lease {
  /** `notRun` is true when the turn that held the slot was refused after the grant and never ran (the run's token cap). Absent = the turn ran. */
  release(notRun?: boolean): void;
}

/** What is known about each provider. A provider missing from the map has not been checked, and counts as healthy. */
export type ProviderHealth = Partial<Record<ProviderId, "healthy" | "unhealthy">>;

export const FALLBACK_KINDS: ReadonlySet<string> = new Set(["cli_missing", "auth", "rate_limit"]);

interface SchedulerOptions {
  /** Max concurrent leases per provider. A provider not listed gets 1. */
  readonly limits: Partial<Record<ProviderId, number>>;
  readonly tokenCap?: number;
  /** The run's usage-limit gate: once a provider's usage limit stops the run, no new call starts, exactly as with the cap. */
  readonly limitGate?: UsageLimitGate;
  readonly signal?: AbortSignal;
}

export interface Scheduler {
  acquire(provider: ProviderId, opts?: { signal?: AbortSignal }): Promise<Lease>;
  runTests<T>(fn: () => Promise<T>, waitMs: number, opts?: { signal?: AbortSignal }): Promise<T>;
  recordUsage(tokens: number): void;
  /** No new call may start: the token cap is reached, or a provider's usage limit stopped the run. */
  capReached(): boolean;
  pickBackup(failed: ProviderId, kind: string | null, health: ProviderHealth): ProviderId | null;
}

/** What {@link createScheduler} makes: a scheduler whose places for one provider can be cut to one while it runs. */
export interface NarrowableScheduler extends Scheduler {
  /** From now on one lease at a time for `provider`. Leases already given are not taken back; the next one is given when fewer than one is held. */
  oneAtATime(provider: ProviderId): void;
}

interface Waiter {
  readonly grant: () => void;
  readonly fail: (error: Error) => void;
}

interface Gate {
  limit: number;
  active: number;
  readonly queue: Waiter[];
}

function abortError(): Error {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
}

function take(gate: Gate, signals: readonly (AbortSignal | undefined)[], timeout?: { readonly ms: number; readonly error: () => Error }): Promise<void> {
  const watched = signals.filter((signal): signal is AbortSignal => signal !== undefined);
  if (watched.some((signal) => signal.aborted)) return Promise.reject(abortError());
  if (gate.active < gate.limit) {
    gate.active += 1;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const detach = (): void => {
      clearTimeout(timer);
      for (const signal of watched) signal.removeEventListener("abort", onAbort);
    };
    const waiter: Waiter = {
      grant: () => {
        detach();
        resolve();
      },
      fail: (error) => {
        detach();
        const index = gate.queue.indexOf(waiter);
        if (index >= 0) gate.queue.splice(index, 1);
        reject(error);
      },
    };
    const onAbort = (): void => waiter.fail(abortError());
    if (timeout !== undefined) timer = setTimeout(() => waiter.fail(timeout.error()), timeout.ms);
    for (const signal of watched) signal.addEventListener("abort", onAbort, { once: true });
    gate.queue.push(waiter);
  });
}

function free(gate: Gate): void {
  gate.active -= 1;
  while (gate.active < gate.limit) {
    const next = gate.queue.shift();
    if (next === undefined) return;
    gate.active += 1;
    next.grant();
  }
}

function lease(gate: Gate): Lease {
  let held = true;
  return {
    release: () => {
      if (!held) return;
      held = false;
      free(gate);
    },
  };
}

export function createScheduler({ limits, tokenCap, limitGate, signal }: SchedulerOptions): NarrowableScheduler {
  for (const limit of Object.values(limits)) {
    if (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) throw new RangeError(`scheduler limits must be positive integers, got ${String(limit)}`);
  }
  if (tokenCap !== undefined && (!Number.isFinite(tokenCap) || tokenCap < 0)) throw new RangeError(`scheduler tokenCap must be a finite number >= 0, got ${String(tokenCap)}`);
  const gates = new Map<ProviderId, Gate>();
  const gateFor = (provider: ProviderId): Gate => {
    let gate = gates.get(provider);
    if (gate === undefined) {
      gate = { limit: limits[provider] ?? 1, active: 0, queue: [] };
      gates.set(provider, gate);
    }
    return gate;
  };
  const testGate: Gate = { limit: 1, active: 0, queue: [] };
  let used = 0;

  return {
    acquire(provider, opts) {
      const gate = gateFor(provider);
      return take(gate, [signal, opts?.signal]).then(() => lease(gate));
    },
    oneAtATime(provider) {
      gateFor(provider).limit = 1;
    },
    async runTests<T>(fn: () => Promise<T>, waitMs: number, opts?: { signal?: AbortSignal }): Promise<T> {
      if (!Number.isFinite(waitMs) || waitMs < 0) throw new RangeError(`runTests waitMs must be a finite number >= 0, got ${String(waitMs)}`);
      await take(testGate, [signal, opts?.signal], {
        ms: waitMs,
        error: () => new Error(`Another test run held the test queue for ${String(Math.floor(waitMs / 60_000))}m; this phase's tests were not run.`),
      });
      try {
        return await fn();
      } finally {
        free(testGate);
      }
    },
    recordUsage(tokens) {
      if (!Number.isFinite(tokens) || tokens < 0) throw new RangeError(`recordUsage tokens must be a finite number >= 0, got ${String(tokens)}`);
      used += tokens;
    },
    capReached() {
      return (tokenCap !== undefined && used >= tokenCap) || (limitGate !== undefined && limitGate.hit !== null);
    },
    /**
     * The provider to hand a failed turn to. Pure: it reads no config, so the caller decides whether fallback is on (`providers.fallback`, which
     * is "off" by default) before calling this. Only cli_missing, auth and rate_limit are fallback triggers. Candidates are the pool in the order it
     * was given, minus the failed provider, unhealthy providers and providers with a limit below 1.
     */
    pickBackup(failed, kind, health) {
      if (kind === null || !FALLBACK_KINDS.has(kind)) return null;
      for (const provider of Object.keys(limits) as ProviderId[]) {
        const limit = limits[provider];
        if (provider === failed || limit === undefined || limit < 1) continue;
        if (health[provider] === "unhealthy") continue;
        return provider;
      }
      return null;
    },
  };
}
