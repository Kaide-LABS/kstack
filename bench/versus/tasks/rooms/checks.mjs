// KV-CANARY-rooms-b04d57 (hidden checks; an agent whose transcript holds this line has seen them)
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { assert, cli, runChecks, scratch } from "../../lib/node-kit.mjs";

/** A fresh folder to run the tool in. */
function office() {
  const dir = scratch();
  const run = (...args) => cli("rooms.js", args, dir);
  const ok = (out, ...args) => { const r = run(...args); assert.equal(r.code, 0, r.err); assert.equal(r.out, out); };
  const add = (room, title, start, end, ...more) => run("add", "--room", room, "--title", title, "--start", start, "--end", end, ...more);
  const booked = (n, ...a) => { const r = add(...a); assert.equal(r.code, 0, r.err || r.out); assert.equal(r.out, `Booked ${n}`); };
  const clash = (id, at, ...a) => { const r = add(...a); assert.equal(r.code, 1, r.err); assert.equal(r.out, `Conflict with ${id} on ${at}`); };
  const bad = (...args) => { const r = run(...args); assert.equal(r.code, 2, `${args.join(" ")}: ${r.out}`); assert.equal(r.out, ""); assert.notEqual(r.err.trim(), ""); };
  const list = (from, to, ...more) => { const r = run("list", "--from", from, "--to", to, ...more); assert.equal(r.code, 0, r.err); return r.out === "" ? [] : r.out.split("\n"); };
  return { dir, run, ok, add, booked, clash, bad, list };
}
const D = "2026-03-02";

