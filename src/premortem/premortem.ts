// Ported from Harness Anything (https://github.com/AJ-505/harness-anything, MIT, Copyright its authors): the pre-mortem, from PR 7 (fix/premortem-safety,
// built on feat/premortem). Ported commits: 8ec36b8, 0014d3a, a0dd41f, 564082c, 315eb70, f72dada, 5332870, 789517f, 887b433. See NOTICE.
// Changed for Harnessify: provider lease, test queue and token cap, the per-run suite gate for closing findings, the build swarm, resume.

import { NO_QUESTIONS } from "../osa/prompt-rules.ts";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { TurnTimeoutError } from "../domain/errors.ts";
import type { ProviderId } from "../domain/run.ts";
import type { TextCall } from "../ports/text-provider.ts";
import type { EventSink } from "../osa/events.ts";
import { extractJsonObject } from "../osa/intake.ts";
import { readTestOutput } from "../osa/tests-passed.ts";
import { UNTRUSTED_RULES, neutralizeInstructions, wrapUntrusted } from "../osa/untrusted.ts";
import { createSandbox } from "../agents/application.ts";
import type { Sandbox } from "../agents/application.ts";
import { findSecret } from "../memory/secrets.ts";
import { runProcess } from "../util/exec.ts";
import { projectIn, repositoryTop } from "../verify/git.ts";
import { filteredProcessEnv, withoutCredentials } from "../util/safe-env.ts";
import { activated, pythonEnvironment } from "../util/python-env.ts";
import { repoRelToAbs } from "../util/paths.ts";
import { redactJson, redactText } from "../util/redact.ts";

/** What a secret-looking piece of text is replaced with everywhere it would be written (reports, handoffs, fix specs). */
export const WITHHELD = "[withheld: looks like a secret]";

/** Deliberately unmasked: a commit hash in evidence is withheld too, because a false positive only leaves a finding open. */
function looksLikeSecret(text: string): boolean {
  return findSecret(text) !== null;
}

export function withholdIfSecret(text: string): string {
  return looksLikeSecret(text) ? WITHHELD : text;
}

const EvidenceSchema = z.strictObject({
  command: z.string().max(2000),
  output: z.string().max(4000),
});

const RecheckEvidenceSchema = z.strictObject({
  command: z.string().max(2000),
  output: z.string().max(4000),
  exit_code: z.number().int().nullable().optional(),
});

const HypothesisSchema = z.strictObject({
  claim: z.string().min(1).max(600),
  severity: z.enum(["critical", "high", "medium", "low"]),
  status: z.enum(["confirmed", "refuted", "unverified"]),
  location: z.string().max(300).nullable().default(null),
  evidence: EvidenceSchema.nullable().default(null),
  regression_test: z.string().max(4000).nullable().default(null),
  // What decides whether a proven problem is worth a build stage (see `weigh`). A reply without them is weighed as an ordinary wrong result.
  likelihood: z.enum(["ordinary", "unusual", "exotic"]).optional().catch(undefined),
  harm: z.enum(["data_loss", "security", "acceptance", "wrong_result", "minor"]).optional().catch(undefined),
  accepted: z.boolean().optional().catch(undefined),
});

const RecheckSchema = z.strictObject({
  id: z.string().min(1).max(40),
  status: z.enum(["fixed", "still-failing", "unverified"]),
  evidence: RecheckEvidenceSchema.nullable().default(null),
});

export const PremortemReportSchema = z.strictObject({
  hypotheses: z.array(HypothesisSchema).max(30),
  rechecks: z.array(RecheckSchema).max(30).default([]),
});
export type PremortemReport = z.infer<typeof PremortemReportSchema>;

export type Severity = z.infer<typeof HypothesisSchema>["severity"];

export interface Finding {
  readonly id: string;
  readonly phase: number;
  readonly claim: string;
  readonly severity: Severity;
  readonly location: string | null;
  readonly command: string;
  readonly output: string;
  readonly regressionTest: string | null;
  readonly likelihood?: z.infer<typeof HypothesisSchema>["likelihood"];
  readonly harm?: z.infer<typeof HypothesisSchema>["harm"];
  readonly accepted?: boolean;
}

