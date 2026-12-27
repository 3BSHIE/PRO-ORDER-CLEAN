/**
 * settingsData — localStorage-backed restaurant settings storage (Phase 23).
 *
 * Restaurant isolation: exactly the same pattern as menuData.js/tableData.js
 * — every function takes a `restaurantSlug` as its first argument and
 * reads/writes a key scoped to that restaurant alone
 * (`pro_order_settings:<slug>`). Editing Lumière's settings can never touch
 * another restaurant's settings.
 *
 * Brand identity rule: settings only ever customize the RESTAURANT's own
 * name/logo/colors — they never control or replace the PRO·ORDER platform
 * logo, which every screen renders independently via
 * src/components/brand/Logo.jsx. A restaurant's custom `name`/`logoUrl`
 * always appears *alongside* PRO·ORDER, never instead of it. See each
 * consuming screen for how the two are combined.
 *
 * Payment "enabled" here means *visibility* only (Phase 23 requirement):
 * whether a method appears at all in the customer's payment picker. It's
 * layered on top of — not a replacement for — paymentMethods.js's own
 * `enabled` field, which is the functional-readiness flag (Online Payment
 * stays functionally disabled/"coming soon" regardless of this toggle).
 */

import { defaultWorkingHours, normalizeWorkingHours } from "./acceptingOrders.js";
import { coerceDefaultLanguage } from "../i18n/language.js";
import { normalizeCurrency } from "./format.js";
import { resolveAppearance, DEFAULT_APPEARANCE } from "./theme.js";
import { readStoredRecord, writeVerified, sameValue } from "./checkedStorage.js";
import { DEFAULT_ZAATAR_ENABLED, resolveZaatarEnabled } from "./zaatarAvailability.js";

const SETTINGS_KEY_PREFIX = "pro_order_settings";

export const SETTINGS_CHANGE_EVENT = "pro-order-settings-change";

function settingsKey(restaurantSlug) {
  return `${SETTINGS_KEY_PREFIX}:${restaurantSlug}`;
}

/* Sensible defaults — match the app's existing look/behavior exactly, so a
   restaurant that never opens Settings sees no change at all. */
