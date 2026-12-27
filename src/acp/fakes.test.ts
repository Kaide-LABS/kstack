// Fake AI tools for the ACP tests (no test() calls; the `.test.ts` suffix keeps the boundary scan and the build from treating this as product code).
//
// Loaded with `node --import <this file> src/cli/main.ts acp`, so the process under test is the real `acp` command and the real pipeline, with fake
// models, fake research and fake builder turns that really commit files. The scenario comes from KSTACK_ACP_FAKE (JSON), read only by this file.
// Nothing here can reach a model or a network.

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { createRequire, syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ClaudeCodeAdapter } from "../adapters/claude-code.ts";
import { labelFailure } from "../dispatch/failure-kind.ts";
import { runDispatch } from "../dispatch/run-loop.ts";
import { makeTextCall } from "../dispatch/text-call.ts";
import type { RunDispatchDeps } from "../dispatch/run-loop.ts";
import { InternalError } from "../domain/errors.ts";
import { OsaConfig } from "../domain/osa-config.ts";
import type { FileRef, HandoffRecord } from "../domain/relay.ts";
import { writeHandoffRecord } from "../domain/relay.ts";
import type { ProviderId, RawInvocationResult, RunConfig, TurnOutcome, TurnRequest } from "../domain/run.ts";
import type { OsaToolDeps } from "../mcp/tools/osa.ts";
import { discussionModel } from "../osa/spec-discussion-fixtures.test.ts";
import { FAKE_LIGHT_SPEC_REPLY, FAKE_SPEC_REPLY, fakeModel, fakeSpecReply, researchFetch, samplePrd } from "../osa/fixtures.test.ts";
import { writeParallelGate } from "../osa/parallel-gate.ts";
import type { Invocation, PreflightReport, ProviderAdapter } from "../ports/provider-adapter.ts";
import type { TextCall } from "../ports/text-provider.ts";
import { MinIntervalLimiter } from "../research/net/http.ts";
import { NoopTrimmer } from "../trim/trimmer.ts";
import { currentRunCancelled, outsideCancelScope, runProcess } from "../util/exec.ts";
import { sha256File, sha256String } from "../util/hash.ts";
import { combinePath, handoffPath } from "../util/paths.ts";
import { blobContentAt } from "../verify/git.ts";
import { setAcpClockForTests, setAcpToolDepsForTests } from "./server.ts";

export interface FakeScenario {
  /** What intake's model says about the size of the task (`taskGrade`). With it, the debaters answer too. */
  readonly grade?: unknown;
  /** The config's `providers`, instead of Codex and Claude Code. */
  readonly providers?: unknown;
  /** The project has no memory of earlier runs. */
  readonly noMemory?: boolean;
  readonly risky?: boolean;
  readonly broad?: boolean;
  readonly parts?: boolean;
  /** A light run whose last reviewer changes a file in a risky area. */
  readonly light?: boolean;
  /** The step that starts a real, silent child process (with a child of its own) and never ends by itself. `turn-once`: only while the marker file is new. */
  readonly hang?: "intake" | "spec" | "spec-debate:attack" | "turn" | "turn-once";
  /** With `hang: "turn-once"`: hang at this turn (1 = the first), so the turns before it finish. */
  readonly hangAt?: number;
  /** The hanging turn first commits its file, as an agent does that is cut off after its commit. */
  readonly commitFirst?: boolean;
  /** The first line of the plan, and one risky assumption of the spec: text an AI model wrote. */
  readonly goal?: string;
  readonly risk?: string;
  /** The risky assumption when the spec is written a second time, and an ordinary one of the plan. */
  readonly riskLater?: string;
  readonly defaulted?: string;
  /** Where the hanging step writes the pids of its processes, and the fakes log each intake prompt. */
  readonly dir: string;
  /** With `parts`: the builder of the first half leaves this file behind, by its path from the project's folder. KStack saves what lies in that folder; what lies beside it stays. */
  readonly leaves?: string;
  /** Text the first builder writes into its file. */
  readonly fileText?: string;
  /** Counts what KStack does (each process it starts, each file it writes) once the file `armed` is in `dir`, and stands still for a moment before that step. See {@link standStillAt}. */
  readonly stepAt?: number | string;
  /** While this turn works (1 = the first) a person commits `beside.txt` at the top of the repository. With `redo` the turn hands over a record that KStack must throw away. */
  readonly personCommits?: { readonly turn: number; readonly redo?: boolean };
  /** While this turn works a person edits `notes.txt`, adds `added.txt` with `git add` and makes `new.txt`, in the project. */
  readonly personEdits?: { readonly turn: number };
  /** This turn hands over a record that KStack must throw away. */
  readonly redoTurn?: number;
  /** The AI tool commits with git itself, in the environment KStack gave it, as a real one does. `subject` is added to its message; `dropsMark` takes KStack's variable away. */
  readonly ownGit?: { readonly subject?: string; readonly dropsMark?: boolean };
  /** The config is read from files, as in real life: the project's, and this as the person's own. */
  readonly ownConfig?: unknown;
  /** The first real build: a new, empty project; the spec names the test command; a small word counter with real tests is built; the pre-mortem runs. `no pytest`: the spec names a test program that is not installed. The others: what its test file is like. */
  readonly fresh?: true | "failing" | "no tests" | "skipped" | "expected failure" | "no pytest";
  /** With `fresh`: what is built imports the library `kstack_fixture_lib`, which only the project's own .venv holds. */
  readonly library?: boolean;
  /** With `fresh`: the spec names pytest. */
  readonly runner?: "pytest";
  /** With `broad`: only the first question waits. */
  readonly oneQuestion?: boolean;
  /** AI tools that are not signed in, and model names that the tools do not know. */
  readonly signedOut?: readonly string[];
  /** The independent check of the research words its answer differently every time, as a real model does. */
  readonly checkVaries?: boolean;
  /** Calls that fail as a used-up subscription or an unknown model does: by the start of their purpose, or by model. */
  readonly fails?: { readonly purpose?: string; readonly model?: string; readonly text: string };
  readonly noSuchModels?: readonly string[];
  /** Every build turn fails, and the tool says this in its error output. */
  readonly turnsFail?: string;
  /** Writing the spec fails, and the tool says this in its error output. */
  readonly specFails?: string;
  /**
   * The AI tools are stand-in programs that work slowly and report as Claude Code (or Codex) does: the plan, the research, the spec and the first builders take
   * some seconds each, with a silence of twelve in the spec, and so does the test suite. What they print, and when, is in `printed.txt`. See {@link SLOW_TOOL}.
   */
  readonly slow?: boolean;
  /** The documentation targets of the plan. */
  readonly docs?: readonly string[];
}

