// The order of the runs. A block is one task done once by all four arms; blocks are finished one after another, so a stop at any moment leaves
// complete comparisons and at most one incomplete one. Every task is done once before any is done twice. Inside those rules the order is shuffled.
import { seeded } from "../../lib/fake.ts";
import { ARMS } from "./types.ts";
import type { Arm } from "./types.ts";

export interface Planned {
  readonly task: string;
  readonly arm: Arm;
  readonly repeat: number;
}
export const keyOf = (p: Planned): string => `${p.task}-${String(p.repeat + 1)}-${p.arm}`;

/** The order depends only on the seed, so adding tasks or repeats later (pilot first, then the full test) does not reorder what is done. */
export function planRuns(tasks: readonly string[], repeats: number, seed: string): Planned[] {
  const shuffled = <T extends string>(items: readonly T[], salt: string): T[] => [...items].sort((a, b) => seeded(`${seed}|${salt}|${a}`) - seeded(`${seed}|${salt}|${b}`));
  return Array.from({ length: repeats }, (_, repeat) => shuffled(tasks, `tasks|${String(repeat)}`).flatMap((task) => shuffled(ARMS, `arms|${task}|${String(repeat)}`).map((arm) => ({ task, arm, repeat })))).flat();
}
