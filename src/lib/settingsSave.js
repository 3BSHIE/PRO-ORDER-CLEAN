/**
 * settingsSave — Phase 130.0. What one press of "Save Settings" means.
 *
 * Restaurant Settings edits three separately stored records as ONE draft:
 * the general settings (pro_order_settings), Kitchen Alerts and Staff Call
 * Alerts. localStorage cannot write three keys atomically, so this module
 * does the honest next best thing:
 *
 *   1. PREFLIGHT everything before writing anything. Every dirty store must
 *      be readable, no field may have been changed elsewhere since this
 *      session loaded it while being set differently here, and the global
 *      alert-sound rule is judged on the FINAL values across both alert
 *      stores (so a legitimate kitchen ↔ staff-call swap passes). Any
 *      refusal means nothing is written.
 *   2. WRITE in a fixed order — settings, kitchen, staff call — each through
 *      a checked patch write that only touches edited fields and proves the
 *      bytes landed. The first failure stops the sequence.
 *   3. If the staff-call write fails after the kitchen write in the same
 *      save, the kitchen record is put back to its exact previous bytes —
 *      but only while it still holds what this save wrote. The two alert
 *      records are one sound assignment; half of a swap on disk could be a
 *      duplicate. If the restore cannot be done safely, the outcome says so
 *      and says whether a clash is now on disk.
 *   4. REPORT what is really stored: per store, saved / unchanged / failed /
 *      not attempted / rolled back / saved but unresolved, plus a verified
 *      re-read of all three records for the screen to adopt.
 *
 * Customer Assistance services are deliberately absent: they are CRUD that
 * commits immediately and is never part of this draft.
 */

import { readSettingsStored, saveSettingsPatch, SETTINGS_PATCHABLE_FIELDS } from "./settingsData.js";
import {
  readKitchenAlertsStored,
  saveKitchenAlertPatch,
  KITCHEN_ALERT_CHANGE_EVENT,
} from "./kitchenAlertData.js";
import { readStaffCallAlertsStored, saveStaffCallAlertPatch } from "./staffCallAlertData.js";
import { findAlertSoundConflict, alertSoundFieldId } from "./alertPurposes.js";
import { restoreIfUnchanged, sameValue } from "./checkedStorage.js";
import { normalizeWorkingHours } from "./acceptingOrders.js";
import { isValidGoogleReviewUrl } from "./googleReview.js";
import { isAssetRef } from "./imageAssets.js";
import { isUsableTimeZone } from "./categoryVisibility.js";

/* ── Sections ─────────────────────────────────────────────────────────── */

/** The six in-page sections, in the approved order. */
export const SETTINGS_SECTIONS = [
  { id: "profile", labelKey: "admin.settingsTabProfile", fallback: "Profile" },
  { id: "branding", labelKey: "admin.settingsTabBranding", fallback: "Branding" },
  { id: "operations", labelKey: "admin.settingsTabOperations", fallback: "Operations" },
  { id: "experience", labelKey: "admin.settingsTabExperience", fallback: "Customer Experience" },
  { id: "assistance", labelKey: "admin.settingsTabAssistance", fallback: "Assistance" },
  { id: "alerts", labelKey: "admin.settingsTabAlerts", fallback: "Alerts" },
];
const SECTION_ORDER = SETTINGS_SECTIONS.map((s) => s.id);

const FIELD_SECTION = {
  name: "profile", logoUrl: "profile", coverImageUrl: "profile", description: "profile",
  contactPhone: "profile", contactEmail: "profile", contactAddress: "profile", googleReviewUrl: "profile",
  primaryColor: "branding", accentColor: "branding", headingFont: "branding", bodyFont: "branding",
  appearance: "branding",
  workingHours: "operations", serviceChargePercent: "operations", timeZone: "operations",
  languages: "experience", languagesEnabled: "experience", defaultLanguage: "experience",
  receiptLanguage: "experience", paymentMethodsEnabled: "experience",
  zaatarEnabled: "experience",
};

/** Which section owns a field (or an alert-sound control id). */
export function sectionForField(field) {
  if (typeof field === "string" && field.startsWith("alert-")) return "alerts";
  return FIELD_SECTION[field] || "profile";
}

