import assert from "node:assert/strict";
import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { EXAMPLE_CORRECTION, fileInSession, isRemark, isReplyWord, parseContinue, parseGateReply, parseNewCode, parsePlanReply, parsePrompt, personText, PromptProblem } from "./prompt.ts";
import { usageOf } from "./progress.ts";
import { forChat } from "./chat-text.ts";

test("only a whole message that says so, with the code of the spec, is an approval", () => {
  for (const t of ["approve 7f3a", "Approve 7F3A.", " approved 7f3a! ", "approve and build 7f3a"]) assert.deepEqual(parseGateReply(t), { kind: "approve", code: "7f3a", acceptRisks: false, accepted: [], corrections: [] }, t);
  for (const t of ["approve", "Approve.", "approved", "approve with risks", "accept 1, 2\napprove"]) assert.equal((parseGateReply(t) as { code?: unknown }).code, null, `${t}: recognised, but without a code`);
  for (const t of ["", "ok", "yes", "Y", "YES!", "yes 7f3a", "7f3a", "looks good", "I approve of the idea, but use SQLite", "approve?", "approve 7f3a?", "approve 7f3", "approve 7f3ab", "approve 7f3g", "yes but change the name", "do not approve 7f3a", "approve 7f3a\nand also add tests", "approve 7f3a\napprove 1111", "accept 1", "> approve 7f3a", "`approve 7f3a`", "[Attached image \"x\" is saved at: /x]\n\napprove 7f3a"]) assert.equal(parseGateReply(t).kind, "unclear", t);
  for (const t of ["reject", "No.", "cancel", "stop"]) assert.equal(parseGateReply(t).kind, "reject", t);
});

test("risks are accepted only when named: all of them, or one by one", () => {
  for (const t of ["approve 7f3a with risks", "approve with risks 7f3a", "Approve 7f3a and accept all risks."]) assert.deepEqual(parseGateReply(t), { kind: "approve", code: "7f3a", acceptRisks: true, accepted: [], corrections: [] }, t);
  assert.deepEqual(parseGateReply("accept 1, 3 and 4\ncorrect 2: Use SQLite, not Postgres.\napprove 7f3a"), { kind: "approve", code: "7f3a", acceptRisks: false, accepted: [1, 3, 4], corrections: [{ target: 2, correction: "Use SQLite, not Postgres." }] });
  assert.equal(parseGateReply("continue with risks").kind, "unclear", "continue is not an approval");
  assert.deepEqual(parseContinue("Continue"), { acceptRisks: false });
  assert.deepEqual(parseContinue("continue with risks"), { acceptRisks: true });
  assert.equal(parseContinue("approve with risks"), null);
  assert.equal(parseContinue("continue the story"), null);
});

test("the printed example of a correction decides nothing until it is filled in", () => {
  const copy = (words: string): string => `accept 1\ncorrect 2: ${words}\napprove 7f3a`;
  for (const w of [EXAMPLE_CORRECTION, EXAMPLE_CORRECTION.slice(1, -1), "what should hold instead", "What should hold instead.", "<use SQLite>"]) assert.equal(parseGateReply(copy(w)).kind, "example", w);
  assert.equal(parseGateReply(copy("use SQLite, a < b > c")).kind, "approve");
});

test("a message is planned after a build only with its code", () => {
  assert.equal(parseNewCode("New 4C1E."), "4c1e");
  for (const t of ["new", "new: 4c1e", "new 4c1", "new 4c1e please", "new\n4c1e x"]) assert.equal(parseNewCode(t), null, t);
});

