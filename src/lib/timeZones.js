/**
 * timeZones — Phase 130.2. The catalogue and search behind the Settings
 * time-zone selector. Pure and offline: everything comes from this engine's
 * own Intl data, and every entry is checked with the restaurant clock's own
 * acceptance test (isUsableTimeZone), so the list can only offer zones the
 * clock would actually use.
 *
 * Nothing here is a mapping from city names or abbreviations to offsets. An
 * offset, where one is shown, is computed by Intl for that zone at a given
 * instant — it is "the offset now", and daylight saving can change it.
 */

import { FALLBACK_TIME_ZONE, isUsableTimeZone } from "./categoryVisibility.js";

/**
 * Used only when the engine cannot enumerate its zones
 * (Intl.supportedValuesOf missing). A set of real IANA identifiers, each
 * still filtered through isUsableTimeZone; the selector also accepts any
 * other identifier the engine can use, typed in full, so this is never
 * presented as a complete world list.
 */
export const FALLBACK_ZONE_IDS = [
  "UTC", "Asia/Amman", "Asia/Beirut", "Asia/Damascus", "Asia/Jerusalem", "Asia/Baghdad",
  "Asia/Riyadh", "Asia/Kuwait", "Asia/Qatar", "Asia/Bahrain", "Asia/Dubai", "Asia/Muscat",
  "Africa/Cairo", "Europe/Istanbul", "Europe/London", "Europe/Paris", "Europe/Berlin",
  "America/New_York", "America/Chicago", "America/Los_Angeles", "Asia/Kolkata", "Asia/Tokyo",
  "Australia/Sydney",
];

/**
 * Every zone the selector offers.
 *
 * @param {string} [current]  the draft's value — included when usable, even
 *                            if the engine lists it under another name (an
 *                            alias), so a valid saved value is never hidden
 * @param {{supportedValuesOf?: Function}} [intl]  for tests
 * @returns {{ids: string[], enumerated: boolean}}
 */
export function timeZoneCatalogue(current, intl = Intl) {
  let listed = [];
  let enumerated = false;
  try {
    if (typeof intl?.supportedValuesOf === "function") {
      listed = intl.supportedValuesOf("timeZone");
      enumerated = Array.isArray(listed) && listed.length > 0;
    }
  } catch {
    enumerated = false;
  }
  const base = enumerated ? listed : FALLBACK_ZONE_IDS;
  const ids = [];
  const seen = new Set();
  const add = (id) => {
    if (typeof id !== "string" || seen.has(id) || !isUsableTimeZone(id)) return;
    seen.add(id);
    ids.push(id);
  };
  for (const id of [current, FALLBACK_TIME_ZONE, "UTC", ...base]) add(id);
  return { ids, enumerated };
}

/** "America/Argentina/Buenos_Aires" → { city: "Buenos Aires", region: "America / Argentina" }. */
export function zoneParts(id) {
  const segments = String(id || "").split("/");
  const city = (segments.length > 1 ? segments[segments.length - 1] : segments[0]).replace(/_/g, " ");
  const region = segments.length > 1 ? segments.slice(0, -1).join(" / ").replace(/_/g, " ") : "";
  return { city, region };
}

/**
 * The zone's own name in a language, from Intl ("Jordan Time", "توقيت الأردن"),
 * or "" when the engine has none. Searchable words beyond the identifier.
 */
export function zoneDisplayName(id, language = "en", now = new Date()) {
  try {
    const part = new Intl.DateTimeFormat(language === "ar" ? "ar" : "en", { timeZone: id, timeZoneName: "longGeneric" })
      .formatToParts(now).find((p) => p.type === "timeZoneName");
    const value = part?.value || "";
    /* An engine without a generic name echoes an offset; that is not a name. */
    return /^(GMT|UTC)([+-−]|$)/.test(value) ? "" : value;
  } catch {
    return "";
  }
}

/** The offset this zone has at `now`, e.g. "GMT+3" (Intl's own text, Latin digits). */
export function zoneOffsetLabel(id, now = new Date()) {
  try {
    const part = new Intl.DateTimeFormat("en-US", { timeZone: id, timeZoneName: "shortOffset" })
      .formatToParts(now).find((p) => p.type === "timeZoneName");
    return part?.value || "";
  } catch {
    return "";
  }
}

const fold = (s) => String(s || "").toLocaleLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[_/]+/g, " ").replace(/\s+/g, " ").trim();

/**
 * Build the searchable records once per open.
 * @returns {Array<{id:string, city:string, region:string, names:string[], offset:string, haystack:string}>}
 */
export function buildZoneEntries(ids, { languages = ["en"], now = new Date() } = {}) {
  return ids.map((id) => {
    const { city, region } = zoneParts(id);
    const names = [...new Set(languages.map((lang) => zoneDisplayName(id, lang, now)).filter(Boolean))];
    const offset = zoneOffsetLabel(id, now);
    return { id, city, region, names, offset, haystack: fold([id, city, region, ...names, offset].join(" ")) };
  });
}

/**
 * Entries matching every word of `query`, identifier and city matches first.
 * An empty query returns the list unchanged.
 */
export function searchZones(entries, query) {
  const words = fold(query).split(" ").filter(Boolean);
  if (!words.length) return entries;
  const hits = entries.filter((e) => words.every((w) => e.haystack.includes(w)));
  const rank = (e) => {
    const id = fold(e.id);
    const city = fold(e.city);
    const q = words.join(" ");
    if (id === q || city === q) return 0;
    if (city.startsWith(q) || id.startsWith(q)) return 1;
    if (id.includes(q) || city.includes(q)) return 2;
    return 3;
  };
  return hits.map((e, i) => [rank(e), i, e]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}