/* ── Draft → patch ────────────────────────────────────────────────────── */

const forCompare = (key, value) => (key === "workingHours" ? normalizeWorkingHours(value) : value);

/** The edited top-level settings fields, and nothing else. */
export function settingsPatch(draft, baseline) {
  const patch = {};
  if (!draft || !baseline) return patch;
  for (const key of SETTINGS_PATCHABLE_FIELDS) {
    if (!sameValue(forCompare(key, draft[key]), forCompare(key, baseline[key]))) patch[key] = draft[key];
  }
  return patch;
}

/* Phase 130.3a — the repeat modes travel with the rest of each alert draft:
   dirty state, Discard, the conflict check against changes made elsewhere,
   the checked patch write and the rollback all treat them like any other
   alert field. They take no part in the distinct-sound rule. */
export const KITCHEN_ALERT_FIELDS = ["soundEnabled", "soundType", "canceledSoundType", "volume", "repeatMode", "canceledRepeatMode"];
export const STAFF_ALERT_FIELDS = ["soundEnabled", "soundType", "volume", "repeatMode"];

/** The edited fields of one alert draft. */
export function alertPatch(draft, baseline, fields) {
  const patch = {};
  if (!draft || !baseline) return patch;
  for (const key of fields) if (!sameValue(draft[key], baseline[key])) patch[key] = draft[key];
  return patch;
}

/* ── Validation ───────────────────────────────────────────────────────── */

const HEX_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/**
 * A practical phone check, not a country rule: an optional leading +, then
 * digits (any script) with the usual separators, 6–15 digits in all (the
 * E.164 ceiling).
 */
export function isValidContactPhone(raw) {
  const value = String(raw ?? "").trim();
  if (value === "") return true;
  if (!/^\+?[\p{Nd}\s\-().\/]+$/u.test(value)) return false;
  const digits = (value.match(/\p{Nd}/gu) || []).length;
  return digits >= 6 && digits <= 15;
}

/** The same shallow shape the guest's mailto link already requires. */
export function isValidContactEmail(raw) {
  const value = String(raw ?? "").trim();
  if (value === "") return true;
  return value.length <= 254 && /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(value);
}

