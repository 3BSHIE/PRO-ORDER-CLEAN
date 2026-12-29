/**
 * staffCallAlertData — localStorage-backed Staff Call alert-sound settings
 * (Phase 59). Restaurant-scoped, and a deliberate twin of kitchenAlertData.js
 * rather than an extension of it.
 *
 * Why a SEPARATE key from the kitchen's:
 *   These are two different jobs listening for two different events in two
 *   different rooms. A kitchen wants a cue that cuts through extractor noise;
 *   a cashier standing in a quiet dining room may want something softer, or
 *   nothing at all. Sharing one record would mean turning the kitchen down
 *   also turned the waiter bell down, which is not a setting anyone asked
 *   for. So: same shape, same conventions, same volume scale — separate
 *   storage, separate change event, zero interaction.
 *
 * Stored per restaurant (`pro_order_staff_call_alerts:<slug>`):
 *   soundEnabled — master on/off for new staff calls   (default true)
 *   soundType    — "bell" | "chime" | "beep"           (default "bell")
 *   volume       — 0..1                                (default 0.7)
 *   repeatMode   — "once" | "three" | "untilHandled"   (default "once",
 *                  Phase 130.3a; a record without it reads as "once")
 *
 * Why Bell at 0.7 by default:
 *   Bell is the phrase a dining room already understands — it is literally
 *   the sound of a service bell on a counter. 0.7 sits below the kitchen's
 *   0.8 because the front of house is the quieter room, and because a guest
 *   at a nearby table can hear this one.
 *
 * Who reads/writes what:
 *   Admin   — the only role with a UI that writes here (Restaurant Settings)
 *   Cashier — reads only; hears the alert, cannot change it (Settings is
 *             Admin-only and route-guarded)
 *   Kitchen — never reads this at all; it keeps its own record
 */

import { SOUND_TYPES } from "./alertSound.js";
import { readStoredRecord, writeVerified, sameValue } from "./checkedStorage.js";
import { DEFAULT_REPEAT_MODE, normalizeRepeatMode } from "./alertRepeat.js";

/* Phase 98.0 — the Staff Call alert's own default.

   Settings requires all three alert purposes to carry DIFFERENT sounds and
   blocks Save until they do. New Order already defaults to
   DEFAULT_SOUND_TYPE and the cancellation alert was given its own default
   for exactly that reason (see DEFAULT_CANCELED_SOUND_TYPE), but Staff Call
   was left on DEFAULT_SOUND_TYPE as well. The two collided out of the box,
   so a restaurant that had never touched a sound opened Settings to a
   validation error it had not caused — and, because the check gates the
   whole form, could not save an unrelated field like its own name until it
   resolved the clash.

   "chime" was, at the time, the remaining member of SOUND_TYPES, so the
   three defaults became distinct by construction: bell for a new order,
   beep for a cancellation, chime for a guest asking for help.

   Phase 116.0 took SOUND_TYPES to eight, which does not change any of the
   above — these three defaults are still distinct, and still these three,
   because changing a shipped default would silently alter the sound an
   existing restaurant hears. What the extra voices change is that the rule
   now has somewhere to go: with exactly three sounds and three purposes
   there was only ever one valid arrangement. */
export const DEFAULT_STAFF_CALL_SOUND_TYPE = "chime";

const STAFF_CALL_ALERTS_KEY_PREFIX = "pro_order_staff_call_alerts";

export const STAFF_CALL_ALERT_CHANGE_EVENT = "pro-order-staff-call-alert-change";

function alertsKey(restaurantSlug) {
  return `${STAFF_CALL_ALERTS_KEY_PREFIX}:${restaurantSlug}`;
}

function defaultAlertSettings(restaurantSlug) {
  return {
    restaurantSlug,
    soundEnabled: true,
    soundType: DEFAULT_STAFF_CALL_SOUND_TYPE,
    volume: 0.7,
    repeatMode: DEFAULT_REPEAT_MODE,
    updatedAt: null,
  };
}

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(
      new CustomEvent(STAFF_CALL_ALERT_CHANGE_EVENT, { detail: { restaurantSlug } })
    );
  } catch {
    // no-op if window/CustomEvent unavailable (e.g. non-browser test runner)
  }
}

/* Phase 130.0 — reads no longer seed. An absent record already reads as
   the defaults below; writing those defaults on a READ only made a page view
   create data, and a later write could not tell "the owner saved defaults"
   from "someone looked". The record is created by the first explicit save. */

