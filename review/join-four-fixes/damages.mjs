// 30 small damages at places where two of the four branches meet; each must make a test fail. `node damages.mjs <copy 1> <copy 2> ...` (copies of the repository).
import { readFileSync, writeFileSync } from "node:fs"; import { spawn } from "node:child_process";
const G = "src/verify/git-subfolder.test.ts", PG = "src/util/planted-git.test.ts", CS = "src/util/claude-settings.test.ts", PS = "src/util/project-settings.test.ts", TK = "src/util/exec-tree-kill.test.ts", CT = "src/acp/chat-text.test.ts", WO = "src/acp/ways-out.test.ts", OR = "src/acp/one-run.test.ts", RO = "src/osa/run-owner.test.ts";
export const D = [
 ["a builder's record looked for at the top of its copy", "src/osa/unstarted-parts.ts", "readTurnLedger(await projectIn(e.path, repoDir), runId)", "readTurnLedger(e.path, runId)", "src/osa/unstarted-parts.test.ts"],
 ["the chat reads a part's ledger at the top", "src/acp/progress.ts", "await projectIn(w.path, this.repoDir).then((dir) => readTurnLedger(dir, this.runId))", "await readTurnLedger(w.path, this.runId)", WO, "folder of a larger"],
 ["stash of the whole repository", "src/acp/chat-text.ts", `const STASH_PATHS = '"." `, `const STASH_PATHS = '":/" `, CT],
 ["the open merge's new words not known to the chat", "src/acp/chat-text.ts", "(?:finish it|if it is your own)", "(?:finish it)", CT],
 ["no word about staged files beside the project", "src/acp/chat-text.ts", "...(inSubfolder ? [", "...(false ? [", CT],
 ["allowProjectSettings free for a project", "src/domain/setting-rules.ts", `allowProjectSettings: own("a permission for the project's own Claude Code settings")`, "allowProjectSettings: free", PS],
 ["names of Claude settings raw", "src/util/claude-settings.ts", '"env.${showHidden(k)}" can send', '"env.${k}" can send', CS],
 ["helper names of Claude settings raw", "src/util/claude-settings.ts", '"${showHidden(k)}" names a program', '"${k}" names a program', CS],
 ["guard of git off", "src/util/exec.ts", "if (approvalGiven()) return start({ ...o, env: withGitSettings", "if (true) return start({ ...o, env: withGitSettings", PG],
 ["file monitor on after the approval", "src/util/exec.ts", "env: withGitSettings(o.env ?? process.env, NO_MONITOR), keepProjectPath: true }", "env: withGitSettings(o.env ?? process.env, []), keepProjectPath: true }", PG],
 ["hooks lose the project's PATH after the approval", "src/util/exec.ts", "NO_MONITOR), keepProjectPath: true }", "NO_MONITOR) }", PG],
 ["an AI tool's git not guarded", "src/dispatch/text-call.ts", "approvalGiven() ? {} : { guardGit: true }", "{}", PG],
 ["a file looked up from the top", "src/verify/git.ts", '["cat-file", "blob", `${oid}:./${repoRelPath}`]', '["cat-file", "blob", `${oid}:${repoRelPath}`]', G],
 ["an unfiltered note is committed", "src/verify/git.ts", "  await refuseUnfiltered(repoDir, paths);\n", "", PG],
 ["the merge's commit takes the whole index", "src/dispatch/combine-record.ts", "return await commitMergeIn(input, own?.env);", "return await commitMergeIn(input, undefined);", G],
 ["the merge made in the real index", "src/dispatch/parts-combine.ts", 'const own = await outsideCancelScope(() => projectIndex(repoDir));\n  try {', "const own = null;\n  try {", G],
 ["a part beside the project is merged", "src/dispatch/parts-combine.ts", "if (beside.length > 0)", "if (false)", G],
 ["app check clones the subfolder", "src/agents/application.ts", "await repositoryTop(repoDir), cloneDir", "repoDir, cloneDir", G],
 ["the pre-mortem's suite runs at the top", "src/premortem/premortem.ts", "const project = await projectIn(cloneDir, repoDir);", "const project = cloneDir;", G],
 ["a part's folder is the top of its copy", "src/dispatch/parts-run.ts", "const path = await projectIn(created.path, input.repoDir);", "const path = created.path;", WO, "folder of a larger"],
 ["an ended tool's number is signalled", "src/util/exec.ts", "    ours = false;\n    empty();", "    empty();", TK],
 ["a stop looks below an ended tool", "src/util/exec.ts", "  if (hasEnded(child)) {\n    group?.signal", "  if (false) {\n    group?.signal", TK],
 ["no group for an AI call", "src/util/exec.ts", "const group = o.ownGroup === true && cancelSignal", "const group = false && cancelSignal", TK],
 ["a stop cuts git off while it writes a branch", "src/verify/worktree.ts", "runToItsEnd(() => git(cwd, args))", "git(cwd, args)", "src/verify/worktree-cancel.test.ts"],
 ["the chat takes a folder another process holds", "src/acp/folder-claim.ts", "look.heldBy !== null && look.silent?.file === undefined ? null", "false ? null", OR],
 ["the chat clears builders of a run another process has", "src/mcp/tools/osa.ts", "const owner = look.heldBy !== null ? null : await takeRun(runDir(repoDir, runId), look);\n  if (owner === null) return;", "const owner = { release: () => Promise.resolve() };", OR + " " + "src/acp/carry-on.test.ts"],
 ["a silent owner loses its run", "src/osa/run-owner.ts", "return { ...by(owner), silent:", "return { number, heldBy: null, silent:", RO],
 ["pool limit of the project counts", "src/domain/setting-rules.ts", "asked <= limit) return entry;", "true) return entry;", PS],
 ["home-only settings accepted", "src/util/config-file.ts", "  if (repo !== null) refuseHomeOnly(repo, userPath);\n", "", PS],
 ["the run does not look at Claude's settings", "src/osa/pipeline.ts", 'if (usedProviders.includes("claude-code")) checkClaudeSettings(opts.repoDir);', "", CS],
 ["a text call does not look at Claude's settings", "src/dispatch/provider-isolation.ts", 'if (inv.args.includes("--tools") && !approvalGiven()) checkClaudeSettings(inv.cwd);', "", CS],
 ["approval never given to git", "src/osa/pipeline.ts", "  giveApproval();\n", "", PG],
];
const only = (process.env.ONLY ?? "").split(",").filter(Boolean).map(Number);
const queue = D.map((d, i) => [i, d]).filter(([i]) => only.length === 0 || only.includes(i + 1)); const T0 = Date.now();
await Promise.all(process.argv.slice(2).map(async (dir) => {
  for (let job; (job = queue.shift()); ) {
    const [i, [what, file, from, to, tests, only]] = job; const path = `${dir}/${file}`; const before = readFileSync(path, "utf8");
    if (before.split(from).length !== 2) { console.log(`${i + 1} NOT APPLIED (${before.split(from).length - 1} places): ${what}`); continue; }
    writeFileSync(path, before.replace(from, () => to));
    const run = await new Promise((r) => { let out = ""; const c = spawn(process.execPath, ["--test", "--test-timeout=240000", ...(only ? [`--test-name-pattern=${only}`] : []), ...tests.split(" ")], { cwd: dir }); c.stdout.on("data", (b) => (out += b)); c.on("close", (code) => r({ code, out })); });
    writeFileSync(path, before);
    console.log(`${i + 1} ${run.code === 0 ? "MISSED " : "noticed"} ${what}${run.code === 0 ? "" : " -> " + (/not ok \d+ - (.{0,90})/.exec(run.out)?.[1] ?? "?")} (${Math.round((Date.now() - T0) / 1000)} s)`);
  }
}));
