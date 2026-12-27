// Phase 130.0 — RESTAURANT SETTINGS persistence regression suite.
//
// Imports the real settings modules (src/lib/settingsData.js,
// kitchenAlertData.js, staffCallAlertData.js, alertPurposes.js and, from
// Phase 130.0, checkedStorage.js / settingsSave.js) into plain Node with an
// in-memory localStorage shim. No browser profile and no restaurant data is
// read or written; every value below is fictional.
//
// Protects:
//   SS1 checked reads: missing / readable (sparse legacy records included,
//       normalized exactly as before) / unavailable (throws, malformed,
//       non-record, foreign restaurant) for all three stores; reads never
//       write, seed or repair
//   SS2 the legacy write paths no longer lie: a refused or failed write
//       returns no would-be record, sends no change event and leaves the
//       stored bytes untouched; an unreadable record is never replaced by a
//       write built on fallback defaults
//   SS3 patch writes: only intended fields, unknown fields kept, other keys
//       untouched, no-op writes nothing, newer unrelated fields kept, stale
//       conflicting edits refused, displayNameSet intent, language coercion,
//       legacy hours, restaurant isolation
//   SS4 one Save across three keys: preflight refuses before any write,
//       sound rule judged on final values (paired swaps allowed), truthful
//       failed / partial outcomes, guarded alert rollback, retry, alert-only
//       saves never touch the settings key
//   SS5 image references: only this session's unreferenced uploads are ever
//       released, never a committed or still-drafted one, never on an
//       uncertain outcome
//   SS6 validation: edited phone / email / image URL / Google link refuse,
//       unchanged legacy values are flagged without trapping the owner,
//       HEX / language / sound rules unchanged, error → section mapping
//   SS7 permissions and Customer Assistance independence
//
// Usage (from the repository root):
//   npm run test:settings
//   node tests/regression/settings.harness.mjs [--root <dir>]
// Exit code: 0 when every check passes, 1 when any fails, 2 on a setup error.

import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
for (const f of ["src/lib/settingsData.js", "src/lib/kitchenAlertData.js", "src/lib/staffCallAlertData.js"]) {
  if (!fs.existsSync(path.join(repoRoot, f))) { console.error(`No ${f} under ${repoRoot}`); process.exit(2); }
}

/* ── shims ──────────────────────────────────────────────────────────────── */
class MemStorage {
  constructor() { this.m = new Map(); this.writes = 0; this.failKeys = new Set(); this.broken = false; this.lie = new Set(); this.onSet = null; this.onAttempt = null; }
  getItem(k) { if (this.broken) throw new Error("SecurityError"); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    if (this.broken) throw new Error("SecurityError");
    if (this.onAttempt) this.onAttempt(k);
    if (this.failKeys.has(k) || this.failKeys.has("*")) { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; }
    this.writes++;
    if (this.lie.has(k)) return;              // accepted, silently not kept
    this.m.set(k, String(v));
    if (this.onSet) this.onSet(k);
  }
  removeItem(k) { this.writes++; this.m.delete(k); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });
const events = [];
for (const name of ["pro-order-settings-change", "pro-order-kitchen-alert-change", "pro-order-staff-call-alert-change"]) {
  window.addEventListener(name, (e) => events.push(`${name}:${e.detail?.restaurantSlug}`));
}

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const SD = await mod("src/lib/settingsData.js");
const KA = await mod("src/lib/kitchenAlertData.js");
const SA = await mod("src/lib/staffCallAlertData.js");
const AP = await mod("src/lib/alertPurposes.js");
const P = await mod("src/lib/permissions.js");
/* Phase 130.0 modules — loaded softly so the baseline tree reports their
   checks as failures instead of a setup error. */
const SV = await mod("src/lib/settingsSave.js").catch(() => null);

