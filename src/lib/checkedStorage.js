/**
 * checkedStorage — Phase 130.0. The small, shared boundary that the settings
 * stores use to tell the truth about localStorage.
 *
 * Three things the older data modules could not say, and this one can:
 *
 *   1. A read is MISSING (the key was never written), READABLE (a JSON
 *      object, of any older compatible shape) or UNAVAILABLE (storage threw,
 *      the bytes are not JSON, or they are JSON but not a record). Only the
 *      first may be shown with defaults and initialised by a later explicit
 *      write; the third must never be treated as absent, because the next
 *      save would replace bytes nobody has looked at.
 *
 *   2. A write either landed — setItem returned AND reading the key back
 *      gives exactly the bytes that were written — or it did not. A thrown
 *      quota error or a silently refused write is reported, never assumed
 *      to have worked.
 *
 *   3. A guarded restore: put a key back to bytes it held earlier, but only
 *      while it still holds what THIS save wrote. If anything else has
 *      written in between, the restore refuses rather than overwrite newer
 *      data.
 *
 * Reads here never write. Nothing in this file seeds, repairs or migrates.
 * This is localStorage on one device: no locks, no cross-key atomicity.
 */

/** @typedef {{state:"missing"|"ok"|"unavailable", raw:string|null, stored:object|null, reason?:string}} RawRead */

/**
 * Read one key without side effects.
 * @param {string} key
 * @param {string} [restaurantSlug] when given, a record naming a different
 *   restaurant is UNAVAILABLE (it was written for someone else).
 * @returns {RawRead}
 */
export function readStoredRecord(key, restaurantSlug) {
  let raw;
  try {
    raw = localStorage.getItem(key);
  } catch {
    return { state: "unavailable", raw: null, stored: null, reason: "storage_unreadable" };
  }
  if (raw === null || raw === undefined) return { state: "missing", raw: null, stored: null };
  let stored;
  try {
    stored = JSON.parse(raw);
  } catch {
    return { state: "unavailable", raw, stored: null, reason: "malformed" };
  }
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    return { state: "unavailable", raw, stored: null, reason: "not_a_record" };
  }
  if (
    restaurantSlug &&
    typeof stored.restaurantSlug === "string" &&
    stored.restaurantSlug !== "" &&
    stored.restaurantSlug !== restaurantSlug
  ) {
    return { state: "unavailable", raw, stored: null, reason: "foreign" };
  }
  return { state: "ok", raw, stored };
}

/**
 * Write one key and prove it.
 * @param {string} key
 * @param {string} serialized
 * @returns {{ok:true} | {ok:false, reason:"write_failed"|"write_unverified"}}
 */
export function writeVerified(key, serialized) {
  try {
    localStorage.setItem(key, serialized);
  } catch {
    return { ok: false, reason: "write_failed" };
  }
  let back;
  try {
    back = localStorage.getItem(key);
  } catch {
    return { ok: false, reason: "write_unverified" };
  }
  return back === serialized ? { ok: true } : { ok: false, reason: "write_unverified" };
}

/**
 * Put a key back to the bytes it held before this save — only while it still
 * holds exactly what this save wrote.
 *
 * @param {string} key
 * @param {string} written   the bytes this save wrote
 * @param {string|null} previous  the bytes before (null = the key did not exist)
 * @returns {{ok:boolean, reason?:string}}
 */
export function restoreIfUnchanged(key, written, previous) {
  let current;
  try {
    current = localStorage.getItem(key);
  } catch {
    return { ok: false, reason: "storage_unreadable" };
  }
  if (current !== written) return { ok: false, reason: "changed_since" };
  try {
    if (previous === null) localStorage.removeItem(key);
    else localStorage.setItem(key, previous);
  } catch {
    return { ok: false, reason: "restore_failed" };
  }
  let back;
  try {
    back = localStorage.getItem(key);
  } catch {
    return { ok: false, reason: "restore_unverified" };
  }
  return back === previous ? { ok: true } : { ok: false, reason: "restore_unverified" };
}

/** Order-insensitive deep equality for plain JSON values. */
export function sameValue(a, b) {
  return JSON.stringify(canonicalJson(a)) === JSON.stringify(canonicalJson(b));
}

export function canonicalJson(value) {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object") {
    return Object.keys(value).sort().reduce((acc, key) => {
      acc[key] = canonicalJson(value[key]);
      return acc;
    }, {});
  }
  return value;
}
