// Child of 02-kill.ts and 03-two-processes.ts: one session of a run, metering every finished call to an append-only log BEFORE the pipeline sees the answer.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { FakeWorld } from "./kit.ts";
import { Meter, RUN, config, deps, model, opts, session } from "./kit.ts";
const [repo, log, mode, cap] = process.argv.slice(2) as [string, string, string, string];
class Logged extends Meter {
  override add(kind: "text" | "turns", sent: number, got: number): void {
    super.add(kind, sent, got);
    appendFileSync(log, `${String(Math.ceil(sent / 4) + Math.ceil(got / 4))}\n`);
  }
}
// A resume accepts the commits a killed turn left (the existing safety check asks a person for that; not part of this review).
const m = new Logged();
const w = new FakeWorld(repo, RUN);
const o = mode === "spec" ? { fromDraft: true } : mode === "resume" ? { fromDraft: true, fromSpec: true, resumeBuild: true, resumeAcceptHead: execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8" }).trim() } : {};
const s = await session(opts(repo, o), deps(w, config(cap === "none" ? null : Number(cap)), model(m, { delayMs: Number(process.env["DELAY"] ?? 8) }), m));
process.stdout.write(JSON.stringify({ exit: s.exit, ok: s.ok, text: s.text.slice(0, 200) }));