/** An image value is empty, a local asset reference, or an absolute http(s) URL. */
export function isValidImageValue(raw) {
  const value = String(raw ?? "").trim();
  if (value === "" || isAssetRef(value)) return true;
  if (!/^https?:\/\//i.test(value)) return false;
  try {
    const url = new URL(value);
    return (url.protocol === "http:" || url.protocol === "https:") && !!url.hostname;
  } catch {
    return false;
  }
}

/** DOM ids the screen gives each validated control, so Save can focus it. */
export const FIELD_IDS = {
  contactPhone: "st-contact-phone",
  contactEmail: "st-contact-email",
  logoUrl: "st-logo",
  coverImageUrl: "st-cover",
  googleReviewUrl: "st-google-review-url",
  languages: "st-lang-en",
  timeZone: "st-timezone",
  primaryColor: "st-swatch-primaryColor",
  accentColor: "st-swatch-accentColor",
};

const CONTACT_RULES = [
  ["contactPhone", isValidContactPhone, "invalid_phone"],
  ["contactEmail", isValidContactEmail, "invalid_email"],
  ["logoUrl", isValidImageValue, "invalid_image_url"],
  ["coverImageUrl", isValidImageValue, "invalid_image_url"],
];

/**
 * Everything that blocks Save, and everything worth flagging that does not.
 *
 * Newly introduced contact / image checks apply to what the owner EDITED. A
 * value that was already stored before this phase and is untouched is a
 * warning — the owner is told, but an unrelated save is not held hostage to
 * it. Existing rules (Google review link, at least one language, HEX, alert
 * sounds) keep blocking exactly as before.
 *
 * @param {object} draft
 * @param {object} baseline  the committed record this session loaded
 * @param {{hexText?:object, alerts?:{kitchen:object, staffCall:object}, lastSoundPurpose?:string}} [extra]
 * @returns {{errors:Array<{field,section,code,focusId}>, warnings:Array<{field,section,code,focusId}>}}
 */
export function validateSettingsDraft(draft, baseline, extra = {}) {
  const errors = [];
  const warnings = [];
  const entry = (field, code) => ({ field, code, section: sectionForField(field), focusId: FIELD_IDS[field] || field });

  for (const [field, valid, code] of CONTACT_RULES) {
    const value = draft?.[field];
    if (valid(value)) continue;
    const edited = String(value ?? "").trim() !== String(baseline?.[field] ?? "").trim();
    (edited ? errors : warnings).push(entry(field, code));
  }

  const review = String(draft?.googleReviewUrl ?? "").trim();
  if (review !== "" && !isValidGoogleReviewUrl(review)) errors.push(entry("googleReviewUrl", "invalid_google"));

  const langs = draft?.languagesEnabled || {};
  if (!langs.en && !langs.ar) errors.push(entry("languages", "no_language"));

  /* Phase 130.2 — a time zone the restaurant clock cannot use. Judged with
     the clock's own acceptance test. Blocks only when THIS session changed
     the value; an unusable value already stored (the clock falls back to
     Asia/Amman for it, as before) is flagged but never holds an unrelated
     save hostage, and is never rewritten unless the owner picks a zone. */
  if (!isUsableTimeZone(draft?.timeZone)) {
    const edited = draft?.timeZone !== baseline?.timeZone;
    (edited ? errors : warnings).push(entry("timeZone", "invalid_timezone"));
  }

  for (const field of ["primaryColor", "accentColor"]) {
    const text = extra.hexText?.[field];
    if (text !== null && text !== undefined && !HEX_PATTERN.test(String(text).trim())) {
      errors.push(entry(field, "invalid_hex"));
    }
  }

  if (extra.alerts) {
    const clash = findAlertSoundConflict(extra.alerts, extra.lastSoundPurpose);
    if (clash) {
      const id = alertSoundFieldId(clash.id);
      errors.push({ field: id, code: "sound_conflict", section: "alerts", focusId: id, conflict: clash });
    }
  }

  const bySection = (a, b) => SECTION_ORDER.indexOf(a.section) - SECTION_ORDER.indexOf(b.section);
  errors.sort(bySection);
  warnings.sort(bySection);
  return { errors, warnings };
}

/* ── Image references ─────────────────────────────────────────────────── */

/**
 * Which uploads created in THIS editing session can be released.
 *
 * Only local asset references are ever candidates — a hosted URL is not ours
 * to delete. Anything in `keepRefs` (the verified committed logo / cover and
 * whatever the draft still holds) is kept. `keepRefs === null` means the
 * committed state is not known for certain, and then nothing is released.
 */
export function releasableAssetRefs(createdRefs, keepRefs) {
  if (!Array.isArray(keepRefs)) return [];
  const keep = new Set(keepRefs.filter(Boolean));
  return [...new Set((createdRefs || []).filter((ref) => isAssetRef(ref) && !keep.has(ref)))];
}

/* ── The save ─────────────────────────────────────────────────────────── */

const STORES = {
  settings: { read: readSettingsStored, save: saveSettingsPatch },
  kitchen: { read: readKitchenAlertsStored, save: saveKitchenAlertPatch },
  staffCall: { read: readStaffCallAlertsStored, save: saveStaffCallAlertPatch },
};
const ORDER = ["settings", "kitchen", "staffCall"];
const kitchenKey = (slug) => `pro_order_kitchen_alerts:${slug}`;

const isDirty = (part) => !!part && part.patch && Object.keys(part.patch).length > 0;

function changedElsewhere(current, baseline, patch) {
  if (!baseline) return [];
  return Object.keys(patch).filter((k) => !sameValue(current[k], baseline[k]) && !sameValue(current[k], patch[k]));
}

/**
 * @param {string} restaurantSlug
 * @param {{settings?:{patch,baseline}|null, kitchen?:{patch,baseline}|null, staffCall?:{patch,baseline}|null}} plan
 * @returns {{
 *   status:"unchanged"|"saved"|"refused"|"failed"|"partial",
 *   refusal?:{store:string, reason:string, fields?:string[], conflict?:object},
 *   stores:Record<string,{state:string, reason?:string}>,
 *   persisted:{settings:object|null, kitchen:object|null, staffCall:object|null},
 *   soundConflictOnDisk:boolean
 * }}
 */
export function commitSettingsSession(restaurantSlug, plan = {}) {
  const dirty = ORDER.filter((name) => isDirty(plan[name]));
  const stores = Object.fromEntries(ORDER.map((n) => [n, { state: dirty.includes(n) ? "pending" : "clean" }]));
  const readAll = () => Object.fromEntries(ORDER.map((n) => [n, STORES[n].read(restaurantSlug).settings]));

  if (dirty.length === 0) {
    return { status: "unchanged", stores, persisted: readAll(), soundConflictOnDisk: false };
  }

  /* 1 — preflight. Alert stores are both needed to judge the sound rule. */
  const alertDirty = dirty.includes("kitchen") || dirty.includes("staffCall");
  const needed = new Set(dirty);
  if (alertDirty) { needed.add("kitchen"); needed.add("staffCall"); }
  const reads = {};
  for (const name of ORDER) {
    if (!needed.has(name)) continue;
    reads[name] = STORES[name].read(restaurantSlug);
    if (reads[name].state === "unavailable") {
      return refused(name, "unavailable");
    }
  }
  for (const name of dirty) {
    const fields = changedElsewhere(reads[name].settings, plan[name].baseline, plan[name].patch);
    if (fields.length) return refused(name, "conflict", { fields });
  }
  if (alertDirty) {
    const finalAlerts = {
      kitchen: { ...reads.kitchen.settings, ...(plan.kitchen?.patch || {}) },
      staffCall: { ...reads.staffCall.settings, ...(plan.staffCall?.patch || {}) },
    };
    const clash = findAlertSoundConflict(finalAlerts);
    if (clash) return refused(clash.id === "staffCall" ? "staffCall" : "kitchen", "sound_conflict", { conflict: clash });
  }

  /* 2 — write in order; stop at the first failure. */
  const results = {};
  let stopped = false;
  for (const name of ORDER) {
    if (!dirty.includes(name)) continue;
    if (stopped) { stores[name] = { state: "not_attempted" }; continue; }
    const res = STORES[name].save(restaurantSlug, plan[name].patch, { baseline: plan[name].baseline });
    results[name] = res;
    if (res.ok) stores[name] = { state: res.unchanged ? "unchanged" : "saved" };
    else { stores[name] = { state: "failed", reason: res.reason, fields: res.fields }; stopped = true; }
  }

  /* 3 — the alert pair: undo a lone kitchen write if staff call failed. */
  if (stores.staffCall.state === "failed" && stores.kitchen.state === "saved") {
    const k = results.kitchen;
    const undo = restoreIfUnchanged(kitchenKey(restaurantSlug), k.writtenRaw, k.previousRaw ?? null);
    if (undo.ok) {
      stores.kitchen = { state: "rolled_back" };
      try {
        window.dispatchEvent(new CustomEvent(KITCHEN_ALERT_CHANGE_EVENT, { detail: { restaurantSlug } }));
      } catch { /* non-browser */ }
    } else {
      stores.kitchen = { state: "saved_unresolved", reason: undo.reason };
    }
  }

  /* 4 — report what is really stored. */
  const persisted = readAll();
  const committed = dirty.filter((n) => ["saved", "unchanged", "saved_unresolved"].includes(stores[n].state));
  const allDone = dirty.every((n) => stores[n].state === "saved" || stores[n].state === "unchanged");
  const status = allDone
    ? (dirty.every((n) => stores[n].state === "unchanged") ? "unchanged" : "saved")
    : committed.length === 0 || committed.every((n) => stores[n].state === "unchanged")
      ? "failed"
      : "partial";
  const soundConflictOnDisk = !!(persisted.kitchen && persisted.staffCall &&
    findAlertSoundConflict({ kitchen: persisted.kitchen, staffCall: persisted.staffCall }));
  return { status, stores, persisted, soundConflictOnDisk };

  function refused(store, reason, more = {}) {
    for (const n of dirty) stores[n] = { state: "not_attempted" };
    return { status: "refused", refusal: { store, reason, ...more }, stores, persisted: readAll(), soundConflictOnDisk: false };
  }
}