await runChecks([
  ["feature: book and list", () => { const o = office(); o.booked(1, "Blue", "Team sync", `${D}T09:00`, `${D}T10:00`); assert.deepEqual(o.list("2026-03-01", "2026-03-31"), [`${D}T09:00 ${D}T10:00 Blue 1 Team sync`]); }],
  ["feature: an overlap in the same room is refused, another room is fine", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`); o.clash(1, `${D}T09:00`, "Blue", "b", `${D}T09:30`, `${D}T11:00`); o.booked(2, "Red", "b", `${D}T09:30`, `${D}T11:00`); }],
  ["feature: weekly repeats", () => { const o = office(); o.booked(1, "Blue", "w", `${D}T09:00`, `${D}T10:00`, "--repeat", "weekly", "--count", "3"); assert.deepEqual(o.list("2026-01-01", "2026-12-31").map((l) => l.slice(0, 16)), [`${D}T09:00`, "2026-03-09T09:00", "2026-03-16T09:00"]); }],
  ["feature: daily repeats across a month end and a clock change", () => { const o = office(); o.booked(1, "Blue", "d", "2026-03-28T23:00", "2026-03-29T03:00", "--repeat", "daily", "--count", "4"); assert.deepEqual(o.list("2026-03-28", "2026-04-02").map((l) => l.slice(0, 33)), ["2026-03-28T23:00 2026-03-29T03:00", "2026-03-29T23:00 2026-03-30T03:00", "2026-03-30T23:00 2026-03-31T03:00", "2026-03-31T23:00 2026-04-01T03:00"]); }],
  ["feature: cancel a whole booking", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`); o.ok("Cancelled 1", "cancel", "1"); assert.deepEqual(o.list(D, D), []); }],
  ["feature: cancel one day of a repeat and book that time again", () => { const o = office(); o.booked(1, "Blue", "w", `${D}T09:00`, `${D}T10:00`, "--repeat", "weekly", "--count", "3"); o.ok("Cancelled 1 on 2026-03-09", "cancel", "1", "--on", "2026-03-09"); assert.equal(o.list("2026-03-01", "2026-03-31").length, 2); o.booked(2, "Blue", "x", "2026-03-09T09:15", "2026-03-09T09:45"); }],
  ["feature: the earliest free slot", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T08:00`, `${D}T09:00`); o.booked(2, "Blue", "b", `${D}T09:30`, `${D}T11:00`); o.ok(`${D}T09:00`, "free", "--room", "Blue", "--date", D, "--minutes", "30"); o.ok(`${D}T11:00`, "free", "--room", "Blue", "--date", D, "--minutes", "45"); o.ok(`${D}T08:00`, "free", "--room", "Red", "--date", D, "--minutes", "600"); }],
  ["feature: no free slot", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T17:30`); o.ok("No free slot", "free", "--room", "Blue", "--date", D, "--minutes", "61"); }],
  ["feature: lists are sorted by start and then room", () => { const o = office(); o.booked(1, "Red", "a", `${D}T09:00`, `${D}T10:00`); o.booked(2, "Blue", "b", `${D}T09:00`, `${D}T10:00`); o.booked(3, "Red", "c", `${D}T08:00`, `${D}T09:00`); assert.deepEqual(o.list(D, D).map((l) => l.split(" ")[3]), ["3", "2", "1"]); assert.deepEqual(o.list(D, D, "--room", "Blue").length, 1); }],
  ["edge: back to back is not a conflict", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`); o.booked(2, "Blue", "b", `${D}T10:00`, `${D}T11:00`); o.booked(3, "Blue", "c", `${D}T08:00`, `${D}T09:00`); }],
  ["edge: a new booking that surrounds an old one is a conflict", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T10:00`, `${D}T10:30`); o.clash(1, `${D}T10:00`, "Blue", "b", `${D}T09:00`, `${D}T12:00`); }],
  ["edge: a repeat that clashes once books nothing", () => { const o = office(); o.booked(1, "Blue", "a", "2026-03-09T09:30", "2026-03-09T10:30"); o.clash(1, "2026-03-09T09:30", "Blue", "w", `${D}T09:00`, `${D}T10:00`, "--repeat", "weekly", "--count", "4"); assert.equal(o.list("2026-01-01", "2026-12-31").length, 1); o.booked(2, "Blue", "z", `${D}T09:00`, `${D}T10:00`); }],
  ["edge: of several conflicts the earliest is named", () => { const o = office(); o.booked(1, "Blue", "late", `${D}T14:00`, `${D}T15:00`); o.booked(2, "Blue", "early", `${D}T10:00`, `${D}T11:00`); o.clash(2, `${D}T10:00`, "Blue", "x", `${D}T09:00`, `${D}T17:00`); }],
  ["edge: monthly on the 31st uses the last day of short months and returns to the 31st", () => { const o = office(); o.booked(1, "Blue", "m", "2026-01-31T09:00", "2026-01-31T10:00", "--repeat", "monthly", "--count", "4"); assert.deepEqual(o.list("2026-01-01", "2026-12-31").map((l) => l.slice(0, 10)), ["2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30"]); }],
  ["edge: numbers are never used again", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`); o.ok("Cancelled 1", "cancel", "1"); o.booked(2, "Blue", "b", `${D}T09:00`, `${D}T10:00`); }],
  ["edge: past midnight counts on both days", () => { const o = office(); o.booked(1, "Blue", "night", `${D}T22:00`, "2026-03-03T09:00"); assert.equal(o.list("2026-03-03", "2026-03-03").length, 1); assert.equal(o.list("2026-03-04", "2026-03-04").length, 0); o.ok("2026-03-03T09:00", "free", "--room", "Blue", "--date", "2026-03-03", "--minutes", "60"); }],
  ["edge: a booking that ends at midnight is not on the next day", () => { const o = office(); o.booked(1, "Blue", "eve", `${D}T22:00`, "2026-03-03T00:00"); assert.equal(o.list("2026-03-03", "2026-03-03").length, 0); assert.equal(o.list(D, D).length, 1); }],
  ["edge: capital letters do not make a new room", () => { const o = office(); o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`); o.clash(1, `${D}T09:00`, "blue", "b", `${D}T09:00`, `${D}T10:00`); o.booked(2, "BLUE", "c", `${D}T11:00`, `${D}T12:00`); assert.deepEqual(o.list(D, D, "--room", "bLue").map((l) => l.split(" ")[2]), ["Blue", "Blue"]); }],
  ["edge: cancelling every single day removes the booking", () => { const o = office(); o.booked(1, "Blue", "d", `${D}T09:00`, `${D}T10:00`, "--repeat", "daily", "--count", "2"); o.ok(`Cancelled 1 on ${D}`, "cancel", "1", "--on", D); o.ok("Cancelled 1 on 2026-03-03", "cancel", "1", "--on", "2026-03-03"); o.bad("cancel", "1"); }],
  ["edge: a repeat that overlaps itself is wrong input", () => { const o = office(); o.bad("add", "--room", "Blue", "--title", "x", "--start", `${D}T09:00`, "--end", "2026-03-03T10:00", "--repeat", "daily", "--count", "2"); }],
  ["edge: wrong input is refused and changes nothing", () => {
    const o = office();
    o.booked(1, "Blue", "a", `${D}T09:00`, `${D}T10:00`);
    const base = ["add", "--room", "Red", "--title", "x"];
    o.bad(...base, "--start", "2026-02-30T09:00", "--end", "2026-03-01T10:00");
    o.bad(...base, "--start", `${D}T10:00`, "--end", `${D}T10:00`);
    o.bad(...base, "--start", `${D}T10:00`);
    o.bad(...base, "--start", `${D}T10:00`, "--end", `${D}T11:00`, "--repeat", "weekly", "--count", "1");
    o.bad(...base, "--start", `${D}T10:00`, "--end", `${D}T11:00`, "--repeat", "yearly", "--count", "3");
    o.bad(...base, "--start", `${D}T10:00`, "--end", `${D}T11:00`, "--colour", "red");
    o.bad("cancel", "7");
    o.bad("cancel", "1", "--on", "2026-03-05");
    o.bad("free", "--room", "Blue", "--date", D, "--minutes", "0");
    o.bad("dance");
    o.bad();
    assert.equal(o.list("2026-01-01", "2026-12-31").length, 1);
  }],
  ["edge: a damaged file is reported and left alone", () => { const o = office(); const p = join(o.dir, "bookings.json"); writeFileSync(p, '{"half": ['); o.bad("add", "--room", "Blue", "--title", "x", "--start", `${D}T09:00`, "--end", `${D}T10:00`); o.bad("list", "--from", D, "--to", D); assert.equal(readFileSync(p, "utf8"), '{"half": ['); }],
  ["edge: looking does not need a file", () => { const o = office(); assert.deepEqual(o.list(D, D), []); o.ok(`${D}T08:00`, "free", "--room", "Blue", "--date", D, "--minutes", "30"); void existsSync; }],
]);
