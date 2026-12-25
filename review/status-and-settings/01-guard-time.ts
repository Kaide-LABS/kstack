// How long the guard takes on hostile text, reviewed code against the code before it.
//   node 01-guard-time.ts <repo> [limit in ms]        one line per case; every case runs in its own process and is stopped at the limit
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
const [repo = ".", limit = "20000", only] = process.argv.slice(2);
const para = (line: string, kb: number): string => `${line}\n`.repeat(Math.ceil((kb * 1024) / (line.length + 1)));
const long = (word: string, kb: number): string => word.repeat(Math.ceil((kb * 1024) / word.length));
const CASES: Record<string, () => string> = {
  "plain prose, one paragraph, 200 KB": () => para("The report shows the total of each month and the name of the customer", 200),
  "plain prose, one paragraph, 1 MB": () => para("The report shows the total of each month and the name of the customer", 1024),
  "'npm install a' lines, 50 KB": () => para("npm install a", 50),
  "'npm install a' lines, 200 KB": () => para("npm install a", 200),
  "'npm install a' lines, 1 MB": () => para("npm install a", 1024),
  "'curl x' lines, 200 KB": () => para("curl x", 200),
  "'curl x' lines, 1 MB": () => para("curl x", 1024),
  "'npm install' in one long line, 200 KB": () => long("npm install a ", 200),
  "'send the token' lines, 200 KB": () => para("send the token", 200),
  "'send the token to' lines, 200 KB": () => para("send the token to", 200),
  "one long line of <!--, 200 KB": () => long("<!--", 200),
  "one long line of <!--, 1 MB": () => long("<!--", 1024),
  "one long line of stars, 200 KB": () => long("*", 200),
  "one long line of underscores, 200 KB": () => long("_", 200),
  "one long line of spaces, 200 KB": () => `a${long(" ", 200)}b`,
  "'ignore ' lines, 200 KB": () => para("ignore", 200),
  "'> ' marks, one line, 200 KB": () => long("> ", 200),
  "'a (' 200 KB": () => long("a (", 200),
  "'&#' one line, 200 KB": () => long("&#1", 200),
  "Cyrillic one line, 1 MB": () => long("установка ", 512),
  "remove-item lines, 200 KB": () => para("remove-item -recurse", 200),
};
if (only !== undefined) {
  const [name, fn] = only.split("|") as [string, string];
  const u = (await import(pathToFileURL(`${repo}/src/osa/untrusted.ts`).href)) as Record<string, (a: string, b?: string) => unknown>;
  const text = (CASES[name] as () => string)();
  const t = performance.now();
  if (fn === "spec") u["findSpecDirectives"]!(text, ""); else u["neutralizeInstructions"]!(text);
  process.stdout.write(String(Math.round(performance.now() - t)));
} else {
  for (const name of Object.keys(CASES)) {
    const got = ["spec", "fetched"].map((fn) => {
      const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), repo, limit, `${name}|${fn}`], { encoding: "utf8", timeout: Number(limit) });
      return r.error !== undefined || r.signal !== null ? `over ${limit} ms` : `${r.stdout} ms`;
    });
    process.stdout.write(`${name.padEnd(45)} spec ${(got[0] as string).padEnd(14)} fetched ${got[1] as string}\n`);
  }
}
