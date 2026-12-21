// Phase 128 — FEEDBACK MANAGEMENT regression suite (extended in 128.1).
//
// Imports the real src/lib modules into plain Node with an in-memory
// localStorage shim and fixed fixtures, so no browser profile and no
// restaurant data is ever read or written. Every clock is a fixed instant
// passed in explicitly.
//
// The Feedback periods are LOCAL CALENDAR DAYS of the device (the screen has
// always grouped by local day; no business-day cutoff). The process runs in
// Europe/London so the suite also crosses a real DST change (25 Oct 2026)
// and proves every window boundary stays on local midnight.
//
// Protects:
//   • feedbackFilters.js — defaults, period windows (today / 7 / 30 days /
//     custom, inclusive both ends, midnight, month and year rollover,
//     reversed / invalid / empty custom ranges), exact Food and Service
//     filters combined with AND, the trimmed "with comment" filter, the two
//     sorts (newest; lowest mean, ties newest, stable), unreadable dates
//     (kept in the default view, never matching a date window), reset, the
//     summary of the visible set (existing formula), and no mutation
//   • feedbackOrder.js — the order lookup scoped to exact orderId AND the
//     current restaurant: found, other restaurant, missing, ambiguous,
//     corrupt / unreadable storage, bad arguments; the read-only view never
//     carries QR tokens, identity keys or other technical fields, and uses
//     the order's stored amounts; reading never writes storage
//   • the FEEDBACK_VIEW permission the screen and dialog rely on
//   • Phase 128.1 — search (order id, guest, comment; trimmed, case- and
//     tashkeel-insensitive, null-safe, ANDed with every filter), Yesterday
//     and This month (rollover, leap day, DST, midnight), Oldest and
//     Highest sorts (ties, unreadable dates and unrated reviews last), the
//     exact star facets and comment toggle, the summary averaging valid
//     scores only, and the order-date guard (never the 1970 epoch)
//
// Usage (from the repository root):
//   npm run test:feedback
//   node tests/regression/feedback-management.harness.mjs [--root <dir>] [--outcomes <file>]
// Exit code: 0 when every check passes, 1 when any fails, 2 on a setup error.

process.env.TZ = "Europe/London";

import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const outcomesFile = opt("--outcomes");
for (const f of ["src/lib/feedbackFilters.js", "src/lib/feedbackOrder.js", "src/lib/feedbackData.js", "src/lib/customerOrders.js"]) {
  if (!fs.existsSync(path.join(repoRoot, f))) {
    console.error(`No ${f} under ${repoRoot}`);
    process.exit(2);
  }
}
if (typeof EventTarget !== "function" || typeof CustomEvent !== "function") {
  console.error(`Node ${process.version} lacks a global EventTarget/CustomEvent; use Node 20 or newer.`);
  process.exit(2);
}

