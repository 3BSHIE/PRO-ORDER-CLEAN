/**
 * feedbackFilters — Phase 128. Pure, read-only helpers for the Admin Feedback
 * screen: the period window, the rating/comment filters, the two sort orders,
 * and the summary of whatever set is on screen.
 *
 * Nothing here reads or writes storage, and no input array or record is ever
 * mutated: every function returns a new array (or a plain value), so the
 * order getFeedback() produced — and the records themselves — are untouched.
 *
 * Dates are LOCAL CALENDAR DAYS, as the Feedback screen's day grouping always
 * used: "Today" is local midnight to the next local midnight. The orders'
 * business-day cutoff is a different concept and is deliberately not used.
 */

import { summarizeFeedback } from "./feedbackData.js";

export const PERIODS = ["all", "today", "7d", "30d", "custom"];
export const SORTS = ["newest", "lowest"];
export const RATING_VALUES = [1, 2, 3, 4, 5];

/** The view a manager lands on: everything, newest first. */
export const DEFAULT_CRITERIA = Object.freeze({
  period: "all",
  from: "",
  until: "",
  food: "all",
  service: "all",
  comments: "all",
  sort: "newest",
});

/** True when anything differs from DEFAULT_CRITERIA (drives "Reset"). */
export function isDefaultCriteria(criteria) {
  const c = { ...DEFAULT_CRITERIA, ...(criteria || {}) };
  return Object.keys(DEFAULT_CRITERIA).every((k) => String(c[k]) === String(DEFAULT_CRITERIA[k]));
}

/** Whether any criterion narrows the set (sort alone does not). */
export function isFiltering(criteria) {
  const c = { ...DEFAULT_CRITERIA, ...(criteria || {}) };
  return c.period !== "all" || c.food !== "all" || c.service !== "all" || c.comments !== "all";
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
 *   all     → no window
 *   today   → today 00:00 → tomorrow 00:00
 *   7d      → the last 7 calendar days including today
 *   30d     → the last 30 calendar days including today
 *   custom  → From 00:00 → the day after Until 00:00; either side may be
 *             left open. A reversed or unreadable range is reported, never
 *             silently "fixed".
 *
 * @returns {{ start: Date|null, end: Date|null, error: null|"reversed"|"invalid"|"empty" }}
 */
export function periodWindow(criteria, now = new Date()) {
  const c = { ...DEFAULT_CRITERIA, ...(criteria || {}) };
  const today = startOfLocalDay(now);
  const tomorrow = addLocalDays(today, 1);
  switch (c.period) {
    case "today":
      return { start: today, end: tomorrow, error: null };
    case "7d":
      return { start: addLocalDays(today, -6), end: tomorrow, error: null };
    case "30d":
      return { start: addLocalDays(today, -29), end: tomorrow, error: null };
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
 * The reviews matching every active criterion (AND), in the requested order.
 *
 * Never mutates `list` or its records. An entry with an unreadable date is
 * kept when no date window applies (so nothing silently disappears from the
 * default view) and can never match a date window.
 *
 * @returns {{ items: object[], window: ReturnType<typeof periodWindow> }}
 */
export function applyFeedbackCriteria(list, criteria, now = new Date()) {
  const c = { ...DEFAULT_CRITERIA, ...(criteria || {}) };
  const entries = Array.isArray(list) ? list.filter((e) => e && typeof e === "object") : [];
  const window = periodWindow(c, now);

  /* An unusable custom range shows nothing rather than a list that looks
     filtered but is not; the screen explains why. */
  if (window.error === "reversed" || window.error === "invalid") return { items: [], window };

  const start = window.start ? window.start.getTime() : null;
  const end = window.end ? window.end.getTime() : null;
  const food = c.food === "all" ? null : Number(c.food);
  const service = c.service === "all" ? null : Number(c.service);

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
    return true;
  });

  return { items: sortFeedback(items, c.sort), window };
}

/* Newest first; an unreadable date sorts after every readable one. Ties keep
   a deterministic order by id so a re-render never reshuffles equal cards. */
function compareNewest(a, b) {
  const ta = entryTime(a);
  const tb = entryTime(b);
  const fa = Number.isFinite(ta);
  const fb = Number.isFinite(tb);
  if (fa && fb && ta !== tb) return tb - ta;
  if (fa !== fb) return fa ? -1 : 1;
  return String(a?.id ?? "").localeCompare(String(b?.id ?? ""));
}

/**
 * A sorted COPY.
 *   newest — by date, newest first.
 *   lowest — by the review's own mean of food and service, lowest first;
 *            ties newest first. A review with no valid rating at all is not
 *            "low" — it sorts after every rated review.
 */
export function sortFeedback(list, sort = "newest") {
  const copy = Array.isArray(list) ? [...list] : [];
  if (sort !== "lowest") return copy.sort(compareNewest);
  return copy.sort((a, b) => {
    const ma = reviewMean(a);
    const mb = reviewMean(b);
    if (ma !== null && mb !== null && ma !== mb) return ma - mb;
    if ((ma === null) !== (mb === null)) return ma === null ? 1 : -1;
    return compareNewest(a, b);
  });
}

/* ── Summary ──────────────────────────────────────────────────────────── */

/**
 * The existing summary contract (summarizeFeedback — count and the two
 * averages, unchanged) plus the overall figure exactly as the screen has
 * computed it since Phase 76: the mean of the two averages, one decimal,
 * null unless both exist.
 */
export function summarizeVisibleFeedback(list) {
  const summary = summarizeFeedback(list);
  const overall =
    summary.averageFood === null || summary.averageService === null
      ? null
      : Math.round(((summary.averageFood + summary.averageService) / 2) * 10) / 10;
  return { ...summary, overall };
}
