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

const ISO_INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?Z$/;
/**
 * A UTC instant spelled the way writers spell it, AND naming a real moment.
 * Date.parse quietly rolls "2026-02-30" over to 2 March, so every calendar
 * and clock component is checked against what it round-trips to (Phase 129.4).
 */
export function isIsoInstant(value) {
  if (typeof value !== "string") return false;
  const m = ISO_INSTANT.exec(value);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1, 7).map(Number);
  const ms = Date.UTC(y, mo - 1, d, h, mi, s);
  if (!Number.isFinite(ms)) return false;
  const back = new Date(ms);
  return back.getUTCFullYear() === y && back.getUTCMonth() === mo - 1 && back.getUTCDate() === d
    && back.getUTCHours() === h && back.getUTCMinutes() === mi && back.getUTCSeconds() === s;
}

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
const nonEmptyString = (v) => typeof v === "string" && v.trim() !== "";
/* Type check only: the writer copies the live table's number as stored, and
   older tables may hold it as a string or not at all. Objects, booleans and
   arrays are never a table number. */
const isTableNumberLike = (v) => v == null || Number.isFinite(v) || (typeof v === "string" && v.length <= 32);

/**
 * The history labels of a booking (Phase 129.4). Absent means a record from
 * before snapshots existed and is read as "no labels"; anything present must
 * be an array of {id, tableNumber, displayName} records whose ids are unique
 * and belong to the booking. Nothing is repaired; a bad container makes the
 * whole store unreadable, which the screens already treat as "unavailable".
 */
export function isValidTableSnapshots(snaps, tableIds) {
  if (snaps === undefined) return true;
  if (!Array.isArray(snaps) || snaps.length > LIMITS.tables) return false;
  const seen = new Set();
  for (const sn of snaps) {
    if (!isRecord(sn) || !nonEmptyString(sn.id)) return false;
    if (seen.has(sn.id) || !tableIds.includes(sn.id)) return false;
    seen.add(sn.id);
    if (!isTableNumberLike(sn.tableNumber)) return false;
    if (sn.displayName !== undefined && typeof sn.displayName !== "string") return false;
  }
  return true;
}

/** The snapshot list of a record that already passed validation. */
export function snapshotsOf(rec) {
  return Array.isArray(rec?.tableSnapshots) ? rec.tableSnapshots : [];
}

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
  if (!isValidTableSnapshots(rec.tableSnapshots, rec.tableIds)) return false;
  for (const k of ["createdAt", "updatedAt", "statusChangedAt"]) {
    if (rec[k] !== undefined && !isIsoInstant(rec[k])) return false;
  }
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
