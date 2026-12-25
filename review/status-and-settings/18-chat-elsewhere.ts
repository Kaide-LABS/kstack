// A chat whose run another real process has: what does it answer, and does its advice work once that process is closed?   node 18-chat-elsewhere.ts   (in the checkout to test)
import { spawn } from "node:child_process"; import { once } from "node:events"; import { appendFileSync, readFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
import { approve, atGate, codeOf, repo, resume, runsOf, say, startAgent } from "./chat-kit.ts";
const OWNER = new URL("../../src/osa/run-owner.ts", import.meta.url).href; const brief = (s: string, n = 420): string => s.replace(/\s+/g, " ").slice(0, n);
await Promise.all(([["terminal", "gate"], ["mcp", "build"], ["silent", "gate"]] as const).map(async ([place, when]) => {
  const out: string[] = []; let h = await startAgent(); const dir = await repo(); const id = await atGate(h, dir); const code = codeOf(h, id); const run = (await runsOf(dir))[0] as string; const folder = join(dir, ".osa", "runs", run);
  h.child.kill("SIGKILL"); await h.exited; if (when === "build") appendFileSync(join(folder, "events.jsonl"), `${JSON.stringify({ schema_version: 1, at: new Date().toISOString(), run_id: run, event: "build_started", data: {} })}\n`);
  const c = spawn(process.execPath, ["--input-type=module", "-e", `const o = await import(${JSON.stringify(OWNER)}); o.runsAreOpenIn?.(${JSON.stringify(place === "silent" ? "terminal" : place)}); const f = ${JSON.stringify(folder)}; await o.takeRun(f, await o.lookAtRun(f)); console.log("ready"); setInterval(() => {}, 1000);`], { stdio: ["ignore", "pipe", "ignore"] }); await once(c.stdout, "data"); if (place === "silent") c.kill("SIGSTOP");
  h = await startAgent({}, { dir: h.dir }); await resume(h, id, dir);
  for (const m of [`approve ${code}`, "continue", "reject", "how is it going?"]) { const t = Date.now(); const a = await say(h, id, m); out.push(`"${m}" (${((Date.now() - t) / 1000).toFixed(0)}s): ${brief(a.text)}`); if (place === "silent") break; }
  const calls = readdirSync(h.dir).includes("calls.txt") ? readFileSync(join(h.dir, "calls.txt"), "utf8").split("\n").length : 0; c.kill("SIGKILL"); await once(c, "exit").catch(() => undefined);
  let last = place === "silent" ? "" : (await say(h, id, "continue")).text; out.push(`closed there; "continue": ${brief(last, 200)}`); if (/Ready to build\?/.test(last)) { last = (await approve(h, id)).text; out.push(`approved again: ${/FINISHED OK/.test(last) ? "FINISHED OK" : brief(last)}`); } out.push(`calls before the close: ${String(calls)}; told finished ${String((h.seen(id).text().match(/FINISHED OK/g) ?? []).length)} time(s)`);
  console.log(`\n== ${place}, ${when}\n   ${out.join("\n   ")}`); await h.stop();
})); process.exit(0);
