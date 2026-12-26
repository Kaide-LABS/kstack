// The project's test command for one OSA run: where it comes from, the pin that fixes it for the run, its approval and the drift checks.
// The inputs are the config and files in the target repository. One exception, for a project that has no test command yet: the spec names one (source
// `spec`, see spec-test-command.ts). It is fixed before the approval and shown there; nothing written after that can change it.

import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { DEFAULT_TEST_TIMEOUT_MS, MAX_TEST_TIMEOUT_MS, type OsaConfig } from "../domain/osa-config.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { InternalError } from "../domain/errors.ts";
import { sha256String } from "../util/hash.ts";
import { showHidden } from "../util/hidden-meaning.ts";
import { testCommandPath, toRepoRelPosix } from "../util/paths.ts";

export const TEST_COMMAND_SOURCES = ["config", "package.json", "pytest", "go", "cargo", "unittest", "spec"] as const;
export type TestCommandSource = (typeof TEST_COMMAND_SOURCES)[number];

export const DRIFT_KINDS = ["config_changed", "script_changed", "script_unreadable"] as const;
export type DriftKind = (typeof DRIFT_KINDS)[number];

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const Iso = z.iso.datetime();

const PinScript = z.strictObject({ file: z.literal("package.json"), key: z.string().min(1), sha256: Sha256 });

const DriftEntry = z.strictObject({
  kind: z.enum(DRIFT_KINDS),
  detected_at: Iso,
  phase: z.number().int().nonnegative().nullable(),
});
export type TestCommandDrift = z.infer<typeof DriftEntry>;

export const TestCommandPin = z.strictObject({
  schema_version: z.literal(1),
  run_id: z.uuid(),
  status: z.enum(["configured", "detected", "none", "unknown"]),
  argv: z.array(z.string().min(1)).min(1).nullable(),
  source: z.enum(TEST_COMMAND_SOURCES).nullable(),
  reason: z.string().nullable(),
  timeout_ms: z.number().int().positive(),
  /** Where `timeout_ms` came from: `config` = the user set tests.timeoutMs, `default` = the flat default (phase runs are then scaled from the baseline). Absent on pins from before. */
  timeout_source: z.enum(["config", "default"]).optional(),
  baseline_enabled: z.boolean(),
  command_sha256: Sha256.nullable(),
  script: PinScript.nullable(),
  approved: z.boolean(),
  approved_at: Iso.nullable(),
  pinned_at: Iso,
  drift: z.array(DriftEntry),
  /** The install command as the approval showed it; null when it showed none. Absent in a run from before: nobody can say then what was shown. */
  install_argv: z.array(z.string().min(1)).min(1).nullable().optional(),
});
export type TestCommandPin = z.infer<typeof TestCommandPin>;

export type TestCommandResolution =
  | { readonly status: "configured"; readonly argv: string[]; readonly source: "config"; readonly script: null }
  | { readonly status: "detected"; readonly argv: string[]; readonly source: Exclude<TestCommandSource, "config">; readonly script: z.infer<typeof PinScript> | null }
  | { readonly status: "none" }
  | { readonly status: "unknown"; readonly reason: string };

export class TestCommandPinError extends Error {
  readonly path: string;

  constructor(path: string, problem: string) {
    super(`The test command pin ${path} ${problem}; it was left unchanged`);
    this.path = path;
  }
}

const PLACEHOLDER_TEST_SCRIPT = 'echo "Error: no test specified" && exit 1';
const UNREADABLE_PACKAGE = "package.json could not be read or is not valid JSON";
const AMBIGUOUS_PROJECT = "more than one test ecosystem was found in the project";
const UNINSPECTABLE_PROJECT = "the project files could not be inspected";

