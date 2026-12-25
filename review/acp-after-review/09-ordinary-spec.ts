// Ordinary risks and plans that speak of tokens and passwords: is there an approval code? Usage: node 09-ordinary-spec.ts
import { atGate, paid, repo, say, short, startAgent } from "./kit.ts";
await Promise.all(["Uses JWT tokens: access (15 min) and refresh (7 days).", "Password: between 8 and 64 characters.", "Set API_KEY=your-key-here in the .env file.", "Passwords: stored as hashes."].map(async (risk) => {
  const h = await startAgent({ risky: true, risk }), dir = await repo(), id = await atGate(h, dir), t = h.seen(id).text();
  const n = Object.values(await paid(h)).reduce((a, b) => a + b, 0);
  console.log(`${JSON.stringify(risk)}: code ${/To build this, reply/.test(t)}; shown: ${short(/\[risky\][^\n]*|1\\?\.[^\n]*/.exec(t.slice(t.indexOf("Risky assumptions to decide")))?.[0] ?? "", 110)}; AI calls already paid for: ${n}`);
  await say(h, id, "reject"); const again = (await say(h, id, "please build tool 2, with that point written out in plain words")).text; console.log(`   after "reject" and a new request: ${/## The plan/.test(again) ? "a new plan; research and the spec are paid for again" : short(again)}`); await h.stop();
}));
process.exit(0);
