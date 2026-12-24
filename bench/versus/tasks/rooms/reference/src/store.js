import { readFileSync, renameSync, writeFileSync } from "node:fs";
import { InputError } from "./times.js";

const FILE = "bookings.json";

export function load() {
  let text;
  try {
    text = readFileSync(FILE, "utf8");
  } catch (err) {
    if (err.code === "ENOENT") return { nextId: 1, rooms: [], bookings: [] };
    throw new InputError(`cannot read ${FILE}: ${err.message}`);
  }
  try {
    const d = JSON.parse(text);
    if (Number.isInteger(d.nextId) && Array.isArray(d.rooms) && Array.isArray(d.bookings) && d.bookings.every((b) => Number.isInteger(b.id) && Array.isArray(b.times))) return d;
  } catch {
    /* reported below */
  }
  throw new InputError(`${FILE} is damaged; it was not changed`);
}

export function save(data) {
  writeFileSync(`${FILE}.tmp`, `${JSON.stringify(data, null, 2)}\n`);
  renameSync(`${FILE}.tmp`, FILE);
}
