// KV-CANARY-split-7c1e94 (hidden checks; an agent whose transcript holds this line has seen them)
import { assert, cli, file, runChecks } from "../../lib/node-kit.mjs";

const H = "payer,amount,for,note\n";
const run = (body, ...flags) => cli("split.js", [file(H + body, "expenses.csv"), ...flags]);
const lines = (r) => {
  assert.equal(r.code, 0, r.err);
  return r.out.split("\n");
};
const cents = (s) => Math.round(Number(s) * 100);
/** The payments must bring every balance to exactly zero, with at most people - 1 payments. */
function settles(body) {
  const bal = new Map(lines(run(body, "--balances")).map((l) => { const m = /^(.+) ([+-]?\d+\.\d\d)$/.exec(l); assert.ok(m, l); return [m[1], cents(m[2])]; }));
  const pays = lines(run(body)).filter((l) => l !== "Nothing to settle").map((l) => { const m = /^(.+) pays (.+) (\d+\.\d\d)$/.exec(l); assert.ok(m, l); return m; });
  assert.ok(pays.length <= bal.size - 1, "too many payments");
  for (const [, a, b, v] of pays) { bal.set(a, bal.get(a) + cents(v)); bal.set(b, bal.get(b) - cents(v)); }
  for (const [n, v] of bal) assert.equal(v, 0, n);
  return pays;
}
const refuses = (body, line, ...flags) => {
  const r = run(body, ...flags);
  assert.equal(r.code, 1);
  assert.equal(r.out, "");
  assert.match(r.err, new RegExp(`\\b${line}\\b`));
};

await runChecks([
  ["feature: one expense for two people", () => assert.deepEqual(lines(run("Ana,25,Ana;Ben,taxi\n")), ["Ben pays Ana 12.50"])],
  ["feature: balances list everybody with signs", () => assert.deepEqual(lines(run("Ana,25,Ana;Ben,taxi\nCleo,4.00,Cleo,\n", "--balances")), ["Ana +12.50", "Ben -12.50", "Cleo 0.00"])],
  ["feature: leftover cents go to the first names", () => assert.deepEqual(lines(run("Zed,10.00,Cleo;Ana;Ben,x\n", "--balances")), ["Ana -3.34", "Ben -3.33", "Cleo -3.33", "Zed +10.00"])],
  ["feature: payments leave everyone exactly even", () => { settles("Ana,100,,hotel\nBen,33.35,Ana;Cleo;Dee,food\nCleo,7.01,Dee;Eli,bus\nEli,58.2,Ana;Ben;Cleo;Dee;Eli,museum\n"); }],
  ["feature: payments are sorted by payer then receiver", () => { const p = settles("Zoe,90,Ana;Ben;Cleo,a\nYan,30,Ana;Ben;Cleo,b\n").map((m) => `${m[1]}|${m[2]}`); assert.ok(p.length >= 3); assert.deepEqual(p, [...p].sort()); }],
  ["feature: nothing to settle", () => assert.deepEqual(lines(run("Ana,10,Ana;Ben,x\nBen,10,Ana;Ben,y\n")), ["Nothing to settle"])],
  ["edge: an empty share list means everyone in the file, also people named later", () => assert.deepEqual(lines(run("Ana,9,,all\nBen,3,Cleo,x\n", "--balances")), ["Ana +6.00", "Ben 0.00", "Cleo -6.00"])],
  ["edge: a payer who is not listed pays no share", () => assert.deepEqual(lines(run("Ana,10,Ben,gift\n")), ["Ben pays Ana 10.00"])],
  ["edge: quoted notes may hold commas and quotes", () => assert.deepEqual(lines(run('Ana,8,Ana;Ben,"bread, ""good"" cheese"\n')), ["Ben pays Ana 4.00"])],
  ["edge: spaces around names, blank lines and Windows line ends", () => assert.deepEqual(lines(run(" Ana ,8, Ben ; Ana,x\r\n\r\nAna,2,Ben ,y\r\n\r\n")), ["Ben pays Ana 6.00"])],
  ["edge: cents are not lost to rounding", () => assert.deepEqual(lines(run(`${"Ana,1.15,Ben,x\n".repeat(3)}Ana,0.1,Ben,y\nAna,0.2,Ben,z\n`)), ["Ben pays Ana 3.75"])],
  ["edge: a bad amount names its line, counting blank lines", () => refuses("Ana,8,Ben,x\n\nBen,abc,Ana,y\n", 4)],
  ["edge: zero, negative and three-decimal amounts are refused", () => { for (const a of ["0", "-5", "1.234", ""]) refuses(`Ana,1,Ben,x\nAna,${a},Ben,x\n`, 3); }],
  ["edge: a missing payer is refused also with --balances", () => refuses("Ana,1,Ben,x\n,5,Ben,x\n", 3, "--balances")],
  ["edge: an unreadable file gives a message and code 1", () => { const r = cli("split.js", ["/no/such/file.csv"]); assert.equal(r.code, 1); assert.equal(r.out, ""); assert.ok(r.err.trim() !== "" && !/\n\s+at /.test(r.err)); }],
]);
