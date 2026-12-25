// While the discussion runs (5 to 20 minutes on paper) osa_status must show the spec stage with its progress events, not the stage before it.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { osaRunStatus } from "../mcp/tools/osa.ts";
import { OSA_EVENT_NAMES, eventsPath } from "./events.ts";
import { tempGitRepo } from "./fixtures.test.ts";

const RUN = "55555555-5555-4555-8555-555555555555";

test("every spec_discussion event is shown by osa_status as the spec stage", async () => {
  const names = OSA_EVENT_NAMES.filter((n) => n.startsWith("spec_discussion_"));
  assert.equal(names.length, 10);
  for (const name of names) {
    const repoDir = await tempGitRepo();
    const path = eventsPath(repoDir, RUN);
    await mkdir(path.slice(0, path.lastIndexOf("/")), { recursive: true });
    const line = (event: string) => JSON.stringify({ schema_version: 1, at: new Date().toISOString(), run_id: RUN, event, data: {} });
    await writeFile(path, [line("prd_locked"), line("research_item_done"), line(name)].join("\n") + "\n", "utf8");
    const status = await osaRunStatus({ repo_dir: repoDir, run_id: RUN });
    assert.ok(!("refusal" in status), "refusal" in status ? status.refusal : "");
    assert.equal(status.stage, "spec", name);
  }
});
