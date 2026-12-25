import { spawnSync } from "node:child_process"; import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync, utimesSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const { runProcess, beforeApproval } = await import(process.env.KS + "/src/util/exec.ts");
const g = (cwd: string, ...a: string[]) => spawnSync("git", a, { cwd });
const d = mkdtempSync(join(tmpdir(), "sh-")); g(d, "init", "-q"); const s = join(d, "sub"); mkdirSync(s); g(s, "init", "-q"); writeFileSync(join(s, "f"), "x\n"); g(s, "add", "-A"); g(s, "commit", "-qm", "s"); g(d, "add", "sub"); g(d, "commit", "-qm", "d");
const mark = join(d, "..", `MARK-${process.pid}`), p = join(d, ".git/evil.sh"); writeFileSync(p, `#!/bin/sh\necho ran >> "${mark}"\n`, { mode: 0o755 });
appendFileSync(join(s, ".git/config"), `[hook "e"]\n\tcommand = ${p}\n\tevent = post-index-change\n`); utimesSync(join(s, "f"), new Date(1), new Date(1)); rmSync(mark, { force: true });
await beforeApproval(() => runProcess({ command: process.execPath, args: ["-e", `require("node:child_process").spawnSync("git", ["status"])`], cwd: d, timeoutMs: 20000, guardGit: true }));
console.log("settings hook of a submodule, AI tool's git status before the approval: ran =", existsSync(mark));
