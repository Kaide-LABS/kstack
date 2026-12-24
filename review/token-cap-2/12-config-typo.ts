// Check 1: the person raises the cap by hand and makes a mistake in osa.config.json; or something else stops the carry-on at its start. Is the run still there afterwards?
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, mcp, resume, setCap } from "./kit2.ts";
const cfg = (r: any): string => join(r.repo, "osa.config.json");
const broken: [string, (r: any) => void, (r: any) => void][] = [
  ["a trailing comma in osa.config.json", (r) => writeFileSync(cfg(r), readFileSync(cfg(r), "utf8").replace(/\}\s*$/, ",}")), () => undefined],
  ["the cap written as text (\"5000000\")", (r) => writeFileSync(cfg(r), readFileSync(cfg(r), "utf8").replace(/"maxRunTokens": \d+/, '"maxRunTokens": "5000000"')), () => undefined],
  ["a typo in the key (maxRunToken)", (r) => writeFileSync(cfg(r), readFileSync(cfg(r), "utf8").replace("maxRunTokens", "maxRunToken")), () => undefined],
];
await Promise.all(broken.flatMap(([label, spoil]) => (["osa_spec", "resume"] as const).map(async (way) => {
  const r = await capped();
  spoil(r);
  const before = r.names().join(" ");
  const a = way === "osa_spec" ? await mcp.startOsaSpec(r.go, r.tool()) : await resume(r, { answer: true });
  await r.settle();
  const s = await r.status();
  info(`${label} / ${way}: -> ${brief(a.refusal ?? a.text ?? a.status, 200)}; then ${s.state}: ${brief(s.message, 200)}; files ${before} -> ${r.names().join(" ")}`);
  setCap(r.repo, HUGE);
  const one = await mcp.startOsaSpec(r.go, r.tool());
  let two: any = null;
  if (one.refusal !== undefined) two = await resume(r, { answer: false });
  else { const g = await r.settle(); if (g.spec_sha256) { await build(r, g.spec_sha256, "cancel"); await r.settle(); } }
  check(`${label} / ${way}: corrected, the run can still be carried on`, one.refusal === undefined, `${brief(one.refusal ?? one.status, 140)} | resume: ${brief(two?.text, 160)}`);
})));
done();