function defaultSettings(restaurantSlug) {
  return {
    restaurantSlug,
    name: "",
    /* Phase 112.2c — the difference between "never configured" and
       "deliberately blank".

       Until now an empty name meant "fall back to the static RESTAURANT
       record", which made an intentionally cleared name impossible: the
       venue's old name came straight back on the next render. The name is
       now independently optional, so storage has to carry the owner's INTENT
       as well as the value.

       false means no one has ever touched the field; the display sites fall
       back to the static record exactly as they always have, so every
       restaurant that has not opened Settings is unaffected. It flips to
       true the moment a save carries a name — including an empty one — and
       from then on settings.name is the whole answer, blank included.

       A record written before this phase has no such key; getSettings infers
       it from the stored value, so a venue that had typed a name keeps it and
       one that never did keeps its fallback. Nothing is rewritten on read. */
    displayNameSet: false,
    logoUrl: "",
    coverImageUrl: "",
    description: "",
    primaryColor: "#d4a94e",   // matches the app's existing gold
    accentColor: "#0d0d0d",    // matches the app's existing charcoal
    /* Phase 31 — customer-facing typography. Keys into the curated sets in
       src/lib/theme.js, not raw font-family strings, so a restaurant can only
       ever select a face that has been checked against this design (and that
       carries Arabic-capable fallbacks). */
    headingFont: "playfair",
    bodyFont: "dmSans",
    /* Phase 94.1 §22/§23 — one field, two values. Dark is the default so
       nothing that exists today changes appearance on upgrade. */
    appearance: DEFAULT_APPEARANCE,
    serviceChargePercent: null, // null = fall back to RESTAURANT.serviceChargePercent
    /* Phase 82.1 — v1 prices in JOD only; normalizeCurrency() below is the
       boundary that keeps this true no matter what is in storage. */
    currency: normalizeCurrency(),
    timeZone: "Asia/Amman",
    defaultLanguage: "en",
    languagesEnabled: { en: true, ar: true },
    paymentMethodsEnabled: { cash_at_table: true, card_at_table: true, online_payment: true },
    contactPhone: "",
    contactEmail: "",
    contactAddress: "",
    /* Phase 117.0 — one optional link per restaurant, and nothing else:
       no Google account, no API key, no token. Empty is the default and
       means "not configured", so a settings record written before this
       phase reads as unconfigured through the spread below and is never
       rewritten to say so. The customer CTA is simply not rendered. */
    googleReviewUrl: "",
    /* Phase 118.0 — what language the CUSTOMER's bill and receipt print in,
       independent of the language the cashier is working in. Empty/absent
       resolves to English through resolveReceiptLanguage, which is the
       documented fallback; nothing is rewritten for legacy records. */
    receiptLanguage: "en",
    /* Phase 130.2 — whether guests are offered the Zaatar assistant
       interface. A record written before this phase has no such key and
       reads as shown (the behaviour it always had); see
       zaatarAvailability.js. Read, never seeded: no record is rewritten to
       carry it, and only a Save that edits it writes it. */
    zaatarEnabled: DEFAULT_ZAATAR_ENABLED,
    /* Phase 79 — these hours became functional this phase: Accepting Orders'
       Auto mode now reads them, and Auto is the default mode. The previous
       10:00–23:00 default was inherited from Phase 23, when the fields were
       inert and their value could not shut anything.

       It cannot stay. A restaurant that signs up and has not yet opened
       Settings would be silently dark for eleven hours a day — including,
       when this phase was written, at the moment a developer opened the demo
       (08:27 in Amman against a 10:00 opening). A seeded default must not be
       the reason a venue cannot take orders.

       openTime === closeTime is the module's "open around the clock" case
       (see getWorkingHoursState), so this is an honest configuration a real
       24-hour venue could hold rather than a special "unset" sentinel — and
       it keeps the safe direction consistent with the fail-open principle
       that governs the rest of the schedule logic. A restaurant with genuine
       hours simply enters them.

       Phase 79.1 — now seven independent rows rather than one shared window,
       all carrying that same 00:00–00:00 meaning. defaultWorkingHours() owns
       the shape so this file has no second definition of it to fall behind. */
    workingHours: defaultWorkingHours(),
    updatedAt: null,
  };
}

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(new CustomEvent(SETTINGS_CHANGE_EVENT, { detail: { restaurantSlug } }));
  } catch {
    // no-op if window/CustomEvent unavailable (e.g. non-browser test runner)
  }
}

/* Phase 130.0 — reads no longer seed. An absent record already reads as
   the defaults below; writing those defaults on a READ only made a page view
   create data, and a later write could not tell "the owner saved defaults"
   from "someone looked". The record is created by the first explicit save. */

/** This restaurant's settings, merged over the defaults (so a partially-
    saved object from an older shape never crashes a screen expecting a
    newer field — same defensive merge every settings screen should do). */
export function getSettings(restaurantSlug) {
  const defaults = defaultSettings(restaurantSlug);
  try {
    const raw = localStorage.getItem(settingsKey(restaurantSlug));
    if (!raw) return defaults;
    const stored = JSON.parse(raw);
    /* Phase 130.0 — a non-object (an array, a number) used to be spread
       into the defaults as if it were a record. For these NON-MUTATING
       consumers the fallback is still the defaults, exactly as before; the
       difference is only that nothing can be built on it — every write now
       goes through readSettingsStored, which reports this as unavailable. */
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) return defaults;
    return normalizeSettings(defaults, stored);
  } catch {
    return defaults;
  }
}

/* The one read-side normalisation, shared by getSettings and the checked
   read below so the two cannot drift. Pure: it never writes. */
