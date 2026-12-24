// Pretend worlds for trying the whole test without a model. Each says which prepared solutions an arm's sessions leave behind and what they cost.
import { existsSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { seeded } from "../../lib/fake.ts";
import { keyOf } from "./plan.ts";
import type { Planned } from "./plan.ts";
import { VERSUS_DIR, writeSolution } from "./tasks.ts";
import type { Task } from "./types.ts";

export const WORLDS = ["plain-wins", "kstack-wins", "unclear", "trouble"] as const;
export type World = (typeof WORLDS)[number];
export const PRETEND_CLAUDE = join(VERSUS_DIR, "fake", "claude.mjs");
export const PRETEND_KSTACK = join(VERSUS_DIR, "fake", "kstack.mjs");

interface Script {
  /** What each building session in turn leaves behind: "reference" or the name of a wrong solution. */
  readonly solutions: readonly string[];
  readonly cost: number;
  readonly behaviour?: "ok" | "crash" | "hang" | "limit" | "peek";
}

/** The wrong solutions that are partly right, which is what a careless run looks like. */
const partly = (task: Task): string[] => task.wrong.filter((w) => w.base !== "start").map((w) => w.name);

export function scriptFor(world: World, task: Task, p: Planned): Script {
  const luck = seeded(`${world}|${keyOf(p)}`);
  const slip = partly(task)[Math.floor(luck * partly(task).length)] ?? "reference";
  const kstack = p.arm === "kstack" || p.arm === "kstack-swarm";
  switch (world) {
    case "plain-wins": // everybody gets it right, KStack at many times the cost
      return { solutions: ["reference"], cost: kstack ? 0.9 : 0.5 };
    case "kstack-wins": // a single session makes mistakes, and on a large task gets nowhere; its reviewer changes nothing; KStack gets it right
      return kstack ? { solutions: ["reference"], cost: 0.25 } : { solutions: [task.size === "large" ? "nothing-built" : slip], cost: 0.5 };
    case "unclear": // all arms slip now and then
      return { solutions: [luck < 0.3 ? "nothing-built" : luck < 0.6 ? slip : "reference"], cost: kstack ? 0.2 : 0.5 };
    case "trouble": // things go wrong: a crash, a hang that needs the limit, and an agent that found the checks
      return { solutions: ["reference"], cost: 0.5, behaviour: p.arm === "plain" ? "crash" : p.arm === "kstack" ? "hang" : p.arm === "plain-review" ? "peek" : "ok" };
  }
}

/** Writes the plan for the pretend claude and returns the environment that points to it. */
export async function stage(world: World, task: Task, p: Planned, dir: string, mizanBase: string | null, canary: string): Promise<Record<string, string>> {
  const script = scriptFor(world, task, p);
  const solutions: string[] = [];
  for (const name of script.solutions) {
    if (name === "nothing-built") continue; // the session changes nothing
    const at = join(dir, "solutions", `${task.id}-${name}`);
    if (!existsSync(at)) await writeSolution(task, name, at, mizanBase);
    solutions.push(at);
  }
  await mkdir(join(dir, "plans"), { recursive: true });
  const file = join(dir, "plans", `${keyOf(p)}-${String(Date.now())}.json`);
  await writeFile(file, JSON.stringify({ solutions, behaviour: script.behaviour ?? "ok", cost: script.cost, tokens: { input: 40, output: 9000, cache_write: 60_000, cache_read: 900_000 }, peek: canary }));
  return { CLW_FAKE: file, CLAUDE_CONFIG_DIR: join(dir, "claude") };
}
