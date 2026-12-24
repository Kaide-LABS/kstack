// Check 1: `harnessify resume` and osa_spec both carry the run on, and the person approves in both. Does the repository survive?
import { execFileSync, spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, capped, events, setCap } from "./kit2.ts";
await Promise.all([0, 300].map(async (gap) => {
  const r = await capped(); setCap(r.repo, HUGE);
  const log = join(r.repo, ".osa", "calls.log");
  const at = Date.now() + 2500;
  const child = (way: string, t: number): Promise<string> => new Promise((ok) => { let out = ""; const c = spawn(process.execPath, [join(import.meta.dirname, "child.ts"), r.repo, r.id, r.go.plan_sha256, way, "yes", "150", String(t), log], { env: process.env }); c.stdout.on("data", (x) => (out += x)); c.on("exit", () => ok(out.trim())); });
  const out = await Promise.all([child("resume", at), child("osa_spec", at + 200 + gap)]);
  for (const o of out) info(o.replace(/\n/g, " / ").slice(0, 700));
  const lines = existsSync(log) ? readFileSync(log, "utf8").split("\n") : [];
  info(`calls by process: ${JSON.stringify(lines.filter((l) => l.startsWith("S")).reduce((o: any, l) => { const p = l.split(" ")[1] ?? ""; o[p] = (o[p] ?? 0) + 1; return o; }, {}))}; build_started ${events(r).filter((e) => e === "build_started").length}`);
  info(`log: ${execFileSync("git", ["log", "--format=%s"], { cwd: r.repo, encoding: "utf8" }).trim().replace(/\n/g, " / ").slice(0, 500)}`);
  check("only one of the two builds", events(r).filter((e) => e === "build_started").length === 1);
}));
done();
