// Classifies why a provider process failed, so the halt reason is plain and the log label is right (Suite 6, provider failure
// injection). Before this every non-timeout failure was "<provider> exited N": a signed-out CLI, a missing CLI and a rate limit looked
// identical, and the run summary could only say "something went wrong". The patterns are STRICT on purpose -- a rate limit needs
// rate-limit wording; "context length limit", "file size limit", "too many open files" and a stray "429" inside an unrelated number are
// not rate limits, and calling them that sends the operator off to wait for something that will never clear.

import { claudeResult } from "../adapters/claude-stream.ts";
import type { OsaError } from "../domain/errors.ts";
import { resetTimeIn, saysUsageLimit, usageLimitFailure, type UsageLimit } from "./usage-limit.ts";
import type { ActivityKind, NoProgressStop, ProcessStop, ProviderId, RawInvocationResult } from "../domain/run.ts";

export type FailureKind = "timeout" | "stalled" | "ceiling" | "cli_missing" | "auth" | "network" | "rate_limit" | "model_missing" | "malformed_output" | "nonzero_exit";

/** `999 ms`, `42s`, `10m 0s`, `2h 0m 0s`: leading zero units are left out. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${String(Math.round(ms))} ms`;
  if (ms < 60_000) return `${String(Math.round(ms / 1000))}s`;
  const total = Math.round(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h > 0 ? `${String(h)}h ${String(m)}m ${String(s)}s` : `${String(m)}m ${String(s)}s`;
}

/** Plain names of the signs of life, for the stop message. */
export const ACTIVITY_KIND_LABELS: Readonly<Record<ActivityKind, string>> = {
  output: "process output",
  file_change: "file change in the repository",
  commit: "new commit",
  session_log: "provider session log growth",
  child_process: "running child process",
};

/** The plain message for a turn stopped by a no-progress window: what the children did, for how long, what the last real progress was, and the setting. */
function describeNoProgress(stop: ProcessStop, np: NoProgressStop): string {
  const what = np.cause === "cpu" ? "its child processes kept using CPU" : "its child processes kept starting and ending commands";
  const pids = np.pids.length > 0 ? ` (pids ${np.pids.join(", ")})` : "";
  const last = np.lastProgress;
  const progress =
    last === null
      ? `Last real progress: none since the turn started at ${new Date(stop.startedAt).toISOString()}.`
      : `Last real progress: ${ACTIVITY_KIND_LABELS[last.kind]} (${last.detail}) at ${new Date(last.at).toISOString()}.`;
  const errors = stop.probeErrors.length > 0 ? ` Some activity checks could not run: ${stop.probeErrors.join("; ")}.` : "";
  return (
    `The build turn made no real progress: ${what}${pids} for ${formatDuration(np.sinceMs)}, but nothing else changed (no output, commit or file change), ` +
    `so it was stopped after the limit of ${formatDuration(np.windowMs)} (${np.setting}) and its processes were killed. ${progress}${errors}`
  );
}

/** The plain message for a turn the activity watchdog stopped: stalled or hit the ceiling, plus the last sign of life and its time. */
export function describeStop(stop: ProcessStop): string {
  if (stop.noProgress !== undefined) return describeNoProgress(stop, stop.noProgress);
  const last = stop.lastActivity;
  const clause =
    last === null
      ? `Last sign of life: none since the turn started at ${new Date(stop.startedAt).toISOString()}.`
      : `Last sign of life: ${ACTIVITY_KIND_LABELS[last.kind]} (${last.detail}) at ${new Date(last.at).toISOString()}.`;
  const lastAt = last?.at ?? stop.startedAt;
  const head =
    stop.reason === "stall"
      ? `The build turn stalled: no sign of life for ${formatDuration(stop.stoppedAt - lastAt)} (stall window ${formatDuration(stop.stallMs)}${stop.idleChildMs !== undefined ? `; ${formatDuration(stop.idleChildMs)} while child processes were running but idle` : ""}), so it was stopped. `
      : `The build turn hit the hard ceiling of ${formatDuration(stop.ceilingMs)} (providers.turnTimeoutMs) and was stopped. `;
  const held = stop.stallHeldBack === true ? " The check for running processes could not run, so KStack could not tell whether the turn was still working and did not declare a stall; only the hard ceiling stopped it." : "";
  const errors = stop.probeErrors.length > 0 ? ` Some activity checks could not run: ${stop.probeErrors.join("; ")}.` : "";
  const notes = stop.notes !== undefined && stop.notes.length > 0 ? ` Notes: ${stop.notes.join("; ")}.` : "";
  return `${head}${clause}${held}${errors}${notes}`;
}

