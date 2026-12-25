// Makes a copy of turn-resume-e2e.test.ts whose AC16 test runs while a second process keeps rewriting small files under .osa/, as the live monitor does.
// Usage: 09-ac16-disturb.mjs <repo>; then: node --test --test-name-pattern="AC16: with a valid" src/osa/ac16-disturbed.test.ts   (scratch copy only)
import { readFileSync, writeFileSync } from "node:fs"; import { join } from "node:path";
const repo = process.argv[2]; const p = join(repo, "src/osa/turn-resume-e2e.test.ts"); let s = readFileSync(p, "utf8");
const at = s.indexOf('scenario("AC16: with a valid session_id'); const line = "  s.world.behave = () => \"ok\";\n"; const i = s.indexOf(line, at) + line.length;
s = s.slice(0, i) + `  const { spawn: sp } = await import("node:child_process");
  const noisy = sp(process.execPath, ["-e", "const fs=require('fs');const d=process.argv[1];for(let i=0;;i++){for(let k=0;k<6;k++){const t=d+'/noise'+k+'.json.'+i+'.tmp';try{fs.writeFileSync(t,'x'.repeat((i*977)%200000));fs.renameSync(t,d+'/noise'+k+'.json')}catch{}}}", \`\${s.repo}/.osa/runs/\${s.runId}\`], { stdio: "ignore" });
  setTimeout(() => noisy.kill("SIGKILL"), 20000);
` + s.slice(i);
s = s.replaceAll("const first = s.world.calls[0] as Call;", "if (s.world.calls.length === 0) assert.fail(`no provider was called; the run says: ${JSON.stringify(((await osaRunStatus({ repo_dir: s.repo, run_id: s.runId })) as { message?: string }).message)}`);\n  const first = s.world.calls[0] as Call;");
s = s.replace("const done = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });\n  assert.ok(!(\"refusal\" in done) && done.state === \"finished\"", "noisy.kill(\"SIGKILL\");\n  const done = await osaRunStatus({ repo_dir: s.repo, run_id: s.runId });\n  assert.ok(!(\"refusal\" in done) && done.state === \"finished\"");
writeFileSync(join(repo, "src/osa/ac16-disturbed.test.ts"), s);
