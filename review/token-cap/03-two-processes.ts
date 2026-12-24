// Check 2: several processes on one run id at the same moment.
import { spawn } from "node:child_process";
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";
import { Meter, PLAN, check, config, deps, done, info, model, opts, savedTotal, session, tempGitRepo, totals, world } from "./kit.ts";
const here = import.meta.dirname;
{ // lost updates: two processes save 150 times each; each one's final entry must be there
  let lost = 0;
  const rounds = 6;
  for (let k = 0; k < rounds; k++) {
    const repo = await tempGitRepo();
    await Promise.all(["a", "b"].map((id) => new Promise((res) => spawn(process.execPath, [join(here, "hammer-child.ts"), repo, id, "150", join(repo, `log-${id}`)], { stdio: "ignore" }).once("exit", res))));
    const t = totals.totalOf(JSON.parse(readFileSync(totals.tokenTotalsPath(repo, "r1"), "utf8")).sessions);
    if (t !== 300) lost += 1;
  }
  check("two writers never drop each other's last entry", lost === 0, `${String(lost)} of ${String(rounds)} rounds ended with a total below 300`);
}
{ // two sessions of one run side by side: does each get the whole of what is left?
  const { repo, w } = await world();
  const cap = 9_000;
  const m0 = new Meter();
  await session(opts(repo, PLAN), deps(w, config(cap), model(m0), m0));
  const log = join(repo, ".git", "meter.log");
  writeFileSync(log, "");
  const outs = await Promise.all([1, 2].map(() => new Promise<string>((res) => {
    const c = spawn(process.execPath, [join(here, "kill-child.ts"), repo, log, "spec", String(cap)], { stdio: ["ignore", "pipe", "ignore"], env: { ...process.env, DELAY: "150" } });
    let out = "";
    c.stdout.on("data", (d) => (out += String(d)));
    c.once("exit", () => res(out));
  })));
  const used = m0.total + readFileSync(log, "utf8").split("\n").filter(Boolean).reduce((n, l) => n + Number(l), 0);
  info("each session counts only what was saved when it started, so each may use all that is left of the cap");
  check("two sessions at once use no more than 1.5 x the cap", used <= cap * 1.5, `used ${String(used)} of ${String(cap)}`);
  check("nothing of two sessions at once is lost from the saved total", savedTotal(repo) === used);
  info(`cap ${String(cap)}: two sessions side by side used ${String(used)}, saved ${String(savedTotal(repo))}; ends: ${outs.join(" | ").slice(0, 400)}`);
}
done();
