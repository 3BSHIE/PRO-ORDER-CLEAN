/**
 * reservationStore — Phase 129.3. READ-ONLY access to a restaurant's stored
 * reservations, plus the schema every stored record must satisfy.
 *
 * Split from reservationData.js for one reason: tableData.deleteTable must
 * ask "does a live booking still need this table?" before it deletes, while
 * reservationData must read the stored tables to validate a booking. Two
 * modules importing each other is a cycle; this file imports nothing from
 * either, so tableData → reservationStore ← reservationData stays a tree.
 *
 * ── STORAGE ───────────────────────────────────────────────────────────────
 *   key   pro_order_reservations:<restaurantSlug>
 *   value a JSON array, one canonical record per reservation (a booking for
 *         three tables is ONE record carrying three table ids — never three
 *         records, and nothing is ever written into the table records)
 *
 * Read states, exactly as tableData classifies tables:
 *   missing     nothing stored yet → an empty list. Nothing is seeded, ever:
 *               there are no demo reservations.
 *   ok          an array of valid records (possibly empty)
 *   unreadable  storage throws, the value is not JSON, not an array, or ANY
 *               record fails the schema (wrong restaurant, malformed times,
 *               unknown status, duplicate ids…). One bad record makes the
 *               whole store unreadable, because a guard that skipped it could
 *               not prove a table is free — and nothing ever overwrites it.
 */

export const RESERVATIONS_KEY_PREFIX = "pro_order_reservations";
export const RESERVATION_CHANGE_EVENT = "pro-order-reservation-change";

export function reservationsKey(restaurantSlug) {
  return `${RESERVATIONS_KEY_PREFIX}:${restaurantSlug}`;
}

/* ── Lifecycle vocabulary ──────────────────────────────────────────────── */
export const RESERVATION_STATUS = {
  CONFIRMED: "confirmed",
  ARRIVED: "arrived",
  COMPLETED: "completed",
  CANCELLED: "cancelled",
  NO_SHOW: "noShow",
};
const S = RESERVATION_STATUS;
export const RESERVATION_STATUSES = [S.CONFIRMED, S.ARRIVED, S.COMPLETED, S.CANCELLED, S.NO_SHOW];
/** Statuses that hold their interval: a new booking may not overlap them. */
export const BLOCKING_STATUSES = new Set([S.CONFIRMED, S.ARRIVED]);
/** Historical: read-only, never block, never reopen. */
export const TERMINAL_STATUSES = new Set([S.COMPLETED, S.CANCELLED, S.NO_SHOW]);

/** The one allowed transition table. Anything not listed is refused. */
export const STATUS_TRANSITIONS = {
  [S.CONFIRMED]: [S.ARRIVED, S.CANCELLED, S.NO_SHOW],
  [S.ARRIVED]: [S.COMPLETED],
  [S.COMPLETED]: [],
  [S.CANCELLED]: [],
  [S.NO_SHOW]: [],
};

/* ── Field bounds (sanity, not business policy) ────────────────────────── */
export const LIMITS = {
  guestName: 80,
  phone: 32,
  notes: 500,
  partySize: 999,
  maxDurationMinutes: 24 * 60,
  tables: 50,
};

const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export function isIsoInstant(value) {
  return typeof value === "string" && ISO_INSTANT.test(value) && Number.isFinite(Date.parse(value));
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";

/**
 * Does one stored record satisfy the schema for THIS restaurant?
 * Unknown extra fields are allowed (and preserved by writers).
 */
export function isValidStoredReservation(rec, restaurantSlug) {
  if (!isRecord(rec)) return false;
  if (!nonEmptyString(rec.id) || rec.restaurantSlug !== restaurantSlug) return false;
  if (!Array.isArray(rec.tableIds) || rec.tableIds.length === 0 || rec.tableIds.length > LIMITS.tables) return false;
  if (!rec.tableIds.every(nonEmptyString) || new Set(rec.tableIds).size !== rec.tableIds.length) return false;
  if (!nonEmptyString(rec.guestName)) return false;
  if (!Number.isInteger(rec.partySize) || rec.partySize < 1 || rec.partySize > LIMITS.partySize) return false;
  if (!isIsoInstant(rec.startAt) || !isIsoInstant(rec.endAt)) return false;
  if (Date.parse(rec.endAt) <= Date.parse(rec.startAt)) return false;
  if (!RESERVATION_STATUSES.includes(rec.status)) return false;
  if (!Number.isInteger(rec.revision) || rec.revision < 1) return false;
  if (rec.phone != null && typeof rec.phone !== "string") return false;
  if (rec.notes != null && typeof rec.notes !== "string") return false;
  return true;
}

/**
 * Exactly what is stored, classified. Never writes.
 * @returns {{state:"missing"} | {state:"ok", list:object[]} | {state:"unreadable"}}
 */
export function readReservationsStored(restaurantSlug) {
  if (typeof restaurantSlug !== "string" || restaurantSlug === "") return { state: "unreadable" };
  let raw;
  try {
    raw = localStorage.getItem(reservationsKey(restaurantSlug));
  } catch {
    return { state: "unreadable" };
  }
  if (raw === null) return { state: "missing" };
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { state: "unreadable" };
  }
  if (!Array.isArray(parsed)) return { state: "unreadable" };
  const ids = new Set();
  for (const rec of parsed) {
    if (!isValidStoredReservation(rec, restaurantSlug)) return { state: "unreadable" };
    if (ids.has(rec.id)) return { state: "unreadable" }; // ambiguous identity
    ids.add(rec.id);
  }
  return { state: "ok", list: parsed };
}

/**
 * Bookings that still need this table: blocking status AND an end that has
 * not passed. The table-delete guard.
 *
 * @returns {{state:"ok", blocking:object[]} | {state:"unreadable"}}
 */
export function liveReservationsForTable(restaurantSlug, tableId, now = Date.now()) {
  const s = readReservationsStored(restaurantSlug);
  if (s.state === "unreadable") return { state: "unreadable" };
  const list = s.state === "ok" ? s.list : [];
  const blocking = list.filter((r) =>
    BLOCKING_STATUSES.has(r.status) && Date.parse(r.endAt) > now && r.tableIds.includes(tableId));
  return { state: "ok", blocking };
}
