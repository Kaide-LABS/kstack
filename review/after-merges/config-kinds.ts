// N-1: every kind of unreadable osa.config.json (and user config), both ways of carrying on, for a run stopped over MCP or in a terminal.
// Wanted: refused, no record changed, no model asked; and once the file is right, the same command carries the run on.  ROOT=<checkout> picks the code.
import { mkdirSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, done, info } from "./kit.ts";
import { HUGE, brief, build, capped, mcp, resume, setCap } from "./kit2.ts";
const cfg = (r: any): string => join(r.repo, "osa.config.json"); const text = (r: any): string => readFileSync(cfg(r), "utf8");
const only = process.env["ONLY"];
const good = process.env["OSA_USER_CONFIG"] as string;
const kinds: [string, (r: any) => void, ((r: any) => void)?][] = [
  ["trailing comma", (r) => writeFileSync(cfg(r), text(r).replace(/\}\s*$/, ",}"))], ["cap as text", (r) => writeFileSync(cfg(r), text(r).replace(/"maxRunTokens": \d+/, '"maxRunTokens": "5000000"'))],
  ["cap with separators (5_000_000)", (r) => writeFileSync(cfg(r), text(r).replace(/"maxRunTokens": \d+/, '"maxRunTokens": 5_000_000'))], ["misspelt key", (r) => writeFileSync(cfg(r), text(r).replace("maxRunTokens", "maxRunToken"))],
  ["negative cap", (r) => writeFileSync(cfg(r), text(r).replace(/"maxRunTokens": \d+/, '"maxRunTokens": -1'))], ["cap null", (r) => writeFileSync(cfg(r), text(r).replace(/"maxRunTokens": \d+/, '"maxRunTokens": null'))],
  ["empty file", (r) => writeFileSync(cfg(r), "")], ["the word null", (r) => writeFileSync(cfg(r), "null")], ["a list", (r) => writeFileSync(cfg(r), "[]")], ["a comment in it", (r) => writeFileSync(cfg(r), `// more\n${text(r)}`)],
  ["UTF-16", (r) => writeFileSync(cfg(r), Buffer.from(`\ufeff${text(r)}`, "utf16le"))], ["cut in half", (r) => writeFileSync(cfg(r), text(r).slice(0, 60))],
  ["a folder with that name", (r) => { rmSync(cfg(r)); mkdirSync(cfg(r)); }, (r) => rmSync(cfg(r), { recursive: true })], ["a link that loops", (r) => { rmSync(cfg(r)); symlinkSync("osa.config.json", cfg(r)); }, (r) => rmSync(cfg(r))],
  ["an unknown provider", (r) => writeFileSync(cfg(r), text(r).replace("claude-code", "no-such-tool"))],
];
const state = (r: any): string => readdirSync(r.dir).sort().map((n) => { try { return `${n}=${readFileSync(join(r.dir, n), "utf8")}`; } catch { return n; } }).join("\n");
async function one(label: string, spoil: (r: any) => void, mend: ((r: any) => void) | undefined, way: string, terminal: boolean): Promise<void> {
  const r = await capped(); setCap(r.repo, HUGE); if (terminal) renameSync(join(r.dir, "mcp-result.json"), join(r.dir, "cli-result.json"));
  spoil(r); const before = state(r), calls = r.calls();
  const a: any = way === "osa_spec" ? await mcp.startOsaSpec(r.go, r.tool()) : await resume(r, { answer: false }); await r.settle();
  const same = state(r) === before && r.calls() === calls; const said = String(a.refusal ?? a.text ?? a.status);
  mend?.(r); setCap(r.repo, HUGE); const n = r.calls();
  const b: any = way === "osa_spec" ? await mcp.startOsaSpec(r.go, r.tool()) : await resume(r, { answer: false });
  if (way === "osa_spec" && b.refusal === undefined) { const g = await r.settle(); if (g.spec_sha256) await build(r, g.spec_sha256, "cancel"); await r.settle(); }
  const on = r.calls() > n; const verdict = way === "osa_spec" ? a.refusal !== undefined : a.code === 1;
  check(`${label} / ${way} / stopped ${terminal ? "in a terminal" : "over MCP"}: refused, untouched, says the file, then carries on`, verdict && same && /osa\.config\.json/.test(said) && on, `${verdict ? "" : "NOT REFUSED "}${same ? "" : "RECORDS CHANGED "}${on ? "" : `LOST: ${brief(b.refusal ?? b.text, 90)} `}| ${brief(said, 130)}`);
}
const jobs = kinds.filter(([l]) => only === undefined || l.includes(only)).flatMap(([l, s, m]) => (["osa_spec", "resume"] as const).flatMap((w) => [false, true].map((t) => () => one(l, s, m, w, t).catch((e: any) => check(`${l} / ${w}: script error ${brief(e?.stack, 200)}`, false)))));
await Promise.all([0, 1, 2, 3].map(async (k) => { for (let i = k; i < jobs.length; i += 4) await jobs[i]?.(); }));
// the user's own config file, outside the project (one process-wide setting, so one at a time)
for (const way of ["osa_spec", "resume"]) { const bad = join(process.env["TMPDIR"] ?? "/tmp", `bad-user-${process.pid}.json`); writeFileSync(bad, "{ ,"); 
  const r = await capped(); setCap(r.repo, HUGE); process.env["OSA_USER_CONFIG"] = bad; const before = state(r); const a: any = way === "osa_spec" ? await mcp.startOsaSpec(r.go, r.tool()) : await resume(r, { answer: false }); await r.settle();
  check(`broken user config / ${way}: refused, untouched`, (a.refusal !== undefined || a.code === 1) && state(r) === before, brief(a.refusal ?? a.text ?? a.status, 160)); process.env["OSA_USER_CONFIG"] = good; rmSync(bad); }
info("done"); done();