/**
 * Ways of running a program that people do not come to by themselves: a closed standard stream, a full disk device, a lowered system limit. A word in the
 * command says little: a limit may only keep the proof small, and closing another stream (`9>&-`) is housekeeping. So this is asked only when the second AI
 * did not say how likely the problem is, and never for one it called serious.
 */
const EXOTIC_SETUP = /(?<!\d)[012]?>&-|(?<!\d)0?<&-|\/dev\/full|\bulimit\b/;

export type Weight = "fix" | "note" | "accepted";

/**
 * What a proven problem leads to: `fix` (the build repairs it, with an extra stage after the last one), `note` (one line in the summary) or `accepted`
 * (the plan allows it). Loss of data and security are always repaired, as is an acceptance criterion broken in ordinary use.
 */
export function weigh(f: Pick<Finding, "severity" | "command" | "likelihood" | "harm" | "accepted">): Weight {
  const harm = f.harm ?? "wrong_result";
  const likelihood = f.likelihood ?? "ordinary";
  if (harm === "data_loss" || harm === "security") return "fix";
  if (f.accepted === true) return "accepted";
  if (harm === "acceptance" && likelihood === "ordinary") return "fix";
  const serious = f.severity === "critical" || f.severity === "high";
  if (likelihood === "exotic" || (f.likelihood === undefined && !serious && harm !== "acceptance" && EXOTIC_SETUP.test(f.command))) return "note";
  if (likelihood === "unusual") return serious ? "fix" : "note";
  return f.severity === "low" && harm === "minor" ? "note" : "fix";
}

/** The project's test suite at the committed HEAD: passed, failed, or could not be run at all (no install, no runner, no test script). */
export type SuiteOutcome = "passed" | "failed" | "could_not_run";

export interface PremortemVerdict {
  readonly phase: number;
  readonly open: readonly Finding[];
  readonly newlyConfirmed: readonly Finding[];
  readonly closed: readonly Finding[];
  readonly refuted: readonly string[];
  readonly unverified: readonly string[];
  readonly downgraded: readonly string[];
  readonly couldNotRun: string | null;
  /** The suite result, or null when no earlier finding was reported fixed, so the suite was not needed. */
  readonly suite: SuiteOutcome | null;
  /** Open findings reported fixed with passing output that the suite could not confirm (suite `could_not_run`). */
  readonly unconfirmed: readonly string[];
  /** Proven problems that are not repaired: unlikely or harmless in normal use (`noted`), or allowed by the plan (`accepted`). */
  readonly noted?: readonly Finding[];
  readonly accepted?: readonly Finding[];
}

function hasEvidence(e: z.infer<typeof EvidenceSchema> | null): e is z.infer<typeof EvidenceSchema> {
  return e !== null && e.command.trim() !== "" && e.output.trim() !== "";
}

/** Evidence that looks like a secret is withheld whole: neither its command nor its output is written anywhere. */
function screenEvidence(e: { readonly command: string; readonly output: string }): { command: string; output: string } {
  return looksLikeSecret(e.command) || looksLikeSecret(e.output) ? { command: WITHHELD, output: WITHHELD } : { command: e.command, output: e.output };
}

/** A fixed recheck with a passing run of the finding's own repro command (exit code 0, nothing secret-looking). The suite is not considered. */
function reproPasses(f: Finding, r: z.infer<typeof RecheckSchema> | undefined): boolean {
  if (r === undefined || r.status !== "fixed") return false;
  const e = r.evidence;
  if (e === null || !hasEvidence(e) || e.exit_code !== 0) return false;
  if (f.command === WITHHELD || e.command.trim() !== f.command.trim()) return false;
  return !looksLikeSecret(e.command) && !looksLikeSecret(e.output);
}

/** A fixed recheck closes a finding only with a passing run of the same repro command, and only when the project's suite passed. */
function closes(f: Finding, r: z.infer<typeof RecheckSchema> | undefined, suite: SuiteOutcome | null): boolean {
  return suite === "passed" && reproPasses(f, r);
}

