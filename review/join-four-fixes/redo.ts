import { writeFileSync, mkdirSync, readFileSync } from "node:fs"; import { join } from "node:path";
const root = process.env.KS as string; const k = await import(root + "/src/acp/client-kit.test.ts"); process.env.REV_REDO = "1"; const h = await k.startAgent({});
try {
  const top = await k.repo(); const dir = process.env.TOP === "1" ? top : join(top, "pkg"); mkdirSync(join(top, "pkg")); writeFileSync(join(top, "pkg", "README.md"), "p\n"); writeFileSync(join(top, "beside.txt"), "first\n"); k.git(top, "add", "-A"); k.git(top, "commit", "-qm", "start");
  const id = await k.atGate(h, dir); const r = await k.approve(h, id);
  console.log(process.env.TOP === "1" ? "top:" : "subfolder:", /FINISHED OK/.test(r.text) ? "FINISHED OK" : /First problem: ([^\n]{0,500})/.exec(r.text)?.[1]);
  console.log("person's commit on the branch:", k.git(top, "log", "--format=%s").includes("the person's commit"), "| file:", JSON.stringify(readFileSync(join(top, "beside.txt"), "utf8")), "| status:", JSON.stringify(k.git(top, "status", "--porcelain")), "| told:", /beside\.txt/.test(r.text));
  if (!/FINISHED OK/.test(r.text)) console.log(r.text.slice(0, 1800)); console.log((r.text.match(/Warnings:[\s\S]*?```/) ?? [""])[0].slice(0, 1500));
} finally { await h.stop(); }
