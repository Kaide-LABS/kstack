// Says how much the test can show with a given number of repeats, by simulation. Calls no model. Takes well under a minute.
//   node bench/versus/power.ts
import { ROOM, chances, detectableGain } from "./lib/simulate.ts";

const pct = (x: number): string => `${(x * 100).toFixed(0)}%`;
const out: string[] = ["Smallest true gain over plain Claude Code that ends in WORTH IT at least 80 times in 100 (cost 2.5 times plain):", "", "| runs differ by (SD) | 2 repeats | 3 repeats | 5 repeats | 8 repeats |", "|---|---|---|---|---|"];
for (const sd of [0.08, 0.15, 0.25]) out.push(`| ${String(sd * 100)} points | ${[2, 3, 5, 8].map((r) => detectableGain(sd, r)).map((g) => (g === null ? "over 45" : `${(g * 100).toFixed(0)} points`)).join(" | ")} |`);
out.push("", "What 3 repeats say when the truth is known (runs differ by 15 points):", "", "| truth | WORTH IT | UNCLEAR | NOT WORTH IT |", "|---|---|---|---|");
const worlds: [string, number, number, number, number][] = [
  ["no gain, cost 2.5 x", 0, 0, 2.5, 1.5],
  ["5 points better, cost 2.5 x", 0.02, 0.05, 2.5, 1.5],
  ["10 points better, cost 2.5 x", 0.03, 0.1, 2.5, 1.5],
  ["20 points better, cost 2.5 x", 0.06, 0.2, 2.5, 1.5],
  ["20 points better, but so is plain plus review", 0.2, 0.2, 2.5, 1.5],
  ["10 points better, cost 4 x", 0.03, 0.1, 4, 1.5],
  ["20 points better, cost 8 x", 0.06, 0.2, 8, 1.5],
  ["10 points worse, cost 2.5 x", 0, -0.1, 2.5, 1.5],
  ["equal quality, half the time, cost 2 x", 0, 0, 2, 0.5],
];
for (const [name, reviewGain, kstackGain, costRatio, wallRatio] of worlds) {
  const c = chances({ plain: ROOM, reviewGain, kstackGain, spread: 0.15, costRatio, wallRatio }, 3, 2000);
  out.push(`| ${name} | ${pct(c["WORTH IT"])} | ${pct(c.UNCLEAR)} | ${pct(c["NOT WORTH IT"])} |`);
}
process.stdout.write(`${out.join("\n")}\n`);
