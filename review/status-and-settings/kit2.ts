// Second-review kit: runs driven through the real osa.config.json on disk, over MCP (`osa_*`) and over the terminal (`harnessify resume`). Fake providers only.
import { pathToFileURL } from "node:url";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { FakeWorld, Meter, ROOT, config, deps, model, savedTotal, tempGitRepo } from "./kit.ts";
process.env["OSA_USER_CONFIG"] = join(ROOT, "no-such-user-config.json");
const load = (p: string): Promise<any> => import(pathToFileURL(join(ROOT, "src", p)).href);
export const mcp = await load("mcp/tools/osa.ts");
export const control = await load("cli/harnessify/control.ts");
export const { runHarnessify } = await load("cli/harnessify/index.ts");
export const HUGE = 50_000_000;
export const LOW = 30_000;
export const pause = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

export interface Rig { repo: string; m: any; w: any; id: string; go: any; dir: string; runsDir: string; tool: (o?: any) => any; status: () => Promise<any>; settle: () => Promise<any>; file: (n: string) => any; names: () => string[]; calls: () => number }
export const setCap = (repo: string, cap: number | null): void => {
  const c = config(cap);
  writeFileSync(join(repo, "osa.config.json"), JSON.stringify({ providers: { pair: c.providers.pair, ...(cap === null ? {} : { maxRunTokens: cap }) }, agents: { application: false }, memory: { global: { capture: false, reuse: { enabled: false } } }, tests: { command: c.tests.command } }, null, 2));
};
/** A planned run; `pad` makes a purpose's first reply huge, `hook` sees every call. */
export async function rig(cap: number | null, pad: Record<string, number> = {}, hook?: (p: string, n: number) => void | Promise<void>): Promise<Rig> {
  const repo = await tempGitRepo();
  const m = new Meter();
  const w = new FakeWorld(repo, "x");
  setCap(repo, cap);
  const call = model(m, { pad, ...(hook ? { hook } : {}) });
  const tool = (o: any = {}): any => { const d = deps(w, config(cap), call, m); delete d.runId; delete d.config; if (o.gateIo === undefined) delete d.gateIo; return { pipeline: { ...d, ...o } }; };
  const plan = await mcp.planOsaRun({ repo_dir: repo, prompt: "make a word counter", files: [], answers: {} }, tool());
  const id = plan.run_id;
  w.runId = id;
  const runsDir = join(repo, ".osa", "runs");
  const dir = join(runsDir, id);
  const status = (): Promise<any> => mcp.osaRunStatus({ repo_dir: repo, run_id: id }, tool());
  const settle = async (): Promise<any> => { for (let i = 0; i < 1200; i++) { const s = await status(); if (s.state !== "running") return s; await pause(20); } return status(); };
  const file = (n: string): any => (existsSync(join(dir, n)) ? JSON.parse(readFileSync(join(dir, n), "utf8")) : null);
  return { repo, m, w, id, dir, runsDir, tool, status, settle, file, go: { repo_dir: repo, run_id: id, plan_sha256: plan.plan_sha256, decision: "go" }, names: () => readdirSync(dir).filter((n) => /result|cancel/.test(n)).sort(), calls: () => m.purposes.length };
}
/** A run the cap stopped in the spec stage over MCP. */
export async function capped(cap = LOW, pad: Record<string, number> = { spec: 200_000 }, hook?: any): Promise<Rig> {
  const r = await rig(cap, { ...pad }, hook);
  const s = await mcp.startOsaSpec(r.go, r.tool());
  if (s.refusal) throw new Error(s.refusal);
  await r.settle();
  return r;
}
export const confirmGate = (answer: boolean, seen: { asked: number } = { asked: 0 }): any => ({ show: () => undefined, confirm: () => { seen.asked += 1; return Promise.resolve(answer); } });
/** `harnessify resume <id>` with a terminal whose approval question gets `answer`. */
export async function resume(r: Rig, o: { answer?: boolean; interactive?: boolean; seen?: { asked: number }; gateIo?: any } = {}): Promise<{ code: number | string; text: string }> {
  let text = "";
  const io = { write: (s: string) => void (text += s) };
  const t = r.tool({ gateIo: o.gateIo ?? confirmGate(o.answer ?? false, o.seen), interactive: o.interactive ?? true });
  try {
    const code = await runHarnessify(["resume", r.id], { runsDir: r.runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, x: any) => control.defaultResume(r.repo, r.runsDir, id, x, io, t) } as any);
    return { code, text };
  } catch (e: any) { return { code: "threw", text: text + String(e?.message) }; }
}
export const build = (r: Rig, sha: string, decision = "lock"): Promise<any> => mcp.startOsaBuild({ repo_dir: r.repo, run_id: r.id, spec_sha256: sha, decision, accept_risky_assumptions: false }, r.tool());
export const events = (r: Rig): string[] => readFileSync(join(r.dir, "events.jsonl"), "utf8").split("\n").filter(Boolean).flatMap((l) => { try { return [JSON.parse(l).event]; } catch { return []; } });
export const used = (r: Rig): number => savedTotal(r.repo, r.id);
export const brief = (s: unknown, n = 230): string => String(s).replace(/\s+/g, " ").slice(0, n);
