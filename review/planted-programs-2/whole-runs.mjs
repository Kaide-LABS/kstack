// Whole KStack runs (fake AI tools, real git) in ordinary settings. ROOT=<throwaway checkout> node whole-runs.mjs
import { execFileSync, spawnSync } from "node:child_process"; import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { delimiter, join } from "node:path";
const run = (name, { rel = ".", link = false, kind = "single", venvHook = false, venvOn = true, format = false, steps = ["plan", "spec", "build"] }) => {
  const base = mkdtempSync(join(tmpdir(), "ks-whole-")), top = join(base, "top"), real = join(top, rel), home = join(base, "home"); mkdirSync(real, { recursive: true }); mkdirSync(home);
  const git = (...a) => execFileSync("git", a, { cwd: top, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  git("init", "-q"); git("config", "user.name", "t"); git("config", "user.email", "t@example.invalid"); writeFileSync(join(top, ".gitignore"), ".osa\n.venv\n"); writeFileSync(join(real, "r.md"), "x\n"); git("add", "."); git("commit", "-qm", "start");
  const bin = join(real, ".venv", "bin");
  if (venvHook) { mkdirSync(bin, { recursive: true }); writeFileSync(join(bin, "my-linter"), "#!/bin/sh\nexit 0\n"); chmodSync(join(bin, "my-linter"), 0o755); writeFileSync(join(top, ".git/hooks/pre-commit"), "#!/bin/sh\nexec my-linter\n"); chmodSync(join(top, ".git/hooks/pre-commit"), 0o755); }
  if (format) { writeFileSync(join(top, ".git/hooks/pre-commit"), '#!/bin/sh\ncd "$(git rev-parse --show-toplevel)"\ngit diff --cached --name-only --diff-filter=AM | grep "txt$" | while read -r f; do grep -q formatted "$f" || echo formatted >> "$f"; git add -- "$f"; done\nexit 0\n'); chmodSync(join(top, ".git/hooks/pre-commit"), 0o755); }
  let dir = real; if (link) { mkdirSync(join(base, "links")); dir = join(base, "links", "short"); symlinkSync(real, dir, "junction"); }
  const r = spawnSync(process.execPath, [join(import.meta.dirname, "kill-child.ts"), dir, home, kind, ...steps], { cwd: dir, encoding: "utf8", timeout: 60_000, env: { ...process.env, HOME: home, USERPROFILE: home, OSA_MEMORY_DB: join(home, "m.db"), ...(venvHook && venvOn ? { VIRTUAL_ENV: join(real, ".venv"), PATH: `${bin}${delimiter}${process.env.PATH}` } : {}) } });
  const ends = r.stdout.split("\n").filter((l) => l.startsWith("END ")).map((l) => { const [, s, j] = /^END (\w+) (.*)$/.exec(l); const o = JSON.parse(j); return `${s} ${o.ok ? "ok" : `FAILED: ${(o.threw ?? o.problems.join(" ")).replaceAll(base, "<t>").replace(/\s+/g, " ").slice(0, 420)}`}`; });
  console.log(`${name}\n    ${ends.join("\n    ") || `no end: ${r.stderr.slice(-300)}`}`); rmSync(base, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
};
run("top of the repository, active virtual environment, a hook that uses it", { venvHook: true });
for (const rel of [".", "packages/app"]) run(`${rel === "." ? "top" : "subfolder"}, a hook that formats what is committed and stages it (lint-staged)`, { rel, format: true });
run("top, opened through a link, parts", { link: true, kind: "parts" });
run("subfolder, parts", { rel: "packages/app", kind: "parts" });
run("subfolder opened through a link, one builder", { rel: "packages/app", link: true });
run("subfolder opened through a link, parts", { rel: "packages/app", link: true, kind: "parts" });
