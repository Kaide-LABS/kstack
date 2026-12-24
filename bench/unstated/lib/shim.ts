// Stands in front of `claude` on the PATH of a run (see installShim). It passes the call on unchanged and keeps a record of it: the prompt, the reply,
// the reported token counts and the time. So the product runs exactly as it always does, and every call is measured at the same place in every arm.
//
// It is also the lock on spending: it starts the real program only when UNSTATED_ALLOW_REAL is "yes" (set by --confirm-spend and nothing else), and only
// for the one model the test is about. Everything else goes to the fake provider or is refused.
import { spawn } from "node:child_process";
import { copyFileSync, existsSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { classifyPrompt, REVIEW_KINDS } from "./calls.ts";
import type { CallRecord } from "./calls.ts";
import { fakeClaude } from "./fake.ts";

const args = process.argv.slice(2);
const env = process.env;
const refuse = (why: string): never => {
  process.stderr.write(`unstated test: ${why}\n`);
  process.exit(97);
};

const real = env["UNSTATED_ALLOW_REAL"] === "yes" && env["NODE_TEST_CONTEXT"] === undefined;
const target = env["UNSTATED_CLAUDE"] ?? "";
if (args.includes("--version") && !real) {
  process.stdout.write("0.0.0 (fake)\n");
  process.exit(0);
}
if (real && target === "") refuse("the path of the real claude program is not set");

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

if (!args.includes("-p")) {
  // Not a model call (a version or sign-in check).
  if (!real) process.exit(0);
  const child = spawn(target, args, { stdio: "inherit" });
  child.on("exit", (code) => process.exit(code ?? 1));
} else {
  const dir = env["UNSTATED_CALLS"] ?? refuse("no folder for the call records is set");
  const model = args[args.indexOf("--model") + 1];
  if (!args.includes("--model") || model !== env["UNSTATED_MODEL"]) refuse(`a call asked for the model ${args.includes("--model") ? String(model) : "(none named)"}, but this run is for ${String(env["UNSTATED_MODEL"])}; nothing was started`);
  const prompt = await readStdin();
  const kind = classifyPrompt(prompt);
  const startedAt = Date.now();
  // The draft as it was before the shared review agents touched it: kept for later questions, not graded.
  const specs = join(process.cwd(), "runs");
  if (REVIEW_KINDS.has(kind) && !existsSync(join(dir, "before-review.md")) && existsSync(specs)) {
    for (const id of readdirSync(specs)) {
      const spec = join(specs, id, "spec", "PHASE_1_SPEC.md");
      // An older run of the starting repository may have a spec too; only the run under test is named in UNSTATED_RUN_ID.
      if (id === env["UNSTATED_RUN_ID"] && existsSync(spec)) copyFileSync(spec, join(dir, "before-review.md"));
    }
  }
  const finish = (exitCode: number | null, signal: string | null, stdout: string, stderr: string): void => {
    const seq = `${String(startedAt)}${String(process.pid).padStart(8, "0")}`;
    const rec: CallRecord = { seq, kind, args, cwd: process.cwd(), startedAt, ms: Date.now() - startedAt, exitCode, signal, prompt, stdout, stderr };
    const file = join(dir, `${seq}-${kind}.json`);
    writeFileSync(`${file}.tmp`, JSON.stringify(rec, null, 1));
    renameSync(`${file}.tmp`, file);
    process.stderr.write(stderr);
    process.stdout.write(stdout, () => process.exit(exitCode ?? 1));
  };
  if (!real) {
    const r = fakeClaude(prompt, env["UNSTATED_FAKE"] ?? "{}", dir);
    finish(r.exitCode, null, r.stdout, r.stderr);
  } else {
    // The program under test learns nothing about the test: none of this folder's settings are passed on, and its own path is not on the PATH.
    const clean = Object.fromEntries(Object.entries(env).filter(([k]) => !k.startsWith("UNSTATED_")));
    clean["PATH"] = (env["PATH"] ?? "").split(":").filter((p) => p !== env["UNSTATED_BIN"]).join(":");
    const child = spawn(target, args, { env: clean, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let stopped: string | null = null;
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.stdin.on("error", () => undefined);
    child.stdin.end(prompt);
    // The product stops a call that takes too long with SIGTERM. Pass it on, so that no model call is left running and paid for.
    for (const sig of ["SIGTERM", "SIGINT", "SIGHUP"] as const) {
      process.on(sig, () => {
        stopped = sig;
        child.kill(sig);
      });
    }
    child.on("error", (e) => finish(127, null, "", `${e.message}\n`));
    child.on("close", (code, signal) => finish(code, stopped ?? signal, Buffer.concat(out).toString("utf8"), Buffer.concat(err).toString("utf8")));
  }
}
