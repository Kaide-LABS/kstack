// The research a debate began with is kept for the run, so that a debate that is carried on asks only what is missing.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { debateResearchPath, researchOfDebate, setAsideWrittenSpec } from "./spec-discussion-store.ts";

const RUN = "44444444-4444-4444-8444-444444444444";
const docs = { sources: [], covered: [], uncovered: [] };
const of = (reportMarkdown: string) => ({ reportMarkdown, flaggedClaims: [`${reportMarkdown} claim`], docs });

test("the same findings in other words: the first words are used; other findings: the new ones are, and are kept", async () => {
  const dir = await mkdtemp(`${tmpdir()}/debate-research-`);
  assert.deepEqual(await researchOfDebate(dir, RUN, "k1", of("first")), of("first"));
  assert.deepEqual(await researchOfDebate(dir, RUN, "k1", of("second")), of("first"));
  assert.deepEqual(await researchOfDebate(dir, RUN, "k2", of("third")), of("third"));
  assert.deepEqual(await researchOfDebate(dir, RUN, "k2", of("fourth")), of("third"));
});

test("a damaged file is not used, a spec that is written again takes the research as it is then, and no secret is written down", async () => {
  const dir = await mkdtemp(`${tmpdir()}/debate-research-`);
  await researchOfDebate(dir, RUN, "k", of("first"));
  await writeFile(debateResearchPath(dir, RUN), '{"key":"k","rese');
  assert.deepEqual(await researchOfDebate(dir, RUN, "k", of("second")), of("second"));
  await setAsideWrittenSpec(dir, RUN, `${dir}/aside`);
  assert.match(await readFile(`${dir}/aside/debate-research.json`, "utf8"), /second/);
  const secret = of(`token ghp_${"a1B2".repeat(9)}`);
  assert.deepEqual(await researchOfDebate(dir, RUN, "k", secret), secret);
  await assert.rejects(readFile(debateResearchPath(dir, RUN)), "not kept");
});
