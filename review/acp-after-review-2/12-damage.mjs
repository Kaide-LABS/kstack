// Damages the code changed since 00c527d in small ways, one at a time, and runs the tests that ought to notice. "SURVIVED" = no test noticed.
// Usage: 12-damage.mjs <scratch checkout, will be changed and put back> <shard> <shards>
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [dir, shard = "0", shards = "1"] = process.argv.slice(2);
const S = "src/acp/session.ts", F = "src/acp/folder-claim.ts", C = "src/acp/chat-text.ts", P = "src/acp/prompt.ts", O = "src/mcp/tools/osa.ts", X = "src/util/exec.ts", H = "src/util/hidden-meaning.ts", T = "src/dispatch/text-call.ts";
const t = (n) => `src/acp/${n}.test.ts`, ap = t("approval"), wo = t("ways-out"), on = t("one-run"), fc = t("folder-claim"), ct = t("chat-text"), pr = t("prompt"), qu = t("quote"), ss = t("server-stop"), ek = "src/util/exec-tree-kill.test.ts", hm = "src/util/hidden-meaning.test.ts", ag = "src/agents/agents.test.ts";
const D = [
  ["CONTROL: nothing damaged", X, "let doubtfulStops = 0;", "let doubtfulStops = 0; ", [ek, hm, ct, pr]],
  ["no watcher shell", X, "const dismissGuard = group ? guardGroup(child) : (): void => undefined;", "const dismissGuard = (): void => undefined;", [ek, ss]],
  ["the watcher shell stays after each call", X, "      dismissGuard();\n", "", [ek, ss]],
  ["the watcher kills only the first program", X, 'read -r _; kill -9 -"$1"', 'read -r _; kill -9 "$1"', [ek, ss]],
  ["the group is not killed on a stop", X, "if (group) killGroup(root);", "", [ek, ss]],
  ["the group is not killed after the time limit", X, "if (group && child.pid !== undefined) killGroup(child.pid);", "", [ek]],
  ["AI calls lead no group", T, "ownGroup: true,", "", [ek, ss, ag]],
  ["a stop is never in doubt", X, "      unsure();\n      return [];", "      return [];", [ek, ss]],
  ["a builder that was not reached counts as stopped", X, "            sure = false;\n", "", [ek, ss]],
  ["a stop that never ends is not in doubt", X, "      aborted = true;\n      doubtfulStops += 1;\n      terminateTree();", "      terminateTree();", [ek, ss]],
  ["the leftovers of a builder are not killed", X, '  // Also when the child has ended: something it started may have ignored the SIGTERM.\n  signalGroup("SIGKILL");', "", [ek]],
  ["the chat says stopped although it is not sure", S, 'stopsInDoubt() > turn.doubt ? NOT_SURE : "The AI tools were stopped."', '"The AI tools were stopped."', [ss, on]],
  ["a hidden piece may be of any length", H, "if (piece.length > LONGEST || ", "if (", [hm, ap, qu]],
  ["a hidden piece may have any number of words", H, "words.length <= MOST_WORDS && ", "", [hm, ap, qu]],
  ["one listed word is enough", H, "words.every((w)", "words.some((w)", [hm, ap]],
  ["`!` may stand in a hidden piece", H, "\"'.,:;=()/_@<>${}+*-]*$/u", "\"'.,:;=()/_@<>${}+*!-]*$/u", [hm]],
  ["`admin` is harmless everywhere", H, "(address && LOGIN.test(w))", "LOGIN.test(w)", [hm]],
  ["a mark from earlier does not count", H, "if (TAKEN_OUT.test(text)) return true;", "", [hm, ap, qu]],
  ["the first verdict on a summary always holds", O, 'before?.hides_meaning === false && before.tldr?.join("\\n") === tldr.join("\\n") ? false : hidesMeaning(text)', "before?.hides_meaning === false ? false : hidesMeaning(text)", [ap, wo]],
  ["the verdict on the summary is not looked at", S, "return hidesText(judged ? ", "return hidesText(true ? ", [ap]],
  ["the hidden risks are not looked at", S, " || hidesText(status.risky_assumptions);", ";", [ap]],
  ["the chat does not say what the mark stands for (spec)", S, "    if (code !== null && MARK.test(L.join())) L.push(HARMLESS_TEXT);\n    L.push(await this.costNotes(status.seats", "    L.push(await this.costNotes(status.seats", [ap]],
  ["`rewrite` uses the old spec again", S, "    await rename(saved, `${saved}.refused-${randomUUID().slice(0, 8)}`);\n", "", [ap, wo]],
  ["`rewrite` works on any spec", S, "if (isRewrite(p.text) && this.gateHides(status))", "if (isRewrite(p.text))", [ap, wo]],
  ["`rewrite` is taken as a request in an empty chat", P, "return isRewrite(text) || ", "return ", [pr, ap]],
  ["ignored files are overwritten", C, "checkout --no-overwrite-ignore ${where}", "checkout ${where}", [ct, wo]],
  ["the branch moves back also when something was added", C, " ${target} ${tip}`)", " ${target}`)", [ct, wo]],
  ["an unfinished merge is not seen", C, "if (path !== null && existsSync(resolve(t.dir, path)))", "if (false)", [ct, wo]],
  ["half done: the way back is not known", C, "if (from !== undefined && ", "if (false && ", [ct, wo]],
  ["the name of the new branch may exist", C, "(await at(`refs/heads/${kept()}`)) !== null", "false", [ct, wo]],
  ["staged versions do not come back", C, "pop --index`)}`", "pop`)}`", [ct, wo]],
  ["the stash line takes .osa along", C, '":(exclude,top,glob).os[a]/**"', '":(exclude,top,glob).osx/**"', [ct, wo]],
  ["in a subfolder the stash line takes .osa along", C, `' ":(exclude,glob).os[a]/**"' : ""`, `'' : ""`, [ct, wo]],
  ["`$` in a folder name is not quoted", C, ': /[$`"\\\\!]/;', ': /["\\\\!]/;', [ct]],
  ["`right` is no answer to one question", P, "!(questions.length === 1 && SHORT_ANSWER.has(k))", "true", [pr, ap]],
  ["`right` is an answer with two questions", P, "questions.length === 1 && SHORT_ANSWER", "questions.length > 0 && SHORT_ANSWER", [pr]],
  ["a folder that cannot be written is not refused at once", F, "await access(dir, constants.W_OK);", "", [fc, on]],
];
const env = { ...process.env }; delete env["NODE_TEST_CONTEXT"];
for (const [i, [name, file, from, to, tests]] of D.entries()) {
  if (i % Number(shards) !== Number(shard)) continue;
  const path = join(dir, file), was = readFileSync(path, "utf8");
  if (was.split(from).length !== 2) { console.log(`NOT APPLIED  ${name} (${was.split(from).length - 1})`); continue; }
  writeFileSync(path, was.replace(from, () => to));
  try {
    const r = spawnSync(process.execPath, ["--test", "--test-reporter=tap", "--test-concurrency=2", ...tests], { cwd: dir, encoding: "utf8", timeout: 200_000, env });
    const ran = Number(/^# tests (\d+)/m.exec(r.stdout)?.[1] ?? 0), failed = [...r.stdout.matchAll(/^\s*not ok \d+ - (.*)$/gm)].map((m) => m[1]).filter((x) => !/\.test\.ts/.test(x));
    console.log(r.status === 0 && ran > 0 ? `SURVIVED     ${name}  (${ran} tests)` : `noticed      ${name}: ${r.status === null ? "time limit" : (failed[0] ?? "no test ran").slice(0, 110)}`);
  } finally { writeFileSync(path, was); }
}