/* ── shims ──────────────────────────────────────────────────────────────── */
class MemStorage {
  constructor() { this.m = new Map(); this.writes = 0; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.writes++; this.m.set(k, String(v)); }
  removeItem(k) { this.writes++; this.m.delete(k); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const F = await mod("src/lib/feedbackFilters.js");
const O = await mod("src/lib/feedbackOrder.js");
const D = await mod("src/lib/feedbackData.js");
const C = await mod("src/lib/customerOrders.js");
const P = await mod("src/lib/permissions.js");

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
const ids = (list) => list.map((e) => e.id).join(",");

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-fb-a", B = "qa-fb-b";
/** A local wall-clock instant (Europe/London). */
const at = (y, mo, d, h = 12, mi = 0) => new Date(y, mo - 1, d, h, mi).toISOString();
/* "Now" is 21 Dec 2026, 15:00 local. */
const NOW = new Date(2026, 11, 21, 15, 0);

const fb = (id, createdAt, food, service, comment = "", extra = {}) => ({
  id, restaurantSlug: A, orderId: `ORD-${id}`, tableId: "t1", tableNumber: 1,
  customerName: "", foodRating: food, serviceRating: service, comment, createdAt, updatedAt: createdAt, ...extra,
});
const LIST = Object.freeze([
  fb("t_late", at(2026, 12, 21, 23, 59), 5, 4, "Great"),
  fb("t_mid", at(2026, 12, 21, 0, 0), 3, 2, "Slow but tasty"),
  fb("y_late", at(2026, 12, 20, 23, 59), 4, 5, "  "),
  fb("d6", at(2026, 12, 15, 0, 0), 2, 3, ""),
  fb("d7", at(2026, 12, 14, 23, 59), 1, 1, "Cold"),
  fb("d29", at(2026, 11, 22, 0, 0), 4, 3, "ok"),
  fb("d30", at(2026, 11, 21, 23, 59), 3, 4, "fine"),
  fb("dec1", at(2026, 12, 1, 0, 0), 5, 4, "first of month"),
  fb("nov30", at(2026, 11, 30, 23, 59), 4, 2, ""),
  fb("lastyear", at(2025, 12, 31, 22, 45), 5, 5, "NYE"),
  fb("newyear", at(2026, 1, 1, 0, 0), 2, 3, "new year"),
  fb("dst", at(2026, 10, 25, 1, 30), 3, 3, "dst day"),
  fb("legacy", "not-a-date", 4, 4, "old record"),
  fb("nodate", undefined, 3, 5, "no date"),
  fb("badrate", at(2026, 12, 2, 9, 0), "x", 4, "odd rating"),
  fb("norate", at(2026, 12, 3, 9, 0), null, null, "no ratings"),
].map((e) => Object.freeze(e)));
const SNAPSHOT = JSON.stringify(LIST);
const run = (criteria, now = NOW) => F.applyFeedbackCriteria(LIST, criteria, now);
const crit = (over) => ({ ...F.DEFAULT_CRITERIA, ...over });

/* ═══ 1 — defaults ═══════════════════════════════════════════════════════ */
section("1 Defaults");
{
  /* Phase 128.1 added `query` (empty = no search) to the defaults; every
     Phase 128 field and default value is unchanged. */
  check("default criteria: no search, all time, all ratings, all comments, newest first",
    JSON.stringify(F.DEFAULT_CRITERIA) === JSON.stringify({ query: "", period: "all", from: "", until: "", food: "all", service: "all", comments: "all", sort: "newest" }));
  check("defaults are frozen", Object.isFrozen(F.DEFAULT_CRITERIA));
  const r = run(F.DEFAULT_CRITERIA);
  check("default view keeps every record, including unreadable dates", r.items.length === LIST.length, r.items.length);
  check("default view is newest first, unreadable dates last",
    ids(r.items) === "t_late,t_mid,y_late,d6,d7,norate,badrate,dec1,nov30,d29,d30,dst,newyear,lastyear,legacy,nodate", ids(r.items));
  check("isDefaultCriteria(defaults)", F.isDefaultCriteria(F.DEFAULT_CRITERIA));
  check("isDefaultCriteria(undefined) — missing criteria means defaults", F.isDefaultCriteria(undefined));
  check("sort alone is not filtering", !F.isFiltering(crit({ sort: "lowest" })) && !F.isDefaultCriteria(crit({ sort: "lowest" })));
  check("non-array input is an empty list", F.applyFeedbackCriteria(null, {}, NOW).items.length === 0 && F.applyFeedbackCriteria({}, {}, NOW).items.length === 0);
  check("junk entries (null, strings) are ignored", F.applyFeedbackCriteria([null, "x", 3, LIST[0]], {}, NOW).items.length === 1);
}

/* ═══ 3 — periods ═══════════════════════════════════════════════════════ */
section("3 Periods (local calendar days, inclusive)");
{
  const today = run(crit({ period: "today" }));
  check("Today: 00:00 and 23:59 today are in; 23:59 yesterday is out", ids(today.items) === "t_late,t_mid", ids(today.items));
  check("Today window starts at local midnight", today.window.start.getHours() === 0 && today.window.start.getDate() === 21);
  const d7 = run(crit({ period: "7d" }));
  check("Last 7 days = today and the 6 days before (15 Dec 00:00 in, 14 Dec 23:59 out)",
    d7.items.some((e) => e.id === "d6") && !d7.items.some((e) => e.id === "d7"), ids(d7.items));
  const d30 = run(crit({ period: "30d" }));
  check("Last 30 days crosses the month (22 Nov 00:00 in, 21 Nov 23:59 out)",
    d30.items.some((e) => e.id === "d29") && !d30.items.some((e) => e.id === "d30"), ids(d30.items));
  check("date windows never match unreadable dates",
    [today, d7, d30].every((r) => !r.items.some((e) => e.id === "legacy" || e.id === "nodate")));

  const mid = run(crit({ period: "today" }), new Date(2026, 11, 22, 0, 0, 0));
  check("at exactly midnight, 'today' moves to the new day", mid.items.length === 0, ids(mid.items));
  const jan = run(crit({ period: "7d" }), new Date(2026, 0, 3, 8, 0));
  check("Last 7 days on 3 Jan crosses the year (31 Dec last year and 1 Jan in)",
    jan.items.some((e) => e.id === "lastyear") && jan.items.some((e) => e.id === "newyear"), ids(jan.items));
  const dstWin = F.periodWindow(crit({ period: "7d" }), new Date(2026, 9, 27, 10, 0));
  check("a 7-day window across the DST change still starts at local midnight",
    dstWin.start.getHours() === 0 && dstWin.start.getMinutes() === 0 && dstWin.start.getDate() === 21 && dstWin.end.getDate() === 28 && dstWin.end.getHours() === 0);
  const dstDay = run(crit({ period: "custom", from: "2026-10-25", until: "2026-10-25" }));
  check("the DST day itself is selectable as one custom day", ids(dstDay.items) === "dst", ids(dstDay.items));

  const custom = run(crit({ period: "custom", from: "2026-11-30", until: "2026-12-01" }));
  check("custom range is inclusive at both ends (30 Nov 23:59 and 1 Dec 00:00)", ids(custom.items) === "dec1,nov30", ids(custom.items));
  const one = run(crit({ period: "custom", from: "2026-12-01", until: "2026-12-01" }));
  check("From = Until selects that whole day", ids(one.items) === "dec1", ids(one.items));
  const year = run(crit({ period: "custom", from: "2025-12-31", until: "2026-01-01" }));
  check("custom range across the year boundary", ids(year.items) === "newyear,lastyear", ids(year.items));
  const fromOnly = run(crit({ period: "custom", from: "2026-12-15" }));
  check("From only: open-ended forward", ids(fromOnly.items) === "t_late,t_mid,y_late,d6", ids(fromOnly.items));
  const untilOnly = run(crit({ period: "custom", until: "2025-12-31" }));
  check("Until only: open-ended backward", ids(untilOnly.items) === "lastyear", ids(untilOnly.items));

  const rev = run(crit({ period: "custom", from: "2026-12-10", until: "2026-12-01" }));
  check("reversed range reports 'reversed' and matches nothing", rev.window.error === "reversed" && rev.items.length === 0, rev.window);
  const bad = run(crit({ period: "custom", from: "2026-02-30" }));
  check("impossible date (30 Feb) reports 'invalid' and matches nothing", bad.window.error === "invalid" && bad.items.length === 0, bad.window);
  const junk = run(crit({ period: "custom", until: "yesterday" }));
  check("unparseable date reports 'invalid'", junk.window.error === "invalid" && junk.items.length === 0);
  const empty = run(crit({ period: "custom" }));
  check("custom with no dates reports 'empty' and does not narrow the list", empty.window.error === "empty" && empty.items.length === LIST.length);
  check("unknown period behaves as All time", run(crit({ period: "fortnight" })).items.length === LIST.length);
  check("parseLocalDate rejects non-dates", F.parseLocalDate("2026-13-01") === null && F.parseLocalDate("") === null && F.parseLocalDate(20261201) === null);
  check("toLocalYmd round-trips", F.toLocalYmd(F.parseLocalDate("2026-03-09")) === "2026-03-09");
}

/* ═══ 4 — filters, sort, reset, no mutation ═════════════════════════════ */
section("4 Filters, sort, reset");
{
  const food4 = run(crit({ food: "4" }));
  check("Food = 4 is exact", food4.items.every((e) => e.foodRating === 4) && food4.items.length === 4, ids(food4.items));
  const svc2 = run(crit({ service: 2 }));
  check("Service = 2 is exact (number or string)", ids(svc2.items) === "t_mid,nov30", ids(svc2.items));
  const both = run(crit({ food: "4", service: "2" }));
  check("Food AND Service combine", ids(both.items) === "nov30", ids(both.items));
  check("a non-numeric rating never matches a rating filter", !run(crit({ food: "4" })).items.some((e) => e.id === "badrate"));
  const withC = run(crit({ comments: "with" }));
  check("'With comment' drops empty and whitespace-only comments",
    !withC.items.some((e) => ["y_late", "d6", "nov30"].includes(e.id)) && withC.items.length === LIST.length - 3, ids(withC.items));
  check("hasComment trims", F.hasComment({ comment: "  x " }) && !F.hasComment({ comment: " \n\t" }) && !F.hasComment({ comment: 5 }) && !F.hasComment(null));
  const combo = run(crit({ period: "30d", food: "5", comments: "with" }));
  check("period + rating + comment combine", ids(combo.items) === "t_late,dec1", ids(combo.items));

  const low = run(crit({ sort: "lowest" }));
  check("Lowest first: by the review's mean, ties newest first, unrated last",
    ids(low.items) === "d7,t_mid,d6,newyear,nov30,dst,d29,d30,badrate,legacy,nodate,t_late,y_late,dec1,lastyear,norate", ids(low.items));
  check("reviewMean averages the valid ratings only", F.reviewMean({ foodRating: "x", serviceRating: 4 }) === 4 && F.reviewMean({ foodRating: 3, serviceRating: 4 }) === 3.5 && F.reviewMean({}) === null);
  check("ratingValue accepts whole 1..5 only", F.ratingValue(5) === 5 && F.ratingValue("3") === 3 && F.ratingValue(0) === null && F.ratingValue(6) === null && F.ratingValue(2.5) === null && F.ratingValue(null) === null && F.ratingValue(true) === null);
  const again = run(crit({ sort: "lowest" }));
  check("sorting is stable across runs", ids(again.items) === ids(low.items));
  const reversedInput = F.applyFeedbackCriteria([...LIST].reverse(), crit({ sort: "lowest" }), NOW);
  check("sorting does not depend on input order", ids(reversedInput.items) === ids(low.items));

  check("reset: DEFAULT_CRITERIA restores the full default view", ids(run(F.DEFAULT_CRITERIA).items) === ids(run({}).items));
  check("isFiltering detects each narrowing criterion",
    ["period", "food", "service", "comments"].every((k) => F.isFiltering(crit({ [k]: k === "period" ? "today" : k === "comments" ? "with" : "3" }))));
  check("no input record or array was mutated by any of the above", JSON.stringify(LIST) === SNAPSHOT);
  check("results are new arrays", run({}).items !== LIST && F.sortFeedback(LIST) !== LIST);
}

/* ═══ 1b — summary of the visible set ═══════════════════════════════════ */
section("1b Summary");
{
  /* Phase 128.1 §8A — this check used to assert that the screen's summary
     EQUALS summarizeFeedback() for this list. That encoded the defect: the
     list holds "badrate" (food "x") and "norate" (null/null), and
     summarizeFeedback adds Number(x) || 0 for them and divides by all 16,
     so they counted as zero-star scores (food 3.0, service 3.3). The screen
     now averages each dimension over its valid 1..5 scores only, so for
     this list the two are expected to DIFFER, and the check says so.
     summarizeFeedback itself is unchanged (checked below). */
  const all = F.summarizeVisibleFeedback(run({}).items);
  const base = D.summarizeFeedback(run({}).items);
  check("summary averages valid scores only (food 48/14 → 3.4, service 52/15 → 3.5), count stays 16",
    all.count === 16 && all.foodRated === 14 && all.serviceRated === 15 && all.averageFood === 3.4 && all.averageService === 3.5, all);
  check("the shared summarizeFeedback is untouched (still 16-denominator: 3, 3.3)",
    base.count === 16 && base.averageFood === 3 && base.averageService === 3.3, base);
  check("overall = mean of the two averages, 1 decimal",
    all.overall === Math.round(((all.averageFood + all.averageService) / 2) * 10) / 10, all);
  const empty = F.summarizeVisibleFeedback([]);
  check("no matches → count 0 and null averages (screen shows an em dash, not 0/5)",
    empty.count === 0 && empty.averageFood === null && empty.averageService === null && empty.overall === null, empty);
  const today = F.summarizeVisibleFeedback(run(crit({ period: "today" })).items);
  check("summary follows the filtered set (today: food 4, service 3, overall 3.5)",
    today.count === 2 && today.averageFood === 4 && today.averageService === 3 && today.overall === 3.5, today);
  outcomes.summary = { all, today, empty };
}

/* ═══ 6 — order details: scoped lookup and safe view ════════════════════ */
section("6 Order details");
{
  const line = (over = {}) => ({
    cartItemId: "c1", itemId: "i1", name: "Truffle Pasta", basePrice: 12, unitPrice: 14.5, quantity: 2, lineTotal: 29,
    selectedRemovals: ["Onion", " "], selectedChoices: [{ groupName: "Pasta", optionName: "Egg", price: 0 }, { groupName: "Pasta", optionName: "Fresh", price: 0 }, { groupName: "", optionName: "" }],
    selectedPaidAddOns: [{ id: "a1", name: "Parmesan", price: 1 }, null], notes: " Candle ", ...over,
  });
  const order = (slug, id, over = {}) => ({
    orderId: id, restaurantSlug: slug, restaurantName: "X", tableId: "t4", tableNumber: 4,
    qrToken: "SECRET-QR", customerName: " Lina ", customerIdentityKey: "SECRET-ID", status: "delivered",
    statusHistory: [{ status: "received" }], items: [line()], subtotal: 29, serviceChargePercent: 10, serviceCharge: 2.9, total: 31.9,
    paymentMethod: { id: "card", label: "Card", type: "card", token: "SECRET-PM" }, paymentStatus: "paid",
    source: { channel: "qr", sessionId: "SECRET-SESSION" }, createdAt: at(2026, 12, 21, 20, 5), ...over,
  });
  const ORDERS = [
    order(A, "ORD-1"),
    order(B, "ORD-2"),                       // other restaurant only
    order(A, "ORD-3"), order(A, "ORD-3"),    // ambiguous in A
    order(B, "ORD-4"), order(A, "ORD-4"),    // same id, both restaurants
    null, "junk",
  ];
  ls.m.clear();
  ls.setItem("pro_order_mock_orders", JSON.stringify(ORDERS));
  const before = JSON.stringify([...ls.m]);
  const writes0 = ls.writes;
  const read = C.getCustomerOrders();

  const found = O.findFeedbackOrder(read, A, "ORD-1");
  check("exact orderId + current restaurant → found", found.status === "found" && found.order.orderId === "ORD-1" && found.order.restaurantSlug === A);
  check("another restaurant's order is never returned", O.findFeedbackOrder(read, A, "ORD-2").status === "missing");
  check("the other restaurant still finds its own", O.findFeedbackOrder(read, B, "ORD-2").status === "found");
  check("same id in two restaurants → only this restaurant's", O.findFeedbackOrder(read, A, "ORD-4").order?.restaurantSlug === A);
  check("two matches in this restaurant → ambiguous, nothing shown", O.findFeedbackOrder(read, A, "ORD-3").status === "ambiguous");
  check("missing id → missing", O.findFeedbackOrder(read, A, "ORD-404").status === "missing");
  check("id match is exact (no prefix / case match)", O.findFeedbackOrder(read, A, "ord-1").status === "missing" && O.findFeedbackOrder(read, A, "ORD-").status === "missing");
  check("bad arguments → invalid", O.findFeedbackOrder(read, "", "ORD-1").status === "invalid" && O.findFeedbackOrder(read, A, null).status === "invalid");
  check("non-array store → unreadable", O.findFeedbackOrder({ orders: [] }, A, "ORD-1").status === "unreadable" && O.findFeedbackOrder(null, A, "ORD-1").status === "unreadable");
  check("getOrderById (unscoped) WOULD return another restaurant's order — why the scoped lookup exists",
    C.getOrderById("ORD-2")?.restaurantSlug === B);

  ls.setItem("pro_order_mock_orders", "{corrupt json");
  check("corrupt JSON in storage → the existing reader gives [] → missing, no throw",
    O.findFeedbackOrder(C.getCustomerOrders(), A, "ORD-1").status === "missing");
  ls.setItem("pro_order_mock_orders", JSON.stringify({ not: "an array" }));
  check("an object instead of an array → unreadable", O.findFeedbackOrder(C.getCustomerOrders(), A, "ORD-1").status === "unreadable");
  ls.m.clear();
  check("no order store at all → missing", O.findFeedbackOrder(C.getCustomerOrders(), A, "ORD-1").status === "missing");

  const view = O.toFeedbackOrderView(found.order);
  const text = JSON.stringify(view);
  check("view carries no QR token, identity key, session or payment secrets",
    !/SECRET/.test(text) && !("qrToken" in view) && !("customerIdentityKey" in view) && !("source" in view) && !("statusHistory" in view), text);
  check("view uses the order's stored amounts (never recalculated)",
    view.subtotal === 29 && view.serviceCharge === 2.9 && view.total === 31.9 && view.items[0].unitPrice === 14.5 && view.items[0].lineTotal === 29);
  check("historical line name, qty, choices grouped, removals, add-ons and notes",
    view.items[0].name === "Truffle Pasta" && view.items[0].quantity === 2 &&
    JSON.stringify(view.items[0].choices) === JSON.stringify([{ group: "Pasta", options: ["Egg", "Fresh"] }]) &&
    JSON.stringify(view.items[0].removals) === JSON.stringify(["Onion"]) &&
    JSON.stringify(view.items[0].addOns) === JSON.stringify(["Parmesan"]) && view.items[0].notes === "Candle", view.items[0]);
  check("customer name trimmed; table, status and payment carried", view.customerName === "Lina" && view.tableNumber === 4 && view.status === "delivered" && view.paymentStatus === "paid" && view.paymentMethod.id === "card");
  const sparse = O.toFeedbackOrderView({ orderId: "ORD-9", items: "nope", subtotal: "12", total: NaN });
  check("a sparse / malformed order gives nulls and an empty item list, never invented values",
    sparse.items.length === 0 && sparse.subtotal === null && sparse.total === null && sparse.tableNumber === null && sparse.status === "", sparse);
  check("toFeedbackOrderView(null) → null", O.toFeedbackOrderView(null) === null);
  check("the source order object is not mutated", JSON.stringify(found.order) === JSON.stringify(ORDERS[0]));
  /* The two writes are this suite's own corrupt / non-array fixtures above. */
  check("reading orders never wrote storage (beyond this suite's own fixture writes)", ls.writes === writes0 + 2, { writes: ls.writes - writes0 });
  ls.setItem("pro_order_mock_orders", JSON.stringify(ORDERS));
  check("lookup is read-only: storage byte-identical after reads", (() => { C.getCustomerOrders(); O.findFeedbackOrder(C.getCustomerOrders(), A, "ORD-1"); return JSON.stringify([...ls.m]) === before; })());
}

/* ═══ 8 — Phase 128.1: search ═══════════════════════════════════════════ */
section("8 Search (128.1)");
{
  const named = [
    fb("s1", at(2026, 12, 20, 10), 5, 5, "The lamb was superb", { orderId: "ORD-0141", customerName: "Lina Haddad" }),
    fb("s2", at(2026, 12, 19, 10), 3, 2, "الطَّعامُ كان ممتازًا", { orderId: "ORD-0137", customerName: "عمر الخطيب" }),
    fb("s3", at(2026, 12, 18, 10), 4, 4, "", { orderId: "ORD-0099", customerName: "Karim" }),
    fb("s4", at(2026, 12, 17, 10), 2, 3, null, { orderId: 12345, customerName: null }),
    fb("s5", at(2026, 12, 16, 10), 3, 3, "Lina recommended it", { orderId: "ORD-0050", customerName: "Sam" }),
  ].map((e) => Object.freeze(e));
  const snap = JSON.stringify(named);
  const S = (query, over = {}) => ids(F.applyFeedbackCriteria(named, crit({ query, ...over }), NOW).items);

  check("order id, partial and case-insensitive", S("ord-014") === "s1" && S("0137") === "s2", [S("ord-014"), S("0137")]);
  check("guest name, partial and case-insensitive", S("HADD") === "s1" && S("karim") === "s3");
  check("comment text, partial", S("superb") === "s1");
  check("any one field matching is enough (name in one review, comment in another)", S("lina") === "s1,s5", S("lina"));
  check("query is trimmed and inner whitespace collapsed", S("   lamb   was ") === "s1", S("   lamb   was "));
  check("Arabic: plain letters match text written with short vowels", S("الطعام") === "s2", S("الطعام"));
  check("Arabic: the guest name matches", S("الخطيب") === "s2");
  check("Arabic with short vowels in the QUERY also matches", S("عُمر") === "s2");
  check("non-string fields (numeric order id, null name / comment) never throw and never match", S("12345") === "" && S("null") === "");
  check("empty query = no restriction", S("") === ids(F.applyFeedbackCriteria(named, crit({}), NOW).items));
  check("whitespace-only query = no restriction, and is not 'filtering'",
    S("   ") === S("") && !F.isFiltering(crit({ query: "  \t " })) && F.isDefaultCriteria(crit({ query: "   " })));
  check("a real query is filtering and not default", F.isFiltering(crit({ query: "x" })) && !F.isDefaultCriteria(crit({ query: "x" })));
  check("non-string query is treated as no search", S(null) === S("") && S(42) === S(""));
  check("search ANDs with the other criteria", S("lina", { food: "3" }) === "s5" && S("lina", { comments: "with", service: "5" }) === "s1");
  check("search ANDs with a period", S("lina", { period: "custom", from: "2026-12-20" }) === "s1");
  check("no match → empty list", S("zzz") === "");
  check("clearing the query leaves every other criterion as it was",
    (() => { const c = crit({ query: "lina", food: "3", sort: "lowest" }); const cleared = { ...c, query: "" }; return cleared.food === "3" && cleared.sort === "lowest" && S("", { food: "3" }) === "s2,s5"; })());
  check("matchesQuery mirrors the filter", F.matchesQuery(named[0], " LAMB ") && !F.matchesQuery(named[2], "lamb") && F.matchesQuery(named[2], ""));
  check("normalizeSearchText: lower-case, tashkeel and tatweel removed, non-strings → ''",
    F.normalizeSearchText("  ÀB  c ") === "àb c" && F.normalizeSearchText("مـمـتـاز") === "ممتاز" && F.normalizeSearchText("كَتَبَ") === "كتب" && F.normalizeSearchText(undefined) === "");
  check("summary and count describe the whole matched set", F.summarizeVisibleFeedback(F.applyFeedbackCriteria(named, crit({ query: "lina" }), NOW).items).count === 2);
  check("searching mutates nothing", JSON.stringify(named) === snap);
  const big = Array.from({ length: 5000 }, (_, i) => fb(`b${i}`, at(2026, 1 + (i % 12), 1 + (i % 28), i % 24), 1 + (i % 5), 1 + ((i * 3) % 5), `comment ${i} about the food`, { customerName: `Guest ${i}` }));
  const t0 = process.hrtime.bigint();
  const hits = F.applyFeedbackCriteria(big, crit({ query: "guest 49", period: "30d", sort: "highest" }), NOW).items.length;
  const ms = Number(process.hrtime.bigint() - t0) / 1e6;
  check(`5,000 reviews searched, filtered and sorted in ${ms.toFixed(1)} ms (< 150 ms)`, ms < 150 && hits >= 0, { ms, hits });
  outcomes.search = { lina: S("lina"), arabic: S("الطعام"), bigMs: Math.round(ms) };
}

/* ═══ 9 — Phase 128.1: Yesterday and This month ═════════════════════════ */
section("9 Periods: Yesterday, This month (128.1)");
{
  check("PERIODS lists the new options in order",
    JSON.stringify(F.PERIODS) === JSON.stringify(["all", "today", "yesterday", "7d", "30d", "month", "custom"]));
  const y = run(crit({ period: "yesterday" }));
  check("Yesterday: 20 Dec 23:59 in; 21 Dec 00:00 out", ids(y.items) === "y_late", ids(y.items));
  check("Yesterday window is [20 Dec 00:00, 21 Dec 00:00)",
    y.window.start.getDate() === 20 && y.window.start.getHours() === 0 && y.window.end.getDate() === 21 && y.window.end.getHours() === 0);
  const m = run(crit({ period: "month" }));
  check("This month: 1 Dec 00:00 in, 30 Nov 23:59 out, today's late review in",
    m.items.some((e) => e.id === "dec1") && !m.items.some((e) => e.id === "nov30") && m.items.some((e) => e.id === "t_late"), ids(m.items));
  check("This month = exactly the December reviews with readable dates",
    ids(m.items) === "t_late,t_mid,y_late,d6,d7,norate,badrate,dec1", ids(m.items));
  check("This month window runs from the 1st 00:00 to tomorrow 00:00",
    m.window.start.getDate() === 1 && m.window.start.getMonth() === 11 && m.window.start.getHours() === 0 && m.window.end.getDate() === 22);
  check("date windows never match unreadable dates (Yesterday, This month)",
    ![y, m].some((r) => r.items.some((e) => e.id === "legacy" || e.id === "nodate")));

  const w = (period, now) => F.periodWindow(crit({ period }), now);
  const ymd = (d) => F.toLocalYmd(d);
  const jan1 = w("yesterday", new Date(2027, 0, 1, 0, 30));
  check("Yesterday on 1 Jan rolls back to 31 Dec of the previous year", ymd(jan1.start) === "2026-12-31" && ymd(jan1.end) === "2027-01-01");
  const mJan = w("month", new Date(2027, 0, 1, 0, 0));
  check("This month at 00:00 on 1 Jan is that single day", ymd(mJan.start) === "2027-01-01" && ymd(mJan.end) === "2027-01-02");
  const leap = w("yesterday", new Date(2028, 2, 1, 9, 0));
  check("Yesterday on 1 Mar 2028 is the leap day 29 Feb", ymd(leap.start) === "2028-02-29" && ymd(leap.end) === "2028-03-01");
  const leapMonth = w("month", new Date(2028, 1, 29, 23, 59));
  check("This month on 29 Feb 2028 runs 1 Feb → 1 Mar", ymd(leapMonth.start) === "2028-02-01" && ymd(leapMonth.end) === "2028-03-01");
  const dstY = w("yesterday", new Date(2026, 9, 26, 8, 0));
  check("Yesterday across the DST change (25 Oct, 25 hours long) is still midnight to midnight",
    ymd(dstY.start) === "2026-10-25" && dstY.start.getHours() === 0 && dstY.end.getHours() === 0 &&
    dstY.end.getTime() - dstY.start.getTime() === 25 * 3600 * 1000);
  const dstM = w("month", new Date(2026, 9, 31, 12, 0));
  check("This month in October spans the DST change and starts 1 Oct 00:00", ymd(dstM.start) === "2026-10-01" && dstM.start.getHours() === 0);
  const dstItems = F.applyFeedbackCriteria(LIST, crit({ period: "yesterday" }), new Date(2026, 9, 26, 8, 0)).items;
  check("the 01:30 review on the DST day is Yesterday on 26 Oct", ids(dstItems) === "dst", ids(dstItems));
  const midnight = F.applyFeedbackCriteria(LIST, crit({ period: "yesterday" }), new Date(2026, 11, 22, 0, 0)).items;
  check("at exactly midnight, Yesterday becomes the day that just ended", ids(midnight) === "t_late,t_mid", ids(midnight));
  check("custom open-ended validation unchanged: empty / reversed / invalid",
    run(crit({ period: "custom" })).window.error === "empty" &&
    run(crit({ period: "custom", from: "2026-12-10", until: "2026-12-01" })).window.error === "reversed" &&
    run(crit({ period: "custom", from: "2026-02-29" })).window.error === "invalid");
  outcomes.periods = { yesterday: ids(y.items), month: ids(m.items) };
}

/* ═══ 10 — Phase 128.1: four sorts, star filters, comment toggle ═══════ */
section("10 Sorts and facets (128.1)");
{
  check("SORTS lists the four options", JSON.stringify(F.SORTS) === JSON.stringify(["newest", "oldest", "highest", "lowest"]));
  const oldest = run(crit({ sort: "oldest" }));
  check("Oldest first: chronological, unreadable dates still LAST",
    ids(oldest.items) === "lastyear,newyear,dst,d30,d29,nov30,dec1,badrate,norate,d7,d6,y_late,t_mid,t_late,legacy,nodate", ids(oldest.items));
  const high = run(crit({ sort: "highest" }));
  check("Highest rated: by mean, ties newest first then id, unrated last",
    ids(high.items) === "lastyear,t_late,y_late,dec1,badrate,legacy,nodate,d29,d30,nov30,dst,t_mid,d6,newyear,d7,norate", ids(high.items));
  const low = run(crit({ sort: "lowest" }));
  check("Lowest rated unchanged from Phase 128", ids(low.items) === "d7,t_mid,d6,newyear,nov30,dst,d29,d30,badrate,legacy,nodate,t_late,y_late,dec1,lastyear,norate", ids(low.items));
  check("unrated review is last in BOTH rating sorts", high.items.at(-1).id === "norate" && low.items.at(-1).id === "norate");
  const same = at(2026, 12, 10, 12, 0);
  const ties = [fb("tb", same, 4, 4), fb("ta", same, 4, 4), fb("tc", at(2026, 12, 11), 4, 4)];
  check("equal mean AND equal time → by id; newer time first",
    ids(F.sortFeedback(ties, "highest")) === "tc,ta,tb" && ids(F.sortFeedback(ties, "lowest")) === "tc,ta,tb" && ids(F.sortFeedback(ties, "oldest")) === "ta,tb,tc", [ids(F.sortFeedback(ties, "highest")), ids(F.sortFeedback(ties, "oldest"))]);
  check("every sort is independent of input order",
    F.SORTS.every((s) => ids(F.sortFeedback([...LIST].reverse(), s)) === ids(F.sortFeedback(LIST, s))));
  check("an unknown sort falls back to newest", ids(F.sortFeedback(LIST, "bogus")) === ids(F.sortFeedback(LIST, "newest")));
  check("sorting never changes the count", F.SORTS.every((s) => run(crit({ sort: s })).items.length === LIST.length));

  check("Food = 3 means exactly 3 (not 3 and up)", ids(run(crit({ food: "3" })).items) === "t_mid,d30,dst,nodate", ids(run(crit({ food: "3" })).items));
  check("Service = 5 exactly", ids(run(crit({ service: "5" })).items) === "y_late,lastyear,nodate");
  check("'all' clears a star filter", run(crit({ food: "all" })).items.length === LIST.length);
  check("activeFacetCount counts Food, Service and Comments only",
    F.activeFacetCount(crit({})) === 0 && F.activeFacetCount(crit({ food: "2", comments: "with" })) === 2 &&
    F.activeFacetCount(crit({ food: "1", service: "1", comments: "with", period: "today", query: "x", sort: "oldest" })) === 3);
  check("comment toggle on → only real comments; off → everything",
    run(crit({ comments: "with" })).items.every((e) => F.hasComment(e)) && run(crit({ comments: "all" })).items.length === LIST.length);
  check("reset to DEFAULT_CRITERIA restores search, every filter and sort",
    ids(run({ ...F.DEFAULT_CRITERIA }).items) === ids(run(crit({})).items) &&
    F.isDefaultCriteria({ ...crit({ query: "x", food: "2", sort: "oldest", period: "month" }), ...F.DEFAULT_CRITERIA }));
  check("no input record or array was mutated", JSON.stringify(LIST) === SNAPSHOT);
  outcomes.sorts = { oldest: ids(oldest.items), highest: ids(high.items) };
}

/* ═══ 11 — Phase 128.1: the summary's per-dimension denominators ════════ */
section("11 Summary with missing or invalid scores (128.1)");
{
  const r = (food, service) => ({ foodRating: food, serviceRating: service });
  const partial = F.summarizeVisibleFeedback([r(4, "x"), r(null, 2), r(5, 4)]);
  check("partially invalid: food (4+5)/2 = 4.5, service (2+4)/2 = 3, overall 3.8, count 3",
    partial.count === 3 && partial.averageFood === 4.5 && partial.averageService === 3 && partial.overall === 3.8 &&
    partial.foodRated === 2 && partial.serviceRated === 2, partial);
  const none = F.summarizeVisibleFeedback([r(null, 0), r("", true), r(6, 2.5)]);
  check("wholly invalid: both averages null, overall null, count still 3",
    none.count === 3 && none.averageFood === null && none.averageService === null && none.overall === null, none);
  const oneSide = F.summarizeVisibleFeedback([r(4, null), r(2, undefined)]);
  check("one dimension with no valid score → that average null and overall null",
    oneSide.averageFood === 3 && oneSide.averageService === null && oneSide.overall === null, oneSide);
  const empty = F.summarizeVisibleFeedback([]);
  check("empty set → count 0, nulls", empty.count === 0 && empty.averageFood === null && empty.averageService === null && empty.overall === null);
  check("non-array / junk input is safe", F.summarizeVisibleFeedback(null).count === 0 && F.summarizeVisibleFeedback([null, "x", r(5, 5)]).count === 1);
  const valid = LIST.filter((e) => F.ratingValue(e.foodRating) !== null && F.ratingValue(e.serviceRating) !== null);
  const now = F.summarizeVisibleFeedback(valid);
  const old = D.summarizeFeedback(valid);
  const oldOverall = Math.round(((old.averageFood + old.averageService) / 2) * 10) / 10;
  check("fully valid data: identical to Phase 128 (summarizeFeedback + same overall)",
    now.count === old.count && now.averageFood === old.averageFood && now.averageService === old.averageService && now.overall === oldOverall, { now, old });
  check("numeric strings that are whole 1..5 count as valid (as the filters treat them)",
    F.summarizeVisibleFeedback([r("4", "5")]).averageFood === 4);
  outcomes.summaryFix = { partial, none, all: F.summarizeVisibleFeedback(LIST) };
}

/* ═══ 12 — Phase 128.1: the order date in the details dialog ════════════ */
section("12 Order date (128.1)");
{
  const base = { orderId: "ORD-1", restaurantSlug: A, items: [] };
  const v = (createdAt) => O.toFeedbackOrderView({ ...base, createdAt }).createdAt;
  check("missing createdAt → null (the dialog omits 'Ordered')", O.toFeedbackOrderView(base).createdAt === null);
  check("null / empty / whitespace → null", v(null) === null && v("") === null && v("   ") === null);
  check("unparseable string → null", v("not-a-date") === null && v("2026-13-45T99:00") === null);
  check("0, negative, NaN, boolean, object → null (never the 1970 epoch)",
    v(0) === null && v(-5) === null && v(NaN) === null && v(true) === null && v({}) === null && v([]) === null);
  check("an invalid Date object → null", v(new Date("x")) === null);
  check("a real ISO timestamp is kept (as the same instant)", v("2026-12-21T20:05:00.000Z") === "2026-12-21T20:05:00.000Z");
  check("a valid Date / millisecond count is normalised to ISO",
    v(new Date(Date.UTC(2026, 11, 1))) === "2026-12-01T00:00:00.000Z" && v(Date.UTC(2026, 11, 1)) === "2026-12-01T00:00:00.000Z");
  check("never substitutes another date (no review date, no 'now')",
    O.toFeedbackOrderView({ ...base, createdAt: undefined, updatedAt: "2026-12-21T20:05:00.000Z" }).createdAt === null);
  check("orderTimestamp is exported and pure", typeof O.orderTimestamp === "function" && O.orderTimestamp("2026-01-01T00:00:00Z") === "2026-01-01T00:00:00.000Z");
}

/* ═══ 7 — permission the screen relies on ═══════════════════════════════ */
section("7 Access");
{
  const s = (role) => ({ restaurantSlug: A, role, name: "QA", username: `qa.${role}` });
  check("Admin has FEEDBACK_VIEW", P.can(s("admin"), P.PERMISSIONS.FEEDBACK_VIEW) === true);
  check("Cashier does not", P.can(s("cashier"), P.PERMISSIONS.FEEDBACK_VIEW) === false);
  check("Kitchen does not", P.can(s("kitchen"), P.PERMISSIONS.FEEDBACK_VIEW) === false);
  check("no session does not", P.can(null, P.PERMISSIONS.FEEDBACK_VIEW) === false);
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nFeedback management: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
