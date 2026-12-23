/**
 * reservationTime — Phase 129.3. The ONE place reservation code turns a
 * restaurant wall-clock date/time into an instant and back.
 *
 * ── WHICH CLOCK ───────────────────────────────────────────────────────────
 * The restaurant's, never the viewer's device. The app already has a
 * configured restaurant timezone (Settings → timeZone, resolved by
 * categoryVisibility.resolveTimeZone with the Asia/Amman fallback), and
 * Working Hours, Busy Mode and the business day all read it. A booking for
 * "19:00 on 24 December" means 19:00 at the restaurant, whatever timezone the
 * cashier's laptop happens to be in.
 *
 * ── WHAT IS STORED ────────────────────────────────────────────────────────
 * Instants, as ISO-8601 UTC strings. Calendar days ("YYYY-MM-DD") are keys in
 * the restaurant's zone and are never parsed as UTC dates — `new Date("2026-
 * 12-24")` is midnight UTC, which is the previous evening in any zone west of
 * Greenwich and the classic off-by-one-day bug.
 *
 * ── CONVERSION THAT CAN REFUSE ────────────────────────────────────────────
 * A local date/time does not always name exactly one instant: a spring-
 * forward gap has none ("nonexistent"), a fall-back overlap has two
 * ("ambiguous"). Both are refused rather than guessed. (Asia/Amman has had no
 * DST since 2022, so for the default zone neither case occurs in practice;
 * the checks exist for a restaurant configured elsewhere.)
 *
 * No dependency: Intl.DateTimeFormat is the only timezone source.
 */

import { resolveTimeZone } from "./categoryVisibility.js";

const DAY_MS = 86400000;
const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/;
const TIME_KEY = /^(\d{2}):(\d{2})$/;

