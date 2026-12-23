/**
 * reservationData — Phase 129.3. Staff-managed table reservations, stored in
 * localStorage beside the tables they reference (the same demo/frontend
 * architecture as tableData, feedbackData and menuData).
 *
 * ── ONE RECORD PER RESERVATION ────────────────────────────────────────────
 * A booking for tables 3 and 4 is ONE record with tableIds ["tbl_3","tbl_4"].
 * Editing, cancelling or recording arrival changes that one record, so every
 * card that shows it updates together. Table records are never written.
 *
 * Record (schema enforced by reservationStore.isValidStoredReservation):
 *   id               "rsv_…", unique within the restaurant
 *   restaurantSlug   the owning restaurant
 *   tableIds         exact, unique stored table ids (≥ 1)
 *   tableSnapshots   [{id, tableNumber, displayName}] — labels for history,
 *                    so a booking still reads "Table 7" after table 7 is gone
 *   guestName        required
 *   partySize        guests for the WHOLE booking (not per table)
 *   phone, notes     optional strings ("" when empty); never shown on cards
 *   startAt, endAt   ISO-8601 UTC instants, end > start, half-open [start,end)
 *   status           confirmed | arrived | completed | cancelled | noShow
 *   revision         1 on create, +1 on every write — the stale-draft check
 *   createdAt, updatedAt, statusChangedAt
 * Unknown fields on stored records are kept untouched by every write.
 *
 * ── WHAT IT NEVER DOES ────────────────────────────────────────────────────
 * No QR changes, no orders, no bills, no occupancy, no availability, no
 * timers: a reservation changes state only when a staff member says so.
 * No seeding: a restaurant with no key has no reservations.
 *
 * ── CONCURRENCY, HONESTLY ─────────────────────────────────────────────────
 * Every write re-reads the store and the tables immediately before
 * committing and checks the record's revision, so a draft opened before
 * someone else saved is refused instead of overwriting their change. That is
 * a sequential check inside one browser's localStorage — not a transaction,
 * not a cross-device lock. A real backend is deferred.
 */

import {
  reservationsKey, readReservationsStored, RESERVATION_CHANGE_EVENT,
  RESERVATION_STATUS, BLOCKING_STATUSES, TERMINAL_STATUSES, STATUS_TRANSITIONS, LIMITS, isIsoInstant,
} from "./reservationStore.js";
import { getStoredTablesForReference } from "./tableData.js";
import { dayKeyOf, compareDayKeys } from "./reservationTime.js";

export { RESERVATION_STATUS, RESERVATION_CHANGE_EVENT, BLOCKING_STATUSES, TERMINAL_STATUSES, STATUS_TRANSITIONS, LIMITS };

/** How far before "now" a NEW booking may start (clock skew, a walk-in
    entered a few minutes late) — avoids false refusals from minute rounding. */
export const START_GRACE_MINUTES = 15;
/** How far ahead a booking may be made. A sanity bound, not a policy. */
export const MAX_DAYS_AHEAD = 730;

const MIN = 60000;

/* ═══════════════════════════════ Reading ════════════════════════════════ */

/**
 * This restaurant's reservations for display.
 * @returns {{state:"ok", list:object[]} | {state:"unavailable"}}
 */
export function getReservationsState(restaurantSlug) {
  const s = readReservationsStored(restaurantSlug);
  if (s.state === "missing") return { state: "ok", list: [] };
  if (s.state === "ok") return { state: "ok", list: s.list };
  return { state: "unavailable" };
}

/* ══════════════════════════════ Validation ══════════════════════════════ */

const PHONE = /^\+?[0-9][0-9 ()\-]*$/;
const trimStr = (v) => (typeof v === "string" ? v.trim() : "");

/**
 * Field-level validation of a create/edit payload. Pure: no storage.
 *
 * @param {object} input {tableIds, guestName, partySize, phone, notes, startAt, endAt}
 * @returns {{ok:true, value:object} | {ok:false, errors:Record<string,string>}}
 */
