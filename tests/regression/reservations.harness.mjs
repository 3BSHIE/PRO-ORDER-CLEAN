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
//   RS12 Phase 129.4: strict calendar instants, snapshot validation (corrupt
//        → unavailable, legacy missing → fine), history controls with no
//        live tables, status requests bound to the revision staff saw,
//        guest search eligibility, linked tables, duration, time-first
//        availability that never claims "free" without a valid interval
//   RS13 Phase 129.5: preset durations and the derived end (midnight, DST,
//        adjacency, conflict preview = saved interval), legacy lengths kept
//        and unchanged schedules resubmitting the exact stored instants,
//        filter count / reset view / bounded card previews (read-only),
//        edit-session identity: unavailable / missing / stale never save,
//        a missing record never becomes a new booking
//   RS14 Phase 129.5a: every booking save re-checks each selected table id
//        against the restaurant's stored tables — unchanged, time-only,
//        notes-only and no-op saves included — refusing deleted, ambiguous,
//        foreign or unreadable references with nothing written; valid saves
//        keep their snapshots; reassignment, stale, read-only, conflict,
//        history and lifecycle unchanged
//   RS15 Phase 129.5a picker helpers: 12-hour clock parts ↔ the 24-hour
//        key (12 AM = 00, 12 PM = 12, 11:59 PM), exact minutes kept beside
//        the five-minute steps, invalid parts refused, localized wall-time
//        text and AM/PM names in English and Arabic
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
/* Phase 129.5 — loaded softly so a tree without it reports RS13 failures
   instead of a setup error. */
const SC = await mod("src/lib/reservationSchedule.js").catch(() => null);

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
  /* Phase 129.4 — the store now checks that snapshots belong to the
     booking, as every writer guarantees; an override that moves the booking
     to other tables keeps only the default snapshots that still apply. */
  const rec = { ...base, ...over };
  if (over.tableIds && !("tableSnapshots" in over)) rec.tableSnapshots = base.tableSnapshots.filter((sn) => over.tableIds.includes(sn.id));
  return rec;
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

