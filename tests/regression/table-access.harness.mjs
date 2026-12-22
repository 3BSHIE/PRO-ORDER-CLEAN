// Phase 129 — TABLES & QR ACCESS regression suite.
//
// Imports the real src/lib/tableData.js into plain Node with an in-memory
// localStorage shim and fixed fixtures, so no browser profile and no
// restaurant data is ever read or written. Every credential below is a
// disposable test value invented for this file.
//
// Protects:
//   A  Storage and operations
//      • reads are read-only: first-use seeding only when nothing is stored,
//        a legacy record is never back-filled, an empty list stays empty,
//        unreadable storage is never overwritten (and every writer refuses it)
//      • createTable / updateTable / regenerateQrToken / deleteTable /
//        reorderTables start from the raw stored list, change only the
//        target's allowed fields, keep unknown fields, value types and raw
//        positions, write nothing on a no-op or refusal, report a failed
//        write honestly and dispatch no change event for it
//      • reorderTables' strict validation (complete list exactly once;
//        duplicates, unknown, missing / stale, wrong types, duplicate stored
//        ids, prototype-like keys) and its minimal sortOrder changes
//      • suggestNextTableNumber, two-restaurant isolation, the Staff Ordering
//        sequence following a reorder, the TABLES_ACCESS_MANAGE gate
//   B  QR access and NFC retirement
//      • direct access only through the current QR credential of exactly one
//        stored table; every NFC format and every stored legacy nfcToken is
//        refused, including through the established-session continuation
//        and after an NFC token was rotated away
//      • the Phase 93.1 rotated-QR continuation still works for a real,
//        completed QR session — and only for it
//      • an unreadable store authorises nothing
//      • Phase 129.1 (B6): a token that two stored tables BOTH carry as their
//        current QR is ambiguous — refused directly and never rescued by an
//        old session naming either table (all-active and mixed active state,
//        seed and generated formats); the genuine rotation rescue still works
//
// Run against the Phase 128.1 baseline (`--root` on an extracted copy of
// 6ef4462) section B reproduces the old acceptance of NFC links and of NFC
// sessions; that is expected and is how the fix is proven. Against 4605471
// (Phase 129) the five session-aware B6 checks fail — an old session was
// accepted for a duplicated current QR — and the other 164 pass.
//
// Usage (from the repository root):
//   npm run test:tables
//   node tests/regression/table-access.harness.mjs [--root <dir>] [--outcomes <file>]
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
for (const f of ["src/lib/tableData.js", "src/data/mockRestaurant.js", "src/lib/permissions.js"]) {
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

const events = [];
window.addEventListener("pro-order-table-change", (e) => events.push(e.detail?.restaurantSlug));

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const T = await mod("src/lib/tableData.js");
const P = await mod("src/lib/permissions.js");
const has = (name) => typeof T[name] === "function";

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
/** Run fn, turning a thrown error (or a missing export) into a value a check can fail on. */
function attempt(fn) {
  try { return fn(); } catch (e) { return { threw: String(e && e.message || e) }; }
}

/* ── fixtures ───────────────────────────────────────────────────────────── */
const R = "lumiere";            // the one restaurant findRestaurantBySlug knows (access tests)
const A = "qa-tb-a";            // storage-only restaurants (scoping tests)
const B = "qa-tb-b";
const key = (slug) => `pro_order_tables:${slug}`;
const raw = (slug) => ls.getItem(key(slug));
const put = (slug, list) => ls.m.set(key(slug), typeof list === "string" ? list : JSON.stringify(list));
const stored = (slug) => JSON.parse(raw(slug));
const reset = () => { ls.m.clear(); ls.writes = 0; ls.full = false; ls.broken = false; events.length = 0; };
const quiet = (fn) => { const w = ls.writes, e = events.length; const r = fn(); return { r, wrote: ls.writes - w, evented: events.length - e }; };

const T0 = "2026-12-01T10:00:00.000Z";
/* Deliberately mixed shapes: seed + generated QR values, a legacy QR value
   that matches neither format, legacy NFC tokens (seed + generated), a
   record with no nfcToken, unknown fields, irregular sortOrders, raw order
   different from display order. */
const legacyList = (slug) => [
  { id: "tbl_1", restaurantSlug: slug, tableNumber: 1, displayName: "Table 1", qrToken: "table-1-token", nfcToken: "table-1-nfc", isActive: true, sortOrder: 10, createdAt: T0, updatedAt: T0 },
  { id: "tbl_qa9", restaurantSlug: slug, tableNumber: 9, displayName: "شرفة الحديقة", qrToken: "tbl-qa9aaaa1", nfcToken: "nfc-qa9bbbb1", isActive: true, sortOrder: 40, createdAt: T0, updatedAt: T0, vipNote: { seats: 6 } },
  { id: "tbl_2", restaurantSlug: slug, tableNumber: 2, displayName: "Garden Window", qrToken: "tbl-qa2aaaa1", nfcToken: "legacy-nfc-two", isActive: true, sortOrder: 20, createdAt: T0, updatedAt: T0 },
  { id: "tbl_4", restaurantSlug: slug, tableNumber: 4, displayName: "Table 4", qrToken: "table-4-token", nfcToken: "table-4-nfc", isActive: false, sortOrder: 30, createdAt: T0, updatedAt: T0 },
  { id: "tbl_old", restaurantSlug: slug, tableNumber: "12", displayName: "Bar 12", qrToken: "printed-2024-bar12", isActive: true, sortOrder: 50, createdAt: T0, updatedAt: T0 },
];
const displayIds = (slug) => T.getTables(slug).map((t) => t.id);

const session = (over = {}) => ({
  restaurantId: "rest_lumiere", restaurantSlug: R, tableId: "tbl_qa9", tableNumber: 9,
  qrToken: "tbl-qa9aaaa1", customerName: "QA Guest", customerIdentityKey: "qa-key", startedAt: T0, ...over,
});

/* ═══ A1 — reads are read-only ═══════════════════════════════════════════ */
section("A1 Reads and seeding");
{
  reset();
  const first = T.getTables(A);
  const s = JSON.parse(raw(A) || "null");
  check("first use (nothing stored) seeds the four shipped tables", Array.isArray(s) && s.length === 4 && first.length === 4);
  check("a fresh seed carries no NFC credential", Array.isArray(s) && s.every((t) => !("nfcToken" in t)), s);
  check("seed QR values are unchanged (testing links keep working)", Array.isArray(s) && s.map((t) => t.qrToken).join() === "table-1-token,table-2-token,table-3-token,table-4-token");

  reset();
  const legacy = [{ id: "tbl_x", tableNumber: 3, displayName: "Table 3", qrToken: "tbl-qa3aaaa1", isActive: true, sortOrder: 1, extra: 1 }];
  put(A, legacy);
  const before = raw(A);
  const q = quiet(() => { T.getTables(A); T.getTableById(A, "tbl_x"); has("getTablesReadState") && T.getTablesReadState(A); });
  check("reading a legacy record without nfcToken writes nothing", q.wrote === 0, q);
  check("…and never back-fills an nfcToken", raw(A) === before, raw(A));

  reset();
  put(A, []);
  const q2 = quiet(() => T.getTables(A));
  check("an empty list stays empty (no reseed)", raw(A) === "[]" && q2.r.length === 0 && q2.wrote === 0, { raw: raw(A), n: q2.r.length });

  for (const [label, bad] of [["non-JSON", "{oops"], ["an object", '{"a":1}'], ["a list with a non-record", '[{"id":"tbl_1"},5]'], ["null JSON", "null"]]) {
    reset();
    put(A, bad);
    const q3 = quiet(() => T.getTables(A));
    check(`unreadable storage (${label}) is never overwritten by a read`, raw(A) === bad && q3.wrote === 0, raw(A));
    check(`unreadable storage (${label}) is reported as unreadable`, has("getTablesReadState") && T.getTablesReadState(A) === "unreadable");
  }

  reset();
  ls.broken = true;
  const q4 = attempt(() => T.getTables(A));
  check("storage that throws on read still renders a fallback list (no crash)", Array.isArray(q4) && q4.length === 4, q4);
  ls.broken = false;
}

/* ═══ A2 — writers refuse unreadable storage ═════════════════════════════ */
section("A2 Unreadable storage refuses writes");
{
  const bad = '{"not":"a list"}';
  const ops = {
    createTable: () => T.createTable(A, { tableNumber: 7, displayName: "X" }),
    updateTable: () => T.updateTable(A, "tbl_1", { displayName: "Y" }),
    regenerateQrToken: () => T.regenerateQrToken(A, "tbl_1"),
    deleteTable: () => T.deleteTable(A, "tbl_1"),
    reorderTables: () => (has("reorderTables") ? T.reorderTables(A, ["tbl_1"]) : { threw: "missing" }),
  };
  for (const [name, op] of Object.entries(ops)) {
    reset();
    put(A, bad);
    const q = quiet(() => attempt(op));
    check(`${name} → storage_unavailable, storage byte-identical, no event`,
      q.r && q.r.ok === false && q.r.reason === "storage_unavailable" && raw(A) === bad && q.wrote === 0 && q.evented === 0, q);
  }
}

/* ═══ A3 — createTable ═══════════════════════════════════════════════════ */
section("A3 createTable");
{
  reset();
  put(A, legacyList(A));
  const before = stored(A);
  const r = T.createTable(A, { tableNumber: 15, displayName: "" });
  const after = stored(A);
  check("creates ok", r.ok === true, r);
  check("appends at the raw end; every earlier record byte-identical",
    after.length === before.length + 1 && JSON.stringify(after.slice(0, -1)) === JSON.stringify(before));
  check("empty name becomes the default \"Table N\"", r.table?.displayName === "Table 15");
  check("sortOrder appends after the highest (50 → 51)", r.table?.sortOrder === 51, r.table?.sortOrder);
  check("no nfcToken on a new record", r.table && !("nfcToken" in r.table) && !("nfcToken" in after.at(-1)));
  check("new QR has QR provenance and is unique against every stored QR + NFC value",
    r.table && /^tbl-[0-9a-z]{1,8}$/.test(r.table.qrToken) && !before.some((t) => t.qrToken === r.table.qrToken || t.nfcToken === r.table.qrToken));
  check("restaurantSlug, id prefix and boolean isActive", r.table?.restaurantSlug === A && /^tbl_/.test(r.table?.id) && r.table?.isActive === true);
  check("one change event for this restaurant", events.at(-1) === A);

  const r2 = T.createTable(A, { tableNumber: 16, displayName: "  Patio — Shade  " });
  check("custom name is kept (trimmed), never replaced by a default", r2.table?.displayName === "Patio — Shade");

  for (const [label, n] of [["empty", ""], ["zero", 0], ["negative", -2], ["fraction", 1.5], ["text", "abc"], ["whitespace", "  "]]) {
    const q = quiet(() => T.createTable(A, { tableNumber: n, displayName: "x" }));
    check(`invalid number (${label}) → invalid_number, nothing written`, q.r.ok === false && q.r.reason === "invalid_number" && q.wrote === 0, q);
  }
  const q = quiet(() => T.createTable(A, { tableNumber: 12, displayName: "dup" }));
  check("duplicate of a legacy string number \"12\" → duplicate_number, nothing written", q.r.ok === false && q.r.reason === "duplicate_number" && q.wrote === 0, q);

  reset();
  put(A, legacyList(A));
  const b0 = raw(A);
  ls.full = true;
  const q5 = quiet(() => T.createTable(A, { tableNumber: 30, displayName: "Full" }));
  check("failed write → write_failed, storage unchanged, no change event",
    q5.r.ok === false && q5.r.reason === "write_failed" && raw(A) === b0 && q5.evented === 0, q5);
  ls.full = false;

  reset();
  put(A, []);
  const r6 = T.createTable(A, { tableNumber: 1, displayName: "" });
  check("creating into an empty restaurant starts sortOrder at 1", r6.ok && r6.table.sortOrder === 1, r6);
}

/* ═══ A4 — updateTable ═══════════════════════════════════════════════════ */
section("A4 updateTable");
{
  reset();
  put(A, legacyList(A));
  const before = stored(A);
  const r = T.updateTable(A, "tbl_qa9", { tableNumber: 19, displayName: "Garden Terrace" });
  const after = stored(A);
  const idx = before.findIndex((t) => t.id === "tbl_qa9");
  check("updates ok", r.ok === true, r);
  check("target stays at its raw index; other records byte-identical",
    after[idx].id === "tbl_qa9" && after.every((t, i) => i === idx || JSON.stringify(t) === JSON.stringify(before[i])));
  check("number change does not rotate the QR", after[idx].qrToken === "tbl-qa9aaaa1");
  check("legacy nfcToken and unknown fields are preserved, not removed or migrated",
    after[idx].nfcToken === "nfc-qa9bbbb1" && JSON.stringify(after[idx].vipNote) === '{"seats":6}');
  check("updatedAt moves, createdAt does not", after[idx].updatedAt !== T0 && after[idx].createdAt === T0);

  const b1 = raw(A);
  const q = quiet(() => T.updateTable(A, "tbl_qa9", { tableNumber: 19, displayName: "Garden Terrace" }));
  check("a no-op edit writes nothing and dispatches nothing", q.r.ok === true && q.wrote === 0 && q.evented === 0 && raw(A) === b1, q);
  check("…and says so (unchanged)", q.r.unchanged === true);

  const q1 = quiet(() => T.updateTable(A, "tbl_old", { tableNumber: "12" }));
  check("legacy string number \"12\" compared by value → no-op, type kept", q1.wrote === 0 && stored(A).find((t) => t.id === "tbl_old").tableNumber === "12", q1);

  for (const field of ["qrToken", "nfcToken", "id", "restaurantSlug", "createdAt", "updatedAt", "somethingElse"]) {
    const qq = quiet(() => T.updateTable(A, "tbl_qa9", { [field]: "x", displayName: "Hack" }));
    check(`patch naming "${field}" is refused whole (forbidden_field), zero writes`,
      qq.r.ok === false && qq.r.reason === "forbidden_field" && qq.wrote === 0 && raw(A) === b1, qq);
  }
  for (const [label, p] of [["null", null], ["array", ["displayName"]], ["string", "x"]]) {
    const qq = quiet(() => T.updateTable(A, "tbl_qa9", p));
    check(`non-object patch (${label}) → invalid_patch, zero writes`, qq.r.ok === false && qq.r.reason === "invalid_patch" && qq.wrote === 0, qq);
  }
  const qa = quiet(() => T.updateTable(A, "tbl_qa9", { isActive: "false" }));
  check("isActive must be a boolean (\"false\" string refused)", qa.r.ok === false && qa.r.reason === "invalid_status" && qa.wrote === 0, qa);
  const qd = quiet(() => T.updateTable(A, "tbl_qa9", { tableNumber: 2 }));
  check("duplicate number → duplicate_number, zero writes", qd.r.ok === false && qd.r.reason === "duplicate_number" && qd.wrote === 0, qd);
  const qn = quiet(() => T.updateTable(A, "tbl_nope", { displayName: "x" }));
  check("unknown id → not_found, zero writes", qn.r.ok === false && qn.r.reason === "not_found" && qn.wrote === 0, qn);
  const qp = quiet(() => T.updateTable(A, "__proto__", { displayName: "x" }));
  check("prototype-like id → not_found, zero writes", qp.r.ok === false && qp.r.reason === "not_found" && qp.wrote === 0, qp);

  const qs = quiet(() => T.updateTable(A, "tbl_2", { isActive: false }));
  check("toggle changes isActive only; QR unchanged",
    qs.r.ok && stored(A).find((t) => t.id === "tbl_2").isActive === false && stored(A).find((t) => t.id === "tbl_2").qrToken === "tbl-qa2aaaa1", qs);

  reset();
  const dup = legacyList(A);
  dup.push({ ...dup[0], tableNumber: 99 });
  put(A, dup);
  const b2 = raw(A);
  const qq = quiet(() => T.updateTable(A, "tbl_1", { displayName: "Which one?" }));
  check("duplicate stored ids → refused (duplicate_stored_ids), zero writes", qq.r.ok === false && qq.r.reason === "duplicate_stored_ids" && raw(A) === b2, qq);

  reset();
  put(A, legacyList(A));
  const b3 = raw(A);
  ls.full = true;
  const qf = quiet(() => T.updateTable(A, "tbl_2", { displayName: "Full" }));
  check("failed write → write_failed, storage unchanged, no event", qf.r.ok === false && qf.r.reason === "write_failed" && raw(A) === b3 && qf.evented === 0, qf);
  ls.full = false;
}

/* ═══ A5 — regenerate + delete ═══════════════════════════════════════════ */
section("A5 regenerateQrToken and deleteTable");
{
  reset();
  put(A, legacyList(A));
  const before = stored(A);
  const r = T.regenerateQrToken(A, "tbl_2");
  const after = stored(A);
  const idx = before.findIndex((t) => t.id === "tbl_2");
  check("regenerate ok, new QR differs and has QR provenance", r.ok && after[idx].qrToken !== "tbl-qa2aaaa1" && /^tbl-[0-9a-z]{1,8}$/.test(after[idx].qrToken), r);
  check("only the target's qrToken + updatedAt changed",
    Object.keys(after[idx]).every((k) => ["qrToken", "updatedAt"].includes(k) || JSON.stringify(after[idx][k]) === JSON.stringify(before[idx][k])));
  check("every other record byte-identical", after.every((t, i) => i === idx || JSON.stringify(t) === JSON.stringify(before[i])));
  check("legacy nfcToken is NOT regenerated", after[idx].nfcToken === "legacy-nfc-two");
  check("regenerateNfcToken no longer exists", !has("regenerateNfcToken"));
  const qn = quiet(() => T.regenerateQrToken(A, "nope"));
  check("unknown id → not_found, zero writes", qn.r.ok === false && qn.r.reason === "not_found" && qn.wrote === 0, qn);

  reset();
  put(A, legacyList(A));
  ls.m.set("pro_order_orders:" + A, '[{"orderId":"ORD-1","tableId":"tbl_2","tableNumber":2,"qrToken":"tbl-qa2aaaa1"}]');
  const ordersBefore = ls.getItem("pro_order_orders:" + A);
  const b = stored(A);
  const d = T.deleteTable(A, "tbl_2");
  const a = stored(A);
  check("delete ok, only the target removed, others in raw order byte-identical",
    d.ok && JSON.stringify(a) === JSON.stringify(b.filter((t) => t.id !== "tbl_2")), d);
  check("order history untouched by delete", ls.getItem("pro_order_orders:" + A) === ordersBefore);
  const qd = quiet(() => T.deleteTable(A, "tbl_2"));
  check("deleting again → not_found, zero writes", qd.r.ok === false && qd.r.reason === "not_found" && qd.wrote === 0, qd);
}

/* ═══ A6 — reorderTables ═════════════════════════════════════════════════ */
section("A6 reorderTables");
if (!has("reorderTables")) {
  check("reorderTables exists", false, "not exported");
} else {
  reset();
  put(A, legacyList(A));
  const cur = displayIds(A); // tbl_1(10) tbl_2(20) tbl_4(30) tbl_qa9(40) tbl_old(50)
  check("fixture display order", cur.join() === "tbl_1,tbl_2,tbl_4,tbl_qa9,tbl_old", cur);
  const b0 = raw(A);

  const qn = quiet(() => T.reorderTables(A, [...cur]));
  check("same order → true no-op (ok, changed:false, no write, no event)", qn.r.ok && qn.r.changed === false && qn.wrote === 0 && qn.evented === 0 && raw(A) === b0, qn);

  const refusals = [
    ["not an array", "tbl_1"],
    ["numbers instead of id strings", [1, 2, 4, 9, 12]],
    ["an empty-string id", ["", ...cur.slice(1)]],
    ["a duplicate id", [cur[0], cur[0], ...cur.slice(2)]],
    ["a missing table (stale)", cur.slice(0, -1)],
    ["an unknown id", [...cur.slice(0, -1), "tbl_ghost"]],
    ["an extra unknown id", [...cur, "tbl_ghost"]],
    ["__proto__", [...cur.slice(0, -1), "__proto__"]],
    ["constructor", [...cur.slice(0, -1), "constructor"]],
    ["toString", [...cur.slice(0, -1), "toString"]],
    ["empty list", []],
  ];
  for (const [label, order] of refusals) {
    const q = quiet(() => attempt(() => T.reorderTables(A, order)));
    check(`refuses ${label}, zero writes`, q.r && q.r.ok === false && q.wrote === 0 && raw(A) === b0, q.r);
  }
  check("reason: duplicate → duplicate_ids", T.reorderTables(A, [cur[0], cur[0], ...cur.slice(2)]).reason === "duplicate_ids");
  check("reason: missing → stale_order", T.reorderTables(A, cur.slice(0, -1)).reason === "stale_order");
  check("reason: unknown → unknown_ids", T.reorderTables(A, [...cur.slice(0, -1), "tbl_ghost"]).reason === "unknown_ids");
  check("reason: numbers → invalid_order", T.reorderTables(A, [1, 2, 4, 9, 12]).reason === "invalid_order");

  /* Move tbl_old (last) to second place. */
  const moved = ["tbl_1", "tbl_old", "tbl_2", "tbl_4", "tbl_qa9"];
  const before = stored(A);
  const r = T.reorderTables(A, moved);
  const after = stored(A);
  check("reorder ok, changed", r.ok && r.changed === true, r);
  check("display order follows the request", displayIds(A).join() === moved.join(), displayIds(A));
  check("raw positions preserved (same ids at same raw index)", after.map((t) => t.id).join() === before.map((t) => t.id).join());
  check("existing increasing values are reused (10,20,30,40,50 dealt out in the new order)",
    JSON.stringify(Object.fromEntries(after.map((t) => [t.id, t.sortOrder]))) === JSON.stringify({ tbl_1: 10, tbl_qa9: 50, tbl_2: 30, tbl_4: 40, tbl_old: 20 }),
    Object.fromEntries(after.map((t) => [t.id, t.sortOrder])));
  check("an unmoved table keeps its record byte-identical", JSON.stringify(after[0]) === JSON.stringify(before[0]));
  check("only sortOrder differs on moved tables (no updatedAt, QR, number, name change)",
    after.every((t, i) => Object.keys(t).every((k) => k === "sortOrder" || JSON.stringify(t[k]) === JSON.stringify(before[i][k]))));
  check("one change event", events.at(-1) === A);

  /* Ties / missing values: renumber 1..N, the minimum that can express an order. */
  reset();
  put(A, [
    { id: "a", tableNumber: 1, qrToken: "tbl-a", isActive: true, sortOrder: 1 },
    { id: "b", tableNumber: 2, qrToken: "tbl-b", isActive: true, sortOrder: 1 },
    { id: "c", tableNumber: 3, qrToken: "tbl-c", isActive: true },
  ]);
  const cur2 = displayIds(A);
  const r2 = T.reorderTables(A, [cur2[2], cur2[0], cur2[1]]);
  check("ties/missing sortOrders → renumbered 1..N in the requested order",
    r2.ok && displayIds(A).join() === [cur2[2], cur2[0], cur2[1]].join() && stored(A).every((t) => Number.isInteger(t.sortOrder)), { r2, s: stored(A) });

  reset();
  put(A, [{ id: "a", tableNumber: 1, qrToken: "tbl-a", isActive: true, sortOrder: 1 }, { id: "a", tableNumber: 2, qrToken: "tbl-b", isActive: true, sortOrder: 2 }]);
  check("duplicate stored ids → duplicate_stored_ids", T.reorderTables(A, ["a"]).reason === "duplicate_stored_ids");
  reset();
  put(A, [{ id: 7, tableNumber: 1, qrToken: "tbl-a", isActive: true, sortOrder: 1 }, { id: "b", tableNumber: 2, qrToken: "tbl-b", isActive: true, sortOrder: 2 }]);
  check("a stored number id (number/string mismatch) → invalid_stored_ids, never coerced", T.reorderTables(A, ["7", "b"]).reason === "invalid_stored_ids");

  reset();
  put(A, legacyList(A));
  const b9 = raw(A);
  ls.full = true;
  const qf = quiet(() => T.reorderTables(A, moved));
  check("failed write → write_failed, storage unchanged, no event", qf.r.ok === false && qf.r.reason === "write_failed" && raw(A) === b9 && qf.evented === 0, qf);
  ls.full = false;

  /* Staff Ordering uses its own comparator over the same list. */
  T.reorderTables(A, moved);
  const staff = [...T.getTables(A)].sort((a, b) => (a.sortOrder ?? a.tableNumber ?? 0) - (b.sortOrder ?? b.tableNumber ?? 0) || (a.tableNumber ?? 0) - (b.tableNumber ?? 0));
  check("Staff Ordering's comparator shows the same new sequence", staff.map((t) => t.id).join() === moved.join(), staff.map((t) => t.id));
}

/* ═══ A7 — next number, scoping, permission ══════════════════════════════ */
section("A7 Next number, two restaurants, permission");
{
  reset();
  if (!has("suggestNextTableNumber")) check("suggestNextTableNumber exists", false);
  else {
    put(A, legacyList(A));
    check("next number = highest valid + 1 (legacy \"12\" counts → 13)", T.suggestNextTableNumber(A) === 13, T.suggestNextTableNumber(A));
    put(A, [{ id: "x", tableNumber: "abc" }, { id: "y", tableNumber: -4 }, { id: "z", tableNumber: 2.5 }]);
    check("invalid numbers are ignored → 1", T.suggestNextTableNumber(A) === 1);
    put(A, []);
    check("empty restaurant → 1", T.suggestNextTableNumber(A) === 1);
    put(A, "{bad");
    check("unreadable storage → null (no misleading suggestion)", T.suggestNextTableNumber(A) === null);
  }

  reset();
  put(A, legacyList(A));
  put(B, legacyList(B));
  const bBefore = raw(B);
  T.createTable(A, { tableNumber: 40, displayName: "" });
  T.updateTable(A, "tbl_2", { displayName: "A only" });
  T.regenerateQrToken(A, "tbl_1");
  T.deleteTable(A, "tbl_4");
  has("reorderTables") && T.reorderTables(A, displayIds(A).reverse());
  check("every write to restaurant A leaves restaurant B byte-identical", raw(B) === bBefore);
  check("change events name restaurant A only", events.length > 0 && events.every((s) => s === A), events);
  check("the same table id in B is not found through A after A deletes it", T.getTableById(A, "tbl_4") === null && T.getTableById(B, "tbl_4") !== null);

  const s = (role) => ({ restaurantSlug: R, role, name: "QA", username: `qa.${role}` });
  check("Admin has TABLES_ACCESS_MANAGE", P.can(s("admin"), P.PERMISSIONS.TABLES_ACCESS_MANAGE) === true);
  check("Cashier does not", P.can(s("cashier"), P.PERMISSIONS.TABLES_ACCESS_MANAGE) === false);
  check("Kitchen does not", P.can(s("kitchen"), P.PERMISSIONS.TABLES_ACCESS_MANAGE) === false);
  check("no session does not", P.can(null, P.PERMISSIONS.TABLES_ACCESS_MANAGE) === false);
}

/* ═══ B1 — direct QR access ══════════════════════════════════════════════ */
section("B1 Direct QR access");
{
  reset();
  put(R, legacyList(R));
  const ok = (tok) => T.resolveTableAccess(R, tok);
  check("seed QR token resolves", ok("table-1-token").ok === true && ok("table-1-token").table.id === "tbl_1");
  check("generated QR token resolves", ok("tbl-qa9aaaa1").ok === true && ok("tbl-qa9aaaa1").table.id === "tbl_qa9");
  check("a legacy printed QR value of neither format still resolves (printed links keep working)", ok("printed-2024-bar12").ok === true);
  check("unknown token → token (with restaurant)", ok("tbl-zzzzzzz").reason === "token" && !!ok("tbl-zzzzzzz").restaurant);
  check("inactive table → inactive", ok("table-4-token").reason === "inactive");
  check("unknown restaurant → restaurant", T.resolveTableAccess("qa-nowhere", "table-1-token").reason === "restaurant");
  check("non-string / empty tokens → token", [undefined, null, "", 5, {}].every((t) => T.resolveTableAccess(R, t).ok === false));
  check("resolving writes nothing", quiet(() => { ok("table-1-token"); ok("nfc-qa9bbbb1"); }).wrote === 0);
  check("accessMethod is \"qr\"", ok("table-1-token").accessMethod === "qr");
}

/* ═══ B2 — NFC refused on the direct path ════════════════════════════════ */
section("B2 NFC refused (direct)");
{
  reset();
  put(R, legacyList(R));
  const res = (tok) => T.resolveTableAccess(R, tok);
  const nfcCases = [
    ["stored NFC seed token (table-1-nfc)", "table-1-nfc"],
    ["stored generated NFC token (nfc-qa9bbbb1)", "nfc-qa9bbbb1"],
    ["stored legacy nfcToken of no known format", "legacy-nfc-two"],
    ["NFC seed format not stored (table-7-nfc)", "table-7-nfc"],
    ["rotated-away generated NFC token (nfc-oldold1)", "nfc-oldold1"],
  ];
  const seen = {};
  for (const [label, tok] of nfcCases) {
    const r = res(tok);
    seen[tok] = r.ok ? `ACCEPTED → ${r.table?.id}` : r.reason;
    check(`${label} → refused`, r.ok === false && r.reason === "token", r.ok ? { acceptedAs: r.table?.id, method: r.accessMethod } : r.reason);
  }
  outcomes.directNfc = seen;
  check("getTableByAnyToken (NFC lookup) is no longer exported", !has("getTableByAnyToken"));
  check("getTableByToken refuses an NFC value", T.getTableByToken(R, "nfc-qa9bbbb1") === null && T.getTableByToken(R, "table-1-nfc") === null);
  check("getTableByToken still finds a QR value", T.getTableByToken(R, "tbl-qa9aaaa1")?.id === "tbl_qa9");

  reset();
  const col = legacyList(R);
  col[2].qrToken = "nfc-qa9bbbb1"; // a QR equal to another record's legacy NFC token
  put(R, col);
  check("a QR value colliding with a stored legacy nfcToken is ambiguous → refused", T.resolveTableAccess(R, "nfc-qa9bbbb1").ok === false);
  reset();
  const twin = legacyList(R);
  twin[2].qrToken = "tbl-qa9aaaa1";
  put(R, twin);
  check("two tables sharing one QR value → refused (no guessing)", T.resolveTableAccess(R, "tbl-qa9aaaa1").ok === false);
}

/* ═══ B3 — established-session continuation ══════════════════════════════ */
section("B3 Session continuation (Phase 93.1 preserved, NFC closed)");
{
  reset();
  const list = legacyList(R);
  list[1].qrToken = "tbl-qanew01"; // tbl_qa9's QR was rotated: tbl-qa9aaaa1 → tbl-qanew01
  put(R, list);
  const cust = (tok, s) => T.resolveCustomerAccess(R, tok, s);

  const r = cust("tbl-qa9aaaa1", session());
  check("rotated generated QR + completed QR session → continues (viaSession)", r.ok === true && r.viaSession === true && r.table?.id === "tbl_qa9", r);
  check("the new QR resolves directly", cust("tbl-qanew01", null).ok === true);

  reset();
  const l2 = legacyList(R);
  l2[0].qrToken = "tbl-qanew02"; // seed QR rotated away
  put(R, l2);
  check("rotated seed QR + completed session → continues",
    T.resolveCustomerAccess(R, "table-1-token", session({ tableId: "tbl_1", qrToken: "table-1-token" })).ok === true);

  reset();
  put(R, list);
  const refuse = (label, tok, s) => {
    const x = cust(tok, s);
    check(`${label} → refused`, x.ok === false, x.ok ? { acceptedAs: x.table?.id, via: x.viaSession, method: x.accessMethod } : x.reason);
    return x;
  };
  const sessionSeen = {};
  const rec = (k, x) => { sessionSeen[k] = x.ok ? `ACCEPTED → ${x.table?.id}` : x.reason; };
  rec("currentNfcSession", refuse("session entered by a CURRENT stored NFC token", "nfc-qa9bbbb1", session({ qrToken: "nfc-qa9bbbb1" })));
  rec("rotatedNfcSession", refuse("session entered by a ROTATED-AWAY NFC token", "nfc-oldold1", session({ qrToken: "nfc-oldold1" })));
  rec("nfcSeedSession", refuse("session entered by an NFC seed token", "table-1-nfc", session({ tableId: "tbl_1", qrToken: "table-1-nfc" })));
  rec("legacyNfcSession", refuse("session entered by a legacy NFC value of no format", "legacy-nfc-two", session({ tableId: "tbl_2", qrToken: "legacy-nfc-two" })));
  refuse("session token with no QR provenance (fail closed)", "printed-2019-gone", session({ qrToken: "printed-2019-gone" }));
  refuse("URL token differs from the session's token", "tbl-qa9zzzz9", session());
  refuse("session from another restaurant", "tbl-qa9aaaa1", session({ restaurantSlug: "other" }));
  refuse("entry not completed (no guest name)", "tbl-qa9aaaa1", session({ customerName: "" }));
  refuse("no tableId in the session", "tbl-qa9aaaa1", session({ tableId: undefined }));
  refuse("session table no longer exists", "tbl-qa9aaaa1", session({ tableId: "tbl_gone" }));
  refuse("no session", "tbl-qa9aaaa1", null);
  refuse("malformed session", "tbl-qa9aaaa1", "not-an-object");
  outcomes.sessionNfc = sessionSeen;

  reset();
  const l3 = legacyList(R);
  l3[1].qrToken = "tbl-qanew01";
  l3[1].isActive = false;
  put(R, l3);
  check("rotated QR session for a now-inactive table → inactive (never a bypass)",
    T.resolveCustomerAccess(R, "tbl-qa9aaaa1", session()).reason === "inactive");

  reset();
  const l4 = legacyList(R);
  l4[1].qrToken = "tbl-qanew01";
  l4.push({ ...l4[1], tableNumber: 77 });
  put(R, l4);
  check("duplicate stored ids for the session's table → refused", T.resolveCustomerAccess(R, "tbl-qa9aaaa1", session()).ok === false);

  reset();
  put(R, legacyList(R));
  check("a Table 9 session never authorises Table 1's valid QR as Table 9",
    T.resolveCustomerAccess(R, "table-1-token", session()).table?.id === "tbl_1");
}

/* ═══ B4 — unreadable storage authorises nothing ═════════════════════════ */
section("B4 Unreadable storage");
{
  reset();
  put(R, "{corrupt");
  const d = T.resolveTableAccess(R, "table-1-token");
  check("seed QR against an unreadable store → refused (the display fallback is not a credential)", d.ok === false && d.reason === "token", d);
  const s = T.resolveCustomerAccess(R, "table-1-token", session({ tableId: "tbl_1", qrToken: "table-1-token" }));
  check("…and the session path refuses too", s.ok === false, s);
  check("…and nothing was written over the corrupt value", raw(R) === "{corrupt");
}

/* ═══ B5 — no NFC is issued anywhere ═════════════════════════════════════ */
section("B5 Nothing issues NFC");
{
  reset();
  put(A, legacyList(A));
  const made = [];
  for (let i = 0; i < 120; i++) { const r = T.createTable(A, { tableNumber: 100 + i }); if (r.ok) made.push(r.table); }
  check("120 new tables: all QR-provenance tokens, none NFC-shaped, none carry nfcToken",
    made.length === 120 && made.every((t) => /^tbl-[0-9a-z]{1,8}$/.test(t.qrToken) && !("nfcToken" in t)));
  check("all QR tokens unique", new Set(stored(A).map((t) => t.qrToken)).size === stored(A).length);
  if (has("isRetiredNfcCredential")) {
    check("isRetiredNfcCredential: formats", T.isRetiredNfcCredential("nfc-x") && T.isRetiredNfcCredential("table-3-nfc") && !T.isRetiredNfcCredential("table-3-token") && !T.isRetiredNfcCredential("tbl-abc"));
    check("isRetiredNfcCredential: stored legacy value", T.isRetiredNfcCredential("legacy-nfc-two", legacyList(A)));
  }
}

/* ═══ B6 — a duplicated CURRENT QR is ambiguous, never a rotated-away token ═ */
/* Phase 129.1. resolveTableAccess refuses a token that two stored tables
   both carry as their current QR; it reports that as reason "token". The
   session fallback must not read that as "this token was rotated away": the
   token IS current, just ambiguous, so an old session naming either table
   must not be rescued. Read-only throughout — nothing is repaired. */
section("B6 Duplicate current QR refused (Phase 129.1)");
{
  const DUP = "tbl-qadup001";
  const dupList = (inactiveId) => {
    const l = legacyList(R);
    for (const t of l) if (t.id === "tbl_qa9" || t.id === "tbl_2") t.qrToken = DUP;
    if (inactiveId) l.find((t) => t.id === inactiveId).isActive = false;
    return l;
  };
  const dupSeen = {};
  const run = (label, list, tok, s, k) => {
    reset();
    put(R, list);
    const before = raw(R);
    const { r, wrote, evented } = quiet(() => T.resolveCustomerAccess(R, tok, s));
    dupSeen[k] = r.ok ? `ACCEPTED → ${r.table?.id} via ${r.accessMethod}` : r.reason;
    check(`${label} → refused as an unrecognised code`, r.ok === false && r.reason === "token",
      r.ok ? { acceptedAs: r.table?.id, via: r.viaSession, method: r.accessMethod } : r.reason);
    check(`${label} → storage untouched, no event`, raw(R) === before && wrote === 0 && evented === 0, { wrote, evented });
  };

  reset();
  put(R, dupList());
  const d = T.resolveTableAccess(R, DUP);
  check("direct: two active tables share one current QR → refused (token)", d.ok === false && d.reason === "token", d);

  run("both active, session names tbl_qa9", dupList(), DUP, session({ qrToken: DUP }), "activeQa9");
  run("both active, session names tbl_2", dupList(), DUP, session({ tableId: "tbl_2", tableNumber: 2, qrToken: DUP }), "active2");
  run("mixed: tbl_2 inactive, session names active tbl_qa9", dupList("tbl_2"), DUP, session({ qrToken: DUP }), "mixedQa9");
  run("mixed: tbl_qa9 inactive, session names active tbl_2", dupList("tbl_qa9"), DUP, session({ tableId: "tbl_2", tableNumber: 2, qrToken: DUP }), "mixed2");
  run("both active, no session", dupList(), DUP, null, "noSession");

  reset();
  const seedDup = legacyList(R);
  seedDup.find((t) => t.id === "tbl_2").qrToken = "table-1-token";
  put(R, seedDup);
  const sd = T.resolveCustomerAccess(R, "table-1-token", session({ tableId: "tbl_1", tableNumber: 1, qrToken: "table-1-token" }));
  dupSeen.seedDup = sd.ok ? `ACCEPTED → ${sd.table?.id}` : sd.reason;
  check("seed-format QR duplicated on two tables + session → refused", sd.ok === false && sd.reason === "token", sd);

  /* Positive control: the legitimate rotation rescue still works when the
     old token is truly absent from every current QR. */
  reset();
  const rot = legacyList(R);
  rot.find((t) => t.id === "tbl_qa9").qrToken = "tbl-qanew09";
  put(R, rot);
  const before = raw(R);
  const { r: ok, wrote } = quiet(() => T.resolveCustomerAccess(R, "tbl-qa9aaaa1", session()));
  check("isolated rotated QR (old token in no record) + completed session → continues",
    ok.ok === true && ok.viaSession === true && ok.table?.id === "tbl_qa9" && raw(R) === before && wrote === 0, ok);
  outcomes.duplicateQr = dupSeen;
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nTables & QR access: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
