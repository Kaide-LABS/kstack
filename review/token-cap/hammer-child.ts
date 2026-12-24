// Child of 02-kill.ts and 03-two-processes.ts: saves as fast as it can. argv: repo, session id, count (0 = for ever), log
import { appendFileSync } from "node:fs";
import { totals } from "./kit.ts";
const [repo, id, count, log] = process.argv.slice(2) as [string, string, string, string];
const l = await totals.RunTokenLedger.open(repo, "r1", id);
const cats = { ...(await import(`${process.env["ROOT"] ?? "../.."}/src/osa/tokens.ts`)).emptyTally() };
for (let i = 1; Number(count) === 0 || i <= Number(count); i++) {
  cats.model_output = i;
  appendFileSync(log, `${String(i)}\n`);
  await l.save(cats);
}
