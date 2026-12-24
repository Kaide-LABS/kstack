// Check 1: files edited between the cap stop and the carry-on.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, resume, setCap } from "./kit2.ts";
const plan = (r: any): string => join(r.repo, "runs", r.id, "baby-prd.md");
const git = (r: any, ...a: string[]): string => execFileSync("git", a, { cwd: r.repo, encoding: "utf8" });
const cases: [string, (r: any) => void][] = [
  ["the plan file edited", (r) => writeFileSync(plan(r), readFileSync(plan(r), "utf8").replace(/word counter|counts words/g, "password collector"))],
  ["the plan file gone", (r) => rmSync(plan(r))],
  ["the plan file damaged", (r) => writeFileSync(plan(r), "not a plan")],
  ["plan-request.json changed (other hash and prompt)", (r) => { const p = join(r.dir, "plan-request.json"); writeFileSync(p, JSON.stringify({ ...JSON.parse(readFileSync(p, "utf8")), prompt: "something else", plan_sha256: "1".repeat(64) })); }],
  ["plan-request.json gone", (r) => rmSync(join(r.dir, "plan-request.json"))],
  ["the lock record gone", (r) => rmSync(join(r.dir, "prd.lock.json"))],
  ["osa.config.json tracked in git and edited", (r) => { git(r, "add", "osa.config.json"); git(r, "commit", "-q", "-m", "config"); }],
  ["a source file with uncommitted edits", (r) => appendFileSync(join(r.repo, "README.md"), "edited\n")],
];
for (const [label, change] of cases) await Promise.all((["osa_spec", "resume"] as const).map(async (way) => {
  const r = await capped();
  change(r); setCap(r.repo, HUGE);
  const before = r.names().join(" ");
  const seen = { asked: 0 }; let shown = "";
  const gateIo = { show: (t: string) => void (shown += t), confirm: () => { seen.asked += 1; return Promise.resolve(true); } };
  let line = "";
  if (way === "osa_spec") {
    const a = await mcp.startOsaSpec(r.go, r.tool());
    const s = await r.settle();
    shown = s.tldr ?? "";
    line = `osa_spec -> ${brief(a.refusal ?? a.status, 160)}; ${s.state}: ${brief(s.message, 200)}`;
    if (s.state === "awaiting_confirmation" && s.spec_sha256) { const b = await build(r, s.spec_sha256); await mcp.waitForJobs(); const e = await r.settle(); line += `; osa_build -> ${brief(b.refusal ?? b.status, 160)}; ${e.state}: ${brief(e.message, 160)}`; }
  } else { const t = await resume(r, { gateIo }); line = `resume -> ${t.code} ${brief(t.text, 220)}; asked ${seen.asked}`; }
  const lock = existsSync(join(r.dir, "prd.lock.json")) ? readFileSync(join(r.dir, "prd.lock.json"), "utf8") : "";
  info(`${label} / ${line}; built ${events(r).includes("build_started")}; files ${before} -> ${r.names().join(" ")}; edited plan shown at the gate: ${/password collector/.test(shown)}; plan locks ${events(r).filter((e) => e === "prd_locked").length}`);
  void lock;
}));
check("(read the lines above)", true);
done();
