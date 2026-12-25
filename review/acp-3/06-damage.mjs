// Damages the code in small ways, one at a time, and runs the tests that ought to notice. "SURVIVED" = no test noticed.
// Usage: node 06-damage.mjs <scratch checkout, will be changed and put back> <shard> <shards>
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, shard = "0", shards = "1"] = process.argv.slice(2);
void execFileSync; void symlinkSync;
const S = "src/acp/session.ts", Q = "src/acp/quote.ts", P = "src/acp/prompt.ts", O = "src/mcp/tools/osa.ts", U = "src/osa/unstarted-parts.ts", G = "src/verify/git.ts", V = "src/acp/server.ts", L = "src/osa/pipeline.ts";
const ap = "src/acp/approval.test.ts", co = "src/acp/carry-on.test.ts", se = "src/acp/server.test.ts", st = "src/acp/server-stop.test.ts", pr = "src/acp/prompt.test.ts", qu = "src/acp/quote.test.ts", un = "src/osa/unstarted-parts.test.ts", gi = "src/verify/git-whole-commits.test.ts";
const D = [
  ["CONTROL: nothing damaged", S, "const POLL_MS = 400;", "const POLL_MS = 400; ", [ap, co, se, st, pr, qu, un, gi]],
  ["any code approves", S, "if (reply.code !== expected) return", "if (reply.code === null) return", [ap, se]],
  ["any code starts research", S, "if (reply.code !== this.record.plan_code) return", "if (reply.code === null) return", [ap, se]],
  ["the spec is not checked again when approving", S, "if (status === null || !(await this.specIntact(status))) return this.note(CHANGED_SPEC);", "if (status === null) return this.note(CHANGED_SPEC);", [ap]],
  ["`continue` builds another spec than the approved one", S, "if (this.record.approved_spec_sha256 !== null && this.record.approved_spec_sha256 !== status.spec_sha256) return this.note(CHANGED_SPEC);", "", [co]],
  ["a message after a build is planned", S, "if (!hadBuild) return this.plan(turn, p.text, p.files);", "return this.plan(turn, p.text, p.files);", [co, se]],
  ["hidden text still gets a code (spec)", S, "if (hidesText([...(status.tldr ?? []), status.message]) || hidesText(status.risky_assumptions) || redactText(whole) !== whole) return", "if (false) return", [ap]],
  ["hidden text still gets a code (plan)", S, "const canGo = !hidesText(texts) && redactText(whole) === whole;", "const canGo = true;", [ap, se]],
  ["a stopped unstarted build is not released", S, "if (!turn.abort.signal.aborted) await releaseUnstartedBuild(this.cwd, runId);", "", [co]],
  ["a stop cancels a build for good", S, "return interruptOsaRun(run.id, turn.waitMs);", "return (await cancelOsaRun({ repo_dir: this.cwd, run_id: run.id }, { waitMs: turn.waitMs })).status === \"cancelled\";", [st, co]],
  ["a file sent with an approval is ignored silently", S, "if (p.files.length > 0) return this.unusedFile(p.files, \"your approval\");", "", [ap]],
  ["the folder lock is not taken", S, "await acquireLockAt(this.folderLock, runId);", "", [se]],
  ["a finished result is not shown after a late stop", S, "if (!(\"refusal\" in status) && status.state === \"finished\") {", "if (false) {", [co]],
  ["released although a part exists", O, "if (((await readPartsIndex(repoDir, runId))?.entries ?? []).length > 0) return;", "", [co, un]],
  ["released although the setup commit exists", O, "if ((await findCommitByMessage(repoDir, phaseBoundaryMessage(runId, 0))) !== null) return;", "", [co]],
  ["a part with a commit counts as unstarted", U, "return tip === null || tip === e.base_sha;", "return true;", [un]],
  ["a part with a live lock counts as unstarted", U, "await reclaimIfStaleOrThrow(partLockPath(repoDir, runId, e.part));", "", [un]],
  ["a part with turns in its ledger counts as unstarted", U, "if (((await readTurnLedger(e.path, runId))?.entries.length ?? 0) > 0) return false;", "await readTurnLedger(e.path, runId);", [un, co]],
  ["a built part is cleared", U, "if (part?.state === \"built\" || ", "if (", [un, co]],
  ["commits are cut off by a stop", G, "return commitsAreWhole() && !currentRunCancelled() ? outsideCancelScope(commit) : commit();", "return commit();", [gi]],
  ["a cancelled run still begins a commit", G, "commitsAreWhole() && !currentRunCancelled()", "commitsAreWhole()", [gi]],
  ["terminal and MCP commits become whole too", O, "a.deps.pipeline?.stoppedAnywhere === true ? runWithWholeCommits", "true ? runWithWholeCommits", [gi, "src/mcp/tools/osa-cancel-no-work.test.ts", "src/mcp/tools/osa-cancel.test.ts"]],
  ["the reviewer's own marker stops the build", L, "if (!ownMarker && (buildResume === null", "if ((buildResume === null", [co]],
  ["hidden characters are not named", Q, "spaced(line).replace(HIDDEN,", "spaced(line).replace(/(?!)/g,", [qu, ap]],
  ["a copied label stays bold", Q, "const once = found.filter((f) => found.filter((o) => o.place === f.place).length === 1);", "const once = found;", [qu]],
  ["a bracket gets a backslash", Q, "REFERENCE[c] ?? (", "(", [qu]],
  ["the printed example counts", P, "if (corrections.some((c) => isExample(c.correction))) return { kind: \"example\" };", "", [pr, ap]],
  ["text the app adds is read", P, "if (t.startsWith(\"<runtime_info>\") && t.includes(\"</runtime_info>\")) return null;", "", [pr]],
  ["secrets are sent to the app", V, "update: redactJson(update) as SessionUpdate", "update", [se]],
  ["a new spec keeps the old code", S, "if (shown !== this.record.shown_spec_sha256 || ", "if (", [ap, se]],
];
// A test runner started from inside another one runs nothing and reports success, so its mark is taken out.
const env = { ...process.env };
delete env["NODE_TEST_CONTEXT"];
for (const [i, [name, file, from, to, tests]] of D.entries()) {
  if (i % Number(shards) !== Number(shard)) continue;
  const path = join(dir, file), was = readFileSync(path, "utf8");
  if (was.split(from).length !== 2) { console.log(`NOT APPLIED  ${name}`); continue; }
  writeFileSync(path, was.replace(from, () => to));
  try {
    const r = spawnSync(process.execPath, ["--test", "--test-concurrency=2", ...tests], { cwd: dir, encoding: "utf8", timeout: 240_000, env });
    const ran = Number(/^(?:#|ℹ) tests (\d+)/m.exec(r.stdout)?.[1] ?? 0);
    if (ran === 0) { console.log(`NO TESTS RAN  ${name}: ${r.stderr.slice(0, 200)}`); continue; }
    const failed = [...r.stdout.matchAll(/^\s*(?:not ok \d+ - |✖ )(.*)$/gm)].map((m) => m[1]).filter((t) => !/\.test\.ts|failing tests/.test(t));
    console.log(r.status === 0 ? `SURVIVED     ${name}  (${ran} tests) [${tests.join(" ")}]` : `noticed      ${name}: ${r.status === null ? "time limit" : failed.length === 0 ? "failed" : [...new Set(failed)][0].slice(0, 110)}`);
  } finally { writeFileSync(path, was); }
}