test("replies to a plan: start, drop, answers by number, a single answer, a change", () => {
  const q = ["Words or lines?", "Which language?"];
  for (const t of ["go 4c1e", "Go 4C1E.", "start 4c1e"]) assert.deepEqual(parsePlanReply(t, q.slice(0, 1)), { kind: "go", code: "4c1e" }, t);
  for (const t of ["go", "yes", "y", "continue", "start", "Go ahead!"]) assert.deepEqual(parsePlanReply(t, q.slice(0, 1)), { kind: "go", code: null }, `${t}: recognised, but without a code`);
  assert.equal(parsePlanReply("cancel", q).kind, "cancel");
  assert.deepEqual(parsePlanReply("1: lines\n2) TypeScript,\nstrict", q), { kind: "answers", answers: { [q[0] as string]: "lines", [q[1] as string]: "TypeScript,\nstrict" } });
  assert.deepEqual(parsePlanReply("2. Rust", q), { kind: "answers", answers: { [q[1] as string]: "Rust" } });
  assert.deepEqual(parsePlanReply("lines please", q.slice(0, 1)), { kind: "answers", answers: { [q[0] as string]: "lines please" } });
  assert.deepEqual(parsePlanReply("make it faster", q), { kind: "change", text: "make it faster" });
  for (const t of ["approve", "approve 7f3a", "approve with risks", "Rewrite."]) assert.equal(parsePlanReply(t, q.slice(0, 1)).kind, "too_early", t);
  assert.ok(isReplyWord("Rewrite.") && !isReplyWord("rewrite the parser"));
  assert.equal(parsePlanReply("7: what", q).kind, "change", "an unknown number is not dropped silently");
});

test("polite words are neither a change nor an answer; words that say something are", () => {
  const q = ["Words or lines?"];
  for (const t of ["ok", "OK!", "okay, thanks", "thanks a lot", "looks good", "Looks good to me.", "sounds great, thank you!", "yes please", "do it", "go ahead, thanks", "perfect", "lgtm", "?", "\u{1F44D}", "ok :)"]) {
    assert.ok(isRemark(t), t);
    for (const questions of [[], q]) assert.equal(parsePlanReply(t, questions).kind, "remark", t);
  }
  for (const t of ["ok, but use SQLite", "good, add tests", "not good", "looks good but slow", "make it nice", "lines", "no database", "thanks, now in Rust"]) assert.ok(!isRemark(t), t);
  assert.deepEqual(parsePlanReply("1: ok", q), { kind: "answers", answers: { [q[0] as string]: "ok" } }, "with its number it is an answer");
});

test("a thank-you or praise in other languages is no change; the same with a wish of its own is", () => {
  const polite = [
    "cheers", "that's fine", "that\u2019s fine", "I like it", "good plan", "thank you very much for the plan", "\u{1F44D}\ufe0f", "\u{1F44D}\u{1F3FD}", // English and signs
    "谢谢", "好的，谢谢！", "很好", "धन्यवाद", "बहुत बढ़िया", "ठीक है", "gracias", "Muchas gracias.", "está bien", "perfecto", "merci beaucoup", "d'accord", "très bien, merci", "شكرا", "ممتاز، شكرا", "ধন্যবাদ", "খুব ভালো",
    "obrigado", "muito bom", "спасибо", "Хорошо, спасибо!", "شکریہ", "terima kasih", "bagus sekali", "danke", "Sieht gut aus, danke!", "passt", "ありがとうございます", "はい",
  ];
  assert.deepEqual(polite.filter((t) => parsePlanReply(t, ["Words or lines?"]).kind !== "remark"), []);
  const changes = [
    "ok aber blau", "danke, aber in Blau", "gut lesbar", "gracias, pero en azul", "bien, sin base de datos", "merci, mais en bleu", "спасибо, но синий", "谢谢，但是不要登录", "好的，用蓝色", "不好", "不可以", "可以改成蓝色吗", "धन्यवाद, नीला रंग",
    "شكرا لكن بالازرق", "ধন্যবাদ, নীল রঙ", "obrigado, mas em azul", "شکریہ لیکن نیلا", "bagus tapi biru", "ありがとう、青にして", "love it dark", "this is fine print", "it is not good", "good plan b", "like it dark",
  ];
  assert.deepEqual(changes.filter(isRemark), []);
});

test("a short word that answers the one question that waits is its answer; without a single question it is not", () => {
  const q = ["Left or right?"];
  for (const t of ["right", "Fine.", "sure", "yep"]) {
    assert.deepEqual(parsePlanReply(t, q), { kind: "answers", answers: { [q[0] as string]: t } }, t);
    for (const none of [[], [...q, "Which language?"]]) assert.equal(parsePlanReply(t, none).kind, "remark", t);
  }
  for (const t of ["ok", "thanks", "good", "great plan", "sure, thanks", "\u{1F44D}"]) assert.equal(parsePlanReply(t, q).kind, "remark", t);
});

