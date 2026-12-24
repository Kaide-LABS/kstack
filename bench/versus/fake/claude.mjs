#!/usr/bin/env node
// A pretend `claude`: no model, no network. It understands just enough of each prompt to give a usable answer, and "builds" by copying a prepared
// solution into the folder it is started in. It answers plain Claude Code's prompts and those of the real KStack program, so the whole path of the
// test (runner, wrapper, KStack itself, grading, report) can be run for nothing. CLW_FAKE names a JSON file that says what it should do:
//   { solutions: [dir, ...], behaviour: "ok"|"crash"|"hang"|"limit"|"peek"|"soft-error", tokens: {input, output, cache_write, cache_read}, cost: usd, peek: text }
// The first building session copies solutions[0], a later one the next, and the last one is used from then on.
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
if (args[0] === "--version") {
  console.log("2.1.358 (Claude Code)");
  process.exit(0);
}
if (args[0] === "auth") {
  console.log(JSON.stringify({ loggedIn: true, authMethod: "fake" }));
  process.exit(0);
}
const valueOf = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : undefined);
const plan = JSON.parse(readFileSync(process.env.CLW_FAKE, "utf8"));
const prompt = readFileSync(0, "utf8");
const cwd = process.cwd();
const session = valueOf("--session-id") ?? valueOf("--resume") ?? randomUUID();
const git = (...a) => execFileSync("git", ["-c", "user.name=agent", "-c", "user.email=agent@example.invalid", ...a], { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const sha = (text) => createHash("sha256").update(text).digest("hex");
const usage = { input_tokens: plan.tokens.input, output_tokens: plan.tokens.output, cache_creation_input_tokens: plan.tokens.cache_write, cache_read_input_tokens: plan.tokens.cache_read };

function transcript(text) {
  const dir = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude"), "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
  mkdirSync(dir, { recursive: true });
  const line = { type: "assistant", timestamp: new Date().toISOString(), sessionId: session, message: { id: `msg_${randomUUID()}`, role: "assistant", model: valueOf("--model"), content: [{ type: "text", text }], usage } };
  // Twice, as the real program does for one answer with two blocks.
  appendFileSync(join(dir, `${session}.jsonl`), `${JSON.stringify(line)}\n${JSON.stringify(line)}\n`);
}
function answer(result, extra = {}) {
  console.log(JSON.stringify({ type: "result", subtype: "success", is_error: false, result, session_id: session, total_cost_usd: plan.cost, usage, modelUsage: { [valueOf("--model") ?? "default"]: { inputTokens: usage.input_tokens, outputTokens: usage.output_tokens, cacheReadInputTokens: usage.cache_read_input_tokens, cacheCreationInputTokens: usage.cache_creation_input_tokens, costUSD: plan.cost } }, ...extra }));
}
/** Copies the next prepared solution. The count is kept beside the plan because each session is its own process. */
function build() {
  const counter = `${process.env.CLW_FAKE}.count`;
  const n = existsSync(counter) ? Number(readFileSync(counter, "utf8")) : 0;
  writeFileSync(counter, String(n + 1));
  const from = plan.solutions[Math.min(n, plan.solutions.length - 1)];
  if (from === undefined) return;
  // A builder of one part may touch only the files the spec gives that part.
  const own = /You may create or change ONLY these files, or files inside these folders: (.+?)\. Do not touch/.exec(prompt)?.[1].split(", ");
  if (own === undefined) return cpSync(from, cwd, { recursive: true });
  for (const f of own) {
    if (existsSync(join(from, f))) cpSync(join(from, f), join(cwd, f), { recursive: true });
    if (f.endsWith(".md")) appendFileSync(join(cwd, f), "\nHow to use it is described here.\n");
  }
}

transcript(plan.behaviour === "peek" ? plan.peek : "working");
const building = /For this turn it is "executor"/.test(prompt);
const reviewing = /For this turn it is "reviewer"/.test(prompt);
const kstack = /OSA|Harnessify|pre-mortem agent|=== [A-Z]/.test(prompt) || prompt.startsWith("Reply with exactly");
const acting = building || !kstack;
if (acting && plan.behaviour === "crash") {
  console.error("fake claude: crashed");
  process.exit(1);
}
if (acting && plan.behaviour === "hang") {
  setInterval(() => undefined, 1000);
} else if (acting && plan.behaviour === "limit") {
  answer("You've hit your weekly limit · resets Dec 28, 9am", { is_error: true });
  process.exit(1);
} else if (building || reviewing) turn();
else if (!kstack) {
  build();
  answer("Done.", { is_error: plan.behaviour === "soft-error" });
} else answer(text());

/** A builder or reviewer turn of KStack: do the work, commit it, and write the hand-over record the prompt asks for. */
function turn() {
  const handoff = /the exact path "([^"]+\/handoff\/[^"]+\.json)"/.exec(prompt)[1];
  const [, runId, phase, index, provider] = /\/runs\/([^/]+)\/handoff\/(\d+)\/(\d+)-(?:executor|reviewer)-([a-z-]+)\.json$/.exec(handoff);
  const before = git("rev-parse", "HEAD");
  if (building) build();
  const expected = /exact repo-relative path "([^"]+)"/.exec(prompt)?.[1];
  if (reviewing && expected !== undefined) {
    mkdirSync(dirname(join(cwd, expected)), { recursive: true });
    writeFileSync(join(cwd, expected), `# Build complete\n\nEverything in the spec is done and was checked.\n\n${specPaths().join("\n")}\n`);
  }
  git("add", "-A", "--", ".", ":!.osa");
  // A second builder that finds everything done still has to commit something.
  git("commit", "-q", "--allow-empty", "-m", reviewing ? "docs: record the review" : `feat: build turn ${index}`);
  const after = git("rev-parse", "HEAD");
  const changed = git("diff", "--name-only", "--diff-filter=AM", before, after).split("\n").filter((f) => f !== "");
  const now = new Date().toISOString();
  const atStart = (path) => { try { return sha(execFileSync("git", ["show", `${before}:${path}`], { cwd, stdio: ["ignore", "pipe", "ignore"] })); } catch { return null; } };
  const readFiles = [...new Set([...prompt.matchAll(/[A-Za-z0-9_./-]+\.(?:md|js|mjs|json|py|toml)\b/g)].map((m) => m[0]))].filter((p) => !p.startsWith("/")).map((path) => ({ path, sha256: atStart(path) })).filter((r) => r.sha256 !== null);
  const earlier = git("log", "--name-only", "--format=", "-n", "3", before).split("\n").filter((f) => f !== "").map((path) => ({ path, sha256: atStart(path) })).filter((r) => r.sha256 !== null);
  const record = {
    schema_version: 1, run_id: runId, phase: Number(phase), turn_index: Number(index), role: reviewing ? "reviewer" : "executor", provider, model_tier: reviewing ? "verification-grade" : "high-volume-low-effort",
    started_at: now, completed_at: now, repo: { branch: git("rev-parse", "--abbrev-ref", "HEAD"), head_before: before, head_after: after, commits: [after] },
    spec_ref: readFiles.find((r) => /SPEC/.test(r.path)) ?? { path: "SPEC.md", sha256: "0".repeat(64) },
    artifacts_read: [...new Map([...readFiles, ...earlier].map((r) => [r.path, r])).values()],
    artifacts_written: changed.map((path) => ({ path, sha256: sha(readFileSync(join(cwd, path))) })),
    status: "completed", work_done: "Built and tested what the spec asks for.", next_steps: [], open_questions: [], halt: null,
  };
  mkdirSync(dirname(handoff), { recursive: true });
  writeFileSync(handoff, JSON.stringify(record, null, 2));
  answer("The turn is finished.");
}
function specPaths() {
  return [...new Set([...prompt.matchAll(/[A-Za-z0-9_./-]+SPEC\.md/g)].map((m) => m[0]))];
}

