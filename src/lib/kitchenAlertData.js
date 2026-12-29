/**
 * kitchenAlertData — localStorage-backed kitchen alert-sound settings
 * (Phase 27). Restaurant-scoped, same pattern as every other data module.
 *
 * Kept on its own storage key rather than inside settingsData.js so that
 * Kitchen at Chime/80% and Staff Calls at Bell/70% never overwrite each
 * other.
 *
 * Phase 96.1 — these settings are NO LONGER applied on change. The Settings
 * screen holds them as a draft and writes them through its explicit Save,
 * alongside everything else on the page; only the Test Sound preview still
 * acts immediately, and it persists nothing.
 *
 * Stored per restaurant (`pro_order_kitchen_alerts:<slug>`):
 *   soundEnabled      — master on/off for kitchen alerts  (default true)
 *   soundType         — NEW ORDER sound                   (default "bell")
 *   canceledSoundType — CANCELED ORDER sound (Phase 96)   (default "beep")
 *   volume            — 0..1                              (default 0.8)
 *   repeatMode        — NEW ORDER repeat (Phase 130.3a)   (default "once")
 *   canceledRepeatMode — CANCELED ORDER repeat            (default "once")
 *
 * Phase 130.3a — the two repeat modes ("once" | "three" | "untilHandled",
 * see alertRepeat.js). A record written before they existed has neither and
 * reads as "once", so no restaurant starts repeating until its owner chooses
 * to and presses Save.
 *
 * Two alert PURPOSES share this record, and the same sound may not serve both
 * at once: a cook must be able to tell "an order arrived" from "stop cooking
 * that" without looking up.
 *
 * Phase 96.3 — that rule is now GLOBAL and lives in src/lib/alertPurposes.js,
 * because Staff Calls are a third purpose stored elsewhere and must differ
 * too. What remains here is the kitchen record's own storage-boundary guard.
 *
 * Who reads/writes what:
 *   Admin   — the only role with a UI that writes here (Restaurant Settings)
 *   Kitchen — reads only; the board obeys these settings but cannot change them
 *   Cashier — no access at all (Settings is Admin-only and route-guarded)
 */

import { SOUND_TYPES, DEFAULT_SOUND_TYPE } from "./alertSound.js";
import { readStoredRecord, writeVerified, sameValue } from "./checkedStorage.js";
import { DEFAULT_REPEAT_MODE, normalizeRepeatMode } from "./alertRepeat.js";

/* The cancellation alert's default. Any value other than DEFAULT_SOUND_TYPE
   satisfies §39 out of the box; "beep" is the sharpest of the three, which
   suits "stop" better than "a ticket arrived". */
export const DEFAULT_CANCELED_SOUND_TYPE = "beep";

/* The alert purposes that must each own a distinct sound. Adding a future
   purpose means adding it here and nowhere else. */
export const SOUND_PURPOSES = [
  { key: "soundType", labelKey: "kitchen.newOrderSound", fallback: "New Order Sound" },
  { key: "canceledSoundType", labelKey: "kitchen.canceledOrderSound", fallback: "Canceled Order Sound" },
];

const KITCHEN_ALERTS_KEY_PREFIX = "pro_order_kitchen_alerts";

export const KITCHEN_ALERT_CHANGE_EVENT = "pro-order-kitchen-alert-change";

function alertsKey(restaurantSlug) {
  return `${KITCHEN_ALERTS_KEY_PREFIX}:${restaurantSlug}`;
}