/* ── reporting ──────────────────────────────────────────────────────────── */
let pass = 0, fail = 0;
const failures = [];
const scenarios = new Set();
let currentSection = "";
function section(t) { currentSection = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  scenarios.add(currentSection);
  if (cond) pass++; else { fail++; failures.push(`[${currentSection}] ${name}`); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
function attempt(fn) { try { return fn(); } catch (e) { return { threw: String(e && e.message || e) }; } }
const has = (obj, name) => !!obj && typeof obj[name] === "function";

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-set-a";
const B = "qa-set-b";
const sKey = (s) => `pro_order_settings:${s}`;
const kKey = (s) => `pro_order_kitchen_alerts:${s}`;
const cKey = (s) => `pro_order_staff_call_alerts:${s}`;
const aKey = (s) => `pro_order_assistance_services:${s}`;
const OTHER = { [`pro_order_menu_items:${A}`]: "[]", [`pro_order_orders:${A}`]: '[{"id":"o1"}]', [aKey(A)]: '[{"id":"svc_1","kind":"request"}]' };

function reset(map = {}) {
  ls.m.clear(); ls.failKeys.clear(); ls.lie.clear(); ls.broken = false; ls.onSet = null; ls.onAttempt = null;
  for (const [k, v] of Object.entries(OTHER)) ls.m.set(k, v);
  for (const [k, v] of Object.entries(map)) ls.m.set(k, typeof v === "string" ? v : JSON.stringify(v));
  ls.writes = 0; events.length = 0;
}
const dump = () => new Map(ls.m);
function changedKeys(before) {
  const keys = new Set([...before.keys(), ...ls.m.keys()]);
  return [...keys].filter((k) => before.get(k) !== ls.m.get(k)).sort();
}
const stored = (k) => JSON.parse(ls.getItem(k));

/* A full current-shape record and a sparse pre-Phase-79 one. */
const fullSettings = (over = {}) => ({
  restaurantSlug: A, name: "Fixture Bistro", displayNameSet: true, logoUrl: "", coverImageUrl: "",
  description: "A fictional venue.", primaryColor: "#d4a94e", accentColor: "#0d0d0d", headingFont: "playfair",
  bodyFont: "dmSans", appearance: "dark", serviceChargePercent: null, currency: "JOD", timeZone: "Asia/Amman",
  defaultLanguage: "en", languagesEnabled: { en: true, ar: true },
  paymentMethodsEnabled: { cash_at_table: true, card_at_table: true, online_payment: true },
  contactPhone: "+962 6 555 0100", contactEmail: "hello@fixture.test", contactAddress: "Fictional St. 1",
  googleReviewUrl: "", receiptLanguage: "en", workingHours: undefined, futureField: { keep: 1 },
  updatedAt: "2026-12-20T09:00:00.000Z", ...over,
});
const legacySparse = { name: "Old Name", currency: "USD", workingHours: { openTime: "09:00", closeTime: "17:00", closedDays: ["fri"] }, defaultLanguage: "ar", languagesEnabled: { ar: false }, legacyFlag: "x" };
const kitchenRec = (over = {}) => ({ restaurantSlug: A, soundEnabled: true, soundType: "bell", canceledSoundType: "beep", volume: 0.8, updatedAt: null, extra: "k", ...over });
const staffRec = (over = {}) => ({ restaurantSlug: A, soundEnabled: true, soundType: "chime", volume: 0.7, updatedAt: null, extra: "s", ...over });

/* ══ SS1 ═══════════════════════════════════════════════════════════════════ */
section("SS1 checked reads distinguish missing, readable and unavailable");
{
  check("settingsData exports readSettingsStored", has(SD, "readSettingsStored"));
  check("kitchenAlertData exports readKitchenAlertsStored", has(KA, "readKitchenAlertsStored"));
  check("staffCallAlertData exports readStaffCallAlertsStored", has(SA, "readStaffCallAlertsStored"));
  const R = { settings: SD.readSettingsStored, kitchen: KA.readKitchenAlertsStored, staffCall: SA.readStaffCallAlertsStored };
  const K = { settings: sKey, kitchen: kKey, staffCall: cKey };
  for (const [name, read] of Object.entries(R)) {
    if (typeof read !== "function") continue;
    reset();
    let r = read(A);
    check(`${name}: missing key → state missing, defaults shown, nothing written`, r.state === "missing" && !!r.settings && ls.writes === 0 && !ls.m.has(K[name](A)), r.state);
    for (const [label, bytes] of [["malformed JSON", '{"broken":'], ["a JSON array", "[1,2]"], ["a JSON number", "42"], ["a foreign restaurant's record", JSON.stringify({ restaurantSlug: B, name: "Other" })]]) {
      reset({ [K[name](A)]: bytes });
      const before = dump();
      r = read(A);
      check(`${name}: ${label} → unavailable, no settings, bytes unchanged`, r.state === "unavailable" && r.settings == null && changedKeys(before).length === 0 && ls.writes === 0, r.state);
    }
    reset(); ls.broken = true;
    r = attempt(() => read(A));
    check(`${name}: storage that throws → unavailable (not defaults)`, r.state === "unavailable", r);
    ls.broken = false;
  }
  if (has(SD, "readSettingsStored")) {
    reset({ [sKey(A)]: legacySparse });
    const before = dump();
    const r = SD.readSettingsStored(A);
    const s = r.settings || {};
    check("a sparse legacy record is readable, not unavailable", r.state === "ok");
    check("legacy currency resolves to JOD on read", s.currency === "JOD");
    check("legacy hours migrate to seven day rows on read", s.workingHours && Object.keys(s.workingHours).length === 7 && s.workingHours.fri?.isClosed === true && s.workingHours.mon?.openTime === "09:00");
    check("a disabled default language is coerced on read", s.defaultLanguage === "en");
    check("displayNameSet inferred from a stored legacy name", s.displayNameSet === true);
    check("appearance defaults to dark", s.appearance === "dark");
    check("unknown legacy fields are visible on the read", s.legacyFlag === "x");
    check("the legacy read wrote nothing", changedKeys(before).length === 0 && ls.writes === 0);
    const viaGet = SD.getSettings(A);
    const { updatedAt: _u1, ...g } = viaGet; const { updatedAt: _u2, ...c } = s;
    reset({ [sKey(A)]: legacySparse });
    check("checked read normalizes exactly like getSettings", JSON.stringify(Object.keys(g).sort()) === JSON.stringify(Object.keys(c).sort()) && g.defaultLanguage === c.defaultLanguage && g.currency === c.currency);
  }
}

{
  reset();
  SD.getSettings(A); KA.getKitchenAlertSettings(A); SA.getStaffCallAlertSettings(A);
  check("the legacy fallback reads (getSettings / alert getters) do not seed a missing record", ls.writes === 0 && !ls.m.has(sKey(A)) && !ls.m.has(kKey(A)) && !ls.m.has(cKey(A)), `writes=${ls.writes}`);
  reset({ [sKey(A)]: "[1]", [kKey(A)]: "7", [cKey(A)]: '{"x":' });
  const g1 = SD.getSettings(A), g2 = KA.getKitchenAlertSettings(A), g3 = SA.getStaffCallAlertSettings(A);
  check("non-mutating consumers still get display defaults for an unreadable record", g1.primaryColor === "#d4a94e" && g2.soundType === "bell" && g3.soundType === "chime" && ls.writes === 0);
}

/* ══ SS2 ═══════════════════════════════════════════════════════════════════ */
section("SS2 legacy write paths report real failures and never overwrite unreadable data");
{
  // updateSettings — failed write
  reset({ [sKey(A)]: fullSettings() });
  ls.failKeys.add(sKey(A));
  let before = dump();
  let r = attempt(() => SD.updateSettings(A, { name: "Should Not Stick" }));
  check("updateSettings: a failed write returns no would-be record", !(r && r.name === "Should Not Stick"), r && r.name);
  check("updateSettings: a failed write sends no change event", events.length === 0, events);
  check("updateSettings: a failed write leaves the stored bytes unchanged", changedKeys(before).length === 0);
  // updateSettings — unreadable record
  reset({ [sKey(A)]: '{"broken":' });
  before = dump();
  r = attempt(() => SD.updateSettings(A, { contactPhone: "+962 6 555 0199" }));
  check("updateSettings: an unreadable record is not replaced by a defaults-based write", changedKeys(before).length === 0, ls.m.get(sKey(A)));
  check("updateSettings: …and reports no success", !(r && r.contactPhone === "+962 6 555 0199") && events.length === 0);
  // updateSettings — silently dropped write
  reset({ [sKey(A)]: fullSettings() });
  ls.lie.add(sKey(A));
  r = attempt(() => SD.updateSettings(A, { name: "Ghost" }));
  check("updateSettings: a write that did not land is not reported as saved", !(r && r.name === "Ghost") && events.length === 0);

  // kitchen
  reset({ [kKey(A)]: kitchenRec() });
  ls.failKeys.add(kKey(A));
  before = dump();
  r = attempt(() => KA.updateKitchenAlertSettings(A, { volume: 0.3 }));
  check("updateKitchenAlertSettings: a failed write is ok:false", r && r.ok === false, r);
  check("updateKitchenAlertSettings: …no event, bytes unchanged", events.length === 0 && changedKeys(before).length === 0);
  reset({ [kKey(A)]: "[]" });
  before = dump();
  r = attempt(() => KA.updateKitchenAlertSettings(A, { volume: 0.3 }));
  check("updateKitchenAlertSettings: an unreadable record is refused, bytes unchanged", r && r.ok === false && changedKeys(before).length === 0, ls.m.get(kKey(A)));

  // staff call
  reset({ [cKey(A)]: staffRec() });
  ls.failKeys.add(cKey(A));
  before = dump();
  r = attempt(() => SA.updateStaffCallAlertSettings(A, { volume: 0.2 }));
  check("updateStaffCallAlertSettings: a failed write returns no would-be record", !(r && r.volume === 0.2), r);
  check("updateStaffCallAlertSettings: …no event, bytes unchanged", events.length === 0 && changedKeys(before).length === 0);
  reset({ [cKey(A)]: '{"x":' });
  before = dump();
  r = attempt(() => SA.updateStaffCallAlertSettings(A, { volume: 0.2 }));
  check("updateStaffCallAlertSettings: an unreadable record is refused, bytes unchanged", !(r && r.volume === 0.2) && changedKeys(before).length === 0, ls.m.get(cKey(A)));

  // a successful legacy write still works and still returns the record
  reset({ [sKey(A)]: fullSettings() });
  r = SD.updateSettings(A, { contactAddress: "New Fictional Rd." });
  check("updateSettings: a successful write still returns the saved record and one event", r && r.contactAddress === "New Fictional Rd." && events.length === 1 && stored(sKey(A)).contactAddress === "New Fictional Rd.");
  reset({ [kKey(A)]: kitchenRec() });
  r = KA.updateKitchenAlertSettings(A, { volume: 0.4 });
  check("updateKitchenAlertSettings: a successful write is still ok:true with settings", r.ok === true && r.settings.volume === 0.4 && stored(kKey(A)).extra === "k");
  reset({ [cKey(A)]: staffRec() });
  r = SA.updateStaffCallAlertSettings(A, { volume: 0.5 });
  check("updateStaffCallAlertSettings: a successful write still returns the record", r && r.volume === 0.5 && stored(cKey(A)).extra === "s");
}

/* ══ SS3 ═══════════════════════════════════════════════════════════════════ */
section("SS3 settings patch writes change only what was edited");
if (!has(SD, "saveSettingsPatch")) {
  check("settingsData exports saveSettingsPatch", false);
} else {
  const base = () => SD.readSettingsStored(A).settings;
  reset({ [sKey(A)]: fullSettings(), [sKey(B)]: fullSettings({ restaurantSlug: B, name: "B Venue" }) });
  let before = dump();
  let baseline = base();
  let r = SD.saveSettingsPatch(A, { contactPhone: "+962 7 9000 0000" }, { baseline });
  let s = stored(sKey(A));
  check("a phone edit saves", r.ok === true && s.contactPhone === "+962 7 9000 0000", r);
  check("only the settings key of this restaurant changed", JSON.stringify(changedKeys(before)) === JSON.stringify([sKey(A)]), changedKeys(before));
  check("unknown fields are preserved", s.futureField?.keep === 1);
  check("unedited fields keep their stored values", s.name === "Fixture Bistro" && s.description === "A fictional venue." && s.displayNameSet === true);
  check("exactly one change event", events.length === 1);

  reset({ [sKey(A)]: fullSettings() });
  before = dump();
  r = SD.saveSettingsPatch(A, {}, { baseline: base() });
  check("an empty patch is unchanged and writes nothing", r.ok === true && r.unchanged === true && ls.writes === 0 && events.length === 0);
  r = SD.saveSettingsPatch(A, { contactPhone: "+962 6 555 0100" }, { baseline: base() });
  check("a patch equal to storage is unchanged and writes nothing", r.ok === true && r.unchanged === true && ls.writes === 0 && changedKeys(before).length === 0);

  // another tab changed an unrelated field after this session loaded
  reset({ [sKey(A)]: fullSettings() });
  baseline = base();
  ls.m.set(sKey(A), JSON.stringify(fullSettings({ description: "Edited in another tab." })));
  r = SD.saveSettingsPatch(A, { contactEmail: "new@fixture.test" }, { baseline });
  s = stored(sKey(A));
  check("a newer unrelated field from another tab survives this save", r.ok === true && s.description === "Edited in another tab." && s.contactEmail === "new@fixture.test");

  // another tab changed the SAME field
  reset({ [sKey(A)]: fullSettings() });
  baseline = base();
  ls.m.set(sKey(A), JSON.stringify(fullSettings({ contactEmail: "other-tab@fixture.test" })));
  before = dump();
  r = SD.saveSettingsPatch(A, { contactEmail: "mine@fixture.test" }, { baseline });
  check("a stale conflicting edit is refused as conflict", r.ok === false && r.reason === "conflict" && (r.fields || []).includes("contactEmail"), r);
  check("…and nothing is written or announced", changedKeys(before).length === 0 && events.length === 0);
  ls.m.set(sKey(A), JSON.stringify(fullSettings({ contactEmail: "mine@fixture.test" })));
  r = SD.saveSettingsPatch(A, { contactEmail: "mine@fixture.test" }, { baseline });
  check("the same value already in storage is not a conflict", r.ok === true);

  // unreadable / failed / unverified
  reset({ [sKey(A)]: '{"broken":' });
  before = dump();
  r = SD.saveSettingsPatch(A, { name: "X" }, { baseline: fullSettings() });
  check("an unreadable record refuses the patch, bytes unchanged", r.ok === false && r.reason === "unavailable" && changedKeys(before).length === 0);
  reset({ [sKey(A)]: fullSettings() });
  ls.failKeys.add(sKey(A)); before = dump();
  r = SD.saveSettingsPatch(A, { name: "X" }, { baseline: base() });
  check("a thrown write is write_failed, no event, bytes unchanged", r.ok === false && r.reason === "write_failed" && events.length === 0 && changedKeys(before).length === 0);
  ls.failKeys.clear(); ls.lie.add(sKey(A));
  r = SD.saveSettingsPatch(A, { name: "X" }, { baseline: base() });
  check("a write that does not read back is write_unverified, no event", r.ok === false && r.reason === "write_unverified" && events.length === 0);
  ls.lie.clear();
  r = SD.saveSettingsPatch(A, { name: "X" }, { baseline: base() });
  check("retry after the failure saves", r.ok === true && stored(sKey(A)).name === "X");

  // missing key initialised by an explicit valid write
  reset();
  r = SD.saveSettingsPatch(A, { contactAddress: "First Rd." }, { baseline: SD.readSettingsStored(A).settings });
  s = stored(sKey(A));
  check("a missing record is initialised by the first explicit save", r.ok === true && s.contactAddress === "First Rd." && s.restaurantSlug === A && s.appearance === "dark");

  // displayNameSet intent
  reset({ [sKey(A)]: { restaurantSlug: A, name: "" } });
  r = SD.saveSettingsPatch(A, { contactPhone: "+962 6 000 0000" }, { baseline: base() });
  check("an unrelated save leaves an unset name unset (fallback kept)", r.ok && stored(sKey(A)).displayNameSet !== true && SD.readSettingsStored(A).settings.displayNameSet === false);
  reset({ [sKey(A)]: fullSettings() });
  r = SD.saveSettingsPatch(A, { name: "" }, { baseline: base() });
  check("deliberately clearing the name records displayNameSet = true", r.ok && stored(sKey(A)).name === "" && stored(sKey(A)).displayNameSet === true);

  // language coercion
  reset({ [sKey(A)]: fullSettings({ defaultLanguage: "ar" }) });
  r = SD.saveSettingsPatch(A, { languagesEnabled: { en: true, ar: false } }, { baseline: base() });
  check("disabling the default language stores the coerced default", r.ok && stored(sKey(A)).defaultLanguage === "en" && r.settings.defaultLanguage === "en");

  // legacy hours left alone unless edited; normalised when edited
  reset({ [sKey(A)]: legacySparse });
  r = SD.saveSettingsPatch(A, { contactPhone: "+962 6 111 1111" }, { baseline: base() });
  s = stored(sKey(A));
  check("an unrelated save does not rewrite legacy hours / currency bytes", r.ok && s.workingHours.openTime === "09:00" && s.currency === "USD" && s.legacyFlag === "x");
  check("…and they still read as normalized", SD.readSettingsStored(A).settings.currency === "JOD" && SD.readSettingsStored(A).settings.workingHours.fri.isClosed === true);
  const hours = SD.readSettingsStored(A).settings.workingHours;
  r = SD.saveSettingsPatch(A, { workingHours: { ...hours, mon: { ...hours.mon, openTime: "08:00" } } }, { baseline: base() });
  s = stored(sKey(A));
  check("editing hours writes the normalized seven-day shape", r.ok && s.workingHours.mon.openTime === "08:00" && s.workingHours.openTime === undefined && Object.keys(s.workingHours).length === 7);
  check("overnight / 24h semantics survive normalisation", (() => { const h = { ...s.workingHours, tue: { isClosed: false, openTime: "18:00", closeTime: "02:00" }, wed: { isClosed: false, openTime: "00:00", closeTime: "00:00" } }; const rr = SD.saveSettingsPatch(A, { workingHours: h }, { baseline: base() }); const w = stored(sKey(A)).workingHours; return rr.ok && w.tue.closeTime === "02:00" && w.wed.openTime === "00:00"; })());

  // isolation
  reset({ [sKey(A)]: fullSettings(), [sKey(B)]: fullSettings({ restaurantSlug: B }) });
  const bBytes = ls.m.get(sKey(B));
  SD.saveSettingsPatch(A, { name: "Only A" }, { baseline: base() });
  check("restaurant B's settings bytes are untouched", ls.m.get(sKey(B)) === bBytes);
}

/* ══ SS4 ═══════════════════════════════════════════════════════════════════ */
section("SS4 one Save across three keys: preflight, partial outcomes, rollback");
if (!SV || !has(SV, "commitSettingsSession")) {
  check("settingsSave exports commitSettingsSession", false);
} else {
  const C = SV.commitSettingsSession;
  const seed = () => reset({ [sKey(A)]: fullSettings(), [kKey(A)]: kitchenRec(), [cKey(A)]: staffRec() });
  const bases = () => ({ settings: SD.readSettingsStored(A).settings, kitchen: KA.readKitchenAlertsStored(A).settings, staffCall: SA.readStaffCallAlertsStored(A).settings });

  seed(); let b = bases(); let before = dump();
  let out = C(A, { settings: null, kitchen: null, staffCall: null });
  check("nothing dirty → unchanged, nothing written", out.status === "unchanged" && ls.writes === 0 && events.length === 0);

  seed(); b = bases(); before = dump();
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { volume: 0.3 } } });
  check("an alert-only save writes only the kitchen key", out.status === "saved" && JSON.stringify(changedKeys(before)) === JSON.stringify([kKey(A)]), changedKeys(before));
  check("…keeping the kitchen record's unknown fields", stored(kKey(A)).extra === "k" && stored(kKey(A)).volume === 0.3);

  // preflight: unreadable alert store refuses the whole save before any write
  reset({ [sKey(A)]: fullSettings(), [kKey(A)]: '{"bad":', [cKey(A)]: staffRec() });
  b = { settings: SD.readSettingsStored(A).settings, staffCall: SA.readStaffCallAlertsStored(A).settings };
  before = dump();
  out = C(A, { settings: { baseline: b.settings, patch: { name: "N" } }, kitchen: { baseline: kitchenRec(), patch: { volume: 0.1 } } });
  check("an unreadable dirty store refuses the whole save before any write", out.status === "refused" && out.refusal?.store === "kitchen" && out.refusal?.reason === "unavailable" && changedKeys(before).length === 0 && events.length === 0, out);

  // preflight: conflict in one store refuses all
  seed(); b = bases();
  ls.m.set(cKey(A), JSON.stringify(staffRec({ volume: 0.2 })));
  before = dump();
  out = C(A, { settings: { baseline: b.settings, patch: { name: "N" } }, staffCall: { baseline: b.staffCall, patch: { volume: 0.9 } } });
  check("a stale conflicting alert edit refuses the whole save, nothing written", out.status === "refused" && out.refusal?.reason === "conflict" && changedKeys(before).length === 0);

  // sound rule on final values
  seed(); b = bases(); before = dump();
  out = C(A, { staffCall: { baseline: b.staffCall, patch: { soundType: "bell" } } });
  check("a final duplicate sound refuses before any write", out.status === "refused" && out.refusal?.reason === "sound_conflict" && changedKeys(before).length === 0, out);
  seed(); b = bases();
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { soundType: "chime" } }, staffCall: { baseline: b.staffCall, patch: { soundType: "bell" } } });
  check("a legitimate paired swap (kitchen ↔ staff call) saves both", out.status === "saved" && stored(kKey(A)).soundType === "chime" && stored(cKey(A)).soundType === "bell", out);
  check("…and the final assignment on disk is conflict-free", !AP.findAlertSoundConflict({ kitchen: stored(kKey(A)), staffCall: stored(cKey(A)) }));

  // failure on the first key → nothing written
  seed(); b = bases(); ls.failKeys.add(sKey(A)); before = dump();
  out = C(A, { settings: { baseline: b.settings, patch: { name: "N" } }, kitchen: { baseline: b.kitchen, patch: { volume: 0.2 } } });
  check("a failed first write → failed, later keys not attempted, nothing changed", out.status === "failed" && out.stores.settings.state === "failed" && out.stores.kitchen.state === "not_attempted" && changedKeys(before).length === 0 && events.length === 0, out);

  // settings ok, kitchen fails → partial
  seed(); b = bases(); ls.failKeys.add(kKey(A)); before = dump();
  out = C(A, { settings: { baseline: b.settings, patch: { name: "Saved Part" } }, kitchen: { baseline: b.kitchen, patch: { volume: 0.2 } }, staffCall: { baseline: b.staffCall, patch: { volume: 0.4 } } });
  check("settings saved, kitchen failed → partial", out.status === "partial" && out.stores.settings.state === "saved" && out.stores.kitchen.state === "failed" && out.stores.staffCall.state === "not_attempted", out);
  check("…the saved part is really on disk, the rest untouched", stored(sKey(A)).name === "Saved Part" && JSON.stringify(changedKeys(before)) === JSON.stringify([sKey(A)]));
  check("…the outcome carries the verified persisted records", out.persisted?.settings?.name === "Saved Part" && out.persisted?.kitchen?.volume === 0.8);
  ls.failKeys.clear();
  b = bases();
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { volume: 0.2 } }, staffCall: { baseline: b.staffCall, patch: { volume: 0.4 } } });
  check("retry of the remaining alerts saves", out.status === "saved" && stored(kKey(A)).volume === 0.2 && stored(cKey(A)).volume === 0.4);

  // swap where the second alert write fails → guarded rollback of the first
  seed(); b = bases(); ls.failKeys.add(cKey(A));
  const kBefore = ls.m.get(kKey(A)); before = dump();
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { soundType: "chime" } }, staffCall: { baseline: b.staffCall, patch: { soundType: "bell" } } });
  check("swap: staff-call write fails → kitchen restored to its exact previous bytes", ls.m.get(kKey(A)) === kBefore && out.stores.kitchen.state === "rolled_back", out.stores?.kitchen);
  check("…reported as failed (nothing in the alert pair saved), no conflict left on disk", out.status === "failed" && !AP.findAlertSoundConflict({ kitchen: stored(kKey(A)), staffCall: stored(cKey(A)) }) && changedKeys(before).length === 0);
  ls.failKeys.clear(); b = bases();
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { soundType: "chime" } }, staffCall: { baseline: b.staffCall, patch: { soundType: "bell" } } });
  check("…and the same swap succeeds on retry", out.status === "saved" && stored(cKey(A)).soundType === "bell");

  // rollback refused when someone else wrote the kitchen key in between
  seed(); b = bases(); ls.failKeys.add(cKey(A));
  /* another tab writes the kitchen record between this save's two alert writes */
  ls.onAttempt = (k) => { if (k === cKey(A)) { ls.onAttempt = null; ls.m.set(kKey(A), JSON.stringify(kitchenRec({ soundType: "chime", volume: 0.11 }))); } };
  out = C(A, { kitchen: { baseline: b.kitchen, patch: { soundType: "chime" } }, staffCall: { baseline: b.staffCall, patch: { soundType: "bell" } } });
  check("rollback refuses to overwrite a newer kitchen write and says so", out.status === "partial" && out.stores.kitchen.state === "saved_unresolved" && stored(kKey(A)).volume === 0.11, out.stores?.kitchen);
  check("…and the unresolved on-disk sound clash is disclosed", out.soundConflictOnDisk === true);

  // isolation: assistance and other keys untouched by any commit
  seed(); b = bases(); before = dump();
  C(A, { settings: { baseline: b.settings, patch: { description: "D" } }, kitchen: { baseline: b.kitchen, patch: { volume: 0.5 } }, staffCall: { baseline: b.staffCall, patch: { volume: 0.5 } } });
  check("Customer Assistance services, menu and orders are never written by Save", ls.m.get(aKey(A)) === OTHER[aKey(A)] && ls.m.get(`pro_order_orders:${A}`) === OTHER[`pro_order_orders:${A}`]);
}