export function validateReservationInput(input) {
  const errors = {};
  const src = input && typeof input === "object" ? input : {};

  const tableIds = Array.isArray(src.tableIds) ? src.tableIds : null;
  if (!tableIds || tableIds.length === 0) errors.tableIds = "tables_required";
  else if (!tableIds.every((id) => typeof id === "string" && id !== "")) errors.tableIds = "tables_invalid";
  else if (new Set(tableIds).size !== tableIds.length) errors.tableIds = "tables_duplicate";
  else if (tableIds.length > LIMITS.tables) errors.tableIds = "tables_too_many";

  const guestName = trimStr(src.guestName).replace(/\s+/g, " ");
  if (!guestName) errors.guestName = "guest_required";
  else if (guestName.length > LIMITS.guestName) errors.guestName = "guest_too_long";

  const sizeText = typeof src.partySize === "number" ? String(src.partySize) : trimStr(src.partySize);
  const partySize = /^\d+$/.test(sizeText) ? Number(sizeText) : NaN;
  if (!Number.isInteger(partySize) || partySize < 1 || partySize > LIMITS.partySize) errors.partySize = "party_invalid";

  const phone = trimStr(src.phone);
  if (phone) {
    const digits = phone.replace(/\D/g, "").length;
    if (phone.length > LIMITS.phone || !PHONE.test(phone) || digits < 3 || digits > 20) errors.phone = "phone_invalid";
  }

  const notes = typeof src.notes === "string" ? src.notes.trim() : "";
  if (notes.length > LIMITS.notes) errors.notes = "notes_too_long";

  if (!isIsoInstant(src.startAt) || !isIsoInstant(src.endAt)) {
    errors.time = "time_invalid";
  } else {
    const start = Date.parse(src.startAt), end = Date.parse(src.endAt);
    if (end <= start) errors.time = "end_before_start";
    else if ((end - start) / MIN > LIMITS.maxDurationMinutes) errors.time = "duration_too_long";
  }

  if (Object.keys(errors).length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      tableIds: [...tableIds],
      guestName,
      partySize,
      phone,
      notes,
      startAt: new Date(Date.parse(src.startAt)).toISOString(),
      endAt: new Date(Date.parse(src.endAt)).toISOString(),
    },
  };
}

/**
 * Blocking reservations that overlap [start, end) on any of the given
 * tables. Half-open: 18:00–19:30 and 19:30–21:00 do not overlap.
 * Returns no contact details — only what staff need to resolve it.
 *
 * @returns {{reservationId:string, tableIds:string[], startAt:string, endAt:string, status:string}[]}
 */
export function findConflicts(list, { tableIds, startAt, endAt, excludeId = null }) {
  const start = Date.parse(startAt), end = Date.parse(endAt);
  if (!Number.isFinite(start) || !Number.isFinite(end) || !Array.isArray(tableIds)) return [];
  const wanted = new Set(tableIds);
  const out = [];
  for (const r of list || []) {
    if (r.id === excludeId || !BLOCKING_STATUSES.has(r.status)) continue;
    const shared = r.tableIds.filter((id) => wanted.has(id));
    if (shared.length === 0) continue;
    const rs = Date.parse(r.startAt), re = Date.parse(r.endAt);
    if (rs < end && re > start) {
      out.push({ reservationId: r.id, tableIds: shared, startAt: r.startAt, endAt: r.endAt, status: r.status });
    }
  }
  return out.sort((a, b) => Date.parse(a.startAt) - Date.parse(b.startAt) || (a.reservationId < b.reservationId ? -1 : 1));
}

/* Each id must name exactly ONE stored table of this restaurant. */
function resolveTables(restaurantSlug, tableIds) {
  const stored = getStoredTablesForReference(restaurantSlug);
  if (!stored) return { reason: "tables_unavailable" };
  const missing = [], ambiguous = [], found = [];
  for (const id of tableIds) {
    const hits = stored.filter((t) => t && t.id === id && (t.restaurantSlug == null || t.restaurantSlug === restaurantSlug));
    if (hits.length === 0) missing.push(id);
    else if (hits.length > 1) ambiguous.push(id);
    else found.push(hits[0]);
  }
  if (ambiguous.length) return { reason: "ambiguous_tables", tableIds: ambiguous };
  if (missing.length) return { reason: "unknown_tables", tableIds: missing };
  return { tables: found };
}

const snapshotOf = (t) => ({ id: t.id, tableNumber: t.tableNumber, displayName: typeof t.displayName === "string" ? t.displayName : "" });

/* ═══════════════════════════════ Writing ════════════════════════════════ */

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(new CustomEvent(RESERVATION_CHANGE_EVENT, { detail: { restaurantSlug } }));
  } catch {
    // no window (non-browser test runner without a shim)
  }
}

/** true only when the list was really stored; the event follows a real write. */
function writeReservations(restaurantSlug, list) {
  try {
    localStorage.setItem(reservationsKey(restaurantSlug), JSON.stringify(list));
  } catch {
    return false;
  }
  notifyChange(restaurantSlug);
  return true;
}