export function evaluatePremortem(phase: number, earlier: readonly Finding[], report: PremortemReport, suite: SuiteOutcome | null = null): PremortemVerdict {
  const rechecks = new Map(report.rechecks.map((r) => [r.id, r] as const));
  const closed: Finding[] = [];
  const carried: Finding[] = [];
  const unconfirmed: string[] = [];
  for (const f of earlier) {
    const r = rechecks.get(f.id);
    if (closes(f, r, suite)) closed.push(f);
    else if (r !== undefined && r.status === "still-failing" && hasEvidence(r.evidence)) carried.push({ ...f, output: screenEvidence(r.evidence).output });
    else carried.push(f);
    if (suite === "could_not_run" && reproPasses(f, r)) unconfirmed.push(f.id);
  }
  const newlyConfirmed: Finding[] = [];
  const refuted: string[] = [];
  const unverified: string[] = [];
  const downgraded: string[] = [];
  const noted: Finding[] = [];
  const accepted: Finding[] = [];
  report.hypotheses.forEach((h, i) => {
    const claim = withholdIfSecret(h.claim);
    if (h.status === "refuted") return void refuted.push(claim);
    if (h.status === "unverified") return void unverified.push(claim);
    if (!hasEvidence(h.evidence)) {
      downgraded.push(claim);
      return void unverified.push(claim);
    }
    const finding: Finding = {
      id: `PM${String(phase)}-${String(i + 1)}`,
      phase,
      claim,
      severity: h.severity,
      location: h.location === null ? null : withholdIfSecret(h.location),
      ...screenEvidence(h.evidence),
      regressionTest: h.regression_test === null ? null : withholdIfSecret(h.regression_test),
      ...(h.likelihood !== undefined ? { likelihood: h.likelihood } : {}),
      ...(h.harm !== undefined ? { harm: h.harm } : {}),
      ...(h.accepted === true ? { accepted: true } : {}),
    };
    // Weighed on the reply's own command: a withheld one says nothing about how it was run.
    const weight = weigh({ ...finding, command: h.evidence.command });
    (weight === "fix" ? newlyConfirmed : weight === "note" ? noted : accepted).push(finding);
  });
  return { phase, open: [...carried, ...newlyConfirmed], newlyConfirmed, closed, refuted, unverified, downgraded, couldNotRun: null, suite, unconfirmed, noted, accepted };
}

function renderEarlier(earlier: readonly Finding[]): string {
  if (earlier.length === 0) return "There are no earlier findings to check again. Leave \"rechecks\" as [].";
  return [
    "Earlier confirmed findings. The coding agents were told to fix them. Run each repro command again and report each one in \"rechecks\":",
    ...earlier.map((f) => `- id ${f.id}: ${f.claim}\n  repro command: ${f.command}`),
    '"fixed" needs the repro command, its exit_code (0 when it passes) and its output as evidence. Without evidence a finding stays open.',
  ].join("\n");
}

export function buildPremortemPrompt(input: { readonly phase: number; readonly isFinalPhase: boolean; readonly specPath: string; readonly contextPath: string; readonly prdPath: string; readonly maxHypotheses: number; readonly earlier: readonly Finding[] }, retryNote: string | null = null): string {
  return [
    `You are the pre-mortem agent for phase ${String(input.phase)}${input.isFinalPhase ? " (the final phase)" : ""} of a build. ${NO_QUESTIONS}`,
    "Imagine the finished system has failed in production. Work out why. Then prove or disprove each reason against the CURRENT code.",
    `You are in a disposable copy of the repository. You can read files and run commands. Nothing you change here is kept. Read ${input.prdPath}, ${input.contextPath} and ${input.specPath} first, then the code.`,
    `1. Write at most ${String(input.maxHypotheses)} concrete hypotheses about what can go wrong: wrong results on edge inputs, unhandled errors, crashes, data loss, races, security holes, behaviour that breaks an acceptance criterion. Prefer the ones with the worst consequence.`,
    "2. For each one, try to PROVE it: write a small script or test in this copy and run it. Show the command and its real output.",
    '3. Mark each "confirmed" only when the command output shows the failure. Mark it "refuted" when you ran a check and the code behaves correctly. Mark it "unverified" when you could not check it. A "confirmed" without a command and its output does not count.',
    '4. For each confirmed one, give a regression test (full file content or a test case) that fails now and passes when the defect is fixed, in "regression_test".',
    "Do not fix the code. Your job is to find and prove failures; the coding agents fix them.",
    `5. For each one also say who would meet it. Judge by the people the thing is for, as ${input.prdPath} describes them. "likelihood": "ordinary" (they will meet it in normal use), "unusual" (an uncommon input or situation) or "exotic" (only a deliberately strange setup, such as a closed standard stream). "harm": "data_loss", "security", "acceptance" (an acceptance criterion is broken), "wrong_result" or "minor". "accepted": true only when the plan or the spec says this behaviour is allowed.`,
    renderEarlier(input.earlier),
    "Reply with ONLY one JSON object, no prose before or after:",
    '{"hypotheses":[{"claim":"...","severity":"critical|high|medium|low","status":"confirmed|refuted|unverified","location":"file:line or null","evidence":{"command":"...","output":"..."} or null,"regression_test":"... or null","likelihood":"ordinary|unusual|exotic","harm":"data_loss|security|acceptance|wrong_result|minor","accepted":false}],"rechecks":[{"id":"...","status":"fixed|still-failing|unverified","evidence":{"command":"...","output":"...","exit_code":0} or null}]}',
    ...(retryNote !== null ? [`Your previous reply could not be used: ${retryNote}. Reply again with the JSON object only.`] : []),
  ].join("\n\n");
}