function normalizeSettings(defaults, stored) {
  {
    const languagesEnabled = { ...defaults.languagesEnabled, ...(stored.languagesEnabled || {}) };
    return {
      ...defaults,
      ...stored,
      languagesEnabled,
      paymentMethodsEnabled: { ...defaults.paymentMethodsEnabled, ...(stored.paymentMethodsEnabled || {}) },
      /* Phase 82.1 — both of these are resolved at the READ boundary, the same
         idiom workingHours already uses below: whatever is in storage, what
         the app sees is always something the app can honour.

         currency: v1 supports JOD alone, so a legacy "USD" left over from the
         old free-text field resolves to JOD here. It is not preserved as a
         second, contradictory truth waiting to be read by a screen that would
         then disagree with fmtPrice.

         defaultLanguage: can never name a language this restaurant has
         disabled. Phase 82 found a stored default of "ar" with Arabic switched
         off, which sent first-time guests into a language the restaurant does
         not offer. Coercing on read means every consumer — Admin, the customer
         entry, CustomerTheme — is handed the same already-valid value rather
         than each having to remember to re-check it. */
      currency: normalizeCurrency(),
      /* Phase 94.1 §62 — coerced on READ, exactly like currency and
         defaultLanguage above. A settings record written before this phase has
         no appearance key, and an unrecognised value could arrive from a hand-
         edited store; both resolve to dark here, so every consumer is handed a
         valid value rather than each having to remember to check. No rewrite
         of the stored object is needed to make that true. */
      appearance: resolveAppearance(stored.appearance),
      /* Phase 112.2c — inferred for legacy records, honoured for new ones.
         A stored boolean is the owner's recorded intent. Without one, a
         non-empty stored name means they had configured it (so: set) and an
         empty one means they never did (so: not set, keep the fallback). */
      displayNameSet: typeof stored.displayNameSet === "boolean"
        ? stored.displayNameSet
        : (typeof stored.name === "string" && stored.name.trim() !== ""),
      defaultLanguage: coerceDefaultLanguage(stored.defaultLanguage ?? defaults.defaultLanguage, languagesEnabled),
      /* Phase 130.2 — only a stored boolean false turns Zaatar off; absent
         or malformed reads as the default. The stored bytes are untouched. */
      zaatarEnabled: resolveZaatarEnabled(stored.zaatarEnabled),
      /* Phase 79.1 — normalized, NOT shallow-merged.

         The old `{...defaults.workingHours, ...stored.workingHours}` would
         now produce a hybrid record: seven fresh day rows from the defaults
         with a stored `openTime` / `closeTime` / `closedDays` sitting beside
         them, both looking authoritative and free to disagree forever. That
         is exactly the divergence this phase has to prevent.

         normalizeWorkingHours() is therefore the single read layer: it
         migrates a legacy record, passes an already-migrated one through
         unchanged, and returns ONLY the seven day rows. The legacy keys are
         dropped here, so nothing downstream can read them even if they are
         still sitting in localStorage from before the upgrade — and the next
         Settings save writes the normalized shape, removing them for good. */
      workingHours: normalizeWorkingHours(stored.workingHours),
    };
  }
}

/**
 * Phase 130.0 — the checked, side-effect-free read the Settings screen and
 * every settings WRITE use.
 *
 *   missing      the key was never written. `settings` is the defaults, so
 *                the screen can show them; the first explicit Save creates
 *                the record. Nothing is seeded here.
 *   ok           a readable record of any compatible age, normalised exactly
 *                as getSettings normalises it (legacy hours, JOD, coerced
 *                default language, inferred displayNameSet, dark appearance).
 *   unavailable  storage threw, the bytes are not JSON, are not a record, or
 *                name another restaurant. `settings` is null: there is no
 *                honest value to show and nothing may be written over it.
 *
 * @returns {{state:"missing"|"ok"|"unavailable", settings:object|null, raw:string|null, stored:object|null, reason?:string}}
 */
export function readSettingsStored(restaurantSlug) {
  const read = readStoredRecord(settingsKey(restaurantSlug), restaurantSlug);
  const defaults = defaultSettings(restaurantSlug);
  if (read.state === "unavailable") return { ...read, settings: null };
  if (read.state === "missing") return { ...read, settings: defaults };
  return { ...read, settings: normalizeSettings(defaults, read.stored) };
}