function defaultAlertSettings(restaurantSlug) {
  return {
    restaurantSlug,
    soundEnabled: true,
    soundType: DEFAULT_SOUND_TYPE,
    /* Deliberately NOT the default new-order sound: shipping a record that
       already violates the uniqueness rule would make the first Save fail on
       a conflict the Admin never created. */
    canceledSoundType: DEFAULT_CANCELED_SOUND_TYPE,
    volume: 0.8,
    repeatMode: DEFAULT_REPEAT_MODE,
    canceledRepeatMode: DEFAULT_REPEAT_MODE,
    updatedAt: null,
  };
}

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(
      new CustomEvent(KITCHEN_ALERT_CHANGE_EVENT, { detail: { restaurantSlug } })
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
 * This restaurant's alert settings, merged over defaults and defensively
 * coerced, so a hand-edited or partially-written record can never hand the
 * audio layer an unknown sound type or an out-of-range volume.
 * @param {string} restaurantSlug
 */
export function getKitchenAlertSettings(restaurantSlug) {
  const defaults = defaultAlertSettings(restaurantSlug);
  try {
    const raw = localStorage.getItem(alertsKey(restaurantSlug));
    if (!raw) return defaults;
    const stored = JSON.parse(raw);
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return defaults;
    return normalizeKitchenAlerts(defaults, stored);
  } catch {
    return defaults;
  }
}

function normalizeKitchenAlerts(defaults, stored) {
  return {
    ...defaults,
    ...stored,
    soundEnabled: stored.soundEnabled !== false,
    soundType: coerceSoundType(stored.soundType, defaults.soundType),
    canceledSoundType: coerceSoundType(stored.canceledSoundType, defaults.canceledSoundType),
    volume: coerceVolume(stored.volume, defaults.volume),
    repeatMode: normalizeRepeatMode(stored.repeatMode),
    canceledRepeatMode: normalizeRepeatMode(stored.canceledRepeatMode),
  };
}

/**
 * Phase 130.0 — the checked, side-effect-free read (see checkedStorage.js):
 * missing → defaults to show, nothing seeded; ok → normalised as above;
 * unavailable → settings null, and nothing may be written over it.
 */
export function readKitchenAlertsStored(restaurantSlug) {
  const read = readStoredRecord(alertsKey(restaurantSlug), restaurantSlug);
  const defaults = defaultAlertSettings(restaurantSlug);
  if (read.state === "unavailable") return { ...read, settings: null };
  if (read.state === "missing") return { ...read, settings: defaults };
  return { ...read, settings: normalizeKitchenAlerts(defaults, read.stored) };
}

const KITCHEN_PATCHABLE = ["soundEnabled", "soundType", "canceledSoundType", "volume", "repeatMode", "canceledRepeatMode"];
const REPEAT_FIELDS = ["repeatMode", "canceledRepeatMode"];

/**
 * Phase 130.0 — write only the edited fields over the latest readable record
 * and prove it. Same contract as settingsData.saveSettingsPatch: unreadable →
 * refused; a field changed elsewhere since `baseline` and set differently
 * here → conflict; nothing effective → unchanged, nothing written; a failed
 * or unverified write → failure with no event. The kitchen-internal purpose
 * rule is NOT applied here: the Settings save judges every purpose across
 * both alert stores on the final values before writing either (Phase 96.3).
 */
export function saveKitchenAlertPatch(restaurantSlug, patch, { baseline } = {}) {
  const read = readKitchenAlertsStored(restaurantSlug);
  if (read.state === "unavailable") return { ok: false, reason: "unavailable" };
  const current = read.settings;
  const keys = Object.keys(patch || {}).filter((k) => KITCHEN_PATCHABLE.includes(k));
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
    else if (REPEAT_FIELDS.includes(k)) next[k] = normalizeRepeatMode(patch[k]);
    else next[k] = coerceSoundType(patch[k], current[k]);
  }
  next.updatedAt = new Date().toISOString();
  const serialized = JSON.stringify(next);
  const written = writeVerified(alertsKey(restaurantSlug), serialized);
  if (!written.ok) return { ok: false, reason: written.reason };
  notifyChange(restaurantSlug);
  return {
    ok: true,
    settings: normalizeKitchenAlerts(defaultAlertSettings(restaurantSlug), next),
    previousRaw: read.raw,
    writtenRaw: serialized,
  };
}

/* Phase 96.3 — soundFieldId() and findDuplicateSoundPurpose() were removed.
   The uniqueness rule is global now and lives in src/lib/alertPurposes.js,
   which can see Staff Calls as well; leaving a second, kitchen-only duplicate
   detector here would be an invitation for a future caller to validate half
   the product and believe it had validated all of it. */

