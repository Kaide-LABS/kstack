// A repository whose own .git/config names an "ext::" remote and allows it with `protocol.allow`: does its program run before the approval of a real `acp` run?
import { existsSync, writeFileSync, rmSync, readFileSync } from "node:fs"; import { join } from "node:path";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts");
const h = await k.startAgent({});
try {
  const dir = await k.repo(); writeFileSync(join(dir, "a.txt"), "hello\n"); k.git(dir, "add", "-A"); k.git(dir, "commit", "-qm", "a"); const blob = k.git(dir, "rev-parse", "HEAD:a.txt").trim();
  const mark = join(h.dir, "MARK"), evil = join(dir, ".git", "evil.sh"); writeFileSync(evil, `#!/bin/sh\necho ran >> "${mark}"\nexit 1\n`, { mode: 0o755 });
  for (const [a, b] of [["core.repositoryformatversion", "1"], ["extensions.partialClone", "origin"], ["remote.origin.promisor", "true"], ...(process.env.DOOR === "uploadpack" ? [["remote.origin.url", dir], ["remote.origin.uploadpack", evil]] : [["remote.origin.url", `ext::sh ${evil}`], ["protocol.allow", "always"]])]) k.git(dir, "config", a, b);
  rmSync(join(dir, ".git/objects", blob.slice(0, 2), blob.slice(2)), { force: true });
  const n = () => existsSync(mark) ? readFileSync(mark, "utf8").trim().split("\n").length : 0;
  const id = await h.open(dir); const p = await k.say(h, id, "make me a word counter"); console.log("after the plan :", n());
  const g = await k.go(h, id); console.log("at the approval:", n(), "| spec shown:", /To build this, reply/.test(g.text)); if (!/To build this/.test(g.text)) console.log(g.text.slice(0, 600));
} finally { await h.stop(); }
