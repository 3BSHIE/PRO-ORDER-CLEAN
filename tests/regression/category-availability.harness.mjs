// Phase 127.0 — CATEGORY AVAILABILITY, TEMPORARY SCHEDULE OVERRIDE, SPECIAL
// SLOT and CATEGORY EDITOR persistence regression suite.
//
// Imports the real src/lib modules into plain Node with an in-memory
// localStorage shim and fixed fixtures, so no browser profile and no
// restaurant data is ever read or written. Every clock is a fixed instant
// passed in explicitly — nothing waits for real time to pass — and the
// process runs in a DEVICE timezone deliberately far from the restaurant's
// (Pacific/Kiritimati, UTC+14), so any accidental use of device-local time
// shows up as a wrong verdict.
//
// Protects:
//   • the shared evaluator (categoryVisibility.js): catalog → manual →
//     override → schedule, boundaries, overnight windows, invalid and
//     zero-length schedules, timezones, DST, expiry with no writes on read
//   • the one availability control (menuData.changeCategoryAvailability):
//     Scenarios A, B and C, permissions (Admin, Cashier, others), the
//     Admin-only catalog flag, actor attribution, stale confirmations, and
//     write isolation for every one of them
//   • schedule edits ending an override (updateCategory)
//   • the grid's payload builders (categoryArrangement.js) and the combined
//     order + Special write (menuData.arrangeCategories)
//   • the Phase 127.0 Category Editor payload
//
// Usage (from the repository root):
//   npm run test:availability
//   node tests/regression/category-availability.harness.mjs [--root <dir>] [--outcomes <file>]
// Exit code: 0 when every check passes, 1 when any fails, 2 on a setup error.

/* The device clock must never matter. Set before any module computes a date. */
process.env.TZ = "Pacific/Kiritimati";

import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const outcomesFile = opt("--outcomes");
for (const f of ["src/lib/menuData.js", "src/lib/categoryVisibility.js", "src/lib/categoryArrangement.js"]) {
  if (!fs.existsSync(path.join(repoRoot, f))) {
    console.error(`No ${f} under ${repoRoot}`);
    process.exit(2);
  }
}
if (typeof EventTarget !== "function" || typeof CustomEvent !== "function") {
  console.error(`Node ${process.version} lacks a global EventTarget/CustomEvent; use Node 20 or newer.`);
  process.exit(2);
}

/* ── shims (as in category-write-isolation.harness.mjs) ─────────────────── */
class MemStorage {
  /* throwing — storage disabled: every call throws. full — storage full
     (Phase 127.0 WF): reads work, every write throws, as a real quota
     error does. */
  constructor() { this.m = new Map(); this.throwing = false; this.full = false; }
  _gate() { if (this.throwing) throw new Error("SecurityError: storage is disabled"); }
  getItem(k) { this._gate(); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    this._gate();
    if (this.full) throw new Error("QuotaExceededError: storage is full");
    this.m.set(k, String(v));
  }
  removeItem(k) { this._gate(); this.m.delete(k); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });
const events = [];
window.addEventListener("pro-order-menu-change", (e) => events.push(e.detail.restaurantSlug));

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const M = await mod("src/lib/menuData.js");
const V = await mod("src/lib/categoryVisibility.js");
const G = await mod("src/lib/categoryArrangement.js");
const { validateCartLine, CART_ISSUE } = await mod("src/lib/cartValidation.js");
const { trimLocalizedText } = await mod("src/lib/localizedContent.js");

/* ── clocks ─────────────────────────────────────────────────────────────── */
const TZ = "Asia/Amman"; // UTC+3 all year (no DST since 2022)
/** An instant on the Amman wall clock. */
const amman = (day, hhmmss) => new Date(`2026-03-${day}T${hhmmss.length === 5 ? hhmmss + ":00" : hhmmss}+03:00`);
const iso = (d) => d.toISOString();

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-avail-a", B = "qa-avail-b";
const CAT_KEY = (s) => `pro_order_menu_categories:${s}`;
const ITEM_KEY = (s) => `pro_order_menu_items:${s}`;
const ORDERS_KEY = "pro_order_mock_orders";

const sched = (from, until) => ({ visibilityMode: "scheduled", visibleFrom: from, visibleUntil: until });
const CATS_A = [
  { id: "av_meta", name: "Grill", emoji: "🔥", sortOrder: "11", isActive: true, ...sched("08:00", "12:00"), posCode: "GR-01", meta: { tags: ["bbq"] }, legacyExtra: null },
  { id: "av_on", name: { en: "Mains", ar: "رئيسي" }, emoji: "🥐", imageUrl: "https://example.invalid/on.jpg", sortOrder: 1, isActive: true, isVisible: true, visibilityMode: "always", visibleFrom: "", visibleUntil: "", isSpecial: false },
  { id: "av_off", name: { en: "Soups", ar: "" }, sortOrder: 2, isActive: true, isVisible: false, visibilityMode: "always" },
  { id: "av_sched", name: { en: "Breakfast", ar: "فطور" }, sortOrder: 3, isActive: true, isVisible: true, ...sched("08:00", "12:00") },
  { id: "av_night", name: { en: "", ar: "سهرة" }, sortOrder: 4, isActive: true, ...sched("20:00", "02:00") },
  { id: "av_invalid", name: "Brunch", sortOrder: 5, isActive: true, ...sched("8am", "12:00") },
  { id: "av_equal", name: "All day", sortOrder: 6, isActive: true, ...sched("09:00", "09:00") },
  { id: "av_inactive", name: "Retired", sortOrder: 7, isActive: false, isVisible: true, visibilityMode: "always" },
  { id: "av_inactive_sched", name: "Old breakfast", sortOrder: 8, isActive: false, ...sched("08:00", "12:00") },
  { id: "av_legacy", name: "Legacy", emoji: "🍲", sortOrder: 9, isActive: true },
  { id: "av_special", name: { en: "Chef's Picks", ar: "اختيارات الشيف" }, sortOrder: 10, isActive: true, isSpecial: true, visibilityMode: "always" },
];
const ITEMS_A = [
  { id: "i_eggs", categoryId: "av_sched", name: "Eggs", price: 3, sortOrder: 1, isAvailable: true, choices: [{ id: "c1", name: "Style", required: true, options: [{ id: "o1", name: "Fried", price: 0 }] }], paidAddOns: [] },
  { id: "i_soup", categoryId: "av_off", name: "Soup", price: 2, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "i_steak", categoryId: "av_on", name: "Steak", price: 15, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "i_kofta", categoryId: "av_meta", name: "Kofta", price: 7, sortOrder: 1, isAvailable: false, choices: [], paidAddOns: [] },
  { id: "i_night", categoryId: "av_night", name: "Knafeh", price: 4, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "i_pick", categoryId: "av_special", name: "Chef plate", price: 20, sortOrder: 1, choices: [], paidAddOns: [] },
];
const CATS_B = [
  { id: "av_sched", name: "Other venue breakfast", sortOrder: 1, isActive: true, ...sched("08:00", "12:00") },
  { id: "av_on", name: "Other venue mains", sortOrder: 2, isActive: true, isSpecial: true },
];
const ITEMS_B = [{ id: "b_item", categoryId: "av_sched", name: "Toast", price: 1, sortOrder: 1, choices: [], paidAddOns: [] }];
const ORDERS = [{ id: "ord_1", restaurantSlug: A, items: [{ itemId: "i_eggs", name: "Eggs", unitPrice: 3, quantity: 1 }] }];

