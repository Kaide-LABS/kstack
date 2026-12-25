// Question 7: damages the code changed since d8bb639, one place at a time, and says whether the tests notice. node damage.mjs <checkout> [side by side]
// Works in copies of <checkout> in a temporary folder.
import { execFile } from "node:child_process"; import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"; import { tmpdir } from "node:os"; import { join, resolve } from "node:path";
const co = resolve(process.argv[2]), side = Number(process.argv[3] ?? 3);
const GIT = "src/verify/git.ts", PP = "src/util/program-path.ts", EX = "src/util/exec.ts", PC = "src/dispatch/parts-combine.ts", CR = "src/dispatch/combine-record.ts", TU = "src/dispatch/turn.ts", PI = "src/dispatch/provider-isolation.ts", TC = "src/dispatch/text-call.ts", SE = "src/osa/seats.ts";
const SUB = ["src/verify/git-subfolder.test.ts", "src/verify/git.test.ts", "src/verify/git-osa-skip.test.ts"], COM = ["src/verify/git-subfolder.test.ts", "src/dispatch/parts-combine.test.ts", "src/dispatch/combine-record.test.ts"], ST = ["src/util/planted-programs.test.ts", "src/util/exec.test.ts"], TURN = ["src/dispatch/turn.test.ts", "src/osa/parallel-pipeline.test.ts", "src/util/planted-programs.test.ts"], ISO = ["src/dispatch/provider-isolation.test.ts", "src/dispatch/containment.test.ts", "src/adapters/text-calls.test.ts", "src/util/planted-programs.test.ts"];
const list = [
  ["commit of a turn takes the whole staging area", GIT, `const only = (await projectPrefix(repoDir)) === "" ? [] : ["--", ...treePathspecs(excluded)];`, "const only: string[] = [];", SUB],
  ["add takes the whole repository", GIT, `["add", "-A", "--", PROJECT_FOLDER, ...SKIP_OSA_PATHSPECS]);`, `["add", "-A", "--", ":(top)", ...SKIP_OSA_PATHSPECS]);`, SUB],
  ["empty commit takes what is staged", GIT, `=== "" ? [] : ["--only"]`, `=== "" ? [] : []`, SUB],
  ["reset puts the whole repository back", GIT, `if ((await projectPrefix(repoDir)) !== "") {\n    const target`, `if (false) {\n    const target`, SUB],
  ["reset leaves the staging area of the project", GIT, `"--staged", "--worktree", "--", PROJECT_FOLDER`, `"--worktree", "--", PROJECT_FOLDER`, SUB],
  ["a failed look-up of the project's place is taken for the whole repository", GIT, "if (result.exitCode !== 0) throw new InternalError(`git rev-parse --show-prefix", "if (result.exitCode !== 0) return \"\"; if (false) throw new InternalError(`git rev-parse --show-prefix", SUB],
  ["uncommitted files elsewhere are listed", GIT, `await step(["add", "-A", "--", PROJECT_FOLDER,`, `await step(["add", "-A", "--", ":(top)",`, SUB],
  ["names of uncommitted files count from the top", GIT, `"--no-renames", "--relative", "-z", base`, `"--no-renames", "-z", base`, SUB],
  ["the temporary staging area keeps what is staged elsewhere", GIT, `await step(["reset", "--quiet", "--", ...OUTSIDE_PROJECT], { env });`, "", COM],
  ["the merged files are not taken into the real staging area", GIT, `if (entries !== "") await step(`, `if (false) await step(`, COM],
  ["the temporary staging area is never removed", GIT, "const remove = (): Promise<void> => rm(scratch, { recursive: true, force: true });", "const remove = (): Promise<void> => Promise.resolve();", COM],
  ["deleted files of a merge are not taken over", GIT, `/:\\d+ (\\d+)`, `/:\\d+ (100\\d+)`, COM],
  ["the merge uses the real staging area", PC, `["merge", "--no-ff", "--no-commit", ...refs], own?.env)`, `["merge", "--no-ff", "--no-commit", ...refs])`, COM],
  ["the abort uses the real staging area", PC, `["merge", "--abort"], own?.env)`, `["merge", "--abort"])`, COM],
  ["after an abort the project's staged merge stays", PC, `if (own !== null && abort.exitCode === 0) await gitUninterruptible(repoDir, ["reset", "--quiet", "--", "."]);`, "", COM],
  ["a part's change beside the project is not noticed", PC, "if (beside.length > 0) return", "if (false) return", COM],
  ["the commit of the merge uses the real staging area", CR, "combineCommitMessage(input.phase, input.parts)], env)", "combineCommitMessage(input.phase, input.parts)])", COM],
  ["a refused start of the merge's commit leaves its copy behind", CR, "await own?.remove();", "", COM],
  ["files staged beside the project by a turn are not seen", GIT, "...inIndex.keys()", "", SUB],
  ["commits that hold files beside the project are not named", TU, "committed.length > 0", "false", TURN],
  ["changed files beside the project are not named", TU, "files.length > 0 ? [`While", "false ? [`While", TURN],
  ["builders are not told about the subfolder", TU, "prompt: `${req.prompt}\\n\\n${SUBFOLDER_NOTE}`", "prompt: req.prompt", TURN],
  ["a build turn loses the project's PATH", TU, "      keepProjectPath: true,\n", "", TURN],
  ["text calls before the approval keep the project's PATH", TC, "req.execute === true ? { keepProjectPath: true }", "true ? { keepProjectPath: true }", ISO],
  ["children before the approval keep the project's PATH", EX, "o.keepProjectPath === true ? isFullPath : trusted", "isFullPath", ST],
  ["relative entries stay in the PATH of a build turn", EX, "o.keepProjectPath === true ? isFullPath : trusted", "o.keepProjectPath === true ? () => true : trusted", ST],
  ["a build turn takes the AI tool itself from the project", EX, "o.projectCommand === true ? () => true : trustedFolders(o.cwd)", "o.projectCommand === true || o.keepProjectPath === true ? () => true : trustedFolders(o.cwd)", ST],
  ["project hooks of Claude Code stay on before the approval", PI, `inv.args.includes("--tools") ? { disableAllHooks: true } : {}`, "{}", ISO],
  ["hooks are off in build turns too", PI, `inv.args.includes("--tools") ? { disableAllHooks: true } : {}`, "{ disableAllHooks: true }", ISO],
  ["links to the project's folder are not followed in PATH", PP, " || isInside(real(folder), real(p))", "", ST],
  ["no home folder: throws again", PP, "  } catch {\n    return null;\n  }\n}\n\n/** The outermost", "  } catch (e) {\n    throw e;\n  }\n}\n\n/** The outermost", ST],
  ["the refusal is not shown when no AI tool is usable", SE, "if (input.refusals !== undefined && input.refusals.length > 0) throw", "if (false) throw", ["src/osa/seats.test.ts", "src/util/planted-programs.test.ts"]],
];
const home = mkdtempSync(join(tmpdir(), "ks-dmg-")); let next = 0, missed = 0;
await Promise.all(Array.from({ length: side }, async (_, w) => {
  const d = join(home, `w${w}`); cpSync(co, d, { recursive: true, filter: (s) => !/node_modules|[\\/]\.git$|[\\/]\.git[\\/]/.test(s) }); symlinkSync(join(co, "node_modules"), join(d, "node_modules"), "junction");
  while (next < list.length) {
    const [name, f, from, to, tests] = list[next++]; const p = join(d, f), text = readFileSync(p, "utf8");
    if (text.split(from).length < 2) { console.log(`NO PLACE    ${name}`); continue; }
    writeFileSync(p, text.replace(from, () => to)); const r = await new Promise((res) => execFile(process.execPath, ["--test", "--test-concurrency=2", ...tests], { cwd: d, maxBuffer: 1e9, timeout: 280_000 }, (e, out) => res({ e, out })));
    writeFileSync(p, text); if (!r.e) missed += 1; console.log(`${r.e ? "noticed    " : "NOT NOTICED"} ${name}${r.e ? ` (${(String(r.out).match(/^not ok .*/gm) ?? ["?"]).length})` : ""}`);
  }
}));
console.log(`${list.length} damages, ${missed} not noticed`); rmSync(home, { recursive: true, force: true });
