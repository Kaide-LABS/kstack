// Damages the changed code in small ways, one at a time, and runs the tests that ought to notice. "SURVIVED" = no test noticed.
// Usage: node 10-damage.mjs <scratch checkout, will be changed and put back> <shard> <shards>
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, shard = "0", shards = "1"] = process.argv.slice(2);
const S = "src/acp/session.ts", F = "src/acp/folder-claim.ts", C = "src/acp/chat-text.ts", P = "src/acp/prompt.ts", Q = "src/acp/quote.ts", O = "src/mcp/tools/osa.ts", L = "src/osa/pipeline.ts", U = "src/osa/unstarted-parts.ts", X = "src/util/exec.ts", R = "src/util/redact.ts";
const t = (n) => `src/acp/${n}.test.ts`, ap = t("approval"), wo = t("ways-out"), on = t("one-run"), fc = t("folder-claim"), ct = t("chat-text"), pr = t("prompt"), qu = t("quote"), se = t("server"), un = "src/osa/unstarted-parts.test.ts", ek = "src/util/exec-tree-kill.test.ts", re = "src/util/redact.test.ts", cn = "src/mcp/tools/osa-cancel-no-work.test.ts";
const D = [
  ["CONTROL: nothing damaged", S, "const SLOW_LOOK_MS = 4_000;", "const SLOW_LOOK_MS = 4_000; ", [ap, wo, on, fc, ct, pr, qu, un, ek, re]],
  ["a hidden ordinary assumption still gets a code", S, ", ...status.risky_assumptions, ...status.defaulted_assumptions])", ", ...status.risky_assumptions])", [ap, se]],
  ["a plan with something taken out gets a code", S, "const canGo = !hidesText(texts) && redactText(whole) === whole;", "const canGo = true;", [ap]],
  ["a build that finished unseen is not announced", S, "if (!this.record.end_told && ", "if (false && ", [wo]],
  ["the end is announced again and again", S, "if (await this.say(await this.endMessage(status))) await this.save({ end_told: true });", "await this.say(await this.endMessage(status));", [wo]],
  ["a run goes on although another process took the folder", S, "claim.lost.addEventListener(\"abort\", () => void interruptOsaRun(runId, CANCEL_WAIT_MS), { once: true });", "", [on, fc, se]],
  ["the folder is never given back", S, "await claim.release();", "", [ap, on, se]],
  ["a stop while the folder is looked at keeps the folder", S, "void asked.then((c) => c?.release(), () => undefined);", "", [on, fc, se, wo]],
  ["`continue` after a risky file does not use the full process", S, "...(full ? { level: \"full\" as const } : {})", "", [wo]],
  ["one of two chats gives the folder away", F, "if (mine.users > 0) return;", "", [fc]],
  ["a lost folder is still taken for ours", F, "hold === undefined || !hold.owner.stillOwns()", "hold === undefined", [fc]],
  ["the lines delete unsaved changes", C, "reset --keep ${t.target}", "reset --hard ${t.target}", [wo, ct]],
  ["the lines keep no branch", C, "git(t, `branch kept-${t.name}`), ", "", [wo, ct]],
  ["the stash line leaves new files", C, "stash push --include-untracked", "stash push", [wo, ct]],
  ["`ok but use blue` counts as a remark", P, ".join(\"|\")})(?: |$))+$`);", ".join(\"|\")})(?: |$))+`);", [pr, ap]],
  ["polite words pay for a plan", P, "if (isRemark(text)) return { kind: \"remark\" };", "", [pr, ap]],
  ["text taken out earlier does not count", Q, "test(withoutSecrets(t))", "test(withoutSecrets(t)) && !TAKEN_OUT.test(t)", [qu, ap]],
  ["a run of another process is cleared", O, "if (owner === null) return;\n  try {\n    await releaseOwnedBuild", "if (owner === null) return releaseOwnedBuild(repoDir, runId);\n  try {\n    await releaseOwnedBuild", [on, cn]],
  ["the spec is not compared before the first builder", L, "if (changed.length > 0) throw new StageError(`Spec file(s) the person", "if (false) throw new StageError(`Spec file(s) the person", [wo]],
  ["ignored files do not count as content", U, "\"--porcelain\", \"--ignored\",", "\"--porcelain\",", [un]],
  ["loose commits are forgotten", U, "await keepLooseCommits(repoDir, runId, e);", "", [un]],
  ["a stop waits a minute for the process list", X, "const KILL_LIST_WAIT_MS = 1500;", "const KILL_LIST_WAIT_MS = 60_000;", [ek]],
  ["a slow process list is given up at once", X, "const KILL_LIST_WAIT_MS = 1500;", "const KILL_LIST_WAIT_MS = 1;", [ek]],
  ["a password that begins with such a word is shown", R, "without)[.,;)]*$/i;", "without)/i;", [re]],
];
const env = { ...process.env }; delete env["NODE_TEST_CONTEXT"];
for (const [i, [name, file, from, to, tests]] of D.entries()) {
  if (i % Number(shards) !== Number(shard)) continue;
  const path = join(dir, file), was = readFileSync(path, "utf8");
  if (was.split(from).length !== 2) { console.log(`NOT APPLIED  ${name}`); continue; }
  writeFileSync(path, was.replace(from, () => to));
  try {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-concurrency=2", ...tests], { cwd: dir, encoding: "utf8", timeout: 240_000, env });
    const ran = Number(/^# tests (\d+)/m.exec(r.stdout)?.[1] ?? 0), failed = [...r.stdout.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]).filter((x) => !/\.test\.ts/.test(x));
    console.log(r.status === 0 && ran > 0 ? `SURVIVED     ${name}  (${ran} tests)` : `noticed      ${name}: ${r.status === null ? "time limit" : (failed[0] ?? "no test ran").slice(0, 110)}`);
  } finally { writeFileSync(path, was); }
}
