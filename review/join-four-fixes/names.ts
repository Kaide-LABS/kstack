// The git primitives on odd folder names, at the top and in a subfolder, also through a link and in a linked worktree: what lies beside must never move.
import { execFileSync as x } from "node:child_process"; import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, symlinkSync, existsSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const G = await import(root + "/src/verify/git.ts"); const { afterApproval } = await import(root + "/src/util/exec.ts");
const { combineParts } = await import(root + "/src/dispatch/parts-combine.ts"); const { commitCombine } = await import(root + "/src/dispatch/combine-record.ts");
const { takeResumeSnapshot, restoreResumeSnapshot } = await import(root + "/src/dispatch/resume-snapshot.ts");
const names = ["app[1]*c", " lead", "trail ", "-dash", "#hash", ":(top)", "a\\b", "q\"uote'", "$HOME", "ü/数 x", "new\nline", ".osa", "x/.osa/y", "!bang", "node_modules", "a?b", ".os[a]", "sub/.git-like"];
let bad = 0;
for (const mode of ["plain", "link", "worktree"]) for (const name of names) {
  const g = (cwd: string, ...a: string[]) => x("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  let top = mkdtempSync(join(tmpdir(), "nm-")); g(top, "init", "-q"); mkdirSync(join(top, name), { recursive: true }); writeFileSync(join(top, name, "p.txt"), "p\n"); writeFileSync(join(top, "beside.txt"), "b\n"); writeFileSync(join(top, "staged.txt"), "s\n");
  g(top, "add", "-Af"); g(top, "commit", "-qm", "start");
  if (mode === "worktree") { const w = mkdtempSync(join(tmpdir(), "wt-")) + "/w"; g(top, "worktree", "add", "-q", "-b", "wt", w); top = w; }
  const real = join(top, name); let dir = real; if (mode === "link") { dir = join(mkdtempSync(join(tmpdir(), "lk-")), "l"); symlinkSync(real, dir); }
  const start = g(top, "rev-parse", "HEAD").trim();
  writeFileSync(join(top, "beside.txt"), "mine\n"); writeFileSync(join(top, "staged.txt"), "mine staged\n"); g(top, "add", "staged.txt"); writeFileSync(join(top, "staged.txt"), "then more\n"); writeFileSync(join(top, "never.txt"), "never\n");
  const look = () => JSON.stringify([g(top, "ls-files", "-s", "beside.txt", "staged.txt", "never.txt"), ...["beside.txt", "staged.txt", "never.txt"].map((f) => readFileSync(join(top, f), "utf8"))]);
  const before = look(); const say = (w: string) => { bad++; console.log(`FAULT ${mode} ${JSON.stringify(name)}: ${w}`); };
  try {
    await afterApproval(async () => {
      writeFileSync(join(real, "new.txt"), "n\n"); writeFileSync(join(real, "p.txt"), "p2\n");
      const u = (await G.uncommittedPaths(dir, [".osa"])).map((p: { path: string }) => p.path).sort().join(); if (u !== "new.txt,p.txt") say("uncommitted " + u);
      const snap = await takeResumeSnapshot(dir, "run", 0);
      await G.stageAllAndCommit(dir, "turn", [".osa"]);
      const c = [...await G.changedPathsNoRenames(dir, start, "HEAD")].sort().join(); if (c !== "new.txt,p.txt") say("committed " + c);
      if (look() !== before) say("beside changed by commit");
      await G.resetHard(dir, start); if (readFileSync(join(real, "p.txt"), "utf8") !== "p\n") say("reset did not restore"); if (look() !== before) say("beside changed by reset");
      if (snap) { await restoreResumeSnapshot(dir, snap); if (readFileSync(join(real, "p.txt"), "utf8") !== "p2\n") say("snapshot lost"); g(real, "checkout", "--", "p.txt"); }
      if (existsSync(join(real, "new.txt"))) x("rm", ["--", join(real, "new.txt")]);
      const parts = ["A", "B"].map((letter) => { const wt = mkdtempSync(join(tmpdir(), "pt-")) + "/w"; g(top, "worktree", "add", "-q", "-b", "part" + letter + Math.random().toString(36).slice(2, 7), wt, start); const w = join(wt, name); writeFileSync(join(w, letter + ".txt"), letter); g(w, "add", "-f", "--", letter + ".txt"); g(w, "commit", "-qm", letter); return { letter, branch: g(w, "rev-parse", "--abbrev-ref", "HEAD").trim(), worktreePath: w, declaredFiles: [letter + ".txt"] }; });
      const r = await combineParts({ repoDir: dir, baseSha: start, parts }); if (!r.ok) say("combine " + r.reason);
      else { const m = await commitCombine({ repoDir: dir, phase: 1, parts: ["A", "B"], mergedFiles: ["A.txt", "B.txt"] }); if (!m.ok) say("commit " + m.reason); if (look() !== before) say("beside changed by merge"); }
    });
  } catch (e) { say("threw " + String((e as Error).message).slice(0, 260)); }
}
console.log("names x modes:", names.length * 3, "faults:", bad);
