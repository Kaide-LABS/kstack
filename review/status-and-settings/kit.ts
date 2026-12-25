// Shared kit, taken unchanged from review/token-cap-2 (branch review/token-cap-2). Not product code, not in the suite. Fake providers only: no model, no network, no paid API.
// ROOT=<checkout> picks the code under test (default: this checkout), so the same script runs on the branch and on main.
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

export const ROOT = resolve(process.env["ROOT"] ?? join(import.meta.dirname, "..", ".."));
const load = (p: string): Promise<any> => import(pathToFileURL(join(ROOT, "src", p)).href);
export const { OsaConfig } = await load("domain/osa-config.ts");
export const { FAKE_SPEC_REPLY, fakeModel, samplePrd, tempGitRepo, researchFetch } = await load("osa/fixtures.test.ts");
export const { FakeWorld, fakeSuite, gate, opts } = await load("osa/legacy-world.test.ts");
export const { runOsaCommand } = await load("osa/pipeline.ts");
export const { runCancelScope } = await load("util/exec.ts");
export const totals = await load("osa/token-totals.ts");

export const RUN = "7c7c7c7c-7c7c-4c7c-8c7c-7c7c7c7c7c7c";
export const PLAN = { stopAfterPlan: true };
export const SPEC = { fromDraft: true, stopAfterSpec: true };
export const BUILD = { fromDraft: true, fromSpec: true };
export const RESUME = { fromDraft: true, fromSpec: true, resumeBuild: true };
export const SPEC1 = FAKE_SPEC_REPLY.replace("=== TOTAL_PHASES ===\n2", "=== TOTAL_PHASES ===\n1");

const suite = await fakeSuite();
export function config(cap: number | null, extra: { application?: boolean; premortem?: "on" | "off" } = {}): any {
  return OsaConfig.parse({
    providers: { pair: ["codex-cli", "claude-code"], ...(cap === null ? {} : { maxRunTokens: cap }) },
    agents: { application: extra.application ?? false },
    premortem: { mode: extra.premortem ?? "on" },
    memory: { global: { capture: false, reuse: { enabled: false } } },
    tests: { command: [...suite.argv] },
  });
}

/** The independent meter: what the fakes were sent and what they answered, characters / 4 each way, written down by the fakes themselves. */
export class Meter {
  text = 0;
  turns = 0;
  calls = 0;
  biggest = 0;
  inFlight = 0;
  maxInFlight = 0;
  purposes: string[] = [];
  get total(): number { return this.text + this.turns; }
  add(kind: "text" | "turns", sent: number, got: number): void {
    const n = Math.ceil(sent / 4) + Math.ceil(got / 4);
    this[kind] += n;
    this.calls += 1;
    this.biggest = Math.max(this.biggest, n);
  }
}

export function model(m: Meter, o: { pad?: Record<string, number>; hook?: (purpose: string, n: number) => void | Promise<void>; delayMs?: number; application?: string } = {}): any {
  const base = fakeModel({ prd: samplePrd({ risky: false }), spec: SPEC1, ...(o.application !== undefined ? { application: o.application } : {}) });
  let n = 0;
  return async (provider: string, req: any, purpose: string) => {
    m.purposes.push(purpose);
    n += 1;
    m.inFlight += 1;
    m.maxInFlight = Math.max(m.maxInFlight, m.inFlight);
    try {
      await o.hook?.(purpose, n);
      if (o.delayMs !== undefined) await new Promise((r) => setTimeout(r, o.delayMs));
      const res = await base.call(provider, req, purpose);
      const pad = o.pad?.[purpose] ?? o.pad?.["*"] ?? 0;
      const out = res.outcome.text === null || pad === 0 ? res : { ...res, outcome: { ...res.outcome, text: `${res.outcome.text}\n${"x".repeat(pad)}` } };
      m.add("text", req.prompt.length, out.outcome.text?.length ?? 0);
      return out;
    } finally {
      m.inFlight -= 1;
    }
  };
}

/** Provider processes of the build turns: each prints `chars(index, archetype)` plain characters; metered from stdin and stdout. */
export function processes(w: any, m: Meter, chars: (index: number, archetype: string) => number, hook?: (index: number) => void): any {
  let i = 0;
  return async (o: any) => {
    const arche = w.log.at(-1)?.archetype as string;
    i += 1;
    hook?.(i);
    const raw = await w.runProcessFn(o);
    const stdout = "y".repeat(chars(i, arche));
    m.add("turns", (o.stdin ?? "").length, stdout.length);
    return { ...raw, stdout };
  };
}

export function deps(w: any, c: any, call: any, m: Meter, extra: any = {}, chars: (i: number, a: string) => number = () => 400, hook?: (i: number) => void): any {
  return w.deps(c, "", { textCall: call, gateIo: gate(), drive: { runDispatchFn: w.dispatchFn, runProcessFn: processes(w, m, chars, hook) }, ...extra });
}

export interface End { exit?: number; ok: boolean; stage: string | null; text: string; warnings: string[]; report: any }
export async function session(o: any, d: any): Promise<End> {
  try {
    const r = await runOsaCommand(o, d);
    return { exit: r.exit_code, ok: r.ok, stage: r.stage, text: r.problems.join(" "), warnings: [...r.warnings], report: r };
  } catch (e: any) {
    return { exit: e.exitCode, ok: false, stage: null, text: String(e.message), warnings: [], report: null };
  }
}

export const totalsFile = (repo: string, id = RUN): string => join(repo, ".osa", "runs", id, "token-totals.json");
export function savedTotal(repo: string, id = RUN): number {
  if (!existsSync(totalsFile(repo, id))) return 0;
  return JSON.parse(readFileSync(totalsFile(repo, id), "utf8")).sessions.reduce((n: number, s: any) => n + s.total, 0);
}
export async function world(): Promise<{ repo: string; w: any }> {
  const repo = await tempGitRepo();
  return { repo, w: new FakeWorld(repo, RUN) };
}
export const git = (repo: string, ...a: string[]): string => execFileSync("git", a, { cwd: repo, encoding: "utf8" }).trim();
let bad = 0;
export function check(name: string, ok: boolean, detail = ""): void {
  if (!ok) bad += 1;
  console.log(`${ok ? "HOLDS " : "BREAKS"} ${name}${detail === "" ? "" : ` -- ${detail}`}`);
}
export const info = (s: string): void => console.log(`       ${s}`);
export function done(): never { console.log(bad === 0 ? "all hold" : `${String(bad)} break`); process.exit(0); }