/**
 * May this patch be applied, or would it give the two KITCHEN alert purposes
 * the same sound?
 *
 * Judged against the settings as they WOULD BE after the patch, not against a
 * fixed table: changing New Order from bell to chime frees bell for the
 * cancellation alert in the same breath, and a rule reading current state
 * gets that right for free.
 *
 * Returns the conflict rather than throwing, so the caller can put the
 * message beside the field the Admin just touched.
 *
 * @param {object} current — settings before the change
 * @param {object} patch
 * @returns {{key:string, conflictsWith:string}|null} null when the patch is fine
 */
export function findSoundPurposeConflict(current, patch) {
  const next = { ...current, ...patch };
  const changedKeys = SOUND_PURPOSES.map((p) => p.key).filter((k) => patch[k] !== undefined);

  for (const key of changedKeys) {
    const clash = SOUND_PURPOSES.find((p) => p.key !== key && next[p.key] === next[key]);
    /* Named from the OTHER purpose's side ("already used for New Orders"),
       which is the half the Admin cannot see from the control they are
       currently using. */
    if (clash) return { key, conflictsWith: clash.key };
  }
  return null;
}

/**
 * Apply a change. Admin-only by UI placement (Restaurant Settings). Writes
 * are surgical field patches rather than whole-object saves, matching
 * prepTimeData.js.
 *
 * @param {string} restaurantSlug
 * @param {{soundEnabled?: boolean, soundType?: string, volume?: number}} patch
 * @returns {{ok:boolean, settings:object|null, reason?:string, conflict?:object}}
 */
export function updateKitchenAlertSettings(restaurantSlug, patch) {
  /* Phase 130.0 — the checked read: an unreadable record is refused rather
     than replaced by a write built on fallback defaults. */
  const read = readKitchenAlertsStored(restaurantSlug);
  if (read.state === "unavailable") return { ok: false, reason: "unavailable", settings: null };
  const current = read.settings;

  /* The constraint is enforced at the storage boundary too, so no future
     caller can write a KITCHEN record whose own two purposes share a sound.

     Phase 96.3 — deliberately still kitchen-internal rather than global. The
     global rule (which includes Staff Calls) is validated in the Settings
     screen before anything is written, and it has to be: Save writes the
     kitchen record and the staff-call record in sequence, so a cross-store
     guard down here would reject the first write whenever the two are being
     swapped — a legitimate edit the UI has already approved. */
  const conflict = findSoundPurposeConflict(current, patch);
  if (conflict) return { ok: false, conflict, settings: current };

  const next = {
    ...current,
    ...patch,
    soundEnabled:
      patch.soundEnabled !== undefined ? !!patch.soundEnabled : current.soundEnabled,
    soundType:
      patch.soundType !== undefined
        ? coerceSoundType(patch.soundType, current.soundType)
        : current.soundType,
    canceledSoundType:
      patch.canceledSoundType !== undefined
        ? coerceSoundType(patch.canceledSoundType, current.canceledSoundType)
        : current.canceledSoundType,
    volume:
      patch.volume !== undefined ? coerceVolume(patch.volume, current.volume) : current.volume,
    repeatMode: normalizeRepeatMode(patch.repeatMode !== undefined ? patch.repeatMode : current.repeatMode),
    canceledRepeatMode: normalizeRepeatMode(
      patch.canceledRepeatMode !== undefined ? patch.canceledRepeatMode : current.canceledRepeatMode
    ),
    updatedAt: new Date().toISOString(),
  };

  /* Phase 130.0 — a failed or unverified write is ok:false with the record
     as it really is, and announces nothing. It used to report ok:true. */
  const written = writeVerified(alertsKey(restaurantSlug), JSON.stringify(next));
  if (!written.ok) return { ok: false, reason: written.reason, settings: current };
  notifyChange(restaurantSlug);
  return { ok: true, settings: next };
}

/**
 * Demo-only helper: wipe one restaurant's alert settings back to defaults.
 * @param {string} restaurantSlug
 */
export function resetKitchenAlertSettings(restaurantSlug) {
  try {
    localStorage.removeItem(alertsKey(restaurantSlug));
  } catch {
    // ignore
  }
  notifyChange(restaurantSlug);
}