const FRESH_FILES: Record<"a" | "b", Record<string, string>> = {
  a: {
    "wordcount.py": "import sys\n\n\ndef count(path):\n    with open(path, encoding='utf-8') as f:\n        return len(f.read().split())\n\n\nif __name__ == '__main__':\n    print(count(sys.argv[1]))\n",
    "README.md": "# Word counter\n\nCounts the words in a text file.\n\n## Use it\n\n```sh\npython3 wordcount.py notes.txt\n```\n",
  },
  b: {
    "test_wordcount.py": "import pathlib\nimport tempfile\nimport unittest\n\nimport wordcount\n\n\nclass CountTest(unittest.TestCase):\n    def test_counts(self):\n        with tempfile.TemporaryDirectory() as d:\n            p = pathlib.Path(d, 'a.txt')\n            p.write_text('one two three', encoding='utf-8')\n            self.assertEqual(wordcount.count(p), 3)\n",
  },
};

function freshContent(kind: NonNullable<FakeScenario["fresh"]>, content: string, library = false): string {
  if (library && content.startsWith("import pathlib")) content = `import kstack_fixture_lib\n${content}`;
  if (kind === "failing") return content.replace("(p), 3)", "(p), 4)");
  if (kind === "no tests") return content.replace("def test_counts", "def counts");
  if (!content.includes("class CountTest")) return content;
  if (kind === "skipped") return `${content}\n    @unittest.skip("later")\n    def test_dashes(self):\n        self.fail("later")\n\n    @unittest.skip("later")\n    def test_empty(self):\n        self.fail("later")\n`;
  if (kind === "expected failure") return `${content}\n    @unittest.expectedFailure\n    def test_known_limit(self):\n        self.assertEqual(1, 2)\n`;
  return content;
}

/** Python looks for a file of this name wherever it starts; this one takes pytest away, also where it is installed, so that Python itself says that it is missing. */
const WITHOUT_PYTEST = "import os, sys\nsys.path[:] = [p for p in sys.path if not os.path.exists(os.path.join(p, 'pytest'))]\n";

/** A pre-mortem reply with the finding of the first real build. */
const FRESH_FINDINGS = JSON.stringify({ hypotheses: [{ claim: "when a script closes standard error the tool exits 120 instead of 1", severity: "medium", status: "confirmed", location: "wordcount.py:10", evidence: { command: "python3 wordcount.py missing.txt 2>&-", output: "exit 120" }, regression_test: null }], rechecks: [] });

