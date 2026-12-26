// Shared by the runner and the judge: the money guard and the recording of every `claude` call. ABT_DIR is a private working folder.
import { readFile, writeFile } from "node:fs/promises";
import { runProcess } from "../../../src/util/exec.ts";

export const MODEL = "claude-sonnet-5-6";
export const CAP = 14;
export const UNKNOWN_COST = 0.75;
export const work = process.env.ABT_DIR;
if (!work) throw new Error("set ABT_DIR");

export const readJson = async (file, fallback) => JSON.parse(await readFile(file, "utf8").catch(() => JSON.stringify(fallback)));
export const writeJson = (file, value) => writeFile(file, `${JSON.stringify(value, null, 1)}\n`);
export const booked = async () => (await readJson(`${work}/money.json`, [])).reduce((n, e) => n + e.usd, 0);

async function book(entry) {
  const all = await readJson(`${work}/money.json`, []);
  all.push(entry);
  await writeJson(`${work}/money.json`, all);
}

/** `runProcess` with the guard, and without the session variables that would tell a nested call who the account is or where this checkout is. */
export function meteredRunProcess(tag) {
  return async (options) => {
    if ((await booked()) >= CAP) throw new Error("money cap reached");
    const env = { ...options.env };
    for (const k of ["CLAUDE_CODE_USER_EMAIL", "CLAUDE_ADDITIONAL_DIRECTORIES", "CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD"]) delete env[k];
    let raw;
    let reply = null;
    try {
      raw = await runProcess({ ...options, env });
      reply = JSON.parse(raw.stdout);
    } catch (err) {
      if (raw === undefined) throw err;
    } finally {
      const usd = typeof reply?.total_cost_usd === "number" ? reply.total_cost_usd : UNKNOWN_COST;
      const u = reply?.usage ?? {};
      await book({ tag, usd, known: typeof reply?.total_cost_usd === "number", models: Object.keys(reply?.modelUsage ?? {}), input: u.input_tokens ?? 0, cacheRead: u.cache_read_input_tokens ?? 0, cacheWrite: u.cache_creation_input_tokens ?? 0, output: u.output_tokens ?? 0 });
    }
    return raw;
  };
}