export interface PremortemInput {
  readonly repoDir: string;
  readonly phase: number;
  readonly isFinalPhase: boolean;
  readonly specPath: string;
  readonly contextPath: string;
  readonly prdPath: string;
  readonly earlier: readonly Finding[];
  readonly maxHypotheses: number;
  readonly provider: ProviderId;
  readonly modelOverride: string | null;
  readonly textCall: TextCall;
  readonly events: EventSink;
  readonly timeoutMs: number;
  readonly sandboxFactory?: (repoDir: string) => Promise<Sandbox>;
  /** Test seam: the project's test script at the repository's committed HEAD. */
  readonly runSuite?: (repoDir: string) => Promise<SuiteOutcome>;
  /**
   * True when `runSuite` runs the project's tests in the REAL repository (the run's suite gate does), which may leave files behind. The check of the real
   * repository after the suite then ignores `git status` lines and still checks HEAD and the refs.
   */
  readonly suiteRunsInRepo?: boolean;
}

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

interface RepoState {
  readonly head: string;
  readonly refs: readonly string[];
  readonly status: readonly string[];
}

/** HEAD, refs and `git status` of the REAL repository. Throws when git cannot tell. */
async function readRepoState(repoDir: string): Promise<RepoState> {
  const git = async (args: readonly string[]): Promise<string> => {
    const r = await runProcess({ command: "git", args, cwd: repoDir, timeoutMs: 60_000 });
    if (r.exitCode !== 0) throw new Error(`could not read the repository state (git ${args.join(" ")} failed): ${r.stderr.trim()}`);
    return r.stdout;
  };
  const lines = (text: string): string[] => text.split(/\r?\n/).filter((l) => l.trim() !== "");
  return {
    head: (await git(["rev-parse", "HEAD"])).trim(),
    refs: lines(await git(["for-each-ref", "--format=%(refname) %(objectname)"])),
    status: lines(await git(["status", "--porcelain"])),
  };
}

/** What differs between two reads of the real repository, or `null` when nothing does. Only ref names and status lines are named; object ids are not written out. */
function repoChanges(before: RepoState, after: RepoState): { fields: string[]; details: string[] } | null {
  const fields: string[] = [];
  const details: string[] = [];
  if (before.head !== after.head) {
    fields.push("head");
    details.push("HEAD moved");
  }
  const refName = (line: string): string => line.split(" ")[0] ?? line;
  const refsChanged = [...before.refs.filter((r) => !after.refs.includes(r)), ...after.refs.filter((r) => !before.refs.includes(r))].map(refName);
  if (refsChanged.length > 0) {
    fields.push("refs");
    details.push(...[...new Set(refsChanged)].map((r) => `ref changed: ${withholdIfSecret(r)}`));
  }
  const statusChanged = [...before.status.filter((s) => !after.status.includes(s)), ...after.status.filter((s) => !before.status.includes(s))];
  if (statusChanged.length > 0) {
    fields.push("status");
    details.push(...statusChanged.map((s) => `status line changed: ${withholdIfSecret(s)}`));
  }
  return fields.length === 0 ? null : { fields, details: details.slice(0, 50) };
}

function hasTestScript(text: string | null): boolean {
  if (text === null) return false;
  try {
    return z.looseObject({ scripts: z.looseObject({ test: z.string().trim().min(1) }) }).safeParse(JSON.parse(text)).success;
  } catch {
    return false;
  }
}

