// Loads and checks the requests and the hidden checklists.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import type { Checklist, PinnedRepo, RequestDef } from "./types.ts";

export const UNSTATED_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");

const Text = z.string().trim().min(1);
const RequestsFile = z.strictObject({
  note: z.string(),
  requests: z.array(z.strictObject({ id: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/), kind: Text, size: z.enum(["big", "small"]), pilot: z.boolean(), start: Text, text: Text })).min(1),
  repos: z.record(z.string(), z.strictObject({ url: Text, commit: z.string().regex(/^[0-9a-f]{40}$/) })),
});
const ChecklistFile = z.strictObject({
  request: Text,
  stated: z.array(z.strictObject({ id: z.string().regex(/^R\d+$/), need: Text, example: Text })).min(1),
  items: z.array(z.strictObject({ id: z.string().regex(/^U\d+$/), severity: z.enum(["serious", "moderate", "minor"]), need: Text, why: Text, example: Text, code: Text.optional() })).min(10).max(15),
  overbuilding: z.array(z.strictObject({ id: z.string().regex(/^X\d+$/), addition: Text, example: Text })).min(3).max(5),
  dropped_on_second_check: z.array(z.strictObject({ item: Text, reason: Text })),
});

export interface TestData {
  readonly requests: readonly RequestDef[];
  readonly repos: Readonly<Record<string, PinnedRepo>>;
  readonly checklists: ReadonlyMap<string, Checklist>;
}

export function loadData(dir: string = UNSTATED_DIR): TestData {
  const file = RequestsFile.parse(JSON.parse(readFileSync(join(dir, "requests.json"), "utf8")));
  const checklists = new Map<string, Checklist>();
  for (const r of file.requests) {
    if (r.start !== "empty" && file.repos[r.start] === undefined) throw new Error(`request ${r.id} starts from an unknown repository: ${r.start}`);
    const c = ChecklistFile.parse(JSON.parse(readFileSync(join(dir, "checklists", `${r.id}.json`), "utf8"))) as Checklist;
    if (c.request !== r.id) throw new Error(`checklists/${r.id}.json is for ${c.request}`);
    for (const i of c.items) if (i.code !== undefined) new RegExp(i.code, "i");
    checklists.set(r.id, c);
  }
  return { requests: file.requests, repos: file.repos, checklists };
}

export function checklistOf(data: TestData, request: string): Checklist {
  const c = data.checklists.get(request);
  if (c === undefined) throw new Error(`no checklist for ${request}`);
  return c;
}
