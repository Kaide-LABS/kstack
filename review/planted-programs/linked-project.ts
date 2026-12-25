// Question 3: the project's folder is opened through a link (a short name for a deep folder of a larger repository).
// ROOT=<checkout> node linked-project.ts. Every file made here is in one temporary folder.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, git, tempGitRepo } from "./kit.ts";
const load = (p: string): Promise<any> => import(pathToFileURL(join(ROOT, "src", p)).href);
const snap = await load("dispatch/resume-snapshot.ts");
const { createSandbox } = await load("agents/application.ts");
const { changedPaths, resetHard, revParse } = await load("verify/git.ts");
const top: string = realpathSync(await tempGitRepo());
const real = join(top, "packages", "app"); mkdirSync(real, { recursive: true });
writeFileSync(join(real, "a.txt"), "a\n"); git(top, "add", "-A"); git(top, "commit", "-qm", "start");
const start = git(top, "rev-parse", "HEAD");
const base = realpathSync(mkdtempSync(join(tmpdir(), "ks-link-")));
// links live two folders deep, so that "../.." from the link is `base`, where the person has files with the same names as the repository
mkdirSync(join(base, "links", "short"), { recursive: true });
const link = join(base, "links", "short", "app"); symlinkSync(real, link, "junction");
const say = async (n: string, f: () => Promise<unknown>) => { try { console.log(`${n}: ${JSON.stringify(await f())}`); } catch (e: any) { console.log(`${n}: FAILED ${String(e.message).split("\n")[0].replaceAll(base, "<other folder>").replaceAll(top, "<repository>").slice(0, 260)}`); } };
for (const [how, dir] of [["opened directly", real], ["opened through a link", link]] as const) {
  console.log(`-- ${how}`);
  await say("copy for the application check", async () => { const b = await createSandbox(dir); const r = existsSync(join(b.dir, "a.txt")); await b.cleanup(); return r ? "holds the project" : "does not hold the project"; });
  writeFileSync(join(real, "a.txt"), "the cut-off turn's work\n");
  // a file of the person in the folder that "../.." of the link means
  mkdirSync(join(base, "links", "packages", "app"), { recursive: true });
  const bystander = join(base, "links", "packages", "app", "a.txt"); writeFileSync(bystander, "the person's own file, not in any repository\n");
  await say("keep, reset, put back", async () => {
    const s = await snap.takeResumeSnapshot(dir, "run", 0);
    await resetHard(dir, start);
    // the retry reset the project; meanwhile the person saves the other file
    writeFileSync(bystander, "the person's own file, saved again\n");
    await snap.restoreResumeSnapshot(dir, s);
    return "done";
  });
  console.log(`   the cut-off turn's work: ${readFileSync(join(real, "a.txt"), "utf8").trim()}`);
  console.log(`   the person's other file: ${existsSync(bystander) ? readFileSync(bystander, "utf8").trim() : "GONE"}`);
  git(top, "checkout", "-q", "--", "."); rmSync(join(real, ".osa"), { recursive: true, force: true });
}
rmSync(base, { recursive: true, force: true }); rmSync(top, { recursive: true, force: true });
process.exit(0);
