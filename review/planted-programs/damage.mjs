// Question 6: damages the code in small ways, one at a time, and says whether the tests notice. node damage.mjs <checkout> [side by side]
// Works in copies of <checkout> in a temporary folder. "NOT NOTICED" on one system only may be right: some rules are for Windows alone.
import { execFile } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join, resolve } from "node:path";
const co = resolve(process.argv[2]), side = Number(process.argv[3] ?? 4);
const PP = "src/util/program-path.ts", EX = "src/util/exec.ts", GIT = "src/verify/git.ts";
const START = ["src/util/planted-programs.test.ts", "src/util/exec.test.ts", "src/osa/test-runner.test.ts", "src/dispatch/install-command.test.ts", "src/premortem/premortem.test.ts"];
const SUB = ["src/verify/git-subfolder.test.ts", "src/osa/parallel-pipeline.test.ts", "src/dispatch/install-share.test.ts", "src/dispatch/parts-combine.test.ts", "src/dispatch/combine-record.test.ts", "src/verify/worktree.test.ts"];
const list = [
  ["relative PATH entries are trusted", PP, "(isFullPath(folder) && !projects", "(!projects", START],
  ["links into the project are not resolved", PP, " || isInside(real(folder), real(p))", "", START],
  ["the folder KStack was started in does not count", PP, "[o.cwd, startFolder()]", "[o.cwd]", START],
  ["only the innermost repository counts", PP, "found = dir;", "found ??= dir;", START],
  ["dotfiles in the home folder count as a project", PP, " && !isInside(real(homedir()), real(dir))", "", START],
  ["children keep relative PATH entries", PP, ".filter((e) => isFullPath(folderOf(e)))", "", START],
  ["Windows children may look in the working folder", PP, "...(WINDOWS ? { [NO_CURRENT_DIRECTORY]: \"1\" } : {})", "", START],
  ["Windows' own programs by bare name", PP, "join(process.env[\"SystemRoot\"] ?? \"C:\\\\Windows\", \"System32\", name)", "name", START],
  ["quoted PATH entries are cut at ;", PP, "(path.match(/(?:\"[^\"]*\"|[^;\"])+/g) ?? [])", "path.split(\";\")", START],
  ["quotes stay in the folder name", PP, "entry.replaceAll('\"', \"\").trim()", "entry", START],
  ["PATH must be spelled in capitals", PP, "k.toUpperCase() === name && env[k]", "k === name && env[k]", START],
  ["no default for a missing PATHEXT", PP, "?? \".COM;.EXE;.BAT;.CMD\"", "?? \"\"", START],
  [".cmd before .exe", PP, "of [native, others]", "of [others, native]", START],
  ["a file that may not be run counts", PP, "if (!WINDOWS) accessSync(file, constants.X_OK);", "", START],
  ["a deleted start folder is an error", PP, "    return process.cwd();\n  } catch {\n    return \"/\";", "    return process.cwd();\n  } catch (e) {\n    throw e;", START],
  ["the refusal has no text", EX, "if (found.refused) return refusedMessage(o.command, found.path);", "if (found.refused) return `spawn ${o.command} ENOENT`;", START],
  ["the approved test command loses its PATH", "src/osa/test-runner.ts", "        projectCommand: true,\n", "", START],
  ["the approved install command loses its PATH", "src/dispatch/install-command.ts", "      projectCommand: true,\n", "", START],
  ["the pre-mortem's test run loses its PATH", "src/premortem/premortem.ts", ", projectCommand: true", "", START],
  ["names from the top of the repository", GIT, "return prefix === \"\" ? (name) => name : (name) => posix.relative(`/${prefix}`, `/${name}`);", "return (name) => (prefix === \"\" ? name : posix.normalize(name));", SUB],
  ["the subfolder is cloned instead of the repository", GIT, "return prefix === \"\" ? repoDir : join(", "return prefix === \"\" || true ? repoDir : join(", SUB],
  ["a copy is used from its top", GIT, "return prefix === \"\" ? copy : join(copy, prefix);", "return copy;", SUB],
  ["submodules are looked for in the project only", "src/verify/worktree.ts", "\"--full-tree\", ", "", SUB],
  ["a throwaway file outside the project is moved", "src/dispatch/scratch-guard.ts", ".filter((p) => !p.startsWith(\"../\"))", "", SUB],
  ["a hand-over record names files outside the project", "src/dispatch/handover.ts", ".filter((p) => !p.startsWith(\"../\"))", "", [...SUB, "src/dispatch/handover.test.ts"]],
  ["shared install looks for .osa at the top only", "src/dispatch/install-share.ts", "entry.slice(0, 3) + nameOf(entry.slice(3))", "(void nameOf, entry)", SUB],
  ["combining: conflicting names from the top", "src/dispatch/parts-combine.ts", ".map(await outsideCancelScope(() => projectNames(repoDir)))", "", SUB],
  ["existing files are looked up from the top", "src/dispatch/combine-record.ts", "`${rev}:./${path}`", "`${rev}:${path}`", SUB],
  ["hand-over commits are read with names from the top", "src/osa/parallel-phase.ts", ".map(await projectNames(repoDir))", "", SUB],
];
const [part, parts] = (process.env.PART ?? "0/1").split("/").map(Number); // PART=0/4: every fourth damage only
if (process.env.START_ONLY) list.splice(0, list.length, ...list.filter((x) => x[4] === START));
list.splice(0, list.length, ...list.filter((_, i) => i % parts === part));
const root = mkdtempSync(join(tmpdir(), "ks-damage-"));
let next = 0; const result = [];
const run = (dir, tests) => new Promise((r) => execFile(process.execPath, ["--test", "--test-concurrency=2", ...tests], { cwd: dir, maxBuffer: 1e9, env: { ...process.env, NODE_TEST_CONTEXT: undefined } }, (err, out) => r({ code: err ? 1 : 0, failed: [...out.matchAll(/^\s*(?:not ok \d+ - |✖ )(.*)$/gm)].map((m) => m[1]).filter((n) => !/\.test\.ts|failing tests/.test(n)) })));
await Promise.all(Array.from({ length: side }, async (_, k) => {
  const dir = join(root, String(k)); cpSync(co, dir, { recursive: true, filter: (p) => !/[\\/](node_modules|\.git)$/.test(p) });
  symlinkSync(join(co, "node_modules"), join(dir, "node_modules"), "junction");
  while (next < list.length) {
    const i = next++; const [name, file, from, to, tests] = list[i];
    const f = join(dir, file), raw = readFileSync(f, "utf8"), old = raw.replaceAll("\r\n", "\n");
    if (old.split(from).length !== 2) { result[i] = `COULD NOT BE MADE  ${name}`; continue; }
    writeFileSync(f, old.replace(from, () => to));
    const r = await run(dir, tests); writeFileSync(f, raw);
    result[i] = `${r.code === 0 ? "NOT NOTICED" : `noticed (${r.failed.length || "?"})`}\t${name}${process.env.SHOW ? `\t${r.failed.slice(0, 2).join(" | ")}` : ""}`;
  }
}));
console.log(result.join("\n")); rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); process.exit(0);