/* ═══ RS12 — Phase 129.4 refinements ══════════════════════════════════════ */
section("RS12 strict instants, snapshot validation, history, revision capture, guest search");
{
  const has = (o, k) => typeof o?.[k] === "function";
  /* — strict ISO instants (6.2) — */
  const bad = ["2026-02-30T10:00:00.000Z", "2025-02-29T10:00:00.000Z", "2026-04-31T10:00:00.000Z", "2026-13-01T10:00:00.000Z",
    "2026-00-10T10:00:00.000Z", "2026-03-01T24:00:00.000Z", "2026-03-01T23:60:00.000Z", "2026-03-01T23:59:60.000Z",
    "2026-03-01T10:00:00.000+03:00", "2026-03-01 10:00:00Z", 20260301];
  for (const v of bad) check(`isIsoInstant refuses ${JSON.stringify(v)}`, ST.isIsoInstant(v) === false);
  for (const v of ["2028-02-29T10:00:00.000Z", "2024-02-29T23:59:59.999Z", "2026-12-24T19:00:00Z", "2026-12-24T19:00:00.5Z", "2026-12-31T23:59:59.000Z"]) {
    check(`isIsoInstant accepts ${v}`, ST.isIsoInstant(v) === true);
  }
  check("every instant a writer produces is accepted", [0, 1, 999, Date.UTC(2028, 1, 29, 12)].every((ms) => ST.isIsoInstant(new Date(NOW + ms).toISOString())));
  reset({ rsvA: [record({ id: "f1", startAt: "2026-02-30T10:00:00.000Z", endAt: "2026-02-30T11:00:00.000Z" })] });
  check("a stored Feb 30 booking makes the store unavailable (never silently rolled to March)", ST.readReservationsStored(A).state === "unreadable");
  reset({ rsvA: [record({ id: "f2", createdAt: "2026-02-30T09:00:00.000Z" })] });
  check("an impossible createdAt makes the store unavailable", ST.readReservationsStored(A).state === "unreadable");
  reset({ rsvA: [record({ id: "f3", startAt: "2028-02-29T17:00:00.000Z", endAt: "2028-02-29T18:00:00.000Z" })] });
  check("a real leap-day booking reads normally", ST.readReservationsStored(A).state === "ok");

  /* — snapshot validation (6.2) — */
  const snapCases = [
    ["an object container", { bad: true }], ["a string container", "Table 9"], ["a null container", null],
    ["a null member", [null]], ["a string member", ["tbl_1"]], ["an array member", [["tbl_1"]]],
    ["a numeric id", [{ id: 1, tableNumber: 1, displayName: "" }]],
    ["an id outside the booking", [{ id: "tbl_9", tableNumber: 9, displayName: "" }]],
    ["duplicate ids", [{ id: "tbl_1", tableNumber: 1, displayName: "" }, { id: "tbl_1", tableNumber: 1, displayName: "x" }]],
    ["an object table number", [{ id: "tbl_1", tableNumber: { n: 1 }, displayName: "" }]],
    ["a boolean table number", [{ id: "tbl_1", tableNumber: true, displayName: "" }]],
    ["a numeric name", [{ id: "tbl_1", tableNumber: 1, displayName: 5 }]],
  ];
  for (const [label, snaps] of snapCases) {
    reset({ rsvA: [record({ id: "s1", tableSnapshots: snaps })] });
    const before = dump();
    const st = ST.readReservationsStored(A);
    const live = ST.liveReservationsForTable(A, "tbl_1", NOW);
    check(`snapshots with ${label}: store unavailable, nothing written`, st.state === "unreadable" && live.state === "unreadable" && changedKeys(before).length === 0, st.state);
  }
  reset({ rsvA: [record({ id: "s2", tableSnapshots: { bad: true } })] });
  {
    const before = dump();
    const c = D.createReservation(A, input(), { now: NOW });
    const u = D.updateReservation(A, "s2", input(), { expectedRevision: 1, now: NOW });
    const x = D.changeReservationStatus(A, "s2", "cancelled", { expectedRevision: 1, now: NOW, timeZone: TZ });
    const del = T.deleteTable(A, "tbl_1", { now: NOW });
    check("a corrupt store refuses create, update, status and delete, writing nothing",
      c.reason === "storage_unavailable" && u.reason === "storage_unavailable" && x.reason === "storage_unavailable"
      && del.reason === "reservations_unavailable" && changedKeys(before).length === 0, { c, u, x, del });
  }
  const goodSnaps = [
    ["missing snapshots (a pre-snapshot record)", undefined],
    ["an empty list", []],
    ["a subset of the booking's tables", [{ id: "tbl_1", tableNumber: 1, displayName: "Table 1" }]],
    ["a number stored as a string", [{ id: "tbl_1", tableNumber: "1", displayName: "Table 1" }]],
    ["no number at all", [{ id: "tbl_1", displayName: "Old" }]],
  ];
  for (const [label, snaps] of goodSnaps) {
    const r = record({ id: "s3", tableIds: ["tbl_1", "tbl_2"], tableSnapshots: snaps });
    if (snaps === undefined) delete r.tableSnapshots;
    reset({ rsvA: [r] });
    check(`snapshots with ${label} still read`, ST.readReservationsStored(A).state === "ok");
  }
  {
    const legacy = record({ id: "s4", tableIds: ["tbl_gone"] }); delete legacy.tableSnapshots;
    const by = F.reservationsByTable([legacy], TM.dayBounds(TZ, "2026-12-24"));
    const g = attempt(() => F.removedTableGroups(by, new Set(["tbl_1"])));
    check("a removed table without any snapshot groups safely (no crash, no label)", Array.isArray(g) && g.length === 1 && g[0].snapshot === null, g);
  }
  reset({ rsvA: [] });
  const created = D.createReservation(A, input({ tableIds: ["tbl_1", "tbl_4"] }), { now: NOW });
  check("records written by createReservation pass the stricter reader", created.ok && ST.readReservationsStored(A).state === "ok");

  /* — history controls (6.1) — */
  check("helper exists: showReservationControls", has(F, "showReservationControls"));
  if (has(F, "showReservationControls")) {
    const sc = F.showReservationControls;
    check("no live tables but readable history: controls stay", sc({ writable: true, liveCount: 0, rsvState: "ok", rsvCount: 1 }) === true);
    check("a genuinely empty restaurant: no controls", sc({ writable: true, liveCount: 0, rsvState: "missing", rsvCount: 0 }) === false);
    check("unreadable reservations never invent history", sc({ writable: true, liveCount: 0, rsvState: "unreadable", rsvCount: 0 }) === false);
    check("live tables: controls stay", sc({ writable: true, liveCount: 3, rsvState: "missing", rsvCount: 0 }) === true);
    check("unreadable tables: controls hidden (writes paused)", sc({ writable: false, liveCount: 3, rsvState: "ok", rsvCount: 2 }) === false);
  }
  {
    /* Delete the last table that ever had bookings, then look at its old day. */
    reset({ rsvA: [record({ id: "h1", startAt: amman("2026-12-24", "09:00"), endAt: amman("2026-12-24", "10:00"), status: "completed" })] });
    ls.m.set(tKey(A), JSON.stringify(tablesFor(A).filter((tb) => tb.id === "tbl_1")));
    const del = T.deleteTable(A, "tbl_1", { now: NOW });
    const before = dump();
    const st = ST.readReservationsStored(A);
    const by = F.reservationsByTable(st.list, TM.dayBounds(TZ, "2026-12-24"));
    const groups = F.removedTableGroups(by, new Set(JSON.parse(ls.getItem(tKey(A))).map((tb) => tb.id)));
    check("last table deleted: its history is still readable on its day", del.ok && st.state === "ok" && groups.length === 1 && groups[0].snapshot?.tableNumber === 1, { del, groups });
    check("…another day shows nothing but the controls stay", F.reservationsByTable(st.list, TM.dayBounds(TZ, "2026-12-26")).size === 0
      && (!has(F, "showReservationControls") || F.showReservationControls({ writable: true, liveCount: 0, rsvState: st.state, rsvCount: st.list.length })));
    check("…and reading it wrote nothing", changedKeys(before).length === 0);
  }

  /* — revision capture (6.3) — */
  check("helpers exist: statusRequest / applyStatusRequest", has(D, "statusRequest") && has(D, "applyStatusRequest"));
  if (has(D, "statusRequest") && has(D, "applyStatusRequest")) {
    reset({ rsvA: [record({ id: "v1" })] });
    const req = D.statusRequest(storedR(A)[0], "cancelled");
    check("the request carries the revision staff saw", req && req.expectedRevision === 1 && req.id === "v1" && req.next === "cancelled", req);
    const moved = D.updateReservation(A, "v1", input({ partySize: 6 }), { expectedRevision: 1, now: NOW });
    const before = dump();
    const r = D.applyStatusRequest(A, req, { now: NOW, timeZone: TZ });
    check("another tab saved revision 2 meanwhile: the old confirmation is refused as stale", moved.ok && r.ok === false && r.reason === "stale", r);
    check("…and the newer record is untouched", changedKeys(before).length === 0 && storedR(A)[0].revision === 2 && storedR(A)[0].status === "confirmed" && storedR(A)[0].partySize === 6);
    const fresh = D.applyStatusRequest(A, D.statusRequest(storedR(A)[0], "cancelled"), { now: NOW, timeZone: TZ });
    check("a request taken at the current revision applies once", fresh.ok && storedR(A)[0].status === "cancelled" && storedR(A)[0].revision === 3);
    const again = D.applyStatusRequest(A, { id: "v1", next: "arrived", expectedRevision: 3 }, { now: NOW, timeZone: TZ });
    check("a terminal record refuses further steps", again.ok === false && again.reason === "transition_forbidden", again);
    reset({ rsvA: [record({ id: "v2", startAt: amman("2026-12-24", "12:00"), endAt: amman("2026-12-24", "14:00") })] });
    const arr = D.statusRequest(storedR(A)[0], "arrived");
    ls.m.set(rKey(A), JSON.stringify([{ ...storedR(A)[0], revision: 2, notes: "changed in another tab" }]));
    const b2 = dump();
    const ra = D.applyStatusRequest(A, arr, { now: NOW, timeZone: TZ });
    check("an immediate Mark Arrived is bound too: an update before the write (no UI refresh) is refused", ra.reason === "stale" && changedKeys(b2).length === 0, ra);
    check("a request without a revision is refused, never applied to the latest", D.applyStatusRequest(A, { id: "v2", next: "arrived" }, { now: NOW, timeZone: TZ }).reason === "stale");
    ls.m.set(rKey(A), "{broken");
    check("an unreadable store answers unavailable", D.applyStatusRequest(A, { id: "v2", next: "arrived", expectedRevision: 2 }, { now: NOW, timeZone: TZ }).reason === "storage_unavailable");
    reset({ rsvA: [] });
    check("a missing record answers not_found", D.applyStatusRequest(A, { id: "nope", next: "cancelled", expectedRevision: 1 }, { now: NOW, timeZone: TZ }).reason === "not_found");
  }

  /* — guest search, linked tables, duration, availability — */
  check("helpers exist: guestMatchesFor / linkedTables / durationMinutes / tableAvailability",
    ["guestMatchesFor", "linkedTables", "durationMinutes", "tableAvailability", "normalizeQuery"].every((k) => has(F, k)));
  if (["guestMatchesFor", "linkedTables", "durationMinutes", "tableAvailability", "normalizeQuery"].every((k) => has(F, k))) {
    const day = TM.dayBounds(TZ, "2026-12-24");
    const ctx = { now: NOW, isToday: true };
    const list = [
      record({ id: "g1", guestName: "Lina  Haddad", tableIds: ["tbl_1", "tbl_2"] }),
      record({ id: "g2", guestName: "ريم الخطيب", tableIds: ["tbl_4"], startAt: amman("2026-12-24", "21:00"), endAt: amman("2026-12-24", "22:00") }),
      record({ id: "g3", guestName: "Lina Cancelled", tableIds: ["tbl_3"], status: "cancelled" }),
      record({ id: "g4", guestName: "Lina Tomorrow", tableIds: ["tbl_3"], startAt: amman("2026-12-25", "19:00"), endAt: amman("2026-12-25", "20:00") }),
    ];
    reset({ rsvA: list });
    const searchBefore = dump();
    const by = F.reservationsByTable(ST.readReservationsStored(A).list, day);
    const q = F.normalizeQuery("  LINA   haddad ");
    const hit = (id, query, filter = "all") => F.guestMatchesFor(by.get(id), F.normalizeQuery(query), filter, ctx).map((r) => r.id);
    check("guest search normalises whitespace and case", JSON.stringify(hit("tbl_1", q)) === '["g1"]');
    check("a multi-table booking matches on each of its tables", hit("tbl_2", "lina").join() === "g1");
    check("Arabic guest names match as typed", hit("tbl_4", "الخطيب").join() === "g2");
    check("a cancelled booking does not match under All", hit("tbl_3", "lina").length === 0);
    check("…but does under the Cancelled filter", hit("tbl_3", "lina", "cancelled").join() === "g3");
    check("another day's booking never matches", !by.get("tbl_3")?.some((r) => r.id === "g4"));
    check("a narrowing filter limits guest matches (Arrived finds none)", hit("tbl_1", "lina", "arrived").length === 0);
    check("an empty query matches nothing", hit("tbl_1", "").length === 0);
    check("unique reservations count once across tables", F.uniqueReservationCount([F.guestMatchesFor(by.get("tbl_1"), "lina", "all", ctx), F.guestMatchesFor(by.get("tbl_2"), "lina", "all", ctx)]) === 1);
    check("searching reads only — nothing written", changedKeys(searchBefore).length === 0 && ls.writes === 0);

    const L = F.linkedTables({ tableIds: ["a", "b", "c", "d"] }, "b", 2);
    check("linked tables omit self, keep stored order, bound the list", JSON.stringify(L) === JSON.stringify({ all: ["a", "c", "d"], shown: ["a", "c"], more: 1 }), L);
    check("a single-table booking has no linked tables", F.linkedTables({ tableIds: ["a"] }, "a").all.length === 0);

    check("duration across midnight is computed from the instants", F.durationMinutes({ startAt: amman("2026-12-24", "23:30"), endAt: amman("2026-12-25", "01:00") }) === 90);
    check("an unusable interval has no duration", F.durationMinutes({ startAt: "x", endAt: "y" }) === null);

    const s = Date.parse(amman("2026-12-24", "19:00")), e = Date.parse(amman("2026-12-24", "20:30"));
    const busy = [record({ id: "b1", tableIds: ["tbl_1"] }), record({ id: "b2", tableIds: ["tbl_2"], status: "cancelled" }),
      record({ id: "b3", tableIds: ["tbl_4"], startAt: amman("2026-12-24", "20:30"), endAt: amman("2026-12-24", "21:00") })];
    const av = F.tableAvailability(busy, ["tbl_1", "tbl_2", "tbl_4"], { startMs: s, endMs: e, excludeId: null, readable: true });
    check("availability: an overlapping booking conflicts", av.get("tbl_1").state === "conflict" && av.get("tbl_1").conflicts[0].id === "b1");
    check("availability: cancelled bookings never block", av.get("tbl_2").state === "free");
    check("availability: back-to-back (half-open) is free", av.get("tbl_4").state === "free");
    check("availability: no conflict data carries contact details", !("phone" in av.get("tbl_1").conflicts[0]) && !("guestName" in av.get("tbl_1").conflicts[0]));
    check("availability: editing excludes the booking itself", F.tableAvailability(busy, ["tbl_1"], { startMs: s, endMs: e, excludeId: "b1", readable: true }).get("tbl_1").state === "free");
    const unk = F.tableAvailability(busy, ["tbl_1", "tbl_2"], { startMs: NaN, endMs: e, readable: true });
    check("availability: an invalid schedule claims nothing", [...unk.values()].every((v) => v.state === "unknown"));
    const unr = F.tableAvailability(busy, ["tbl_2"], { startMs: s, endMs: e, readable: false });
    check("availability: an unreadable store claims nothing", unr.get("tbl_2").state === "unknown");
    check("availability: an inverted interval claims nothing", F.tableAvailability(busy, ["tbl_2"], { startMs: e, endMs: s, readable: true }).get("tbl_2").state === "unknown");
  }
}

