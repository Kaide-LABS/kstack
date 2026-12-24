import { InputError, addBooking, cancelBooking, freeSlot, listBookings } from "./src/bookings.js";
import { readOptions } from "./src/options.js";
import { load, save } from "./src/store.js";

const COMMANDS = {
  add(args) {
    const { opts } = readOptions(args, { required: ["room", "title", "start", "end"], optional: ["repeat", "count"] });
    const data = load();
    const r = addBooking(data, opts);
    if (r.conflict !== undefined) {
      process.exitCode = 1;
      return [`Conflict with ${r.conflict.id} on ${r.conflict.start}`];
    }
    save(data);
    return [`Booked ${r.id}`];
  },
  list(args) {
    const { opts } = readOptions(args, { required: ["from", "to"], optional: ["room"] });
    return listBookings(load(), opts).map((o) => `${o.start} ${o.end} ${o.room} ${o.id} ${o.title}`);
  },
  cancel(args) {
    const { opts, rest } = readOptions(args, { optional: ["on"], positional: 1 });
    const data = load();
    cancelBooking(data, rest[0], opts.on);
    save(data);
    return [opts.on === undefined ? `Cancelled ${Number(rest[0])}` : `Cancelled ${Number(rest[0])} on ${opts.on}`];
  },
  free(args) {
    const { opts } = readOptions(args, { required: ["room", "date", "minutes"] });
    return [freeSlot(load(), opts) ?? "No free slot"];
  },
};

try {
  const [name, ...args] = process.argv.slice(2);
  if (name === undefined || !Object.hasOwn(COMMANDS, name)) throw new InputError(`unknown command "${name ?? ""}"; use add, list, cancel or free`);
  const lines = COMMANDS[name](args);
  if (lines.length > 0) console.log(lines.join("\n"));
} catch (err) {
  if (!(err instanceof InputError)) throw err;
  console.error(err.message);
  process.exitCode = 2;
}
