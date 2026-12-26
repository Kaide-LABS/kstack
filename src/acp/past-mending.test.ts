// The end of a run that `continue` cannot mend: the chat says what helps instead (docs/osa/FIRST_BUILD_NOTES.md), also in the real `acp` process.

import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { upsertPart } from "../dispatch/parts-index.ts";
import { ExitCode } from "../domain/errors.ts";
import { plainStop } from "../osa/pipeline.ts";
import { approve, atGate, repo, repoInFolder, say, startAgent } from "./client-kit.test.ts";
import { pastMending } from "./past-mending.ts";

const RUN = "7c9e6679-7425-40de-944b-e07fc1f90ae7";
const DRIVER = "Phase 1's own runDispatch() call did not complete successfully: ";

test("two builders, and both fail for good: the chat does not send the person into `continue`, before or after they try it", { timeout: 240_000 }, async () => {
  const h = await startAgent({ parts: true, turnsFail: "the tool broke" });
  try {
    const id = await atGate(h, await repo());
    for (const text of [(await approve(h, id)).text, (await say(h, id, "continue")).text]) {
      assert.match(text, /\*\*`continue` cannot help here:\*\* one of the two builders failed for good/);
      assert.match(text, /What was built is kept, but what the two builders made in this phase is only on branches of their own: it is not in your project, and a new build does not begin with it\. To go on, start your message with `new:`/);
      assert.doesNotMatch(text, /Reply `continue`|on purpose/);
    }
    assert.match((await say(h, id, "what now?")).text, /unfinished run\. Nothing was started\. \*\*`continue` cannot help here/);
  } finally {
    await h.stop();
  }
});

