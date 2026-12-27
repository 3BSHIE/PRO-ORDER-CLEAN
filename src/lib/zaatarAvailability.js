/**
 * zaatarAvailability — Phase 130.2. Whether guests are offered the Zaatar
 * assistant interface (the "Ask Zaatar" entries and the chat they open).
 *
 * One stored field, settings.zaatarEnabled, and this one reading of it, used
 * by the settings record's normalisation, the Settings switch, the live
 * guest menu and its isolated preview — so the four cannot disagree.
 *
 * Only a real boolean false turns the interface off. A record written before
 * this phase has no field and keeps exactly the behaviour it always had
 * (shown); a malformed value (a string, a number) is not read as a decision
 * and also resolves to the default. Nothing is written to make that true.
 *
 * This is a guest-interface gate in the browser, not a security boundary,
 * and it has nothing to do with AI capability: the interface it shows still
 * says, honestly, that responses are not connected (lib/aiChat.js).
 */

export const DEFAULT_ZAATAR_ENABLED = true;

/** @param {unknown} value  settings.zaatarEnabled as stored or drafted */
export function resolveZaatarEnabled(value) {
  return value === false ? false : DEFAULT_ZAATAR_ENABLED;
}
