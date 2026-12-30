/**
 * Phase 131 — Overview & performance dashboard harness.
 *
 *   node tests/regression/overview.harness.mjs [--root <repo>]
 *
 * Behavioural checks on the pure pieces behind the recomposed Overview, the
 * Breakdown and the printed report:
 *   · Product Performance — full aggregation before sort and limit, line
 *     revenue only, canceled excluded, deterministic ties, share of ALL
 *     eligible line revenue, "not available" on a zero denominator, captured
 *     names kept, safe catalogue localization, never a bare id as a name;
 *   · Service Performance — first genuine Ready, unrounded mean, coverage,
 *     inclusive on-time against the FROZEN estimate, cancellation rate over
 *     recognized orders, every malformed record excluded and counted;
 *   · Live activity — the shared delayed / unpaid predicates, open calls,
 *     independence from any period, human-readable elapsed time;
 *   · the chart in Orders mode — same buckets, unplaced counts, peak per
 *     mode with earliest-wins ties, an integer count axis;
 *   · the report model — frozen product names and ranking, Paid orders,
 *     service metrics, the busiest-by-orders caption, existing fields kept;
 *   · the QA fixture — deterministic, revenue stream unchanged, a real
 *     kitchen timeline including legacy records;
 *   · composition and wiring that a pure test cannot reach, checked on the
 *     source: removed sections, live-strip destinations, Settings controls
 *     outside the draft, the prep draft never auto-committed;
 *   · EN/AR parity of the new strings;
 *   · Phase 131.1 — one name resolver (blank or the line's own id counts as
 *     missing; no id or "[object Object]" ever shown), the QA fixture's name
 *     capture, strictly chronological preparation samples, the compact
 *     Settings Operations variant and the lower Overview composition.
 *
 * Node only, no DOM: modules are imported directly; storage is an in-memory
 * stand-in that counts every write, so "writes nothing" is measured.
 */
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));

