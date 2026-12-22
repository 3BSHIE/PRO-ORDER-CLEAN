/**
 * reservationFilters — Phase 129.3. Pure, storage-free questions about
 * reservations for the Tables & Access screen: which bookings touch a day,
 * what state each is in RIGHT NOW, and whether a table matches the booking
 * filter. Nothing here writes, and nothing here changes because time passes —
 * the caller passes `now`.
 */

import { RESERVATION_STATUS as S, BLOCKING_STATUSES } from "./reservationStore.js";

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
    const snap = list.map((r) => (r.tableSnapshots || []).find((s) => s.id === tableId)).find(Boolean) || null;
    groups.push({ tableId, snapshot: snap, reservations: list });
  }
  const num = (g) => Number(g.snapshot?.tableNumber);
  return groups.sort((a, b) => (Number.isFinite(num(a)) ? num(a) : Infinity) - (Number.isFinite(num(b)) ? num(b) : Infinity)
    || (a.tableId < b.tableId ? -1 : 1));
}
