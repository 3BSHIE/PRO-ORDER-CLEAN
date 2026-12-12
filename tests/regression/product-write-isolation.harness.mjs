// Phase 126.1e — PRODUCT write-isolation regression suite.
//
// Imports the real src/lib/menuData.js (and its real dependencies) into plain
// Node with an in-memory localStorage shim and fixed fixtures, so no browser
// profile and no restaurant data is ever read or written.
//
// Protects: a create / update / delete of ONE product must write back every
// other product byte for byte (no read normalization persisted), reject
// invalid input without writing, refuse to overwrite an unusable stored list
// with the seed menu, seed on first use, and never touch another restaurant
// or historical orders.
//
// Usage (from the repository root):
//   npm run test:products
//   node tests/regression/product-write-isolation.harness.mjs [--root <dir>] [--outcomes <file>]
//     --root <dir>       run against another copy of the source tree
//     --outcomes <file>  also write the recorded return values as JSON
// Exit code: 0 when every check passes, 1 when any fails, 2 on a setup error.
import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";
import fs from "node:fs";

/* ── where the source under test lives ─────────────────────────────────────
   Default: this repository, resolved from this file's own location, so the
   suite always exercises the checked-out source. --root points it at another
   copy of the source tree instead (for example an extract of an older commit,
   to confirm the suite still detects a historical defect). */
const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const outcomesFile = opt("--outcomes");
const label = opt("--root") ? repoRoot : "this repository";
if (!fs.existsSync(path.join(repoRoot, "src", "lib", "menuData.js"))) {
  console.error(`No src/lib/menuData.js under ${repoRoot}`);
  process.exit(2);
}
if (typeof EventTarget !== "function" || typeof CustomEvent !== "function") {
  console.error(`Node ${process.version} lacks a global EventTarget/CustomEvent; use Node 20 or newer.`);
  process.exit(2);
}