/**
 * npm's CLI script, to be run with node directly. The `npm` launcher (npm.cmd on Windows) cannot be started without a shell,
 * and OSA allows no shell outside src/util/exec.ts. Null when it cannot be found.
 */
function npmCliScript(): string | null {
  const fromEnv = process.env["npm_execpath"];
  if (fromEnv !== undefined && fromEnv.endsWith(".js") && existsSync(fromEnv)) return fromEnv;
  const beside = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
  if (existsSync(beside)) return beside;
  const unix = join(dirname(process.execPath), "..", "lib", "node_modules", "npm", "bin", "npm-cli.js");
  return existsSync(unix) ? unix : null;
}

/** The project's test suite has its own limit: the pre-mortem call's `timeoutMs` is for the model, not for the suite. */
const SUITE_TIMEOUT_MS = 600_000;

function declaresDependencies(text: string | null): boolean {
  if (text === null) return false;
  try {
    const dependencies = z.record(z.string(), z.unknown());
    const pkg = z.looseObject({ dependencies: dependencies.optional(), devDependencies: dependencies.optional() }).parse(JSON.parse(text));
    return Object.keys(pkg.dependencies ?? {}).length > 0 || Object.keys(pkg.devDependencies ?? {}).length > 0;
  } catch {
    return false;
  }
}

/**
 * The outcome of the project's `test` script at the repository's committed HEAD. It runs in a fresh copy of that commit,
 * never in the sandbox the agent worked in (the agent may have edited that one), with the copy's remotes removed and
 * credentials kept out of its environment. Nothing is installed: a project whose dependencies the copy does not have, or
 * that has no test script, whose runner cannot be started or whose output shows no test that ran, is `could_not_run`.
 */
export async function suitePassesAtHead(repoDir: string): Promise<SuiteOutcome> {
  const dir = await mkdtemp(`${tmpdir()}/premortem-suite-`);
  try {
    const cloneDir = `${dir}/repo`;
    const clone = await runProcess({ command: "git", args: ["clone", "--local", "--no-hardlinks", "--quiet", await repositoryTop(repoDir), cloneDir], cwd: dir, timeoutMs: 120_000 });
    if (clone.exitCode !== 0) return "could_not_run";
    const remotes = await runProcess({ command: "git", args: ["remote"], cwd: cloneDir, timeoutMs: 60_000 });
    if (remotes.exitCode !== 0) return "could_not_run";
    for (const name of remotes.stdout.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "")) {
      const removed = await runProcess({ command: "git", args: ["remote", "remove", name], cwd: cloneDir, timeoutMs: 60_000 });
      if (removed.exitCode !== 0) return "could_not_run";
    }
    const project = await projectIn(cloneDir, repoDir);
    const pkg = await readFile(`${project}/package.json`, "utf8").catch(() => null);
    if (!hasTestScript(pkg) || (declaresDependencies(pkg) && !existsSync(`${project}/node_modules`))) return "could_not_run";
    const cli = npmCliScript();
    if (cli === null) return "could_not_run";
    const run = await runProcess({ command: process.execPath, args: [cli, "test"], cwd: project, env: activated(withoutCredentials(filteredProcessEnv()), await pythonEnvironment(repoDir)), timeoutMs: SUITE_TIMEOUT_MS, projectCommand: true });
    if (run.timedOut || run.exitCode === null) return "could_not_run";
    const shown = readTestOutput(`${run.stdout}\n${run.stderr}`, run.exitCode);
    return shown === "no_tests" || shown === "could_not_start" ? "could_not_run" : shown;
  } catch {
    return "could_not_run";
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(() => undefined);
  }
}

function unverifiedVerdict(i: PremortemInput, reason: string): PremortemVerdict {
  return { phase: i.phase, open: [...i.earlier], newlyConfirmed: [], closed: [], refuted: [], unverified: [], downgraded: [], couldNotRun: withholdIfSecret(reason), suite: null, unconfirmed: [] };
}

