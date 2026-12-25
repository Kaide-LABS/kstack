// Stops and forced kills at random moments and in random order, from the approval to the end of the build, for one builder or several. After each one this
// script does only what KStack tells the person to do. It checks: the build is finished in the end or refused with a reason and a way out; nothing before the
// build is paid for twice; a turn that had finished is not started again; no message in between starts anything.
// Taken from the third review; new: when the chat shows git lines, they are run exactly as they are, and the run is carried on.
// Usage: node 09-random-stops.ts <one|risky|parts> <first seed> <runs> [longest wait in ms]
import { existsSync } from "node:fs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { alive, atGate, blocks, cancel, line, codeOf, each, git, lines, paid, random, repo, resume, runsOf, say, short, sleep, startAgent } from "./kit.ts";

const [kind = "one", ...n] = process.argv.slice(2), [first = 1, count = 6, longest = 2500] = n.map(Number);
const scenario = kind === "parts" ? { parts: true } : kind === "risky" ? { risky: true } : {};
const tally: Record<string, number> = {}, end = Date.now() + 55_000;
let stops = 0, kills = 0;
const note = (k: string): void => void (tally[k] = (tally[k] ?? 0) + 1);

/** Turns that were recorded as completed, by phase, slot and attempt, in the folder and the parts' folders. */
async function completed(dir: string, run: string, hdir: string): Promise<string[]> {
  const out: string[] = [];
  const parts = existsSync(join(hdir, "parts")) ? (await readdir(join(hdir, "parts"), { recursive: true })).filter((p) => p.endsWith("build-turns.json")).map((p) => join(hdir, "parts", p)) : [];
  for (const p of [join(dir, ".osa", "runs", run, "build-turns.json"), ...parts]) {
    const t = await readFile(p, "utf8").then((x) => JSON.parse(x) as { entries: Record<string, unknown>[] }, () => null);
    for (const e of t?.entries ?? []) if (e["state"] === "completed") out.push([p.split("/").slice(-6, -4).join("/"), e["phase"], e["turn_index"] ?? e["slot"], e["role"] ?? e["archetype"], e["started_at"]].join(":"));
  }
  return out;
}

await each(Array.from({ length: count }, (_, i) => first + i), 3, async (seed) => {
  const r = random(seed), log: string[] = [];
  let h = await startAgent(scenario);
  const dir = await repo();
  const bad = (why: string): void => { note("BROKEN"); console.log(`SEED ${kind} ${seed}: ${why}\n   ${log.join("\n   ")}`); };
  try {
    const id = await atGate(h, dir), run = (await runsOf(dir))[0] as string;
    const before = JSON.stringify(await paid(h)), risks = kind === "risky" ? " with risks" : "";
    let reply = `approve ${codeOf(h, id)}${risks}`;
    const tries = 1 + r(6); let followed = 0;
    for (let i = 0; i <= tries + 4; i++) {
      const from = h.seen(id).updates.length, answer = h.send(id, reply).then(() => undefined, () => undefined);
      let how = "";
      if (i < tries && Date.now() < end) {
        await sleep(r(longest));
        if (r(2) === 0) { how = "stop"; stops += 1; await cancel(h, id); if (r(3) === 0) await cancel(h, id); await answer; } else {
          how = "kill"; kills += 1; h.child.kill("SIGKILL"); await h.exited;
          // Killed after the chat had shown the result: nothing was interrupted.
          if (/FINISHED OK/.test(h.seen(id).text(from))) { note("finished"); h = await startAgent(scenario, { dir: h.dir }); break; }
          h = await startAgent(scenario, { dir: h.dir }); await resume(h, id, dir);
        }
      } else await answer;
      let text = how === "kill" ? "" : h.seen(id).text(from);
      log.push(`${reply} ${how} -> ${short(text, 400)}`);
      if (/FINISHED OK/.test(text)) { note(/tests? (?:were )?not verified|not verified/i.test(text) ? "finished, tests not verified" : "finished"); break; }
      if (/Nothing in this chat is waiting/.test(text)) {
        const result = await readFile(join(dir, ".osa", "runs", run, "mcp-result.json"), "utf8").then((x) => JSON.parse(x) as { report: { ok?: boolean } | null }, () => null);
        if (result?.report?.ok === true) { note("finished as it was killed; the chat does not say so"); break; }
      }
      const off = blocks(text).filter((b) => b.startsWith("git -C")).at(-1);
      if (off !== undefined && how === "" && followed < 3) { followed += 1; note("git lines followed"); const said = off.split("\n").map(line); log.push(said.join(" / ")); if (said.some((x) => x !== "ok")) note("a git line was refused"); reply = "continue"; continue; }
      if (/could not|cannot|refus|No spec is waiting|no longer|[Hh]alted|did not finish|did not complete/i.test(text) && how === "" && !/remain unaccepted/.test(text) && !/Ready to build/.test(text)) {
        const why = /not in the ledger/.test(text) ? "refused: commits of a cut-off turn in a part's own folder" : /accept_cut_off_head|commits? .*(?:not|cut)|git reset/i.test(text) ? "refused: commits of a cut-off turn (documented)" : /An earlier combined-review attempt|second review/i.test(text) ? "refused: the reviewer had committed (documented)" : /index\.lock/.test(text) ? "refused: git lock (documented)" : "refused: OTHER";
        note(why); if (why.endsWith("OTHER") || process.env["SHOW"] === "1") console.log(`SEED ${kind} ${seed}: ${why}\n${text.slice(0, 1800)}\n   ${log.map((l) => l.slice(0, 160)).join("\n   ")}`);
        break;
      }
      if (i === tries + 4) bad("no end was reached");
      if (r(3) === 0) { const t = (await say(h, id, ["thanks!", "new: one more tool", "go", "is it done?"][r(4)] as string)).text; if (!/[Nn]othing was started/.test(t)) bad(`a remark did something: ${short(t)}`); }
      reply = "continue";
      const now = (await say(h, id, "yes")).text;
      if (/Ready to build|To build this, reply/.test(now + text)) { reply = `approve ${codeOf(h, id)}${risks}`; }
      else if (/remain unaccepted/.test(text)) reply = "continue with risks";
    }
    if (JSON.stringify(await paid(h)) !== before && !JSON.stringify(await paid(h)).startsWith(before.slice(0, -1))) bad(`paid twice: before ${before}, now ${JSON.stringify(await paid(h))}`);
    const turns = await completed(dir, run, h.dir), keys = turns.map((t) => t.split(":").slice(0, 4).join(":"));
    if (new Set(keys).size !== keys.length) { note("a finished turn is recorded twice"); log.push(turns.join(" ")); if (process.env["SHOW"] === "1") console.log(turns); }
    if (git(dir, "stash", "list").trim() !== "") note("a stash was left");
  } catch (e) { bad(`script: ${e instanceof Error ? short(String(e.stack), 500) : String(e)}`); }
  const pid = h.child.pid as number;
  await h.stop();
  if (alive(pid)) note("KStack still runs");
});
console.log(`${kind}: ${count} runs, ${stops} stops, ${kills} kills: ${JSON.stringify(tally)}`);
void lines;
