// Check 5: the final application check stopped by the cap.
import { join } from "node:path";
import { readFileSync } from "node:fs";
import { hostname } from "node:os";
import { Meter, RESUME, ROOT, RUN, check, config, deps, done, git, info, model, opts, session, world } from "./kit.ts";
const load = (p: string): Promise<any> => import(join(ROOT, "src", p));
const BIG = (_: number, a: string): number => (a === "reviewer" ? 1_000_000 : 400);

for (const premortem of ["off", "on"] as const) {
  const { repo, w } = await world();
  const m = new Meter();
  const first = await session(opts(repo), deps(w, config(200_000, { application: true, premortem }), model(m), m, {}, BIG));
  info(`pre-mortem ${premortem}, cap crossed by the last turn: ok ${String(first.ok)} exit ${String(first.exit)} stage ${String(first.stage)}; pre-mortem calls ${String(m.purposes.filter((p) => p.startsWith("premortem")).length)}`);
  check("not ok, exit 11, stage verify", !first.ok && first.exit === 11 && first.stage === "verify");
  const at = m.purposes.length;
  const turns = w.log.length;
  const again = await session(opts(repo, RESUME), deps(w, config(5_000_000, { application: true, premortem }), model(m), m));
  info(`raised: calls ${m.purposes.slice(at).join(",")}; turns ${String(w.log.length - turns)}`);
  check("raised cap: the check runs and the run is ok", again.ok && again.stage === "done" && m.purposes.slice(at).includes("application"));
  if (premortem === "on") {
    info(`first warnings: ${first.warnings.filter((x) => x.includes("pre-mortem")).join(" | ")}`);
    check("the finished report still says that the pre-mortem never ran", again.warnings.some((x) => /pre-mortem/i.test(x)));
    info(`summary names it: ${String(/pre-mortem/i.test(readFileSync(join(repo, again.report.summary_path), "utf8")))}`);
  }
  info(`log: ${git(repo, "log", "--format=%s").split("\n").slice(0, 5).join(" / ")}`);
}
{ // the cap is crossed inside the check: an unreadable first answer, then a refused second try
  const { repo, w } = await world();
  const m = new Meter();
  const base = model(m);
  const call = async (p: any, r: any, purpose: string): Promise<any> => {
    if (purpose !== "application") return base(p, r, purpose);
    m.purposes.push(purpose);
    const text = `not json ${"z".repeat(4_000_000)}`;
    m.add("text", r.prompt.length, text.length);
    return { provider: p, outcome: { ok: true, text, failure: null }, durationMs: 1 };
  };
  const s = await session(opts(repo), deps(w, config(200_000, { application: true, premortem: "off" }), call, m));
  check("cap crossed inside the check: not ok, exit 11", !s.ok && s.exit === 11 && s.stage === "verify", `exit ${String(s.exit)} ${s.text.slice(0, 60)}`);
}
{ // a real failure of the check, by a call that also crosses the cap, must stay a failed check
  const { repo, w } = await world();
  const m = new Meter();
  const s = await session(opts(repo), deps(w, config(200_000, { application: true, premortem: "off" }), model(m, { application: "unmet", pad: { application: 4_000_000 } }), m));
  check("a check that ran and failed is reported as failed, not as not run", !s.ok && s.exit !== 11 && s.stage === "verify", `exit ${String(s.exit)}`);
}
{ // a passing check that crosses the cap is a pass
  const { repo, w } = await world();
  const m = new Meter();
  const s = await session(opts(repo), deps(w, config(200_000, { application: true, premortem: "off" }), model(m, { pad: { application: 4_000_000 } }), m));
  check("a check that passed and crossed the cap is ok", s.ok, `exit ${String(s.exit)}`);
}
{ // from the terminal: foreground run, then `harnessify resume` through the real verb
  const { repo, w } = await world();
  const m = new Meter();
  const control = await load("cli/harnessify/control.ts");
  const { runHarnessify } = await load("cli/harnessify/index.ts");
  const runsDir = join(repo, ".osa", "runs");
  let err = "";
  const io = { write: (s: string) => void (err += s) };
  const report = await control.runForeground({ runsDir, runId: RUN, pid: process.pid, host: hostname(), pollIntervalMs: 500, err: io, now: () => new Date(), run: () => session(opts(repo), deps(w, config(200_000, { application: true, premortem: "off" }), model(m), m, {}, BIG)).then((s) => s.report) });
  const { renderOsaRunReport } = await load("osa/pipeline.ts");
  info(renderOsaRunReport(report).split("\n").filter((l: string) => /Token|Next|resume|FAILED|failed|check/i.test(l)).join("\n       "));
  const verbs = (cap: number): Promise<number> => runHarnessify(["resume", RUN], { runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, o: any) => control.defaultResume(repo, runsDir, id, o, io, { pipeline: deps(w, config(cap, { application: true, premortem: "off" }), model(m), m) }) });
  err = "";
  const low = await verbs(200_000);
  info(`resume, same cap: exit ${String(low)}: ${err.trim()}`);
  err = "";
  const high = await verbs(5_000_000);
  info(`resume, raised cap: exit ${String(high)}: ${err.trim()}`);
  check("`harnessify resume` with a raised cap finishes the run", low === 1 && high === 0);
}
done();