/** Runs the pre-mortem. Never throws: anything that goes wrong comes back as `couldNotRun`, and earlier findings stay open. */
export async function runPremortem(i: PremortemInput): Promise<PremortemVerdict> {
  let verdict: PremortemVerdict;
  try {
    verdict = await checkInSandbox(i);
  } catch (err) {
    verdict = unverifiedVerdict(i, `the pre-mortem could not run: ${errorText(err)}`);
  }
  await i.events.emit("premortem_check", {
    phase: i.phase,
    provider: i.provider,
    confirmed: verdict.newlyConfirmed.length,
    closed: verdict.closed.length,
    open: verdict.open.length,
    refuted: verdict.refuted.length,
    unverified: verdict.unverified.length,
    downgraded: verdict.downgraded.length,
    couldNotRun: verdict.couldNotRun,
    suite: verdict.suite,
    unconfirmed: verdict.unconfirmed.length,
  });
  return verdict;
}

/** The verdict to discard when the real repository differs from `before` as read after `during`; null when it does not. */
async function discardIfChanged(i: PremortemInput, before: RepoState, during: string, ignoreStatus = false): Promise<PremortemVerdict | null> {
  const after = await readRepoState(i.repoDir);
  const changes = repoChanges(before, ignoreStatus ? { ...after, status: before.status } : after);
  if (changes === null) return null;
  await i.events.emit("premortem_repo_changed", { phase: i.phase, during, changed: changes.fields, differences: changes.details });
  return unverifiedVerdict(i, `the repository changed during ${during} (${changes.fields.join(", ")}), so the pre-mortem's verdict was discarded`);
}

async function checkInSandbox(i: PremortemInput): Promise<PremortemVerdict> {
  const sandbox = await (i.sandboxFactory ?? ((d: string) => createSandbox(d)))(i.repoDir);
  try {
    const before = await readRepoState(i.repoDir);
    const reply = await askUntilReadable(i, sandbox.dir);
    const changedDuringCall = await discardIfChanged(i, before, "the model call");
    if (changedDuringCall !== null) return changedDuringCall;
    if ("failed" in reply) return unverifiedVerdict(i, reply.failed);
    if (!reply.report.rechecks.some((r) => r.status === "fixed")) return evaluatePremortem(i.phase, i.earlier, reply.report, null);
    const suite = await (i.runSuite ?? suitePassesAtHead)(i.repoDir);
    const changedDuringSuite = await discardIfChanged(i, before, "the test suite", i.suiteRunsInRepo === true);
    if (changedDuringSuite !== null) return changedDuringSuite;
    return evaluatePremortem(i.phase, i.earlier, reply.report, suite);
  } finally {
    try {
      await sandbox.cleanup();
    } catch (err) {
      await i.events.emit("premortem_sandbox_leftover", { dir: sandbox.dir, reason: withholdIfSecret(errorText(err)) });
    }
  }
}

type Reply = { readonly report: PremortemReport } | { readonly failed: string };

async function askUntilReadable(i: PremortemInput, cwd: string): Promise<Reply> {
  let note: string | null = null;
  let last = "no attempt was made";
  for (let attempt = 1; attempt <= 2; attempt++) {
    const call = await i.textCall(
      i.provider,
      { prompt: buildPremortemPrompt(i, note), cwd, timeoutMs: i.timeoutMs, tier: "verification-grade", webSearch: false, execute: true, modelOverride: i.modelOverride },
      "premortem",
    );
    if (!call.outcome.ok || call.outcome.text === null) {
      last = call.outcome.failure?.message ?? "the provider returned no text";
      // A call that ran out of time is not repeated: the time limit already is the cost of the call.
      if (call.outcome.failure instanceof TurnTimeoutError || call.outcome.failure?.details["failureKind"] === "timeout") break;
      note = null;
      continue;
    }
    try {
      return { report: PremortemReportSchema.parse(extractJsonObject(call.outcome.text)) };
    } catch (err) {
      last = err instanceof z.ZodError ? z.prettifyError(err) : errorText(err);
      note = last;
    }
  }
  return { failed: last };
}

/**
 * A finding's text is the model's account of code it read, so it is quoted as untrusted data and any planted instruction is
 * cut out before it reaches an implementer. The id and severity are OSA's own and stay outside the fence.
 */
