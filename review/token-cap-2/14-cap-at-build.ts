// Check 2 (R-3): the cap read at osa_build while the run waits at the live gate, from the real osa.config.json.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done } from "./kit.ts";
import { HUGE, brief, build, events, mcp, rig, setCap, used } from "./kit2.ts";
const cfg = (r: any): string => join(r.repo, "osa.config.json");
type Want = "finished" | "stopped" | "waits";
const cases: [string, number | null, (r: any, u: number) => void, Want, number | null][] = [
  ["unchanged", 200_000, () => undefined, "stopped", 200_000],
  ["raised", 200_000, (r) => setCap(r.repo, HUGE), "finished", HUGE],
  ["lowered, above use", HUGE, (r) => setCap(r.repo, 200_000), "stopped", 200_000],
  ["added", null, (r) => setCap(r.repo, 200_000), "stopped", 200_000],
  ["removed", 200_000, (r) => setCap(r.repo, null), "finished", null],
  ["below what is used", HUGE, (r) => setCap(r.repo, 1_000), "waits", null],
  ["exactly what is used", HUGE, (r, u) => setCap(r.repo, u), "waits", null],
  ["added, below what is used", null, (r) => setCap(r.repo, 1_000), "waits", null],
  ["unreadable (broken JSON), capped before", 200_000, (r) => writeFileSync(cfg(r), "{ oops"), "stopped", 200_000],
  ["unreadable (cap is text), capped before", 200_000, (r) => writeFileSync(cfg(r), readFileSync(cfg(r), "utf8").replace("200000", '"9000000"')), "stopped", 200_000],
  ["unreadable, no cap before", null, (r) => writeFileSync(cfg(r), "{ oops"), "finished", null],
];
for (const [label, before, change, want, cap] of cases) {
  try {
    const r = await rig(before, { "step14-summary-1": 900_000 });
    // the final check needs agents.application, so switch it on in every config this case writes
    await mcp.startOsaSpec(r.go, r.tool());
    const g = await r.settle();
    const u = used(r); const n = r.calls();
    change(r, u);
    const b = await build(r, g.spec_sha256);
    if (want === "waits") {
      const s = await r.status();
      check(`${label}: refused, still waiting, nothing spent`, b.refusal !== undefined && s.state === "awaiting_confirmation" && r.calls() === n && !events(r).includes("build_started"), brief(b.refusal, 170));
      setCap(r.repo, HUGE); const b2 = await build(r, g.spec_sha256); await mcp.waitForJobs(); const e = await r.settle();
      check(`${label}: then raised, it builds`, b2.status === "started" && e.state === "finished", e.state);
      continue;
    }
    await mcp.waitForJobs(); const e = await r.settle();
    const rep = r.file("mcp-result.json").report;
    const w = (rep?.warnings ?? []).filter((x: string) => /maxRunTokens|cap/.test(x)).map((x: string) => brief(x, 170)).join(" | ");
    check(`${label}: the build runs under ${cap ?? "no cap"}`, b.status === "started" && (rep?.tokens?.cap ?? null) === cap && used(r) === r.m.total, `${e.state} (exit ${rep?.exit_code}); used ${used(r)}/${r.m.total}; osa_build: ${brief(b.refusal ?? b.message, 60)}; ${w}`);
  } catch (e: any) { check(`${label}: script error ${brief(e.stack, 300)}`, false); }
}
done();
