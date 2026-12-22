/**
 * tableData — localStorage-backed table (and QR access) storage for the
 * demo, replacing the static TABLES array in src/data/mockRestaurant.js
 * with a real Admin Tables & QR Management interface (Phase 22).
 *
 * Restaurant isolation:
 *   Every function takes a `restaurantSlug` as its first argument and
 *   reads/writes a key scoped to that restaurant alone
 *   (`pro_order_tables:<slug>`) — the exact same pattern already used for
 *   the menu data layer (src/lib/menuData.js). Editing Lumière's tables can
 *   never touch another restaurant's tables.
 *
 * Why the seed data lives here (not mockRestaurant.js):
 *   mockRestaurant.js keeps only the truly static RESTAURANT record. Tables
 *   are now admin-editable data, so — like menu categories/items — they get
 *   seeded into localStorage once and read/written through here from then
 *   on. Every write dispatches a "pro-order-table-change" event (same
 *   architecture as "pro-order-menu-change"), so src/lib/useTableData.js
 *   can re-render any screen watching this restaurant's tables.
 *
 * Historical order safety:
 *   Orders already placed store their own tableId/tableNumber/qrToken
 *   snapshot at the moment the order was created (see
 *   src/lib/customerOrders.js) — renaming, deactivating, deleting, or
 *   regenerating a table's QR token here never rewrites historical order
 *   data, exactly like editing a menu item never rewrites past receipts.
 *
 * ── Phase 129 — QR is the only access method ─────────────────────────────
 * NFC table access (Phase 93.2) is retired by owner decision, including
 * runtime acceptance of links already written to tags. What that means here:
 *
 *   • Nothing generates, backfills, rotates or resolves an NFC credential.
 *     The read path used to mint `nfcToken` onto older records (a write on
 *     every first read); reads are now read-only, and the only write a read
 *     may cause is genuine first-use seeding of a restaurant with nothing
 *     stored.
 *   • A legacy `nfcToken` already on a stored record is left exactly where it
 *     is — inert history, never displayed, never regenerated, never copied
 *     onto a new record, and not migrated away.
 *   • Those legacy values, and every NFC token format ever issued, are
 *     REFUSED on every entry path: direct resolution and the Phase 93.1
 *     established-session continuation alike (isRetiredNfcCredential).
 *   • The session continuation additionally needs positive QR provenance
 *     (hasQrProvenance), because NFC tokens were stored in the same
 *     session.qrToken field and a rotated-away NFC token is no longer in any
 *     record to compare against.
 *
 * ── Phase 129 — write isolation ──────────────────────────────────────────
 * Same discipline as menuData.js (Phases 126.1e/126.2). Writers start from
 * EXACTLY what is stored, never from getTables() — that view is sorted and,
 * when storage cannot be used, replaced by the demo seed list. A writer that
 * trusted it would save the demo tables over whatever was really there.
 * Untouched records are written back by identity at their own raw index;
 * a no-op writes nothing; a refused request writes nothing and dispatches
 * nothing.
 */

import { findRestaurantBySlug } from "../data/mockRestaurant.js";
import { liveReservationsForTable } from "./reservationStore.js";

const TABLES_KEY_PREFIX = "pro_order_tables";

export const TABLE_CHANGE_EVENT = "pro-order-table-change";

function tablesKey(restaurantSlug) {
  return `${TABLES_KEY_PREFIX}:${restaurantSlug}`;
}

/* The exact tables the app has shipped with since the QR-access foundation
   phase — same ids/qrTokens/isActive flags as the old static TABLES array
   in mockRestaurant.js, so every existing testing link (the Developer
   Hub's included) keeps working unchanged. restaurantSlug is attached at
   seed time, not baked in here, since this template is restaurant-agnostic.
   Phase 129 — no NFC credential: a fresh seed is QR-only. */
const SEED_TABLES_TEMPLATE = [
  { id: "tbl_1", tableNumber: 1, displayName: "Table 1", qrToken: "table-1-token", isActive: true,  sortOrder: 1 },
  { id: "tbl_2", tableNumber: 2, displayName: "Table 2", qrToken: "table-2-token", isActive: true,  sortOrder: 2 },
  { id: "tbl_3", tableNumber: 3, displayName: "Table 3", qrToken: "table-3-token", isActive: true,  sortOrder: 3 },
  { id: "tbl_4", tableNumber: 4, displayName: "Table 4", qrToken: "table-4-token", isActive: false, sortOrder: 4 },
];

