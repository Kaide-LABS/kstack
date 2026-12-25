// Ways out: reject, new:, damaged files, files sent with replies, and answers in odd states.
import { appendFile, rm, truncate, writeFile } from "node:fs/promises"; import { existsSync } from "node:fs"; import { join } from "node:path"; import { pathToFileURL } from "node:url";
import { atGate, built, cancel, cases, codeOf, hangingPids, plans, repo, row, runOf, say, short, sleep, startAgent } from "./kit.ts";
const file = (dir: string, text: string) => [{ type: "text" as const, text }, { type: "resource_link" as const, name: "n.md", uri: pathToFileURL(join(dir, "n.md")).href }];
await cases({
  damage: async () => {
    const h = await startAgent({});
    const D: Record<string, (r: { run: string; spec: string; state: string }) => Promise<void>> = {
      "spec file emptied": (r) => truncate(join(r.spec, "PHASE_1_SPEC.md")), "spec-gate.json broken": (r) => writeFile(join(r.state, "spec-gate.json"), "{"), "resume-state.json gone": (r) => rm(join(r.state, "resume-state.json")),
      "events.jsonl gone": (r) => rm(join(r.state, "events.jsonl")), "plan-request.json gone": (r) => rm(join(r.state, "plan-request.json")), "the run's whole state folder gone": (r) => rm(r.state, { recursive: true }), "events.jsonl has a broken last line": (r) => appendFile(join(r.state, "events.jsonl"), '{"at":"x'),
    };
    await Promise.all(Object.entries(D).map(async ([name, f]) => {
      const dir = await repo(); const { id } = await atGate(h, dir); await f(await runOf(dir));
      const a = await say(h, id, `approve ${codeOf(h, id)}`); const b1 = built(dir); const r = await say(h, id, "reject"); await sleep(400); const n = await say(h, id, "new: count lines");
      row(name, `approve: ${b1 ? "BUILT" : "nothing"} ${short(a.text, 70)} | reject: ${short(r.text, 60)} | new: ${/## The plan/.test(n.text) ? "plan" : short(n.text)} | lock left: ${existsSync(join(dir, ".osa/acp/folder.lock"))}`);
    })); await h.stop();
  },
  files: async () => {
    const h = await startAgent({ hang: "turn-once" }); const dir = await repo(); await writeFile(join(dir, "n.md"), "x"); const id = await h.open(dir);
    await say(h, id, "make me a word counter"); row("go + file", short((await say(h, id, file(dir, "go"))).text, 80)); await say(h, id, "go");
    row("approve + file", short((await say(h, id, file(dir, `approve ${codeOf(h, id)}`))).text, 80));
    const b = h.send(id, `approve ${codeOf(h, id)}`); await hangingPids(h.dir); await cancel(h, id); await b;
    row("continue + file", short((await say(h, id, file(dir, "continue"))).text, 80));
    const p = await plans(h); row("a remark + file on a stopped build", `${short((await say(h, id, file(dir, "see this"))).text, 80)} plans +${(await plans(h)) - p}`);
    row("new: + file", short((await say(h, id, file(dir, "new: count lines"))).text, 80)); await h.stop();
  },
  stoppedThenNo: async () => {
    // What a person may type at a stopped build.
    const h = await startAgent({ hang: "turn-once" }); const dir = await repo(); const { id } = await atGate(h, dir);
    const b = h.send(id, `approve ${codeOf(h, id)}`); await hangingPids(h.dir); await cancel(h, id); await b;
    for (const m of ["reject", "cancel", "stop", "yes", "go", `approve ${codeOf(h, id)}`, "new:", "New: "]) { const p = await plans(h); row(`stopped build: ${m}`, `${short((await say(h, id, m)).text, 100)} plans +${(await plans(h)) - p}`); }
    await h.stop();
  },
  heldGo: async () => {
    // Held back while the first plan was being written: is a plan nobody read started (research costs money)?
    for (const m of ["yes", "ok", "continue", "go"]) { const h = await startAgent({}); const id = await h.open(await repo()); await say(h, id, "make me a word counter"); row(`held back during the plan: ${m}`, short((await say(h, id, m)).text, 70)); await h.stop(); }
  },
});
process.exit(0);