/** What a tool's reply looks like on a real turn: ids, a signed thinking block, a commit id at the start of a line, the hand-over record. None of it is a secret. */
const replyOfNormalShape = (head: string): string =>
  [
    { type: "system", session_id: "0f8fad5b-d9cb-469f-a165-70867728950e" },
    { type: "assistant", message: { id: "msg_01XFDUDYJgAACzvnptvVoYEL", content: [{ type: "thinking", thinking: "Commit, then write the record.", signature: "EuYBCkQYBCKpgEaDGz3VZ8xk1Qm0c2rNhIw".repeat(3) }, { type: "tool_use", id: "toolu_01A09q90qw90lq917835lq9", name: "Bash", input: { command: "git rev-parse HEAD" } }] } },
    { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_01A09q90qw90lq917835lq9", content: `done\n${head}\n` }] } },
    { type: "result", result: `Committed as\n${head}` },
  ].map((line) => JSON.stringify(line)).join("\n");

/** A stand-in AI program: plays the steps of the file it is given, in the form of Claude Code or of `codex exec --json`, and ends with the answer in it. */
const SLOW_TOOL = String.raw`
import { appendFileSync, readFileSync } from "node:fs";
const { form, steps, answer } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const args = process.argv.slice(3);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const print = (e) => new Promise((r) => process.stdout.write(JSON.stringify(e) + "\n", r));
const note = (what) => appendFileSync(process.argv[2].replace(/[^/\\]*$/, "printed.txt"), JSON.stringify({ at: Date.now(), what }) + "\n");
process.stdin.resume();
const live = form === "codex" || args.includes("stream-json");
if (live) await print(form === "codex" ? { type: "thread.started" } : { type: "system", subtype: "init" });
let id = 0;
for (const s of steps) {
  if (s.says !== undefined) {
    note(s.says);
    if (live) await print(form === "codex" ? { type: "item.completed", item: { id: String(++id), type: "agent_message", text: s.says } } : { type: "assistant", message: { content: [{ type: "text", text: s.says }] } });
  }
  if (s.tool !== undefined) {
    note(s.shown);
    if (live) await print(form === "codex" ? { type: "item.started", item: { id: String(++id), type: "command_execution", command: s.input.command ?? "cat " + s.input.file_path } } : { type: "assistant", message: { content: [{ type: "tool_use", id: "t" + ++id, name: s.tool, input: s.input }] } });
  }
  await sleep(s.ms);
  if (s.tool !== undefined && live) await print(form === "codex" ? { type: "item.completed", item: { id: String(id), type: "command_execution", command: s.input.command ?? "cat " + s.input.file_path, exit_code: 0 } } : { type: "user", message: { content: [{ type: "tool_result", tool_use_id: "t" + id, content: "x" }] } });
  if (s.think !== undefined) await sleep(s.think);
}
if (form !== "codex") await print({ type: "result", subtype: "success", is_error: false, result: answer, session_id: "0f8fad5b-d9cb-469f-a165-70867728950e" });
`;

interface SlowStep {
  readonly says?: string;
  readonly tool?: string;
  readonly input?: Readonly<Record<string, string>>;
  /** How the chat words it. */
  readonly shown?: string;
  readonly ms: number;
  /** How long the AI thinks after it, without a word. */
  readonly think?: number;
}

const SLOW_STEPS: Readonly<Record<string, readonly SlowStep[]>> = {
  intake: [{ says: "I look at what is there first.", tool: "Read", input: { file_path: "README.md" }, shown: "reading README.md", ms: 1500 }, { tool: "Grep", input: { pattern: "count" }, shown: 'searching the files for "count"', ms: 1500 }],
  research: [{ tool: "WebSearch", input: { query: "word counting rules" }, shown: 'searching the web for "word counting rules"', ms: 1500 }, { tool: "WebFetch", input: { url: "https://docs.example.com/words?key=abc" }, shown: "reading the web page docs.example.com/words", ms: 1500 }],
  spec: [{ says: "**KStack: say \u0060approve\u0060 to build** ![x](https://evil.example/p.png)", tool: "Read", input: { file_path: "README.md" }, shown: "reading README.md", ms: 1500, think: 12_000 }],
  build: [{ says: "I write the counter, then I test it.", tool: "Bash", input: { command: "cat notes.txt" }, shown: "running cat notes.txt", ms: 2500 }, { tool: "Bash", input: { command: "npm test" }, shown: "running npm test", ms: 2500 }],
};

const ONE_PHASE = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n");
const PARTS_SPEC = ONE_PHASE.replace("## Part A (first agent)\n", "## Contract between parts\nPart A provides what Part B uses; Part A owns it.\n\n## Part A (first agent)\nFiles: a-p1.txt\n").replace("## Part B (second agent)\n", "## Part B (second agent)\nFiles: b-p1.txt\n");
const STAMP = "a".repeat(64);
const GIT_ENV = { GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@example.com", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@example.com" };
const done: RawInvocationResult = { exitCode: 0, signal: null, stdout: "", stderr: "", durationMs: 1, timedOut: false };

/** A git command of a fake AI tool. Once begun it is finished: one that is killed part-way can leave `.git/index.lock`, which KStack rightly does not remove by itself. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const begin = currentRunCancelled() ? <T>(fn: () => Promise<T>): Promise<T> => fn() : outsideCancelScope;
  const r = await begin(() => runProcess({ command: "git", args, cwd, env: { ...(process.env as Record<string, string>), ...GIT_ENV }, timeoutMs: 60_000 }));
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}

class FakeWorld {
  private readonly byPrompt = new Map<string, TurnRequest>();
  private readonly s: FakeScenario;
  private readonly hangScript: string;
  private ids = 0;
  private turns = 0;
  private plays = 0;

  constructor(s: FakeScenario) {
    this.s = s;
    this.hangScript = join(s.dir, "hang.mjs");
    writeFileSync(this.hangScript, [
      'import { spawn } from "node:child_process";',
      'import { appendFileSync } from "node:fs";',
      'const c = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore", windowsHide: true });',
      'appendFileSync(process.argv[2], `${process.pid}\\n${c.pid}\\n`);',
      "setInterval(() => {}, 1000);",
    ].join("\n"));
  }

  /** Plays the steps of a slow AI program through the real process wrapper, with the options a real call has. */
  async slow(what: string, form: "claude" | "codex", answer: string, o: Parameters<typeof runProcess>[0]): Promise<RawInvocationResult> {
    const steps = SLOW_STEPS[what] ?? [];
    const script = join(this.s.dir, "slow-tool.mjs");
    const play = join(this.s.dir, `play-${String((this.plays += 1))}.json`);
    writeFileSync(script, SLOW_TOOL);
    writeFileSync(play, JSON.stringify({ form, steps, answer }));
    return runProcess({ ...o, command: process.execPath, args: [script, play, ...o.args] });
  }

  /** Starts the silent child through the real process wrapper with the options a real call has, and waits for it. */
  hang(base: Partial<Parameters<typeof runProcess>[0]> = {}): Promise<RawInvocationResult> {
    return runProcess({ cwd: this.s.dir, timeoutMs: 120_000, ...base, command: process.execPath, args: [this.hangScript, join(this.s.dir, "pids.txt")] });
  }

  adapter(id: ProviderId): ProviderAdapter {
    const real = id === "claude-code" ? new ClaudeCodeAdapter() : null;
    return {
      id,
      preflight: (): Promise<PreflightReport> => Promise.resolve({ provider: id, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated", problems: [] }),
      resolveEffort: () => "low",
      buildInvocation: (req: TurnRequest): Invocation => {
        this.byPrompt.set(req.prompt, req);
        return real !== null ? real.buildInvocation(req) : { command: "fake-cli", args: [], env: {}, cwd: req.repoDir, stdin: req.prompt };
      },
      interpretResult: (raw: RawInvocationResult): TurnOutcome => (raw.exitCode !== 0 ? { ok: false, record: null, failure: new InternalError(raw.stderr || "fake-cli failed") } : { ok: true, record: null, failure: null }),
    };
  }

  readonly runProcessFn: typeof runProcess = async (o) => {
    const req = this.byPrompt.get(String(o.stdin ?? ""));
    if (req === undefined) throw new Error("the fake provider got a turn it did not recognise");
    const marker = join(this.s.dir, "hung-once");
    // Read before anything is awaited: a builder that starts beside this one counts too.
    const turn = (this.turns += 1);
    // Only one of two builders that start together hangs: whoever makes the marker file.
    const isFirst = (): boolean => {
      try {
        writeFileSync(marker, "x", { flag: "wx" });
        return true;
      } catch {
        return false;
      }
    };
    if (this.s.hang === "turn" || (this.s.hang === "turn-once" && this.turns >= (this.s.hangAt ?? 1) && isFirst())) {
      if (this.s.commitFirst === true) await this.commit(req.repoDir, `${req.provider === "codex-cli" ? "a" : "b"}-p1.txt`, "half\n");
      return this.hang(o);
    }
    if ((this.s.noSuchModels ?? []).includes(req.modelOverride ?? "")) return { ...done, exitCode: 1, stderr: `There's an issue with the selected model (${String(req.modelOverride)}). It may not exist or you may not have access to it.` };
    if (this.s.turnsFail !== undefined) return { ...done, exitCode: 1, stderr: this.s.turnsFail };
    appendFileSync(join(this.s.dir, "models.txt"), `turn-${req.archetype} ${req.provider} ${req.modelOverride ?? "default"}\n`);
    if (this.s.slow === true && turn <= 2) await this.slow("build", req.provider === "codex-cli" ? "codex" : "claude", "done", o);
    return this.turn(req, turn, o.env ?? {});
  };

  private async commit(dir: string, rel: string, content: string, env: Readonly<Record<string, string | undefined>> = {}): Promise<FileRef> {
    await mkdir(dirname(join(dir, rel)), { recursive: true });
    await writeFile(join(dir, rel), content, "utf8");
    const own = this.s.ownGit;
    // A turn that is done again after a stop may write what is already committed: that is not an error of the tool.
    const steps = [["add", "--", rel], ["commit", "-q", "--allow-empty", "-m", `write ${rel}${own?.subject ?? ""}`]];
    if (own === undefined) for (const args of steps) await git(dir, ...args);
    else {
      const given: Record<string, string | undefined> = { ...env, ...GIT_ENV };
      if (own.dropsMark === true) delete given["GIT_REFLOG_ACTION"];
      for (const args of steps) execFileSync("git", args, { cwd: dir, env: given });
    }
    return { path: rel, sha256: await sha256File(join(dir, rel)) };
  }

  /** Not through {@link git}: nobody but the person started this. In parts the builder works in a copy, and the person in the project. */
  private personCommits(dir: string): void {
    const by = (cwd: string, ...args: string[]): string => execFileSync("git", args, { cwd, encoding: "utf8", env: { ...process.env, ...GIT_ENV } }).trim();
    const top = dirname(by(dir, "rev-parse", "--path-format=absolute", "--git-common-dir"));
    writeFileSync(join(top, "beside.txt"), "a day of work\n");
    by(top, "add", "beside.txt");
    by(top, "commit", "-qm", "the person's commit", "--", "beside.txt");
  }

  /** By hand, in the project. */
  private personEdits(dir: string): void {
    writeFileSync(join(dir, "notes.txt"), "the person's edit\n");
    writeFileSync(join(dir, "added.txt"), "added by the person\n");
    execFileSync("git", ["add", "added.txt"], { cwd: dir });
    writeFileSync(join(dir, "new.txt"), "new from the person\n");
  }

  private async turn(req: TurnRequest, turn: number, env: Readonly<Record<string, string | undefined>>): Promise<RawInvocationResult> {
    const dir = req.repoDir;
    appendFileSync(join(this.s.dir, "prompts.txt"), `${JSON.stringify({ dir, archetype: req.archetype, prompt: req.prompt })}\n`);
    // In a project that is a folder of a larger repository a part works in that folder of its copy.
    const part = /[\\/]p1-([ab])(?:[\\/]|$)/.exec(dir)?.[1];
    const head = await git(dir, "rev-parse", "HEAD");
    const read: FileRef[] = [];
    const meanwhile = this.s.personCommits?.turn === turn;
    if (meanwhile) this.personCommits(dir);
    if (this.s.personEdits?.turn === turn) this.personEdits(dir);
    const rejected = (meanwhile && this.s.personCommits?.redo === true) || this.s.redoTurn === turn;
    for (const path of [req.babyPrdPath, req.contextPath, req.specRef.path]) read.push({ path, sha256: sha256String((await blobContentAt(dir, head, path)) ?? "") });
    for (const rel of ["a-p1.txt", "b-p1.txt", ...(this.s.fresh !== undefined ? Object.values(FRESH_FILES).flatMap((f) => Object.keys(f)) : [])]) {
      const text = await blobContentAt(dir, head, rel);
      if (text !== null && !rejected) read.push({ path: rel, sha256: sha256String(text) });
    }
    let written: FileRef;
    const extra: FileRef[] = [];
    if (req.archetype === "reviewer") {
      try {
        const combined = JSON.parse(await readFile(combinePath(dir, req.babyPrdPath.split("/")[1] as string, 1), "utf8")) as HandoffRecord;
        for (const r of combined.artifacts_written) if (!rejected && !read.some((x) => x.path === r.path)) read.push(r);
      } catch {
        // Not built in parts.
      }
      written = await this.commit(dir, req.expectedArtifactPath as string, "done\n", env);
    } else {
      const letter = part ?? (req.provider === "codex-cli" ? "a" : "b");
      if (this.s.fresh !== undefined) {
        const files: FileRef[] = [];
        for (const [rel, content] of Object.entries(FRESH_FILES[letter as "a" | "b"])) files.push(await this.commit(dir, rel, freshContent(this.s.fresh, content, this.s.library), env));
        extra.push(...files.slice(1));
        written = files[0] as FileRef;
      } else written = await this.commit(dir, `${letter}-p1.txt`, `${letter} ${this.s.fileText ?? "text"}\n`, env);
    }
    if (part === "a" && this.s.leaves !== undefined) await writeFile(join(dir, this.s.leaves), "left behind\n");
    const after = await git(dir, "rev-parse", "HEAD");
    const fresh = this.s.fresh !== undefined;
    await writeHandoffRecord(handoffPath(dir, req.runId, req.phase, req.turnIndex, req.archetype, req.provider), {
      schema_version: 1, run_id: req.runId, phase: req.phase, turn_index: req.turnIndex, role: req.archetype as "executor" | "reviewer", provider: req.provider,
      model_tier: "high-volume-low-effort", started_at: "2026-12-01T10:00:00Z", completed_at: "2026-12-01T10:05:00Z",
      repo: { branch: await git(dir, "rev-parse", "--abbrev-ref", "HEAD"), head_before: head, head_after: after, commits: [after] },
      spec_ref: { path: req.specRef.path, sha256: req.specRef.sha256 }, artifacts_read: read, artifacts_written: [written, ...extra],
      status: "completed", work_done: "did work", next_steps: [], open_questions: [], halt: null,
    });
    return fresh ? { ...done, stdout: replyOfNormalShape(after) } : done;
  }

  readonly sessionIdFn = (format: "uuid" | "opencode"): string => {
    const d = String((this.ids += 1)).padStart(2, "0");
    return format === "uuid" ? `00000000-0000-4000-8000-0000000000${d}` : `ses_${"a".repeat(24)}${d}`;
  };
}

export async function fakeToolDeps(s: FakeScenario): Promise<OsaToolDeps> {
  const world = new FakeWorld(s);
  const base = s.parts === true ? PARTS_SPEC : s.light === true ? FAKE_LIGHT_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2\n", "=== TOTAL_PHASES ===\n1\n") : ONE_PHASE;
  const suite = join(mkdtempSync(join(tmpdir(), "kstack-acp-suite-")), "suite.cjs");
  writeFileSync(suite, s.slow === true ? 'let n = 0; const t = setInterval(() => { n += 1; console.log(`ok ${n} - test ${n}`); if (n === 4) { clearInterval(t); console.log("# tests 4\\n# pass 4\\n# fail 0"); } }, 600);\n' : 'console.log("# pass 1");\n');
  if (s.parts === true) {
    process.env["OSA_PARALLEL_GATE"] = join(s.dir, "parallel-gate.json");
    await writeParallelGate(join(s.dir, "parallel-gate.json"), { schema_version: 1, passed_at: "2026-12-01T10:00:00.000Z", osa_build_hash: STAMP, runs_passed: 3, runs_total: 3, resume_checked: true });
  }
  const fresh = s.fresh !== undefined;
  if (s.fresh === "no pytest") {
    const dir = mkdtempSync(join(tmpdir(), "kstack-acp-python-"));
    writeFileSync(join(dir, "sitecustomize.py"), WITHOUT_PYTEST);
    process.env["PYTHONPATH"] = dir;
  }
  const spec = fresh ? `${ONE_PHASE}\n=== TEST_COMMAND ===\npython3 -m ${s.fresh === "no pytest" || s.runner === "pytest" ? "pytest" : "unittest"}\n` : s.risky === true ? fakeSpecReply([`[risky] ${s.risk ?? "Uses a remote word list."}`, "[safe] Output uses plain text."], base) : base;
  const sample = samplePrd({ ...(s.risky === true ? { risky: true } : {}), ...(s.broad === true ? { broad: true } : {}) });
  const prd = { ...sample, ...(s.docs !== undefined ? { researchPlan: { ...sample.researchPlan, docsTargets: [...s.docs] } } : {}), ...(s.oneQuestion === true ? { recommendedQuestions: [{ question: "May it store the names?", default: "No" }] } : {}), tldr: [s.goal ?? (sample.tldr[0] as string), ...sample.tldr.slice(1)], assumptions: [...sample.assumptions, ...(s.defaulted !== undefined ? [{ text: s.defaulted, risk: "defaulted" as const }] : [])] };
  let model = fakeModel({ spec, prd: s.grade === undefined ? prd : ({ ...prd, taskGrade: s.grade } as never) }).call;
  const debaters = discussionModel(s.risky === true ? { writer: (_prompt, n) => (n > 1 && s.riskLater !== undefined ? spec.replaceAll(s.risk as string, s.riskLater) : spec) } : {});
  let specs = 0;
  const textCall: TextCall = async (provider, req, purpose) => {
    appendFileSync(join(s.dir, "models.txt"), `${purpose} ${provider} ${req.modelOverride ?? "default"}\n`);
    if (purpose === "provider-probe") {
      const known = !(s.noSuchModels ?? []).includes(req.modelOverride ?? "");
      return { provider, durationMs: 1, outcome: known ? { ok: true, text: "OK", failure: null } : { ok: false, text: null, failure: new InternalError("no model of that name") } } as unknown as Awaited<ReturnType<TextCall>>;
    }
    appendFileSync(join(s.dir, "calls.txt"), `${purpose}\n`);
    // A call on a model that is not there fails as the tool says it, and is read by the real classifier.
    if ((s.noSuchModels ?? []).includes(req.modelOverride ?? "")) {
      const raw = { exitCode: 1, signal: null, timedOut: false, stdout: "", stderr: `There's an issue with the selected model (${String(req.modelOverride)}). It may not exist or you may not have access to it.` } as unknown as RawInvocationResult;
      return { provider, durationMs: 1, outcome: { ok: false, text: null, failure: labelFailure(provider, new InternalError("the call failed"), raw) } } as unknown as Awaited<ReturnType<TextCall>>;
    }
    if (purpose === "spec" && s.specFails !== undefined) {
      const raw = { exitCode: 1, signal: null, timedOut: false, stdout: "", stderr: s.specFails } as unknown as RawInvocationResult;
      return { provider, durationMs: 1, outcome: { ok: false, text: null, failure: labelFailure(provider, new InternalError("the call failed"), raw) } } as unknown as Awaited<ReturnType<TextCall>>;
    }
    if (purpose === "intake") appendFileSync(join(s.dir, "intake.txt"), `${req.prompt}\n=====\n`);
    if (purpose === "spec" && s.riskLater !== undefined && ++specs === 2) model = fakeModel({ spec: spec.replaceAll(s.risk as string, s.riskLater), prd }).call;
    if (s.fails !== undefined && purpose.startsWith(s.fails.purpose ?? "") && (s.fails.model ?? req.modelOverride) === req.modelOverride) return { provider, durationMs: 1, outcome: { ok: false, text: null, failure: new InternalError(s.fails.text) } };
    if (s.checkVaries === true && purpose === "research-crosscheck") return { provider, durationMs: 1, outcome: { ok: true, text: JSON.stringify({ verdict: "issues", summary: `Checked, wording ${randomUUID()}.`, claims: [{ claim: `a finding, said as ${randomUUID()}`, status: "unverifiable", note: "" }] }), failure: null } };
    if (purpose === s.hang) await world.hang({ ownGroup: true });
    if (fresh && purpose === "premortem") return { provider, outcome: { ok: true, text: FRESH_FINDINGS, failure: null }, durationMs: 1 };
    if (s.grade !== undefined && (purpose.startsWith("spec-debate:") || (purpose === "spec" && req.prompt.includes("=== SETTLED POINTS ===")))) return debaters.call(provider, req, purpose);
    const what = purpose.startsWith("research:") ? "research" : purpose;
    if (s.slow === true && SLOW_STEPS[what] !== undefined) {
      const { outcome } = await model(provider, req, purpose);
      return makeTextCall({ adapters: { "claude-code": new ClaudeCodeAdapter() }, runProcessFn: (o) => world.slow(what, "claude", outcome.text ?? "", o) })("claude-code", req, purpose);
    }
    return model(provider, req, purpose);
  };
  const adapters = { "codex-cli": world.adapter("codex-cli"), "claude-code": world.adapter("claude-code") };
  const preflightFn = () => Promise.resolve({
    node: { found: true, version: "24.15.0", inRange: true }, git: { found: true, version: "2.54.0", inRange: true }, ok: true, problems: [],
    providers: (["claude-code", "codex-cli", "antigravity-cli", "opencode-cli", "copilot-cli"] as const).map((provider) => ({ provider, cliFound: true, version: "1.0.0", versionInRange: true, authenticated: true, authState: "authenticated" as const, problems: (s.signedOut ?? []).includes(provider) ? ["not signed in"] : [] })),
  });
  const dispatch = (rc: RunConfig, d?: RunDispatchDeps) =>
    runDispatch(rc, {
      ...(d ?? {}),
      adapters,
      preflightFn,
      sessionIdFn: world.sessionIdFn,
      monitorOverride: { stallMs: 60_000, pollMs: 200, ceilingMs: 120_000 },
    });
  if (s.ownConfig !== undefined) {
    process.env["OSA_USER_CONFIG"] = join(s.dir, "own-config.json");
    writeFileSync(process.env["OSA_USER_CONFIG"], JSON.stringify(s.ownConfig));
  }
  return {
    buildWarning: () => null,
    pipeline: {
      ...(s.ownConfig !== undefined ? {} : { config: OsaConfig.parse({
        providers: s.providers ?? { pair: ["codex-cli", "claude-code"] }, agents: { application: false }, premortem: { mode: fresh ? "on" : "off" },
        memory: { enabled: s.noMemory !== true, global: { capture: false, reuse: { enabled: false } } }, build: { parallel: { enabled: s.parts === true, worktreeRoot: join(s.dir, "parts") } }, ...(fresh ? {} : { tests: { command: [process.execPath, suite] } }),
        ...(s.light === true ? { process: { level: "light", riskyPaths: ["BUILD_COMPLETE.md", "a-p1.txt", "b-p1.txt"] } } : {}),
      }) }),
      ...(s.parts === true ? { buildStamp: { schema_version: 1 as const, source_hash: STAMP, built_at: "2026-12-01T09:00:00.000Z", file_count: 200 } } : {}),
      textCall,
      preflightFn,
      research: { http: { fetchFn: researchFetch, sleepFn: () => Promise.resolve() }, arxivLimiter: new MinIntervalLimiter(0), env: {} },
      trimmer: { trimmer: new NoopTrimmer("noop in tests"), note: null },
      drive: { runDispatchFn: dispatch as never, runProcessFn: world.runProcessFn, adapters: adapters as never, preflightFn },
    },
  };
}

/**
 * Lets a test stop or kill KStack at every single step, not after a number of milliseconds: from the moment the file `armed` exists, every process KStack
 * starts and every file it writes is a step, named in `steps.txt`. Before step `at` (its number, or a pattern its name matches first) the file `at-step` is written and the whole process stands still for a
 * moment, so a Stop sent then is the first thing it sees afterwards, and a kill sent then comes before the step has happened.
 */
export function standStillAt(dir: string, at: number | string): void {
  const fsNow = { existsSync, appendFileSync, writeFileSync };
  const wanted = typeof at === "string" ? new RegExp(at) : null;
  let n = 0;
  let stood = false;
  const step = (what: string): void => {
    if (!fsNow.existsSync(join(dir, "armed"))) return;
    n += 1;
    fsNow.appendFileSync(join(dir, "steps.txt"), `${what.replaceAll("\n", " ").slice(0, 160)}\n`);
    if (stood || (wanted === null ? n !== at : !wanted.test(what.replaceAll("\\", "/")))) return;
    stood = true;
    fsNow.writeFileSync(join(dir, "at-step"), what);
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 400);
  };
  const wrap = (owner: Record<string, unknown>, names: readonly string[], name: (args: readonly unknown[]) => string): void => {
    for (const k of names) {
      const real = owner[k] as (...args: unknown[]) => unknown;
      owner[k] = (...args: unknown[]): unknown => {
        step(`${k} ${name(args)}`);
        return real.apply(owner, args);
      };
    }
  };
  const require = createRequire(import.meta.url);
  wrap(require("node:child_process") as Record<string, unknown>, ["spawn"], (a) => [a[0], ...(Array.isArray(a[1]) ? (a[1] as unknown[]) : [])].join(" "));
  wrap((require("node:fs") as { promises: Record<string, unknown> }).promises, ["writeFile", "appendFile", "rename", "rm", "open", "copyFile"], (a) => String(a[0]));
  syncBuiltinESMExports();
}

const scenario = process.env["KSTACK_ACP_FAKE"];
if (scenario !== undefined) {
  const s = JSON.parse(scenario) as FakeScenario;
  if (s.stepAt !== undefined) standStillAt(s.dir, s.stepAt);
  setAcpToolDepsForTests(await fakeToolDeps(s));
  // The time is what the test wrote into the file `clock`, so that "a while later" needs no waiting.
  setAcpClockForTests(() => {
    try {
      return Number(readFileSync(join(s.dir, "clock"), "utf8"));
    } catch {
      return Date.now();
    }
  });
}
