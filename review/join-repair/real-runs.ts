// Real chat (acp), terminal and MCP runs with fake AI tools on a project whose .git/config names a program under a name that is not valid UTF-8.
// The planted program only writes a mark. `KS=<copy of the repository> DOOR=filter|hook|control node real-runs.ts`
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs"; import { join } from "node:path"; import { mkdtempSync } from "node:fs"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const door = process.env.DOOR ?? "filter";
const k = await import(root + "/src/acp/client-kit.test.ts");
const b = (...p: (string | number)[]) => Buffer.concat(p.map((x) => (typeof x === "number" ? Buffer.from([x]) : Buffer.from(x))));
const name = door === "control" ? b("evil") : b(0xff);
async function project(): Promise<{ dir: string; count: () => number }> {
  const dir = await k.repo(); writeFileSync(join(dir, "a.txt"), "hello\n"); k.git(dir, "add", "-A"); k.git(dir, "commit", "-qm", "a");
  const mark = join(mkdtempSync(join(tmpdir(), "mark-")), "MARK"), evil = join(dir, ".git", "evil.sh");
  writeFileSync(evil, `#!/bin/sh\necho ran >> "${mark}"\ncat\n`, { mode: 0o755 });
  if (door === "hook") appendFileSync(join(dir, ".git/config"), b('[hook "', ...[name], `"]\n\tcommand = ${evil}\n\tevent = post-index-change\n\tevent = pre-commit\n\tevent = reference-transaction\n`));
  else {
    appendFileSync(join(dir, ".git/config"), b('[filter "', name, `"]\n\tclean = ${evil}\n`));
    mkdirSync(join(dir, ".git/info"), { recursive: true }); writeFileSync(join(dir, ".git/info/attributes"), b("*.txt filter=", name, "\n"));
  }
  utimesSync(join(dir, "a.txt"), new Date(1), new Date(1)); // as after copying the folder
  rmSync(mark, { force: true });
  return { dir, count: () => (existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n").length : 0) };
}
{
  const p = await project(); const h = await k.startAgent({});
  try {
    const id = await h.open(p.dir); await k.say(h, id, "make me a word counter"); const a = p.count(); const g = await k.go(h, id);
    console.log(`${door} chat: starts after the plan ${a}, when the approval is asked ${p.count()}, approval asked: ${/To build this, reply/.test(g.text)}`);
  } finally { await h.stop(); }
}
const fakes = await import(root + "/src/acp/fakes.test.ts");
const scenario = () => ({ dir: mkdtempSync(join(tmpdir(), "scn-")) });
{
  const p = await project(); const { runOsaCommand } = await import(root + "/src/osa/pipeline.ts");
  const s = scenario(); const deps = await fakes.fakeToolDeps(s);
  let asked = -1; const io = { show: () => {}, edit: async () => {}, choose: async () => { asked = p.count(); return "cancel"; } };
  const r = await runOsaCommand({ prompt: "make me a word counter", files: [], repoDir: p.dir, yes: false, json: false }, { ...deps.pipeline, interactive: true, io }).catch((e: Error) => ({ error: e.message }));
  console.log(`${door} terminal: starts when the lock is asked ${asked}, at the end ${p.count()} | ${JSON.stringify(r).slice(0, 80)}`);
}
{
  const p = await project(); const need = (m: string) => import(root + "/node_modules/@modelcontextprotocol/sdk/dist/esm/" + m);
  const { McpServer } = await need("server/mcp.js"); const { Client } = await need("client/index.js"); const { InMemoryTransport } = await need("inMemory.js");
  const { registerOsaTools } = await import(root + "/src/mcp/tools/osa.ts");
  const s = scenario(); const server = new McpServer({ name: "osa", version: "0" }); registerOsaTools(server, await fakes.fakeToolDeps(s));
  const client = new Client({ name: "c", version: "0" }); const [x, y] = InMemoryTransport.createLinkedPair(); await Promise.all([server.connect(x), client.connect(y)]);
  const call = async (n: string, args: unknown) => (await client.callTool({ name: n, arguments: args }, undefined, { timeout: 120_000 }));
  const r = await call("osa_plan", { prompt: "make me a word counter", repo_dir: p.dir }); const a = p.count();
  const id = (r.structuredContent as { run_id?: string } | undefined)?.run_id;
  console.log(`${door} mcp osa_plan: starts ${a} | run ${id !== undefined} | ${JSON.stringify(r.content).slice(0, 200)}`);
  const sha = (r.structuredContent as { plan_sha256?: string } | undefined)?.plan_sha256;
  if (id !== undefined) {
    await call("osa_spec", { run_id: id, repo_dir: p.dir, plan_sha256: sha, decision: "go" });
    let st: any; for (let i = 0; i < 120; i++) { st = await call("osa_status", { run_id: id, repo_dir: p.dir }); if (/spec_sha256|"failed"|"errored"/.test(JSON.stringify(st.structuredContent))) break; await new Promise((z) => setTimeout(z, 500)); }
    console.log(`${door} mcp spec shown for approval: ${/spec_sha256/.test(JSON.stringify(st.structuredContent))}, starts ${p.count()}`);
  }
  await client.close();
}
process.exit(0);
