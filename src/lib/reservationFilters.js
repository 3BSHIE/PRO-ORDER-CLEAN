/**
 * reservationFilters — Phase 129.3. Pure, storage-free questions about
 * reservations for the Tables & Access screen: which bookings touch a day,
 * what state each is in RIGHT NOW, and whether a table matches the booking
 * filter. Nothing here writes, and nothing here changes because time passes —
 * the caller passes `now`.
 */

import { RESERVATION_STATUS as S, BLOCKING_STATUSES, snapshotsOf } from "./reservationStore.js";

export const RESERVATION_FILTERS = ["all", "booked", "free", "now", "arrived", "completed", "cancelled", "noShow"];
export const DEFAULT_RESERVATION_FILTER = "all";

const ms = (iso) => Date.parse(iso);

/** Half-open [start, end) intersects [dayStart, dayEnd). */
export function intersects(r, rangeStart, rangeEnd) {
  return ms(r.startAt) < rangeEnd && ms(r.endAt) > rangeStart;
}

/** A booking that still means something for the day: not cancelled, not a no-show. */
export function isMeaningful(r) {
  return r.status !== S.CANCELLED && r.status !== S.NO_SHOW;
}

/** Confirmed/arrived AND the present instant lies inside the booking. */
export function isReservedNow(r, now) {
  return BLOCKING_STATUSES.has(r.status) && ms(r.startAt) <= now && now < ms(r.endAt);
}

/**
 * The derived, time-relative state shown on a card. Never stored.
 *   upcoming  confirmed, not started
 *   current   confirmed, in its interval (booked now — not proof anyone is seated)
 *   overdue   confirmed, interval over, never resolved (awaiting staff)
 *   seated    arrived, interval not over
 *   overstay  arrived, interval over, not yet completed
 *   completed | cancelled | noShow — the stored terminal status
 */
export function reservationPhase(r, now) {
  const start = ms(r.startAt), end = ms(r.endAt);
  if (r.status === S.CONFIRMED) return now < start ? "upcoming" : now < end ? "current" : "overdue";
  if (r.status === S.ARRIVED) return now < end ? "seated" : "overstay";
  return r.status;
}