/* ═══ RS13 — Phase 129.5 refinements ══════════════════════════════════════ */
section("RS13 duration presets, derived end, legacy lengths, filters, edit-session safety");
check("reservationSchedule module is present", !!SC);
check("card preview / filter helpers are present", typeof F.previewBookings === "function" && typeof F.activeFilterCount === "function" && typeof F.isDefaultTableView === "function");
if (SC && typeof F.previewBookings === "function") {
  const MS = 60000;
  /* Presets and the default. */
  check("presets are 60 / 90 / 120 / 180 minutes", JSON.stringify(SC.DURATION_PRESETS) === "[60,90,120,180]");
  check("the default estimated duration is 90 minutes", SC.DEFAULT_DURATION_MINUTES === 90);
  check("a new booking is offered exactly the presets", JSON.stringify(SC.durationChoices(null)) === JSON.stringify([60, 90, 120, 180].map((m) => ({ minutes: m, legacy: false }))));
  const c75 = SC.durationChoices(75);
  check("a legacy 75-minute booking keeps 75 as an extra choice, in order", JSON.stringify(c75.map((c) => c.minutes)) === "[60,75,90,120,180]" && c75.find((c) => c.minutes === 75).legacy === true, c75);
  check("a preset-length booking adds nothing", SC.durationChoices(120).length === 4);
  check("an invalid stored length adds nothing", SC.durationChoices(0).length === 4 && SC.durationChoices(24 * 60 + 1).length === 4 && SC.durationChoices(NaN).length === 4);

  /* Derived end. */
  const r1 = SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "19:00", duration: 90 });
  check("start + 90 min gives the end instant", r1.ok && r1.endMs - r1.startMs === 90 * MS && iso(r1.startMs) === amman("2026-12-24", "19:00") && !r1.preserved, r1);
  for (const m of [60, 90, 120, 180]) {
    const r = SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "18:00", duration: m });
    check(`preset ${m} min converts to exactly ${m} elapsed minutes`, r.ok && r.endMs - r.startMs === m * MS);
  }
  const late = SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "23:30", duration: 90 });
  check("a late booking ends on the next day (23:30 + 1 h 30 → 01:00)", late.ok && iso(late.endMs) === amman("2026-12-25", "01:00") && TM.dayKeyOf(TZ, late.endMs) === "2026-12-25");
  check("a non-integer or out-of-range duration is refused", ["x", 0, -30, 90.5, 24 * 60 + 1].every((d) => SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "19:00", duration: d }).reason === "duration"));
  check("a malformed date or time is refused", SC.resolveSchedule({ timeZone: TZ, day: "2026-02-30", time: "19:00", duration: 90 }).ok === false && SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "25:00", duration: 90 }).ok === false);

  /* DST (Europe/London): spring gap, autumn overlap, elapsed time across a change. */
  const LON = "Europe/London";
  check("a start in the spring-forward gap is refused as nonexistent", SC.resolveSchedule({ timeZone: LON, day: "2026-03-29", time: "01:30", duration: 90 }).reason === "nonexistent");
  check("a start in the autumn overlap is refused as ambiguous", SC.resolveSchedule({ timeZone: LON, day: "2026-10-25", time: "01:30", duration: 90 }).reason === "ambiguous");
  const dst = SC.resolveSchedule({ timeZone: LON, day: "2026-03-29", time: "00:30", duration: 120 });
  check("across the clock change the booking lasts real elapsed minutes (00:30 GMT + 2 h → 03:30 BST)", dst.ok && dst.endMs - dst.startMs === 120 * MS && TM.timeKeyOf(LON, dst.endMs) === "03:30", dst.ok && TM.timeKeyOf(LON, dst.endMs));

  /* Unchanged schedules keep the stored instants exactly. */
  const legacy = record({ id: "lg1", startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:15") });
  const lgS = SC.scheduleOfRecord(legacy, TZ);
  check("a stored 75-minute booking reads back as 19:00 for 75 minutes", lgS && lgS.day === "2026-12-24" && lgS.time === "19:00" && lgS.duration === 75, lgS);
  const keep = SC.resolveSchedule({ timeZone: TZ, day: lgS.day, time: lgS.time, duration: lgS.duration, original: lgS });
  check("an untouched legacy schedule resubmits the original instants (never snapped to 90)", keep.preserved && iso(keep.startMs) === legacy.startAt && iso(keep.endMs) === legacy.endAt);
  const moved = SC.resolveSchedule({ timeZone: TZ, day: lgS.day, time: "20:00", duration: lgS.duration, original: lgS });
  check("moving a legacy booking keeps its 75-minute length", moved.ok && !moved.preserved && moved.endMs - moved.startMs === 75 * MS);
  const odd = { startAt: "2026-12-24T16:00:30.000Z", endAt: "2026-12-24T17:29:50.000Z" };
  const oddS = SC.scheduleOfRecord(odd, TZ);
  const oddKeep = SC.resolveSchedule({ timeZone: TZ, day: oddS.day, time: oddS.time, duration: oddS.duration, original: oddS });
  check("seconds in stored instants survive an unchanged edit byte-for-byte", iso(oddKeep.startMs) === odd.startAt && iso(oddKeep.endMs) === odd.endAt);
  const amb = { startAt: "2026-10-25T00:30:00.000Z", endAt: "2026-10-25T02:00:00.000Z" }; // 01:30 BST, the first of two
  const ambS = SC.scheduleOfRecord(amb, LON);
  const ambKeep = SC.resolveSchedule({ timeZone: LON, day: ambS.day, time: ambS.time, duration: ambS.duration, original: ambS });
  check("a stored start inside a DST overlap stays editable when unchanged (instants preserved)", ambKeep.ok && iso(ambKeep.startMs) === amb.startAt && iso(ambKeep.endMs) === amb.endAt, ambKeep);
  check("an unusable stored interval has no schedule", SC.scheduleOfRecord({ startAt: "x", endAt: "y" }, TZ) === null && SC.scheduleOfRecord({ startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "19:00") }, TZ) === null);

  /* Preview = submission: the same interval decides availability and the write. */
  reset({ rsvA: [record({ id: "busy1", tableIds: ["tbl_1"], startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:30") })] });
  const listA = D.getReservationsState(A).list;
  const at2030 = SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "20:30", duration: 90 });
  check("adjacent: a booking starting at the other's end is free (half-open)", F.tableAvailability(listA, ["tbl_1"], { startMs: at2030.startMs, endMs: at2030.endMs, readable: true }).get("tbl_1").state === "free");
  const at1930 = SC.resolveSchedule({ timeZone: TZ, day: "2026-12-24", time: "19:30", duration: 60 });
  const prev = F.tableAvailability(listA, ["tbl_1", "tbl_2"], { startMs: at1930.startMs, endMs: at1930.endMs, readable: true });
  check("overlap: the preview flags the booked table and frees the other", prev.get("tbl_1").state === "conflict" && prev.get("tbl_2").state === "free");
  const before13 = dump();
  const sub = D.createReservation(A, input({ tableIds: ["tbl_1"], startAt: iso(at1930.startMs), endAt: iso(at1930.endMs) }), { now: NOW });
  check("…and the save of that same interval is refused as a conflict, writing nothing", sub.ok === false && sub.reason === "conflict" && changedKeys(before13).length === 0);
  const ok2 = D.createReservation(A, input({ tableIds: ["tbl_1"], startAt: iso(at2030.startMs), endAt: iso(at2030.endMs) }), { now: NOW });
  check("…while the adjacent interval saves", ok2.ok === true);

  /* Filters: count, reset view, read-only. */
  check("no narrowing filter → count 0", F.activeFilterCount({ status: "all", booking: "all" }) === 0);
  check("QR access and booking filter count once each", F.activeFilterCount({ status: "inactive", booking: "all" }) === 1 && F.activeFilterCount({ status: "active", booking: "noShow" }) === 2);
  check("the default view is no search, all tables, all bookings, today", F.isDefaultTableView(F.DEFAULT_TABLE_VIEW) && JSON.stringify(F.DEFAULT_TABLE_VIEW) === JSON.stringify({ query: "", status: "all", booking: "all", day: null }));
  check("search, a filter or another day each make Reset available", ["query", "status", "booking", "day"].every((k) => !F.isDefaultTableView({ ...F.DEFAULT_TABLE_VIEW, [k]: k === "query" ? "lina" : k === "day" ? "2026-12-25" : "inactive" })));
  check("whitespace-only search is still the default view", F.isDefaultTableView({ ...F.DEFAULT_TABLE_VIEW, query: "   " }));

  /* Card previews: bounded, chronological, matches first, hits never hidden. */
  const day = [
    record({ id: "p1", status: "completed", startAt: amman("2026-12-24", "12:00"), endAt: amman("2026-12-24", "13:00") }),
    record({ id: "p2", status: "confirmed", startAt: amman("2026-12-24", "15:00"), endAt: amman("2026-12-24", "16:00") }),
    record({ id: "p3", status: "arrived", startAt: amman("2026-12-24", "18:00"), endAt: amman("2026-12-24", "19:00") }),
    record({ id: "p4", status: "confirmed", startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:00") }),
  ];
  const ctx = { now: NOW, isToday: true };
  const readsBefore = dump(); ls.writes = 0;
  const pv = F.previewBookings(day, { filter: "all", ctx });
  check("previews are bounded to two with the rest counted", pv.shown.length === 2 && pv.hidden === 2);
  check("an unfiltered day starts at the first open booking, in order", pv.shown.map((r) => r.id).join() === "p2,p3");
  check("two bookings show both, nothing hidden", F.previewBookings(day.slice(0, 2), { filter: "all", ctx }).hidden === 0);
  const arr = F.previewBookings(day, { filter: "arrived", ctx });
  check("a narrowing filter's match leads and is marked", arr.shown[0].id === "p3" && arr.isMatch(arr.shown[0]) && !arr.isMatch(arr.shown[1]));
  const hits = F.previewBookings(day, { filter: "all", ctx, guestHits: [day[0], day[2], day[3]] });
  check("guest-search hits are never hidden, even past the bound", hits.shown.map((r) => r.id).join() === "p1,p3,p4" && hits.hidden === 1);
  check("previews read only — nothing written", changedKeys(readsBefore).length === 0 && ls.writes === 0);

  /* Edit session (§6): the draft's identity decides whether it may save. */
  const base = { id: "e1", revision: 2 };
  check("same record, same revision → ok", SC.editSessionStatus(base, { readable: true, live: { id: "e1", revision: 2 } }) === "ok");
  check("unreadable store → unavailable (never 'free', never 'missing')", SC.editSessionStatus(base, { readable: false, live: null }) === "unavailable" && SC.editSessionStatus(base, { readable: false, live: { id: "e1", revision: 2 } }) === "unavailable");
  check("record gone from a readable store → missing", SC.editSessionStatus(base, { readable: true, live: null }) === "missing");
  check("a newer revision → stale", SC.editSessionStatus(base, { readable: true, live: { id: "e1", revision: 3 } }) === "stale");
  check("a different record id never counts as this one", SC.editSessionStatus(base, { readable: true, live: { id: "e2", revision: 2 } }) === "missing");
  check("a base without an integer revision is never ok", SC.editSessionStatus({ id: "e1" }, { readable: true, live: { id: "e1", revision: 2 } }) === "stale");

  /* The data layer the editor saves through agrees, and refusals write nothing. */
  const e1 = record({ id: "e1", revision: 2, startAt: amman("2026-12-24", "19:00"), endAt: amman("2026-12-24", "20:15") });
  const draft = { tableIds: ["tbl_1"], guestName: "Draft Name", partySize: "3", phone: "", notes: "Draft note", startAt: e1.startAt, endAt: e1.endAt };
  reset({ rsvA: "{\"corrupt\":" });
  let b = dump();
  const rU = D.updateReservation(A, "e1", draft, { expectedRevision: 2, now: NOW });
  check("unreadable store: the save is refused and the malformed bytes stay", rU.reason === "storage_unavailable" && changedKeys(b).length === 0 && ls.getItem(rKey(A)) === "{\"corrupt\":");
  reset({ rsvA: [record({ id: "other" })] });
  b = dump();
  const rM = D.updateReservation(A, "e1", draft, { expectedRevision: 2, now: NOW });
  check("missing record: refused as not_found — it never becomes a new booking", rM.reason === "not_found" && changedKeys(b).length === 0 && storedR(A).length === 1);
  reset({ rsvA: [{ ...e1, revision: 3, guestName: "Changed Elsewhere" }] });
  b = dump();
  const rS = D.updateReservation(A, "e1", draft, { expectedRevision: 2, now: NOW });
  check("newer revision: refused as stale with the newer record returned, nothing written", rS.reason === "stale" && rS.current?.revision === 3 && changedKeys(b).length === 0);
  reset({ rsvA: [e1] });
  const rOk = D.updateReservation(A, "e1", draft, { expectedRevision: 2, now: NOW });
  check("recovered at the same revision: a normal save, length and instants kept", rOk.ok && storedR(A)[0].revision === 3 && storedR(A)[0].endAt === e1.endAt && storedR(A)[0].guestName === "Draft Name");
}

/* ═══ RS14 — Phase 129.5a: live table references on every save ═══════════ */
section("RS14 every booking save re-checks its tables against storage");
{
  /* A booking that ended at 10:00 no longer protects its table, so the table
     can legitimately be deleted (deletion policy unchanged). Its later saves
     must not keep pointing at a table that is gone. */
  const ended = (over = {}) => record({ id: "z1", startAt: amman("2026-12-24", "09:00"), endAt: amman("2026-12-24", "10:00"), ...over });
  const asStored = (r) => ({ tableIds: r.tableIds, guestName: r.guestName, partySize: r.partySize, phone: r.phone ?? "", notes: r.notes ?? "", startAt: r.startAt, endAt: r.endAt });
  const withTables = (list) => ls.m.set(tKey(A), JSON.stringify(list));
  const attemptUpdate = (over, rev = 1, id = "z1") => {
    const before = dump();
    const r = D.updateReservation(A, id, over, { expectedRevision: rev, now: NOW });
    return { r, changed: changedKeys(before), writes: ls.writes, events: rsvEvents.length };
  };
  const refusedClean = (x, reason) => x.r.ok === false && x.r.reason === reason && x.changed.length === 0 && x.writes === 0 && x.events === 0;

  /* — the reproduced defect: same table ids, table deleted — */
  reset({ rsvA: [ended()] });
  const del = T.deleteTable(A, "tbl_1", { now: NOW });
  check("setup: the ended booking does not block deleting its table", del.ok === true, del);
  ls.writes = 0; rsvEvents.length = 0;
  const base = asStored(storedR(A)[0]);
  let x = attemptUpdate({ ...base, startAt: amman("2026-12-25", "19:00"), endAt: amman("2026-12-25", "20:30") });
  check("schedule-only move to the future on a deleted table (same ids) → unknown_tables, nothing written", refusedClean(x, "unknown_tables") && x.r.tableIds?.[0] === "tbl_1", x);
  x = attemptUpdate({ ...base, notes: "Window seat please" });
  check("notes-only edit on a deleted table → unknown_tables, nothing written", refusedClean(x, "unknown_tables"), x);
  x = attemptUpdate({ ...base, guestName: "Renamed", partySize: "3" });
  check("name / party edit on a deleted table → refused, nothing written", refusedClean(x, "unknown_tables"), x);
  x = attemptUpdate(base);
  check("an unchanged save with a deleted table is refused, not reported as saved", refusedClean(x, "unknown_tables") && !x.r.unchanged, x);
  check("…the booking record stays byte-identical (history kept, nothing repaired)", JSON.stringify(storedR(A)[0]) === JSON.stringify(ended()));

  /* multi-table: one of two tables deleted */
  reset({ rsvA: [ended({ tableIds: ["tbl_2", "tbl_1"], tableSnapshots: [{ id: "tbl_2", tableNumber: 2, displayName: "Window" }, { id: "tbl_1", tableNumber: 1, displayName: "Table 1" }] })] });
  T.deleteTable(A, "tbl_1", { now: NOW }); ls.writes = 0; rsvEvents.length = 0;
  x = attemptUpdate({ ...asStored(storedR(A)[0]), notes: "n" });
  check("multi-table booking with one deleted table → unknown_tables naming only that table", refusedClean(x, "unknown_tables") && JSON.stringify(x.r.tableIds) === '["tbl_1"]', x);

  /* ambiguous: two stored records claim the same id */
  reset({ rsvA: [ended({ tableIds: ["tbl_2"], tableSnapshots: [{ id: "tbl_2", tableNumber: 2, displayName: "Window" }] })] });
  withTables([...tablesFor(A), { ...tablesFor(A)[1], tableNumber: 22, qrToken: "tbl-rsvadup2" }]); ls.writes = 0;
  const b2 = asStored(storedR(A)[0]);
  x = attemptUpdate({ ...b2, notes: "n" });
  check("an ambiguous table id → ambiguous_tables, nothing written", refusedClean(x, "ambiguous_tables"), x);
  x = attemptUpdate(b2);
  check("…also on an unchanged save", refusedClean(x, "ambiguous_tables"), x);

  /* foreign: a record in this key that belongs to another restaurant */
  reset({ rsvA: [ended({ tableIds: ["tbl_x"], tableSnapshots: [{ id: "tbl_x", tableNumber: 9, displayName: "Elsewhere" }] })] });
  withTables([...tablesFor(A), { ...tablesFor(B)[0], id: "tbl_x", tableNumber: 9, qrToken: "tbl-rsvbforeign", restaurantSlug: B }]); ls.writes = 0;
  x = attemptUpdate({ ...asStored(storedR(A)[0]), notes: "n" });
  check("a table that belongs to another restaurant → unknown_tables, nothing written", refusedClean(x, "unknown_tables"), x);

  /* unreadable table storage */
  reset({ rsvA: [record({ id: "z1" })] });
  ls.m.set(tKey(A), '[{"broken":'); ls.writes = 0;
  const b3 = asStored(storedR(A)[0]);
  x = attemptUpdate({ ...b3, notes: "n" });
  check("unreadable table storage → tables_unavailable on a notes-only edit, nothing written", refusedClean(x, "tables_unavailable") && ls.getItem(tKey(A)) === '[{"broken":', x);
  x = attemptUpdate(b3);
  check("…and on an unchanged save", refusedClean(x, "tables_unavailable"), x);
  x = attemptUpdate({ ...b3, startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:30") });
  check("…and on a time-only change", refusedClean(x, "tables_unavailable"), x);

  /* — valid references keep working exactly as before — */
  reset({ rsvA: [record({ id: "z1", tableSnapshots: [{ id: "tbl_1", tableNumber: 1, displayName: "Old Name" }] })] });
  const renamed = tablesFor(A).map((t) => (t.id === "tbl_1" ? { ...t, displayName: "Renamed Live" } : t));
  withTables(renamed); ls.writes = 0;
  const b4 = asStored(storedR(A)[0]);
  x = attemptUpdate(b4);
  check("a valid unchanged save → ok, unchanged, nothing written", x.r.ok === true && x.r.unchanged === true && x.changed.length === 0 && x.writes === 0, x);
  x = attemptUpdate({ ...b4, notes: "Birthday" });
  let z = storedR(A)[0];
  check("a valid same-table notes edit saves", x.r.ok === true && z.notes === "Birthday" && z.revision === 2, x.r);
  check("…without refreshing the table snapshot (still the name it was booked under)", JSON.stringify(z.tableSnapshots) === '[{"id":"tbl_1","tableNumber":1,"displayName":"Old Name"}]', z.tableSnapshots);
  x = attemptUpdate({ ...b4, notes: "Birthday", startAt: amman("2026-12-24", "20:00"), endAt: amman("2026-12-24", "21:15") }, 2);
  z = storedR(A)[0];
  check("a valid same-table schedule edit saves with exact instants, snapshot unchanged",
    x.r.ok === true && z.startAt === amman("2026-12-24", "20:00") && z.endAt === amman("2026-12-24", "21:15") && z.tableSnapshots[0].displayName === "Old Name", z);

  /* explicit reassignment off a deleted table is the way forward */
  reset({ rsvA: [ended()] });
  T.deleteTable(A, "tbl_1", { now: NOW });
  x = attemptUpdate({ ...asStored(storedR(A)[0]), tableIds: ["tbl_4"], startAt: amman("2026-12-25", "19:00"), endAt: amman("2026-12-25", "20:30") });
  z = storedR(A)[0];
  check("explicitly moving the booking to an existing table saves and snapshots that table",
    x.r.ok === true && JSON.stringify(z.tableIds) === '["tbl_4"]' && z.tableSnapshots[0].displayName === "شرفة" && z.revision === 2, z);

  /* earlier refusals keep their precedence and meaning */
  reset({ rsvA: [ended({ revision: 4 })] });
  T.deleteTable(A, "tbl_1", { now: NOW }); ls.writes = 0;
  x = attemptUpdate({ ...asStored(storedR(A)[0]), notes: "n" }, 3);
  check("an old revision is still reported as stale first", refusedClean(x, "stale") && x.r.current?.revision === 4, x.r.reason);
  reset({ rsvA: [ended({ status: "completed" })] });
  T.deleteTable(A, "tbl_1", { now: NOW }); ls.writes = 0;
  x = attemptUpdate({ ...asStored(storedR(A)[0]), notes: "n" });
  check("a closed booking on a deleted table is still read_only", refusedClean(x, "read_only"), x.r.reason);
  reset({ rsvA: [record({ id: "z1" }), record({ id: "z2", tableIds: ["tbl_2"], startAt: amman("2026-12-24", "21:00"), endAt: amman("2026-12-24", "22:00"), tableSnapshots: [{ id: "tbl_2", tableNumber: 2, displayName: "Window" }] })] });
  x = attemptUpdate({ ...asStored(storedR(A)[0]), tableIds: ["tbl_1", "tbl_2"], endAt: amman("2026-12-24", "21:30") });
  check("valid tables that clash are still refused as conflict, nothing written", refusedClean(x, "conflict"), x.r.reason);
  reset({ rsvA: [] });
  const cr = D.createReservation(A, input({ tableIds: ["tbl_9"] }), { now: NOW });
  check("create still refuses an unknown table", cr.reason === "unknown_tables");

  /* history and lifecycle never consult live tables */
  reset({ rsvA: [ended()] });
  T.deleteTable(A, "tbl_1", { now: NOW });
  const hist = ST.readReservationsStored(A);
  check("a booking on a deleted table is still readable history", hist.state === "ok" && hist.list[0].tableSnapshots[0].displayName === "Table 1", hist.state);
  const nos = D.changeReservationStatus(A, "z1", "noShow", { expectedRevision: 1, now: NOW, timeZone: TZ });
  check("its status can still be resolved (no-show) — the guard is for booking saves only", nos.ok === true && storedR(A)[0].status === "noShow", nos);
}

section("RS15 picker helpers: clock parts, exact minutes, localized time");
{
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  check("MINUTE_STEP is five", SC.MINUTE_STEP === 5);
  check("00:00 is 12 AM", same(SC.clockParts("00:00"), { hour: 12, minute: 0, period: "am" }));
  check("12:00 is 12 PM", same(SC.clockParts("12:00"), { hour: 12, minute: 0, period: "pm" }));
  check("19:05 is 7:05 PM", same(SC.clockParts("19:05"), { hour: 7, minute: 5, period: "pm" }));
  check("23:59 is 11:59 PM", same(SC.clockParts("23:59"), { hour: 11, minute: 59, period: "pm" }));
  check("an invalid key has no parts", SC.clockParts("24:00") == null && SC.clockParts("7:5") == null && SC.clockParts(null) == null);
  check("12 AM back to 00:00", SC.timeKeyFromParts({ hour: 12, minute: 0, period: "am" }) === "00:00");
  check("12:07 PM back to 12:07", SC.timeKeyFromParts({ hour: 12, minute: 7, period: "pm" }) === "12:07");
  check("1:30 AM back to 01:30", SC.timeKeyFromParts({ hour: 1, minute: 30, period: "am" }) === "01:30");
  check("11:59 PM back to 23:59", SC.timeKeyFromParts({ hour: 11, minute: 59, period: "pm" }) === "23:59");
  check("out-of-range parts are refused, not clamped",
    [{ hour: 0, minute: 0, period: "am" }, { hour: 13, minute: 0, period: "pm" }, { hour: 5, minute: 60, period: "am" }, { hour: 5, minute: 0, period: "xx" }, { hour: 5.5, minute: 0, period: "am" }]
      .every((x) => SC.timeKeyFromParts(x) === null));
  let round = true;
  for (let h = 0; h < 24; h++) for (let m = 0; m < 60; m++) {
    const k = `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
    if (SC.timeKeyFromParts(SC.clockParts(k)) !== k) round = false;
  }
  check("every minute of the day round-trips exactly (1,440 keys)", round);
  check("five-minute choices", same(SC.minuteChoices(5), [0, 5, 10, 15, 20, 25, 30, 35, 40, 45, 50, 55]));
  check("an exact minute is kept in order, never rounded", same(SC.minuteChoices(5, 7).slice(0, 4), [0, 5, 7, 10]) && SC.minuteChoices(5, 7).length === 13);
  check("a minute already on the step is not doubled", SC.minuteChoices(5, 30).length === 12);
  check("one-minute choices cover 0–59", SC.minuteChoices(1).length === 60 && SC.minuteChoices(1, 7).length === 60);
  check("English wall time", TM.formatTimeKey("19:05", "en") === "7:05 PM" && TM.formatTimeKey("00:00", "en") === "12:00 AM", TM.formatTimeKey("19:05", "en"));
  const ar = TM.formatTimeKey("19:05", "ar");
  check("Arabic wall time uses the Arabic evening mark", /7:05/.test(ar) && ar.includes("م"), ar);
  check("wall time ignores the host zone (no shift)", TM.formatTimeKey("23:30", "en") === "11:30 PM");
  check("an invalid key formats to empty text", TM.formatTimeKey("25:00", "en") === "");
  const en = TM.dayPeriodNames("en"), arp = TM.dayPeriodNames("ar");
  check("English AM / PM names", en.am === "AM" && en.pm === "PM", en);
  check("Arabic AM / PM names", arp.am === "ص" && arp.pm === "م", arp);
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nTable reservations: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
