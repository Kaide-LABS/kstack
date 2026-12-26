// The chat's last message (end-message.ts), from a report as a run leaves it.

import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { OsaRunReport } from "../osa/pipeline.ts";
import { renderRunSummary } from "../osa/summary.ts";
import { samplePrd } from "../osa/fixtures.test.ts";
import { finishedMessage, stoppedMessage } from "./end-message.ts";

const RUN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const report = (over: Partial<OsaRunReport>): OsaRunReport =>
  ({ ok: true, exit_code: 0, run_id: RUN, stage: "done", prd_path: null, assumptions: { risky: [], safe: [] }, research: null, spec: null, build: null, application: null, summary_path: null, warnings: [], problems: [], tests: { state: "passed", reason: null }, ...over }) as unknown as OsaRunReport;

async function project(readme?: string): Promise<{ dir: string; finished: (over?: Partial<OsaRunReport>) => Promise<string>; stopped: (over: Partial<OsaRunReport>) => Promise<string> }> {
  // The message names this folder, and its random part can hold any letters ("npm" was seen). It holds the words the checks look for on purpose, and the
  // checks get the message without it.
  const dir = await mkdtemp(join(tmpdir(), "kstack-end-npm-README-"));
  const seen = (message: string): string => message.replaceAll(dir, "PROJECT-FOLDER");
  if (readme !== undefined) await writeFile(join(dir, "README.md"), readme);
  return { dir, finished: (over = {}) => finishedMessage(dir, join(dir, ".osa"), RUN, report(over)).then(seen), stopped: (over) => stoppedMessage(dir, join(dir, ".osa"), RUN, report({ ok: false, exit_code: 11, ...over })).then(seen) };
}

const BACK = 'git -C "/tmp/a b" cherry-pick --no-commit -m 1 refs/kstack/kept/20261226-120613-7f1d30a080';
const NOTES = {
  kept: `phase 1: A turn was done again, so KStack put the project back to how it was before that turn. Nothing it took away is lost. Files: *notes*.txt. Commits taken off: 667ed6d write b. To bring it all back: \`${BACK}\`. Look before you commit.`,
  outside: "phase 1: While codex-cli worked on turn 1, files outside the project's folder changed: ../other/x.txt. KStack did not commit or undo them. If you did not change them yourself, look at them.",
  committed: "phase 2: Commits made while claude-code worked on turn 2 hold files outside the project's folder: ../other/y.txt. KStack did not take them out. Look at them before you push.",
  install: "The install command in the config is not the one that was shown for approval, so it does not run; the one that was shown does. To use the new one, start a new run.",
};

test("what happened to the person's own work is in the last message, whole, whether the run finished or stopped, and in the summary", async () => {
  const p = await project();
  for (const text of [await p.finished({ warnings: Object.values(NOTES) }), await p.stopped({ warnings: Object.values(NOTES), problems: ["The build ran into something else."] })]) {
    assert.ok(text.includes(`\`${BACK}\``), text);
    assert.match(text, /\\\*notes\\\*\.txt/, "a file name is not Markdown");
    assert.match(text, /^- While codex-cli worked/m);
    assert.match(text, /\.\.\/other\/y\.txt[^\n]*before you push/);
    assert.match(text, /install command in the config is not the one that was shown/);
  }
  const summary = renderRunSummary({ prd: samplePrd(), outcome: "finished", stoppedBecause: null, stages: [], lockedRiskyAssumptions: [], specDecisions: [], research: null, warnings: Object.values(NOTES) });
  assert.ok((summary.split("## For engineers")[0] as string).includes(`\`${BACK}\``), summary);
});

test("a stop that protects the person's commits names them and says what to do, although an id stands in it", async () => {
  const why = "The last AI tool's work has to be done again, but meanwhile commits that KStack did not make came onto the branch: 6524085 my commit. KStack takes no such commit off the branch, so it stopped, and nothing was changed.";
  const text = await (await project()).stopped({ problems: [`Phase 1's own runDispatch() call did not complete successfully: ${why}.`] });
  assert.ok(text.includes(why), text);
  assert.doesNotMatch(text, /runDispatch|on purpose/);
});