/* ══ SS5 ═══════════════════════════════════════════════════════════════════ */
section("SS5 image references: release only provably unreferenced session uploads");
if (!SV || !has(SV, "releasableAssetRefs")) {
  check("settingsSave exports releasableAssetRefs", false);
} else {
  const R = SV.releasableAssetRefs;
  const created = ["asset:logo_1", "asset:logo_2", "asset:cover_1", "asset:cover_2"];
  let out = R(created, ["asset:logo_2", "asset:cover_1"]);
  check("committed logo and cover refs are never released", !out.includes("asset:logo_2") && !out.includes("asset:cover_1"));
  check("replaced session uploads are released", out.includes("asset:logo_1") && out.includes("asset:cover_2"));
  out = R(created, ["asset:logo_2", "asset:cover_1", "asset:cover_2"]);
  check("a ref still held by a draft (failed save) is kept", !out.includes("asset:cover_2"));
  out = R(["https://cdn.test/a.png", "", null, "asset:logo_9"], []);
  check("only asset refs are ever candidates (hosted URLs never)", JSON.stringify(out) === JSON.stringify(["asset:logo_9"]));
  out = R(created, null);
  check("an unknown committed state (null) releases nothing", Array.isArray(out) && out.length === 0);
}

/* ══ SS6 ═══════════════════════════════════════════════════════════════════ */
section("SS6 validation and error-section focus");
if (!SV || !has(SV, "validateSettingsDraft")) {
  check("settingsSave exports validateSettingsDraft", false);
} else {
  const V = SV.validateSettingsDraft;
  const ok = fullSettings({ workingHours: undefined });
  const baseOk = { ...ok };
  let v = V({ ...ok }, baseOk);
  check("a valid draft has no blocking errors", v.errors.length === 0, v.errors);
  for (const [field, bad] of [["contactPhone", "call me"], ["contactPhone", "12"], ["contactPhone", "+962 6 555 0100 +1"], ["contactEmail", "not-an-email"], ["contactEmail", "a@b"], ["logoUrl", "javascript:alert(1)"], ["coverImageUrl", "ftp://x.test/c.jpg"], ["coverImageUrl", "cover.jpg"]]) {
    v = V({ ...ok, [field]: bad }, baseOk);
    check(`an edited invalid ${field} ("${bad}") blocks Save`, v.errors.some((e) => e.field === field), v.errors);
  }
  for (const [field, good] of [["contactPhone", "+962 79 000 0000"], ["contactPhone", "(06) 555-0100"], ["contactPhone", "٠٧٩٠٠٠٠٠٠٠"], ["contactEmail", "owner@mail.fixture.jo"], ["logoUrl", "https://cdn.fixture.test/logo.png"], ["logoUrl", "asset:logo_abc"], ["coverImageUrl", ""], ["contactAddress", "شارع الرينبو، عمّان"], ["description", "https://not-a-url-field.test"]]) {
    v = V({ ...ok, [field]: good }, baseOk);
    check(`${field} "${good}" is accepted`, !v.errors.some((e) => e.field === field), v.errors);
  }
  const legacy = { ...ok, contactPhone: "ask at bar", contactEmail: "nope" };
  v = V({ ...legacy, name: "Renamed" }, legacy);
  check("unchanged legacy invalid contact values do not block an unrelated save", v.errors.length === 0, v.errors);
  check("…but are flagged for correction", v.warnings.some((w) => w.field === "contactPhone") && v.warnings.some((w) => w.field === "contactEmail"));
  v = V({ ...legacy, contactEmail: "still nope" }, legacy);
  check("editing a legacy invalid value to another invalid value blocks", v.errors.some((e) => e.field === "contactEmail"));
  v = V({ ...ok, googleReviewUrl: "https://evil.test/review" }, { ...ok, googleReviewUrl: "https://evil.test/review" });
  check("the Google review rule still blocks even when unchanged (not weakened)", v.errors.some((e) => e.field === "googleReviewUrl"));
  v = V({ ...ok, googleReviewUrl: "https://g.page/r/fixture/review" }, ok);
  check("a valid Google review link passes", !v.errors.some((e) => e.field === "googleReviewUrl"));
  v = V({ ...ok, languagesEnabled: { en: false, ar: false } }, ok);
  check("both languages disabled still blocks", v.errors.some((e) => e.field === "languages"));
  v = V(ok, ok, { hexText: { primaryColor: "#zz", accentColor: null } });
  check("an invalid HEX draft still blocks", v.errors.some((e) => e.field === "primaryColor"));
  v = V(ok, ok, { hexText: { primaryColor: "F24", accentColor: null } });
  check("a 3-digit HEX is still valid", !v.errors.some((e) => e.field === "primaryColor"));
  v = V(ok, ok, { alerts: { kitchen: kitchenRec(), staffCall: staffRec({ soundType: "bell" }) } });
  check("a duplicate alert sound still blocks", v.errors.some((e) => e.section === "alerts"));
  // section mapping
  const S = SV.sectionForField;
  check("field → section mapping", S("contactEmail") === "profile" && S("coverImageUrl") === "profile" && S("primaryColor") === "branding" && S("languages") === "experience" && S("workingHours") === "operations" && S("alert-sound-staffCall") === "alerts");
  check("six sections in the approved order", JSON.stringify(SV.SETTINGS_SECTIONS.map((x) => x.id)) === JSON.stringify(["profile", "branding", "operations", "experience", "assistance", "alerts"]));
  check("errors are ordered by section so the first is the one to open", (() => { const vv = V({ ...ok, contactEmail: "bad", languagesEnabled: { en: false, ar: false } }, ok, { hexText: { primaryColor: "#zz" } }); return vv.errors[0].section === "profile"; })());
}