test("a builder changes a file outside the project: the chat names it and that builder's folder, going on alone stops there again, and works once the file is gone", { timeout: 240_000 }, async () => {
  const h = await startAgent({ parts: true, risky: true, leaves: "../left.txt" });
  try {
    const id = await atGate(h, (await repoInFolder()).dir);
    for (const text of [(await approve(h, id, " with risks")).text, (await say(h, id, "continue with risks")).text]) {
      assert.match(text, /\*\*`continue` alone cannot help here:\*\* a builder changed files outside your project's folder \(\.\.\/left\.txt\)/);
      assert.match(text, /undo those changes in \S*p1-a\. /);
      // The plan has risky assumptions, so a plain `continue` is refused: the word that works is named at once.
      assert.match(text, /Then reply `continue with risks`\./);
      assert.match(text, /because the plan has risky assumptions/);
      assert.doesNotMatch(text, /[Rr]eply `continue`/);
    }
    await rm(join(h.dir, "parts", "p1-a", "left.txt"));
    assert.match((await say(h, id, "continue with risks")).text, /## Finished/);
  } finally {
    await h.stop();
  }
});

test("each stop that going on runs into again has a step that helps, and the ones that going on can mend have none", async () => {
  const dir = await mkdtemp(join(tmpdir(), "kstack-past-"));
  const tell = (why: string, code: number = ExitCode.RUN_HALTED): Promise<string | null> => pastMending(dir, RUN, `${DRIVER}${why}`, code);
  const KEEP = "Every part is kept, and the build stopped at this phase.";
  for (const why of [
    `the parts conflict in src/a.ts. The merge was aborted. ${KEEP}`,
    `Part b changed x.ts, which is not among its declared files. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`,
    // The words of parts-combine.ts.
    `Part A has a declared path src/data that is a symlink or junction, so it is not followed. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`,
    `Part B has a committed symlink (mode 120000) at src/link, under a declared folder, so it is not merged. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`,
    `Part B changed ../beside.txt, which is not among its declared files. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`,
    `Part A changed dist/x.js, which the main repository ignores, so merging it could overwrite a local copy. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`,
    "The combine record of phase 1 did not pass its check: no sidecar.",
    "Part p1-a is recorded stopped with no turn plan (it may be from an older KStack version), so it cannot be carried on. Nothing was changed.",
    "Phase 1 was built in parts and not every part finished, so the build stopped. Part p1-a failed: Part p1-a's branch does not descend from the phase base abc. Nothing was changed.",
    "This build's saved seats cannot be read, so it cannot be carried on safely; start a new run.",
    "The build-turn ledger could not be read (bad), so KStack cannot tell where to carry on. Nothing was changed.",
  ]) assert.match((await tell(why)) ?? "", /^\*\*`continue` cannot help here:\*\* .*start your message with `new:`/, why);
  assert.match((await tell(`the parts conflict in src/a.ts. The merge was aborted. ${KEEP}`)) ?? "", /changed the same place in different ways \(src\/a\.ts\)/);

  const alone = async (why: string, step: RegExp, code?: number): Promise<void> => {
    const text = (await tell(why, code)) ?? "";
    assert.match(text, /^\*\*`continue` alone cannot help here:\*\* /, why);
    assert.match(text, step);
    assert.match(text, /Then reply `continue`\. Or start your message with `new:`/);
  };
  await alone(`Part A has modified tracked files, untracked files (x.txt) outside .osa, which would not be merged. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`, /left files that it did not save.*Look in the folder that builder worked in \(modified tracked files, untracked files \(x\.txt\)\)/);
  await alone(`Part A changed ../beside.txt outside the project's folder, which would not be merged. The parts are not merged, and every part's worktree and branch are kept. ${KEEP}`, /outside your project's folder \(\.\.\/beside\.txt\).*undo those changes in the folder that builder worked in/);
  await alone("Phase 1 was built in parts, so it cannot go on one part at a time: Parallel parts are switched off in the configuration.", /KStack's reason: Parallel parts are switched off in the configuration\. Then/);
  await alone("Part p1-a was planned on codex-cli, claude-code but would now run on codex-cli, codex-cli, so it cannot be carried on. Nothing was changed.", /Set them back to codex-cli, claude-code \(now: codex-cli, codex-cli\)/);
  await alone("This build's saved seats cannot be carried on safely: osa.config.json now gives its reviewer as codex-cli, but the build started with claude-code. Start a new run.", /Set the reviewer back to claude-code in `osa\.config\.json` \(now: codex-cli\)/);
  await alone("The current branch no longer contains the commit that closed phase 1 (it was reset or switched), so the build cannot be carried on safely.", /Switch back to the branch/);
  await alone("Phase 1 was built in parts and not every part finished, so the build stopped. Part p1-a failed: Part p1-a is stopped, but its worktree /w/p1-a is missing. Nothing was changed.", /deleted \/w\/p1-a, .*put it back/);
  await alone("Phase 1 finished but the spec for phase 2 (docs/PHASE_2_SPEC.md) is not in the repository, so there is nothing to carry on from. Nothing was changed.", /Put docs\/PHASE_2_SPEC\.md back/);
  await alone("a build-complete file is there already", /Move that file/, ExitCode.DRIVER_START_INCOHERENT);

  const halted = "Phase 1 was built in parts and not every part finished, so the build stopped with every part kept and nothing combined. Part p1-a failed: the install command failed. Its worktree /w is kept";
  for (const why of [halted, "The combined review of phase 1 stopped with an error (x), so the build stopped with the merge and every part kept.", "the provider timed out", "The project's tests did not pass",
    // The merge is made and kept, and going on takes it up again (parallel-phase.test.ts).
    "The combine record could not be written: Part B's record x.json could not be read: bad. A second ask for it failed: a usage limit was reached. The merge 0a1b2c3d is kept.",
    "The part records could not be copied: ENOSPC: no space left on device. The merge 0a1b2c3d is kept.",
    "The merge at HEAD 0a1b2c3d was not recorded, and nothing was changed. Part A has untracked files (x.txt) outside .osa, which would not be merged.",
    // The computer refused for the moment.
    "The build-turn ledger could not be read (The build-turn ledger /p/build-turns.json could not be read: EBUSY: resource busy or locked), so KStack cannot tell where to carry on. Nothing was changed."]) assert.equal(await tell(why), null, why);
  await upsertPart(dir, RUN, { phase: 1, part: "A", name: "p1-a", phase_run_id: RUN, state: "pending", updated_at: "2026-12-01T10:00:00.000Z" });
  await upsertPart(dir, RUN, { phase: 1, part: "A", name: "p1-a", phase_run_id: RUN, state: "failed", updated_at: "2026-12-01T10:00:00.000Z" });
  assert.match((await tell(halted)) ?? "", /failed for good \(the install command failed\), and KStack does not run a failed builder again/);
});

test("a stop while two builders' work is joined is not called 'on purpose'; one that an AI tool chose still is", () => {
  for (const why of [
    "the parts conflict in src/a.ts. The merge was aborted. Every part is kept, and the build stopped at this phase.",
    "The combine record of phase 1 did not pass its check: x",
    "The combine record could not be written: x The merge abc is kept.",
    "The part records could not be copied: x The merge abc is kept.",
    "The combined review of phase 1 stopped with an error (x), so the build stopped with the merge and every part kept.",
    "The main repository is at abc, not the merge commit def. Nothing was run.",
    "The merge at HEAD abc was not recorded, and nothing was changed. x",
  ]) {
    const text = plainStop([`${DRIVER}${why}`], ExitCode.RUN_HALTED);
    assert.doesNotMatch(text, /on purpose/, why);
    assert.match(text, /two builders could not be put together and checked/, why);
  }
  assert.match(plainStop([`${DRIVER}I must not go on: the plan contradicts itself.`], ExitCode.RUN_HALTED), /on purpose/);
});