/** The list to write from: missing → [], unreadable → null (refuse). */
function readForWrite(restaurantSlug) {
  const s = readReservationsStored(restaurantSlug);
  if (s.state === "missing") return [];
  return s.state === "ok" ? s.list : null;
}

function genId(list) {
  const taken = new Set(list.map((r) => r.id));
  for (let i = 0; i < 50; i += 1) {
    const id = `rsv_${Math.random().toString(36).slice(2, 10)}`;
    if (id.length > 6 && !taken.has(id)) return id;
  }
  return null;
}

const nowIso = (now) => new Date(now).toISOString();

/**
 * Create a confirmed reservation.
 *
 * @param {{now?: number}} [options]
 * @returns {{ok:true, reservation:object}
 *   | {ok:false, reason:string, errors?:object, conflicts?:object[], tableIds?:string[]}}
 */
export function createReservation(restaurantSlug, input, { now = Date.now() } = {}) {
  const v = validateReservationInput(input);
  if (!v.ok) return { ok: false, reason: "invalid", errors: v.errors };
  const value = v.value;
  const start = Date.parse(value.startAt);
  if (start < now - START_GRACE_MINUTES * MIN) return { ok: false, reason: "invalid", errors: { time: "start_in_past" } };
  if (start > now + MAX_DAYS_AHEAD * 1440 * MIN) return { ok: false, reason: "invalid", errors: { time: "too_far_ahead" } };

  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const tables = resolveTables(restaurantSlug, value.tableIds);
  if (tables.reason) return { ok: false, reason: tables.reason, tableIds: tables.tableIds };
  const conflicts = findConflicts(list, value);
  if (conflicts.length) return { ok: false, reason: "conflict", conflicts };

  const id = genId(list);
  if (!id) return { ok: false, reason: "write_failed" };
  const stamp = nowIso(now);
  const record = {
    id,
    restaurantSlug,
    tableIds: value.tableIds,
    tableSnapshots: tables.tables.map(snapshotOf),
    guestName: value.guestName,
    partySize: value.partySize,
    phone: value.phone,
    notes: value.notes,
    startAt: value.startAt,
    endAt: value.endAt,
    status: RESERVATION_STATUS.CONFIRMED,
    revision: 1,
    createdAt: stamp,
    updatedAt: stamp,
    statusChangedAt: stamp,
  };
  if (!writeReservations(restaurantSlug, [...list, record])) return { ok: false, reason: "write_failed" };
  return { ok: true, reservation: record };
}

function locate(list, id) {
  if (typeof id !== "string" || id === "") return { reason: "not_found" };
  const at = [];
  list.forEach((r, i) => { if (r.id === id) at.push(i); });
  if (at.length === 0) return { reason: "not_found" };
  if (at.length > 1) return { reason: "storage_unavailable" }; // unreachable: the store refuses duplicate ids
  return { index: at[0] };
}

const EDITABLE = ["tableIds", "guestName", "partySize", "phone", "notes", "startAt", "endAt"];
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Edit an OPEN (confirmed or arrived) reservation. Identity, restaurant and
 * status cannot be patched here. All fields are re-validated; the selected
 * tables are re-resolved against stored tables on every save (Phase 129.5a)
 * and conflicts are re-checked whenever tables or times change. A valid
 * no-op writes nothing.
 *
 * @param {{expectedRevision:number, now?: number}} options
 */