/* ═══════════════════════════════ Credential formats ═══════════════════════

   Every format any phase has ever issued, from the full history of this file:

     QR   seed       table-<n>-token     (Phase 22 seeds, unchanged since)
     QR   generated  tbl-<1–8 base36>    (genQrTokenCandidate, unchanged since Phase 22)
     NFC  seed       table-<n>-nfc       (Phase 93.2 seeds — retired)
     NFC  generated  nfc-<1–8 base36>    (Phase 93.2 generator — retired)

   The two families never overlap, so provenance is decidable from the value
   alone. The NFC test is deliberately broader than the generator (any value
   starting "nfc-"), so the retirement fails closed. */
const QR_SEED_FORMAT = /^table-\d+-token$/;
const QR_GENERATED_FORMAT = /^tbl-[0-9a-z]{1,8}$/;
const NFC_SEED_FORMAT = /^table-\d+-nfc$/;
const NFC_PREFIX_FORMAT = /^nfc-/;

/**
 * Is this value a retired NFC credential? True for every NFC format ever
 * issued and for any value equal to a legacy nfcToken still stored on one of
 * this restaurant's records — whether or not it is ALSO some table's qrToken,
 * because an ambiguous cross-method collision must refuse, not resolve.
 *
 * @param {unknown} token
 * @param {object[]} [storedList] the restaurant's raw stored records
 */
export function isRetiredNfcCredential(token, storedList = []) {
  if (typeof token !== "string") return false;
  if (NFC_SEED_FORMAT.test(token) || NFC_PREFIX_FORMAT.test(token)) return true;
  return storedList.some((t) => t && typeof t.nfcToken === "string" && t.nfcToken === token);
}

/** Does this value have the shape of a QR credential some phase actually issued? */
export function hasQrProvenance(token) {
  return typeof token === "string" && (QR_SEED_FORMAT.test(token) || QR_GENERATED_FORMAT.test(token));
}