test("the command to try it is one that works as it stands; else the README is named", async () => {
  const webApp = "# To-do app\n\n## Start\n\n```sh\nnpm install\nnpm start\n```\n\n## Files\n\n```\nmy-app/\n  server.js\n```\n";
  const text = await (await project(webApp)).finished();
  assert.match(text, /see its `README\.md`/);
  assert.doesNotMatch(text, /my-app|npm|open a terminal/);
  const counter = await project("# Word counter\n\n```sh\npython3 wordcount.py notes.txt\n```\n");
  await writeFile(join(counter.dir, "wordcount.py"), "");
  assert.match(await counter.finished(), /```\npython3 wordcount\.py notes\.txt\n```\n\nPut the name of a file of your own in place of `notes\.txt`/);
  assert.doesNotMatch(await (await project()).finished(), /README|open a terminal/);
});

test("two builders: a common test that was made weaker or that nobody wrote is in the last message, and so is a person's change that kept the build from going back", async () => {
  const p = await project();
  const weaker = "phase 1: Phase 1: the repair after the two builders' work was joined changed test files: test/both.test.ts: changed, +1 -6, 2 lines that check something removed or replaced. The reviewer was given each difference to check.";
  assert.match(await p.finished({ warnings: [weaker] }), /^- The repair after the two builders' work was joined changed test files: test\/both\.test\.ts: changed, \+1 -6/m);
  assert.match(await p.finished({ warnings: ["phase 2: A builder wrote a test for the time after joining with a line that switches it off, so a green test run says nothing about it."] }), /^- A builder wrote a test for the time after joining/m);
  assert.match(await p.stopped({ warnings: [weaker], problems: ["Something else."] }), /^- The repair after the two builders' work was joined changed test files: test\/both\.test\.ts/m, "also when the build then stops over something else");
  const missing = await p.stopped({ exit_code: 26, problems: [`Phase 1's own runDispatch() call did not complete successfully: Phase 1 is not passed at 6524085aaaaa. The other tests passed, but the plan names the test file test/both.test.ts for the time after joining, and nobody has written it, so nothing checked that the two halves fit. The run stopped as unverified; all work is kept and it can be carried on..`] });
  assert.match(missing, /\n\nThe other tests passed, but the plan names the test file test\/both\.test\.ts for the time after joining, and nobody has written it/);
  assert.doesNotMatch(missing, /runDispatch|6524085/);
  const edited = await p.stopped({ problems: ["Phase 1's own runDispatch() call did not complete successfully: An earlier combined-review attempt of phase 1 committed: main is at 514c0d97ff8adb, not the merge 1dde1155439c. KStack did not go back to the merge, because README.md changed after the build had stopped, so that change may be yours, and going back would take it out of the project. Nothing was run.."] });
  assert.match(edited, /because README\.md changed after the build had stopped, so that change may be yours/);
  assert.doesNotMatch(edited, /on purpose|runDispatch/);
  assert.match(await p.stopped({ problems: ["Phase 1's own runDispatch() call did not complete successfully: Phase 1 was built in parts and not every part finished, so the build stopped at 1dde1155439c."] }), /At least one builder could not finish its part/);
});

test("two builders: the same sentence about two phases is said once, and a stop promises only what is true", async () => {
  const p = await project();
  const off = "A builder wrote a test for the time after joining with a line that switches it off, so a green test run says nothing about it. The reviewer was told to look at it.";
  assert.equal((await p.finished({ warnings: [`phase 1: ${off}`, `phase 2: ${off}`] })).match(/A builder wrote a test/g)?.length, 1);
  const stop = (why: string): Promise<string> => p.stopped({ problems: [`Phase 1's own runDispatch() call did not complete successfully: ${why}.`] });
  const halted = "Phase 1 was built in parts and not every part finished, so the build stopped with every part kept and nothing combined.";
  assert.match(await stop(`${halted} The unfinished part resumes from its own record when the build is carried on.`), /Every part is kept, and the build can be carried on\./);
  // A part that failed is never run again.
  const failed = await stop(`${halted} Part p1-b failed: exit 1. Its worktree /w is kept; the other parts were not undone and nothing was merged.`);
  assert.match(failed, /Every part is kept\./);
  assert.doesNotMatch(failed, /can be carried on/);
  const off2 = await stop("Phase 1 was built in parts, so it cannot go on one part at a time: Parallel parts are switched off in the configuration.");
  assert.match(off2, /cannot use two builders now, so it stopped/);
  assert.doesNotMatch(off2, /on purpose/);
});