/** Answers to KStack's text calls. */
function text() {
  if (prompt.startsWith("Reply with exactly")) return "OK";
  if (prompt.includes("Turn it into a TL;DR and a baby PRD")) {
    return JSON.stringify({
      tldr: ["The tool that was asked for.", "It runs from the command line.", "The tests show that it works."], problem: "The person needs this tool.", users: "The person who asked.",
      inScope: ["Everything in the request"], outOfScope: ["Anything else"], acceptanceCriteria: ["The tool does what the request says.", "The tests pass."], constraints: ["As stated in the request"],
      scope: "narrow", recommendedQuestions: [], researchPlan: { topic: "None", timeRange: "last year", items: [{ slug: "node-cli", title: "Node CLI", question: "How does a Node CLI exit?", modules: ["general-web"] }], docsTargets: ["Node.js"], academicQueries: [], priorArtQueries: [] },
      assumptions: [{ text: "Names are compared exactly.", risk: "risky", riskyArea: false }], processAssessment: { level: plan.light === true ? "light" : "full", why: "Test.", reasons: [], declaredPaths: [] },
    });
  }
  const decision = "=== ARCHITECTURE_DECISION ===\nChosen: planned\nWhy: It is the simplest that meets the criteria.";
  if (prompt.includes("You are the final writer")) return `${spec()}\n${decision}`;
  if (prompt.includes("=== ARCHITECTURE_DECISION ===")) return decision;
  if (prompt.includes("=== PHASE_1_SPEC.MD ===")) return spec();
  if (prompt.includes('"alternatives"')) return JSON.stringify({ alternatives: [{ name: "Streaming", summary: "Read line by line.", howItDiffers: "Does not hold the file.", pros: ["less memory"], cons: ["more code"], betterWhen: "files are huge" }], leaning: "keep-planned", note: "" });
  if (prompt.includes('"consequences"')) return JSON.stringify({ consequences: [{ area: "maintenance", consequence: "Tests need sample files.", material: false, action: "note", text: "Samples are made in a temporary folder." }] });
  if (prompt.includes("pre-mortem agent")) return JSON.stringify({ hypotheses: [{ claim: "An empty file crashes the tool", severity: "low", status: "refuted", location: null, evidence: { command: "node --version", output: "v22" }, regression_test: null }], rechecks: [] });
  if (prompt.includes('"evidence"') && prompt.includes('"criteria"')) return JSON.stringify({ criteria: [...prompt.matchAll(/^- ((?:AC|S|R)\d+):/gm)].map((m) => ({ id: m[1], status: plan.unmet === true ? "unmet" : "met", summary: "Checked.", evidence: [{ command: "node --test", exit_code: 0, output_excerpt: "pass 5" }] })), notes: "" });
  if (prompt.includes('"key_findings"')) return JSON.stringify({ summary: "Findings.", key_findings: ["a finding"], recommendations: ["a recommendation"], as_of: "2026-12-01", sources: [{ title: "Node docs", url: "https://nodejs.org/api/cli.html", type: "official-docs", quote: "q" }], uncertain: [], current_version: "22", api_surface: ["process.exitCode"], pitfalls: ["none"] });
  if (prompt.includes('"verdict"')) return JSON.stringify({ verdict: "pass", summary: "Fine.", claims: [{ claim: "a finding", status: "supported", note: "" }] });
  return "- The tool was built as asked.\n- The tests pass.";
}

function spec() {
  const files = plan.parts ?? [["split.js"], ["README.md"]];
  const swarm = prompt.includes("## Contract between parts");
  const part = (l, i) => `## Part ${l} (${i === 0 ? "first" : "second"} agent)\n${swarm ? `Files: ${files[i].join(", ")}\n` : ""}Build ${files[i].join(" and ")}, with tests.\n`;
  return ["=== TOTAL_PHASES ===", "1", "=== SPEC_ASSUMPTIONS ===", "- [safe] Output is plain text.", "=== CONTEXT.MD ===", "# Context", "A small Node tool.", "", "## Acceptance-criteria mapping", "| Criterion | Phase |", "|---|---|", "| AC1 | 1 |", "| AC2 | 1 |", "=== PHASE_1_SPEC.MD ===", "# Phase 1", "Build the tool.", "",
    ...(swarm ? ["## Contract between parts", "Part A owns the program; Part B only describes it.", ""] : []), part("A", 0), part("B", 1), "## Acceptance-criteria mapping", "- AC1: the tool works (Part A test)", "- AC2: the tests pass (Part B test)", "", "## Documentation sources", "- https://nodejs.org/api/cli.html"].join("\n");
}
