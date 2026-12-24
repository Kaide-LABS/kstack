// Check 1 from the real command line (`src/cli/main.ts resume <id>`, which is what the `harnessify` command runs`), in a real pseudo-terminal, with no AI tool on PATH and no network
// (`unshare -n`), so nothing real can be started. Then the approval question itself in a pseudo-terminal, with the fake providers (tty-child.ts).
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ROOT, check, done, info } from "./kit.ts";
import { HUGE, brief, capped, events, resume, setCap } from "./kit2.ts";
const bin = mkdtempSync(join(tmpdir(), "bin-"));
for (const [n, p] of [["node", process.execPath], ["git", "/usr/bin/git"], ["sh", "/bin/sh"], ["which", "/usr/bin/which"], ["ps", "/bin/ps"]] as const) symlinkSync(p, join(bin, n));
const home = mkdtempSync(join(tmpdir(), "home-")); mkdirSync(join(home, "x"));
const env = { PATH: bin, HOME: home, TERM: "xterm", OSA_USER_CONFIG: join(home, "none.json") };
const plain = (s: string): string => s.replace(/\u001b\[[0-9;?]*[A-Za-z]/g, "");
const cli = (r: any, tty: boolean, input = ""): string => {
  const cmd = `${process.execPath} ${join(ROOT, "src/cli/main.ts")} resume ${r.id}`;
  const p = tty ? spawnSync("/usr/bin/unshare", ["-n", "/usr/bin/script", "-qec", cmd, "/dev/null"], { cwd: r.repo, env, input, encoding: "utf8", timeout: 40_000 }) : spawnSync("/usr/bin/unshare", ["-n", "/bin/sh", "-c", cmd], { cwd: r.repo, env, input, encoding: "utf8", timeout: 40_000 });
  return `exit ${String(p.status)}: ${plain(p.stdout + p.stderr)}`;
};
{
  const r = await capped(); const before = JSON.stringify(r.file("mcp-result.json"));
  const same = cli(r, true); check("real CLI, cap not raised: refused, untouched", /already used its token cap/.test(same) && JSON.stringify(r.file("mcp-result.json")) === before, brief(same));
  setCap(r.repo, HUGE);
  const none = cli(r, false); check("real CLI, no terminal: refused, untouched", /interactive terminal/.test(none) && JSON.stringify(r.file("mcp-result.json")) === before, brief(none));
  const noTool = cli(r, true); info(`real CLI in a terminal, cap raised, but no AI tool can be started: ${brief(noTool, 420)}; files ${r.names().join(" ")}`);
  const again = await resume(r, { answer: false }); info(`   then, with the tools back, resume -> ${again.code} ${brief(again.text, 160)}`);
}
{
  const r = await capped(); const p = join(r.repo, "osa.config.json"); writeFileSync(p, readFileSync(p, "utf8").replace(/\}\s*$/, ",}"));
  const typo = cli(r, true); info(`real CLI in a terminal, a trailing comma in osa.config.json: ${brief(typo, 420)}; files ${r.names().join(" ")}`);
  setCap(r.repo, HUGE);
  const fixed = cli(r, true); check("real CLI, comma corrected: resume works again", !/never started its build/.test(fixed), brief(fixed, 260));
}
for (const [answer, builds] of [["n\n", false], ["y\n", true], ["\n", false]] as const) {
  const r = await capped(); setCap(r.repo, HUGE);
  const p = spawnSync("/usr/bin/script", ["-qec", `${process.execPath} ${join(import.meta.dirname, "tty-child.ts")} ${r.repo} ${r.id}`, "/dev/null"], { cwd: r.repo, env: { ...process.env, ROOT }, input: answer, encoding: "utf8", timeout: 40_000 });
  const out = plain(p.stdout);
  check(`real approval question, answer ${JSON.stringify(answer)}: ${builds ? "builds" : "does not build"}`, events(r).includes("build_started") === builds, `exit ${String(p.status)}; asked: ${brief(out.split("\n").filter((l) => /\?/.test(l)).slice(-2).join(" / "), 200)}`);
}
done();