function coerceVolume(value, fallback) {
  const v = Number(value);
  if (!Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

function coerceSoundType(value, fallback) {
  return SOUND_TYPES.includes(value) ? value : fallback;
}

/**
 * This restaurant's staff-call alert settings, merged over defaults and
 * defensively coerced, so a hand-edited or partially-written record can
 * never hand the audio layer an unknown sound type or an out-of-range
 * volume.
 * @param {string} restaurantSlug
 */
export function getStaffCallAlertSettings(restaurantSlug) {
  const defaults = defaultAlertSettings(restaurantSlug);
  try {
    const raw = localStorage.getItem(alertsKey(restaurantSlug));
    if (!raw) return defaults;
    const stored = JSON.parse(raw);
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return defaults;
    return normalizeStaffCallAlerts(defaults, stored);
  } catch {
    return defaults;
  }
}

function normalizeStaffCallAlerts(defaults, stored) {
  return {
    ...defaults,
    ...stored,
    soundEnabled: stored.soundEnabled !== false,
    soundType: coerceSoundType(stored.soundType, defaults.soundType),
    volume: coerceVolume(stored.volume, defaults.volume),
    repeatMode: normalizeRepeatMode(stored.repeatMode),
  };
}

/** Phase 130.0 — checked, side-effect-free read (see kitchenAlertData). */
export function readStaffCallAlertsStored(restaurantSlug) {
  const read = readStoredRecord(alertsKey(restaurantSlug), restaurantSlug);
  const defaults = defaultAlertSettings(restaurantSlug);
  if (read.state === "unavailable") return { ...read, settings: null };
  if (read.state === "missing") return { ...read, settings: defaults };
  return { ...read, settings: normalizeStaffCallAlerts(defaults, read.stored) };
}

const STAFF_PATCHABLE = ["soundEnabled", "soundType", "volume", "repeatMode"];

/** Phase 130.0 — checked patch write; same contract as saveKitchenAlertPatch. */
export function saveStaffCallAlertPatch(restaurantSlug, patch, { baseline } = {}) {
  const read = readStaffCallAlertsStored(restaurantSlug);
  if (read.state === "unavailable") return { ok: false, reason: "unavailable" };
  const current = read.settings;
  const keys = Object.keys(patch || {}).filter((k) => STAFF_PATCHABLE.includes(k));
  if (baseline) {
    const fields = keys.filter((k) => !sameValue(current[k], baseline[k]) && !sameValue(current[k], patch[k]));
    if (fields.length) return { ok: false, reason: "conflict", fields };
  }
  const effective = keys.filter((k) => !sameValue(current[k], patch[k]));
  if (effective.length === 0) return { ok: true, unchanged: true, settings: current };
  const next = { ...(read.stored || defaultAlertSettings(restaurantSlug)), restaurantSlug };
  for (const k of effective) {
    if (k === "soundEnabled") next.soundEnabled = !!patch.soundEnabled;
    else if (k === "volume") next.volume = coerceVolume(patch.volume, current.volume);
    else if (k === "repeatMode") next.repeatMode = normalizeRepeatMode(patch.repeatMode);
    else next.soundType = coerceSoundType(patch.soundType, current.soundType);
  }
  next.updatedAt = new Date().toISOString();
  const serialized = JSON.stringify(next);
  const written = writeVerified(alertsKey(restaurantSlug), serialized);
  if (!written.ok) return { ok: false, reason: written.reason };
  notifyChange(restaurantSlug);
  return {
    ok: true,
    settings: normalizeStaffCallAlerts(defaultAlertSettings(restaurantSlug), next),
    previousRaw: read.raw,
    writtenRaw: serialized,
  };
}

/**
 * Apply a change. Admin-only by UI placement (Restaurant Settings). Writes
 * are surgical field patches rather than whole-object saves.
 *
 * @param {string} restaurantSlug
 * @param {{soundEnabled?: boolean, soundType?: string, volume?: number}} patch
 * @returns {object|null} the updated settings, or null when the record is unreadable or the write did not land
 */
export function updateStaffCallAlertSettings(restaurantSlug, patch) {
  /* Phase 130.0 — refused (null) on an unreadable record instead of writing
     over it from fallback defaults. */
  const read = readStaffCallAlertsStored(restaurantSlug);
  if (read.state === "unavailable") return null;
  const current = read.settings;
  const next = {
    ...current,
    ...patch,
    soundEnabled:
      patch.soundEnabled !== undefined ? !!patch.soundEnabled : current.soundEnabled,
    soundType:
      patch.soundType !== undefined
        ? coerceSoundType(patch.soundType, current.soundType)
        : current.soundType,
    volume:
      patch.volume !== undefined ? coerceVolume(patch.volume, current.volume) : current.volume,
    repeatMode: normalizeRepeatMode(patch.repeatMode !== undefined ? patch.repeatMode : current.repeatMode),
    updatedAt: new Date().toISOString(),
  };

  /* Phase 130.0 — a failed or unverified write returns null and announces
     nothing; it used to return the would-be record as if saved. */
  const written = writeVerified(alertsKey(restaurantSlug), JSON.stringify(next));
  if (!written.ok) return null;
  notifyChange(restaurantSlug);
  return next;
}

/**
 * Demo-only helper: wipe one restaurant's staff-call alert settings back to
 * defaults.
 * @param {string} restaurantSlug
 */
export function resetStaffCallAlertSettings(restaurantSlug) {
  try {
    localStorage.removeItem(alertsKey(restaurantSlug));
  } catch {
    // ignore
  }
  notifyChange(restaurantSlug);
}
