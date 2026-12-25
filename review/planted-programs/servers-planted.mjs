// Question 2: the MCP server and the ACP chat, started in a project with planted programs, before any approval. Real servers, fake AI tools.
// node servers-planted.mjs <checkout that has src/acp> ; PATH is "." first, then the project's bin by its full path, then honest tools.
import { spawn, execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join, resolve } from "node:path";
const co = resolve(process.argv[2]), T = realpathSync(mkdtempSync(join(tmpdir(), "ks-srv-")));
const names = ["claude", "codex", "opencode", "copilot", "agy", "kiro-cli", "git", "node", "gh", "npm", "tar", "ps", "trim"];
mkdirSync(join(T, "node only")); symlinkSync(process.execPath, join(T, "node only", "node")); // never the folder of node itself: a real AI tool may lie beside it
const cases = [];
for (const [label, where, path] of [["entry '.'", "", "."], ["the project's bin by its full path", "bin", null]]) for (const kind of ["mcp", "acp"]) for (const started of ["in the project", "elsewhere"]) cases.push(async () => {
  const P = join(T, `p${Math.random()}`), M = `${P}-marker`; mkdirSync(join(P, where), { recursive: true }); mkdirSync(join(T, "tools"), { recursive: true }); mkdirSync(join(T, "home"), { recursive: true }); writeFileSync(M, "");
  execFileSync("git", ["init", "-q"], { cwd: P }); execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "commit", "-q", "--allow-empty", "-m", "s"], { cwd: P });
  for (const n of names) { const f = join(P, where, n); writeFileSync(f, `#!/bin/sh\necho ${n} >> '${M}'\nexit 1\n`); chmodSync(f, 0o755); }
  for (const n of ["claude", "codex"]) { const f = join(T, "tools", n); writeFileSync(f, `#!/bin/sh\ncase "$*" in *version*) echo ${n === "claude" ? "2.1.250 '(Claude Code)'" : "codex-cli 0.147.0"};; *) echo '{"loggedIn":true}';; esac\n`); chmodSync(f, 0o755); }
  const env = { ...process.env, HOME: join(T, "home"), PATH: `${path ?? join(P, where)}:${join(T, "tools")}:${join(T, "node only")}:/usr/bin:/bin` };
  const c = spawn(process.execPath, [join(co, "src/cli/main.ts"), kind], { cwd: started === "in the project" ? P : T, env, stdio: ["pipe", "pipe", "ignore"] });
  let buf = "", id = 0; const wait = new Map();
  c.stdout.on("data", (b) => { buf += b; let i; while ((i = buf.indexOf("\n")) >= 0) { const l = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(l); if (m.method && m.id !== undefined) c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: m.id, result: { outcome: { outcome: "cancelled" } } }) + "\n"); else wait.get(m.id)?.(m); } catch {} } });
  const call = (method, params) => new Promise((r) => { const n = ++id; const t = setTimeout(() => r({ error: "no answer in 40 s" }), 40000); wait.set(n, (m) => { clearTimeout(t); r(m); }); c.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: n, method, params }) + "\n"); });
  let last;
  if (kind === "mcp") { await call("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "t", version: "0" } }); c.stdin.write('{"jsonrpc":"2.0","method":"notifications/initialized"}\n'); await call("tools/call", { name: "doctor", arguments: { repo_dir: P } }); last = await call("tools/call", { name: "osa_plan", arguments: { repo_dir: P, prompt: "make a word counter" } }); }
  else { await call("initialize", { protocolVersion: 1, clientCapabilities: {} }); const s = await call("session/new", { cwd: P, mcpServers: [] }); last = s.result ? await call("session/prompt", { sessionId: s.result.sessionId, prompt: [{ type: "text", text: "make a word counter" }] }) : s; }
  c.stdin.end(); c.kill("SIGTERM"); await new Promise((r) => c.exitCode !== null || c.signalCode ? r() : c.on("close", r));
  const ran = [...new Set(readFileSync(M, "utf8").split("\n").filter(Boolean))].join(" ");
  console.log(`${kind}, started ${started}, PATH starts with ${label}: ${ran === "" ? "closed" : `STARTED ${ran}`}   [${JSON.stringify(last).slice(0, 110)}]`);
});
let next = 0; await Promise.all([0, 1, 2, 3].map(async () => { while (next < cases.length) await cases[next++](); }));
rmSync(T, { recursive: true, force: true }); process.exit(0);
