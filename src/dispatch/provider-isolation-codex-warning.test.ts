// Codex loads a global instruction file (AGENTS.override.md, then AGENTS.md) from its home folder into every run. OSA only detects that file
// and warns; it never reads its contents, changes CODEX_HOME, or blocks the run. These tests use temporary folders, never the real ~/.codex.

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { codexGlobalInstructionFiles, codexInstructionWarning, codexRunWarnings } from "./provider-isolation.ts";

const SECRET = "PERSONAL-SECRET-7731-do-not-leak";

async function withCodexHome(run: (home: string) => Promise<void>): Promise<void> {
  const home = await mkdtemp(`${tmpdir()}/osa-codex-instr-`);
  try {
    await run(home);
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

test("codexGlobalInstructionFiles: nothing in the Codex home means no files", async () => {
  await withCodexHome(async (home) => {
    assert.deepEqual(codexGlobalInstructionFiles({ CODEX_HOME: home }), []);
  });
});

test("codexGlobalInstructionFiles: AGENTS.md alone returns that one path", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    assert.deepEqual(codexGlobalInstructionFiles({ CODEX_HOME: home }), [`${home}/AGENTS.md`]);
  });
});

test("codexGlobalInstructionFiles: AGENTS.override.md and AGENTS.md both present returns both, override first", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    await writeFile(`${home}/AGENTS.override.md`, SECRET, "utf8");
    assert.deepEqual(codexGlobalInstructionFiles({ CODEX_HOME: home }), [`${home}/AGENTS.override.md`, `${home}/AGENTS.md`]);
  });
});

test("codexGlobalInstructionFiles: CODEX_HOME set to a temporary folder is the folder used, not the user's home", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    const found = codexGlobalInstructionFiles({ CODEX_HOME: home });
    assert.deepEqual(found, [`${home}/AGENTS.md`]);
    assert.ok(found.every((p) => p.startsWith(home)), "only the configured folder is checked");
  });
});

test("codexInstructionWarning: null for an empty list", () => {
  assert.equal(codexInstructionWarning([]), null);
});

test("codexInstructionWarning: names the path in one plain sentence and never includes the file's contents", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    const path = `${home}/AGENTS.md`;
    const warning = codexInstructionWarning(codexGlobalInstructionFiles({ CODEX_HOME: home }));
    assert.equal(warning, `Codex will load a global instruction file from ${path} into its runs, so personal instructions may reach its agents. KStack has not changed this.`);
    assert.ok(!(warning ?? "").includes(SECRET), "the file's contents must not appear in the warning");
  });
});

test("codexRunWarnings: one warning when codex-cli is a run provider and a global instruction file exists", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    const warnings = codexRunWarnings(["claude-code", "codex-cli"], { CODEX_HOME: home });
    assert.equal(warnings.length, 1);
    assert.ok(warnings[0]?.includes(`${home}/AGENTS.md`));
  });
});

test("codexRunWarnings: adds nothing when codex-cli is not a run provider, even if the file exists", async () => {
  await withCodexHome(async (home) => {
    await writeFile(`${home}/AGENTS.md`, SECRET, "utf8");
    assert.deepEqual(codexRunWarnings(["claude-code", "antigravity-cli"], { CODEX_HOME: home }), []);
  });
});

test("codexRunWarnings: adds nothing when codex-cli is used but no global instruction file exists", async () => {
  await withCodexHome(async (home) => {
    assert.deepEqual(codexRunWarnings(["codex-cli"], { CODEX_HOME: home }), []);
  });
});
