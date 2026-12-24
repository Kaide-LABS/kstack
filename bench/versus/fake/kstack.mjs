#!/usr/bin/env node
// A pretend KStack for quick runs of the test's own machinery: it starts the same kinds of sessions as the real program (intake, spec, builder twice,
// reviewer) through the `claude` on PATH and does nothing else. The test suite also runs the REAL KStack program with the pretend claude once.
import { spawnSync } from "node:child_process";

const ask = (input) => spawnSync("claude", ["-p", "--output-format", "json", "--model", process.env.CLW_MODEL], { input, encoding: "utf8" });
const steps = ["OSA intake. Turn it into a TL;DR and a baby PRD", "OSA spec. === PHASE_1_SPEC.MD ===", "BUILD", "BUILD", "OSA pre-mortem agent"];
for (const s of steps) {
  const r = ask(s === "BUILD" ? "build it" : s);
  if (r.status !== 0) {
    console.log(JSON.stringify({ ok: false, exit_code: 11, problems: [`a session ended with code ${r.status}`] }));
    process.exit(11);
  }
}
console.log(JSON.stringify({ ok: true, exit_code: 0, problems: [] }));