function isNotFound(err: unknown): boolean {
  const code = typeof err === "object" && err !== null ? (err as { code?: unknown }).code : undefined;
  return code === "ENOENT" || code === "ENOTDIR";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readOptional(path: string): Promise<string | null> {
  try {
    return await readFile(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return null;
    throw err;
  }
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

const UNITTEST_CASE = /\bunittest\.(?:IsolatedAsyncio)?TestCase\b|^\s*from\s+unittest\s+import\b.*\bTestCase\b/m;

async function hasUnittestCases(dir: string): Promise<boolean> {
  let names: string[];
  try {
    names = (await readdir(dir, { withFileTypes: true })).filter((e) => e.isFile() && /^test[\w-]*\.py$/.test(e.name)).map((e) => e.name);
  } catch (err) {
    if (isNotFound(err)) return false;
    throw err;
  }
  for (const name of names) if (UNITTEST_CASE.test((await readOptional(join(dir, name))) ?? "")) return true;
  return false;
}

/** The standard library's test runner, when test files that use it stand where its discovery, or one folder option, finds them. */
async function unittestCommand(repoDir: string): Promise<string[] | null> {
  const python = process.platform === "win32" ? "python" : "python3";
  if (await hasUnittestCases(repoDir)) return [python, "-m", "unittest"];
  for (const folder of ["tests", "test"]) {
    if (!(await hasUnittestCases(join(repoDir, folder)))) continue;
    return (await fileExists(join(repoDir, folder, "__init__.py"))) ? [python, "-m", "unittest"] : [python, "-m", "unittest", "discover", "-s", folder];
  }
  return null;
}

async function resolveUnchecked(repoDir: string, config: OsaConfig): Promise<TestCommandResolution> {
  const { command, detect } = config.tests;
  if (command !== undefined) return { status: "configured", argv: [...command], source: "config", script: null };
  if (!detect) return { status: "none" };

  const matches: Extract<TestCommandResolution, { status: "detected" }>[] = [];

  const packageText = await readOptional(join(repoDir, "package.json"));
  if (packageText !== null) {
    let pkg: unknown;
    try {
      pkg = JSON.parse(packageText);
    } catch {
      return { status: "unknown", reason: UNREADABLE_PACKAGE };
    }
    const script = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts.test : undefined;
    if (typeof script === "string" && script.trim() !== "" && script.trim() !== PLACEHOLDER_TEST_SCRIPT) {
      const pm = (await fileExists(join(repoDir, "pnpm-lock.yaml"))) ? "pnpm" : (await fileExists(join(repoDir, "yarn.lock"))) ? "yarn" : "npm";
      matches.push({
        status: "detected",
        argv: [pm, "test"],
        source: "package.json",
        script: { file: "package.json", key: "test", sha256: sha256String(script) },
      });
    }
  }

  const pyproject = (await readOptional(join(repoDir, "pyproject.toml"))) ?? "";
  if ((await fileExists(join(repoDir, "pytest.ini"))) || /^\[tool\.pytest/m.test(pyproject)) {
    matches.push({ status: "detected", argv: ["python", "-m", "pytest"], source: "pytest", script: null });
  }
  if (await fileExists(join(repoDir, "go.mod"))) {
    matches.push({ status: "detected", argv: ["go", "test", "./..."], source: "go", script: null });
  }
  if (await fileExists(join(repoDir, "Cargo.toml"))) {
    matches.push({ status: "detected", argv: ["cargo", "test"], source: "cargo", script: null });
  }

  // Looked for only when nothing else matched: a project that uses another runner often has files of this shape too.
  if (matches.length === 0) {
    const argv = await unittestCommand(repoDir);
    if (argv !== null) matches.push({ status: "detected", argv, source: "unittest", script: null });
  }

  if (matches.length === 0) return { status: "none" };
  const [only] = matches;
  if (matches.length > 1 || only === undefined) return { status: "unknown", reason: AMBIGUOUS_PROJECT };
  return only;
}

/** Where the test command comes from. Reads only `config` and files in `repoDir`; never throws. */
export async function resolveTestCommand(repoDir: string, config: OsaConfig): Promise<TestCommandResolution> {
  try {
    return await resolveUnchecked(repoDir, config);
  } catch {
    return { status: "unknown", reason: UNINSPECTABLE_PROJECT };
  }
}

function pinBase(osaRunId: string, config: OsaConfig, pinnedAt: string): Pick<TestCommandPin, "schema_version" | "run_id" | "timeout_ms" | "timeout_source" | "baseline_enabled" | "approved" | "approved_at" | "pinned_at" | "drift" | "install_argv"> {
  return {
    install_argv: installCommandOf(config),
    schema_version: 1,
    run_id: osaRunId,
    timeout_ms: config.tests.timeoutMs ?? DEFAULT_TEST_TIMEOUT_MS,
    timeout_source: config.tests.timeoutMs === undefined ? "default" : "config",
    baseline_enabled: config.tests.baseline,
    approved: false,
    approved_at: null,
    pinned_at: pinnedAt,
    drift: [],
  };
}

/** A new, unapproved pin for the run. The command is fixed here and never recomputed for the run. */
export function createPin(osaRunId: string, resolution: TestCommandResolution, config: OsaConfig, now: Date): TestCommandPin {
  const base = pinBase(osaRunId, config, now.toISOString());
  if (resolution.status === "configured" || resolution.status === "detected") {
    return {
      ...base,
      status: resolution.status,
      argv: resolution.argv,
      source: resolution.source,
      reason: null,
      command_sha256: sha256String(JSON.stringify(resolution.argv)),
      script: resolution.script,
      // A command the spec named has nothing to measure before the project is built.
      ...(resolution.source === "spec" ? { baseline_enabled: false } : {}),
    };
  }
  if (resolution.status === "none") {
    return { ...base, status: "none", argv: null, source: null, reason: null, command_sha256: null, script: null };
  }
  return { ...base, status: "unknown", argv: null, source: null, reason: resolution.reason, command_sha256: null, script: null };
}

/** The pin of a run, or null when the file is absent. Throws {@link TestCommandPinError} when it exists but does not parse. */
export async function readPin(repoDir: string, osaRunId: string): Promise<TestCommandPin | null> {
  const path = testCommandPath(repoDir, osaRunId);
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (err) {
    if (isNotFound(err)) return null;
    throw new TestCommandPinError(path, "could not be read");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new TestCommandPinError(path, "is not valid JSON");
  }
  const checked = TestCommandPin.safeParse(parsed);
  if (!checked.success) throw new TestCommandPinError(path, "does not match the test command schema");
  return checked.data;
}

/** Writes the pin durably. A pin file that exists but does not parse is never overwritten. */
export async function writePin(repoDir: string, pin: TestCommandPin): Promise<void> {
  await readPin(repoDir, pin.run_id);
  const path = testCommandPath(repoDir, pin.run_id);
  const text = `${JSON.stringify(TestCommandPin.parse(pin), null, 2)}\n`;
  try {
    await writeDurably(path, text);
  } catch {
    // Still a hard error: a run with no saved test command would be silently unverified.
    const rel = toRepoRelPosix(repoDir, path);
    throw new InternalError(`KStack could not save the test command for this run (${rel}); nothing was built.`, { path: rel });
  }
}

/** Marks the pin approved. A pin without an argv cannot be approved and is returned unchanged. */
export async function approvePin(repoDir: string, pin: TestCommandPin, now: Date): Promise<TestCommandPin> {
  if (pin.argv === null) return pin;
  const approved: TestCommandPin = { ...pin, approved: true, approved_at: now.toISOString() };
  await writePin(repoDir, approved);
  return approved;
}

function sameArgv(a: readonly string[], b: readonly string[] | null): boolean {
  return b !== null && a.length === b.length && a.every((x, i) => x === b[i]);
}

type ScriptState = "unchanged" | "changed" | "unreadable";

async function scriptState(repoDir: string, script: NonNullable<TestCommandPin["script"]>): Promise<ScriptState> {
  let text: string | null;
  try {
    text = await readOptional(join(repoDir, script.file));
  } catch {
    return "unreadable";
  }
  if (text === null) return "unreadable";
  let pkg: unknown;
  try {
    pkg = JSON.parse(text);
  } catch {
    return "unreadable";
  }
  const value = isRecord(pkg) && isRecord(pkg.scripts) ? pkg.scripts[script.key] : undefined;
  if (typeof value !== "string") return "unreadable";
  return sha256String(value) === script.sha256 ? "unchanged" : "changed";
}

/** False when the package.json script behind the approved command is no longer the one the person approved. */
export async function testScriptIsApproved(repoDir: string, pin: TestCommandPin): Promise<boolean> {
  return pin.script === null || (await scriptState(repoDir, pin.script)) === "unchanged";
}

/**
 * Compares the pinned command with the config and the package.json script it calls. Each kind is recorded once per run: only kinds not
 * already in the pin are appended to the pin file and returned. The pinned argv is never changed.
 */
export async function checkTestCommandDrift(repoDir: string, pin: TestCommandPin, config: OsaConfig, phase: number | null): Promise<TestCommandDrift[]> {
  const found: DriftKind[] = [];
  const configCommand = config.tests.command;
  const configChanged = configCommand !== undefined ? !sameArgv(configCommand, pin.argv) : pin.source === "config";
  if (configChanged) found.push("config_changed");
  if (pin.script !== null) {
    const state = await scriptState(repoDir, pin.script);
    if (state === "changed") found.push("script_changed");
    if (state === "unreadable") found.push("script_unreadable");
  }
  if (found.length === 0) return [];

  const current = (await readPin(repoDir, pin.run_id)) ?? pin;
  const known = new Set(current.drift.map((entry) => entry.kind));
  const detectedAt = new Date().toISOString();
  const fresh = found.filter((kind) => !known.has(kind)).map((kind) => ({ kind, detected_at: detectedAt, phase }));
  if (fresh.length === 0) return [];
  await writePin(repoDir, { ...current, drift: [...current.drift, ...fresh] });
  return fresh;
}

const SOURCE_LABEL: Record<TestCommandSource, string> = {
  config: "set in tests.command",
  "package.json": "detected from package.json scripts.test",
  pytest: "detected from the pytest configuration",
  go: "detected from go.mod",
  cargo: "detected from Cargo.toml",
  unittest: "detected from the unittest test files",
  spec: "named by the spec, for this new project",
};

function formatLimit(ms: number): string {
  return ms >= 60_000 ? `${Math.round(ms / 60_000)} minutes` : `${Math.round(ms / 1000)} seconds`;
}

/** The install command a build with this config would run: only parts built side by side have an install step. */
function installCommandOf(config: OsaConfig): string[] | null {
  const { enabled, installCommand } = config.build.parallel;
  return enabled && installCommand !== undefined ? [...installCommand] : null;
}

/** What to say when a run that is carried on would run another install command by its config than the approval showed; null when there is none, or the same. */
export function installCommandNotShown(pin: TestCommandPin | null, config: OsaConfig): string | null {
  const now = installCommandOf(config);
  const shown = pin?.install_argv ?? null;
  if (now === null || sameArgv(now, shown)) return null;
  return `The install command in the config is not the one that was shown for approval, so it does not run; ${shown === null ? "nothing is installed for the parts" : "the one that was shown does"}. To use the new one, start a new run.`;
}

/** The line of the approval TL;DR for the install step of parts built side by side: a program the config names must be seen before it is approved. */
export function describeInstallCommand(config: OsaConfig): string[] {
  const argv = installCommandOf(config);
  if (argv === null) return [];
  return [`**Install command:** \`${showHidden(argv.join(" "))}\` (set in build.parallel.installCommand). After you approve, KStack runs it in the copy of the project that a part is built in.`];
}

/** The lines shown in the approval TL;DR for this pin. */
export function describeTestCommand(pin: TestCommandPin): string[] {
  if (pin.status === "none") return ["**Test command:** none found. Tests will be reported as unverified."];
  if (pin.status === "unknown") {
    return [`**Test command:** could not be determined (${pin.reason ?? "unknown reason"}). Tests will be reported as unverified. Set tests.command in the config to choose one.`];
  }
  const shown = showHidden((pin.argv ?? []).join(" "));
  const label = pin.source === null ? "" : ` (${SOURCE_LABEL[pin.source]})`;
  const explicit = pin.timeout_source === undefined ? pin.timeout_ms !== DEFAULT_TEST_TIMEOUT_MS : pin.timeout_source === "config";
  const limit = explicit || !pin.baseline_enabled
    ? `limits each run to ${formatLimit(pin.timeout_ms)}`
    : `limits the baseline run to ${formatLimit(pin.timeout_ms)} and each phase run to the larger of that and twice the baseline's measured time (at most ${formatLimit(MAX_TEST_TIMEOUT_MS)}; set tests.timeoutMs to use one flat limit instead)`;
  const tail = pin.baseline_enabled ? `. After you approve, KStack runs it once now as a baseline and ${limit}.` : `. KStack ${limit}.`;
  if (pin.source === "spec") {
    return [
      `**Test command KStack will run on this computer:** \`${shown}\` (named by the spec for this new project; there are no tests yet). After you approve, KStack runs it itself after each build phase and at the end, and ${limit}. It runs the tests the AI tools write during the build.`,
    ];
  }
  const lines = [`**Test command:** \`${shown}\`${label}${tail}`];
  if (pin.source === "pytest" || pin.source === "go" || pin.source === "cargo") {
    lines.push("Changes to this ecosystem's test configuration are not monitored.");
  }
  return lines;
}
