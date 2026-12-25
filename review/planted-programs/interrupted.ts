// Question 3: a build stopped in the middle of a turn and carried on, at the top of a repository and in a subfolder. ROOT=<checkout> node interrupted.ts
// A builder commits, leaves an unsaved file, and is stopped by the watchdog; the next session carries on. Also with a submodule and a link in the project.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD, FakeWorld, Meter, PLAN, RESUME, RUN, SPEC, config, git, model, opts, processes, runOsaCommand, tempGitRepo, gate } from "./kit.ts";
const one = async (label: string, sub: string, more: (top: string, repo: string) => void = () => undefined): Promise<void> => {
  const top: string = await tempGitRepo(), repo = join(top, sub); mkdirSync(join(top, "other"), { recursive: true }); mkdirSync(repo, { recursive: true });
  writeFileSync(join(top, "other", "f.txt"), "outside\n"); writeFileSync(join(repo, "app ä.md"), "app\n"); more(top, repo);
  git(top, "add", "-A"); git(top, "commit", "-qm", "start"); const start = git(top, "rev-parse", "HEAD");
  const w = new FakeWorld(repo, RUN), m = new Meter(); w.hangClaudeTurns = 4;
  const d = w.deps(config(null, { premortem: "off" }), "", { textCall: model(m), gateIo: gate(), drive: { runDispatchFn: w.dispatchFn, runProcessFn: processes(w, m, () => 100, () => { if (w.hangClaudeTurns > 0) writeFileSync(join(repo, "unsaved ü.txt"), "left by the stopped turn\n"); }) } });
  const seen: string[] = [];
  for (const [n, o] of [["plan", PLAN], ["spec", SPEC], ["build", BUILD], ["carried on", RESUME], ["carried on again", RESUME]] as const) {
    if (n.startsWith("carried")) w.hangClaudeTurns = 0;
    try { const r = await runOsaCommand(opts(repo, o), d); seen.push(`${n} ok=${String(r.ok)}${r.ok ? "" : ` (${String(r.problems[0]).slice(0, 90)})`}`); if (r.ok && n.startsWith("carried")) break; } catch (e: any) { seen.push(`${n} refused: ${String(e.message).replaceAll(top, "<repo>").slice(0, 260)}`); break; }
  }
  const files = git(top, "-c", "core.quotepath=false", "diff", "--name-only", start, "HEAD").split("\n").filter((f: string) => !f.includes("runs/"));
  console.log(`${label}: ${seen.join("; ")}\n   committed: ${files.join(", ")}\n   outside file: ${readFileSync(join(top, "other", "f.txt"), "utf8").trim()}; left over: ${git(top, "-c", "core.quotepath=false", "status", "--porcelain").replaceAll("\n", ", ") || "nothing"}`);
  rmSync(top, { recursive: true, force: true });
};
const cases: (() => Promise<void>)[] = [
  () => one("top of the repository", "."),
  () => one("subfolder", "packages/mein prøjekt 数"),
  () => one("subfolder with a submodule beside it", "packages/app", (top) => { const lib = join(top, ".git", "lib"); execFileSync("git", ["init", "-q", lib]); git(lib, "-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "l"); git(top, "-c", "protocol.file.allow=always", "submodule", "--quiet", "add", lib, "vendor/lib"); }),
  () => one("subfolder with a link to a file outside", "packages/app", (top, repo) => symlinkSync(join("..", "..", "other", "f.txt"), join(repo, "link.txt"))),
];
await (cases[Number(process.env["CASE"] ?? 0)] as () => Promise<void>)(); void existsSync; process.exit(0);
