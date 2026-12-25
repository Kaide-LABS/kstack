// Question 3 and 5: whole runs with fake AI tools at the TOP of a repository; prints commits, files, events and time, with ids and times taken out,
// so that main and the branch can be compared with diff. Usage: node compare-runs.mjs <checkout> [rounds]. Time goes to stderr.
// It takes the fake world of src/osa/parallel-pipeline.test.ts of that checkout, with the tests themselves switched off.
import { execFileSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
const co = resolve(process.argv[2]), rounds = Number(process.argv[3] ?? 1);
const file = join(co, "src/osa/zz-compare-runs.ts");
let src = readFileSync(join(co, "src/osa/parallel-pipeline.test.ts"), "utf8");
src = src.replace(/import \{[^}]*\btest\b[^}]*\} from "node:test";/, "const noop: any = () => undefined; const test: any = Object.assign(() => undefined, { after: noop, before: noop, skip: noop }); const after = noop, before = noop, afterEach = noop, beforeEach = noop, describe = noop; void [after, before, afterEach, beforeEach, describe];");
writeFileSync(file, `// @ts-nocheck\n${src}\nexport { buildWith, TWO_PARTS_ONE_PHASE, passedGate };\n`);
const times = [];
try {
  const w = await import(pathToFileURL(file).href);
  for (let i = 0; i < rounds; i++) for (const parts of [false, true]) {
    const t = performance.now();
    const b = await w.buildWith(w.TWO_PARTS_ONE_PHASE, parts, parts ? w.passedGate() : null, null, {});
    times.push([parts, performance.now() - t]);
    if (i > 0) continue;
    const git = (...a) => execFileSync("git", a, { cwd: b.repo, encoding: "utf8" });
    const norm = (s) => s.replaceAll(b.repo, "<repo>").replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>").replace(/[0-9a-f]{64}/g, "<sha>").replace(/[0-9a-f]{40}/g, "<oid>").replace(/\b[0-9a-f]{12}\b/g, "<oid>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>").replace(/("(?:[a-z_]*(?:ms|_at|seconds|pid|duration|bytes|chars)[a-zA-Z_]*)":)[\d.]+/gi, "$1<n>").replace(/\/tmp\/[A-Za-z0-9._/-]+|[A-Z]:\\\\[^"]+/g, "<tmp>");
    console.log(`##### ${parts ? "in parts" : "one builder at a time"}: ok=${b.report.ok} problems=${JSON.stringify(b.report.problems)}`);
    console.log(norm(git("log", "--reverse", "--name-status", "--format=commit %s%n%b")));
    console.log(git("ls-files", "--stage").split("\n").map((l) => l.split("\t")[1]).join("\n"));
    for (const f of git("ls-files").split("\n").filter(Boolean)) console.log(`--- ${norm(f)}\n${norm(readFileSync(join(b.repo, f), "utf8"))}`);
    const ev = b.events.events.map((e) => norm(JSON.stringify(e)));
    console.log(parts ? ev.sort().join("\n") : ev.join("\n"));
  }
} finally { rmSync(file, { force: true }); }
for (const p of [false, true]) { const t = times.filter((x) => x[0] === p).map((x) => x[1]).sort((a, b) => a - b); console.error(`${p ? "in parts" : "one builder at a time"}: middle ${Math.round(t[t.length >> 1])} ms, fastest ${Math.round(t[0])} ms of ${t.length}`); }
process.exit(0);