export interface Classified {
  readonly kind: FailureKind;
  /** One sentence a non-engineer can act on. */
  readonly plain: string;
}

const CLI_MISSING_TEXT = /\bENOENT\b|is not recognized as an internal or external command|\bcommand not found\b|operable program or batch file|cannot find the (?:file|path) specified|spawn \S+ (?:failed|error)/i;
const AUTH_TEXT = [
  /\bnot (?:logged|signed) in\b/i,
  /\bplease (?:run )?\/?(?:log ?in|sign ?in)\b/i,
  /\b(?:log|sign) ?in (?:again|required|first)\b/i,
  /\binvalid (?:x-)?api[ -]?key\b|\bapi[ -]?key (?:is )?(?:invalid|missing|not set|required)\b/i,
  /\bauthentication (?:failed|required|error|failure)\b|\bauthorization (?:failed|required)\b/i,
  /\bunauthori[sz]ed\b/i,
  /\b(?:403|401)\b[^\n]{0,30}\bforbidden\b|\bforbidden\b[^\n]{0,30}\b(?:403|401)\b|\b403 forbidden\b/i,
  /\b(?:session|token|credentials?|login) (?:has )?expired\b|\bexpired (?:session|token|credentials?)\b/i,
  /\bno credentials\b|\bmissing credentials\b|\bnot authenticated\b/i,
  /\bdoes not have access\b/i,
];
// A dropped connection or a provider-side outage (local DNS/Wi-Fi hiccup, 502/503/504 from the provider's gateway). These clear on their own, so
// the turn loop waits and tries the same turn again instead of ending the run. Only applied to a NON-ZERO exit: an exit-0 reply that merely
// mentions one of these words is not a network failure. Checked before RATE_TEXT so an outage whose output happens to contain the words "rate
// limiting" (e.g. echoed from the prompt) is not reported as a rate limit.
const NETWORK_TEXT = [
  /\b(?:ENOTFOUND|EAI_AGAIN|ECONNRESET|ECONNREFUSED|ECONNABORTED|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ENETDOWN|EPIPE)\b/,
  /\bgetaddrinfo\b/i,
  /\bsocket hang up\b/i,
  /\bfetch failed\b/i,
  /\bnetwork (?:is )?(?:error|unreachable|down)\b|\bnetwork connection (?:was )?(?:lost|reset)\b|\bno internet\b/i,
  /\bconnection (?:was )?(?:reset|refused|closed|lost|timed out)\b|\bconnect(?:ion)? timeout\b/i,
  /\b50[234]\b[^\n]{0,40}\b(?:bad gateway|service unavailable|gateway time-?out)\b|\b(?:bad gateway|service unavailable|gateway time-?out)\b/i,
  /\bReconnecting\.\.\./,
  /\bstream (?:disconnected|closed|ended) before\b/i,
  /\bworkspace routing discovery failed\b|\bFalling back from WebSockets\b/i,
];
// The tool says that the model it was told to use is not there for this account: Claude Code ("There's an issue with the selected model (x). It may not
// exist or you may not have access to it."), an API's not_found_error for a model, Codex ("The model `x` does not exist", "is not supported when using
// Codex with a ChatGPT account"). Read in stderr and the end of stdout of a run that did not succeed, after the other causes are ruled out.
const MODEL_TEXT = [
  /\bissue with the selected model\b/i,
  /\bnot_found_error\b[^\n]{0,80}\bmodel: /i,
  /\bmodel_not_found\b/i,
  /[`'"][\w./:-]{1,80}[`'"] model is not supported\b/i,
  /\bmodel [`'"][\w./:-]{1,80}[`'"] (?:does not exist|is not supported|is not available|not found)\b/i,
];
const RATE_TEXT = [
  /\b429\b[^\n]{0,60}\b(?:too many|rate|limit|requests|quota)\b/i,
  /\btoo many requests\b/i,
  /\brate[ _-]?limit(?:s|ed|ing)?\b/i,
  /\busage limit\b/i,
  /\bquota (?:exceeded|exhausted|reached)\b|\bexceeded your (?:current )?quota\b/i,
  /\b529\b[^\n]{0,40}\boverloaded\b|\boverloaded(?:_error)?\b/i,
  /\b(?:requests|tokens) per (?:minute|day|hour)\b/i,
  /\bcapacity (?:limit|reached)\b/i,
  // Kiro CLI: "The model you've selected is temporarily unavailable. Please use '/model' ..." (found in kiro-cli.exe, 3.8.0).
  /\bmodel you've selected is temporarily unavailable\b/i,
];
// Usage-limit MESSAGES from the provider tools ("You've hit your limit", "Weekly limit reached", "usage_limit_reached"). Each needs the
// limit-message phrasing, so ordinary prose such as "the daily limit was reached" or "add a daily limit" does not match. Checked on stderr
// always. On stdout only when the process did not exit 0, and only its last LIMIT_STDOUT_TAIL characters, where a provider prints its error:
// the agent's own work earlier in stdout (code, a quoted spec line) can carry these words. Stdout of a clean run is never checked.
const LIMIT_STDOUT_TAIL = 600;
const LIMIT_MESSAGE_TEXT = [
  /\b(?:hit|reached) your (?:[\w-]+ ){0,2}limit\b/i,
  /\b(?:usage|daily|weekly|monthly|hourly|session|\d+-hour) limit reached\b/i,
  /usage_limit_(?:reached|exceeded)\b/i,
  // Kiro CLI: "The monthly usage limit has been reached" (found in kiro-cli.exe, 3.8.0).
  /\bmonthly usage limit has been reached\b/i,
];

/** What the person can do something about, in fixed words, so that a stop can be told by them again ({@link toolTrouble}). */
const FOR_THE_PERSON = {
  cli_missing: "The AI tool isn't installed on this computer, or it could not be started.",
  auth: "The AI provider isn't signed in on this computer, or its sign-in expired. Sign in with the provider's own app, then run again.",
  network: "The AI provider could not be reached (a network drop or a provider-side outage). It usually clears within minutes.",
  rate_limit: "The AI provider is limiting requests right now (a usage limit, or it is busy). Wait a while, then run again.",
  model_missing: "The AI model this work was approved with is not available to your account (any more). The run stopped, and no other model took over the work. When the model is available again, carry the run on; to use another model, start a new run and name it.",
} as const;

/** Why an AI tool failed, with the tool's name, when a problem of the run holds one of these sentences; null for any other failure. Pure. */
export function toolTrouble(problems: readonly string[]): string | null {
  for (const problem of problems) {
    for (const sentence of Object.values(FOR_THE_PERSON)) {
      // A problem that quotes the sentence inside another one leaves its full stop out.
      const at = problem.indexOf(sentence.slice(0, -1));
      if (at !== -1) return `${/[a-z-]+: $/.exec(problem.slice(0, at))?.[0] ?? ""}${sentence}`;
    }
  }
  return null;
}

/**
 * Classifies a failed provider process. Pure. `malformed` = the adapter judged an exit-0 reply unusable. `failedRun` = the adapter read a
 * finished run that did not succeed, though the process exited 0: its limit and sign-in words are then read as on a non-zero exit (stderr, and
 * stdout's last LIMIT_STDOUT_TAIL characters).
 */
export function classifyFailure(raw: RawInvocationResult, opts: { readonly malformed?: boolean; readonly failedRun?: boolean } = {}): Classified {
  if (raw.stop !== undefined) return { kind: raw.stop.reason === "stall" ? "stalled" : "ceiling", plain: describeStop(raw.stop) };
  if (raw.timedOut) return { kind: "timeout", plain: "The AI provider took too long to answer and was stopped." };
  const text = `${raw.stderr}\n${raw.stdout.slice(0, 4000)}`;
  if ((raw.exitCode === null && raw.signal === null) || raw.exitCode === 127 || raw.exitCode === 9009 || (raw.exitCode !== 0 && CLI_MISSING_TEXT.test(raw.stderr))) {
    if (raw.exitCode === null && raw.signal === null && !CLI_MISSING_TEXT.test(raw.stderr) && raw.stderr.trim() !== "") {
      return { kind: "nonzero_exit", plain: `The AI provider could not be started: ${raw.stderr.trim().slice(0, 160)}` };
    }
    return { kind: "cli_missing", plain: FOR_THE_PERSON.cli_missing };
  }
  const failedRunTail = opts.failedRun === true ? `\n${raw.stdout.slice(-LIMIT_STDOUT_TAIL)}` : "";
  if (AUTH_TEXT.some((re) => re.test(text + failedRunTail))) {
    return { kind: "auth", plain: FOR_THE_PERSON.auth };
  }
  if (raw.exitCode !== 0 && NETWORK_TEXT.some((re) => re.test(text))) {
    return { kind: "network", plain: FOR_THE_PERSON.network };
  }
  const limitText = raw.exitCode === 0 && opts.failedRun !== true ? raw.stderr : `${raw.stderr}\n${raw.stdout.slice(-LIMIT_STDOUT_TAIL)}`;
  if (RATE_TEXT.some((re) => re.test(text)) || LIMIT_MESSAGE_TEXT.some((re) => re.test(limitText))) {
    return { kind: "rate_limit", plain: FOR_THE_PERSON.rate_limit };
  }
  // After sign-in, network and limits: a project's own output can say "model 'User' not found" when one of those is why the tool failed.
  if ((raw.exitCode !== 0 || opts.failedRun === true) && MODEL_TEXT.some((re) => re.test(`${raw.stderr}\n${raw.stdout.slice(-LIMIT_STDOUT_TAIL)}`))) {
    return { kind: "model_missing", plain: FOR_THE_PERSON.model_missing };
  }
  if (opts.malformed === true || (raw.exitCode === 0 && text.trim() !== "")) {
    return { kind: "malformed_output", plain: "The AI provider's reply wasn't in the expected form." };
  }
  const how = raw.exitCode === null ? `was stopped by signal ${raw.signal ?? "unknown"}` : `exited with code ${String(raw.exitCode)}`;
  return { kind: "nonzero_exit", plain: `The AI provider stopped with an error (it ${how}).` };
}

/**
 * What Claude Code says when a call ended in an error: with `--output-format json` its message is one field of the object it prints, followed by more than
 * the end of stdout that is read for limits. Null for any other output.
 */
function errorResultOf(stdout: string): string | null {
  // A warning can stand before the object.
  const o = claudeResult(stdout) as { readonly is_error?: unknown; readonly result?: unknown } | null;
  return o !== null && typeof o === "object" && o.is_error === true && typeof o.result === "string" ? o.result.slice(-LIMIT_STDOUT_TAIL) : null;
}

/** Codex CLI and OpenCode print one object a line. What the AI said and what its commands printed are lines of their own there, and never the tool's own message. */
const WORK_LINE = /^\s*\{"(?:type":"(?:item\.|text"|tool|step|reasoning)|item"|part")/;
const withoutWork = (provider: ProviderId, stdout: string): string => (provider === "codex-cli" || provider === "opencode-cli" ? stdout.split("\n").filter((l) => !WORK_LINE.test(l)).join("\n") : stdout);

/** A lost connection told after the last word about a limit is why the tool ended, and that is tried again; the limit was then only talked about. */
function limitWordsOf(said: string): string {
  const lines = said.split(/\r?\n/);
  const last = lines.findLastIndex(saysUsageLimit);
  return last < 0 || lines.slice(last + 1).some((l) => NETWORK_TEXT.some((re) => re.test(l))) ? "" : said;
}

/**
 * The usage limit of the account a failed process ran into, or null: also when the provider is only busy. `failedRun` as in {@link classifyFailure}. A
 * reply that ended well is never read, whatever it quotes. Pure.
 */
export function usageLimitIn(provider: ProviderId, raw: RawInvocationResult, failedRun = false): UsageLimit | null {
  if (raw.stop !== undefined || raw.timedOut) return null;
  const inStderr = limitWordsOf(raw.stderr.slice(-4000));
  // The tool's own last word is in stderr: when that is a lost connection, the end of stdout is the work before it.
  const stderrIsNetwork = inStderr === "" && NETWORK_TEXT.some((re) => re.test(raw.stderr.slice(-4000)));
  const own = errorResultOf(raw.stdout) ?? (!stderrIsNetwork && (raw.exitCode !== 0 || failedRun) ? withoutWork(provider, raw.stdout).slice(-LIMIT_STDOUT_TAIL) : "");
  const said = [inStderr, limitWordsOf(own)].filter((t) => t !== "").join("\n");
  return said === "" ? null : { provider, resets: resetTimeIn(said) };
}

export type ProviderRefusal = "second_session" | "limit";

/** How a provider says that it does not let a second session run beside the first. */
const SECOND_SESSION_TEXT = [
  /\b(?:too many|max(?:imum)?(?: number of)?) (?:concurrent|parallel|simultaneous|active|open) (?:sessions?|connections?|requests?|tasks?|agents?|runs?)\b/i,
  /\bconcurren(?:cy|t (?:sessions?|connections?|requests?|tasks?|agents?|runs?)) (?:limit|quota|(?:is|are) not (?:allowed|supported|permitted))/i,
  /\banother (?:session|instance|task|agent|run) is (?:already |currently )?(?:active|running|open|in progress)\b/i,
  /\bonly (?:one|1|a single) (?:concurrent |active )?(?:session|instance|task|agent|run) (?:at a time|is allowed|can run|may run)\b/i,
];

/**
 * What a labelled failure ({@link labelFailure}) says about two turns at once: that the provider does not let a second session run beside the first
 * ("second_session"), that it limits requests ("limit": a usage limit, or it is busy), or neither (null).
 * Only asked about a builder of a part (`parts-swarm.ts`): the kind of the failure, and what every other caller sees, stay as they are. Pure.
 */
export function refusedByProvider(failure: unknown): ProviderRefusal | null {
  const details = (failure as { readonly details?: Readonly<Record<string, unknown>> } | null | undefined)?.details;
  if (details === undefined || details["stop"] !== undefined) return null;
  const text = [details["original"], details["stderrExcerpt"], details["stdoutExcerpt"]].filter((t): t is string => typeof t === "string").join("\n");
  if (SECOND_SESSION_TEXT.some((re) => re.test(text))) return "second_session";
  return details["failureKind"] === "rate_limit" ? "limit" : null;
}

/**
 * Returns `original` re-created with the plain explanation and `failureKind` in `details` (same error class, so exit codes and
 * `instanceof` checks are unchanged). The message names the provider.
 */
export function labelFailure(provider: ProviderId, original: OsaError, raw: RawInvocationResult): OsaError {
  const failedRun = provider === "kiro-cli" && raw.exitCode === 0 && original.details["status"] !== undefined;
  const limit = usageLimitIn(provider, raw, failedRun);
  const read = classifyFailure(raw, { malformed: raw.exitCode === 0 && !raw.timedOut, failedRun });
  // Its own message at the end of what it printed says more than a word such as "unauthorized" or "connection reset" in the work before it.
  const c: Classified = limit !== null && read.kind !== "cli_missing" ? { kind: "rate_limit", plain: usageLimitFailure(limit) } : read;
  const Ctor = original.constructor as new (message: string, details?: Record<string, unknown>) => OsaError;
  return new Ctor(`${provider}: ${c.plain}`, {
    ...original.details,
    failureKind: c.kind,
    ...(limit !== null && c.kind === "rate_limit" ? { usageLimit: limit } : {}),
    original: original.message,
    ...(raw.stop !== undefined ? { stop: raw.stop } : {}),
  });
}