/* ── shims ──────────────────────────────────────────────────────────────── */
class MemStorage {
  constructor() { this.m = new Map(); this.throwing = false; }
  _gate() { if (this.throwing) throw new Error("SecurityError: storage is disabled"); }
  getItem(k) { this._gate(); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { this._gate(); this.m.set(k, String(v)); }
  removeItem(k) { this._gate(); this.m.delete(k); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const ls = new MemStorage();
/* defineProperty rather than assignment: Node versions with Web Storage enabled
   define localStorage as an accessor backed by Node's own store. Replacing the
   property outright guarantees menuData.js sees this in-memory shim. */
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });
const events = [];
window.addEventListener("pro-order-menu-change", (e) => events.push(e.detail.restaurantSlug));

const mod = (p) => import(pathToFileURL(path.join(repoRoot, p)).href);
const M = await mod("src/lib/menuData.js");
const { MENU_ITEMS: SEED_ITEMS, CATEGORIES: SEED_CATEGORIES } = await mod("src/data/mockMenu.js");
const { getZaatarKnowledge } = await mod("src/lib/zaatarKnowledge.js");

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-a", B = "qa-b";
const KEY = (s) => `pro_order_menu_items:${s}`;
const CAT_KEY = (s) => `pro_order_menu_categories:${s}`;
const ORDERS_KEY = "pro_order_mock_orders";

const CATS = [
  { id: "cat_starters", name: "Starters", sortOrder: 1 },
  { id: "cat_mains", name: { en: "Mains", ar: "أطباق رئيسية" }, sortOrder: 2 },
  { id: "cat_desserts", name: "Desserts", sortOrder: 3 },
];

// 1. Legacy: pre-Phase-80 choice group (`required`, no bounds, options
//    without isAvailable), legacy flags, no label fields, an unknown extra key.
const LEGACY = {
  id: "legacy_1", categoryId: "cat_starters", name: "Old Hummus", description: "Classic",
  price: 4.5, imageUrl: "https://example.invalid/hummus.jpg",
  isAvailable: true, isFeatured: false, isPopular: true, sortOrder: 2,
  removableIngredients: ["Parsley"],
  choices: [{ id: "ch_l1", name: "Bread", required: true,
    options: [{ id: "op_l1", name: "Pita", price: 0 }, { id: "op_l2", name: "Saj", price: 0.5 }] }],
  paidAddOns: [{ id: "ao_l1", name: "Extra oil", price: 0.25 }],
  legacyExtra: "keep-me",
};
// 2. Modern: localized text, conditional group, unavailable option, add-ons,
//    badge + built-in and custom label refs, asset image, Zaatar knowledge,
//    configured customization positions. Group keys in authored order, which
//    is NOT the order the read normalizer emits.
const MODERN = {
  id: "modern_1", categoryId: "cat_mains",
  name: { en: "Mixed Grill", ar: "مشاوي مشكلة" },
  description: { en: "Charcoal grilled", ar: "على الفحم" },
  price: 12, imageUrl: "asset:img_qa_modern",
  isAvailable: true, isFeatured: false, isPopular: false,
  promoBadge: "new", attributes: ["spicy", "lbl_custom_qa"],
  zaatarKnowledge: "Lamb and chicken.\nلا يحتوي على مكسرات.",
  sortOrder: 1, removableIngredients: [], removalsSortOrder: 250, addOnsSortOrder: 90,
  choices: [
    { id: "ch_m1", name: { en: "Doneness", ar: "درجة الاستواء" }, minSelections: 1, maxSelections: 1,
      options: [
        { id: "op_m1", name: { en: "Medium", ar: "وسط" }, price: 0, isAvailable: true },
        { id: "op_m2", name: { en: "Well done", ar: "مستوي" }, price: 0, isAvailable: false },
      ] },
    { id: "ch_m2", name: { en: "Sauce", ar: "صوص" }, sortOrder: 205,
      visibilityCondition: { parentGroupId: "ch_m1", triggerOptionId: "op_m1" },
      minSelections: 0, maxSelections: 2,
      options: [
        { id: "op_m3", name: { en: "Garlic", ar: "ثوم" }, price: 0.5, isAvailable: true },
        { id: "op_m4", name: { en: "Chili", ar: "حار" }, price: 0.75, isAvailable: true },
      ] },
  ],
  paidAddOns: [{ id: "ao_m1", name: { en: "Fries", ar: "بطاطا" }, price: 1.5 }],
};
// 3. Target for edit / delete: legacy `required:false` group.
const TARGET = {
  id: "target_1", categoryId: "cat_starters", name: "Fattoush", description: "",
  price: 5, imageUrl: null, isAvailable: true, isFeatured: false, isPopular: false,
  sortOrder: 5, removableIngredients: ["Onion"],
  choices: [{ id: "ch_t1", name: "Dressing", required: false, maxSelections: 1,
    options: [{ id: "op_t1", name: "Pomegranate", price: 0 }] }],
  paidAddOns: [],
};
// 4. A product carrying a malformed condition stored by some other route —
//    the read normalizer drops it, so a write of the normalized list deletes it.
const ODD = {
  id: "legacy_2", categoryId: "cat_desserts", name: "Kunafa", description: "Hot",
  price: 6, imageUrl: null, isAvailable: false, isFeatured: true, isPopular: false, sortOrder: 3,
  removableIngredients: [],
  choices: [{ id: "ch_o1", name: "Cheese", minSelections: 0, maxSelections: 1,
    visibilityCondition: { parentGroupId: 5 },
    options: [{ id: "op_o1", name: "Nabulsi", price: 0, isAvailable: true }] }],
  paidAddOns: [],
};
const FIX_A = [LEGACY, MODERN, TARGET, ODD];
const FIX_B = [{
  id: "b_item_1", categoryId: "cat_starters", name: "Other venue soup", description: "",
  price: 3, imageUrl: null, isAvailable: true, isFeatured: false, isPopular: false, sortOrder: 1,
  removableIngredients: [],
  choices: [{ id: "b_ch", name: "Size", required: true, options: [{ id: "b_op", name: "Bowl", price: 0 }] }],
  paidAddOns: [],
}];
const ORDERS = [{ id: "ord_1", restaurantSlug: A, items: [{ itemId: "target_1", name: "Fattoush", unitPrice: 5, quantity: 2 }] }];

function reset() {
  ls.m.clear(); ls.throwing = false;
  ls.setItem(KEY(A), JSON.stringify(FIX_A));
  ls.setItem(CAT_KEY(A), JSON.stringify(CATS));
  ls.setItem(KEY(B), JSON.stringify(FIX_B));
  ls.setItem(CAT_KEY(B), JSON.stringify(CATS));
  ls.setItem(ORDERS_KEY, JSON.stringify(ORDERS));
  events.length = 0;
}
const raw = (s) => ls.m.get(KEY(s));
const stored = (s) => JSON.parse(raw(s));
const dump = () => JSON.stringify([...ls.m.entries()]);

/* ── reporting ──────────────────────────────────────────────────────────── */
let pass = 0, fail = 0;
const failures = [];
const outcomes = {};
function check(name, cond, detail) {
  if (cond) pass++; else { fail++; failures.push(name); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
function section(t) { console.log(`\n── ${t}`); }

/** Every path whose value differs, plus a note when only key order differs. */
function diffPaths(x, y, p = "") {
  const out = [];
  const isObj = (v) => v && typeof v === "object";
  if (isObj(x) && isObj(y) && Array.isArray(x) === Array.isArray(y)) {
    const keys = new Set([...Object.keys(x), ...Object.keys(y)]);
    for (const k of keys) {
      const q = Array.isArray(x) ? `${p}[${k}]` : p ? `${p}.${k}` : k;
      if (!(k in y)) out.push(`${q}: ${JSON.stringify(x[k])} → (removed)`);
      else if (!(k in x)) out.push(`${q}: (absent) → ${JSON.stringify(y[k])}`);
      else out.push(...diffPaths(x[k], y[k], q));
    }
    if (!out.length && !Array.isArray(x) && JSON.stringify(Object.keys(x)) !== JSON.stringify(Object.keys(y))) {
      out.push(`${p || "(root)"}: key order ${JSON.stringify(Object.keys(x))} → ${JSON.stringify(Object.keys(y))}`);
    }
    return out;
  }
  if (JSON.stringify(x) !== JSON.stringify(y)) out.push(`${p}: ${JSON.stringify(x)} → ${JSON.stringify(y)}`);
  return out;
}

/** The invariant: every product other than `except` is byte-identical at
    per-item JSON level, and the untouched products keep their order. */
function assertUntouched(tag, before, after, except = []) {
  const b = new Map(before.map((i) => [i.id, JSON.stringify(i)]));
  const a = new Map(after.filter(Boolean).map((i) => [i.id, JSON.stringify(i)]));
  const changed = [];
  for (const [id, s] of b) {
    if (except.includes(id)) continue;
    if (a.get(id) !== s) changed.push({ id, diff: a.has(id) ? diffPaths(JSON.parse(s), JSON.parse(a.get(id))) : "MISSING" });
  }
  check(`${tag}: untouched products byte-identical (per-item JSON.stringify)`, changed.length === 0, changed);
  const beforeIds = new Set(before.map((i) => i.id));
  const order = (list) => list.filter((i) => i && beforeIds.has(i.id) && !except.includes(i.id)).map((i) => i.id).join(",");
  check(`${tag}: untouched products keep their order`, order(before) === order(after), `${order(before)} vs ${order(after)}`);
  return changed;
}
function assertOtherRestaurantAndOrders(tag) {
  check(`${tag}: restaurant ${B} raw storage untouched`, raw(B) === JSON.stringify(FIX_B));
  check(`${tag}: historical order snapshots untouched`, ls.m.get(ORDERS_KEY) === JSON.stringify(ORDERS));
}
function assertNoWrite(tag, beforeDump) {
  check(`${tag}: storage byte-identical (no partial write)`, dump() === beforeDump);
  check(`${tag}: no change event`, events.length === 0, events);
}

/* Mirrors AdminMenuItemsScreen's onSave payload (Phase 126.1d), built from the
   normalized item the editor is opened with. */
function editorPayload(view, overrides = {}) {
  return {
    name: view.name, description: view.description, price: view.price,
    categoryId: view.categoryId, imageUrl: (view.imageUrl || "").trim(),
    sortOrder: view.sortOrder, isAvailable: view.isAvailable !== false,
    promoBadge: view.promoBadge ?? null, attributes: view.attributes || [],
    isPopular: view.promoBadge === "popular", isFeatured: false,
    removableIngredients: view.removableIngredients || [],
    removalsSortOrder: view.removalsSortOrder == null ? undefined : view.removalsSortOrder,
    addOnsSortOrder: view.addOnsSortOrder == null ? undefined : view.addOnsSortOrder,
    zaatarKnowledge: getZaatarKnowledge(view) || (Object.prototype.hasOwnProperty.call(view, "zaatarKnowledge") ? "" : undefined),
    choices: (view.choices || []).map((g) => ({
      ...g, required: undefined,
      minSelections: g.minSelections, maxSelections: g.maxSelections,
      visibilityCondition: g.visibilityCondition ?? undefined,
      options: g.options.map((o) => ({ ...o, isAvailable: o.isAvailable !== false })),
    })),
    paidAddOns: (view.paidAddOns || []).map((a) => ({ ...a })),
    ...overrides,
  };
}
const viewOf = (slug, id) => M.getMenuItems(slug).find((i) => i.id === id);

/* ════════════════════════════════════════════════════════════════════════ */
console.log("Phase 126.1e product write-isolation suite");
console.log(`node ${process.version}; source: ${label}`);

section("F. Reads normalize for consumers and never write");
reset();
{
  const before = dump();
  const view = M.getMenuItems(A);
  const lg = view.find((i) => i.id === "legacy_1").choices[0];
  check("F: legacy group read as minSelections 1", lg.minSelections === 1);
  check("F: legacy `required` not present in the consumer view", !("required" in lg));
  check("F: legacy options read with isAvailable:true", lg.options.every((o) => o.isAvailable === true));
  check("F: malformed condition dropped from the consumer view", !("visibilityCondition" in view.find((i) => i.id === "legacy_2").choices[0]));
  check("F: modern condition kept in the consumer view", view.find((i) => i.id === "modern_1").choices[1].visibilityCondition?.triggerOptionId === "op_m1");
  assertNoWrite("F: getMenuItems", before);
}

section("B. Update one product (name + price)");
reset();
{
  const before = stored(A);
  const r = M.updateMenuItem(A, "target_1", { name: "Fattoush Royale", price: "6.25" });
  outcomes["update.rename+price"] = { ok: r.ok, price: r.item?.price, choices: r.item?.choices };
  check("B: ok", r.ok === true, r);
  const after = stored(A);
  const changed = assertUntouched("B", before, after, ["target_1"]);
  if (changed.length) console.log("        evidence (first changed record):\n          " + changed[0].diff.join("\n          "));
  check("B: count stable", after.length === before.length);
  const t = after.find((i) => i.id === "target_1");
  check("B: target name saved", t.name === "Fattoush Royale");
  check("B: target price saved as Number 6.25", t.price === 6.25);
  const unspecified = Object.keys(TARGET).filter((k) => !["name", "price"].includes(k));
  const lost = unspecified.filter((k) => JSON.stringify(t[k]) !== JSON.stringify(TARGET[k]));
  check("B: target's unspecified fields retained as stored", lost.length === 0, lost.map((k) => ({ k, diff: diffPaths(TARGET[k], t[k], k) })));
  check("B: returned item is the read-normalized view", r.item?.choices?.[0]?.minSelections === 0 && !("required" in (r.item?.choices?.[0] || {})));
  check("B: exactly one change event, for this restaurant", events.length === 1 && events[0] === A, events);
  assertOtherRestaurantAndOrders("B");
}

section("B2. Full editor save of the target (blank sort order = unchanged)");
reset();
{
  const before = stored(A);
  const payload = editorPayload(viewOf(A, "target_1"), {
    name: { en: "Fattoush", ar: "فتوش" }, sortOrder: "", zaatarKnowledge: "Sumac, purslane.\r\nContains bread (gluten).  ",
  });
  const r = M.updateMenuItem(A, "target_1", payload);
  check("B2: ok", r.ok === true, r);
  const after = stored(A);
  assertUntouched("B2", before, after, ["target_1"]);
  const t = after.find((i) => i.id === "target_1");
  check("B2: sort order unchanged by a blank value", t.sortOrder === 5, t.sortOrder);
  check("B2: localized name saved", t.name?.ar === "فتوش" && t.name?.en === "Fattoush");
  check("B2: zaatarKnowledge normalized (CRLF→LF, trimmed)", t.zaatarKnowledge === "Sumac, purslane.\nContains bread (gluten).", t.zaatarKnowledge);
  check("B2: the editor's own choices are saved for the target", t.choices[0].minSelections === 0 && !("required" in t.choices[0]) && t.choices[0].options[0].isAvailable === true, t.choices);
  assertOtherRestaurantAndOrders("B2");
}

section("H. Edit the modern product through the editor payload; reopen");
reset();
{
  const before = stored(A);
  const payload = editorPayload(viewOf(A, "modern_1"), { name: { en: "Royal Mixed Grill", ar: "مشاوي ملكية" }, price: 13.5 });
  const r = M.updateMenuItem(A, "modern_1", payload);
  check("H: ok", r.ok === true, r);
  assertUntouched("H", before, stored(A), ["modern_1"]);
  const reopened = viewOf(A, "modern_1");
  check("H: localized name survives reopen", reopened.name.en === "Royal Mixed Grill" && reopened.name.ar === "مشاوي ملكية");
  check("H: conditional group survives reopen", JSON.stringify(reopened.choices[1].visibilityCondition) === JSON.stringify({ parentGroupId: "ch_m1", triggerOptionId: "op_m1" }));
  check("H: unavailable option stays unavailable", reopened.choices[0].options[1].isAvailable === false);
  check("H: custom label ref + badge survive", JSON.stringify(reopened.attributes) === JSON.stringify(["spicy", "lbl_custom_qa"]) && reopened.promoBadge === "new");
  check("H: asset image ref survives", reopened.imageUrl === "asset:img_qa_modern");
  check("H: zaatarKnowledge survives", getZaatarKnowledge(reopened) === MODERN.zaatarKnowledge);
  check("H: add-on and positions survive", reopened.paidAddOns[0].price === 1.5 && reopened.removalsSortOrder === 250 && reopened.addOnsSortOrder === 90);
  assertOtherRestaurantAndOrders("H");
}

section("C. Create one product (sort order omitted)");
reset();
{
  const before = stored(A);
  const r = M.createMenuItem(A, {
    categoryId: "cat_starters", name: { en: "Labneh", ar: "لبنة" }, description: { en: "", ar: "" },
    price: "3.75", imageUrl: " asset:img_qa_new ", isAvailable: true,
    promoBadge: null, attributes: ["lbl_custom_qa"], removableIngredients: ["Mint"],
    zaatarKnowledge: "Sheep milk.\r\nNo nuts.",
    choices: [
      { id: "ch_n1", name: { en: "Bread", ar: "خبز" }, minSelections: 1, maxSelections: 1,
        options: [{ id: "op_n1", name: { en: "Pita", ar: "عربي" }, price: 0, isAvailable: true }] },
      { id: "ch_n2", name: { en: "Topping", ar: "إضافة" }, minSelections: 0, maxSelections: 1,
        visibilityCondition: { parentGroupId: "ch_n1", triggerOptionId: "op_n1" },
        options: [{ id: "op_n2", name: { en: "Za'atar", ar: "زعتر" }, price: "0.40", isAvailable: true }] },
    ],
    paidAddOns: [{ id: "ao_n1", name: { en: "Olives", ar: "زيتون" }, price: "0.5" }],
  });
  outcomes["create.valid"] = { ok: r.ok, keys: r.item && Object.keys(r.item), sortOrder: r.item?.sortOrder };
  check("C: ok", r.ok === true, r);
  const after = stored(A);
  assertUntouched("C", before, after, []);
  check("C: appended last, count +1", after.length === before.length + 1 && after[after.length - 1].id === r.item?.id);
  const maxStarters = Math.max(...FIX_A.filter((i) => i.categoryId === "cat_starters").map((i) => i.sortOrder));
  check(`C: category-relative next sort order (${maxStarters + 1})`, r.item?.sortOrder === maxStarters + 1, r.item?.sortOrder);
  const n = after[after.length - 1];
  check("C: prices normalized to Numbers", n.price === 3.75 && n.choices[1].options[0].price === 0.4 && n.paidAddOns[0].price === 0.5);
  check("C: conditional group stored", n.choices[1].visibilityCondition?.triggerOptionId === "op_n1");
  check("C: image ref trimmed, label ref + zaatar stored", n.imageUrl === "asset:img_qa_new" && n.attributes[0] === "lbl_custom_qa" && n.zaatarKnowledge === "Sheep milk.\nNo nuts.");
  check("C: stored item equals returned item", JSON.stringify(n) === JSON.stringify(r.item));
  check("C: one change event for this restaurant", events.length === 1 && events[0] === A, events);
  assertOtherRestaurantAndOrders("C");
}
reset();
{
  const r = M.createMenuItem(A, { categoryId: "cat_desserts", name: "Plain", price: 2, sortOrder: "" });
  check("C: blank sort order on create = next in category (4)", r.ok && r.item.sortOrder === 4, r.item?.sortOrder);
  const r2 = M.createMenuItem(A, { categoryId: "cat_new_empty", name: "First", price: 2 });
  check("C: first product in an empty category gets sort order 1", r2.ok && r2.item.sortOrder === 1, r2.item?.sortOrder);
  const r3 = M.createMenuItem(A, { categoryId: "cat_starters", name: "Explicit", price: 2, sortOrder: "0" });
  check("C: explicit sort order 0 honoured", r3.ok && r3.item.sortOrder === 0, r3.item?.sortOrder);
  const r4 = M.createMenuItem(A, { categoryId: "cat_mains", name: "No zk", price: 2 });
  check("C: product created without knowledge has no zaatarKnowledge key", r4.ok && !("zaatarKnowledge" in r4.item));
}

section("D. Delete one product");
reset();
{
  const before = stored(A);
  const ok = M.deleteMenuItem(A, "target_1");
  check("D: returns true", ok === true);
  const after = stored(A);
  check("D: target removed, count -1", after.length === before.length - 1 && !after.some((i) => i.id === "target_1"));
  assertUntouched("D", before, after, ["target_1"]);
  check("D: one change event", events.length === 1 && events[0] === A, events);
  assertOtherRestaurantAndOrders("D");
}
reset();
{
  const d0 = dump();
  const ok = M.deleteMenuItem(A, "no_such_item");
  outcomes["delete.missing"] = ok;
  check("D: missing id returns false", ok === false);
  assertNoWrite("D: missing id", d0);
}

section("E. Invalid input never writes");
const invalidCases = [
  ["update.price.abc", () => M.updateMenuItem(A, "target_1", { price: "abc" })],
  ["update.price.negative", () => M.updateMenuItem(A, "target_1", { price: "-1" })],
  ["update.price.zero", () => M.updateMenuItem(A, "target_1", { price: 0 })],
  ["update.nestedOptionPrice", () => M.updateMenuItem(A, "target_1", { name: "X", choices: [{ id: "g", name: "G", minSelections: 0, maxSelections: 1, options: [{ id: "o", name: "O", price: "-2" }] }] })],
  ["update.addOnPrice", () => M.updateMenuItem(A, "target_1", { paidAddOns: [{ id: "a", name: "A", price: "x" }] })],
  ["update.sort.negative", () => M.updateMenuItem(A, "target_1", { sortOrder: -2 })],
  ["update.sort.decimalString", () => M.updateMenuItem(A, "target_1", { sortOrder: "1.5" })],
  ["update.sort.decimalNumber", () => M.updateMenuItem(A, "target_1", { sortOrder: 1.5 })],
  ["update.missingItem", () => M.updateMenuItem(A, "nope", { name: "Ghost" })],
  ["create.price.missing", () => M.createMenuItem(A, { categoryId: "cat_starters", name: "No price" })],
  ["create.price.abc", () => M.createMenuItem(A, { categoryId: "cat_starters", name: "Bad", price: "abc" })],
  ["create.sort.negative", () => M.createMenuItem(A, { categoryId: "cat_starters", name: "Bad", price: 2, sortOrder: "-2" })],
  ["create.sort.decimal", () => M.createMenuItem(A, { categoryId: "cat_starters", name: "Bad", price: 2, sortOrder: "1.5" })],
];
for (const [name, call] of invalidCases) {
  reset();
  const d0 = dump();
  const r = call();
  outcomes[name] = r;
  check(`E: ${name} → ok:false (${r?.reason}${r?.field ? ", " + r.field : ""})`, r && r.ok === false, r);
  assertNoWrite(`E: ${name}`, d0);
}

section("G. Scoped availability write (regression) and cross-restaurant isolation");
reset();
{
  const before = stored(A);
  const item = M.setMenuItemAvailable(A, "legacy_1", false);
  const after = stored(A);
  assertUntouched("G: setMenuItemAvailable", before, after, ["legacy_1"]);
  const l = after.find((i) => i.id === "legacy_1");
  check("G: only isAvailable changed on that product", JSON.stringify(diffPaths(LEGACY, l)) === JSON.stringify(["isAvailable: true → false"]), diffPaths(LEGACY, l));
  check("G: returned view is normalized", item && item.choices[0].minSelections === 1);
  assertOtherRestaurantAndOrders("G");
  // Writes to A in a row never reach B
  M.updateMenuItem(A, "modern_1", { price: 14 });
  M.createMenuItem(A, { categoryId: "cat_mains", name: "Extra", price: 3 });
  M.deleteMenuItem(A, "legacy_2");
  check("G: after update+create+delete on A, B is byte-identical", raw(B) === JSON.stringify(FIX_B));
  check("G: every event named restaurant A", events.every((s) => s === A), events);
}

section("Seed on first use (fresh restaurant, nothing stored)");
{
  const seedJson = SEED_ITEMS.map((i) => JSON.stringify(i));
  ls.m.clear(); events.length = 0;
  const r = M.createMenuItem("qa-fresh", { categoryId: SEED_ITEMS[0].categoryId, name: "Seed test", price: 2 });
  check("Seed: create on a fresh restaurant ok", r.ok === true, r);
  const after = stored("qa-fresh");
  check("Seed: seeded list + 1", after.length === SEED_ITEMS.length + 1);
  const drifted = after.slice(0, SEED_ITEMS.length).map((i, k) => (JSON.stringify(i) === seedJson[k] ? null : { id: i.id, diff: diffPaths(SEED_ITEMS[k], i) })).filter(Boolean);
  check("Seed: seeded products stored exactly as shipped (not normalized)", drifted.length === 0, drifted.slice(0, 2));
  check("Seed: categories seeded too", ls.m.get(CAT_KEY("qa-fresh")) === JSON.stringify(SEED_CATEGORIES));
  ls.m.clear();
  const r2 = M.updateMenuItem("qa-fresh2", SEED_ITEMS[1].id, { price: 9 });
  const after2 = stored("qa-fresh2");
  check("Seed: update on a fresh restaurant ok", r2.ok === true, r2);
  const drifted2 = after2.map((i, k) => (k === 1 || JSON.stringify(i) === seedJson[k] ? null : i.id)).filter(Boolean);
  check("Seed: update changes only its target among seeded products", drifted2.length === 0, drifted2);
  ls.m.clear();
  check("Seed: delete on a fresh restaurant ok", M.deleteMenuItem("qa-fresh3", SEED_ITEMS[0].id) === true);
  check("Seed: delete leaves every other seeded product exact", stored("qa-fresh3").every((i, k) => JSON.stringify(i) === seedJson[k + 1]));
}

section("Malformed stored list is never replaced");
for (const [tag, bad] of [["corrupt JSON", "{not json"], ["object not array", '{"a":1}'], ["empty string", ""], ["JSON null", "null"]]) {
  ls.m.clear(); events.length = 0;
  ls.setItem(KEY("qa-bad"), bad);
  ls.setItem(CAT_KEY("qa-bad"), JSON.stringify(CATS)); // a real restaurant has categories; a missing key would be seeded (unchanged first-use behaviour)
  ls.setItem(KEY(B), JSON.stringify(FIX_B));
  const d0 = dump();
  const rc = M.createMenuItem("qa-bad", { categoryId: "cat_starters", name: "Would overwrite", price: 2 });
  const ru = M.updateMenuItem("qa-bad", SEED_ITEMS[0].id, { price: 3 });
  const rd = M.deleteMenuItem("qa-bad", SEED_ITEMS[0].id);
  outcomes[`malformed.${tag}`] = { create: rc, update: ru, delete: rd };
  check(`Malformed (${tag}): stored value left exactly as found`, ls.m.get(KEY("qa-bad")) === bad, ls.m.get(KEY("qa-bad"))?.slice(0, 80));
  check(`Malformed (${tag}): create refused`, rc.ok === false, rc.ok ? { ok: true, id: rc.item?.id } : rc);
  check(`Malformed (${tag}): update refused`, ru.ok === false, ru.ok ? { ok: true } : ru);
  check(`Malformed (${tag}): delete refused`, rd === false, rd);
  check(`Malformed (${tag}): no writes, no events`, dump() === d0 && events.length === 0, events);
  check(`Malformed (${tag}): consumers still read the seed fallback`, M.getMenuItems("qa-bad").length === SEED_ITEMS.length);
}

section("Storage inaccessible (getItem/setItem throw)");
{
  reset();
  const d0 = dump();
  ls.throwing = true;
  const rc = M.createMenuItem(A, { categoryId: "cat_starters", name: "Nowhere", price: 2 });
  const ru = M.updateMenuItem(A, "target_1", { price: 3 });
  const rd = M.deleteMenuItem(A, "target_1");
  const view = M.getMenuItems(A);
  ls.throwing = false;
  outcomes["inaccessible"] = { create: rc, update: ru, delete: rd };
  check("Inaccessible: create does not report success", rc.ok === false, rc.ok ? { ok: true, id: rc.item?.id } : rc);
  check("Inaccessible: update does not report success", ru.ok === false, ru.ok ? { ok: true } : ru);
  check("Inaccessible: delete returns false", rd === false);
  check("Inaccessible: consumers still read the seed fallback", view.length === SEED_ITEMS.length);
  check("Inaccessible: nothing changed once storage returns", dump() === d0);
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nProduct write isolation: ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