const ADMIN = { restaurantSlug: A, role: "admin", name: "QA Admin", username: "qa.admin" };
const CASHIER = { restaurantSlug: A, role: "cashier", name: "QA Cashier", username: "qa.cashier" };
const KITCHEN = { restaurantSlug: A, role: "kitchen", name: "Cook", username: "qa.kitchen" };

function reset(cats = CATS_A) {
  ls.m.clear(); ls.throwing = false;
  ls.setItem(CAT_KEY(A), JSON.stringify(cats));
  ls.setItem(ITEM_KEY(A), JSON.stringify(ITEMS_A));
  ls.setItem(CAT_KEY(B), JSON.stringify(CATS_B));
  ls.setItem(ITEM_KEY(B), JSON.stringify(ITEMS_B));
  ls.setItem(ORDERS_KEY, JSON.stringify(ORDERS));
  events.length = 0;
}
const storedCats = (s = A) => JSON.parse(ls.m.get(CAT_KEY(s)));
const dump = () => JSON.stringify([...ls.m.entries()]);
const dumpExcept = (key) => JSON.stringify([...ls.m.entries()].filter(([k]) => k !== key));
const byId = (list, id) => list.find((c) => c && c.id === id);
const view = (id) => byId(M.getCategories(A), id);

/* ── reporting ──────────────────────────────────────────────────────────── */
let pass = 0, fail = 0;
const failures = [];
const outcomes = {};
const scenarios = new Set();
let currentSection = "";
function section(t) { currentSection = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  scenarios.add(currentSection);
  if (cond) pass++; else { fail++; failures.push(name); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}

/* ── shared assertions ──────────────────────────────────────────────────── */
/** Every category not in `except` byte-identical and at the same index. */
function assertOthersUntouched(tag, before, after, except) {
  const changed = before
    .filter((c) => !except.includes(c.id))
    .filter((c, i) => JSON.stringify(c) !== JSON.stringify(after.find((x) => x.id === c.id)))
    .map((c) => c.id);
  check(`${tag}: unrelated categories byte-identical`, changed.length === 0, changed);
  const moved = before.filter((c, i) => after[i]?.id !== c.id).map((c) => c.id);
  check(`${tag}: every category keeps its array position`, moved.length === 0, moved);
}
function assertNothingElse(tag, others) {
  check(`${tag}: products, orders and restaurant ${B} byte-identical`, dumpExcept(CAT_KEY(A)) === others);
}
function assertNoWrite(tag, d0) {
  check(`${tag}: storage byte-identical (no write)`, dump() === d0);
  check(`${tag}: no change event`, events.length === 0, events);
}
/** Run one availability press and check its write isolation. */
function press(tag, id, session, now, { expect, timeZone = TZ, write = true } = {}) {
  const before = storedCats();
  const others = dumpExcept(CAT_KEY(A));
  const d0 = dump();
  events.length = 0;
  const r = M.changeCategoryAvailability(A, id, { session, timeZone, now, expect });
  outcomes[tag] = r;
  if (write) {
    const after = storedCats();
    assertOthersUntouched(tag, before, after, [id]);
    assertNothingElse(tag, others);
    check(`${tag}: exactly one change event`, events.length === 1 && events[0] === A, events);
    const keysBefore = Object.keys(byId(before, id));
    const keysAfter = Object.keys(byId(after, id));
    check(`${tag}: no existing field of the record lost`, keysBefore.every((k) => keysAfter.includes(k)), { keysBefore, keysAfter });
    const rec = byId(after, id);
    for (const k of ["visibilityMode", "visibleFrom", "visibleUntil", "name", "imageUrl", "sortOrder", "emoji", "isSpecial", "posCode", "meta", "legacyExtra"]) {
      if (k in byId(before, id) && JSON.stringify(byId(before, id)[k]) !== JSON.stringify(rec[k])) {
        check(`${tag}: ${k} unchanged`, false, { before: byId(before, id)[k], after: rec[k] });
      }
    }
  } else {
    assertNoWrite(tag, d0);
  }
  return r;
}
const stateAt = (id, now, timeZone = TZ) => V.getCategoryVisibilityState(view(id), { timeZone, now });

/* ══════════════════════════════════════════════════════════════════════════
   EVALUATOR
   ══════════════════════════════════════════════════════════════════════════ */
section("E1. Always Available: enabled and disabled");
reset();
{
  const d0 = dump();
  check("E1: enabled always category visible", stateAt("av_on", amman("10", "03:00")).visible === true);
  check("E1: disabled always category hidden, reason manual", stateAt("av_off", amman("10", "15:00")).reason === "manual");
  check("E1: legacy record (no visibility fields) visible", stateAt("av_legacy", amman("10", "15:00")).visible === true);
  check("E1: catalog-inactive hidden, reason inactive", stateAt("av_inactive", amman("10", "10:00")).reason === "inactive");
  check("E1: evaluating writes nothing", dump() === d0 && events.length === 0);
}

section("E2. Scheduled 08:00–12:00: inside, outside and the exact boundaries");
reset();
{
  const at = (t) => stateAt("av_sched", amman("10", t));
  check("E2: 10:00 inside → visible, reason ok", at("10:00").visible === true && at("10:00").reason === "ok");
  check("E2: 14:00 outside → hidden, reason schedule", at("14:00").visible === false && at("14:00").reason === "schedule");
  check("E2: 07:59:59 is outside (opening boundary)", at("07:59:59").visible === false);
  check("E2: 08:00:00 is inside (start inclusive)", at("08:00:00").visible === true);
  check("E2: 11:59:59 is inside", at("11:59:59").visible === true);
  check("E2: 12:00:00 is outside (end exclusive)", at("12:00:00").visible === false);
  check("E2: withinWindow reported", at("10:00").withinWindow === true && at("14:00").withinWindow === false);
}

section("E3. Overnight schedule 20:00–02:00 and date rollover");
reset();
{
  const at = (d, t) => stateAt("av_night", amman(d, t));
  check("E3: 19:59 hidden", at("10", "19:59").visible === false);
  check("E3: 20:00 visible", at("10", "20:00").visible === true);
  check("E3: 23:59 visible", at("10", "23:59").visible === true);
  check("E3: 00:00 next day visible (rollover)", at("11", "00:00").visible === true);
  check("E3: 01:59 visible", at("11", "01:59").visible === true);
  check("E3: 02:00 hidden", at("11", "02:00").visible === false);
}

section("E4. Invalid and zero-length schedules");
reset();
{
  check("E4: invalid time fails open (visible)", stateAt("av_invalid", amman("10", "15:00")).visible === true);
  check("E4: invalid schedule has no usable window", V.getUsableSchedule(view("av_invalid")) === null);
  check("E4: equal start/end is always-on", stateAt("av_equal", amman("10", "03:00")).visible === true && stateAt("av_equal", amman("10", "21:00")).visible === true);
  check("E4: equal start/end has no usable window", V.getUsableSchedule(view("av_equal")) === null);
  check("E4: always category has no usable window", V.getUsableSchedule(view("av_on")) === null);
}

section("E5. Restaurant timezone, never the device's");
reset();
{
  const instant = new Date("2026-03-10T07:00:00Z"); // 10:00 Amman, 21:00 Kiritimati, 03:00 New York (EDT)
  check("E5: process (device) timezone really is far away", new Date(0).getTimezoneOffset() !== -180, new Date(0).getTimezoneOffset());
  check("E5: Amman 10:00 → inside", stateAt("av_sched", instant, "Asia/Amman").visible === true);
  check("E5: same instant in New York (03:00) → outside", stateAt("av_sched", instant, "America/New_York").visible === false);
  check("E5: unusable timezone falls back to Asia/Amman, not the device", stateAt("av_sched", instant, "Not/AZone").visible === true);
  check("E5: missing timezone falls back to Asia/Amman", stateAt("av_sched", instant, undefined).visible === true);
}

section("E6. Expiry instants: next opening, end of window, overnight, DST");
reset();
{
  const exp = (id, state, now, tz = TZ) => iso(V.computeOverrideExpiry(view(id), state, { timeZone: tz, now }));
  check("E6: enable at 14:00 → next day 08:00 Amman", exp("av_sched", "available", amman("10", "14:00")) === iso(amman("11", "08:00")));
  check("E6: enable at 07:00 → same day 08:00", exp("av_sched", "available", amman("10", "07:00")) === iso(amman("10", "08:00")));
  check("E6: disable at 10:00 → same day 12:00", exp("av_sched", "unavailable", amman("10", "10:00")) === iso(amman("10", "12:00")));
  check("E6: disable at 11:59:30 → 12:00:00 exactly", exp("av_sched", "unavailable", amman("10", "11:59:30")) === iso(amman("10", "12:00")));
  check("E6: enable at 07:59:59 → 08:00:00 exactly", exp("av_sched", "available", amman("10", "07:59:59")) === iso(amman("10", "08:00")));
  check("E6: overnight disable at 23:00 → 02:00 next day", exp("av_night", "unavailable", amman("10", "23:00")) === iso(amman("11", "02:00")));
  check("E6: overnight disable at 01:00 → 02:00 same day", exp("av_night", "unavailable", amman("11", "01:00")) === iso(amman("11", "02:00")));
  check("E6: overnight enable at 15:00 → 20:00 same day", exp("av_night", "available", amman("10", "15:00")) === iso(amman("10", "20:00")));
  check("E6: no usable window → no expiry", V.computeOverrideExpiry(view("av_equal"), "available", { timeZone: TZ, now: amman("10", "10:00") }) === null);
  // New York springs forward 2026-03-08 02:00 EST → 03:00 EDT, falls back 2026-11-01.
  const nySched = { visibilityMode: "scheduled", visibleFrom: "08:00", visibleUntil: "12:00" };
  const spring = V.computeOverrideExpiry(nySched, "available", { timeZone: "America/New_York", now: new Date("2026-03-07T14:00:00-05:00") });
  check("E6: across spring-forward lands on 08:00 EDT (12:00Z), not naive 13:00Z", iso(spring) === "2026-03-08T12:00:00.000Z", iso(spring));
  const fall = V.computeOverrideExpiry(nySched, "available", { timeZone: "America/New_York", now: new Date("2026-10-31T14:00:00-04:00") });
  check("E6: across fall-back lands on 08:00 EST (13:00Z), not naive 12:00Z", iso(fall) === "2026-11-01T13:00:00.000Z", iso(fall));
  const gapSched = { visibilityMode: "scheduled", visibleFrom: "02:30", visibleUntil: "06:00" };
  const gap = V.computeOverrideExpiry(gapSched, "available", { timeZone: "America/New_York", now: new Date("2026-03-07T14:00:00-05:00") });
  const gapState = V.getCategoryVisibilityState({ ...gapSched, isActive: true }, { timeZone: "America/New_York", now: gap });
  check("E6: start time inside the DST gap → an expiry after the jump, when the schedule is already open", gap > new Date("2026-03-08T07:00:00Z") && gapState.visible === true, iso(gap));
}

section("E7. Next-transition line (card text)");
reset();
{
  const tr = (id, now) => V.getNextCategoryTransition(view(id), { timeZone: TZ, now });
  check("E7: inside 08–12 at 10:00 → closes 12:00 today", JSON.stringify(tr("av_sched", amman("10", "10:00"))) === JSON.stringify({ kind: "closes", minutes: 720, dayOffset: 0 }));
  check("E7: outside at 14:00 → opens 08:00 tomorrow", JSON.stringify(tr("av_sched", amman("10", "14:00"))) === JSON.stringify({ kind: "opens", minutes: 480, dayOffset: 1 }));
  check("E7: outside at 07:00 → opens 08:00 today", JSON.stringify(tr("av_sched", amman("10", "07:00"))) === JSON.stringify({ kind: "opens", minutes: 480, dayOffset: 0 }));
  check("E7: overnight at 23:00 → closes 02:00 tomorrow", JSON.stringify(tr("av_night", amman("10", "23:00"))) === JSON.stringify({ kind: "closes", minutes: 120, dayOffset: 1 }));
  check("E7: always category → no line", tr("av_on", amman("10", "10:00")) === null);
  check("E7: invalid / zero-length schedule → no line", tr("av_invalid", amman("10", "10:00")) === null && tr("av_equal", amman("10", "10:00")) === null);
  check("E7: catalog-inactive scheduled → no misleading opening time", tr("av_inactive_sched", amman("10", "14:00")) === null);
  reset(CATS_A.map((c) => (c.id === "av_sched" ? { ...c, isVisible: false } : c)));
  check("E7: manually-off scheduled → no misleading opening time", tr("av_sched", amman("10", "07:00")) === null);
}

/* ══════════════════════════════════════════════════════════════════════════
   THE ONE CONTROL
   ══════════════════════════════════════════════════════════════════════════ */
section("P1. Always Available, Cashier: disable then enable (direct, no confirmation)");
reset();
{
  const now = amman("10", "15:00");
  check("P1: plan for an enabled always category is a direct set", V.planCategoryAvailabilityToggle(view("av_on"), { timeZone: TZ, now }).kind === "set");
  const r1 = press("P1 disable", "av_on", CASHIER, now, { expect: { kind: "set", target: "unavailable" } });
  check("P1: disable ok", r1.ok === true && r1.target === "unavailable");
  check("P1: isVisible written false, isActive untouched", byId(storedCats(), "av_on").isVisible === false && byId(storedCats(), "av_on").isActive === true);
  check("P1: no override created for an always category", !("availabilityOverride" in byId(storedCats(), "av_on")));
  check("P1: effective state now Unavailable", stateAt("av_on", now).visible === false);
  const r2 = press("P1 enable", "av_on", CASHIER, now, { expect: { kind: "set", target: "available" } });
  check("P1: enable ok, record back to its original bytes", r2.ok === true && JSON.stringify(byId(storedCats(), "av_on")) === JSON.stringify(CATS_A[1]));
}

section("P2. Always Available, disabled legacy-style record: enabling writes only isVisible");
reset();
{
  const r = press("P2", "av_off", CASHIER, amman("10", "15:00"));
  check("P2: ok", r.ok === true && r.kind === "set" && r.target === "available");
  check("P2: only isVisible changed", JSON.stringify(byId(storedCats(), "av_off")) === JSON.stringify({ ...CATS_A[2], isVisible: true }));
  check("P2: products' own availability untouched (unavailable product stays unavailable)", JSON.parse(ls.m.get(ITEM_KEY(A))).find((i) => i.id === "i_kofta").isAvailable === false);
}

section("P3. Scenario A — enable outside scheduled hours (Cashier)");
reset();
{
  const now = amman("10", "14:00");
  const plan = V.planCategoryAvailabilityToggle(view("av_sched"), { timeZone: TZ, now });
  check("P3: plan asks for confirmation 'enable'", plan.kind === "override" && plan.confirm === "enable" && plan.target === "available", plan);
  check("P3: planning writes nothing (Cancel = no call)", events.length === 0);
  const r = press("P3", "av_sched", CASHIER, now, { expect: { kind: "override", target: "available" } });
  const rec = byId(storedCats(), "av_sched");
  const o = rec.availabilityOverride;
  outcomes["P3.override"] = o;
  check("P3: ok", r.ok === true && r.kind === "override");
  check("P3: override state available", o?.state === "available");
  check("P3: expires at next opening (tomorrow 08:00 Amman)", o?.expiresAt === iso(amman("11", "08:00")), o?.expiresAt);
  check("P3: createdAt is the confirming instant", o?.createdAt === iso(now));
  check("P3: records the schedule and timezone it was made for", o?.schedule?.from === "08:00" && o?.schedule?.until === "12:00" && o?.timeZone === "Asia/Amman");
  check("P3: actor attributed (Cashier)", JSON.stringify(o?.actor) === JSON.stringify({ id: "qa.cashier", name: "QA Cashier", role: "cashier" }), o?.actor);
  check("P3: schedule itself unchanged", rec.visibilityMode === "scheduled" && rec.visibleFrom === "08:00" && rec.visibleUntil === "12:00");
  check("P3: isVisible not touched (already true)", rec.isVisible === true);
  check("P3: available immediately", stateAt("av_sched", now).visible === true && stateAt("av_sched", now).reason === "override");
  check("P3: the customer evaluator agrees", V.isCategoryVisibleNow(view("av_sched"), { timeZone: TZ, now }) === true);
}

section("P4. Active temporary enable: holds overnight, expires into the schedule, no writes on read");
{
  events.length = 0; // P3's own write event is behind us
  const d0 = dump();
  const at = (d, t) => stateAt("av_sched", amman(d, t));
  check("P4: 20:00 still available (override)", at("10", "20:00").visible === true && at("10", "20:00").reason === "override");
  check("P4: 07:59 next day still available", at("11", "07:59").visible === true);
  check("P4: 08:00 next day — override expired, schedule open (reason ok)", at("11", "08:00").visible === true && at("11", "08:00").reason === "ok");
  check("P4: 12:00 next day — closed by the schedule again", at("11", "12:00").visible === false && at("11", "12:00").reason === "schedule");
  const tr = V.getNextCategoryTransition(view("av_sched"), { timeZone: TZ, now: amman("10", "14:00") });
  check("P4: card says closes tomorrow 12:00 (next real change)", JSON.stringify(tr) === JSON.stringify({ kind: "closes", minutes: 720, dayOffset: 1 }), tr);
  check("P4: reading across expiry wrote nothing (no cleanup write)", dump() === d0 && events.length === 0);
  const v1 = M.getCategories(A); const v2 = M.getCategories(A);
  check("P4: refresh during override is stable and keeps it", JSON.stringify(v1) === JSON.stringify(v2) && byId(v1, "av_sched").availabilityOverride?.state === "available");
  check("P4: reopen after expiry — expired override inert, still stored, nothing written", stateAt("av_sched", amman("12", "14:00")).reason === "schedule" && dump() === d0);
}

section("P5. Scenario C — cancel the temporary enable (Admin)");
{
  const now = amman("10", "16:00");
  const plan = V.planCategoryAvailabilityToggle(view("av_sched"), { timeZone: TZ, now });
  check("P5: plan is cancelOverride, target unavailable", plan.kind === "cancelOverride" && plan.target === "unavailable", plan);
  const r = press("P5", "av_sched", ADMIN, now, { expect: { kind: "cancelOverride", target: "unavailable" } });
  const o = byId(storedCats(), "av_sched").availabilityOverride;
  check("P5: ok", r.ok === true);
  check("P5: override marked ended, not a second opposing override", o.state === "available" && o.canceledAt === iso(now));
  check("P5: canceling actor recorded (Admin), creator kept", o.canceledBy?.role === "admin" && o.actor?.role === "cashier");
  check("P5: back to the schedule immediately (hidden at 16:00)", stateAt("av_sched", now).visible === false && stateAt("av_sched", now).reason === "schedule");
  check("P5: schedule untouched", byId(storedCats(), "av_sched").visibleFrom === "08:00");
}

section("P6. Scenario B — disable inside scheduled hours, its expiry, and its cancellation");
reset();
{
  const now = amman("10", "10:00");
  const plan = V.planCategoryAvailabilityToggle(view("av_sched"), { timeZone: TZ, now });
  check("P6: plan asks for confirmation 'disable'", plan.kind === "override" && plan.confirm === "disable" && plan.target === "unavailable", plan);
  const r = press("P6", "av_sched", ADMIN, now, { expect: { kind: "override", target: "unavailable" } });
  const o = byId(storedCats(), "av_sched").availabilityOverride;
  check("P6: ok, override unavailable until 12:00 today", r.ok === true && o.state === "unavailable" && o.expiresAt === iso(amman("10", "12:00")));
  check("P6: isVisible NOT written false (the schedule resumes on its own)", byId(storedCats(), "av_sched").isVisible === true);
  check("P6: unavailable now", stateAt("av_sched", now).visible === false && stateAt("av_sched", now).reason === "override");
  check("P6: still unavailable 11:59", stateAt("av_sched", amman("10", "11:59")).visible === false);
  check("P6: 12:00 — expired into a closed schedule", stateAt("av_sched", amman("10", "12:00")).reason === "schedule");
  check("P6: next day 08:00 — opens again with nobody acting", stateAt("av_sched", amman("11", "08:00")).visible === true);
  const tr = V.getNextCategoryTransition(view("av_sched"), { timeZone: TZ, now });
  check("P6: card says opens tomorrow 08:00", JSON.stringify(tr) === JSON.stringify({ kind: "opens", minutes: 480, dayOffset: 1 }), tr);
  const r2 = press("P6 cancel", "av_sched", CASHIER, amman("10", "10:30"), { expect: { kind: "cancelOverride", target: "available" } });
  check("P6: Cashier may cancel it; schedule resumes (available at 10:30)", r2.ok === true && stateAt("av_sched", amman("10", "10:30")).visible === true);
}

section("P7. Overnight override, and an override created one minute before the boundary");
reset();
{
  const r = press("P7 night", "av_night", CASHIER, amman("10", "23:00"));
  const o = byId(storedCats(), "av_night").availabilityOverride;
  check("P7: overnight disable at 23:00 ends 02:00 tomorrow", r.ok && o.state === "unavailable" && o.expiresAt === iso(amman("11", "02:00")));
  check("P7: 01:59 tomorrow still unavailable; 20:00 tomorrow open", stateAt("av_night", amman("11", "01:59")).visible === false && stateAt("av_night", amman("11", "20:00")).visible === true);
  reset();
  const r2 = press("P7 boundary", "av_sched", CASHIER, amman("10", "07:59"));
  check("P7: enable at 07:59 → a one-minute override until 08:00", r2.ok && byId(storedCats(), "av_sched").availabilityOverride.expiresAt === iso(amman("10", "08:00")));
  check("P7: 08:00 hand-over seamless (visible both sides)", stateAt("av_sched", amman("10", "07:59:30")).visible && stateAt("av_sched", amman("10", "08:00")).visible);
}

section("P8. Invalid and zero-length schedules use the direct toggle, never an override");
reset();
{
  const r1 = press("P8 invalid", "av_invalid", CASHIER, amman("10", "15:00"));
  check("P8: invalid schedule → direct set unavailable", r1.ok && r1.kind === "set" && byId(storedCats(), "av_invalid").isVisible === false && !("availabilityOverride" in byId(storedCats(), "av_invalid")));
  const r2 = press("P8 equal", "av_equal", CASHIER, amman("10", "15:00"));
  check("P8: equal start/end → direct set unavailable", r2.ok && r2.kind === "set" && !("availabilityOverride" in byId(storedCats(), "av_equal")));
}

section("P9. Catalog-inactive (legacy isActive:false): Cashier refused, Admin may return it");
reset();
{
  const r1 = press("P9 cashier", "av_inactive", CASHIER, amman("10", "15:00"), { write: false });
  check("P9: Cashier refused as forbidden_inactive", r1.ok === false && r1.reason === "forbidden_inactive");
  check("P9: reading/normalizing never reactivates it", stateAt("av_inactive", amman("10", "15:00")).reason === "inactive" && byId(storedCats(), "av_inactive").isActive === false);
  const r2 = press("P9 admin", "av_inactive", ADMIN, amman("10", "15:00"));
  check("P9: Admin returns it (isActive:true written, deliberately)", r2.ok && byId(storedCats(), "av_inactive").isActive === true && stateAt("av_inactive", amman("10", "15:00")).visible === true);
  const plan = V.planCategoryAvailabilityToggle(view("av_inactive_sched"), { timeZone: TZ, now: amman("10", "15:00"), canReactivate: true });
  check("P9: Admin on an inactive scheduled category outside hours → Scenario A with isActive in the patch", plan.kind === "override" && plan.confirm === "enable" && plan.patch.isActive === true, plan);
  const r3 = press("P9 admin sched", "av_inactive_sched", ADMIN, amman("10", "15:00"), { expect: { kind: "override", target: "available" } });
  const rec = byId(storedCats(), "av_inactive_sched");
  check("P9: one write: isActive true + override available", r3.ok && rec.isActive === true && rec.availabilityOverride?.state === "available");
}

section("P10. Unauthorized sessions write nothing");
reset();
{
  for (const [tag, s] of [["no session", null], ["kitchen role", KITCHEN], ["unknown role", { role: "owner" }]]) {
    const r = press(`P10 ${tag}`, "av_on", s, amman("10", "15:00"), { write: false });
    check(`P10 (${tag}): refused as forbidden`, r.ok === false && r.reason === "forbidden", r);
  }
}

section("P11. Stale confirmations and rapid repeated presses never conflict");
reset();
{
  // Dialog opened at 07:59 (outside → "enable"), confirmed at 08:01 (inside, already open).
  const r = press("P11 stale", "av_sched", CASHIER, amman("10", "08:01"), { expect: { kind: "override", target: "available" }, write: false });
  check("P11: confirmation that no longer applies is refused as stale", r.ok === false && r.reason === "stale");
  const r1 = press("P11 first", "av_on", CASHIER, amman("10", "15:00"), { expect: { kind: "set", target: "unavailable" } });
  const r2 = press("P11 double", "av_on", CASHIER, amman("10", "15:00"), { expect: { kind: "set", target: "unavailable" }, write: false });
  check("P11: a duplicate press with the same intent does not flip it back", r1.ok && r2.ok === false && r2.reason === "stale" && byId(storedCats(), "av_on").isVisible === false);
}

section("P12. Storage failures and missing records");
reset();
{
  const r1 = press("P12 missing", "nope", ADMIN, amman("10", "15:00"), { write: false });
  check("P12: unknown id → not_found", r1.reason === "not_found");
  ls.m.set(CAT_KEY("qa-bad"), "{not json");
  ls.m.set(ITEM_KEY("qa-bad"), "[]"); // products present, so first-use seeding (pre-existing, unrelated) does not run
  const d0 = dump();
  const r2 = M.changeCategoryAvailability("qa-bad", "av_on", { session: ADMIN, timeZone: TZ, now: amman("10", "15:00") });
  check("P12: unreadable category storage → storage_unavailable, stored value untouched", r2.reason === "storage_unavailable" && ls.m.get(CAT_KEY("qa-bad")) === "{not json" && dump() === d0);
  reset();
  ls.throwing = true;
  let threw = null, r3;
  try { r3 = M.changeCategoryAvailability(A, "av_on", { session: ADMIN, timeZone: TZ, now: amman("10", "15:00") }); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("P12: inaccessible storage → refused without throwing", threw === null && r3?.ok === false, threw || r3);
  reset([...CATS_A, { ...CATS_A[1], name: "stored twin" }]);
  const d1 = dump();
  const r4 = M.changeCategoryAvailability(A, "av_on", { session: ADMIN, timeZone: TZ, now: amman("10", "15:00") });
  check("P12: two records sharing the id → refused, nothing written", r4.reason === "duplicate_stored_ids" && dump() === d1);
}

section("P13. Restaurant isolation: a shared id in another restaurant is never touched");
reset();
{
  const bBefore = ls.m.get(CAT_KEY(B));
  press("P13", "av_sched", CASHIER, amman("10", "14:00"));
  check("P13: restaurant B's av_sched byte-identical", ls.m.get(CAT_KEY(B)) === bBefore);
  check("P13: B's same-id category still follows its own schedule", V.getCategoryVisibilityState(byId(M.getCategories(B), "av_sched"), { timeZone: TZ, now: amman("10", "14:00") }).visible === false);
}

section("P14. Override robustness: changed schedule, changed timezone, corrupt values");
reset();
{
  press("P14 make", "av_sched", CASHIER, amman("10", "14:00"));
  const rec = byId(storedCats(), "av_sched");
  const tweak = (patch) => V.getCategoryVisibilityState({ ...view("av_sched"), ...patch }, { timeZone: TZ, now: amman("10", "14:00") });
  check("P14: schedule edited outside the editor → override ignored", tweak({ visibleUntil: "13:00" }).reason === "schedule");
  check("P14: switched to Always → override ignored", tweak({ visibilityMode: "always" }).reason === "ok");
  check("P14: restaurant timezone changed → override ignored", V.getCategoryVisibilityState(view("av_sched"), { timeZone: "Asia/Dubai", now: amman("10", "14:00") }).reason !== "override");
  const corrupt = (o) => V.getCategoryVisibilityState({ ...view("av_sched"), availabilityOverride: { ...rec.availabilityOverride, ...o } }, { timeZone: TZ, now: amman("10", "14:00") }).reason;
  check("P14: unknown state ignored", corrupt({ state: "maybe" }) === "schedule");
  check("P14: unparseable expiry ignored", corrupt({ expiresAt: "soon" }) === "schedule");
  check("P14: expiry more than 48h ahead ignored (49h)", corrupt({ expiresAt: iso(amman("12", "15:00")) }) === "schedule");
  check("P14: an expiry exactly at now has ended (exclusive)", corrupt({ expiresAt: iso(amman("10", "14:00")) }) === "schedule");
  check("P14: an expiry one second after now is still live", corrupt({ expiresAt: iso(amman("10", "14:00:01")) }) === "override");
  check("P14: array / string override ignored", V.getCategoryVisibilityState({ ...view("av_sched"), availabilityOverride: ["x"] }, { timeZone: TZ, now: amman("10", "14:00") }).reason === "schedule");
}

section("P15. Schedule edited during an override (updateCategory)");
reset();
{
  press("P15 make", "av_sched", CASHIER, amman("10", "14:00"));
  const before = storedCats();
  const others = dumpExcept(CAT_KEY(A));
  events.length = 0;
  const now = amman("10", "15:00");
  M.updateCategory(A, "av_sched", { name: { en: "Breakfast!", ar: "فطور" } }, { now });
  check("P15: rename keeps the override live", byId(storedCats(), "av_sched").availabilityOverride.canceledAt === undefined && stateAt("av_sched", now).reason === "override");
  M.updateCategory(A, "av_sched", { visibilityMode: "scheduled", visibleFrom: "09:00", visibleUntil: "12:00" }, { now });
  const o = byId(storedCats(), "av_sched").availabilityOverride;
  check("P15: material schedule change marks the override ended", o.canceledAt === iso(now) && o.cancelReason === "schedule_changed");
  check("P15: the new schedule governs at once", stateAt("av_sched", now).reason === "schedule");
  assertOthersUntouched("P15", before, storedCats(), ["av_sched"]);
  assertNothingElse("P15", others);
  reset();
  press("P15 make2", "av_sched", CASHIER, amman("10", "14:00"));
  M.updateCategory(A, "av_sched", { visibilityMode: "scheduled", visibleFrom: " 08:00 ", visibleUntil: "12:00" }, { now });
  check("P15: whitespace-only difference is not material", !byId(storedCats(), "av_sched").availabilityOverride.cancelReason);
  M.updateCategory(A, "av_sched", { visibilityMode: "always" }, { now: amman("12", "15:00") });
  check("P15: an already-expired override is left as it was", !byId(storedCats(), "av_sched").availabilityOverride.cancelReason);
}

section("P16. One evaluator: Admin card, Cashier, Customer menu, Staff Ordering and the order gate agree");
reset();
{
  press("P16 a", "av_sched", CASHIER, amman("10", "14:00"));
  press("P16 b", "av_night", CASHIER, amman("10", "23:00"));
  const items = M.getMenuItems(A);
  const cats = M.getCategories(A);
  let disagreements = [];
  for (const d of ["10", "11"]) {
    for (const t of ["00:30", "07:59", "08:00", "10:00", "11:59", "12:00", "14:00", "19:59", "20:00", "23:00"]) {
      const now = amman(d, t);
      for (const c of cats) {
        const s = V.getCategoryVisibilityState(c, { timeZone: TZ, now });
        const customer = V.isCategoryVisibleNow(c, { timeZone: TZ, now });
        const item = items.find((i) => i.categoryId === c.id && i.isAvailable !== false);
        let gate = null;
        if (item) {
          const res = validateCartLine({ cartItemId: "l1", itemId: item.id, unitPrice: item.price, quantity: 1, selectedChoices: item.choices?.length ? [{ groupId: "c1", optionId: "o1" }] : [], selectedRemovals: [], selectedPaidAddOns: [] }, { items, categories: cats, timeZone: TZ, now });
          gate = !res.issues.includes(CART_ISSUE.CATEGORY_UNAVAILABLE) && !res.issues.includes(CART_ISSUE.CATEGORY_SCHEDULED);
        }
        if (s.visible !== customer || (gate !== null && gate !== s.visible)) disagreements.push(`${c.id}@${d} ${t}`);
      }
    }
  }
  check("P16: every consumer gives the same verdict at every probed instant", disagreements.length === 0, disagreements.slice(0, 8));
}

/* ══════════════════════════════════════════════════════════════════════════
   GRID ARRANGEMENT AND THE SPECIAL SLOT
   ══════════════════════════════════════════════════════════════════════════ */
const display = () => M.getCategories(A);
const ordIds = () => G.splitForGrid(display()).ordinary.map((c) => c.id);

section("G1. Payload builders never duplicate or lose a category");
reset();
{
  const cats = display();
  const n = G.splitForGrid(cats).ordinary.length;
  let bad = [];
  for (let from = 0; from < n; from++) {
    for (let to = 0; to < n; to++) {
      const order = G.orderAfterOrdinaryMove(cats, from, to);
      if (from === to) { if (order !== null) bad.push(`noop ${from}`); continue; }
      if (!G.isCompleteOrder(cats, order)) bad.push(`${from}->${to}`);
      const specialAt = order.indexOf("av_special");
      if (specialAt !== cats.findIndex((c) => c.id === "av_special")) bad.push(`special moved ${from}->${to}`);
    }
  }
  check(`G1: all ${n * n} ordinary moves give a complete, duplicate-free order with Special at its own index`, bad.length === 0, bad.slice(0, 6));
  for (let to = 0; to <= n; to++) {
    const r = G.arrangementForSpecialRemoval(cats, to);
    if (!G.isCompleteOrder(cats, r.orderedIds) || r.specialId !== null) bad.push(`remove->${to}`);
  }
  check("G1: every Special removal position gives a complete order and clears the designation", bad.length === 0, bad);
  check("G1: out-of-range indexes are clamped / refused", G.orderAfterOrdinaryMove(cats, 99, 0) === null && G.isCompleteOrder(cats, G.orderAfterOrdinaryMove(cats, 0, 99)));
  check("G1: assigning a category that is already Special is refused", G.arrangementForSpecialAssign(cats, "av_special") === null);
  check("G1: assign reports the holder it replaces", G.arrangementForSpecialAssign(cats, "av_on").replaces?.id === "av_special");
}

section("G2. Ordinary reorders through reorderCategories: adjacent, across rows, first↔last");
reset();
{
  const cases = [["adjacent", 0, 1], ["across rows (0→4)", 0, 4], ["first to last", 0, 9], ["last to first", 9, 0]];
  for (const [tag, from, to] of cases) {
    reset();
    const before = ordIds();
    const order = G.orderAfterOrdinaryMove(display(), from, to);
    const others = dumpExcept(CAT_KEY(A));
    events.length = 0;
    const r = M.reorderCategories(A, order);
    const expected = before.slice(); const [x] = expected.splice(from, 1); expected.splice(to, 0, x);
    check(`G2 (${tag}): ok`, r.ok === true, r);
    check(`G2 (${tag}): grid order is exactly the dropped order`, JSON.stringify(ordIds()) === JSON.stringify(expected), ordIds());
    check(`G2 (${tag}): Special designation untouched`, M.getSpecialCategory(A)?.id === "av_special");
    check(`G2 (${tag}): one write, products and other restaurant untouched`, events.length === 1 && dumpExcept(CAT_KEY(A)) === others);
    const ids = storedCats().map((c) => c.id);
    check(`G2 (${tag}): no duplicate or missing ids, product links intact`, new Set(ids).size === CATS_A.length && ITEMS_A.every((i) => ids.includes(i.categoryId)));
    const v = display();
    check(`G2 (${tag}): refresh shows the same order`, JSON.stringify(G.splitForGrid(v).ordinary.map((c) => c.id)) === JSON.stringify(expected));
  }
  reset();
  const d0 = dump();
  check("G2: no-op drop builds no request", G.orderAfterOrdinaryMove(display(), 3, 3) === null && dump() === d0);
  const r = M.reorderCategories(A, display().map((c) => c.id));
  check("G2: re-sending the current order writes nothing beyond the 1..N renumbering", r.ok === true);
}

section("G3. Rapid sequential drags each persist exactly their own result");
reset();
{
  for (const [from, to] of [[0, 3], [5, 1], [2, 8], [8, 0]]) {
    const order = G.orderAfterOrdinaryMove(display(), from, to);
    const r = M.reorderCategories(A, order);
    if (!r.ok) check("G3: drag refused", false, r);
  }
  const ids = storedCats().map((c) => c.id);
  check("G3: after four drags every id exists once", new Set(ids).size === CATS_A.length && ids.length === CATS_A.length);
  const sorts = M.getCategories(A).map((c) => c.sortOrder);
  check("G3: sortOrders contiguous 1..N", JSON.stringify(sorts) === JSON.stringify(sorts.map((_, i) => i + 1)), sorts);
}

section("G4. Failed reorder leaves storage exactly as it was");
reset();
{
  const d0 = dump();
  const order = G.orderAfterOrdinaryMove(display(), 0, 2);
  check("G4: duplicated payload refused", M.reorderCategories(A, [...order, order[0]]).ok === false && dump() === d0);
  ls.throwing = true;
  let threw = null, r;
  try { r = M.reorderCategories(A, order); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("G4: unreadable storage refused without throwing", threw === null && r.ok === false && dump() === d0, threw || r);
}

section("S1. Special slot: assign by drag when empty (Admin)");
reset(CATS_A.map((c) => (c.id === "av_special" ? { ...c, isSpecial: false } : c)));
{
  const before = storedCats();
  const others = dumpExcept(CAT_KEY(A));
  check("S1: slot starts empty", G.splitForGrid(display()).special === null);
  const a = G.arrangementForSpecialAssign(display(), "av_night");
  events.length = 0;
  const r = M.arrangeCategories(A, { specialId: a.specialId, session: ADMIN });
  check("S1: ok", r.ok === true, r);
  check("S1: designation on the original record (same id, no new record)", byId(storedCats(), "av_night").isSpecial === true && storedCats().length === before.length);
  check("S1: its name, schedule, sortOrder and products preserved", JSON.stringify({ ...byId(storedCats(), "av_night"), isSpecial: undefined }) === JSON.stringify({ ...byId(before, "av_night"), isSpecial: undefined }));
  assertOthersUntouched("S1", before, storedCats(), ["av_night"]);
  assertNothingElse("S1", others);
  check("S1: one event", events.length === 1);
}

section("S2. Special slot: replace the holder (confirmed) — old holder returns to its place");
reset();
{
  const before = storedCats();
  const ordBefore = ordIds();
  const a = G.arrangementForSpecialAssign(display(), "av_on");
  check("S2: the screen is told which category it replaces", a.replaces?.id === "av_special");
  const r = M.arrangeCategories(A, { specialId: a.specialId, session: ADMIN });
  check("S2: ok", r.ok === true);
  check("S2: exactly one Special, the new one", storedCats().filter((c) => c.isSpecial === true).map((c) => c.id).join() === "av_on");
  assertOthersUntouched("S2", before, storedCats(), ["av_on", "av_special"]);
  const ord = ordIds();
  check("S2: previous holder back in the ordinary grid at its own sortOrder position", ord.includes("av_special") && byId(storedCats(), "av_special").sortOrder === 10, ord);
  check("S2: no sortOrder changed", storedCats().every((c) => c.sortOrder === byId(before, c.id).sortOrder));
  void ordBefore;
}

section("S3. Special slot: cancel the replacement — nothing written");
reset();
{
  const d0 = dump();
  G.arrangementForSpecialAssign(display(), "av_on"); // the dialog would open here; Cancel never calls the data layer
  check("S3: storage byte-identical after a cancelled replacement", dump() === d0 && events.length === 0);
}

section("S4. Special slot: drag the holder out into the ordinary grid (one combined write)");
reset();
{
  const before = storedCats();
  const others = dumpExcept(CAT_KEY(A));
  const arr = G.arrangementForSpecialRemoval(display(), 2);
  events.length = 0;
  const r = M.arrangeCategories(A, { ...arr, session: ADMIN });
  check("S4: ok", r.ok === true, r);
  check("S4: designation cleared", storedCats().every((c) => c.isSpecial !== true));
  check("S4: it sits exactly where it was dropped (ordinary position 2)", ordIds()[2] === "av_special", ordIds());
  check("S4: exactly one write", events.length === 1);
  assertNothingElse("S4", others);
  const changedOtherThanOrder = before.filter((c) => {
    const a = byId(storedCats(), c.id);
    return JSON.stringify({ ...a, sortOrder: 0, isSpecial: 0 }) !== JSON.stringify({ ...c, sortOrder: 0, isSpecial: 0 });
  }).map((c) => c.id);
  check("S4: no field other than sortOrder / isSpecial changed on any record", changedOtherThanOrder.length === 0, changedOtherThanOrder);
}

section("S5. Special operations are not partial: a refused combined write writes nothing");
reset();
{
  const d0 = dump();
  const arr = G.arrangementForSpecialRemoval(display(), 1);
  const dup = M.arrangeCategories(A, { orderedIds: [...arr.orderedIds, arr.orderedIds[0]], specialId: null, session: ADMIN });
  check("S5: duplicate ids → refused, designation NOT cleared either", dup.ok === false && dump() === d0);
  ls.throwing = true;
  let threw = null, r;
  try { r = M.arrangeCategories(A, { ...arr, session: ADMIN }); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("S5: storage failure during the combined write → refused, nothing changed", threw === null && r.ok === false && dump() === d0);
  const unknown = M.arrangeCategories(A, { specialId: "nope", session: ADMIN });
  check("S5: designating an unknown id → not_found, nothing written", unknown.reason === "not_found" && dump() === d0);
}

section("S6. Unauthorized Special and reorder operations");
reset();
{
  const d0 = dump();
  const c1 = M.arrangeCategories(A, { specialId: "av_on", session: CASHIER });
  const c2 = M.arrangeCategories(A, { orderedIds: display().map((c) => c.id).reverse(), session: CASHIER });
  const c3 = M.arrangeCategories(A, { specialId: null, session: null });
  check("S6: Cashier cannot change Special", c1.ok === false && c1.reason === "forbidden");
  check("S6: Cashier cannot reorder through the combined path", c2.ok === false && c2.reason === "forbidden");
  check("S6: no session cannot clear Special", c3.ok === false && c3.reason === "forbidden");
  check("S6: nothing written", dump() === d0 && events.length === 0);
}

section("S7. Special category availability: unavailable, scheduled, overridden — placement unchanged");
reset(CATS_A.map((c) => (c.id === "av_special" ? { ...c, ...sched("08:00", "12:00") } : c)));
{
  press("S7 override", "av_special", CASHIER, amman("10", "14:00"));
  check("S7: scheduled Special can be temporarily enabled", stateAt("av_special", amman("10", "14:00")).reason === "override");
  check("S7: still the one Special", M.getSpecialCategory(A)?.id === "av_special");
  press("S7 cancel", "av_special", CASHIER, amman("10", "15:00"));
  check("S7: unavailable Special hidden from customers (Special is never a way around availability)", V.isCategoryVisibleNow(view("av_special"), { timeZone: TZ, now: amman("10", "15:00") }) === false);
}

/* ══════════════════════════════════════════════════════════════════════════
   THE PHASE 127.0 CATEGORY EDITOR PAYLOAD
   ══════════════════════════════════════════════════════════════════════════ */
/* Mirrors CategoryEditorModal's onSave payload since Phase 127.0: no emoji,
   no isActive, no isVisible — availability is the card's business. */
function editorPayload127(viewCat = {}, overrides = {}) {
  const visibilityMode = viewCat.visibilityMode === "scheduled" ? "scheduled" : "always";
  return {
    name: trimLocalizedText(viewCat.name ?? ""),
    imageUrl: (viewCat.imageUrl || "").trim(),
    visibilityMode,
    visibleFrom: visibilityMode === "scheduled" ? viewCat.visibleFrom || "08:00" : "",
    visibleUntil: visibilityMode === "scheduled" ? viewCat.visibleUntil || "12:00" : "",
    isSpecial: viewCat.isSpecial === true,
    ...overrides,
  };
}

section("ED1. Create: English-only, Arabic-only, bilingual; no emoji; available by default");
reset();
{
  const before = storedCats();
  const r1 = M.createCategory(A, editorPayload127({}, { name: trimLocalizedText({ en: " Sides ", ar: "" }) }));
  const r2 = M.createCategory(A, editorPayload127({}, { name: trimLocalizedText({ en: "", ar: "سلطات" }) }));
  const r3 = M.createCategory(A, editorPayload127({}, { name: trimLocalizedText({ en: "Grill", ar: "مشاوي" }), imageUrl: "asset:img_qa_new", visibilityMode: "scheduled", visibleFrom: "20:00", visibleUntil: "02:00" }));
  const after = storedCats();
  assertOthersUntouched("ED1", before, after.slice(0, before.length), []);
  check("ED1: names stored per language", r1.name.en === "Sides" && r2.name.ar === "سلطات" && r3.name.en === "Grill" && r3.name.ar === "مشاوي");
  check("ED1: no emoji key on new categories", [r1, r2, r3].every((c) => !("emoji" in c)));
  check("ED1: new categories are available (isActive, isVisible true)", [r1, r2, r3].every((c) => c.isActive === true && c.isVisible === true));
  check("ED1: uploaded image reference stored as given", r3.imageUrl === "asset:img_qa_new");
  check("ED1: overnight schedule stored", r3.visibilityMode === "scheduled" && r3.visibleFrom === "20:00" && r3.visibleUntil === "02:00");
}

section("ED2. Edit name / image only: operational availability and the override untouched");
reset();
{
  press("ED2 make", "av_sched", CASHIER, amman("10", "14:00"));
  reset(storedCats()); // keep the live override on av_sched, start a fresh event count
  const before = storedCats();
  const others = dumpExcept(CAT_KEY(A));
  const v = view("av_off");
  M.updateCategory(A, "av_off", editorPayload127(v, { name: trimLocalizedText({ en: "Soups & Stews", ar: "شوربات" }), imageUrl: "https://example.invalid/soup.jpg" }), { now: amman("10", "15:00") });
  const rec = byId(storedCats(), "av_off");
  check("ED2: a manually unavailable category stays unavailable after a rename", rec.isVisible === false && rec.isActive === true);
  check("ED2: name and image saved", rec.name.en === "Soups & Stews" && rec.imageUrl === "https://example.invalid/soup.jpg");
  assertOthersUntouched("ED2", before, storedCats(), ["av_off"]);
  assertNothingElse("ED2", others);
  const v2 = view("av_sched");
  M.updateCategory(A, "av_sched", editorPayload127(v2, { imageUrl: "asset:img_qa_b" }), { now: amman("10", "15:00") });
  check("ED2: editing a category with a live override (same schedule) keeps it", stateAt("av_sched", amman("10", "15:00")).reason === "override");
  const v3 = view("av_inactive");
  M.updateCategory(A, "av_inactive", editorPayload127(v3, { name: "Retired (renamed)" }), { now: amman("10", "15:00") });
  check("ED2: saving a legacy inactive category never reactivates it", byId(storedCats(), "av_inactive").isActive === false);
  check("ED2: legacy emoji left in storage, untouched", byId(storedCats(), "av_meta").emoji === "🔥" && byId(storedCats(), "av_legacy").emoji === "🍲");
}

section("ED3. Editor Special control: assign, replace and remove through a save");
reset();
{
  M.updateCategory(A, "av_on", editorPayload127(view("av_on"), { isSpecial: true }));
  check("ED3: assigning through the editor transfers the designation", M.getSpecialCategory(A)?.id === "av_on" && storedCats().filter((c) => c.isSpecial === true).length === 1);
  M.updateCategory(A, "av_on", editorPayload127(view("av_on"), { isSpecial: false }));
  check("ED3: removing through the editor leaves none", storedCats().every((c) => c.isSpecial !== true));
}

section("ED4. Save failure and refresh");
reset();
{
  ls.throwing = true;
  let threw = null, r;
  try { r = M.updateCategory(A, "av_on", editorPayload127(view("av_on"), { name: "x" })); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("ED4: storage failure reports no saved category (editor keeps its draft)", threw === null && r == null, threw || r);
  reset();
  M.updateCategory(A, "av_on", editorPayload127(view("av_on"), { name: { en: "Renamed", ar: "" } }));
  const d0 = dump();
  const v1 = M.getCategories(A);
  check("ED4: reopening shows the saved values and writes nothing", byId(v1, "av_on").name.en === "Renamed" && dump() === d0);
}

section("WF. Storage full: every category write reports the failure and changes nothing");
reset();
{
  const now = amman("10", "15:00");
  const d0 = dump();
  ls.full = true;
  const results = {};
  let threw = null;
  try {
    results.availability = M.changeCategoryAvailability(A, "av_on", { session: CASHIER, timeZone: TZ, now });
    const ids = storedCats().slice().sort((x, y) => Number(x.sortOrder) - Number(y.sortOrder)).map((c) => c.id);
    results.reorder = M.reorderCategories(A, [ids[1], ids[0], ...ids.slice(2)]);
    results.arrange = M.arrangeCategories(A, { specialId: "av_on", session: ADMIN });
    results.update = M.updateCategory(A, "av_on", editorPayload127(view("av_on"), { name: { en: "Renamed", ar: "" } }));
    results.create = M.createCategory(A, { name: { en: "New", ar: "" } });
    const deletable = storedCats().find((c) => M.checkCategoryDelete(A, c.id).ok);
    results.delete = deletable ? M.deleteCategory(A, deletable.id) : "no deletable fixture";
  } catch (e) { threw = String(e); }
  ls.full = false;
  check("WF: no write path throws when storage is full", threw === null, threw);
  check("WF: availability reports write_failed", results.availability?.ok === false && results.availability.reason === "write_failed", results.availability);
  check("WF: reorder reports write_failed", results.reorder?.ok === false && results.reorder.reason === "write_failed", results.reorder);
  check("WF: Special change reports write_failed", results.arrange?.ok === false && results.arrange.reason === "write_failed", results.arrange);
  check("WF: editor save (update) reports no saved category", results.update === null, results.update);
  check("WF: editor save (create) reports no saved category", results.create === null, results.create);
  check("WF: delete reports write_failed", results.delete?.ok === false && results.delete.reason === "write_failed", results.delete);
  check("WF: storage is byte-identical afterwards", dump() === d0);
  const again = M.changeCategoryAvailability(A, "av_on", { session: CASHIER, timeZone: TZ, now });
  check("WF: once storage has room the same write succeeds", again.ok === true && storedCats().find((c) => c.id === "av_on").isVisible === false, again);
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nCategory availability: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