/** Chronological, deterministic: start, end, created, id. */
export function compareReservations(a, b) {
  return (ms(a.startAt) - ms(b.startAt))
    || (ms(a.endAt) - ms(b.endAt))
    || (String(a.createdAt || "") < String(b.createdAt || "") ? -1 : String(a.createdAt || "") > String(b.createdAt || "") ? 1 : 0)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/**
 * tableId → that table's bookings intersecting the day, in order. A
 * multi-table booking appears under each of its tables (same object).
 */
export function reservationsByTable(list, bounds) {
  const map = new Map();
  if (!bounds) return map;
  for (const r of list || []) {
    if (!intersects(r, bounds.start, bounds.end)) continue;
    for (const id of r.tableIds) {
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(r);
    }
  }
  for (const arr of map.values()) arr.sort(compareReservations);
  return map;
}

/** Does one booking satisfy a booking filter? (For highlighting a match.) */
export function reservationMatchesFilter(r, filter, { now, isToday }) {
  switch (filter) {
    case "booked": return isMeaningful(r);
    case "now": return isToday && isReservedNow(r, now);
    case "arrived": return r.status === S.ARRIVED;
    case "completed": return r.status === S.COMPLETED;
    case "cancelled": return r.status === S.CANCELLED;
    case "noShow": return r.status === S.NO_SHOW;
    default: return true;
  }
}

/**
 * Does a table (given its bookings for the chosen day) pass the filter?
 *   all     every table
 *   booked  at least one meaningful booking that day
 *   free    no meaningful booking that day (cancelled/no-show don't count)
 *   now     today only: a confirmed/arrived booking contains this instant
 *   status  at least one booking that day in that stored status
 */
export function tableMatchesReservationFilter(dayList, filter, ctx) {
  const list = dayList || [];
  if (filter === "all" || !RESERVATION_FILTERS.includes(filter)) return true;
  if (filter === "free") return !list.some(isMeaningful);
  return list.some((r) => reservationMatchesFilter(r, filter, ctx));
}

/** Unique reservation ids across lists (a 3-table booking counts once). */
export function uniqueReservationCount(lists, predicate = () => true) {
  const ids = new Set();
  for (const arr of lists) for (const r of arr) if (predicate(r)) ids.add(r.id);
  return ids.size;
}

/**
 * Bookings for the day that reference tables no longer stored, grouped by
 * the old table id with its snapshot label — history, not inventory.
 */
export function removedTableGroups(byTable, liveIds) {
  const groups = [];
  for (const [tableId, list] of byTable) {
    if (liveIds.has(tableId)) continue;
    const snap = list.map((r) => snapshotsOf(r).find((s) => s && s.id === tableId)).find(Boolean) || null;
    groups.push({ tableId, snapshot: snap, reservations: list });
  }
  const num = (g) => Number(g.snapshot?.tableNumber);
  return groups.sort((a, b) => (Number.isFinite(num(a)) ? num(a) : Infinity) - (Number.isFinite(num(b)) ? num(b) : Infinity)
    || (a.tableId < b.tableId ? -1 : 1));
}

/* ── Phase 129.4 ─────────────────────────────────────────────────────────── */

/** Trim, collapse whitespace, lowercase — the page search's normalisation. */
export function normalizeQuery(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/** Guest-name substring match against an already normalised query. */
export function guestMatches(r, normalizedQuery) {
  if (!normalizedQuery) return false;
  return normalizeQuery(r?.guestName).includes(normalizedQuery);
}

/**
 * The bookings of one table that a card can show under the booking filter:
 * meaningful ones, plus cancelled / no-show only when that status is the
 * filter. Guest search looks at exactly these, so a match can never come from
 * a booking the card would not show.
 */
export function eligibleBookings(dayList, filter, ctx) {
  return (dayList || []).filter((r) => isMeaningful(r)
    || ((filter === "cancelled" || filter === "noShow") && reservationMatchesFilter(r, filter, ctx)));
}

/** The guest-matching bookings among the eligible ones (none when no query). */
export function guestMatchesFor(dayList, normalizedQuery, filter, ctx) {
  if (!normalizedQuery) return [];
  const narrowing = filter !== "all" && filter !== "free";
  return eligibleBookings(dayList, filter, ctx)
    .filter((r) => (!narrowing || reservationMatchesFilter(r, filter, ctx)) && guestMatches(r, normalizedQuery));
}

/**
 * The other tables of a multi-table booking, for a card or a list: self
 * excluded, stored order kept. `limit` bounds the inline list; the rest is a
 * count, and the full list stays in the detail dialog.
 */
export function linkedTables(r, selfId, limit = 2) {
  const others = (r?.tableIds || []).filter((id) => id !== selfId);
  return { all: others, shown: others.slice(0, Math.max(0, limit)), more: Math.max(0, others.length - Math.max(0, limit)) };
}

/**
 * Should the date / search / booking controls stay on screen? Whenever the
 * page can write tables AND there is something to navigate: live tables, or
 * any readable reservation history for this restaurant (a deleted last table
 * must not trap staff on a day with nothing to show).
 */
export function showReservationControls({ writable, liveCount, rsvState, rsvCount }) {
  if (!writable) return false;
  if (liveCount > 0) return true;
  return rsvState === "ok" && rsvCount > 0;
}

/**
 * Whole minutes between two stored instants (overnight-correct, never stored).
 * null when either instant is unusable.
 */
export function durationMinutes(r) {
  const s = Date.parse(r?.startAt), e = Date.parse(r?.endAt);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e <= s) return null;
  return Math.round((e - s) / 60000);
}

/**
 * Time-first availability of each table for a proposed interval: "free",
 * "conflict" (with the blocking bookings, contact data excluded) or
 * "unknown" when the schedule or the store cannot be trusted. Never
 * "free" without a valid interval and a readable store.
 */
export function tableAvailability(list, tableIds, { startMs, endMs, excludeId, readable }) {
  const out = new Map();
  const valid = readable && Number.isFinite(startMs) && Number.isFinite(endMs) && endMs > startMs;
  for (const id of tableIds) {
    if (!valid) { out.set(id, { state: "unknown", conflicts: [] }); continue; }
    const conflicts = (list || []).filter((r) => r.id !== excludeId && BLOCKING_STATUSES.has(r.status)
      && r.tableIds.includes(id) && ms(r.startAt) < endMs && ms(r.endAt) > startMs)
      .sort(compareReservations)
      .map((r) => ({ id: r.id, startAt: r.startAt, endAt: r.endAt, status: r.status }));
    out.set(id, { state: conflicts.length ? "conflict" : "free", conflicts });
  }
  return out;
}

/* ── Phase 129.5 ─────────────────────────────────────────────────────── */

/** How many booking previews a card shows before "+N more". */
export const CARD_PREVIEW_LIMIT = 2;

/**
 * The bookings a card previews, bounded. Same rules as Phase 129.4, with
 * the bound made exact: at most `limit` previews (two sit side by side on a
 * wide card), the rest behind "+N more" — EXCEPT guest-search matches,
 * which are never hidden. Order is chronological; a narrowing booking
 * filter's matches lead; an unfiltered day that must truncate starts at the
 * first booking still open so a finished lunch never hides who is seated.
 *
 * @returns {{shown:object[], hidden:number, isMatch:(r:object)=>boolean}}
 */
export function previewBookings(bookings, { filter = "all", ctx, guestHits = null, limit = CARD_PREVIEW_LIMIT } = {}) {
  const list = bookings || [];
  const narrowing = filter !== "all" && filter !== "free";
  const hitIds = guestHits && guestHits.length ? new Set(guestHits.map((r) => r.id)) : null;
  const matches = (r) => reservationMatchesFilter(r, filter, ctx);
  const isMatch = (r) => (hitIds ? hitIds.has(r.id) : narrowing && matches(r));
  let shown;
  if (hitIds) {
    const hits = list.filter((r) => hitIds.has(r.id));
    const rest = list.filter((r) => !hitIds.has(r.id));
    shown = [...hits, ...rest.slice(0, Math.max(0, limit - hits.length))];
  } else {
    const ordered = narrowing ? [...list.filter(matches), ...list.filter((r) => !matches(r))] : list;
    shown = ordered;
    if (ordered.length > limit) {
      let from = narrowing ? 0 : ordered.findIndex((r) => r.status === S.CONFIRMED || r.status === S.ARRIVED);
      if (from < 0) from = ordered.length - limit;
      from = Math.min(from, ordered.length - limit);
      shown = ordered.slice(from, from + limit);
    }
  }
  return { shown, hidden: list.length - shown.length, isMatch };
}

/** The page view a "Reset view" returns to: no search, all tables, today. */
export const DEFAULT_TABLE_VIEW = Object.freeze({ query: "", status: "all", booking: DEFAULT_RESERVATION_FILTER, day: null });

/** Filters inside the filter popover that narrow the list (the badge count). */
export function activeFilterCount({ status = "all", booking = DEFAULT_RESERVATION_FILTER } = {}) {
  return (status !== "all" ? 1 : 0) + (booking !== DEFAULT_RESERVATION_FILTER ? 1 : 0);
}

/** Whether anything differs from DEFAULT_TABLE_VIEW (Reset has work to do). */
export function isDefaultTableView({ query = "", status = "all", booking = DEFAULT_RESERVATION_FILTER, day = null } = {}) {
  return String(query).trim() === "" && status === "all" && booking === DEFAULT_RESERVATION_FILTER && day === null;
}
