// Question 1: commit hooks of ordinary projects, with the real husky, lefthook, simple-git-hooks and pre-commit.
// node commit-hooks.mjs <checkout> <folder with node_modules/.bin of the js tools> <path of a real pre-commit program>
// Makes one small project per case and lets KStack's own commit functions commit in it. The "linter" is a tiny program that lies only in the project.
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { dirname, join, resolve } from "node:path"; import { pathToFileURL } from "node:url";
const [co, js, pre] = process.argv.slice(2).map((p) => resolve(p));
const BASE = process.env.PATH; const NODE = dirname(process.execPath);
const sh = (cwd, cmd, PATH = BASE) => { const r = spawnSync("sh", ["-c", cmd], { cwd, env: { ...process.env, PATH }, encoding: "utf8" }); if (r.status !== 0) throw new Error(`${cmd}: ${r.stderr}${r.stdout}`); return r.stdout; };
const file = (p, text, x = false) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); if (x) chmodSync(p, 0o755); };
const BIN = "node_modules/.bin", VENV = ".venv/bin";
const jsBase = (d) => { cpSync(join(js, "node_modules"), join(d, "node_modules"), { recursive: true, verbatimSymlinks: true }); file(join(d, BIN, "ks-lint"), "#!/bin/sh\necho linted >> .git/linted\nexit 0\n", true); file(join(d, "package.json"), JSON.stringify({ name: "p", version: "1.0.0", scripts: { lint: "ks-lint" }, "lint-staged": { "*.md": "ks-lint" }, "simple-git-hooks": { "pre-commit": "npx lint-staged" } })); };
const husky = (hook) => (d) => { jsBase(d); sh(d, `./${BIN}/husky`); file(join(d, ".husky", "pre-commit"), hook, true); };
const lefthook = (run) => (d) => { jsBase(d); file(join(d, "lefthook.yml"), `pre-commit:\n  commands:\n    lint:\n      run: ${run}\n`); sh(d, `./${BIN}/lefthook install`); };
const venv = (d) => file(join(d, VENV, "ks-lint"), "#!/bin/sh\necho linted >> .git/linted\nexit 0\n", true);
const precommit = (d) => { venv(d); file(join(d, ".pre-commit-config.yaml"), "repos:\n  - repo: local\n    hooks:\n      - id: lint\n        name: lint\n        entry: ks-lint\n        language: system\n"); sh(d, `git add .pre-commit-config.yaml && '${pre}' install`); };
const cases = [
  ["husky 9, hook 'lint-staged'", husky("lint-staged\n"), BIN], ["husky 9, hook 'npx lint-staged'", husky("npx lint-staged\n"), BIN], ["husky 9, hook 'npm run lint'", husky("npm run lint\n"), BIN], ["husky 9, hook 'ks-lint'", husky("ks-lint\n"), BIN],
  ["lefthook from npm, run 'npx ks-lint'", lefthook("npx ks-lint"), BIN], ["lefthook from npm, run 'ks-lint'", lefthook("ks-lint"), BIN], ["lefthook from npm, run 'npm run lint'", lefthook("npm run lint"), BIN],
  ["simple-git-hooks, 'npx lint-staged'", (d) => { jsBase(d); sh(d, `./${BIN}/simple-git-hooks`); }, BIN],
  ["plain hook in .git/hooks, 'ks-lint' from node_modules/.bin", (d) => { jsBase(d); file(join(d, ".git/hooks/pre-commit"), "#!/bin/sh\nks-lint\n", true); }, BIN],
  ["plain hook, 'ks-lint' from the virtual environment", (d) => { venv(d); file(join(d, ".git/hooks/pre-commit"), "#!/bin/sh\nks-lint\n", true); }, VENV],
  ["pre-commit, 'language: system', tool in the virtual environment", precommit, VENV],
  ["pre-commit itself only in the virtual environment", (d) => { precommit(d); }, VENV],
];
const G = await import(pathToFileURL(join(co, "src/verify/git.ts")).href);
for (const [name, make, bin] of cases) {
  const out = [];
  for (const [how, on] of [["tool folder not on PATH", false], ["tool folder on PATH", true]]) {
    const d = mkdtempSync(join(tmpdir(), "ks-hook-")); sh(d, "git init -q && printf 'node_modules\\n.venv\\n.osa\\n' > .gitignore && git add . && git commit -qm start"); make(d);
    process.chdir(d); const PATH = on ? `${join(d, bin)}:${BASE}` : BASE; file(join(d, "a.md"), "x\n");
    const terminal = spawnSync("git", ["commit", "-qm", "by hand", "--allow-empty"], { cwd: d, env: { ...process.env, PATH }, encoding: "utf8" }).status === 0 ? "ok" : "fails";
    sh(d, "git add a.md"); process.env.PATH = PATH; const r = [];
    try { await G.commitPaths(d, "chore: a", ["a.md"]); r.push("ok"); } catch (e) { r.push(`FAILS (${String(e.message).split(": ").slice(1).join(": ").replaceAll(d, "<p>").replace(/\s+/g, " ").slice(0, 110)})`); }
    writeFileSync(join(d, "b.md"), "y\n");
    try { await G.stageAllAndCommit(d, "chore: b", [".osa"]); r.push("ok"); } catch { r.push("FAILS"); }
    process.env.PATH = BASE; process.chdir("/"); out.push(`${how}: person's own commit ${terminal}, KStack ${r.join(" / ")}`); rmSync(d, { recursive: true, force: true });
  }
  console.log(`${name}\n    ${out.join("\n    ")}`);
}
void execFileSync; void symlinkSync; void NODE;
