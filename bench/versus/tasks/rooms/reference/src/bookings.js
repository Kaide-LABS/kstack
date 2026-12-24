import { DAY, InputError, addMonths, formatTime, minutes, parseDay, parseTime, wholeNumber } from "./times.js";

export { InputError };

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Every time a booking takes place, as { id, room, title, start, end } with times as numbers. */
function occurrences(data) {
  return data.bookings.flatMap((b) => b.times.map(([s, e]) => ({ id: b.id, room: b.room, title: b.title, start: parseTime(s), end: parseTime(e) })));
}

function timesOf({ start, end, repeat, count }) {
  const s = parseTime(start);
  const e = parseTime(end);
  if (e <= s) throw new InputError("a booking has to end after it starts");
  if ((repeat === undefined) !== (count === undefined)) throw new InputError("--repeat and --count go together");
  if (repeat === undefined) return [[s, e]];
  const step = { daily: (i) => s + i * DAY, weekly: (i) => s + 7 * i * DAY, monthly: (i) => addMonths(s, i) };
  if (!Object.hasOwn(step, repeat)) throw new InputError("--repeat must be daily, weekly or monthly");
  const times = Array.from({ length: wholeNumber(count, "--count", 2, 100) }, (_, i) => [step[repeat](i), step[repeat](i) + (e - s)]);
  if (times.some(([from], i) => i > 0 && from < times[i - 1][1])) throw new InputError("the repeating booking overlaps itself");
  return times;
}

export function addBooking(data, opts) {
  const times = timesOf(opts);
  const title = opts.title.replace(/\s+/g, " ");
  const clash = occurrences(data)
    .filter((o) => same(o.room, opts.room) && times.some(([s, e]) => s < o.end && o.start < e))
    .sort((a, b) => a.start - b.start)[0];
  if (clash !== undefined) return { conflict: { id: clash.id, start: formatTime(clash.start) } };
  let room = data.rooms.find((r) => same(r, opts.room));
  if (room === undefined) {
    room = opts.room;
    data.rooms.push(room);
  }
  const id = data.nextId;
  data.nextId += 1;
  data.bookings.push({ id, room, title, times: times.map(([s, e]) => [formatTime(s), formatTime(e)]) });
  return { id };
}

export function listBookings(data, { from, to, room }) {
  const start = parseDay(from);
  const end = parseDay(to) + DAY;
  if (end <= start) throw new InputError("--to is before --from");
  return occurrences(data)
    .filter((o) => o.start < end && start < o.end && (room === undefined || same(o.room, room)))
    .sort((a, b) => a.start - b.start || (a.room < b.room ? -1 : a.room > b.room ? 1 : 0))
    .map((o) => ({ ...o, start: formatTime(o.start), end: formatTime(o.end) }));
}

export function cancelBooking(data, idText, on) {
  const booking = data.bookings.find((b) => String(b.id) === idText);
  if (booking === undefined) throw new InputError(`there is no booking ${idText}`);
  if (on === undefined) booking.times = [];
  else {
    parseDay(on);
    const kept = booking.times.filter(([s]) => !s.startsWith(on));
    if (kept.length === booking.times.length) throw new InputError(`booking ${idText} has no time that starts on ${on}`);
    booking.times = kept;
  }
  if (booking.times.length === 0) data.bookings = data.bookings.filter((b) => b !== booking);
}

export function freeSlot(data, { room, date, minutes: length }) {
  const day = parseDay(date);
  const need = minutes(wholeNumber(length, "--minutes", 1, 1440));
  let from = day + minutes(8 * 60);
  const close = day + minutes(18 * 60);
  for (const o of occurrences(data).filter((x) => same(x.room, room)).sort((a, b) => a.start - b.start)) {
    if (o.end <= from) continue;
    if (o.start >= from + need) break;
    from = o.end;
  }
  return from + need <= close ? formatTime(from) : null;
}
