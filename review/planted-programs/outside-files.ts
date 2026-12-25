// Question 3: a person has unsaved-to-Git work in another folder of the larger repository, and builds a project in a subfolder.
// ROOT=<checkout> node outside-files.ts [subfolder]. Fake AI tools, real Git, whole runs. RETRY=1: the first reviewer turn does not name a
// file it had to read, so KStack resets the repository and repeats the turn; EDIT=1: the person saves files while that turn runs. TOP=1: the project is the whole repository.
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD, FakeWorld, Meter, PLAN, RUN, SPEC, config, git, model, opts, processes, runOsaCommand, tempGitRepo, gate } from "./kit.ts";

const sub = process.argv[2] ?? "packages/mein prøjekt";
const top: string = await tempGitRepo();
const repo = process.env["TOP"] === "1" ? top : join(top, sub);
mkdirSync(join(top, "other"), { recursive: true });
mkdirSync(repo, { recursive: true });
writeFileSync(join(repo, "app.md"), "app\n");
writeFileSync(join(top, "other", "thesis.txt"), "committed text\n");
writeFileSync(join(top, "other", "staged.txt"), "committed text\n");
git(top, "add", "-A"); git(top, "commit", "-qm", "start");
const start = git(top, "rev-parse", "HEAD");
writeFileSync(join(top, "other", "thesis.txt"), "a day of unsaved work\n");
writeFileSync(join(top, "other", "staged.txt"), "staged work\n"); git(top, "add", "other/staged.txt");
writeFileSync(join(top, "other", "private-notes.txt"), "never added to git\n");

const w = new FakeWorld(repo, RUN);
const m = new Meter();
const d = w.deps(config(null, { premortem: "off" }), "", { textCall: model(m), gateIo: gate(), drive: { runDispatchFn: w.dispatchFn, runProcessFn: processes(w, m, () => 100) } });
if (process.env["RETRY"] === "1") {
  let done = false;
  const inner = d.drive.runProcessFn;
  d.drive.runProcessFn = async (o: any) => {
    const req = w.log.at(-1);
    if (done || req.archetype !== "reviewer") return inner(o);
    done = true;
    const good = w.lastWritten.get(req.phase); // the reviewer does not say that it read what the builder wrote
    w.lastWritten.delete(req.phase);
    if (process.env["EDIT"] === "1") {
      writeFileSync(join(top, "other", "thesis.txt"), "an hour of new work, saved while KStack builds\n");
      writeFileSync(join(top, "other", "new.txt"), "a new file, saved while KStack builds\n");
    }
    const r = await inner(o);
    w.lastWritten.set(req.phase, good);
    return r;
  };
}
let ok: unknown = "", text = "", warnings: string[] = [];
for (const step of [PLAN, SPEC, BUILD]) {
  try { const r = await runOsaCommand(opts(repo, step), d); ok = r.ok; text = r.problems.join(" "); warnings = [...r.warnings]; if (!r.ok && step === BUILD) break; }
  catch (e: any) { ok = "threw"; text = e.message; break; }
}
console.log(`build: ${String(ok)} ${text.slice(0, 300)}`);
const committed = git(top, "-c", "core.quotepath=false", "log", "--name-only", "--format=", `${start}..HEAD`).split("\n").filter((l: string) => l.startsWith("other/"));
console.log(`outside files in KStack's commits: ${[...new Set(committed)].join(", ") || "none"}`);
for (const f of ["thesis.txt", "staged.txt", "private-notes.txt", "new.txt"]) console.log(`  other/${f}: ${existsSync(join(top, "other", f)) ? JSON.stringify(readFileSync(join(top, "other", f), "utf8")) : "GONE"}`);
console.log(`warnings that name them: ${warnings.filter((x) => /other\/|thesis|outside/.test(x)).join(" | ").slice(0, 300) || "none"}`);
for (const c of [`turns: ${w.log.map((t: any) => t.archetype).join(", ")}`, ...git(top, "log", "--format=%h %s", `${start}..HEAD`).split("\n")]) if (/capture|^turns/.test(c)) console.log(`  ${c}`);
rmSync(top, { recursive: true, force: true });
process.exit(0);
