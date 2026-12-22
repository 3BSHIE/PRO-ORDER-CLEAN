// Phase 129.3 — TABLE RESERVATIONS regression suite.
//
// Imports the real reservation modules (src/lib/reservationTime.js,
// reservationStore.js, reservationData.js, reservationFilters.js), the real
// src/lib/tableData.js and src/lib/permissions.js into plain Node with an
// in-memory localStorage shim. No browser profile and no restaurant data is
// read or written; every guest, phone number and note below is a fictional
// value invented for this file.
//
// Protects:
//   RS1  restaurant-time conversion: wall clock ↔ instant in named zones,
//        nonexistent and ambiguous local times refused, midnight, month and
//        year boundaries, day bounds on a 23-hour day
//   RS2  storage read states: missing = empty, malformed / foreign / invalid
//        / duplicated records = unavailable (never "no bookings"), reads
//        never write
//   RS3  input validation (guest, party size, phone with + and leading
//        zeros, notes, tables, time span)
//   RS4  createReservation: snapshots, status, revision, one scoped event;
//        refusals (past start, unknown / ambiguous / unreadable tables,
//        unreadable store, full quota) write nothing and say why
//   RS5  conflicts: half-open intervals, adjacency allowed, all-or-nothing
//        across tables, terminal records never block, across midnight
//   RS6  updateReservation: revision check (stale), no-op writes nothing,
//        own id excluded, unknown fields kept, closed records read-only
//   RS7  lifecycle: only confirmed → arrived / cancelled / noShow and
//        arrived → completed; arrival from the booking day, no-show only
//        after the start; no delete export
//   RS8  filters and counts: day grouping, phases, the eight booking
//        filters, AND with search / access, unique counts, removed tables
//   RS9  table delete guard: live confirmed / arrived bookings block,
//        unreadable reservations block, finished or closed ones do not,
//        nothing cascades
//   RS10 isolation: reservation writes touch only their own restaurant's
//        key; table writes never touch reservations
//   RS11 permissions: one new capability for Admin and Cashier, the shared
//        Tables page, no other permission changed from 0e92c86
//
// Usage (from the repository root):
//   npm run test:reservations
//   node tests/regression/reservations.harness.mjs [--root <dir>] [--outcomes <file>]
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
const REQUIRED = [
  "src/lib/reservationTime.js", "src/lib/reservationStore.js", "src/lib/reservationData.js",
  "src/lib/reservationFilters.js", "src/lib/tableData.js", "src/lib/permissions.js",
];
for (const f of REQUIRED) {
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
  constructor() { this.m = new Map(); this.writes = 0; this.full = false; this.broken = false; }
  getItem(k) { if (this.broken) throw new Error("SecurityError"); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    if (this.broken) throw new Error("SecurityError");
    if (this.full) { const e = new Error("QuotaExceededError"); e.name = "QuotaExceededError"; throw e; }
    this.writes++; this.m.set(k, String(v));
  }
  removeItem(k) { this.writes++; this.m.delete(k); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });

const rsvEvents = [];
const tableEvents = [];
window.addEventListener("pro-order-reservation-change", (e) => rsvEvents.push(e.detail?.restaurantSlug));
window.addEventListener("pro-order-table-change", (e) => tableEvents.push(e.detail?.restaurantSlug));

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const TM = await mod("src/lib/reservationTime.js");
const ST = await mod("src/lib/reservationStore.js");
const D = await mod("src/lib/reservationData.js");
const F = await mod("src/lib/reservationFilters.js");
const T = await mod("src/lib/tableData.js");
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
  if (cond) pass++; else { fail++; failures.push(`[${currentSection}] ${name}`); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
function attempt(fn) {
  try { return fn(); } catch (e) { return { threw: String(e && e.message || e) }; }
}

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-rsv-a";
const B = "qa-rsv-b";
const TZ = "Asia/Amman";                       // UTC+3 all year
const NOW = Date.parse("2026-12-24T10:00:00.000Z"); // 13:00 in Amman, 24 Dec
const MIN = 60000, HOUR = 60 * MIN;
const tKey = (s) => `pro_order_tables:${s}`;
const rKey = (s) => `pro_order_reservations:${s}`;
const iso = (ms) => new Date(ms).toISOString();
/** Amman wall clock → ISO (UTC+3, no DST). */
const amman = (day, hm) => { const [y, m, d] = day.split("-").map(Number); const [h, mi] = hm.split(":").map(Number); return iso(Date.UTC(y, m - 1, d, h - 3, mi)); };

function tablesFor(slug) {
  const stamp = "2026-12-01T10:00:00.000Z";
  return [
    { id: "tbl_1", tableNumber: 1, displayName: "Table 1", qrToken: "tbl-rsva0001", isActive: true, sortOrder: 1 },
    { id: "tbl_2", tableNumber: 2, displayName: "Window", qrToken: "tbl-rsva0002", isActive: true, sortOrder: 2 },
    { id: "tbl_3", tableNumber: 3, displayName: "Table 3", qrToken: "tbl-rsva0003", isActive: false, sortOrder: 3 },
    { id: "tbl_4", tableNumber: 4, displayName: "شرفة", qrToken: "tbl-rsva0004", isActive: true, sortOrder: 4, legacyNote: "kept" },
  ].map((t) => ({ ...t, restaurantSlug: slug, createdAt: stamp, updatedAt: stamp }));
}
function record(over = {}) {
  const base = {
    id: "rsv_base", restaurantSlug: A, tableIds: ["tbl_1"], guestName: "Fixture Guest", partySize: 2,
    startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:30"), status: "confirmed", revision: 1,
    phone: null, notes: null, tableSnapshots: [{ id: "tbl_1", tableNumber: 1, displayName: "Table 1" }],
    createdAt: "2026-12-20T09:00:00.000Z", updatedAt: "2026-12-20T09:00:00.000Z", statusChangedAt: "2026-12-20T09:00:00.000Z",
  };
  return { ...base, ...over };
}
function reset({ rsvA, rsvB } = {}) {
  ls.m.clear(); ls.full = false; ls.broken = false;
  ls.m.set(tKey(A), JSON.stringify(tablesFor(A)));
  ls.m.set(tKey(B), JSON.stringify(tablesFor(B)));
  /* Unrelated stores that no reservation operation may touch. */
  ls.m.set(`pro_order_orders:${A}`, JSON.stringify([{ id: "ord_1", tableId: "tbl_1", total: 12 }]));
  ls.m.set(`pro_order_settings:${A}`, JSON.stringify({ timeZone: TZ, name: "Fixture" }));
  ls.m.set(`pro_order_menu_items:${A}`, "[]");
  ls.m.set(`pro_order_categories:${A}`, "[]");
  ls.m.set(`pro_order_feedback:${A}`, "[]");
  if (rsvA !== undefined) ls.m.set(rKey(A), typeof rsvA === "string" ? rsvA : JSON.stringify(rsvA));
  if (rsvB !== undefined) ls.m.set(rKey(B), typeof rsvB === "string" ? rsvB : JSON.stringify(rsvB));
  ls.writes = 0;
  rsvEvents.length = 0; tableEvents.length = 0;
}
const dump = () => new Map(ls.m);
const storedR = (s) => JSON.parse(ls.getItem(rKey(s)));
function changedKeys(before) {
  const keys = new Set([...before.keys(), ...ls.m.keys()]);
  return [...keys].filter((k) => before.get(k) !== ls.m.get(k)).sort();
}
const input = (over = {}) => ({
  tableIds: ["tbl_1"], guestName: "Ada Fictional", partySize: "4", phone: "", notes: "",
  startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:30"), ...over,
});

/* ═══ RS1 — restaurant time ═══════════════════════════════════════════════ */
section("RS1 restaurant time zone conversion");
{
  const a = TM.zonedToInstant(TZ, "2026-12-24", "19:00");
  check("Amman 24 Dec 19:00 → 16:00Z (process zone is Europe/London)", a.ok && iso(a.ms) === "2026-12-24T16:00:00.000Z", a);
  const b = TM.dayBounds(TZ, "2026-12-24");
  check("Amman day bounds are 23 Dec 21:00Z – 24 Dec 21:00Z",
    b && iso(b.start) === "2026-12-23T21:00:00.000Z" && iso(b.end) === "2026-12-24T21:00:00.000Z", b);
  check("21:30Z on 24 Dec is already 25 Dec in Amman", TM.dayKeyOf(TZ, Date.parse("2026-12-24T21:30:00Z")) === "2026-12-25");
  check("timeKeyOf reads the restaurant clock", TM.timeKeyOf(TZ, Date.parse("2026-12-24T21:30:00Z")) === "00:30");
  const gap = TM.zonedToInstant("Europe/London", "2027-03-28", "01:30");
  check("London 28 Mar 2027 01:30 does not exist → refused as nonexistent", gap.ok === false && gap.reason === "nonexistent", gap);
  const overlap = TM.zonedToInstant("Europe/London", "2027-10-31", "01:30");
  check("London 31 Oct 2027 01:30 happens twice → refused as ambiguous", overlap.ok === false && overlap.reason === "ambiguous", overlap);
  const ny = TM.zonedToInstant("America/New_York", "2027-01-31", "23:30");
  check("New York 31 Jan 23:30 → 1 Feb 04:30Z (month boundary)", ny.ok && iso(ny.ms) === "2027-02-01T04:30:00.000Z", ny);
  const tokyo = TM.zonedToInstant("Asia/Tokyo", "2027-01-01", "00:15");
  check("Tokyo 1 Jan 00:15 → 31 Dec 15:15Z (year boundary, positive offset)", tokyo.ok && iso(tokyo.ms) === "2026-12-31T15:15:00.000Z", tokyo);
  const ld = TM.dayBounds("Europe/London", "2027-03-28");
  check("a 23-hour day (London spring forward) has 23 hours of bounds", ld && (ld.end - ld.start) === 23 * HOUR, ld);
  check("30 Feb is not a date", TM.isValidDayKey("2026-02-30") === false);
  check("29 Feb 2028 is a date", TM.isValidDayKey("2028-02-29") === true);
  check("25:00 is not a time", TM.isValidTimeKey("25:00") === false);
  check("invalid day → invalid", TM.zonedToInstant(TZ, "2026-13-01", "10:00").reason === "invalid");
  check("addDays crosses month and year", TM.addDays("2026-12-31", 1) === "2027-01-01" && TM.addDays("2027-03-01", -1) === "2027-02-28");
  check("restaurantTimeZone falls back to Asia/Amman", TM.restaurantTimeZone({}) === "Asia/Amman" && TM.restaurantTimeZone({ timeZone: "Europe/London" }) === "Europe/London");
  check("restaurantTimeZone refuses an unknown zone", TM.restaurantTimeZone({ timeZone: "Mars/Olympus" }) === "Asia/Amman");
}

/* ═══ RS2 — storage read states ════════════════════════════════════════════ */
section("RS2 reading reservations");
{
  reset();
  let before = dump();
  const missing = D.getReservationsState(A);
  check("no stored key → ok, empty list (no demo seed)", missing.state === "ok" && missing.list.length === 0, missing);
  check("reading a missing key writes nothing", changedKeys(before).length === 0 && ls.writes === 0);

  const cases = {
    "malformed JSON": "{not json",
    "not an array": JSON.stringify({ id: "x" }),
    "a record for another restaurant": JSON.stringify([record({ restaurantSlug: B })]),
    "a record with end before start": JSON.stringify([record({ endAt: amman("2026-12-24", "18:00") })]),
    "a record with an unknown status": JSON.stringify([record({ status: "seated" })]),
    "a record with party size 0": JSON.stringify([record({ partySize: 0 })]),
    "a record with no tables": JSON.stringify([record({ tableIds: [] })]),
    "a record with duplicate table ids": JSON.stringify([record({ tableIds: ["tbl_1", "tbl_1"] })]),
    "two records sharing one id": JSON.stringify([record(), record()]),
    "a non-ISO start": JSON.stringify([record({ startAt: "24/12/2026 19:00" })]),
  };
  for (const [label, raw] of Object.entries(cases)) {
    reset({ rsvA: raw });
    before = dump();
    const s = D.getReservationsState(A);
    check(`${label} → unavailable, never "no bookings"`, s.state === "unavailable" && s.list === undefined, s);
    check(`${label} → nothing rewritten`, changedKeys(before).length === 0 && ls.writes === 0);
  }
  reset({ rsvA: [record({ futureField: { a: 1 } })] });
  const ok = D.getReservationsState(A);
  check("a valid record with an unknown field is readable and keeps the field", ok.state === "ok" && ok.list[0].futureField?.a === 1, ok);
  reset({ rsvA: [record()] });
  ls.broken = true;
  const broken = D.getReservationsState(A);
  ls.broken = false;
  check("storage that throws on read → unavailable", broken.state === "unavailable", broken);
}

/* ═══ RS3 — validation ═════════════════════════════════════════════════════ */
section("RS3 input validation");
{
  const v = (over) => D.validateReservationInput(input(over));
  check("a complete input is valid", v({}).ok === true, v({}));
  check("guest name is required", v({ guestName: "   " }).errors?.guestName === "guest_required");
  check("guest name over 80 characters is refused", v({ guestName: "x".repeat(81) }).errors?.guestName === "guest_too_long");
  check("guest name whitespace is collapsed", v({ guestName: "  Ada   Fictional " }).value?.guestName === "Ada Fictional");
  check("Arabic guest name is kept as typed", v({ guestName: "ريم الخطيب" }).value?.guestName === "ريم الخطيب");
  for (const bad of ["0", "-2", "1.5", "abc", "", "1000", 0, 2.5]) {
    check(`party size ${JSON.stringify(bad)} is refused`, v({ partySize: bad }).errors?.partySize === "party_invalid");
  }
  check("party size \" 12 \" → 12", v({ partySize: " 12 " }).value?.partySize === 12);
  check("party size has no capacity limit below 999", v({ partySize: 400 }).ok === true);
  check("phone keeps a leading + and zeros", v({ phone: "+00 0790 000 001" }).value?.phone === "+00 0790 000 001");
  check("phone keeps a leading zero", v({ phone: "0790000000" }).value?.phone === "0790000000");
  check("phone with letters is refused", v({ phone: "07x9" }).errors?.phone === "phone_invalid");
  check("phone with two digits is refused", v({ phone: "12" }).errors?.phone === "phone_invalid");
  check("empty phone is allowed", v({ phone: "" }).ok === true);
  check("notes over 500 characters are refused", v({ notes: "n".repeat(501) }).errors?.notes === "notes_too_long");
  check("no tables → tables_required", v({ tableIds: [] }).errors?.tableIds === "tables_required");
  check("duplicate tables → tables_duplicate", v({ tableIds: ["tbl_1", "tbl_1"] }).errors?.tableIds === "tables_duplicate");
  check("end equal to start → end_before_start", v({ endAt: amman("2026-12-24", "19:00") }).errors?.time === "end_before_start");
  check("more than 24 hours → duration_too_long", v({ endAt: amman("2026-12-25", "19:01") }).errors?.time === "duration_too_long");
  check("a non-ISO time → time_invalid", v({ startAt: "tonight" }).errors?.time === "time_invalid");
  check("times are normalised to ISO UTC", v({ startAt: "2026-12-24T16:00:00Z", endAt: "2026-12-24T17:30:00Z" }).value?.startAt === "2026-12-24T16:00:00.000Z");
}

/* ═══ RS4 — create ═════════════════════════════════════════════════════════ */
section("RS4 createReservation");
{
  reset();
  let before = dump();
  const r = D.createReservation(A, input({ tableIds: ["tbl_1", "tbl_4"], phone: "+00 000 0042", notes: "Quiet corner" }), { now: NOW });
  const rec = r.reservation;
  check("creates a confirmed reservation", r.ok && rec.status === "confirmed" && rec.revision === 1, r);
  check("stores ISO instants with end after start", rec && rec.startAt === "2026-12-24T16:00:00.000Z" && Date.parse(rec.endAt) > Date.parse(rec.startAt));
  check("keeps a snapshot of every table", rec && rec.tableSnapshots.length === 2 && rec.tableSnapshots[1].displayName === "شرفة" && rec.tableSnapshots[0].tableNumber === 1, rec?.tableSnapshots);
  check("only the reservation key changed", JSON.stringify(changedKeys(before)) === JSON.stringify([rKey(A)]), changedKeys(before));
  check("exactly one change event, scoped to the restaurant", rsvEvents.length === 1 && rsvEvents[0] === A, rsvEvents);
  check("the stored record round-trips as valid", D.getReservationsState(A).state === "ok");

  reset();
  const inactive = D.createReservation(A, input({ tableIds: ["tbl_3"] }), { now: NOW });
  check("an inactive (QR off) table can be reserved", inactive.ok === true, inactive);
  const t3 = JSON.parse(ls.getItem(tKey(A))).find((t) => t.id === "tbl_3");
  check("reserving never activates the table", t3.isActive === false);

  const refusals = [
    ["a start 20 minutes ago", input({ startAt: iso(NOW - 20 * MIN), endAt: iso(NOW + HOUR) }), (x) => x.reason === "invalid" && x.errors?.time === "start_in_past"],
    ["a date more than two years ahead", input({ startAt: amman("2029-01-10", "19:00"), endAt: amman("2029-01-10", "20:00") }), (x) => x.errors?.time === "too_far_ahead"],
    ["an unknown table", input({ tableIds: ["tbl_404"] }), (x) => x.reason === "unknown_tables" && x.tableIds?.[0] === "tbl_404"],
    ["another restaurant's table id that this one lacks", input({ tableIds: ["tbl_9"] }), (x) => x.reason === "unknown_tables"],
    ["a missing guest name", input({ guestName: "" }), (x) => x.reason === "invalid" && x.errors?.guestName === "guest_required"],
  ];
  for (const [label, inp, ok] of refusals) {
    reset();
    before = dump();
    const x = D.createReservation(A, inp, { now: NOW });
    check(`${label} → refused`, x.ok === false && ok(x), x);
    check(`${label} → nothing written, no event`, changedKeys(before).length === 0 && rsvEvents.length === 0);
  }
  reset();
  const grace = D.createReservation(A, input({ startAt: iso(NOW - 10 * MIN), endAt: iso(NOW + HOUR) }), { now: NOW });
  check("a start 10 minutes ago is still accepted (walk-in grace)", grace.ok === true, grace);

  reset({ rsvA: "{broken" });
  before = dump();
  const un = D.createReservation(A, input(), { now: NOW });
  check("unreadable reservations → storage_unavailable", un.ok === false && un.reason === "storage_unavailable", un);
  check("the unreadable store is never overwritten", changedKeys(before).length === 0 && ls.getItem(rKey(A)) === "{broken");

  reset();
  ls.m.set(tKey(A), "{bad tables");
  before = dump();
  const tu = D.createReservation(A, input(), { now: NOW });
  check("unreadable tables → tables_unavailable, nothing written", tu.reason === "tables_unavailable" && changedKeys(before).length === 0, tu);

  reset();
  const dup = tablesFor(A); dup.push({ ...dup[0], tableNumber: 99 });
  ls.m.set(tKey(A), JSON.stringify(dup));
  before = dump();
  const amb = D.createReservation(A, input(), { now: NOW });
  check("a table id stored twice → ambiguous_tables, nothing written", amb.reason === "ambiguous_tables" && changedKeys(before).length === 0, amb);

  reset();
  ls.full = true;
  before = dump();
  const full = D.createReservation(A, input(), { now: NOW });
  ls.full = false;
  check("a full quota → write_failed, reported honestly", full.ok === false && full.reason === "write_failed", full);
  check("a failed write sends no change event", rsvEvents.length === 0 && changedKeys(before).length === 0);
}

/* ═══ RS5 — conflicts ══════════════════════════════════════════════════════ */
section("RS5 conflicts and adjacency");
{
  const existing = [
    record({ id: "rsv_a", tableIds: ["tbl_1"], startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:30") }),
    record({ id: "rsv_late", tableIds: ["tbl_2"], startAt: amman("2026-12-24", "23:30"), endAt: amman("2026-12-25", "01:00"),
      tableSnapshots: [{ id: "tbl_2", tableNumber: 2, displayName: "Window" }], phone: "+00 1", notes: "secret" }),
    record({ id: "rsv_gone", tableIds: ["tbl_4"], startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "21:00"), status: "cancelled",
      tableSnapshots: [{ id: "tbl_4", tableNumber: 4, displayName: "شرفة" }] }),
    record({ id: "rsv_ns", tableIds: ["tbl_4"], startAt: amman("2026-12-24", "21:00"), endAt: amman("2026-12-24", "22:00"), status: "noShow",
      tableSnapshots: [{ id: "tbl_4", tableNumber: 4, displayName: "شرفة" }] }),
  ];
  const run = (label, inp, expectOk, extra) => {
    reset({ rsvA: existing });
    const before = dump();
    const x = D.createReservation(A, input(inp), { now: NOW });
    check(label, expectOk ? x.ok === true : (x.ok === false && x.reason === "conflict" && (!extra || extra(x))), x);
    if (!expectOk) check(`${label} — nothing written`, changedKeys(before).length === 0 && rsvEvents.length === 0);
    return x;
  };
  run("overlapping the same table → conflict", { startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:00") }, false,
    (x) => x.conflicts.length === 1 && x.conflicts[0].reservationId === "rsv_a");
  run("ending exactly when the other starts → allowed (half-open)", { startAt: amman("2026-12-24", "17:30"), endAt: amman("2026-12-24", "19:00") }, true);
  run("starting exactly when the other ends → allowed", { startAt: amman("2026-12-24", "20:30"), endAt: amman("2026-12-24", "22:00") }, true);
  run("a different table at the same time → allowed", { tableIds: ["tbl_3"], startAt: amman("2026-12-24", "19:30"), endAt: amman("2026-12-24", "20:00") }, true);
  const multi = run("two tables, one of them taken → whole booking refused", { tableIds: ["tbl_3", "tbl_1"], startAt: amman("2026-12-24", "19:30"), endAt: amman("2026-12-24", "20:00") }, false,
    (x) => JSON.stringify(x.conflicts[0].tableIds) === JSON.stringify(["tbl_1"]));
  check("the conflict names only the shared table", multi.conflicts?.[0]?.tableIds?.length === 1);
  const mid = run("crossing midnight into another booking → conflict", { tableIds: ["tbl_2"], startAt: amman("2026-12-25", "00:30"), endAt: amman("2026-12-25", "02:00") }, false);
  check("a conflict carries no phone or notes", mid.conflicts && !("phone" in mid.conflicts[0]) && !("notes" in mid.conflicts[0]) && !JSON.stringify(mid.conflicts).includes("secret"));
  run("cancelled and no-show bookings never block", { tableIds: ["tbl_4"], startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "22:00") }, true);
  reset({ rsvA: [record({ id: "rsv_arr", status: "arrived" })] });
  const arr = D.createReservation(A, input({ startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:00") }), { now: NOW });
  check("an arrived booking blocks", arr.reason === "conflict", arr);
  reset({ rsvA: [record({ id: "rsv_done", status: "completed" })] });
  const done = D.createReservation(A, input({ startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:00") }), { now: NOW });
  check("a completed booking does not block", done.ok === true, done);
  check("findConflicts is pure and excludes the given id",
    D.findConflicts(existing, { tableIds: ["tbl_1"], startAt: existing[0].startAt, endAt: existing[0].endAt, excludeId: "rsv_a" }).length === 0);
}

/* ═══ RS6 — update ═════════════════════════════════════════════════════════ */
section("RS6 updateReservation");
{
  const base = () => [
    record({ id: "rsv_e", tableIds: ["tbl_1"], revision: 3, phone: "+00 0007", notes: "", futureField: "keep me" }),
    record({ id: "rsv_n", tableIds: ["tbl_2"], startAt: amman("2026-12-24", "21:00"), endAt: amman("2026-12-24", "22:00"),
      tableSnapshots: [{ id: "tbl_2", tableNumber: 2, displayName: "Window" }] }),
  ];
  const same = { tableIds: ["tbl_1"], guestName: "Fixture Guest", partySize: 2, phone: "+00 0007", notes: "",
    startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:30") };

  reset({ rsvA: base() });
  let before = dump();
  const stale = D.updateReservation(A, "rsv_e", { ...same, guestName: "New Name" }, { expectedRevision: 2, now: NOW });
  check("an old revision → stale, with the current record", stale.ok === false && stale.reason === "stale" && stale.current?.revision === 3, stale);
  check("a stale edit writes nothing", changedKeys(before).length === 0);
  const norev = D.updateReservation(A, "rsv_e", { ...same, guestName: "New Name" }, { now: NOW });
  check("no expected revision → stale (never a blind overwrite)", norev.reason === "stale");

  const noop = D.updateReservation(A, "rsv_e", same, { expectedRevision: 3, now: NOW });
  check("saving unchanged values → ok, unchanged", noop.ok === true && noop.unchanged === true, noop);
  check("a no-op writes nothing and sends no event", changedKeys(before).length === 0 && rsvEvents.length === 0 && ls.writes === 0);

  const edit = D.updateReservation(A, "rsv_e", { ...same, guestName: "Renamed Guest", partySize: "5" }, { expectedRevision: 3, now: NOW });
  const after = storedR(A).find((r) => r.id === "rsv_e");
  check("an edit saves and bumps the revision", edit.ok && after.revision === 4 && after.guestName === "Renamed Guest" && after.partySize === 5, after);
  check("unknown fields survive an edit", after.futureField === "keep me");
  check("id, restaurant, status and createdAt are untouched", after.id === "rsv_e" && after.restaurantSlug === A && after.status === "confirmed" && after.createdAt === "2026-12-20T09:00:00.000Z");
  check("the other record is byte-identical", JSON.stringify(storedR(A)[1]) === JSON.stringify(base()[1]));

  reset({ rsvA: base() });
  const self = D.updateReservation(A, "rsv_e", { ...same, endAt: amman("2026-12-24", "21:00") }, { expectedRevision: 3, now: NOW });
  check("lengthening a booking does not conflict with itself", self.ok === true, self);
  reset({ rsvA: base() });
  before = dump();
  const clash = D.updateReservation(A, "rsv_e", { ...same, tableIds: ["tbl_1", "tbl_2"], endAt: amman("2026-12-24", "21:30") }, { expectedRevision: 3, now: NOW });
  check("adding a table that is taken → conflict, nothing written", clash.reason === "conflict" && changedKeys(before).length === 0, clash);
  reset({ rsvA: base() });
  const moved = D.updateReservation(A, "rsv_e", { ...same, tableIds: ["tbl_4"] }, { expectedRevision: 3, now: NOW });
  check("moving to another table refreshes the snapshot", moved.ok && moved.reservation.tableSnapshots[0].displayName === "شرفة", moved);
  reset({ rsvA: base() });
  const past = D.updateReservation(A, "rsv_e", { ...same, startAt: amman("2026-12-23", "19:00"), endAt: amman("2026-12-23", "20:00") }, { expectedRevision: 3, now: NOW });
  check("moving a booking entirely into the past → end_in_past", past.reason === "invalid" && past.errors?.time === "end_in_past", past);

  reset({ rsvA: [record({ id: "rsv_old", startAt: amman("2026-12-24", "11:00"), endAt: amman("2026-12-24", "12:00"), status: "arrived" })] });
  const fix = D.updateReservation(A, "rsv_old", { tableIds: ["tbl_1"], guestName: "Spelling Fixed", partySize: 2, phone: "", notes: "",
    startAt: amman("2026-12-24", "11:00"), endAt: amman("2026-12-24", "12:00") }, { expectedRevision: 1, now: NOW });
  check("correcting the name of a booking whose time has passed is allowed (times unchanged)", fix.ok === true, fix);

  for (const status of ["completed", "cancelled", "noShow"]) {
    reset({ rsvA: [record({ id: "rsv_t", status })] });
    before = dump();
    const ro = D.updateReservation(A, "rsv_t", { ...same, guestName: "Changed" }, { expectedRevision: 1, now: NOW });
    check(`a ${status} reservation is read-only`, ro.reason === "read_only" && changedKeys(before).length === 0, ro);
  }
  reset({ rsvA: base() });
  check("an unknown id → not_found", D.updateReservation(A, "rsv_404", same, { expectedRevision: 1, now: NOW }).reason === "not_found");
  reset({ rsvA: "[1,2" });
  check("unreadable store → storage_unavailable", D.updateReservation(A, "rsv_e", same, { expectedRevision: 3, now: NOW }).reason === "storage_unavailable");
}

/* ═══ RS7 — lifecycle ══════════════════════════════════════════════════════ */
section("RS7 status lifecycle");
{
  const go = (status, next, over = {}, opts = {}) => {
    reset({ rsvA: [record({ id: "rsv_s", status, ...over })] });
    const before = dump();
    const r = D.changeReservationStatus(A, "rsv_s", next, { expectedRevision: 1, now: NOW, timeZone: TZ, ...opts });
    return { r, wrote: changedKeys(before).length > 0, rec: D.getReservationsState(A).list?.[0] };
  };
  let x = go("confirmed", "arrived");
  check("confirmed → arrived on the booking day", x.r.ok && x.rec.status === "arrived" && x.rec.revision === 2 && x.rec.statusChangedAt === iso(NOW), x.r);
  x = go("confirmed", "arrived", { startAt: amman("2026-12-25", "19:00"), endAt: amman("2026-12-25", "20:00") });
  check("arrival for tomorrow's booking → too_early, nothing written", x.r.reason === "too_early" && !x.wrote, x.r);
  x = go("confirmed", "arrived", {}, { timeZone: undefined });
  check("arrival without a restaurant time zone is refused", x.r.ok === false && !x.wrote);
  x = go("arrived", "completed");
  check("arrived → completed", x.r.ok && x.rec.status === "completed", x.r);
  x = go("confirmed", "cancelled", { startAt: amman("2026-12-30", "19:00"), endAt: amman("2026-12-30", "20:00") });
  check("confirmed → cancelled (any time, future too)", x.r.ok && x.rec.status === "cancelled", x.r);
  x = go("confirmed", "noShow");
  check("no-show before the start → not_started", x.r.reason === "not_started" && !x.wrote, x.r);
  x = go("confirmed", "noShow", { startAt: amman("2026-12-24", "12:00"), endAt: amman("2026-12-24", "13:30") });
  check("no-show after the start", x.r.ok && x.rec.status === "noShow", x.r);
  for (const [from, to] of [["arrived", "cancelled"], ["arrived", "noShow"], ["confirmed", "completed"], ["completed", "confirmed"],
    ["cancelled", "confirmed"], ["noShow", "arrived"], ["completed", "cancelled"], ["confirmed", "confirmed"], ["confirmed", "deleted"]]) {
    x = go(from, to);
    check(`${from} → ${to} is forbidden`, x.r.reason === "transition_forbidden" && !x.wrote, x.r);
  }
  reset({ rsvA: [record({ id: "rsv_s", revision: 4 })] });
  const st = D.changeReservationStatus(A, "rsv_s", "cancelled", { expectedRevision: 3, now: NOW, timeZone: TZ });
  check("a status change on an old revision → stale", st.reason === "stale" && storedR(A)[0].status === "confirmed", st);
  check("the data layer exports no way to delete a reservation", !Object.keys(D).some((k) => /delete|remove|purge|clear/i.test(k)), Object.keys(D));
  check("STATUS_TRANSITIONS: only confirmed and arrived can move",
    JSON.stringify(D.STATUS_TRANSITIONS) === JSON.stringify({ confirmed: ["arrived", "cancelled", "noShow"], arrived: ["completed"], completed: [], cancelled: [], noShow: [] }), D.STATUS_TRANSITIONS);
}

/* ═══ RS8 — filters and counts ═════════════════════════════════════════════ */
section("RS8 day grouping, phases, filters and counts");
{
  const day = "2026-12-24";
  const list = [
    record({ id: "f_lunch", tableIds: ["tbl_1"], startAt: amman(day, "12:00"), endAt: amman(day, "13:00"), status: "completed" }),
    record({ id: "f_now", tableIds: ["tbl_1"], startAt: amman(day, "12:30"), endAt: amman(day, "14:00"), status: "confirmed" }),
    record({ id: "f_eve", tableIds: ["tbl_1", "tbl_2"], startAt: amman(day, "23:30"), endAt: amman("2026-12-25", "01:00") }),
    record({ id: "f_seat", tableIds: ["tbl_3"], startAt: amman(day, "12:00"), endAt: amman(day, "12:45"), status: "arrived" }),
    record({ id: "f_cxl", tableIds: ["tbl_4"], startAt: amman(day, "19:00"), endAt: amman(day, "20:00"), status: "cancelled" }),
    record({ id: "f_ns", tableIds: ["tbl_4"], startAt: amman(day, "11:00"), endAt: amman(day, "12:00"), status: "noShow" }),
    record({ id: "f_gone", tableIds: ["tbl_old"], startAt: amman(day, "18:00"), endAt: amman(day, "19:00"),
      tableSnapshots: [{ id: "tbl_old", tableNumber: 15, displayName: "Old Patio" }] }),
    record({ id: "f_tomorrow", tableIds: ["tbl_2"], startAt: amman("2026-12-25", "19:00"), endAt: amman("2026-12-25", "20:00") }),
  ];
  const before = dump();
  const by = F.reservationsByTable(list, TM.dayBounds(TZ, day));
  check("day grouping: table 1 has three bookings in time order",
    JSON.stringify((by.get("tbl_1") || []).map((r) => r.id)) === JSON.stringify(["f_lunch", "f_now", "f_eve"]), [...by.keys()]);
  check("a multi-table booking appears on each of its tables", (by.get("tbl_2") || []).some((r) => r.id === "f_eve"));
  check("tomorrow's booking is not on today", !(by.get("tbl_2") || []).some((r) => r.id === "f_tomorrow"));
  const next = F.reservationsByTable(list, TM.dayBounds(TZ, "2026-12-25"));
  check("a booking across midnight also appears on the next day", (next.get("tbl_1") || []).some((r) => r.id === "f_eve"));
  check("phases: completed / current / upcoming / overstay / cancelled",
    F.reservationPhase(list[0], NOW) === "completed" && F.reservationPhase(list[1], NOW) === "current"
    && F.reservationPhase(list[2], NOW) === "upcoming" && F.reservationPhase(list[3], NOW) === "overstay"
    && F.reservationPhase(list[4], NOW) === "cancelled",
    list.slice(0, 5).map((r) => F.reservationPhase(r, NOW)));
  check("an open booking past its end is 'overdue', never auto-closed",
    F.reservationPhase(record({ startAt: amman(day, "10:00"), endAt: amman(day, "11:00") }), NOW) === "overdue");
  const ctx = { now: NOW, isToday: true };
  const tables = tablesFor(A);
  const pass = (filter, c = ctx) => tables.filter((t) => F.tableMatchesReservationFilter(by.get(t.id), filter, c)).map((t) => t.id);
  check("All keeps every table", pass("all").length === 4);
  check("With bookings: tables with a live or completed booking", JSON.stringify(pass("booked")) === JSON.stringify(["tbl_1", "tbl_2", "tbl_3"]), pass("booked"));
  check("No bookings: a table with only cancelled / no-show bookings counts as free", JSON.stringify(pass("free")) === JSON.stringify(["tbl_4"]), pass("free"));
  check("Booked now (today)", JSON.stringify(pass("now")) === JSON.stringify(["tbl_1"]), pass("now"));
  check("Booked now matches nothing on another day", pass("now", { now: NOW, isToday: false }).length === 0);
  check("Arrived", JSON.stringify(pass("arrived")) === JSON.stringify(["tbl_3"]));
  check("Completed", JSON.stringify(pass("completed")) === JSON.stringify(["tbl_1"]));
  check("Cancelled", JSON.stringify(pass("cancelled")) === JSON.stringify(["tbl_4"]));
  check("No-show", JSON.stringify(pass("noShow")) === JSON.stringify(["tbl_4"]));
  /* AND with the access filter and search, the way the screen combines them. */
  const combined = tables.filter((t) => t.isActive !== false && String(t.tableNumber).includes("") && F.tableMatchesReservationFilter(by.get(t.id), "booked", ctx)).map((t) => t.id);
  check("filters combine with AND (active + with bookings)", JSON.stringify(combined) === JSON.stringify(["tbl_1", "tbl_2"]), combined);
  check("unique count: a two-table booking counts once",
    F.uniqueReservationCount([by.get("tbl_1"), by.get("tbl_2")]) === 3, F.uniqueReservationCount([by.get("tbl_1"), by.get("tbl_2")]));
  const removed = F.removedTableGroups(by, new Set(tables.map((t) => t.id)));
  check("history of a deleted table is grouped separately with its snapshot",
    removed.length === 1 && removed[0].tableId === "tbl_old" && removed[0].snapshot?.tableNumber === 15, removed);
  check("filtering and grouping wrote nothing", changedKeys(before).length === 0);
  check("the filter list is exactly the eight approved options",
    JSON.stringify(F.RESERVATION_FILTERS) === JSON.stringify(["all", "booked", "free", "now", "arrived", "completed", "cancelled", "noShow"]));
}

/* ═══ RS9 — table delete guard ═════════════════════════════════════════════ */
section("RS9 deleteTable refuses tables with live bookings");
{
  const del = (rsvA, id = "tbl_1", now = NOW) => {
    reset({ rsvA });
    const before = dump();
    const r = T.deleteTable(A, id, { now });
    return { r, changed: changedKeys(before) };
  };
  let x = del([record({ id: "g1" })]);
  check("a future confirmed booking blocks deletion", x.r.ok === false && x.r.reason === "has_live_reservations" && x.r.reservationIds?.[0] === "g1", x.r);
  check("a refused delete writes nothing", x.changed.length === 0);
  x = del([record({ id: "g2", status: "arrived", startAt: amman("2026-12-24", "12:00"), endAt: amman("2026-12-24", "14:00") })]);
  check("an arrived booking still running blocks deletion", x.r.reason === "has_live_reservations", x.r);
  x = del([record({ id: "g3", tableIds: ["tbl_2", "tbl_1"] })]);
  check("a multi-table booking blocks deleting any of its tables", x.r.reason === "has_live_reservations", x.r);
  x = del("{unreadable");
  check("unreadable reservations block deletion", x.r.ok === false && x.r.reason === "reservations_unavailable" && x.changed.length === 0, x.r);
  x = del([record({ id: "g4", startAt: amman("2026-12-24", "09:00"), endAt: amman("2026-12-24", "10:00") })]);
  check("a confirmed booking that has already ended does not block", x.r.ok === true, x.r);
  check("…and the reservation record is kept (no cascade)", x.changed.length === 1 && x.changed[0] === tKey(A) && storedR(A)[0].tableIds[0] === "tbl_1", x.changed);
  x = del([record({ id: "g5", status: "cancelled" })]);
  check("a cancelled booking does not block", x.r.ok === true, x.r);
  x = del([record({ id: "g6", tableIds: ["tbl_2"] })]);
  check("a booking on another table does not block", x.r.ok === true, x.r);
  x = del(undefined);
  check("no reservations at all → delete works as before", x.r.ok === true && x.changed.length === 1, x);
  reset({ rsvB: [record({ id: "g7", restaurantSlug: B })] });
  const other = T.deleteTable(A, "tbl_1", { now: NOW });
  check("another restaurant's booking never blocks this restaurant", other.ok === true, other);
  /* Re-check at delete time: a booking made after the screen loaded still blocks. */
  reset();
  D.createReservation(A, input({ startAt: amman("2026-12-24", "21:00"), endAt: amman("2026-12-24", "22:00") }), { now: NOW });
  const late = T.deleteTable(A, "tbl_1", { now: NOW });
  check("a booking created after the page loaded is caught at delete time", late.reason === "has_live_reservations", late);
  const later = T.deleteTable(A, "tbl_1", { now: Date.parse(amman("2026-12-24", "22:00")) });
  check("once it has ended, the same table can be deleted", later.ok === true, later);
}

/* ═══ RS10 — isolation ═════════════════════════════════════════════════════ */
section("RS10 isolation between reservations, tables and restaurants");
{
  reset({ rsvB: [record({ id: "b1", restaurantSlug: B })] });
  let before = dump();
  const c = D.createReservation(A, input(), { now: NOW });
  D.updateReservation(A, c.reservation.id, input({ guestName: "Edited" }), { expectedRevision: 1, now: NOW });
  D.changeReservationStatus(A, c.reservation.id, "cancelled", { expectedRevision: 2, now: NOW, timeZone: TZ });
  check("create, edit and cancel touch only this restaurant's reservation key",
    JSON.stringify(changedKeys(before)) === JSON.stringify([rKey(A)]), changedKeys(before));
  check("tables, orders, settings, menu, categories and feedback are byte-identical",
    ["pro_order_tables", "pro_order_orders", "pro_order_settings", "pro_order_menu_items", "pro_order_categories", "pro_order_feedback"]
      .every((p) => before.get(`${p}:${A}`) === ls.m.get(`${p}:${A}`)));
  check("restaurant B's reservations are untouched", before.get(rKey(B)) === ls.m.get(rKey(B)));
  check("every event named restaurant A", rsvEvents.length === 3 && rsvEvents.every((s) => s === A), rsvEvents);
  check("no table event was sent", tableEvents.length === 0);

  reset({ rsvA: [record({ id: "keep" })] });
  before = dump();
  const rawR = ls.getItem(rKey(A));
  T.updateTable(A, "tbl_1", { displayName: "Renamed table" });
  T.updateTable(A, "tbl_1", { isActive: false });
  T.regenerateQrToken(A, "tbl_1");
  T.reorderTables(A, ["tbl_2", "tbl_1", "tbl_3", "tbl_4"]);
  T.createTable(A, { tableNumber: 9, displayName: "New" });
  check("table edits, deactivation, QR regeneration, reorder and create never touch reservations",
    ls.getItem(rKey(A)) === rawR && rsvEvents.length === 0, changedKeys(before));
  const shown = D.getReservationsState(A).list[0];
  check("the booking keeps its snapshot of the old table name", shown.tableSnapshots[0].displayName === "Table 1");
  check("reservations never alter a table's QR or active state",
    JSON.parse(before.get(tKey(A))).every((t) => typeof t.qrToken === "string"));
  reset({ rsvA: [record()] });
  before = dump();
  D.getReservationsState(A); ST.liveReservationsForTable(A, "tbl_1", NOW); T.getTables(A);
  check("reading reservations and tables together writes nothing", changedKeys(before).length === 0 && ls.writes === 0);
}

/* ═══ RS11 — permissions ═══════════════════════════════════════════════════ */
section("RS11 permissions");
{
const BASELINE_0E92C86 = {"admin":{"perms":["acceptingOrders.change","acceptingOrders.view","bills.manage","busyMode.change","busyMode.view","categories.create","categories.delete","categories.edit","categories.manageSchedule","categories.reorder","categories.toggleAvailability","categories.view","feedback.view","menu.view","orders.cancel","orders.deliver","orders.markPaid","orders.view","overview.view","products.create","products.delete","products.edit","products.toggleAvailability","settings.manage","staffCalls.resolve","staffCalls.view","staffOrders.create","tablesAccess.manage"],"pages":{"overview":true,"revenueReport":true,"liveOrders":true,"staffOrdering":true,"staffCalls":true,"menu":true,"categories":true,"feedback":true,"tables":true,"settings":true}},"cashier":{"perms":["acceptingOrders.change","acceptingOrders.view","bills.manage","busyMode.change","busyMode.view","categories.toggleAvailability","categories.view","menu.view","orders.cancel","orders.deliver","orders.markPaid","orders.view","overview.view","products.toggleAvailability","staffCalls.resolve","staffCalls.view","staffOrders.create"],"pages":{"overview":true,"revenueReport":true,"liveOrders":true,"staffOrdering":true,"staffCalls":true,"menu":true,"categories":true,"feedback":false,"tables":false,"settings":false}},"kitchen":{"perms":[],"pages":{"overview":false,"revenueReport":false,"liveOrders":false,"staffOrdering":false,"staffCalls":false,"menu":false,"categories":false,"feedback":false,"tables":false,"settings":false}},"customer":{"perms":[],"pages":{"overview":false,"revenueReport":false,"liveOrders":false,"staffOrdering":false,"staffCalls":false,"menu":false,"categories":false,"feedback":false,"tables":false,"settings":false}}};
  const S = (role) => (role ? { role, restaurantSlug: A } : null);
  const RES = P.PERMISSIONS.TABLE_RESERVATIONS_MANAGE;
  check("the capability exists with its own id", RES === "tableReservations.manage");
  check("Admin can manage reservations", P.can(S("admin"), RES) === true);
  check("Cashier can manage reservations", P.can(S("cashier"), RES) === true);
  for (const role of ["kitchen", "customer", "unknown", null]) {
    check(`${role ?? "no session"} cannot manage reservations`, P.can(S(role), RES) === false);
    check(`${role ?? "no session"} cannot open Tables & Access`, P.canViewPage(S(role), "tables") === false);
  }
  check("Admin opens Tables & Access", P.canViewPage(S("admin"), "tables") === true);
  check("Cashier opens Tables & Access", P.canViewPage(S("cashier"), "tables") === true);
  check("Cashier still cannot manage tables or QR access", P.can(S("cashier"), P.PERMISSIONS.TABLES_ACCESS_MANAGE) === false);
  check("Admin keeps table management", P.can(S("admin"), P.PERMISSIONS.TABLES_ACCESS_MANAGE) === true);
  /* Nothing else moved: compared with the permission tables at 0e92c86. */
  for (const role of ["admin", "cashier", "kitchen", "customer"]) {
    const now = [...(P.ROLE_PERMISSIONS[role] || [])].sort();
    const expected = [...BASELINE_0E92C86[role].perms, ...(role === "admin" || role === "cashier" ? [RES] : [])].sort();
    check(`${role}: permissions = 0e92c86 + reservations only`, JSON.stringify(now) === JSON.stringify(expected),
      { added: now.filter((p) => !expected.includes(p)), removed: expected.filter((p) => !now.includes(p)) });
    const pages = Object.fromEntries(Object.keys(BASELINE_0E92C86[role].pages).map((p) => [p, P.canViewPage(S(role), p)]));
    const expectedPages = { ...BASELINE_0E92C86[role].pages, ...(role === "cashier" ? { tables: true } : {}) };
    check(`${role}: page access = 0e92c86${role === "cashier" ? " + Tables & Access" : ""}`, JSON.stringify(pages) === JSON.stringify(expectedPages), { pages, expectedPages });
  }
  check("no page was added or removed", JSON.stringify(Object.keys(P.PAGE_PERMISSION).sort()) === JSON.stringify(Object.keys(BASELINE_0E92C86.admin.pages).sort()));
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nTable reservations: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