/* Fields a patch may carry. Identity (restaurantSlug), machinery
   (updatedAt), the derived intent flag (displayNameSet) and the fixed
   currency are written by this module, never accepted from a caller. */
export const SETTINGS_PATCHABLE_FIELDS = [
  "name", "logoUrl", "coverImageUrl", "description", "primaryColor", "accentColor",
  "headingFont", "bodyFont", "appearance", "serviceChargePercent", "timeZone",
  "defaultLanguage", "languagesEnabled", "paymentMethodsEnabled", "contactPhone",
  "contactEmail", "contactAddress", "googleReviewUrl", "receiptLanguage", "workingHours",
  "zaatarEnabled",
];

/**
 * Phase 130.0 — write ONLY the fields this session edited, on top of the
 * latest readable record, and prove the write.
 *
 *   - Starts from the STORED object (not a defaults-filled copy), so unknown
 *     fields, legacy shapes the edit did not touch and newer fields another
 *     tab wrote are carried through byte-for-byte in meaning.
 *   - `baseline` is what this editing session loaded. A field that changed
 *     in storage since then AND is being set to something else here is a
 *     conflict: refused, nothing written, never silently overwritten. A
 *     field another tab changed that this patch does not mention is kept.
 *   - A patch that changes nothing writes nothing.
 *   - A write that throws or does not read back is a failure: no event, and
 *     no would-be record is returned.
 *
 * @param {string} restaurantSlug
 * @param {object} patch      edited top-level fields only
 * @param {{baseline?: object}} [options]
 * @returns {{ok:true, unchanged?:true, settings:object, previousRaw?:string|null, writtenRaw?:string}
 *          |{ok:false, reason:"unavailable"|"conflict"|"write_failed"|"write_unverified", fields?:string[]}}
 */
export function saveSettingsPatch(restaurantSlug, patch, { baseline } = {}) {
  const read = readSettingsStored(restaurantSlug);
  if (read.state === "unavailable") return { ok: false, reason: "unavailable" };
  const current = read.settings;
  const keys = Object.keys(patch || {}).filter((k) => SETTINGS_PATCHABLE_FIELDS.includes(k));

  if (baseline) {
    const fields = keys.filter((k) => !sameValue(current[k], baseline[k]) && !sameValue(current[k], patch[k]));
    if (fields.length) return { ok: false, reason: "conflict", fields };
  }

  const effective = keys.filter((k) => !sameValue(current[k], patch[k]));
  if (effective.length === 0) return { ok: true, unchanged: true, settings: current };

  const next = { ...(read.stored || defaultSettings(restaurantSlug)), restaurantSlug };
  for (const k of effective) next[k] = patch[k];
  if (effective.includes("languagesEnabled")) {
    next.languagesEnabled = { ...current.languagesEnabled, ...(patch.languagesEnabled || {}) };
  }
  if (effective.includes("paymentMethodsEnabled")) {
    next.paymentMethodsEnabled = { ...current.paymentMethodsEnabled, ...(patch.paymentMethodsEnabled || {}) };
  }
  /* Same coercions as updateSettings, applied only to what this save owns. */
  if (effective.includes("languagesEnabled") || effective.includes("defaultLanguage")) {
    next.defaultLanguage = coerceDefaultLanguage(
      next.defaultLanguage ?? current.defaultLanguage,
      { ...current.languagesEnabled, ...(next.languagesEnabled || {}) }
    );
  }
  if (effective.includes("appearance")) next.appearance = resolveAppearance(next.appearance);
  if (effective.includes("workingHours")) next.workingHours = normalizeWorkingHours(next.workingHours);
  /* Phase 112.2c intent: only a save that carries a NAME records a decision. */
  if (effective.includes("name")) next.displayNameSet = true;
  next.updatedAt = new Date().toISOString();

  const serialized = JSON.stringify(next);
  const written = writeVerified(settingsKey(restaurantSlug), serialized);
  if (!written.ok) return { ok: false, reason: written.reason };
  notifyChange(restaurantSlug);
  return {
    ok: true,
    settings: normalizeSettings(defaultSettings(restaurantSlug), next),
    previousRaw: read.raw,
    writtenRaw: serialized,
  };
}

