/**
 * feedbackFilters — Phase 128, extended in 128.1. Pure, read-only helpers for
 * the Admin Feedback screen: search, the period window, the rating/comment
 * filters, the four sort orders, and the summary of whatever set is on screen.
 *
 * Nothing here reads or writes storage, and no input array or record is ever
 * mutated: every function returns a new array (or a plain value), so the
 * order getFeedback() produced — and the records themselves — are untouched.
 *
 * Dates are LOCAL CALENDAR DAYS, as the Feedback screen's day grouping always
 * used: "Today" is local midnight to the next local midnight. The orders'
 * business-day cutoff is a different concept and is deliberately not used.
 */

export const PERIODS = ["all", "today", "yesterday", "7d", "30d", "month", "custom"];
export const SORTS = ["newest", "oldest", "highest", "lowest"];
export const RATING_VALUES = [1, 2, 3, 4, 5];

/** The view a manager lands on: everything, newest first, no search. */
export const DEFAULT_CRITERIA = Object.freeze({
  query: "",
  period: "all",
  from: "",
  until: "",
  food: "all",
  service: "all",
  comments: "all",
  sort: "newest",
});

const withDefaults = (criteria) => ({ ...DEFAULT_CRITERIA, ...(criteria || {}) });
const queryText = (q) => (typeof q === "string" ? q.trim() : "");

/** True when anything differs from DEFAULT_CRITERIA (drives "Reset").
    A whitespace-only search counts as no search. */
export function isDefaultCriteria(criteria) {
  const c = withDefaults(criteria);
  return Object.keys(DEFAULT_CRITERIA).every((k) =>
    k === "query" ? queryText(c.query) === "" : String(c[k]) === String(DEFAULT_CRITERIA[k])
  );
}

/** Whether any criterion narrows the set (sort alone does not). */
export function isFiltering(criteria) {
  const c = withDefaults(criteria);
  return (
    queryText(c.query) !== "" ||
    c.period !== "all" || c.food !== "all" || c.service !== "all" || c.comments !== "all"
  );
}

/** How many of the three popover facets (Food, Service, Comments) are set. */
export function activeFacetCount(criteria) {
  const c = withDefaults(criteria);
  return (c.food !== "all" ? 1 : 0) + (c.service !== "all" ? 1 : 0) + (c.comments !== "all" ? 1 : 0);
}

/* ── Search ───────────────────────────────────────────────────────────── */

/**
 * Text as search compares it: lower-cased, Arabic short vowels (tashkeel,
 * U+064B–U+065F and the dagger alif U+0670) and the tatweel U+0640 removed,
 * whitespace runs collapsed. Deliberately nothing more — no letter-form
 * folding, transliteration or fuzzy matching — so a match is always a plain
 * substring of what is on screen. Non-strings become "".
 */
export function normalizeSearchText(value) {
  if (typeof value !== "string") return "";
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** The three fields a review is searched by: what the card shows. */
const SEARCH_FIELDS = ["orderId", "customerName", "comment"];

/**
 * Whether one review matches the query: a partial match in ANY of its order
 * id, guest name or comment. An empty or whitespace-only query matches all.
 */
export function matchesQuery(entry, query) {
  const q = normalizeSearchText(query);
  if (!q) return true;
  return SEARCH_FIELDS.some((f) => normalizeSearchText(entry?.[f]).includes(q));
}

/* ── Time ─────────────────────────────────────────────────────────────── */

/** Milliseconds for a record's createdAt, or NaN when it is not a real date. */
export function entryTime(entry) {
  const v = entry?.createdAt;
  if (typeof v !== "string" && !(v instanceof Date) && typeof v !== "number") return NaN;
  const ms = new Date(v).getTime();
  return Number.isFinite(ms) ? ms : NaN;
}

function startOfLocalDay(date) {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

function addLocalDays(date, days) {
  /* Built from the calendar fields, not by adding 24h, so a DST change can
     never shift a boundary off midnight. */
  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days);
}

/**
 * "2026-12-01" → local midnight of that day, or null.
 * Rejects anything that is not a real calendar date (2026-02-30, "", "x").
 */
export function parseLocalDate(ymd) {
  if (typeof ymd !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd.trim());
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const date = new Date(y, mo - 1, d);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d) return null;
  return date;
}