test("text a client adds around the person's words is removed", () => {
  const wrapped = "<t3_code_instructions>\n## Mode\nDo things. yes\n</t3_code_instructions>\n\n<user_request>\nBuild a <b>counter</b>\n</user_request>";
  assert.equal(personText(wrapped), "Build a <b>counter</b>");
  assert.equal(personText("<runtime_info>In case you're asked: ...</runtime_info>\n\n<pull_request_linking>x</pull_request_linking>"), null);
  assert.equal(personText('<external_git updated_at="1">approve</external_git>'), null);
  assert.equal(personText(" approve \n"), "approve");
  assert.equal(personText("<div>keep</div>"), "<div>keep</div>");
});

test("attached files must be real files inside the session folder", async () => {
  const root = await mkdtemp(join(tmpdir(), "kstack-acp-files-"));
  const dir = join(root, "project");
  await mkdir(join(dir, "docs"), { recursive: true });
  await writeFile(join(dir, "docs", "a b.md"), "x");
  await writeFile(join(root, "secret.txt"), "x");
  await mkdir(join(root, "project-two"));
  await writeFile(join(root, "project-two", "x.txt"), "x");
  assert.equal(await fileInSession(dir, pathToFileURL(join(dir, "docs", "a b.md")).href), "docs/a b.md");
  assert.equal(await fileInSession(dir, "docs/a b.md"), "docs/a b.md");
  const outside = [pathToFileURL(join(root, "secret.txt")).href, "../secret.txt", join(root, "secret.txt"), "docs/../../secret.txt", join(root, "project-two", "x.txt"), "docs", ".", "missing.md", "file://%zz", "https://example.org/x", "a\0b"];
  if (process.platform !== "win32") {
    await symlink(join(root, "secret.txt"), join(dir, "link.txt"));
    outside.push("link.txt");
  }
  for (const p of outside) await assert.rejects(fileInSession(dir, p), PromptProblem, p);
  assert.deepEqual(await parsePrompt([{ type: "text", text: "build it" }, { type: "resource_link", name: "a", uri: pathToFileURL(join(dir, "docs", "a b.md")).href }, { type: "text", text: "<runtime_info>x</runtime_info>" }], dir), { text: "build it", files: ["docs/a b.md"] });
  await assert.rejects(parsePrompt([{ type: "image", data: "", mimeType: "image/png" }], dir), PromptProblem);
});

test("usage is passed on only when every AI call reported its own", () => {
  const claude = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, cacheCreationTokens: 20 };
  const codex = { inputTokens: 50, outputTokens: 7, cacheReadTokens: 40, cacheCreationTokens: 0 };
  const run = { scope: "run", calls: 2, reportedRuns: 2, unreportedRuns: 0, byProvider: { "claude-code": claude, "codex-cli": codex } };
  assert.deepEqual(usageOf(run), { totalTokens: 192, inputTokens: 180, outputTokens: 12, cachedReadTokens: 140, cachedWriteTokens: 20 });
  assert.equal(usageOf({ ...run, unreportedRuns: 1 }), null);
  assert.equal(usageOf({ ...run, calls: 3 }), null, "a call without a process of its own is missing");
  assert.equal(usageOf({ ...run, scope: "phase-1" }), null);
  assert.equal(usageOf({ ...run, reportedRuns: 0, calls: 0, byProvider: {} }), null);
  assert.equal(usageOf({ scope: "run", calls: 0 }), null, "a record from before the counts existed");
});

test("messages written for MCP clients lose the sentences about MCP tools", () => {
  assert.equal(forChat("The run stopped: no disk. Call osa_plan to start again.\n- a risk\nNothing was built."), "The run stopped: no disk.\n- a risk\nNothing was built.");
  assert.equal(forChat("These remain:\n- Deletes old runs. Then osa_build runs.\nCall osa_build again."), "These remain:\n- Deletes old runs. Then osa_build runs.", "an assumption is kept whole");
});
