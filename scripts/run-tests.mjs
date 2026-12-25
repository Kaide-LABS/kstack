#!/usr/bin/env node
// Run a tier of Harnessify's own test suite with node --test.
//   node scripts/run-tests.mjs --tier fast|affected|branch|slow|full [--shard i/n] [--base ref] [--concurrency n] [--list]
//   fast      every test file the manifest marks fast
//   affected  the slow files affected by the diff against the base (see scripts/affected-tests.mjs)
//   branch    fast + affected (what CI runs on ordinary branch pushes)
//   slow      every slow file;  full  everything (same set as `npm test`)
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { discoverTests, tierOf, shardFiles } from "./lib/tiers.mjs";
import { loadManifest } from "./test-tiers.mjs";
import { plan } from "./affected-tests.mjs";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const val = (f, d) => (args.includes(f) ? args[args.indexOf(f) + 1] : d);
const tier = val("--tier", "full");
const [si, sn] = (val("--shard", "1/1")).split("/").map(Number);
const manifest = loadManifest();
const all = discoverTests(root);
const fast = all.filter((t) => tierOf(manifest, t) === "fast");
const slow = all.filter((t) => tierOf(manifest, t) === "slow");

let files;
if (tier === "full") files = all;
else if (tier === "fast") files = fast;
else if (tier === "slow") files = slow;
else if (tier === "affected" || tier === "branch") {
  const p = plan({ base: val("--base") });
  const aff = [...p.selected.keys()];
  console.log(`affected slow tier: ${aff.length} of ${slow.length} slow files${p.all ? " (full slow tier: unmappable change)" : ""}`);
  for (const u of p.unmappable) console.log(`  unmappable: ${u.file}: ${u.why}`);
  files = tier === "branch" ? [...fast, ...aff] : aff;
} else {
  console.error(`unknown tier ${tier}`);
  process.exit(2);
}
files = shardFiles([...new Set(files)], manifest, si, sn);
console.log(`tier ${tier}, shard ${si}/${sn}: ${files.length} test files`);
if (args.includes("--list")) {
  console.log(files.join("\n"));
  process.exit(0);
}
if (files.length === 0) process.exit(0);
const conc = val("--concurrency", "4");
const child = spawn(process.execPath, ["--test", `--test-concurrency=${conc}`, "--test-reporter=tap", "--test-reporter-destination=stdout", "--test-reporter=./scripts/annotate-reporter.mjs", "--test-reporter-destination=stdout", ...files], { cwd: root, stdio: "inherit" });
child.on("close", (code) => process.exit(code ?? 1));