/** Local Y-M-D of a Date, for date inputs ("2026-12-21"). */
export function toLocalYmd(date) {
  const p = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())}`;
}

/**
 * The period as a half-open window [start, end) of local time, inclusive of
 * both boundary DAYS.
 *
 *   all        → no window
 *   today      → today 00:00 → tomorrow 00:00
 *   yesterday  → yesterday 00:00 → today 00:00
 *   7d         → the last 7 calendar days including today
 *   30d        → the last 30 calendar days including today
 *   month      → the 1st of this month 00:00 → tomorrow 00:00 (month to date)
 *   custom     → From 00:00 → the day after Until 00:00; either side may be
 *                left open. A reversed or unreadable range is reported, never
 *                silently "fixed".
 *
 * @returns {{ start: Date|null, end: Date|null, error: null|"reversed"|"invalid"|"empty" }}
 */
export function periodWindow(criteria, now = new Date()) {
  const c = withDefaults(criteria);
  const today = startOfLocalDay(now);
  const tomorrow = addLocalDays(today, 1);
  switch (c.period) {
    case "today":
      return { start: today, end: tomorrow, error: null };
    case "yesterday":
      return { start: addLocalDays(today, -1), end: today, error: null };
    case "7d":
      return { start: addLocalDays(today, -6), end: tomorrow, error: null };
    case "30d":
      return { start: addLocalDays(today, -29), end: tomorrow, error: null };
    case "month":
      return { start: new Date(today.getFullYear(), today.getMonth(), 1), end: tomorrow, error: null };
    case "custom": {
      const fromText = (c.from || "").trim();
      const untilText = (c.until || "").trim();
      const from = parseLocalDate(fromText);
      const until = parseLocalDate(untilText);
      if ((fromText && !from) || (untilText && !until)) return { start: null, end: null, error: "invalid" };
      if (!from && !until) return { start: null, end: null, error: "empty" };
      if (from && until && from.getTime() > until.getTime()) return { start: null, end: null, error: "reversed" };
      return { start: from, end: until ? addLocalDays(until, 1) : null, error: null };
    }
    default:
      return { start: null, end: null, error: null };
  }
}

/* ── Ratings and comments ─────────────────────────────────────────────── */

/** A stored rating as a whole number 1..5, or null when it is not one. */
export function ratingValue(v) {
  if (v === null || v === undefined || v === "" || typeof v === "boolean") return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}
const validRating = ratingValue;

/** Mean of the review's valid food and service ratings, or null if neither. */
export function reviewMean(entry) {
  const vals = [validRating(entry?.foodRating), validRating(entry?.serviceRating)].filter((v) => v !== null);
  if (vals.length === 0) return null;
  return vals.reduce((a, b) => a + b, 0) / vals.length;
}

/** A real comment: a string with something in it besides whitespace. */
export function hasComment(entry) {
  return typeof entry?.comment === "string" && entry.comment.trim().length > 0;
}

/* ── Filtering and sorting ────────────────────────────────────────────── */

/**
 * The reviews matching every active criterion (AND across search, period,
 * Food, Service and Comments), in the requested order.
 *
 * Never mutates `list` or its records. An entry with an unreadable date is
 * kept when no date window applies (so nothing silently disappears from the
 * default view) and can never match a date window.
 *
 * @returns {{ items: object[], window: ReturnType<typeof periodWindow> }}
 */
export function applyFeedbackCriteria(list, criteria, now = new Date()) {
  const c = withDefaults(criteria);
  const entries = Array.isArray(list) ? list.filter((e) => e && typeof e === "object") : [];
  const window = periodWindow(c, now);

  /* An unusable custom range shows nothing rather than a list that looks
     filtered but is not; the screen explains why. */
  if (window.error === "reversed" || window.error === "invalid") return { items: [], window };

  const start = window.start ? window.start.getTime() : null;
  const end = window.end ? window.end.getTime() : null;
  const food = c.food === "all" ? null : Number(c.food);
  const service = c.service === "all" ? null : Number(c.service);
  const q = normalizeSearchText(c.query);

  const items = entries.filter((e) => {
    if (start !== null || end !== null) {
      const t = entryTime(e);
      if (!Number.isFinite(t)) return false;
      if (start !== null && t < start) return false;
      if (end !== null && t >= end) return false;
    }
    if (food !== null && validRating(e.foodRating) !== food) return false;
    if (service !== null && validRating(e.serviceRating) !== service) return false;
    if (c.comments === "with" && !hasComment(e)) return false;
    if (q && !SEARCH_FIELDS.some((f) => normalizeSearchText(e[f]).includes(q))) return false;
    return true;
  });

  return { items: sortFeedback(items, c.sort), window };
}

/* Final tie-break: the record id, compared as plain strings so the order is
   the same in every locale and a re-render never reshuffles equal cards. */
function compareId(a, b) {
  const x = String(a?.id ?? "");
  const y = String(b?.id ?? "");
  return x < y ? -1 : x > y ? 1 : 0;
}

/* Chronological, in either direction; an unreadable date sorts after every
   readable one in BOTH directions. */
function compareByDate(a, b, newestFirst) {
  const ta = entryTime(a);
  const tb = entryTime(b);
  const fa = Number.isFinite(ta);
  const fb = Number.isFinite(tb);
  if (fa && fb && ta !== tb) return newestFirst ? tb - ta : ta - tb;
  if (fa !== fb) return fa ? -1 : 1;
  return compareId(a, b);
}
const compareNewest = (a, b) => compareByDate(a, b, true);

/**
 * A sorted COPY.
 *   newest  — by date, newest first.
 *   oldest  — by date, oldest first.
 *   highest — by the review's own mean of food and service, highest first.
 *   lowest  — by that mean, lowest first.
 * Rating ties go newest first, then by id. A review with no valid rating at
 * all is neither high nor low — it sorts after every rated review in both
 * rating orders. Unreadable dates sort last in both date orders.
 */
export function sortFeedback(list, sort = "newest") {
  const copy = Array.isArray(list) ? [...list] : [];
  if (sort === "oldest") return copy.sort((a, b) => compareByDate(a, b, false));
  if (sort !== "lowest" && sort !== "highest") return copy.sort(compareNewest);
  const dir = sort === "lowest" ? 1 : -1;
  return copy.sort((a, b) => {
    const ma = reviewMean(a);
    const mb = reviewMean(b);
    if (ma !== null && mb !== null && ma !== mb) return (ma - mb) * dir;
    if ((ma === null) !== (mb === null)) return ma === null ? 1 : -1;
    return compareNewest(a, b);
  });
}

/* ── Summary ──────────────────────────────────────────────────────────── */

const round1 = (n) => Math.round(n * 10) / 10;

/**
 * The summary of the visible set.
 *
 * Phase 128.1 — each dimension is averaged over its VALID ratings only
 * (whole numbers 1..5 by ratingValue). Before this, the screen used
 * summarizeFeedback(), which adds Number(x) || 0 for every record and divides
 * by all of them, so one legacy record with a missing or unreadable score
 * pulled the average down as if it were a zero-star rating. That shared
 * helper is left exactly as it is; only this display summary changed.
 *
 *   count          — every review in the set (a review with a missing score
 *                    still counts as a review)
 *   foodRated / serviceRated — how many valid scores each average is over
 *   averageFood / averageService — rounded to one decimal; null with no
 *                    valid score for that dimension
 *   overall        — unchanged formula: the mean of the two rounded
 *                    averages, one decimal; null unless both exist
 *
 * For fully valid data every figure is identical to Phase 128.
 */
export function summarizeVisibleFeedback(list) {
  const entries = Array.isArray(list) ? list.filter((e) => e && typeof e === "object") : [];
  let foodSum = 0, foodRated = 0, serviceSum = 0, serviceRated = 0;
  for (const e of entries) {
    const f = validRating(e.foodRating);
    if (f !== null) { foodSum += f; foodRated += 1; }
    const s = validRating(e.serviceRating);
    if (s !== null) { serviceSum += s; serviceRated += 1; }
  }
  const averageFood = foodRated ? round1(foodSum / foodRated) : null;
  const averageService = serviceRated ? round1(serviceSum / serviceRated) : null;
  const overall =
    averageFood === null || averageService === null ? null : round1((averageFood + averageService) / 2);
  return { count: entries.length, foodRated, serviceRated, averageFood, averageService, overall };
}
