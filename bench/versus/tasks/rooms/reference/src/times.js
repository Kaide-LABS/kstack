export class InputError extends Error {}

const MIN = 60_000;
export const DAY = 24 * 60 * MIN;

/** Times are kept as minutes on a calendar without time zones: UTC arithmetic, never the local clock. */
export function parseTime(text) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)$/.exec(text);
  const t = m === null ? Number.NaN : Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]);
  if (Number.isNaN(t) || formatTime(t) !== text) throw new InputError(`"${text}" is not a time like 2026-03-02T09:00`);
  return t;
}

export function parseDay(text) {
  if (!/^\d{4}-\d\d-\d\d$/.test(text)) throw new InputError(`"${text}" is not a date like 2026-03-02`);
  try {
    return parseTime(`${text}T00:00`);
  } catch {
    throw new InputError(`"${text}" is not a date that exists`);
  }
}

export const formatTime = (t) => new Date(t).toISOString().slice(0, 16);
export const minutes = (n) => n * MIN;

export function wholeNumber(text, what, min, max) {
  const n = /^\d+$/.test(text) ? Number(text) : Number.NaN;
  if (!(n >= min && n <= max)) throw new InputError(`${what} must be a whole number from ${min} to ${max}`);
  return n;
}

export function addMonths(t, n) {
  const d = new Date(t);
  const first = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, 1);
  const f = new Date(first);
  const last = new Date(Date.UTC(f.getUTCFullYear(), f.getUTCMonth() + 1, 0)).getUTCDate();
  return first + (Math.min(d.getUTCDate(), last) - 1) * DAY + (t % DAY);
}