class MemStorage {
  constructor() { this.m = new Map(); this.writes = 0; }
  getItem(k) { return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this.writes++; this.m.set(k, String(v)); }
  removeItem(k) { this.writes++; this.m.delete(k); }
  clear() { this.writes++; this.m.clear(); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "sessionStorage", { value: new MemStorage(), configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });

const load = (p) => import(pathToFileURL(path.join(repoRoot, p)).href).catch((e) => { console.log(`  (load ${p}: ${e.message})`); return null; });
const src = (p) => { try { return readFileSync(path.join(repoRoot, p), "utf8"); } catch { return ""; } };
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const OM = await load("src/lib/overviewMetrics.js");
const DS = await load("src/lib/dashboardStats.js");
const CS = await load("src/lib/chartScale.js");
const OA = await load("src/lib/operationalAttention.js");
const RR = await load("src/lib/revenueReport.js");
const RC = await load("src/lib/revenueComparison.js");
const QA = await load("src/dev/qaRevenueFixture.js");
const TR = await load("src/i18n/translations.js");

let pass = 0, fail = 0;
const failures = [];
const scenarios = new Set();
let current = "";
function section(t) { current = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  scenarios.add(current);
  let ok = false;
  try { ok = typeof cond === "function" ? !!cond() : !!cond; } catch (e) { ok = false; detail = detail ?? e.message; }
  if (ok) pass++; else { fail++; failures.push(`[${current}] ${name}`); }
  let line = `${ok ? "PASS" : "FAIL"}  ${name}`;
  if (!ok && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
const near = (a, b, eps = 1e-9) => typeof a === "number" && Math.abs(a - b) < eps;

/* ── Fixture builders ───────────────────────────────────────────────── */
const T0 = Date.parse("2026-06-10T09:00:00.000Z");
const at = (min, sec = 0) => new Date(T0 + min * 60000 + sec * 1000).toISOString();
const line = (itemId, name, quantity, lineTotal) => ({ itemId, name, quantity, lineTotal });
function order(o) {
  return {
    orderId: o.id,
    restaurantSlug: "qa-harness",
    status: o.status ?? "delivered",
    createdAt: o.createdAt ?? at(0),
    paymentStatus: o.paid ? "paid" : "pending_at_table",
    paymentMethod: { id: o.method ?? "cash_at_table" },
    items: o.items ?? [],
    total: o.total ?? (o.items ?? []).reduce((s, l) => s + (l.lineTotal || 0), 0),
    statusHistory: o.history ?? [{ status: "received", at: o.createdAt ?? at(0) }],
    estimatedPrepMinutes: o.estimate === undefined ? 20 : o.estimate,
  };
}
const ready = (createdMin, readyMin, extra = {}) => order({
  status: "delivered",
  createdAt: at(createdMin),
  history: [
    { status: "received", at: at(createdMin) },
    { status: "preparing", at: at(createdMin + 1) },
    { status: "ready", at: typeof readyMin === "string" ? readyMin : at(readyMin) },
    { status: "delivered", at: at((typeof readyMin === "number" ? readyMin : createdMin) + 3) },
  ],
  ...extra,
});

/* ═══ modules ═══════════════════════════════════════════════════════════ */
section("modules load");
check("overviewMetrics.js", !!OM);
check("dashboardStats.js", !!DS);
check("chartScale.js", !!CS);
check("operationalAttention.js", !!OA);
check("revenueReport.js", !!RR);
check("qaRevenueFixture.js", !!QA);
check("translations.js", !!TR?.translations);

/* ═══ Product performance ══════════════════════════════════════════════ */
section("Product Performance — aggregation, ranking, share");
{
  const S = OM?.summarizeProductPerformance;
  /* Six cheap dishes outsell one expensive dish that sells once. */
  const orders = [
    order({ id: "p1", items: [line("a", "Alpha", 5, 10), line("b", "Bravo", 4, 8), line("c", "Charlie", 4, 8)] }),
    order({ id: "p2", items: [line("d", "Delta", 3, 6), line("e", "Echo", 3, 6), line("f", "Foxtrot", 2, 4)] }),
    order({ id: "p3", items: [line("lux", "Caviar", 1, 90)] }),
    order({ id: "p4", items: [line("a", "Alpha", 2, 4)] }),
    order({ id: "px", status: "canceled", items: [line("lux", "Caviar", 9, 810)] }),
  ];
  const byQty = S?.(orders, { by: "quantity", limit: 5 });
  const byRev = S?.(orders, { by: "revenue", limit: 5 });
  check("by quantity: the established order, limited to five", () => byQty.rows.map((r) => r.itemId).join() === "a,b,c,d,e");
  check("by revenue: full aggregation first — a one-off premium dish not in the quantity top five ranks first", () => byRev.rows[0].itemId === "lux" && !byQty.rows.some((r) => r.itemId === "lux"));
  check("the same product across orders is one row (qty and revenue summed)", () => { const a = byQty.rows.find((r) => r.itemId === "a"); return a.qty === 7 && near(a.revenue, 14); });
  check("canceled orders contribute nothing", () => byRev.rows.find((r) => r.itemId === "lux").qty === 1 && near(byRev.rows.find((r) => r.itemId === "lux").revenue, 90));
  check("share denominator is ALL eligible line revenue, not the rows shown", () => near(byQty.totalLineRevenue, 136) && near(byQty.rows[0].share, 14 / 136));
  check("ranks are 1…n in order", () => byRev.rows.map((r) => r.rank).join() === "1,2,3,4,5");
  check("revenue is the recorded lineTotal (a discounted line is not re-priced)", () => {
    const r = S([order({ id: "d1", items: [line("z", "Zed", 3, 5)] })]).rows[0];
    return near(r.revenue, 5);
  });
  check("service charge is excluded (order total above line revenue changes nothing)", () => {
    const r = S([order({ id: "s1", total: 110, items: [line("z", "Zed", 1, 100)] })]);
    return near(r.totalLineRevenue, 100) && near(r.rows[0].share, 1);
  });
  check("a product with no quantity left is not listed", () => S([order({ id: "q0", items: [line("z", "Zed", 0, 0), line("y", "Yan", 1, 2)] })]).rows.map((r) => r.itemId).join() === "y");
  check("zero line revenue → share null (not available), never NaN", () => {
    const r = S([order({ id: "zr", items: [line("free", "Water", 2, 0)] })]);
    return r.rows.length === 1 && r.rows[0].share === null && r.totalLineRevenue === 0;
  });
  check("empty period → no rows, zero totals", () => { const r = S([]); return r.rows.length === 0 && r.totalLineRevenue === 0 && r.productCount === 0; });
}

section("Product Performance — deterministic ties");
{
  const S = OM?.summarizeProductPerformance;
  const tie = [order({ id: "t1", items: [line("id-2", "Same", 2, 4), line("id-1", "Same", 2, 4), line("m", "Apple", 2, 4)] })];
  check("equal qty and revenue → name, then itemId (identical names never swap)", () => S(tie).rows.map((r) => r.itemId).join() === "m,id-1,id-2");
  check("…and the same in either input order", () => S([order({ id: "t2", items: [...tie[0].items].reverse() })]).rows.map((r) => r.itemId).join() === "m,id-1,id-2");
  check("by revenue: equal revenue → more quantity first", () => {
    const r = S([order({ id: "t3", items: [line("x", "X", 1, 10), line("y", "Y", 4, 10)] })], { by: "revenue" });
    return r.rows.map((x) => x.itemId).join() === "y,x";
  });
}

section("Product names — captured first, safe localization, never a bare id");
{
  const R = OM?.resolveProductName;
  const item = { id: "k", name: { en: "Kunafa", ar: "كنافة" } };
  check("captured name equal to a catalogue variant → shown in the reader's language", () => R({ itemId: "k", name: "Kunafa" }, item, "ar") === "كنافة" && R({ itemId: "k", name: "كنافة" }, item, "en") === "Kunafa");
  check("a renamed product keeps its historical captured name", () => R({ itemId: "k", name: "Old Kunafa" }, item, "ar") === "Old Kunafa");
  check("no captured name → the current catalogue name", () => R({ itemId: "k", name: null }, item, "en") === "Kunafa");
  check("no captured name and no catalogue item → null (caller prints 'Unavailable item')", () => R({ itemId: "k", name: null }, null, "en") === null);
  check("aggregation never promotes an id to a name", () => OM.summarizeProductPerformance([order({ id: "n", items: [line("raw_id_7", "", 1, 1)] })]).rows[0].name === null);
  check("buildProductNameMap freezes both languages", () => {
    const m = OM.buildProductNameMap([order({ id: "nm", items: [line("k", "Kunafa", 1, 3)] })], [item]);
    return m.k.en === "Kunafa" && m.k.ar === "كنافة";
  });
  check("formatShare: one decimal under 10%, whole above, null stays null", () => OM.formatShare(0.0975) === "9.8%" && OM.formatShare(0.426) === "43%" && OM.formatShare(null) === null);
}

/* ═══ Service performance ══════════════════════════════════════════════ */
section("Service Performance — preparation time");
{
  const S = OM?.summarizeServicePerformance;
  const r = S?.([ready(0, 10), ready(0, "2026-06-10T09:15:30.000Z")]);
  check("mean of createdAt → first Ready, unrounded (10 and 15.5 → 12.75)", () => near(r.prep.averageMinutes, 12.75) && r.prep.samples === 2);
  check("the FIRST Ready counts, not a later duplicate", () => {
    const o = ready(0, 10);
    o.statusHistory.push({ status: "ready", at: at(40) });
    return near(S([o]).prep.averageMinutes, 10);
  });
  check("canceled orders are not preparation samples", () => {
    const c = ready(0, 10, { status: "canceled" });
    return S([c]).prep.candidates === 0 && S([c]).prep.averageMinutes === null;
  });
  check("orders still in the kitchen are not candidates", () => S([order({ id: "k", status: "preparing", history: [{ status: "received", at: at(0) }, { status: "preparing", at: at(2) }] })]).prep.candidates === 0);
  check("a delivered legacy order with no Ready is a candidate but not a sample (coverage reported)", () => {
    const legacy = order({ id: "lg", status: "delivered", history: [{ status: "received", at: at(0) }, { status: "delivered", at: at(30) }] });
    const x = S([ready(0, 12), legacy]);
    return x.prep.samples === 1 && x.prep.candidates === 2 && x.prep.excluded.no_ready === 1 && x.prep.partial === true;
  });
  check("invalid createdAt, Ready before placement and out-of-order history are excluded", () => {
    const bad1 = ready(0, 10, { createdAt: "not a date" });
    const bad2 = ready(10, 5);
    const bad3 = ready(0, 10); bad3.statusHistory[1].at = at(20);
    const x = S([bad1, bad2, bad3]);
    return x.prep.samples === 0 && x.prep.excluded.invalid_created === 1 && x.prep.excluded.negative === 1 && x.prep.excluded.out_of_order === 1;
  });
  check("no finished orders → null, never zero", () => S([]).prep.averageMinutes === null);
}

section("Service Performance — on time and cancellation");
{
  const S = OM?.summarizeServicePerformance;
  check("exactly on the estimate is on time (inclusive)", () => S([ready(0, 20)]).onTime.onTime === 1);
  check("one second over is late", () => S([ready(0, "2026-06-10T09:20:01.000Z")]).onTime.onTime === 0);
  check("judged against the FROZEN estimate on the order", () => S([ready(0, 25, { estimate: 30 })]).onTime.onTime === 1 && S([ready(0, 25, { estimate: 20 })]).onTime.onTime === 0);
  check("no, zero or fractional estimate → not eligible (no invented promise)", () => {
    const x = S([ready(0, 5, { estimate: null }), ready(0, 5, { estimate: 0 }), ready(0, 5, { estimate: 12.5 })]);
    return x.onTime.eligible === 0 && x.onTime.percent === null && x.onTime.withoutEstimate === 3 && x.prep.samples === 3;
  });
  check("percent = on time ÷ eligible", () => near(S([ready(0, 10), ready(0, 30), ready(0, 20), ready(0, 21)]).onTime.percent, 50));
  check("cancellation = canceled ÷ all recognized orders", () => {
    const x = S([ready(0, 10), order({ id: "c", status: "canceled" }), order({ id: "r", status: "received" }), order({ id: "u", status: "mystery" })]);
    return x.cancellation.canceled === 1 && x.cancellation.recognized === 3 && x.cancellation.unrecognized === 1 && near(x.cancellation.percent, 100 / 3);
  });
  check("no recognized orders → cancellation null", () => S([order({ id: "u", status: "mystery" })]).cancellation.percent === null);
  check("formatMinutes / formatRate", () => OM.formatMinutes(12.75) === "12.8" && OM.formatMinutes(12) === "12" && OM.formatRate(8.333) === "8.3%" && OM.formatRate(42.6) === "43%" && OM.formatRate(null) === null);
}

/* ═══ Live activity ════════════════════════════════════════════════════ */
section("Live activity — shared predicates, always live");
{
  const now = T0 + 60 * 60000;
  const orders = [
    order({ id: "late", status: "preparing", createdAt: at(10), estimate: 20 }),           /* 50 min, late */
    order({ id: "fresh", status: "received", createdAt: at(55), estimate: 20 }),           /* 5 min */
    order({ id: "noest", status: "preparing", createdAt: at(0), estimate: null }),         /* never late */
    order({ id: "rdy", status: "ready", createdAt: at(30), paid: true }),
    order({ id: "old", status: "delivered", createdAt: "2026-03-01T10:00:00.000Z" }),      /* months old, unpaid */
    order({ id: "cx", status: "canceled", createdAt: at(5) }),
  ];
  const calls = [{ status: "open" }, { status: "resolved" }, { status: "open" }];
  const L = OM?.summarizeLiveActivity({ orders, staffCalls: calls, now });
  check("delayed uses isOrderDelayed against the frozen estimate", () => L.delayed === 1 && L.longestDelayMinutes === 50);
  check("ready = status ready", () => L.ready === 1);
  check("pending payments = every outstanding unpaid, non-canceled order, whatever its age", () => L.pendingPayments === 4);
  check("staff calls = open calls only", () => L.staffCalls === 2);
  check("the unpaid predicate is ONE function, shared with Live Orders", () => {
    const lo = code(src("src/screens/admin/AdminLiveOrdersScreen.jsx"));
    return typeof OA.isOutstandingUnpaid === "function" && /unpaid:\s*isOutstandingUnpaid/.test(lo);
  });
  check("the Overview feeds the strip the restaurant's own orders, never the QA fixture or the period", () => {
    const dash = code(src("src/screens/admin/AdminDashboardScreen.jsx"));
    return /summarizeLiveActivity\(\{\s*orders:\s*restaurantOrders/.test(dash);
  });
  check("formatElapsed is human-readable", () => {
    const u = { d: "d", h: "h", min: "min" };
    return OM.formatElapsed(41, u) === "41 min" && OM.formatElapsed(125, u) === "2 h 5 min" && OM.formatElapsed(120, u) === "2 h" &&
      OM.formatElapsed(74 * 1440, u) === "74 d" && OM.formatElapsed(74 * 1440 + 185, u) === "74 d 3 h" && OM.formatElapsed(null, u) === null;
  });
  check("strip destinations: delayed→active (with a hint), ready→ready, pending→unpaid, calls→staffCalls", () => {
    const s = code(src("src/screens/admin/OverviewPerformance.jsx"));
    return /ordersFilter:\s*"active"/.test(s) && /ordersFilter:\s*"ready"/.test(s) && /ordersFilter:\s*"unpaid"/.test(s) && /onNavigate\?\.\("staffCalls"\)/.test(s) && /aria-describedby/.test(s) && /delayedHint/.test(s);
  });
}

/* ═══ Chart — revenue and orders ═══════════════════════════════════════ */
section("Chart — Orders mode, peaks and the count axis");
{
  const tz = "UTC";
  const mk = (id, hour, total, status = "delivered") => order({ id, status, total, createdAt: `2026-06-10T${String(hour).padStart(2, "0")}:10:00.000Z` });
  const list = [mk("a", 12, 100), mk("b", 13, 10), mk("c", 13, 10), mk("d", 19, 10), mk("e", 19, 10), mk("x", 13, 999, "canceled"), order({ id: "bad", createdAt: "nope", total: 7 })];
  const ch = DS?.summarizeRevenueByHour(list, tz);
  const rev = OM?.chartSeries(ch, "revenue");
  const ord = OM?.chartSeries(ch, "orders");
  check("orders mode reads the same buckets (canceled excluded)", () => ord.values.find((v) => v.id === 13).value === 2 && ord.values.find((v) => v.id === 12).value === 1);
  check("an order that cannot be placed is counted as unplaced, not dropped", () => ch.unplacedOrders === 1 && ord.unplaced === 1 && near(rev.unplaced, 7));
  check("orders total = placed + unplaced = counted orders", () => ord.total === 6 && ord.total === DS.summarizeRevenue(list).countedOrders);
  check("the peak follows the mode: revenue at 12:00, orders at 13:00", () => rev.peakId === 12 && ord.peakId === 13);
  check("ties go to the EARLIEST bucket (13:00 beats 19:00 at two orders)", () => ord.peak === 2 && ord.peakId === 13);
  check("day buckets carry the count too", () => {
    const d = DS.summarizeRevenueByDayKey(list, tz, ["2026-06-09", "2026-06-10"]);
    return OM.chartSeries(d, "orders").values.find((v) => v.id === "2026-06-10").value === 5 && d.unplacedOrders === 1;
  });
  check("niceCountScale: whole-number ticks for small peaks", () => {
    const s1 = CS.niceCountScale(1), s3 = CS.niceCountScale(3);
    return s1.ticks.every(Number.isInteger) && s1.top === 1 && s3.ticks.every(Number.isInteger) && s3.top >= 3;
  });
  check("niceCountScale: larger peaks use the money ladder unchanged", () => JSON.stringify(CS.niceCountScale(180)) === JSON.stringify(CS.niceScale(180)));
  check("the money scale itself is unchanged", () => CS.niceScale(1).ticks.some((t) => !Number.isInteger(t)));
}

/* ═══ Comparison ═══════════════════════════════════════════════════════ */
section("Comparison — one engine, the in-progress rule");
{
  const ra = code(src("src/screens/admin/RevenueAnalytics.jsx"));
  check("Revenue Analytics takes buildComparison's result rather than computing its own", () => /comparison\?\.metrics/.test(ra) && !/buildComparison\(/.test(ra));
  check("an in-progress period shows the previous figure as reference, never a delta", () => /if \(inProgress\)/.test(ra) && /ov-ctx--ref/.test(ra));
  check("coverage none says so in words", () => /coverage === "none"/.test(ra) && /comparisonUnavailable/.test(ra));
  check("partial coverage is stated", () => /coverage === "partial"/.test(ra) && /comparisonPartial/.test(ra));
  check("pending stays neutral in the engine; a rising total is positive", () =>
    RC.compareMetric("pending", 20, 10, "full").tone === "neutral" && RC.compareMetric("total", 20, 10, "full").tone === "positive");
  check("no history → unavailable, never a decline", () => RC.compareMetric("total", 20, 10, "none").state === "unavailable");
}

/* ═══ Report model ═════════════════════════════════════════════════════ */
section("Report — one frozen snapshot, new sections");
{
  const tz = "UTC";
  const range = { type: "day", startKey: "2026-06-10", endKey: "2026-06-10" };
  const list = [
    ready(0, 15, { id: "r1", paid: true, items: [line("k", "Kunafa", 2, 6)], total: 6.6 }),
    ready(5, 40, { id: "r2", items: [line("lux", "Caviar", 1, 50)], total: 55 }),
    order({ id: "r3", status: "canceled", items: [line("k", "Kunafa", 5, 15)], total: 16.5 }),
  ];
  const names = { k: { en: "Kunafa", ar: "كنافة" }, lux: { en: "Caviar", ar: "كافيار" } };
  const m = RR?.buildRevenueReport({ orders: list, range, previousOrders: [], previousRange: null, previousCoverage: "none", timeZone: tz, generatedAt: new Date(T0), productNames: names });
  check("products ranked by quantity, explicitly", () => m.productRanking === "quantity" && m.products.by === "quantity" && m.products.rows[0].itemId === "k");
  check("product share is of all item line revenue", () => near(m.products.rows[0].share, 6 / 56));
  check("frozen product names travel with the model", () => m.productNames.k.ar === "كنافة");
  check("Paid orders is available", () => m.revenue.paidCount === 1);
  check("service metrics over the same frozen list", () => m.service.prep.samples === 2 && m.service.cancellation.canceled === 1 && m.service.onTime.eligible === 2 && m.service.onTime.onTime === 1);
  check("busiest by orders is in the model", () => m.ordersPeak && m.ordersPeak.peak >= 1);
  check("existing fields remain: top items, top-3 peak hours, comparison, distribution", () => Array.isArray(m.topItems) && Array.isArray(m.peakTimes) && m.peakTimes.length <= 3 && !!m.comparison && Array.isArray(m.distribution));
  check("the Overview freezes names and ranking into the snapshot at the press", () => {
    const dash = code(src("src/screens/admin/AdminDashboardScreen.jsx"));
    return /productNames:\s*buildProductNameMap\(periodOrders, catalog\)/.test(dash) && /productRanking:\s*"quantity"/.test(dash);
  });
  check("the report page prints share, Paid orders and Service Performance", () => {
    const pg = src("src/screens/admin/RevenueReportPage.jsx");
    return /formatShare\(row\.share\)/.test(pg) && /paidOrdersCount/.test(pg) && /overview\.servicePerformance/.test(pg) && /rankedByQuantity/.test(pg);
  });
  check("an open period is frozen into the model; a closed one is not", () =>
    RR.buildRevenueReport({ orders: [], range, timeZone: tz, generatedAt: new Date(T0), inProgress: true }).inProgress === true && m.inProgress === false);
  check("Breakdown and Report label an open period's full-period comparison", () => {
    const dd = code(src("src/screens/admin/DashboardDrillDown.jsx")), pg = code(src("src/screens/admin/RevenueReportPage.jsx")), dash = code(src("src/screens/admin/AdminDashboardScreen.jsx"));
    return /inProgress && comparison\.coverage !== "none"/.test(dd) && /model\.inProgress && comparison\?\.coverage !== "none"/.test(pg) &&
      /inProgress: Boolean\(period\.atCurrent\)/.test(dash) && /inProgress=\{Boolean\(period\.atCurrent\)\}/.test(dash) && /openPeriodCaveat/.test(dd) && /openPeriodCaveat/.test(pg);
  });
  check("the report page still prints Peak Times (top three)", () => /admin\.peakTimes/.test(src("src/screens/admin/RevenueReportPage.jsx")));
}

/* ═══ QA fixture ═══════════════════════════════════════════════════════ */
section("QA fixture — deterministic, revenue unchanged, real timeline");
{
  const opts = { restaurantSlug: "qa-harness", restaurantName: "QA", timeZone: "Asia/Amman", now: new Date("2026-06-10T12:00:00Z") };
  const before = ls.writes;
  const a = QA?.buildQaRevenueOrders(opts);
  const b = QA?.buildQaRevenueOrders(opts);
  check("two builds are identical", () => JSON.stringify(a.orders) === JSON.stringify(b.orders));
  check("building writes nothing", () => ls.writes === before);
  /* The revenue stream is independent of the timeline: totals, statuses,
     payment and method per order, fingerprinted. */
  const fp = (orders) => orders.map((o) => `${o.orderId}|${o.status}|${o.total}|${o.paymentStatus}|${o.paymentMethod.id}|${o.createdAt}|${o.items.map((l) => `${l.itemId}:${l.quantity}:${l.lineTotal}`).join(",")}`).join(";");
  /* Fingerprint of the Phase 130.3b fixture (commit 29d1d43) for these
     options: every revenue figure reviewed in earlier phases is unchanged. */
  const BASELINE_FP = "29d8844ea8284c0a7967cd526ae86ea8bb7648c491c1fd32786d26dab9f79c01";
  check("the revenue stream is byte-identical to the pre-131 fixture", () => a.orders.length === 78 && createHash("sha256").update(fp(a.orders)).digest("hex") === BASELINE_FP);
  check("every timeline starts with the placement", () => a.orders.every((o) => o.statusHistory[0].status === "received" && o.statusHistory[0].at === o.createdAt));
  const finished = a.orders.filter((o) => o.status === "delivered" || o.status === "ready");
  check("finished orders carry a Ready entry (most) and some legacy ones do not", () => {
    const withReady = finished.filter((o) => o.statusHistory.some((h) => h.status === "ready")).length;
    return withReady > 0 && withReady < finished.length;
  });
  check("every timeline is chronological", () => a.orders.every((o) => o.statusHistory.every((h, i, arr) => i === 0 || Date.parse(h.at) >= Date.parse(arr[i - 1].at))));
  check("canceled and received orders carry no Ready", () => a.orders.filter((o) => o.status === "canceled" || o.status === "received").every((o) => !o.statusHistory.some((h) => h.status === "ready")));
  check("Service Performance has real shape under the fixture", () => {
    const s = OM.summarizeServicePerformance(a.orders);
    return s.prep.samples > 5 && s.onTime.onTime > 0 && s.onTime.onTime < s.onTime.eligible && s.prep.partial;
  });
}

/* ═══ Composition and wiring (source) ══════════════════════════════════ */
section("Composition — what the Overview renders now");
{
  const dash = code(src("src/screens/admin/AdminDashboardScreen.jsx"));
  const render = dash.slice(dash.indexOf("<AdminLayout"));
  const seq = ['className="ov-header', "<OverviewQuickControl", "<RevenueAnalytics", 'className="ov-perf', "<ProductPerformance", "<ServicePerformance", "<LiveActivityStrip"].map((m) => render.indexOf(m));
  check("heading + quick control, Revenue Analytics, performance row, live strip — in that order", () => seq.every((v, i) => v >= 0 && (i === 0 || v > seq[i - 1])), seq);
  check("the quick control sits inside the heading row, not the topbar or sidebar", () => {
    const head = render.slice(render.indexOf('className="ov-header'), render.indexOf("</header>"));
    return head.includes("<OverviewQuickControl");
  });
  check("KPI cards, status row, Needs Attention, Operations cards and Recent orders are gone", () => !/ad-kpis|KpiCardView|StatCardView|NeedsAttentionSection|RecentOrderCard|<AcceptingOrdersCard|<BusyModeCard|admin\.recentOrders|admin\.orderStatus/.test(dash));
  check("the standalone Peak Times panel is gone from the Overview, kept in the Breakdown", () => !/PeakTimesPanel/.test(code(src("src/screens/admin/RevenueAnalytics.jsx"))) && /<PeakTimesPanel/.test(src("src/screens/admin/DashboardDrillDown.jsx")));
  check("Breakdown adds counted orders, product share and service metrics", () => {
    const dd = src("src/screens/admin/DashboardDrillDown.jsx");
    return /metric: "countedOrders"/.test(dd) && /showShare/.test(dd) && /overview\.servicePerformance/.test(dd);
  });
  check("Breakdown and Report remain two distinct actions on the same period", () => {
    const ra = src("src/screens/admin/RevenueAnalytics.jsx");
    return /onClick=\{onOpenDetail\}/.test(ra) && /onClick=\{onOpenReport\}/.test(ra);
  });
  check("the dev QA switch and badge are still offered", () => { const ra = src("src/screens/admin/RevenueAnalytics.jsx"); return /QaPreviewToggle/.test(ra) && /QaPreviewBadge/.test(ra); });
}

section("Operations — one set of controls, explicit drafts");
{
  const qc = code(src("src/screens/admin/OverviewQuickControl.jsx"));
  const ao = code(src("src/screens/admin/AcceptingOrdersCard.jsx"));
  const bm = code(src("src/screens/admin/BusyModeCard.jsx"));
  const st = code(src("src/screens/admin/AdminSettingsScreen.jsx"));
  check("the popover mounts the shared live controls", () => /<AcceptingOrdersControl /.test(qc) && /<ServiceSpeedControl /.test(qc) && /AnchoredPopover/.test(qc));
  check("the prep draft is held above the popover, so closing neither saves nor drops it", () => /usePrepDraft\(settings\)/.test(qc) && /draft=\{draft\}/.test(qc) && !/updatePrepTimeConfig|setBusyMode|setAcceptingOrdersMode/.test(qc));
  check("an unsaved draft is visible on the closed trigger and named for screen readers", () => /ovq__unsaved/.test(qc) && /prepUnsaved/.test(qc));
  check("Save validates with the existing rule; Discard restores", () => /isValidMinutes\(baseDraft\)/.test(bm) && /discard/.test(bm) && /prep\.invalidMinutes/.test(bm));
  check("capabilities gate both controls", () => /ACCEPTING_ORDERS_VIEW/.test(ao) && /ACCEPTING_ORDERS_CHANGE/.test(ao) && /BUSY_MODE_VIEW/.test(bm) && /BUSY_MODE_CHANGE/.test(bm));
  check("a write that does not take is reported, not toasted as success", () => /getAcceptingOrdersMode\(restaurant\.slug\) !== next/.test(ao) && /opsSaveFailed/.test(bm));
  /* Phase 131.1: the Settings element now carries the layout/note props on
     separate lines, so the tag is followed by a newline, not a space. */
  check("Settings mounts the same controls, outside the draft and outside Save Settings", () => /<AcceptingOrdersControl\s/.test(st) && /<ServiceSpeedControl\s/.test(st) && !/setField\("(busyModeEnabled|basePrepMinutes|busyExtraMinutes)"/.test(st));
  check("the effective state reads committed working hours (useAcceptingOrders), never the draft", () => /useAcceptingOrders\(restaurant\.slug\)/.test(ao) && !/draft\.workingHours/.test(ao));
  check("the Preview renders the same views from local state", () => {
    const sp = code(src("src/screens/admin/settings/experiences/StaffPreviews.jsx"));
    return /<QuickControlPreview/.test(sp) && /QuickControlPreview/.test(qc) && /<AcceptingOrdersControlView/.test(qc) && /<ServiceSpeedControlView/.test(qc);
  });
}

/* ═══ Phase 131.1 — a raw item id is never a product name ═══════════════ */
section("131.1 names — one resolver; blank or the line's own id counts as missing");
{
  const R = OM?.resolveProductName;
  const C = OM?.cleanProductName;
  const ID = "item_mvo5tzym9b1im";
  const cake = { id: ID, name: { en: "Chocolate Cake", ar: "كيكة شوكولاتة" } };
  check("cleanProductName: blank, whitespace and the id itself (trimmed) are missing", () => C("", ID) === null && C("   ", ID) === null && C(ID, ID) === null && C(`  ${ID} `, ID) === null);
  check("cleanProductName: localized entries are checked one by one, the rest kept", () => JSON.stringify(C({ en: ` ${ID}`, ar: " كيكة " }, ID)) === JSON.stringify({ ar: "كيكة" }) && C({ en: ID, ar: "" }, ID) === null);
  check("cleanProductName: numbers, arrays, nested objects and unknown languages are rejected", () => C(42, ID) === null && C(["Cake"], ID) === null && C({ en: { x: 1 } }, ID) === null && C({ fr: "Gâteau" }, ID) === null && C(null, ID) === null);
  check("legacy line whose captured name IS the id → catalogue name in the reader's language", () => R({ itemId: ID, name: ID }, cake, "en") === "Chocolate Cake" && R({ itemId: ID, name: ID }, cake, "ar") === "كيكة شوكولاتة");
  check("…also when the stored id carries whitespace", () => R({ itemId: ID, name: `  ${ID}\t` }, cake, "ar") === "كيكة شوكولاتة");
  check("legacy id-named line with the product gone → null (caller prints 'Unavailable item')", () => R({ itemId: ID, name: ID }, null, "en") === null && R({ itemId: ID, name: ID }, null, "ar") === null);
  check("a catalogue whose own name is the id or blank is not used", () => R({ itemId: ID, name: "" }, { id: ID, name: { en: ID, ar: "  " } }, "en") === null && R({ itemId: ID, name: null }, { id: ID, name: ID }, "ar") === null);
  check("a valid historical captured name still wins over today's catalogue name", () => R({ itemId: ID, name: "Old Cake" }, cake, "ar") === "Old Cake");
  check("a one-language catalogue name falls back through the shared helper", () => R({ itemId: ID, name: "" }, { id: ID, name: { en: "Cake" } }, "ar") === "Cake" && R({ itemId: ID, name: "" }, { id: ID, name: { ar: "كيكة" } }, "en") === "كيكة");
  check("technical-looking merchant names are kept (no broad pattern)", () => R({ itemId: ID, name: "item_special" }, cake, "en") === "item_special" && R({ itemId: ID, name: "SKU-42 Burger" }, null, "en") === "SKU-42 Burger");
  check("a localized captured name resolves per language and never as the id", () => R({ itemId: ID, name: { en: ID, ar: "كيكة" } }, null, "en") === "كيكة" && R({ itemId: ID, name: { en: "Cake", ar: "كيكة" } }, null, "ar") === "كيكة");
  check("no '[object Object]' from any shape", () => {
    const shapes = [{ en: "A" }, { x: 1 }, [], 7, true, { en: { en: "A" } }, { toString: () => "x" }];
    return shapes.every((n) => { const v = R({ itemId: ID, name: n }, null, "en"); return v === null || (typeof v === "string" && !v.includes("[object") && v !== ID); });
  });
  check("aggregation: an id-named line has name null and keeps its id only as itemId", () => {
    const r = OM.summarizeProductPerformance([order({ id: "a", items: [line(ID, ID, 2, 14)] }), order({ id: "b", items: [line(ID, ` ${ID} `, 1, 7)] })]).rows[0];
    return r.itemId === ID && r.name === null && r.qty === 3;
  });
  check("aggregation: the first valid captured name is used, later blanks do not erase it", () => OM.summarizeProductPerformance([order({ id: "a", items: [line(ID, ID, 1, 7)] }), order({ id: "b", items: [line(ID, "Chocolate Cake", 1, 7)] }), order({ id: "c", items: [line(ID, "", 1, 7)] })]).rows[0].name === "Chocolate Cake");
  check("report name map: id-named lines map to the catalogue's localized names", () => {
    const m = OM.buildProductNameMap([order({ id: "m", items: [line(ID, ID, 1, 7)] })], [cake]);
    return m[ID].en === "Chocolate Cake" && m[ID].ar === "كيكة شوكولاتة";
  });
  check("report name map: id-named lines with no catalogue never map to the id", () => {
    const m = OM.buildProductNameMap([order({ id: "m", items: [line(ID, ID, 1, 7)] })], []);
    const v = m[ID] || {};
    return v.en !== ID && v.ar !== ID && !String(v.en ?? "").includes("[object") && !String(v.ar ?? "").includes("[object");
  });
  check("report and Breakdown cells have no downstream row.name / itemId fallback", () => {
    const rp = code(src("src/screens/admin/RevenueReportPage.jsx"));
    const mt = code(src("src/screens/admin/RevenueMiniTables.jsx"));
    const op = code(src("src/screens/admin/OverviewPerformance.jsx"));
    return /resolveProductName\(row, null, language\)/.test(rp) && /overview\.unnamedItem/.test(rp)
      && !/\|\|\s*row\.name\b/.test(rp) && !/\|\|\s*row\.itemId\b/.test(rp)
      && !/row\.name\s*\|\|\s*row\.itemId/.test(mt) && !/row\.name\s*\|\|\s*row\.itemId/.test(op);
  });
}

section("131.1 names — the QA fixture records names the way a real order does");
{
  const KEY = "pro_order_menu_items:qa-harness-131-1";
  const opts = { restaurantSlug: "qa-harness-131-1", restaurantName: "QA", timeZone: "Asia/Amman", now: new Date("2026-06-10T12:00:00Z") };
  const items = (named) => [
    { id: "item_mvo5tzym9b1im", name: named ? { en: "Chocolate Cake", ar: "كيكة شوكولاتة" } : "Chocolate Cake", price: 7, categoryId: "c1" },
    { id: "item_s01", name: "Burrata & Heirloom Tomato", price: 9, categoryId: "c1" },
    { id: "item_blank", name: { en: "  ", ar: "" }, price: 5, categoryId: "c1" },
    { id: "item_selfnamed", name: { en: "item_selfnamed" }, price: 6, categoryId: "c1" },
  ];
  ls.setItem(KEY, JSON.stringify(items(true)));
  const loc = QA?.buildQaRevenueOrders(opts);
  ls.setItem(KEY, JSON.stringify(items(false)));
  const str = QA?.buildQaRevenueOrders(opts);
  ls.removeItem(KEY);
  const lines = loc.orders.flatMap((o) => o.items);
  const of = (id) => lines.filter((l) => l.itemId === id);
  check("a bilingual catalogue name is captured as its base-language string, not the id", () => of("item_mvo5tzym9b1im").length > 0 && of("item_mvo5tzym9b1im").every((l) => l.name === "Chocolate Cake"));
  check("string names are captured unchanged", () => of("item_s01").length > 0 && of("item_s01").every((l) => l.name === "Burrata & Heirloom Tomato"));
  check("blank or self-id names are captured as '' (readers show 'Unavailable item')", () => [...of("item_blank"), ...of("item_selfnamed")].length > 0 && [...of("item_blank"), ...of("item_selfnamed")].every((l) => l.name === ""));
  check("no fixture line anywhere carries its own id or an object as its name", () => lines.every((l) => typeof l.name === "string" && l.name.trim() !== String(l.itemId).trim()));
  check("only names differ: membership, timestamps, prices, statuses and the draw sequence are identical", () => {
    const strip = (orders) => JSON.stringify(orders.map((o) => ({ ...o, items: o.items.map(({ name, ...rest }) => rest) })));
    return loc.orders.length === str.orders.length && strip(loc.orders) === strip(str.orders);
  });
  check("the Overview and the report map then show the localized name", () => {
    const m = OM.buildProductNameMap(loc.orders, items(true));
    return m.item_mvo5tzym9b1im.en === "Chocolate Cake" && m.item_mvo5tzym9b1im.ar === "كيكة شوكولاتة"
      && OM.summarizeProductPerformance(loc.orders, { limit: 99 }).rows.every((r) => r.name !== r.itemId);
  });
}

/* ═══ Phase 131.1 — non-chronological preparation histories ════════════ */
section("131.1 service — a sample must be chronological through the first Ready");
{
  const P = OM?.preparationSample, S = OM?.summarizeServicePerformance;
  const T = (hm) => `2026-06-10T${hm}:00.000Z`;
  const h = (...pairs) => pairs.map(([status, at]) => ({ status, at }));
  const o = (history, extra = {}) => ({ status: "delivered", createdAt: T("09:00"), estimatedPrepMinutes: 20, statusHistory: history, ...extra });
  const bad = o(h(["received", T("09:00")], ["preparing", T("09:08")], ["preparing", T("09:05")], ["ready", T("09:10")]));
  check("Preparing 09:08 then 09:05 (both inside the window) is excluded as out_of_order", () => { const s = P(bad); return s.candidate === true && s.ok === false && s.reason === "out_of_order"; });
  check("…and the aggregate shows no average, no on-time figure, but still counts the candidate", () => {
    const x = S([bad]);
    return x.prep.averageMinutes === null && x.prep.samples === 0 && x.prep.candidates === 1 && x.prep.excluded.out_of_order === 1 && x.onTime.eligible === 0 && x.onTime.percent === null;
  });
  check("equal consecutive timestamps are allowed", () => { const s = P(o(h(["received", T("09:00")], ["preparing", T("09:00")], ["ready", T("09:12")], ["delivered", T("09:12")]))); return s.ok && s.elapsedMs === 12 * 60000; });
  check("a fully chronological history is a sample with the exact elapsed time", () => { const s = P(o(h(["received", T("09:00")], ["preparing", T("09:03")], ["ready", T("09:14")]))); return s.ok && s.elapsedMs === 14 * 60000 && s.estimate === 20; });
  check("a malformed prefix is not rescued by a later valid Ready (no fallback, no sorting)", () => {
    const s = P(o(h(["received", T("09:00")], ["preparing", T("09:08")], ["preparing", T("09:05")], ["ready", T("09:10")], ["ready", T("09:30")])));
    return !s.ok && s.reason === "out_of_order";
  });
  check("entries after the first Ready do not void a sound sample", () => {
    const s = P(o(h(["received", T("09:00")], ["ready", T("09:10")], ["delivered", "garbage"], ["preparing", T("08:00")])));
    return s.ok && s.elapsedMs === 10 * 60000;
  });
  check("missing Ready → candidate without a sample (no_ready)", () => { const s = P(o(h(["received", T("09:00")], ["delivered", T("09:30")]))); return s.candidate && !s.ok && s.reason === "no_ready"; });
  check("Ready before creation → negative", () => P(o(h(["received", T("09:00")], ["ready", T("08:50")]))).reason === "negative");
  check("an unparsable stamp before Ready → out_of_order; an unparsable Ready → invalid_ready", () => P(o(h(["received", T("09:00")], ["preparing", "nope"], ["ready", T("09:10")]))).reason === "out_of_order" && P(o(h(["received", T("09:00")], ["ready", "nope"]))).reason === "invalid_ready");
  check("an invalid Date object never throws (createdAt or Ready)", () => {
    const a = P(o(h(["ready", T("09:10")]), { createdAt: new Date("nope") }));
    const b = P(o([{ status: "received", at: T("09:00") }, { status: "ready", at: new Date("nope") }]));
    return a.reason === "invalid_created" && b.reason === "invalid_ready";
  });
  check("a valid Date object is read exactly", () => P(o(h(["ready", T("09:10")]), { createdAt: new Date(T("09:00")) })).elapsedMs === 10 * 60000);
  check("on time uses the frozen positive estimate only, inclusive to the second", () => {
    const at = (m, s) => `2026-06-10T09:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}.000Z`;
    const mk = (m, s, est) => o(h(["received", T("09:00")], ["ready", at(m, s)]), { estimatedPrepMinutes: est });
    const x = S([mk(20, 0, 20), mk(20, 1, 20), mk(5, 0, -5), mk(5, 0, "20"), mk(5, 0, undefined)]);
    return x.onTime.eligible === 2 && x.onTime.onTime === 1 && x.onTime.withoutEstimate === 3 && x.prep.samples === 5;
  });
  check("mixed cohort: coverage is reported, malformed and legacy records excluded", () => {
    const good = o(h(["received", T("09:00")], ["ready", T("09:10")]));
    const legacy = o(h(["received", T("09:00")], ["delivered", T("09:40")]));
    const x = S([good, bad, legacy]);
    return x.prep.samples === 1 && x.prep.candidates === 3 && x.prep.partial === true && x.prep.excluded.out_of_order === 1 && x.prep.excluded.no_ready === 1 && near(x.prep.averageMinutes, 10);
  });
  check("the cancellation denominator is unchanged by malformed histories", () => {
    const x = S([bad, o(h(["received", T("09:00")], ["ready", T("09:10")])), { ...bad, status: "canceled" }]);
    return x.cancellation.recognized === 3 && x.cancellation.canceled === 1 && near(x.cancellation.percent, 100 / 3);
  });
}

/* ═══ Phase 131.1 — composition ═══════════════════════════════════════ */
section("131.1 composition — Settings Operations and the lower Overview");
{
  const st = code(src("src/screens/admin/AdminSettingsScreen.jsx"));
  const qc = code(src("src/screens/admin/OverviewQuickControl.jsx"));
  const bm = code(src("src/screens/admin/BusyModeCard.jsx"));
  const css = src("src/theme/global.css");
  const dash = code(src("src/screens/admin/AdminDashboardScreen.jsx"));
  const perf = code(src("src/screens/admin/OverviewPerformance.jsx"));
  check("Settings mounts the compact Settings variant with its note wired to the group", () => /<ServiceSpeedControl[^>]*layout="settings"/.test(st) && /noteId="st-live-hint"/.test(st) && /aria-describedby="st-live-hint"/.test(st) && /overview\.opsSaveNote/.test(st));
  check("Settings has no separate 'Live controls' heading or hint paragraph any more", () => { const live = st.slice(st.indexOf("sto__live"), st.indexOf("sto__live") + 900); return !/<h3/.test(live) && !/liveControlsHint/.test(live); });
  check("the popover keeps the default variant (no layout prop)", () => /<ServiceSpeedControl /.test(qc) && !/layout=/.test(qc));
  check("the Settings variant: short labels, Save disabled when clean, actions row while dirty", () => /layout === "settings"/.test(bm) && /overview\.basePrepShort/.test(bm) && /overview\.busyExtraShort/.test(bm) && /disabled=\{!fields\.isDirty\}/.test(bm) && /is-dirty/.test(bm));
  check("no fixed height, max-height, clipping or nested scroll on the Operations controls", () => {
    const rules = css.match(/\.(sto__live|ops-speed--settings|ops-speed__fields--save|sto__biz|ops-speed__note)[^{]*\{[^}]*\}/g) || [];
    return rules.length >= 5 && rules.every((r) => !/(^|[;{\s])(height|max-height|overflow(-y)?)\s*:/.test(r.slice(r.indexOf("{"))));
  });
  check("the 44px floor applies to the Settings variant's buttons on coarse pointers", () => /\.ops-speed--settings \.btn\{min-height:44px\}/.test(css));
  check("Product on one side; Service then Live stacked on the other", () => {
    const r = dash.slice(dash.indexOf('className="ov-lower'));
    const side = r.indexOf('className="ov-perf__side"');
    const seq = ["<ProductPerformance", 'className="ov-perf__side"', "<ServicePerformance", "<LiveActivityStrip"].map((m) => r.indexOf(m));
    return side > 0 && seq.every((v, i) => v >= 0 && (i === 0 || v > seq[i - 1]));
  });
  check("the live strip states 'right now' and is told when the QA preview is on", () => /qaPreview=\{qaPreview\.active\}/.test(dash) && /overview\.liveNowQa/.test(perf) && /overview\.liveNow"/.test(perf));
  check("responsive composition: stack < 640, two columns with Live spanning, side stack ≥ 940", () => /@container ovlower \(min-width:640px\)/.test(css) && /@container ovlower \(min-width:940px\)/.test(css) && /\.ov-perf \.ov-live\{grid-column:1 \/ -1\}/.test(css));
  check("new strings exist in both languages", () => ["opsSaveNote", "basePrepShort", "busyExtraShort", "liveNowQa", "unnamedItem"].every((k) => TR?.translations?.en?.overview?.[k] && /[\u0600-\u06FF]/.test(TR?.translations?.ar?.overview?.[k] || "")));
}

/* ═══ i18n ═════════════════════════════════════════════════════════════ */
section("Translations — the overview namespace in both languages");
{
  const en = TR?.translations?.en?.overview || {};
  const ar = TR?.translations?.ar?.overview || {};
  const ek = Object.keys(en).sort(), ak = Object.keys(ar).sort();
  check("EN and AR hold the same keys", () => ek.length > 40 && JSON.stringify(ek) === JSON.stringify(ak), { onlyEn: ek.filter((k) => !ak.includes(k)), onlyAr: ak.filter((k) => !ek.includes(k)) });
  check("no empty strings", () => ek.every((k) => typeof en[k] === "string" && en[k].trim() && typeof ar[k] === "string" && ar[k].trim()));
  check("Arabic strings are Arabic", () => ["title", "productPerformance", "servicePerformance", "liveActivity", "avgPrepTime"].every((k) => /[\u0600-\u06FF]/.test(ar[k] || "")));
  check("placeholders survive translation", () => ek.every((k) => (en[k].match(/\{\w+\}/g) || []).sort().join() === (ar[k].match(/\{\w+\}/g) || []).sort().join()));
}

console.log(`\nOverview & performance: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) {
  console.log("\nFailures:");
  for (const f of failures) console.log(`  · ${f}`);
  process.exit(1);
}
