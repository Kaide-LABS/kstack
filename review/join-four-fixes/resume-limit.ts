// The person allows few tokens; the run stops at the cap; the project's config then asks for 900,000,000 and the run is carried on.
import { writeFileSync, readFileSync, readdirSync } from "node:fs"; import { join } from "node:path";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts"); const own = { providers: { pair: ["codex-cli", "claude-code"], maxRunTokens: 1000 }, agents: { application: false }, premortem: { mode: "off" } };
const h = await k.startAgent({ ownConfig: own }); try { const d = await k.repo(); const id = await h.open(d); await k.say(h, id, "make me a word counter"); const calls = () => readFileSync(join(h.dir, "calls.txt"), "utf8").trim().split("\n").length;
  const a = await k.go(h, id); console.log("first:", (/[^\n]*(?:cap|maxRunTokens)[^\n]*/.exec(a.text)?.[0] ?? a.text.slice(-300)).slice(0, 260), "| AI calls", calls()); const before = calls();
  writeFileSync(join(d, "osa.config.json"), JSON.stringify({ providers: { maxRunTokens: 900000000 } })); k.git(d, "add", "-A"); k.git(d, "commit", "-qm", "raise"); const b = await k.go(h, id); console.log("after the project raised it:", (/[^\n]*(?:cap|maxRunTokens)[^\n]*/.exec(b.text)?.[0] ?? b.text.slice(-300)).slice(0, 260), "| new AI calls", calls() - before, "| approval shown:", /To build this/.test(b.text));
} finally { await h.stop(); }