function renderFinding(f: Finding): string {
  const body = [
    `Claim: ${f.claim}`,
    ...(f.location !== null ? [`Where: ${f.location}`] : []),
    "Repro command:",
    "```",
    f.command,
    "```",
    "Output that shows the failure:",
    "```",
    f.output,
    "```",
    ...(f.regressionTest !== null ? ["Regression test to add (it must fail before the fix and pass after it):", "```", f.regressionTest, "```"] : []),
  ].join("\n");
  return [
    `### ${f.id} (${f.severity})`,
    wrapUntrusted({ kind: "pre-mortem finding (written by an agent that read the repository)", provenance: f.id, text: neutralizeInstructions(body).text }),
  ].join("\n");
}

export function premortemContextBlock(open: readonly Finding[]): string {
  if (open.length === 0) return "";
  return [
    "",
    "## Confirmed pre-mortem findings: fix these first",
    "An independent pre-mortem agent proved these defects against the committed code. Before your own Part, the first agent fixes each one and the second agent adds its regression test. Each finding stays open until its repro command passes.",
    UNTRUSTED_RULES,
    "",
    ...open.map(renderFinding),
    "",
  ].join("\n");
}

export function buildFixPhaseSpec(phase: number, open: readonly Finding[], testScope: "touched" | "full" = "full"): string {
  return [
    `# PHASE_${String(phase)}_SPEC.md: pre-mortem fix phase`,
    "",
    "## Goal",
    "The pre-mortem agent proved the defects below against the built code. Fix every one of them. Do not add new features.",
    "",
    "## Scope",
    "Only the defects listed here, and the tests that prove each one is fixed.",
    "",
    "## Part A (first agent)",
    "Fix the cause of every finding below in the code. Run each repro command and make sure it no longer shows the failure. Commit the fixes.",
    "",
    "## Part B (second agent)",
    testScope === "touched"
      ? "Add each finding's regression test (or an equivalent test) to the project's test suite, run only the test files that cover the files you changed (not the whole suite: KStack runs the full suite once after the phase), and fix anything Part A missed. Commit the tests."
      : "Add each finding's regression test (or an equivalent test) to the project's test suite, run the whole suite, and fix anything Part A missed. Commit the tests.",
    "",
    "## Findings",
    UNTRUSTED_RULES,
    "",
    ...open.map(renderFinding),
    "",
    "## Acceptance-criteria mapping",
    "Every acceptance criterion of the locked PRD must still pass. Each finding above is closed only when its repro command passes and its regression test is in the suite.",
    "",
    "## Out of scope for this phase",
    "New features, refactors that the fixes do not need, and changes to the locked PRD.",
    "",
  ].join("\n");
}

/** How a proven problem is said, by what became of it. Shared by the report's notes and the run's warnings. */
export const FINDING_WORDS = {
  open: "Pre-mortem finding still open",
  repaired: "Pre-mortem finding repaired (checked by a second AI, not run by KStack)",
  noted: "Not repaired because it is unlikely or harmless in normal use",
  accepted: "A limit the plan accepts",
} as const;

export function premortemNotes(v: PremortemVerdict): string[] {
  if (v.couldNotRun !== null) return [`The pre-mortem check of stage ${String(v.phase)} could NOT be carried out (${v.couldNotRun}).`];
  const repaired = v.open.filter((f) => v.unconfirmed.includes(f.id));
  const open = v.open.filter((f) => !v.unconfirmed.includes(f.id));
  const lines = [
    `Pre-mortem of stage ${String(v.phase)}: ${String(v.newlyConfirmed.length)} new problem(s) proven, ${String(v.refuted.length)} suspected problem(s) disproven, ${String(v.closed.length)} earlier problem(s) shown fixed, ${String(open.length)} still open.`,
  ];
  if (v.suite !== null) lines.push(`Test suite at the committed HEAD: ${v.suite}.`);
  for (const f of open) lines.push(`Still open: ${f.claim}`);
  for (const f of repaired) lines.push(`${FINDING_WORDS.repaired}: ${f.claim}`);
  for (const f of v.noted ?? []) lines.push(`${FINDING_WORDS.noted}: ${f.claim}`);
  for (const f of v.accepted ?? []) lines.push(`${FINDING_WORDS.accepted}: ${f.claim}`);
  return lines;
}

export function premortemDirRel(runId: string): string {
  return `runs/${runId}/premortem`;
}

/** The message of the commit with which the pre-mortem adds fix phase `phase`. */
export function fixPhaseMessage(runId: string, phase: number): string {
  return `chore: pre-mortem fix phase ${String(phase)} for OSA run ${runId}`;
}