/* ══ SS7 ═══════════════════════════════════════════════════════════════════ */
section("SS7 permissions and assistance independence");
{
  const role = (r) => ({ role: r, restaurantSlug: A });
  check("Admin may manage settings", P.can(role("admin"), P.PERMISSIONS.SETTINGS_MANAGE) === true);
  check("Cashier may not", P.can(role("cashier"), P.PERMISSIONS.SETTINGS_MANAGE) === false);
  check("Kitchen may not", P.can(role("kitchen"), P.PERMISSIONS.SETTINGS_MANAGE) === false);
  check("no session may not", P.can(null, P.PERMISSIONS.SETTINGS_MANAGE) === false);
  if (SV && has(SV, "settingsPatch")) {
    const b0 = fullSettings({ workingHours: undefined });
    const d0 = { ...b0, contactPhone: "+962 6 000 1111", updatedAt: "x" };
    const p = SV.settingsPatch(d0, b0);
    check("the settings patch carries only edited keys (updatedAt ignored)", JSON.stringify(Object.keys(p)) === JSON.stringify(["contactPhone"]), p);
    check("an untouched draft produces an empty patch", Object.keys(SV.settingsPatch({ ...b0 }, b0)).length === 0);
  } else check("settingsSave exports settingsPatch", false);
}

