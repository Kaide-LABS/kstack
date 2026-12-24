// Check 1: which stops are taken for a cap stop before the build. Each case starts from a real cap stop and is then turned into something else.
import { appendFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, events, mcp, resume, setCap } from "./kit2.ts";
const put = (r: any, n: string, v: unknown): void => writeFileSync(join(r.dir, n), JSON.stringify(v, null, 2));
const event = (r: any, name: string): void => appendFileSync(join(r.dir, "events.jsonl"), JSON.stringify({ event: name, at: new Date().toISOString(), data: {} }) + "\n");
const cases: [string, boolean | "osa_spec", (r: any) => void | Promise<void>][] = [
  ["a real cap stop (control)", true, () => undefined],
  ["cancelled, with the mark (osa_spec has always carried a cancel on; resume must not)", "osa_spec", (r) => { put(r, "mcp-result.json", { ...r.file("mcp-result.json"), cancelled: true }); }],
  ["failed for another reason (report, exit 1)", false, (r) => { const f = r.file("mcp-result.json"); delete f.cap_stopped; f.report.exit_code = 1; put(r, "mcp-result.json", f); }],
  ["failed with a thrown error, no mark", false, (r) => { put(r, "mcp-result.json", { finished_at: new Date().toISOString(), report: null, error: "boom", cancelled: false, abandoned: false }); }],
  ["build approved (build_started)", false, (r) => { event(r, "build_started"); }],
  ["a build turn in the ledger, build_started missing", false, (r) => { put(r, "build-turns.json", { schema_version: 1, osa_run_id: r.id, broken: true }); }],
  ["step14_done, build_started missing", false, (r) => { event(r, "step14_done"); }],
  ["finished ok", false, (r) => { const f = r.file("mcp-result.json"); delete f.cap_stopped; put(r, "mcp-result.json", { ...f, report: { ...f.report, ok: true, exit_code: 0, stage: "build" } }); }],
  ["event log missing", false, (r) => { rmSync(join(r.dir, "events.jsonl")); }],
];
const { readdirSync } = await import("node:fs");
await Promise.all(cases.map(async ([label, may, change]) => {
  for (const way of ["osa_spec", "resume"] as const) {
    const want = may === "osa_spec" ? way === "osa_spec" : may;
    const r = await capped();
    if (label.includes("control") && way === "osa_spec") info(`files after a stop: ${readdirSync(r.dir).join(" ")}; events ${[...new Set(events(r))].join(",")}`);
    await change(r);
    setCap(r.repo, HUGE);
    const n = r.calls();
    const before = r.names().join(" ");
    const a = way === "osa_spec" ? await mcp.startOsaSpec(r.go, r.tool()) : await resume(r, { answer: false });
    const went = way === "osa_spec" ? a.refusal === undefined : r.calls() > n;
    if (way === "osa_spec" && went) { const s = await r.settle(); await build(r, s.spec_sha256, "cancel"); await r.settle(); }
    check(`${label} / ${way}: ${want ? "carried on" : "not carried on"}`, went === want, `${brief(a.refusal ?? a.text ?? a.status, 170)}${!went && r.names().join(" ") !== before ? " FILES CHANGED" : ""}`);
    if (!went && way === "osa_spec") { const b = await build(r, "0".repeat(64)); check(`${label} / osa_build refuses`, b.refusal !== undefined, brief(b.refusal, 130)); }
  }
}));
done();
