// `harnessify resume <id>` with fake providers but the real terminal check and the real approval question (neither `interactive` nor `gateIo` is injected).
import { join } from "node:path";
import { FakeWorld, Meter, config, deps, model } from "./kit.ts";
import { control, runHarnessify } from "./kit2.ts";
const [repo = "", id = ""] = process.argv.slice(2);
const m = new Meter();
const d = deps(new FakeWorld(repo, id), config(null), model(m), m);
for (const k of ["config", "runId", "gateIo", "interactive", "io", "nudgeIo"]) delete d[k];
const runsDir = join(repo, ".osa", "runs");
process.exit(await runHarnessify(["resume", id], { runsDir, now: () => Date.now(), out: process.stdout, err: process.stderr, resume: (i: string, x: any) => control.defaultResume(repo, runsDir, i, x, process.stderr, { pipeline: d }) } as any));