/* ══ SS8 — Phase 130.2 ═════════════════════════════════════════════════════ */
section("SS8 Phase 130.2 operations, experience and Zaatar");
{
  const SCH = await mod("src/lib/settingsSchedule.js").catch(() => null);
  const TZ = await mod("src/lib/timeZones.js").catch(() => null);
  const ZA = await mod("src/lib/zaatarAvailability.js").catch(() => null);
  const CV = await mod("src/lib/categoryVisibility.js");
  const AO = await mod("src/lib/acceptingOrders.js");
  const PM = await mod("src/data/paymentMethods.js");
  const RM = await mod("src/lib/receiptModel.js");
  check("the Phase 130.2 modules load", !!(SCH && TZ && ZA && SV));

  /* ── Zaatar availability: one boolean, default true, only false disables ── */
  if (ZA) {
    const R = ZA.resolveZaatarEnabled;
    check("default is true", ZA.DEFAULT_ZAATAR_ENABLED === true && R(undefined) === true);
    check("only boolean false disables", R(false) === false && [true, null, 0, "", "false", "no", 1, {}, []].every((v) => R(v) === true));
  }
  reset();
  check("an absent record resolves Zaatar shown, and the read writes nothing", SD.getSettings(A).zaatarEnabled === true && ls.writes === 0 && !ls.getItem(sKey(A)));
  reset({ [sKey(A)]: fullSettings() });
  check("a record written before 130.2 resolves Zaatar shown without migration", SD.getSettings(A).zaatarEnabled === true && ls.writes === 0 && !("zaatarEnabled" in stored(sKey(A))));
  reset({ [sKey(A)]: fullSettings({ zaatarEnabled: "false" }) });
  check("a malformed stored value resolves to the default", SD.getSettings(A).zaatarEnabled === true);
  reset({ [sKey(A)]: fullSettings({ zaatarEnabled: false }) });
  check("a stored false reads as hidden", SD.getSettings(A).zaatarEnabled === false);
  check("zaatarEnabled is patchable and maps to Customer Experience", SD.SETTINGS_PATCHABLE_FIELDS.includes("zaatarEnabled") && SV.sectionForField("zaatarEnabled") === "experience");
  {
    reset({ [sKey(A)]: fullSettings() });
    const base = SD.getSettings(A);
    const patch = SV.settingsPatch({ ...base, zaatarEnabled: false }, base);
    check("toggling Zaatar off produces exactly that patch", JSON.stringify(patch) === JSON.stringify({ zaatarEnabled: false }), patch);
    const before = dump();
    const r = SD.saveSettingsPatch(A, patch, { baseline: base });
    const rec = stored(sKey(A));
    check("the save writes false and keeps unknown fields", r.ok && rec.zaatarEnabled === false && rec.futureField?.keep === 1);
    check("only the settings key changed, one change event", JSON.stringify(changedKeys(before)) === JSON.stringify([sKey(A)]) && events.length === 1, { keys: changedKeys(before), events });
    const back = SD.getSettings(A);
    const r2 = SD.saveSettingsPatch(A, SV.settingsPatch({ ...back, zaatarEnabled: true }, back), { baseline: back });
    check("re-enabling writes true", r2.ok && stored(sKey(A)).zaatarEnabled === true);
  }
  {
    reset({ [sKey(A)]: fullSettings() });
    const base = SD.getSettings(A);
    const r = SD.saveSettingsPatch(A, SV.settingsPatch({ ...base, contactPhone: "+962 6 000 2222" }, base), { baseline: base });
    check("an unrelated save never seeds zaatarEnabled", r.ok && !("zaatarEnabled" in stored(sKey(A))));
  }
  {
    reset({ [sKey(A)]: fullSettings() });
    const base = SD.getSettings(A);
    ls.m.set(sKey(A), JSON.stringify(fullSettings({ zaatarEnabled: false })));   // another tab hid it
    const before = dump();
    const r = SD.saveSettingsPatch(A, { zaatarEnabled: true }, { baseline: base });
    check("a stale conflicting Zaatar edit is refused and writes nothing", r.ok === false && changedKeys(before).length === 0, r);
  }

  /* ── time zone: runtime acceptance, catalogue, search ── */
  check("isUsableTimeZone agrees with the runtime clock", CV.isUsableTimeZone("Asia/Amman") && CV.isUsableTimeZone("UTC") && !CV.isUsableTimeZone("Mars/Olympus") && !CV.isUsableTimeZone("") && !CV.isUsableTimeZone(null));
  check("every usable zone is one resolveTimeZone keeps", ["Asia/Amman", "UTC", "America/New_York", "Asia/Calcutta"].every((z) => CV.resolveTimeZone(z) === z));
  {
    const V = SV.validateSettingsDraft;
    const ok = fullSettings();
    let v = V({ ...ok, timeZone: "Mars/Olympus" }, ok);
    check("an edited invalid time zone blocks Save in Operations", v.errors.some((e) => e.field === "timeZone" && e.code === "invalid_timezone" && e.section === "operations" && e.focusId === "st-timezone"), v.errors);
    const legacy = fullSettings({ timeZone: "Mars/Olympus" });
    v = V({ ...legacy, contactPhone: "+962 6 000 3333" }, legacy);
    check("an untouched legacy invalid zone only warns", !v.errors.some((e) => e.field === "timeZone") && v.warnings.some((e) => e.field === "timeZone"));
    reset({ [sKey(A)]: legacy });
    const base = SD.getSettings(A);
    const r = SD.saveSettingsPatch(A, SV.settingsPatch({ ...base, contactPhone: "+962 6 000 3333" }, base), { baseline: base });
    check("an unrelated save keeps the legacy zone string byte-for-byte", r.ok && stored(sKey(A)).timeZone === "Mars/Olympus");
    check("language focus target is the first language switch", SV.FIELD_IDS?.languages === "st-lang-en" || V({ ...ok, languagesEnabled: { en: false, ar: false } }, ok).errors.some((e) => e.focusId === "st-lang-en"));
  }
  if (TZ) {
    const cat = TZ.timeZoneCatalogue("Asia/Amman");
    check("the catalogue enumerates the runtime and starts with the restaurant's zone", cat.enumerated && cat.ids[0] === "Asia/Amman" && cat.ids.includes("UTC") && cat.ids.length > 100);
    check("a valid alias that the runtime does not enumerate is kept", TZ.timeZoneCatalogue("Asia/Calcutta").ids.includes("Asia/Calcutta"));
    check("an invalid current value is not offered", !TZ.timeZoneCatalogue("Mars/Olympus").ids.includes("Mars/Olympus"));
    const fake = { DateTimeFormat: Intl.DateTimeFormat };   // no supportedValuesOf
    const fb = TZ.timeZoneCatalogue("Europe/Paris", fake);
    check("without enumeration a tested fallback list is used", fb.enumerated === false && fb.ids.includes("Asia/Amman") && fb.ids.includes("UTC") && fb.ids.includes("Europe/Paris") && fb.ids.every((z) => CV.isUsableTimeZone(z)));
    check("every fallback id is a real zone", TZ.FALLBACK_ZONE_IDS.every((z) => CV.isUsableTimeZone(z)));
    const now = new Date("2026-07-01T12:00:00Z");
    const entries = TZ.buildZoneEntries(cat.ids, { languages: ["en", "ar"], now });
    const top = (q) => TZ.searchZones(entries, q)[0]?.id;
    check("search: city", top("amman") === "Asia/Amman");
    check("search: full id", top("Asia/Amman") === "Asia/Amman");
    check("search: two words across city and region", top("new york") === "America/New_York");
    check("search: no match is empty", TZ.searchZones(entries, "zzzz").length === 0);
    /* Phase 130.2a — a zero offset is spelled by ICU, not by the app: ICU 77
       says "GMT" for London in January, ICU 78.3 (Node 24) says "GMT+0". Both
       mean UTC+00:00, so the winter case accepts any zero-offset spelling —
       and nothing else: "GMT+1", "GMT-0:30" and "" still fail. The non-zero
       checks stay exact, and winter must still differ from summer, so a DST
       regression cannot hide behind the looser spelling. */
    const isZeroOffset = (s) => /^(?:GMT|UTC)(?:[+-]0{1,2}(?::?00)?)?$/.test(s);
    const londonWinter = TZ.zoneOffsetLabel("Europe/London", new Date("2026-01-15T12:00:00Z"));
    const londonSummer = TZ.zoneOffsetLabel("Europe/London", now);
    check("zero-offset matcher accepts only zero spellings", ["GMT", "UTC", "GMT+0", "GMT-0", "GMT+00", "GMT+0:00", "GMT+00:00", "UTC+0"].every(isZeroOffset) && !["GMT+1", "GMT-1", "GMT+0:30", "GMT+10", "GMT+05:00", "", "EST"].some(isZeroOffset));
    check("offset is computed for the given day", TZ.zoneOffsetLabel("Asia/Amman", now) === "GMT+3" && londonSummer === "GMT+1" && isZeroOffset(londonWinter) && londonWinter !== londonSummer);
    check("zone parts", JSON.stringify(TZ.zoneParts("America/Argentina/Buenos_Aires")) === JSON.stringify({ city: "Buenos Aires", region: "America / Argentina" }) && TZ.zoneParts("UTC").region === "");
  }

  /* ── schedule rows ── */
  if (SCH) {
    const D = (openTime, closeTime, isClosed = false) => SCH.describeDay({ isClosed, openTime, closeTime });
    check("canonical keys keep every minute", SCH.canonicalTimeKey("00:00") === "00:00" && SCH.canonicalTimeKey("23:59") === "23:59" && SCH.canonicalTimeKey("9:17") === "09:17" && SCH.canonicalTimeKey("24:00") === null && SCH.canonicalTimeKey("") === null);
    check("equal times are 24 hours, never closed", D("00:00", "00:00").state === "allDay" && D("09:17", "09:17").state === "allDay" && D("9:17", "09:17").state === "allDay");
    check("closing earlier is next day", D("18:00", "02:00").state === "overnight" && D("23:59", "00:00").state === "overnight");
    check("an ordinary window", D("09:17", "23:59").state === "hours");
    const bad = D("", "17:00");
    check("a missing time is invalid, not midnight", bad.state === "invalid" && bad.openValid === false && bad.closeValid === true && bad.openKey === null);
    check("a closed day keeps its times dormant", D("09:00", "17:00", true).state === "closed" && D("09:00", "17:00", true).openKey === "09:00");
    const week = (over = {}) => {
      const base = { isClosed: false, openTime: "09:00", closeTime: "17:00" };
      return Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((k) => [k, { ...base, ...(over[k] || {}) }]));
    };
    let h = week({ mon: { openTime: "18:00", closeTime: "02:00" }, fri: { isClosed: true, openTime: "11:11", closeTime: "12:12" }, sat: { openTime: "10:00", closeTime: "22:00", note: "keep" } });
    let p = SCH.planCopyHours(h, "mon");
    check("copy targets only other open days", p.ok && JSON.stringify(p.targets) === JSON.stringify(["sun", "tue", "wed", "thu", "sat"]) && JSON.stringify(p.skippedClosed) === JSON.stringify(["fri"]));
    check("copy moves only the two times", p.next.sat.openTime === "18:00" && p.next.sat.closeTime === "02:00" && p.next.sat.note === "keep" && p.next.sat.isClosed === false);
    check("closed days and the source are untouched", p.next.fri === h.fri && p.next.mon === h.mon && h.sat.openTime === "10:00");
    h = week();
    p = SCH.planCopyHours(h, "mon");
    check("a no-op copy returns the same object", p.ok && p.next === h && p.changed.length === 0);
    check("a closed or invalid source is refused", !SCH.planCopyHours(week({ mon: { isClosed: true } }), "mon").ok && !SCH.planCopyHours(week({ mon: { openTime: "" } }), "mon").ok && !SCH.planCopyHours(h, "xyz").ok);
    check("Monday is suggested when it qualifies", SCH.suggestedCopySource(h) === "mon" && SCH.suggestedCopySource(week({ mon: { isClosed: true } })) === "sun");
    check("copy preserves the exact strings (09:17 stays 09:17)", SCH.planCopyHours(week({ mon: { openTime: "09:17", closeTime: "09:17" } }), "mon").next.tue.openTime === "09:17");
  }

  /* ── the schedule engine the rows describe ── */
  {
    const hrs = { sun: { isClosed: false, openTime: "18:00", closeTime: "02:00" }, mon: { isClosed: true, openTime: "18:00", closeTime: "02:00" } };
    // Monday 01:00 in Amman = Sunday 22:00 UTC
    const tail = AO.getWorkingHoursState(hrs, { timeZone: "Asia/Amman", now: new Date("2026-12-27T22:00:00Z") });
    check("Sunday's overnight shift still covers Monday 01:00 though Monday is closed", tail.open === true, tail);
    const utc = AO.getWorkingHoursState(hrs, { timeZone: "UTC", now: new Date("2026-12-27T22:00:00Z") });
    check("the same instant in UTC is Sunday 22:00, inside the evening half", utc.open === true && utc.today === "sun");
    const allDay = AO.getWorkingHoursState({ tue: { isClosed: false, openTime: "09:17", closeTime: "09:17" } }, { timeZone: "Asia/Amman", now: new Date("2026-12-29T03:00:00Z") });
    check("equal times evaluate open all day", allDay.open === true);
    const dst = AO.getWorkingHoursState({ sun: { isClosed: false, openTime: "09:00", closeTime: "17:00" } }, { timeZone: "Europe/London", now: new Date("2026-03-29T08:30:00Z") });
    check("a DST day uses local wall-clock time (09:30 BST is open)", dst.open === true);
  }

  /* ── payments, receipt, languages ── */
  {
    const ids = (flags) => PM.getSelectablePaymentMethods({ paymentMethodsEnabled: flags }).map((m) => m.id).join(",");
    check("both on", ids({ cash_at_table: true, card_at_table: true }) === "cash_at_table,card_at_table");
    check("cash only / card only", ids({ cash_at_table: true, card_at_table: false }) === "cash_at_table" && ids({ cash_at_table: false, card_at_table: true }) === "card_at_table");
    check("none selectable", ids({ cash_at_table: false, card_at_table: false }) === "");
    check("a legacy online flag never makes online selectable", !ids({ online_payment: true }).includes("online_payment"));
    check("absent flags keep checkout", ids(undefined) === "cash_at_table,card_at_table");
    check("receipt language resolver unchanged", RM.resolveReceiptLanguage("ar") === "ar" && RM.resolveReceiptLanguage("bilingual") === "bilingual" && RM.resolveReceiptLanguage("both") === "en" && RM.resolveReceiptLanguage(undefined) === "en");
    const V = SV.validateSettingsDraft;
    const ok = fullSettings();
    check("no_language still blocks an edited both-off draft", V({ ...ok, languagesEnabled: { en: false, ar: false } }, ok).errors.some((e) => e.code === "no_language"));
    reset({ [sKey(A)]: fullSettings({ languagesEnabled: { en: false, ar: false } }) });
    const legacy = SD.getSettings(A);
    const r = SD.saveSettingsPatch(A, SV.settingsPatch({ ...legacy, languagesEnabled: { en: true, ar: false } }, legacy), { baseline: legacy });
    check("a legacy both-off record can be repaired", r.ok && stored(sKey(A)).languagesEnabled.en === true);
  }
}

console.log(`\nRestaurant settings: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
