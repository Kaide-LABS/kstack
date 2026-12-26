// The chat's last message of a run, for a person who does not program: what was made, where it is, how to try it and whether the tests passed, then only
// what needs their attention. Ids, hashes and internal marks go into a file the message names, never into the message.

import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { plainStop, renderOsaRunReport, type OsaRunReport } from "../osa/pipeline.ts";
import { aboutJoinedTests, aboutOwnWork, INTERNAL_MARK, testsSentence } from "../osa/for-a-person.ts";
import { howToTry, type HowToTry } from "../osa/how-to-try.ts";
import { FINDING_WORDS } from "../premortem/premortem.ts";
import { writeDurably } from "../dispatch/turn-ledger.ts";
import { endOfRun, forChat } from "./chat-text.ts";
import { codeBlock, inline, withCommands } from "./quote.ts";

const read = (path: string): Promise<string> => readFile(path, "utf8").catch(() => "");

/** The plan's own first line of its summary. */
async function whatWasMade(cwd: string, report: OsaRunReport): Promise<string> {
  const prd = report.prd_path === null ? "" : await read(resolve(cwd, report.prd_path));
  const line = /^## TL;DR\s*\n- (.+)$/m.exec(prd)?.[1]?.trim() ?? "";
  return line === "" ? "The project you asked for is built." : `Built: ${inline(line)}`;
}

const after = (warnings: readonly string[], words: string): string[] => warnings.filter((w) => w.startsWith(`${words}: `)).map((w) => w.slice(words.length + 2));

/** What happened to the person's own files and commits, in full. */
const ownWork = (report: OsaRunReport): string[] => report.warnings.flatMap((w) => aboutOwnWork("note", w) ?? []).map((w) => withCommands(forChat(w)));
/** The common tests of two builders' halves that were made weaker or switched off. The same sentence about two phases is said once. */
const joinedTests = (report: OsaRunReport): string[] => [...new Set(report.warnings.flatMap((w) => aboutJoinedTests("note", w) ?? []).map((w) => inline(forChat(w))))];
const attentionList = (items: readonly string[]): string[] => (items.length === 0 ? [] : [`**What needs your attention:**\n${items.map((a) => `- ${a.replaceAll("\n", "\n  ")}`).join("\n")}`]);

function needsAttention(report: OsaRunReport): string[] {
  const out = ownWork(report);
  out.push(...after(report.warnings, FINDING_WORDS.open).map((claim) => `A second AI found a problem that is still there: ${inline(claim)}`));
  out.push(...joinedTests(report));
  const check = report.agents?.application;
  if (check != null && check.could_not_run !== null) out.push("The final check, trying the finished project against what you asked for, could not be carried out.");
  if (report.warnings.some((w) => w.startsWith("The application check is switched off"))) out.push("Nobody tried the finished project against what you asked for: that check is switched off.");
  out.push(...report.warnings.filter((w) => w.startsWith("Something that looks like a password or key")));
  return out;
}

/** Writes the full report where the message can point at it, and returns that place; null when it could not be written. */
async function writeDetails(cwd: string, osa: string, runId: string, report: OsaRunReport): Promise<string | null> {
  try {
    await writeDurably(join(osa, "runs", runId, "details.txt"), endOfRun(renderOsaRunReport(report)));
    return `.osa/runs/${runId}/details.txt`;
  } catch {
    return null;
  }
}

function whereTheRestIs(report: OsaRunReport, details: string | null): string {
  const summary = report.summary_path === null ? null : `everything else is in \`${report.summary_path}\``;
  const technical = details === null ? null : `the details for an engineer are in \`${details}\``;
  const parts = [summary, technical].filter((p) => p !== null);
  if (parts.length === 0) return "";
  const text = parts.join(", and ");
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

function tryIt({ command, yourFile }: HowToTry): string {
  if (command === null) return "For how to try it, see its `README.md`.";
  const own = yourFile === null ? "" : `\n\nPut the name of a file of your own in place of \`${yourFile}\`: there is no such file in that folder.`;
  return `To try it, open a terminal in that folder and run (the example from its README):\n\n${codeBlock(command)}${own}`;
}

export async function finishedMessage(cwd: string, osa: string, runId: string, report: OsaRunReport): Promise<string> {
  const how = await howToTry(cwd);
  const attention = needsAttention(report);
  const rest = whereTheRestIs(report, await writeDetails(cwd, osa, runId, report));
  return [
    "## Finished",
    `${await whatWasMade(cwd, report)} It is in ${cwd.includes("`") ? inline(cwd) : `\`${cwd}\``}.`,
    ...(how === null ? [] : [tryIt(how)]),
    testsSentence(report.tests),
    ...attentionList(attention),
    ...(rest !== "" ? [rest] : []),
  ].join("\n\n");
}

/** The message of a run that did not finish, without the step that comes next (the session adds it). */
export async function stoppedMessage(cwd: string, osa: string, runId: string, report: OsaRunReport): Promise<string> {
  const own = report.problems.flatMap((p) => aboutOwnWork("stop", p) ?? aboutJoinedTests("stop", p) ?? []).map((p) => withCommands(forChat(p)));
  const said = report.problems.map((p) => forChat(p).trim()).filter((p) => p !== "");
  const plain = said.filter((p) => !INTERNAL_MARK.test(p)).slice(0, 5);
  const reason =
    report.paused_after_phase != null
      ? `The build paused after phase ${String(report.paused_after_phase)}.`
      : own.length > 0
        ? own.join("\n\n")
        : plain.length > 0
          ? plain.map((p) => inline(p.slice(0, 600))).join("\n\n")
          : forChat(plainStop(report.problems, report.exit_code));
  const rest = whereTheRestIs(report, await writeDetails(cwd, osa, runId, report));
  return ["## Stopped before the end", reason, "Work already saved stays in the folder.", ...attentionList([...ownWork(report), ...joinedTests(report)]), ...(rest !== "" ? [rest] : [])].join("\n\n");
}