function genIdCandidate() {
  return `tbl_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/* qrToken needs to look plausible as a QR-encoded value and be trivially
   unique — a short random string is enough for this demo (no backend to
   coordinate uniqueness with, everything lives in one browser). */
function genQrTokenCandidate() {
  return `tbl-${Math.random().toString(36).slice(2, 10)}`;
}

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(new CustomEvent(TABLE_CHANGE_EVENT, { detail: { restaurantSlug } }));
  } catch {
    // no-op if window/CustomEvent unavailable (e.g. non-browser test runner)
  }
}

/* ═══════════════════════════════ Reading ════════════════════════════════ */

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Exactly what is stored, classified. Never writes.
 *   missing     — nothing stored yet (genuine first use)
 *   ok          — an array of plain records (possibly empty: a restaurant that
 *                 deleted every table stays at zero)
 *   unreadable  — storage throws, or holds something that is not such a list
 */
function readStored(restaurantSlug) {
  let raw;
  try {
    raw = localStorage.getItem(tablesKey(restaurantSlug));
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
  if (!Array.isArray(parsed) || !parsed.every(isRecord)) return { state: "unreadable" };
  return { state: "ok", list: parsed };
}

/* First use only: a restaurant with NOTHING stored gets the shipped seed.
   Unreadable storage is never seeded over, and an empty list is not
   "nothing stored". Silent (no change event), as it always was — it runs
   inside a read. */
function seedIfMissing(restaurantSlug) {
  const now = new Date().toISOString();
  const seeded = SEED_TABLES_TEMPLATE.map((t) => ({ ...t, restaurantSlug, createdAt: now, updatedAt: now }));
  try {
    localStorage.setItem(tablesKey(restaurantSlug), JSON.stringify(seeded));
  } catch {
    // storage unavailable — the caller sees "missing" again and falls back
  }
}

function readForUse(restaurantSlug) {
  let s = readStored(restaurantSlug);
  if (s.state === "missing") {
    seedIfMissing(restaurantSlug);
    s = readStored(restaurantSlug);
  }
  return s;
}

/* The display comparator every consumer has always used, over the stored
   order, so ties keep their raw sequence (Array.prototype.sort is stable). */
function inDisplayOrder(list) {
  return [...list].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

function seedFallback(restaurantSlug) {
  return SEED_TABLES_TEMPLATE.map((t) => ({ ...t, restaurantSlug }));
}

/** This restaurant's tables, sorted by sortOrder (never null — falls back
    to the seed list, with restaurantSlug attached, if storage is unusable,
    so read-only consumers still render). Never writes, except first-use
    seeding. Writers and access resolution do NOT use this fallback. */
export function getTables(restaurantSlug) {
  const s = readForUse(restaurantSlug);
  if (s.state === "ok") return inDisplayOrder(s.list);
  return seedFallback(restaurantSlug);
}

/**
 * Phase 129 — whether the list getTables() just answered with is really this
 * restaurant's stored data ("ok") or the display-only fallback
 * ("unreadable"). The Admin screen uses it to refuse edits honestly instead
 * of letting a manager "manage" demo tables that are not stored anywhere.
 */
export function getTablesReadState(restaurantSlug) {
  return readForUse(restaurantSlug).state === "ok" ? "ok" : "unreadable";
}

export function getTableById(restaurantSlug, tableId) {
  return getTables(restaurantSlug).find((t) => t.id === tableId) || null;
}

/** The restaurant's stored records for access decisions, or null when they
    cannot be read. Access never falls back to the demo seed: an unreadable
    store authorises nothing. */
function storedForAccess(restaurantSlug) {
  const s = readForUse(restaurantSlug);
  return s.state === "ok" ? s.list : null;
}

/**
 * Phase 129.3 — the restaurant's REAL stored table records, for validating a
 * reservation's table ids: never the display fallback, so a booking can only
 * name tables that are really stored. null when storage cannot be read.
 * (First-use seeding is unchanged: it is the same read getTables makes.)
 */
export function getStoredTablesForReference(restaurantSlug) {
  return storedForAccess(restaurantSlug);
}

/** QR-credential lookup: the one current, unambiguous, non-retired match. */
export function getTableByToken(restaurantSlug, qrToken) {
  const list = storedForAccess(restaurantSlug);
  if (!list || typeof qrToken !== "string" || qrToken === "") return null;
  if (isRetiredNfcCredential(qrToken, list)) return null;
  const matches = list.filter((t) => typeof t.qrToken === "string" && t.qrToken === qrToken);
  return matches.length === 1 ? matches[0] : null;
}

/**
 * Phase 129 — the number the Add Table form starts with: the highest valid
 * positive-integer table number stored for THIS restaurant, plus one (1 when
 * there are none). Gaps are not filled and nothing is renumbered. null when
 * storage cannot be read, so the form never suggests a misleading number.
 */
export function suggestNextTableNumber(restaurantSlug) {
  const s = readForUse(restaurantSlug);
  if (s.state !== "ok") return null;
  let max = 0;
  for (const t of s.list) {
    const n = Number(t.tableNumber);
    if (Number.isInteger(n) && n > max) max = n;
  }
  return max + 1;
}

/* ═══════════════════════════════ Writing ════════════════════════════════ */

/** The stored records to write from, or null when storage cannot be used. */
function readForWrite(restaurantSlug) {
  const s = readForUse(restaurantSlug);
  return s.state === "ok" ? s.list : null;
}

/** true only when the list was really stored; the change event follows a
    real write and nothing else. */
function writeTables(restaurantSlug, list) {
  try {
    localStorage.setItem(tablesKey(restaurantSlug), JSON.stringify(list));
  } catch {
    return false;
  }
  notifyChange(restaurantSlug);
  return true;
}

/* The single stored record carrying this id. Ids are compared as exact
   strings — never coerced, never looked up through an object's prototype. */
function locate(list, tableId) {
  if (typeof tableId !== "string" || tableId === "") return { reason: "not_found" };
  const at = [];
  list.forEach((t, i) => { if (t.id === tableId) at.push(i); });
  if (at.length === 0) return { reason: "not_found" };
  if (at.length > 1) return { reason: "duplicate_stored_ids" };
  return { index: at[0] };
}

function isTableNumberValid(tableNumber) {
  if (typeof tableNumber === "string" && tableNumber.trim() === "") return false;
  const n = Number(tableNumber);
  return Number.isInteger(n) && n > 0;
}

function isTableNumberTaken(list, tableNumber, exceptIndex) {
  const n = Number(tableNumber);
  return list.some((t, i) => i !== exceptIndex && Number(t.tableNumber) === n);
}

/* A new QR value unique against every credential stored for this restaurant
   — current QR tokens AND retired legacy NFC tokens, so a newly issued QR
   can never equal a value that is refused as NFC. */
function genUniqueQrToken(list) {
  const used = new Set();
  for (const t of list) {
    if (typeof t.qrToken === "string") used.add(t.qrToken);
    if (typeof t.nfcToken === "string") used.add(t.nfcToken);
  }
  let candidate = genQrTokenCandidate();
  while (used.has(candidate) || !hasQrProvenance(candidate) || isRetiredNfcCredential(candidate)) {
    candidate = genQrTokenCandidate();
  }
  return candidate;
}

function genUniqueId(list) {
  const used = new Set(list.map((t) => t.id));
  let candidate = genIdCandidate();
  while (used.has(candidate)) candidate = genIdCandidate();
  return candidate;
}

function maxSortOrder(list) {
  return list.reduce((max, t) => {
    const v = Number(t.sortOrder);
    return Number.isFinite(v) ? Math.max(max, v) : max;
  }, 0);
}

/**
 * @param {string} restaurantSlug
 * @param {object} data — { tableNumber, displayName, isActive, sortOrder? }
 * @returns {{ok:true, table:object}
 *   | {ok:false, reason:"invalid_number"|"duplicate_number"|"storage_unavailable"|"write_failed"}}
 */
export function createTable(restaurantSlug, { tableNumber, displayName, isActive = true, sortOrder } = {}) {
  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  if (!isTableNumberValid(tableNumber)) return { ok: false, reason: "invalid_number" };
  if (isTableNumberTaken(list, tableNumber, -1)) return { ok: false, reason: "duplicate_number" };

  const number = Number(tableNumber);
  const explicitSort = sortOrder != null && sortOrder !== "" && Number.isFinite(Number(sortOrder));
  const now = new Date().toISOString();
  const table = {
    id: genUniqueId(list),
    restaurantSlug,
    tableNumber: number,
    displayName: String(displayName ?? "").trim() || `Table ${number}`,
    qrToken: genUniqueQrToken(list),
    isActive: !!isActive,
    sortOrder: explicitSort ? Number(sortOrder) : maxSortOrder(list) + 1,
    createdAt: now,
    updatedAt: now,
  };
  if (!writeTables(restaurantSlug, [...list, table])) return { ok: false, reason: "write_failed" };
  return { ok: true, table };
}

/* The only fields an edit may carry. Identity (id, restaurantSlug), the QR
   credential, legacy fields and timestamps are not editable through a patch;
   a patch naming anything else is refused outright rather than silently
   trimmed, so a caller cannot believe it changed something it did not. */
const EDITABLE_FIELDS = ["tableNumber", "displayName", "isActive", "sortOrder"];

/**
 * Edits table number / display name / active state / sortOrder. Never
 * changes qrToken — that is a separate, explicit action (regenerateQrToken)
 * since changing it silently during a routine edit would invalidate a QR
 * code someone may have already printed.
 *
 * A patch whose every value already matches the stored record is a no-op:
 * nothing is written, updatedAt does not move, no event is dispatched.
 *
 * @returns {{ok:true, table:object, unchanged?:true}
 *   | {ok:false, reason:"invalid_patch"|"forbidden_field"|"not_found"|"duplicate_stored_ids"
 *       |"invalid_number"|"duplicate_number"|"invalid_name"|"invalid_status"|"invalid_sort_order"
 *       |"storage_unavailable"|"write_failed"}}
 */
export function updateTable(restaurantSlug, tableId, patch) {
  if (!isRecord(patch)) return { ok: false, reason: "invalid_patch" };
  const keys = Object.keys(patch);
  if (keys.some((k) => !EDITABLE_FIELDS.includes(k))) return { ok: false, reason: "forbidden_field" };

  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const found = locate(list, tableId);
  if (found.reason) return { ok: false, reason: found.reason };
  const idx = found.index;
  const current = list[idx];

  if ("tableNumber" in patch) {
    if (!isTableNumberValid(patch.tableNumber)) return { ok: false, reason: "invalid_number" };
    if (isTableNumberTaken(list, patch.tableNumber, idx)) return { ok: false, reason: "duplicate_number" };
  }
  if ("displayName" in patch && typeof patch.displayName !== "string") return { ok: false, reason: "invalid_name" };
  if ("isActive" in patch && typeof patch.isActive !== "boolean") return { ok: false, reason: "invalid_status" };
  if ("sortOrder" in patch && !Number.isFinite(Number(patch.sortOrder))) return { ok: false, reason: "invalid_sort_order" };

  const next = { ...current };
  let changed = false;
  if ("tableNumber" in patch && Number(current.tableNumber) !== Number(patch.tableNumber)) {
    next.tableNumber = Number(patch.tableNumber);
    changed = true;
  }
  if ("displayName" in patch && current.displayName !== patch.displayName) {
    next.displayName = patch.displayName;
    changed = true;
  }
  if ("isActive" in patch && current.isActive !== patch.isActive) {
    next.isActive = patch.isActive;
    changed = true;
  }
  if ("sortOrder" in patch && Number(current.sortOrder) !== Number(patch.sortOrder)) {
    next.sortOrder = Number(patch.sortOrder);
    changed = true;
  }
  if (!changed) return { ok: true, table: current, unchanged: true };

  next.updatedAt = new Date().toISOString();
  if (!writeTables(restaurantSlug, list.map((t, i) => (i === idx ? next : t)))) {
    return { ok: false, reason: "write_failed" };
  }
  return { ok: true, table: next };
}

/**
 * The one explicit, separate action that changes a table's qrToken — the
 * Admin UI requires an in-app confirmation before calling this, because it
 * immediately invalidates the table's previous link for any NEW visitor.
 * Only the target's qrToken and updatedAt change.
 *
 * @returns {{ok:true, table:object}
 *   | {ok:false, reason:"not_found"|"duplicate_stored_ids"|"storage_unavailable"|"write_failed"}}
 */
export function regenerateQrToken(restaurantSlug, tableId) {
  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const found = locate(list, tableId);
  if (found.reason) return { ok: false, reason: found.reason };
  const idx = found.index;
  const updated = { ...list[idx], qrToken: genUniqueQrToken(list), updatedAt: new Date().toISOString() };
  if (!writeTables(restaurantSlug, list.map((t, i) => (i === idx ? updated : t)))) {
    return { ok: false, reason: "write_failed" };
  }
  return { ok: true, table: updated };
}

/**
 * Deletes a table. Never touches historical orders — they store their own
 * tableId/tableNumber/qrToken snapshot at the moment of purchase, completely
 * independent of the live table list.
 *
 * Phase 129.3 — refuses while a live reservation (confirmed or arrived, end
 * still in the future) names this table, checked HERE at the moment of
 * deletion, so a booking made after a confirmation dialog opened is still
 * caught. Unreadable reservation storage also refuses: safety cannot be
 * proven. Refusal writes nothing, and a successful delete never touches the
 * reservation records (history keeps its own table snapshots).
 *
 * @param {{now?: number}} [options] — the clock, for tests
 * @returns {{ok:true}
 *   | {ok:false, reason:"not_found"|"duplicate_stored_ids"|"storage_unavailable"|"write_failed"
 *       |"reservations_unavailable"}
 *   | {ok:false, reason:"has_live_reservations", reservationIds:string[]}}
 */
export function deleteTable(restaurantSlug, tableId, { now } = {}) {
  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  const found = locate(list, tableId);
  if (found.reason) return { ok: false, reason: found.reason };
  const live = liveReservationsForTable(restaurantSlug, tableId, Number.isFinite(now) ? now : Date.now());
  if (live.state !== "ok") return { ok: false, reason: "reservations_unavailable" };
  if (live.blocking.length > 0) {
    return { ok: false, reason: "has_live_reservations", reservationIds: live.blocking.map((r) => r.id) };
  }
  if (!writeTables(restaurantSlug, list.filter((_, i) => i !== found.index))) {
    return { ok: false, reason: "write_failed" };
  }
  return { ok: true };
}

/**
 * Phase 129 — reorder the restaurant's tables for display.
 *
 * `orderedIds` must name EVERY stored table exactly once — a partial or stale
 * list (a table added or removed elsewhere since the screen rendered) is
 * refused before anything is written, so a hidden subset can never be
 * reordered by accident.
 *
 * Only sortOrder moves. Table numbers, names, QR tokens, active state,
 * timestamps and legacy fields are untouched, and every record keeps its raw
 * position in storage.
 *
 * Which sortOrder values: when the current display sequence already carries
 * strictly increasing finite numbers (1,2,3… or irregular legacy 5,10,20…),
 * those SAME values are dealt out in the new order — so only the tables whose
 * position actually changed receive a new value. Only when the existing values
 * cannot express an order (ties, missing or non-numeric values) is the list
 * renumbered 1..N, which is the minimum needed to make the order hold.
 *
 * @param {string} restaurantSlug
 * @param {string[]} orderedIds
 * @returns {{ok:true, changed:boolean}
 *   | {ok:false, reason:"invalid_order"|"duplicate_ids"|"invalid_stored_ids"|"duplicate_stored_ids"
 *       |"unknown_ids"|"stale_order"|"storage_unavailable"|"write_failed"}}
 */
export function reorderTables(restaurantSlug, orderedIds) {
  if (!Array.isArray(orderedIds)) return { ok: false, reason: "invalid_order" };
  if (orderedIds.some((id) => typeof id !== "string" || id === "")) return { ok: false, reason: "invalid_order" };
  if (new Set(orderedIds).size !== orderedIds.length) return { ok: false, reason: "duplicate_ids" };

  const list = readForWrite(restaurantSlug);
  if (!list) return { ok: false, reason: "storage_unavailable" };
  if (list.some((t) => typeof t.id !== "string" || t.id === "")) return { ok: false, reason: "invalid_stored_ids" };
  const storedCount = new Map();
  for (const t of list) storedCount.set(t.id, (storedCount.get(t.id) || 0) + 1);
  if ([...storedCount.values()].some((n) => n > 1)) return { ok: false, reason: "duplicate_stored_ids" };
  if (orderedIds.some((id) => !storedCount.has(id))) return { ok: false, reason: "unknown_ids" };
  if (orderedIds.length !== list.length) return { ok: false, reason: "stale_order" };

  const current = inDisplayOrder(list);
  if (current.every((t, i) => t.id === orderedIds[i])) return { ok: true, changed: false };

  const values = current.map((t) => t.sortOrder);
  const reusable = values.every((v, i) => typeof v === "number" && Number.isFinite(v) && (i === 0 || v > values[i - 1]));
  const assigned = new Map(orderedIds.map((id, i) => [id, reusable ? values[i] : i + 1]));

  const next = list.map((t) => (t.sortOrder === assigned.get(t.id) ? t : { ...t, sortOrder: assigned.get(t.id) }));
  if (next.every((t, i) => t === list[i])) return { ok: true, changed: false };
  if (!writeTables(restaurantSlug, next)) return { ok: false, reason: "write_failed" };
  return { ok: true, changed: true };
}

/* ═══════════════════════════════ Customer table access validation ════════ */

/**
 * Resolve a scanned QR into a table session — reads the current
 * restaurant-scoped table data. Returns { ok:true, restaurant, table } or
 * { ok:false, reason }. reason ∈ "restaurant" | "token" | "inactive".
 *
 * Phase 129 — QR only. A token authorises only when it is the current
 * qrToken of exactly ONE stored table of this restaurant, is not a retired
 * NFC credential, and storage can actually be read (an unreadable store
 * authorises nothing; the demo seed is a display fallback, not a credential).
 *
 * @param {string} restaurantSlug
 * @param {string} qrToken
 */
export function resolveTableAccess(restaurantSlug, qrToken) {
  const restaurant = findRestaurantBySlug(restaurantSlug);
  if (!restaurant) return { ok: false, reason: "restaurant" };

  /* Phase 74 §42 — the restaurant is carried on these failures as well, so
     the recovery screen can name the venue. The "restaurant" failure above
     deliberately does not: there genuinely is no venue to name. */
  const list = storedForAccess(restaurantSlug);
  if (!list || typeof qrToken !== "string" || qrToken === "") return { ok: false, reason: "token", restaurant };
  if (isRetiredNfcCredential(qrToken, list)) return { ok: false, reason: "token", restaurant };

  const matches = list.filter((t) => typeof t.qrToken === "string" && t.qrToken === qrToken);
  /* Zero matches is an unknown code; two would be an ambiguous store, which
     refuses rather than guessing which table the guest is at. */
  if (matches.length !== 1) return { ok: false, reason: "token", restaurant };
  const table = matches[0];
  if (!table.isActive) return { ok: false, reason: "inactive", restaurant };

  return { ok: true, restaurant, table, accessMethod: "qr" };
}

/**
 * Phase 93.1 — resolve a customer's access to a table, honouring an ALREADY
 * ESTABLISHED session.
 *
 * The QR token is an entry credential, not the owner of the journey: when an
 * Admin regenerates a table's QR, a guest already seated and ordering — whose
 * browser still holds the old URL — must not be thrown onto the Invalid QR
 * screen mid-meal.
 *
 * ONLY the "token no longer recognised" failure is rescued, and only when
 * every one of these holds:
 *
 *   · the direct resolution failed specifically on the TOKEN — a missing
 *     restaurant is never rescued, and neither is an inactive table, which is
 *     re-checked below and still refused;
 *   · the session belongs to THIS restaurant;
 *   · the session names a guest, i.e. entry actually completed;
 *   · the session's own stored token equals the token in the URL — the URL is
 *     the credential this guest entered with, since rotated out from under
 *     them. A guest cannot walk up to an arbitrary or guessed URL;
 *   · Phase 129 — that token is NOT a retired NFC credential (any NFC format,
 *     or a legacy nfcToken still stored here), and it HAS positive QR
 *     provenance (a QR format some phase actually issued). NFC tokens lived
 *     in this same session.qrToken field, and a rotated-away NFC token is in
 *     no record any more, so without these two checks a pre-retirement NFC
 *     session would be rescued here. Format alone never authorises: it is
 *     required IN ADDITION to every other condition;
 *   · the session carries a tableId, exactly one stored table has it, and
 *     storage can be read.
 *
 * A session for Table 4 therefore never authorises Table 8: a valid Table 8
 * token resolves directly to Table 8, and the screens then compare the
 * session's tableId against the resolved table.
 *
 * @param {string} restaurantSlug
 * @param {string} qrToken — the token from the URL
 * @param {object|null} session — getCustomerSession()
 * @returns same shape as resolveTableAccess, plus `viaSession:true` when the
 *   established-session path was used.
 */
export function resolveCustomerAccess(restaurantSlug, qrToken, session) {
  const direct = resolveTableAccess(restaurantSlug, qrToken);
  if (direct.ok) return direct;
  if (direct.reason !== "token") return direct;

  if (!isRecord(session)) return direct;
  if (session.restaurantSlug !== restaurantSlug) return direct;
  if (!session.customerName) return direct;
  if (typeof qrToken !== "string" || qrToken === "" || session.qrToken !== qrToken) return direct;
  if (typeof session.tableId !== "string" || session.tableId === "") return direct;

  const list = storedForAccess(restaurantSlug);
  if (!list) return direct;
  if (isRetiredNfcCredential(qrToken, list)) return direct;
  if (!hasQrProvenance(qrToken)) return direct;
  /* Phase 129.1 — only a token that is truly ABSENT from every current QR
     was rotated away. If any stored table still carries it, the direct
     refusal above was an ambiguity (two tables share one current QR), and an
     old session naming either table must not choose between them. */
  if (list.some((t) => typeof t.qrToken === "string" && t.qrToken === qrToken)) return direct;

  const same = list.filter((t) => t.id === session.tableId);
  if (same.length !== 1) return direct;
  const table = same[0];

  /* An established session is continued access, never a bypass: a table the
     restaurant has deliberately closed still refuses, and still reports
     "inactive" so the guest gets the Inactive Table state. */
  if (!table.isActive) return { ok: false, reason: "inactive", restaurant: direct.restaurant };

  return { ok: true, restaurant: direct.restaurant, table, viaSession: true, accessMethod: "session" };
}

/* Translation keys (+ English fallback) for each access-failure reason,
   used by every customer screen's InvalidView. */
export const ACCESS_REASON_KEY = {
  restaurant: "common.reasonRestaurant",
  token: "common.reasonToken",
  inactive: "common.tableUnavailable",
};
export const ACCESS_REASON_FALLBACK = {
  restaurant: "This restaurant link was not recognized.",
  token: "This table code was not recognized.",
  inactive: "This table is currently unavailable. Please ask a staff member for assistance.",
};

/**
 * Demo-only helper: wipe one restaurant's tables and re-seed. Not wired
 * into any customer-facing UI. Only clears the given restaurant's key.
 * @param {string} restaurantSlug
 */
export function resetTableData(restaurantSlug) {
  try {
    localStorage.removeItem(tablesKey(restaurantSlug));
  } catch {
    // ignore
  }
  notifyChange(restaurantSlug);
}
