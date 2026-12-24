// Which runs a stage holds, in an order that makes stopping at any point as useful as it can be: whole blocks (all arms of one request on one plan, judged at
// once), the pilot's requests first, then every request once before any request twice, big and small ones in turn. Pure.
import type { TestData } from "./data.ts";
import type { PlannedCell } from "./estimate.ts";
import { shuffled } from "./grade.ts";
import type { Arm } from "./types.ts";

export const STAGES = ["pilot", "full", "third-repeat", "third-debater"] as const;
export type Stage = (typeof STAGES)[number];

/** The seven requests after the pilot's, big and small in turn. */
const REST = ["csv-import", "shortlink", "booking", "backup", "paid-orders", "todo", "mizan-benchmark"];
const MAIN: readonly Arm[] = ["one", "talk2", "selfcheck"];

/** All runs of a stage, those of earlier stages included. */
export function cellsOf(stage: Stage, data: TestData, seed: string): PlannedCell[] {
  const pilot = data.requests.filter((r) => r.pilot).map((r) => r.id);
  const order = [...pilot, ...data.requests.filter((r) => !r.pilot).map((r) => r.id).sort((a, b) => REST.indexOf(a) - REST.indexOf(b))];
  const cells: PlannedCell[] = [];
  const block = (request: string, repeat: number, arms: readonly Arm[]): void => {
    const codebase = data.requests.find((r) => r.id === request)?.start !== "empty";
    // The order of the arms changes from block to block, so that a slow hour does not always hit the same one; selfcheck must follow talk2, whose cost it is given.
    const mixed = shuffled(arms, `${seed}|${request}|${String(repeat)}`);
    const sorted = mixed.includes("talk2") && mixed.includes("selfcheck") ? [...mixed.filter((a) => a !== "selfcheck"), "selfcheck" as const] : mixed;
    for (const arm of sorted) cells.push({ request, repeat, arm, codebase });
  };
  for (const r of pilot) block(r, 0, [...MAIN, "talk3"]);
  if (stage === "pilot") return cells;
  for (const r of order.slice(pilot.length)) block(r, 0, MAIN);
  for (const r of order) block(r, 1, MAIN);
  if (stage === "third-repeat") for (const r of order) block(r, 2, MAIN);
  if (stage === "third-debater") for (const repeat of [0, 1]) for (const r of order) if (repeat > 0 || !pilot.includes(r)) block(r, repeat, ["talk3"]);
  return cells;
}