const formatters = new Map();
function partsFormatter(timeZone) {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone, hourCycle: "h23",
      year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit",
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** A usable IANA zone for this restaurant (configured → Asia/Amman). */
export function restaurantTimeZone(settings) {
  return resolveTimeZone(settings?.timeZone);
}

/** The wall-clock fields of an instant in a zone. */
export function zonedParts(timeZone, ms) {
  const out = {};
  for (const p of partsFormatter(timeZone).formatToParts(new Date(ms))) {
    if (p.type !== "literal") out[p.type] = Number(p.value);
  }
  if (out.hour === 24) out.hour = 0; // some engines spell midnight as 24
  return out;
}

/** Wall clock of an instant, encoded as if it were UTC (for arithmetic). */
function wallMs(timeZone, ms) {
  const p = zonedParts(timeZone, ms);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
}

const pad = (n) => String(n).padStart(2, "0");

/** "YYYY-MM-DD" of the restaurant day an instant falls on. */
export function dayKeyOf(timeZone, ms) {
  const p = zonedParts(timeZone, ms);
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** "HH:MM" wall-clock time of an instant in the restaurant zone. */
export function timeKeyOf(timeZone, ms) {
  const p = zonedParts(timeZone, ms);
  return `${pad(p.hour)}:${pad(p.minute)}`;
}

/** A real calendar date in "YYYY-MM-DD" form (no 31 February). */
export function isValidDayKey(key) {
  const m = typeof key === "string" ? DAY_KEY.exec(key) : null;
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (y < 2000 || y > 2100 || mo < 1 || mo > 12 || d < 1) return false;
  const probe = new Date(Date.UTC(y, mo - 1, d));
  return probe.getUTCFullYear() === y && probe.getUTCMonth() === mo - 1 && probe.getUTCDate() === d;
}

/** A real 24-hour "HH:MM". */
export function isValidTimeKey(key) {
  const m = typeof key === "string" ? TIME_KEY.exec(key) : null;
  return !!m && Number(m[1]) <= 23 && Number(m[2]) <= 59;
}

/** Calendar arithmetic on day keys (no timezone involved). */
export function addDays(dayKey, n) {
  const m = DAY_KEY.exec(dayKey);
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + n));
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Compare two day keys: negative, 0, positive. Lexical order is date order. */
export function compareDayKeys(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The instant a restaurant wall-clock date/time names.
 *
 * @returns {{ok:true, ms:number} | {ok:false, reason:"invalid"|"nonexistent"|"ambiguous"}}
 */
export function zonedToInstant(timeZone, dayKey, timeKey) {
  if (!isValidDayKey(dayKey) || !isValidTimeKey(timeKey)) return { ok: false, reason: "invalid" };
  const [y, mo, d] = dayKey.split("-").map(Number);
  const [h, mi] = timeKey.split(":").map(Number);
  const target = Date.UTC(y, mo - 1, d, h, mi);
  /* Every offset in force within a day either side is a candidate; an
     instant is a real answer only if it reads back as the same wall clock. */
  const offsets = new Set([target - DAY_MS, target, target + DAY_MS].map((t) => wallMs(timeZone, t) - t));
  const hits = new Set();
  for (const off of offsets) {
    const ms = target - off;
    if (wallMs(timeZone, ms) === target) hits.add(ms);
  }
  if (hits.size === 0) return { ok: false, reason: "nonexistent" };
  if (hits.size > 1) return { ok: false, reason: "ambiguous" };
  return { ok: true, ms: [...hits][0] };
}

/**
 * The instants bounding one restaurant calendar day, half-open [start, end).
 * Midnight itself can be a nonexistent local time in a few zones; then the
 * day starts at its first real minute.
 */
export function dayBounds(timeZone, dayKey) {
  const first = (key) => {
    for (let m = 0; m < 180; m += 1) {
      const r = zonedToInstant(timeZone, key, `${pad(Math.floor(m / 60))}:${pad(m % 60)}`);
      if (r.ok) return r.ms;
      if (r.reason === "ambiguous") {
        /* An ambiguous midnight: the day starts at the earlier reading. */
        const [y, mo, d] = key.split("-").map(Number);
        const target = Date.UTC(y, mo - 1, d, Math.floor(m / 60), m % 60);
        const offs = [target - DAY_MS, target + DAY_MS].map((t) => wallMs(timeZone, t) - t);
        return Math.min(...offs.map((o) => target - o));
      }
    }
    return null;
  };
  const start = first(dayKey);
  const end = first(addDays(dayKey, 1));
  return start == null || end == null ? null : { start, end };
}

/** Today's restaurant day key. */
export function todayKey(timeZone, now = Date.now()) {
  return dayKeyOf(timeZone, now);
}

/** Parse a stored ISO instant; NaN when it is not one. */
export function instantMs(iso) {
  if (typeof iso !== "string" || iso === "") return NaN;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : NaN;
}

/* ── spelling (locale = app language, clock = restaurant zone) ─────────── */
const locale = (language) => (language === "ar" ? "ar" : "en");

/** "7:30 PM" / "7:30 م" at the restaurant. */
export function formatClock(ms, language, timeZone) {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleTimeString(locale(language), { hour: "numeric", minute: "2-digit", timeZone });
  } catch { return ""; }
}

/** Phase 129.5a — "7:05 PM" / "7:05 م" for an "HH:MM" wall-clock key (no zone shift). */
export function formatTimeKey(timeKey, language) {
  if (!isValidTimeKey(timeKey)) return "";
  const [h, m] = timeKey.split(":").map(Number);
  try {
    return new Date(Date.UTC(2000, 0, 1, h, m)).toLocaleTimeString(locale(language), { hour: "numeric", minute: "2-digit", timeZone: "UTC" });
  } catch { return ""; }
}

/** Phase 129.5a — the language's own words for before / after noon ("AM"/"PM", "ص"/"م"). */
export function dayPeriodNames(language) {
  const name = (hour, fallback) => {
    try {
      const part = new Intl.DateTimeFormat(locale(language), { hour: "numeric", hour12: true, timeZone: "UTC" })
        .formatToParts(new Date(Date.UTC(2000, 0, 1, hour))).find((x) => x.type === "dayPeriod");
      return part?.value || fallback;
    } catch { return fallback; }
  };
  return { am: name(7, "AM"), pm: name(19, "PM") };
}

/** "Thu, 24 Dec" / "الخميس، 24 ديسمبر" for a day key (no zone shift). */
export function formatDayKey(dayKey, language, options = { weekday: "short", day: "numeric", month: "short" }) {
  if (!isValidDayKey(dayKey)) return "";
  const [y, mo, d] = dayKey.split("-").map(Number);
  try {
    return new Date(Date.UTC(y, mo - 1, d, 12)).toLocaleDateString(locale(language), { ...options, timeZone: "UTC" });
  } catch { return ""; }
}

/** Day + time at the restaurant: "Thu, 24 Dec, 7:30 PM". */
export function formatDayAndClock(ms, language, timeZone) {
  if (!Number.isFinite(ms)) return "";
  try {
    return new Date(ms).toLocaleString(locale(language), {
      weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit", timeZone,
    });
  } catch { return ""; }
}

/** Minutes between two instants, rounded. */
export function minutesBetween(a, b) {
  return Math.round((b - a) / 60000);
}
