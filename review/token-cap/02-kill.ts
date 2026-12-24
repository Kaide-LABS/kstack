// Check 2: kill -9 at random moments of a run, and inside the write itself.
import { spawn } from "node:child_process";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { check, done, info, savedTotal, tempGitRepo, totals, totalsFile } from "./kit.ts";
const here = import.meta.dirname;
const lines = (f: string): number[] => (existsSync(f) ? readFileSync(f, "utf8").split("\n").filter((l) => l !== "").map(Number) : []);
const sum = (a: number[]): number => a.reduce((x, y) => x + y, 0);
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

const part = process.argv[2] ?? "all"; // "write", "runs" or both
// (a) inside the write: 39 kills of a process that does nothing but save
if (part !== "runs") {
  let broken = 0, lostMoreThanOne = 0, tmp = 0;
  await Promise.all([0, 1, 2].map(async (lane) => {
    for (let k = 0; k < 13; k++) {
      const r = await tempGitRepo();
      const file = totals.tokenTotalsPath(r, "r1");
      const log = join(r, "log");
      const c = spawn(process.execPath, [join(here, "hammer-child.ts"), r, "s1", "0", log], { stdio: "ignore" });
      const gone = new Promise((res) => c.once("exit", res));
      while (lines(log).length < 3 && c.exitCode === null) await wait(5);
      await wait((k * 7 + lane * 3) % 40);
      c.kill("SIGKILL");
      await gone;
      const began = lines(log).at(-1) ?? 0;
      try {
        const got = totals.totalOf(JSON.parse(readFileSync(file, "utf8")).sessions);
        if (began - got > 1) lostMoreThanOne += 1;
      } catch { broken += 1; }
      tmp += readdirSync(dirname(file)).filter((x) => x.endsWith(".tmp")).length;
    }
  }));
  check("39 kills during writes: the file is never half written", broken === 0, `broken ${String(broken)}`);
  check("never more than the last save lost", lostMoreThanOne === 0);
  info(`temporary files left behind: ${String(tmp)} (nothing removes them)`);
}
// (b) whole runs, killed at spread moments, then carried on until they finish
if (part !== "write") {
  const stops = new Set<string>();
  let worst = 0, over = 0, unfinished = 0, corrupt = 0, kills = 0;
  await Promise.all([0, 1, 2].map(async (lane) => {
    for (let k = 0; k < 4; k++) {
      const repo = await tempGitRepo();
      const log = join(repo, ".git", "meter.log");
      writeFileSync(log, "");
      let mode = "all";
      let ended = false;
      for (let round = 0; round < 7 && !ended; round++) {
        const c = spawn(process.execPath, [join(here, "kill-child.ts"), repo, log, mode, "50000000"], { stdio: ["ignore", "pipe", "ignore"] });
        let out = "";
        c.stdout.on("data", (d) => (out += String(d)));
        const gone = new Promise((res) => c.once("exit", res));
        const start = lines(log).length;
        // killed `n` finished calls (plus a few ms) into the session; the 5th round on is left alone
        const n = 1 + ((k * 5 + lane * 3 + round * 2) % 9);
        if (round < 5) {
          while (lines(log).length < start + n && c.exitCode === null) await wait(2);
          await wait((k * 3 + lane) % 9);
          if (c.exitCode === null) { c.kill("SIGKILL"); kills += 1; }
        }
        await gone;
        const all = lines(log);
        let saved = -1;
        try { saved = savedTotal(repo); } catch { corrupt += 1; }
        const missing = sum(all) - saved;
        worst = Math.max(worst, missing);
        const biggest = Math.max(...all);
        // each kill may lose the calls in flight at that moment (at most 3 at once)
        if (missing > 3 * biggest * (round + 1)) over += 1;
        const ev = existsSync(join(repo, ".osa/runs")) ? readFileSync(join(dirname(totalsFile(repo)), "events.jsonl"), "utf8") : "";
        mode = ev.includes('"build_started"') ? "resume" : ev.includes('"prd_locked"') ? "spec" : "all";
        if (out !== "") { ended = JSON.parse(out).ok === true; if (!ended) stops.add(JSON.parse(out).text.slice(0, 90)); }
      }
      if (!ended) unfinished += 1;
    }
  }));
  info(`${String(kills)} kills over 12 runs; most tokens missing in one run ${String(worst)}; runs not finished ${String(unfinished)}`);
  for (const x of stops) info(`a later session stopped for another reason (existing resume checks, or the fake world having nothing new to commit): ${x}`);
  check("no corrupt totals file after a kill", corrupt === 0);
  check("each kill loses no more than the calls in flight", over === 0);
}
done();