export function updateReservation(restaurantSlug, reservationId, input, { expectedRevision, now = Date.now() } = {}) {
  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const found = locate(list, reservationId);
  if (found.reason) return { ok: false, reason: found.reason };
  const current = list[found.index];
  if (!Number.isInteger(expectedRevision) || current.revision !== expectedRevision) {
    return { ok: false, reason: "stale", current };
  }
  if (TERMINAL_STATUSES.has(current.status)) return { ok: false, reason: "read_only" };

  const v = validateReservationInput(input);
  if (!v.ok) return { ok: false, reason: "invalid", errors: v.errors };
  const value = v.value;

  /* Phase 129.5a — every save re-checks every selected table against the
     restaurant's stored tables, even when the ids are the same as before: a
     table can be deleted once the booking stops protecting it (its interval
     ended), and the editor's list may be older than storage. Deleted,
     ambiguous, foreign or unreadable references are refused before anything
     else is decided — an unchanged save included — so nothing is written and
     nothing is repaired. Snapshots still change only when the tables do. */
  const tables = resolveTables(restaurantSlug, value.tableIds);
  if (tables.reason) return { ok: false, reason: tables.reason, tableIds: tables.tableIds };

  const tablesChanged = !same(value.tableIds, current.tableIds);
  const timesChanged = value.startAt !== current.startAt || value.endAt !== current.endAt;
  const changed = EDITABLE.some((k) => !same(value[k], current[k] ?? (k === "phone" || k === "notes" ? "" : undefined)));
  if (!changed) return { ok: true, unchanged: true, reservation: current };

  if (timesChanged && Date.parse(value.endAt) <= now) return { ok: false, reason: "invalid", errors: { time: "end_in_past" } };
  if (timesChanged && Date.parse(value.startAt) > now + MAX_DAYS_AHEAD * 1440 * MIN) {
    return { ok: false, reason: "invalid", errors: { time: "too_far_ahead" } };
  }

  let snapshots = Array.isArray(current.tableSnapshots) ? current.tableSnapshots : [];
  if (tablesChanged) snapshots = tables.tables.map(snapshotOf);
  if (tablesChanged || timesChanged) {
    const conflicts = findConflicts(list, { ...value, excludeId: current.id });
    if (conflicts.length) return { ok: false, reason: "conflict", conflicts };
  }

  const next = {
    ...current,
    tableIds: value.tableIds,
    tableSnapshots: snapshots,
    guestName: value.guestName,
    partySize: value.partySize,
    phone: value.phone,
    notes: value.notes,
    startAt: value.startAt,
    endAt: value.endAt,
    revision: current.revision + 1,
    updatedAt: nowIso(now),
  };
  const out = list.slice();
  out[found.index] = next;
  if (!writeReservations(restaurantSlug, out)) return { ok: false, reason: "write_failed" };
  return { ok: true, reservation: next };
}

/**
 * Manual lifecycle step. Allowed: confirmed → arrived | cancelled | noShow,
 * arrived → completed. Terminal records never move again.
 *   arrived   not on a future restaurant day (guests can't arrive next week)
 *   noShow    only once the booking's start has passed
 *
 * @param {{expectedRevision:number, now?: number, timeZone: string}} options
 */
export function changeReservationStatus(restaurantSlug, reservationId, nextStatus, { expectedRevision, now = Date.now(), timeZone } = {}) {
  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const found = locate(list, reservationId);
  if (found.reason) return { ok: false, reason: found.reason };
  const current = list[found.index];
  if (!Number.isInteger(expectedRevision) || current.revision !== expectedRevision) {
    return { ok: false, reason: "stale", current };
  }
  const allowed = STATUS_TRANSITIONS[current.status] || [];
  if (!allowed.includes(nextStatus)) return { ok: false, reason: "transition_forbidden" };
  const start = Date.parse(current.startAt);
  if (nextStatus === RESERVATION_STATUS.ARRIVED) {
    if (!timeZone) return { ok: false, reason: "invalid" };
    if (compareDayKeys(dayKeyOf(timeZone, start), dayKeyOf(timeZone, now)) > 0) return { ok: false, reason: "too_early" };
  }
  if (nextStatus === RESERVATION_STATUS.NO_SHOW && now < start) return { ok: false, reason: "not_started" };

  const stamp = nowIso(now);
  const next = { ...current, status: nextStatus, revision: current.revision + 1, updatedAt: stamp, statusChangedAt: stamp };
  const out = list.slice();
  out[found.index] = next;
  if (!writeReservations(restaurantSlug, out)) return { ok: false, reason: "write_failed" };
  return { ok: true, reservation: next };
}

/* ── Phase 129.4 — a status change bound to the revision staff saw ──────── */

/**
 * Capture a status request against the record as it was displayed. The
 * revision travels with the request (through a confirmation dialog and any
 * refresh behind it), so a later change by another tab is never overwritten.
 */
export function statusRequest(reservation, nextStatus) {
  if (!reservation || typeof reservation.id !== "string" || !Number.isInteger(reservation.revision)) return null;
  return { id: reservation.id, next: nextStatus, expectedRevision: reservation.revision };
}

/**
 * Apply a captured request: the captured revision is the ONLY revision
 * used. A newer record answers "stale" and stays exactly as it is.
 */
export function applyStatusRequest(restaurantSlug, request, { now = Date.now(), timeZone } = {}) {
  if (!request || !Number.isInteger(request.expectedRevision)) return { ok: false, reason: "stale" };
  return changeReservationStatus(restaurantSlug, request.id, request.next, {
    expectedRevision: request.expectedRevision, now, timeZone,
  });
}