export async function writePremortemReport(repoDir: string, runId: string, v: PremortemVerdict): Promise<string> {
  const dir = premortemDirRel(runId);
  await mkdir(repoRelToAbs(repoDir, dir), { recursive: true });
  const base = `${dir}/phase-${String(v.phase)}`;
  await writeFile(repoRelToAbs(repoDir, `${base}.json`), `${JSON.stringify(redactJson(v), null, 2)}\n`, "utf8");
  const md = [
    `# Pre-mortem, phase ${String(v.phase)}`,
    "",
    ...premortemNotes(v).map((l) => `- ${l}`),
    ...(v.refuted.length > 0 ? ["", "## Disproven", ...v.refuted.map((c) => `- ${c}`)] : []),
    ...(v.unverified.length > 0 ? ["", "## Could not be checked", ...v.unverified.map((c) => `- ${c}`)] : []),
    ...(v.open.length > 0 ? ["", "## Open findings", "", ...v.open.map(renderFinding)] : []),
    "",
  ].join("\n");
  await writeFile(repoRelToAbs(repoDir, `${base}.md`), redactText(md), "utf8");
  return dir;
}

const FindingSchema = z.strictObject({
  id: z.string().min(1),
  phase: z.number().int().min(1),
  claim: z.string().min(1),
  severity: z.enum(["critical", "high", "medium", "low"]),
  location: z.string().nullable(),
  command: z.string(),
  output: z.string(),
  regressionTest: z.string().nullable(),
  likelihood: HypothesisSchema.shape.likelihood.optional(),
  harm: HypothesisSchema.shape.harm.optional(),
  accepted: z.boolean().optional(),
});

/** A finding read back from an earlier report is screened as a new one is, so no secret-looking text reaches a prompt or a fix spec. */
function screenPriorFinding(f: z.infer<typeof FindingSchema>): Finding {
  return {
    ...(f as Finding),
    claim: withholdIfSecret(f.claim),
    location: f.location === null ? null : withholdIfSecret(f.location),
    regressionTest: f.regressionTest === null ? null : withholdIfSecret(f.regressionTest),
    ...screenEvidence(f),
  };
}

/** The open findings a resumed build carries in, or the reason they cannot be read. A missing, corrupt or misshapen report is never "no findings". */
export type PriorFindings =
  | { readonly ok: true; readonly open: readonly Finding[]; readonly repaired?: readonly string[]; readonly noted?: readonly Finding[]; readonly accepted?: readonly Finding[] }
  | { readonly ok: false; readonly reason: string };

export async function readOpenFindings(repoDir: string, runId: string, phase: number): Promise<PriorFindings> {
  const rel = `${premortemDirRel(runId)}/phase-${String(phase)}.json`;
  const text = await readFile(repoRelToAbs(repoDir, rel), "utf8").catch(() => null);
  if (text === null) return { ok: false, reason: `there is no pre-mortem report for phase ${String(phase)} (${rel})` };
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, reason: `the pre-mortem report for phase ${String(phase)} is not valid JSON (${rel})` };
  }
  const parsed = z.looseObject({ open: z.array(FindingSchema), unconfirmed: z.array(z.string()).default([]), noted: z.array(FindingSchema).default([]), accepted: z.array(FindingSchema).default([]) }).safeParse(raw);
  const { data } = parsed;
  return parsed.success && data !== undefined
    ? {
        ok: true,
        open: data.open.map(screenPriorFinding),
        ...(data.unconfirmed.length > 0 ? { repaired: data.unconfirmed } : {}),
        ...(data.noted.length > 0 ? { noted: data.noted.map(screenPriorFinding) } : {}),
        ...(data.accepted.length > 0 ? { accepted: data.accepted.map(screenPriorFinding) } : {}),
      }
    : { ok: false, reason: `the pre-mortem report for phase ${String(phase)} is malformed (${rel})` };
}

/** True when this run has written at least one pre-mortem report (so a resumed build can tell "never ran" from "its report is missing"). */
export async function hasAnyPremortemReport(repoDir: string, runId: string): Promise<boolean> {
  const names = await readdir(repoRelToAbs(repoDir, premortemDirRel(runId))).catch(() => [] as string[]);
  return names.some((n) => /^phase-\d+\.json$/.test(n));
}
