// Asks the judge, through the same stand-in for `claude` that records every other call. The judge gets no tools and an empty folder.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADAPTER_REGISTRY } from "../../../src/adapters/registry.ts";
import { makeTextCall } from "../../../src/dispatch/text-call.ts";
import type { TextCapableAdapter } from "../../../src/ports/text-provider.ts";
import type { JudgedDocument } from "./blind.ts";
import { callsUsd, readCalls } from "./calls.ts";
import { assertNoOutsideTrouble, installShim } from "./cell.ts";
import type { Engine } from "./cell.ts";
import { buildJudgePrompt, checkAnswers, parseJudgeReply, questionsFor } from "./grade.ts";
import type { Checklist, Grade, RequestDef } from "./types.ts";

/** The product's own Claude adapter with every tool taken away. */
function toolless(): TextCapableAdapter {
  const base = ADAPTER_REGISTRY["claude-code"] as TextCapableAdapter;
  return Object.assign(Object.create(base) as TextCapableAdapter, {
    buildTextInvocation: (req: Parameters<TextCapableAdapter["buildTextInvocation"]>[0]) => {
      const inv = base.buildTextInvocation(req);
      const at = inv.args.indexOf("--tools");
      if (at < 0) throw new Error("the claude adapter no longer passes --tools, so the judge's tools cannot be taken away");
      return { ...inv, args: inv.args.map((a, i) => (i === at + 1 ? "" : a)) };
    },
  });
}

/** One judge pass over one document. A reply that cannot be read is asked for once more; a second one is an error (never a grade). */
export async function judge(o: { readonly engine: Engine; readonly request: RequestDef; readonly checklist: Checklist; readonly doc: JudgedDocument; readonly key: string; readonly pass: 1 | 2; readonly seed: string; readonly callsDir: string }): Promise<Grade> {
  rmSync(o.callsDir, { recursive: true, force: true });
  const questions = questionsFor(o.checklist, `${o.seed}|${o.key}|${String(o.pass)}`);
  const cwd = mkdtempSync(join(tmpdir(), "reading-"));
  const restore = installShim(o.engine, o.callsDir, "", { ...o.engine.fake, request: o.request.id, repeat: 0, arm: "judge" });
  const started = Date.now();
  try {
    const call = makeTextCall({ adapters: { "claude-code": toolless() } });
    let refusal: string | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const r = await call("claude-code", { prompt: buildJudgePrompt(o.request.text, o.doc, questions, refusal), cwd, timeoutMs: 900_000, tier: "verification-grade", webSearch: false, modelOverride: o.engine.model }, "judge");
      const calls = readCalls(o.callsDir);
      assertNoOutsideTrouble(calls);
      try {
        if (r.outcome.text === null) throw new Error(r.outcome.failure?.message ?? "no reply");
        const answers = checkAnswers(o.checklist, o.doc, parseJudgeReply(r.outcome.text, questions));
        return { key: o.key, pass: o.pass, answers, usd: callsUsd(calls), wallMs: Date.now() - started };
      } catch (err) {
        refusal = err instanceof Error ? err.message : String(err);
      }
    }
    throw new Error(`the judge's reply for ${o.key} (pass ${String(o.pass)}) could not be used twice: ${refusal ?? ""}`);
  } finally {
    restore();
    rmSync(cwd, { recursive: true, force: true });
  }
}
