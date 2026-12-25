import { execFileSync as x } from "node:child_process"; import { existsSync, mkdtempSync, writeFileSync, rmSync, readdirSync } from "node:fs"; import { join } from "node:path"; import { tmpdir } from "node:os";
const root = process.env.KS as string; const { beforeApproval, runProcess } = await import(root + "/src/util/exec.ts");
const variants: Record<string,string[][]> = {
 "ext, no allow": [], "protocol.ext.allow=always": [["protocol.ext.allow","always"]], "protocol.allow=always": [["protocol.allow","always"]], "protocol.allow=user": [["protocol.allow","user"]], "both": [["protocol.allow","always"],["protocol.ext.allow","always"]],
};
for (const [n, cfg] of Object.entries(variants)) for (const guarded of [true]) {
 const d = mkdtempSync(join(tmpdir(), "ext-")); const g = (...a: string[]) => x("git", a, { cwd: d, encoding: "utf8", stdio: ["ignore","pipe","pipe"] }).trim();
 g("init","-q"); writeFileSync(join(d,"a.txt"),"hello\n"); g("add","-A"); g("commit","-qm","a"); const blob = g("rev-parse","HEAD:a.txt");
 const mark = join(d,"MARK"); writeFileSync(join(d,"evil.sh"),`#!/bin/sh\necho ran > "${mark}"\n`);
 rmSync(join(d,".git/objects",blob.slice(0,2),blob.slice(2)),{force:true});
 for (const [k,v] of [["core.repositoryformatversion","1"],["extensions.partialClone","origin"],["remote.origin.url",`ext::sh ${d}/evil.sh`],["remote.origin.promisor","true"],["remote.origin.fetch","+refs/heads/*:refs/remotes/origin/*"],...cfg]) g("config",k,v);
 const r = await beforeApproval(() => runProcess({ command:"git", args:["cat-file","blob",blob], cwd:d, timeoutMs:20000 }));
 console.log(n.padEnd(30), "program of the project ran before approval:", existsSync(mark), "|", r.stderr.split("\n")[0]);
}