/**
 * @param {string} restaurantSlug
 * @param {object} patch — any subset of the settings shape (see defaultSettings)
 * @returns {object|null} the updated, fully-merged settings — or null when the
 *   stored record is unreadable or the write did not verifiably land
 */
export function updateSettings(restaurantSlug, patch) {
  /* Phase 130.0 — built on the CHECKED read: an unreadable record is
     refused (null) rather than replaced by a write assembled from fallback
     defaults. A missing record still starts from the defaults. */
  const read = readSettingsStored(restaurantSlug);
  if (read.state === "unavailable") return null;
  const current = read.settings;
  const languagesEnabled = { ...current.languagesEnabled, ...(patch.languagesEnabled || {}) };
  const updated = {
    ...current,
    ...patch,
    languagesEnabled,
    paymentMethodsEnabled: { ...current.paymentMethodsEnabled, ...(patch.paymentMethodsEnabled || {}) },
    /* Phase 82.1 — resolved on the way out as well as on the way in.

       The read boundary alone would be enough for correctness, but writing
       the resolved values means storage itself converges instead of holding a
       stale "USD" / disabled-language default indefinitely — and, more
       importantly, it means updateSettings RETURNS the coerced record. Admin
       Settings adopts that return value as its new draft, so the screen's
       dirty check compares like with like and a save that coerced the default
       language does not leave the form looking unsaved (§14).

       Note this coerces against the MERGED languagesEnabled above, so a patch
       that disables Arabic in the same save that leaves defaultLanguage on
       "ar" is judged against the new state, not the old one. */
    currency: normalizeCurrency(),
    /* Phase 112.2c — any save that carries a name records that the owner has
       now decided, whatever they decided. Clearing the field and pressing
       Save is therefore as durable as typing one, and a patch that does not
       mention the name (an alerts-only save, say) leaves the flag alone. */
    displayNameSet: Object.prototype.hasOwnProperty.call(patch, "name")
      ? true
      : current.displayNameSet,
    /* Normalised on the way out too, so a patch cannot put an unrecognised
       appearance into storage. */
    appearance: resolveAppearance(patch.appearance ?? current.appearance),
    defaultLanguage: coerceDefaultLanguage(
      patch.defaultLanguage ?? current.defaultLanguage,
      languagesEnabled
    ),
    /* Normalized on the way out too, so a patch carrying a partial or
       legacy-shaped workingHours can never reintroduce the old keys into
       storage. `current` is already normalized (it came from getSettings), so
       a patch that touches only one weekday merges cleanly over the other
       six. */
    workingHours: normalizeWorkingHours({
      ...current.workingHours,
      ...(patch.workingHours || {}),
    }),
    updatedAt: new Date().toISOString(),
  };
  /* Phase 130.0 — this used to swallow a failed write, announce a change
     anyway and hand back the would-be record, so a caller adopting the
     return value believed something storage never held. A failed or
     unverified write now returns null and announces nothing. (The Settings
     screen saves through saveSettingsPatch; no current caller uses this.) */
  const written = writeVerified(settingsKey(restaurantSlug), JSON.stringify(updated));
  if (!written.ok) return null;
  notifyChange(restaurantSlug);
  return updated;
}

/**
 * Demo-only helper: wipe one restaurant's settings back to defaults. Not
 * wired into any customer-facing UI. Only clears the given restaurant's key.
 * @param {string} restaurantSlug
 */
export function resetSettings(restaurantSlug) {
  try {
    localStorage.removeItem(settingsKey(restaurantSlug));
  } catch {
    // ignore
  }
  notifyChange(restaurantSlug);
}
