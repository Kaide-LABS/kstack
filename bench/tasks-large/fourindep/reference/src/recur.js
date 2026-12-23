// Recurring dates on the calendar (no times, no time zones). Imports nothing.

const DAY_MS = 86_400_000;
const MAX_COUNT = 1000;
const MAX_PERIODS = 10_000;
const LAST_DAY = Date.UTC(9999, 11, 31) / DAY_MS;
const FREQS = ["daily", "weekly", "monthly", "yearly"];

const pad = (n, width) => String(n).padStart(width, "0");
const isLeap = (y) => (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
const daysInMonth = (y, m) => [31, isLeap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];

/** Days since 1970-01-01 for a calendar date. */
function toDays(y, m, d) {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  t.setUTCHours(0, 0, 0, 0);
  return Math.round(t.getTime() / DAY_MS);
}

function format(days) {
  const t = new Date(days * DAY_MS);
  return `${pad(t.getUTCFullYear(), 4)}-${pad(t.getUTCMonth() + 1, 2)}-${pad(t.getUTCDate(), 2)}`;
}

/** Parses YYYY-MM-DD into { y, m, d, days }; throws RangeError for anything that is not a real date from year 1000 to 9999. */
function parseDate(text, what) {
  const m = typeof text === "string" ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(text) : null;
  if (m === null) throw new RangeError(`${what} must be a date written YYYY-MM-DD`);
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 1000 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo)) throw new RangeError(`${what} is not a real calendar date: ${text}`);
  return { y, m: mo, d, days: toDays(y, mo, d) };
}

/** ISO weekday of a day number: 1 = Monday ... 7 = Sunday. 1970-01-01 was a Thursday. */
const weekday = (days) => ((((days + 3) % 7) + 7) % 7) + 1;

function positiveInt(value, what) {
  if (!Number.isInteger(value) || value < 1) throw new RangeError(`${what} must be a positive whole number`);
  return value;
}

/**
 * nextOccurrences(rule, from, count): up to `count` dates (YYYY-MM-DD strings, ascending, no duplicates) of the rule that fall on or after `from`.
 */
export function nextOccurrences(rule, from, count) {
  if (typeof rule !== "object" || rule === null) throw new RangeError("rule must be an object");
  if (!FREQS.includes(rule.freq)) throw new RangeError(`rule.freq must be one of ${FREQS.join(", ")}`);
  const start = parseDate(rule.start, "rule.start");
  const fromDay = parseDate(from, "from").days;
  const until = Math.min(LAST_DAY, rule.until === undefined ? Infinity : parseDate(rule.until, "rule.until").days);
  const interval = rule.interval === undefined ? 1 : positiveInt(rule.interval, "rule.interval");
  if (!Number.isInteger(count) || count < 0 || count > MAX_COUNT) throw new RangeError(`count must be a whole number from 0 to ${MAX_COUNT}`);
  const onShort = rule.onShort === undefined ? "clamp" : rule.onShort;
  if (onShort !== "clamp" && onShort !== "skip") throw new RangeError("rule.onShort must be clamp or skip");

  let weekdays = [weekday(start.days)];
  if (rule.freq === "weekly" && rule.byWeekday !== undefined) {
    if (!Array.isArray(rule.byWeekday) || rule.byWeekday.length === 0 || rule.byWeekday.some((w) => !Number.isInteger(w) || w < 1 || w > 7)) {
      throw new RangeError("rule.byWeekday must be a non-empty array of whole numbers from 1 (Monday) to 7 (Sunday)");
    }
    weekdays = [...new Set(rule.byWeekday)].sort((a, b) => a - b);
  }
  let dayOfMonth = start.d;
  if (rule.freq === "monthly" && rule.dayOfMonth !== undefined) {
    const v = rule.dayOfMonth;
    if (!Number.isInteger(v) || v === 0 || v < -1 || v > 31) throw new RangeError("rule.dayOfMonth must be 1 to 31, or -1 for the last day");
    dayOfMonth = v;
  }

  // The dates of period number k (a day, a week, a month or a year after the start, times the interval), ascending.
  const period = (k) => {
    const n = k * interval;
    if (rule.freq === "daily") return [start.days + n];
    if (rule.freq === "weekly") {
      const monday = start.days - (weekday(start.days) - 1) + n * 7;
      return weekdays.map((w) => monday + w - 1);
    }
    let d = rule.freq === "monthly" ? dayOfMonth : start.d;
    let y;
    let m = start.m;
    if (rule.freq === "monthly") {
      const idx = start.y * 12 + (start.m - 1) + n;
      y = Math.floor(idx / 12);
      m = (idx % 12) + 1;
    } else {
      y = start.y + n;
    }
    if (y > 9999) return [];
    const last = daysInMonth(y, m);
    if (d === -1) d = last;
    if (d > last) {
      if (onShort === "skip") return [];
      d = last;
    }
    return [toDays(y, m, d)];
  };

  const out = [];
  for (let k = 0; k < MAX_PERIODS && out.length < count; k++) {
    for (const day of period(k)) {
      if (day > until) return out.map(format); // periods and the days inside them ascend, so nothing later can match
      if (day >= start.days && day >= fromDay && out.length < count) out.push(day);
    }
  }
  return out.map(format);
}
