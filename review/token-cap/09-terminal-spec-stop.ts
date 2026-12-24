// Check 6 from the terminal: what a one-shot run stopped by the cap in the spec stage prints, and whether `harnessify resume` can carry it on.
import { hostname } from "node:os";
import { join } from "node:path";
import { Meter, ROOT, RUN, config, deps, info, model, opts, session, world } from "./kit.ts";
const load = (p: string): Promise<any> => import(join(ROOT, "src", p));
const control = await load("cli/harnessify/control.ts");
const { runHarnessify } = await load("cli/harnessify/index.ts");
const { renderOsaRunReport } = await load("osa/pipeline.ts");
const { repo, w } = await world();
const m = new Meter();
const runsDir = join(repo, ".osa", "runs");
let err = "";
const io = { write: (s: string) => void (err += s) };
const report = await control.runForeground({ runsDir, runId: RUN, pid: process.pid, host: hostname(), pollIntervalMs: 500, err: io, now: () => new Date(), run: () => session(opts(repo), deps(w, config(30_000), model(m, { pad: { spec: 200_000 } }), m)).then((s) => s.report) });
info(renderOsaRunReport(report).split("\n").filter((l: string) => /First problem|Next|FAILED|Tokens/.test(l)).join("\n       "));
err = "";
const code = await runHarnessify(["resume", RUN], { runsDir, now: () => Date.now(), out: io, err: io, resume: (id: string, o: any) => control.defaultResume(repo, runsDir, id, o, io, { pipeline: deps(w, config(5_000_000), model(m), m) }) });
info(`harnessify resume with a raised cap: exit ${String(code)}: ${err.trim()}`);
process.exit(0);
