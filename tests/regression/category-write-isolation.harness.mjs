// Phase 126.2 — CATEGORY write-isolation regression suite (126.2a: reorder
// input validation added; 127.1: the Delete Category dialog's view, DP1–DP3).
//
// Imports the real src/lib/menuData.js (and its real dependencies) into plain
// Node with an in-memory localStorage shim and fixed fixtures, so no browser
// profile and no restaurant data is ever read or written.
//
// Protects: creating, editing, deleting, reordering or changing the Special
// designation of ONE category must write back every unrelated category byte
// for byte, change only the fields the operation legitimately changes, never
// write products or another restaurant, refuse to overwrite an unusable
// stored list with the seed, and refuse a reorder that would duplicate or
// drop a record.
//
// Comparison rule: records are compared as RAW stored JSON, per record, with
// JSON.stringify — never normalized first, since normalizing both sides would
// hide exactly the rewrite under test.
//
// Usage (from the repository root):
//   npm run test:categories
//   node tests/regression/category-write-isolation.harness.mjs [--root <dir>] [--outcomes <file>]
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
const { CATEGORIES: SEED_CATEGORIES, MENU_ITEMS: SEED_ITEMS } = await mod("src/data/mockMenu.js");
const { trimLocalizedText } = await mod("src/lib/localizedContent.js");

/* ── fixtures ───────────────────────────────────────────────────────────── */
const A = "qa-cat-a", B = "qa-cat-b";
const CAT_KEY = (s) => `pro_order_menu_categories:${s}`;
const ITEM_KEY = (s) => `pro_order_menu_items:${s}`;
const LABELS_KEY = (s) => `pro_order_product_labels:${s}`;
const ORDERS_KEY = "pro_order_mock_orders";

// Legacy (pre-Phase-28): no visibility fields, no isSpecial, legacy string name.
const CAT_LEGACY = { id: "cat_legacy", name: "Starters", emoji: "🥗", imageUrl: "https://example.invalid/s.jpg", sortOrder: 2, isActive: true };
// Current format, bilingual, every field present.
const CAT_MODERN = { id: "cat_modern", name: { en: "Mains", ar: "أطباق رئيسية" }, emoji: "🍽️", imageUrl: null, sortOrder: 1, isActive: true, isVisible: true, visibilityMode: "always", visibleFrom: "", visibleUntil: "", isSpecial: false };
// Arabic-only, no imageUrl key, manually hidden, partial newer fields.
const CAT_AR = { id: "cat_ar", name: { en: "", ar: "مشروبات" }, emoji: "🥤", sortOrder: 4, isActive: true, isVisible: false };
// English-only object, off the menu, scheduled overnight, asset image.
const CAT_EN = { id: "cat_en", name: { en: "Desserts", ar: "" }, emoji: "🍮", imageUrl: "asset:img_qa_dessert", sortOrder: 3, isActive: false, visibilityMode: "scheduled", visibleFrom: "18:00", visibleUntil: "02:00" };
// The Special Category.
const CAT_SPECIAL = { id: "cat_special", name: { en: "Chef's Picks", ar: "اختيارات الشيف" }, emoji: "⭐", imageUrl: null, sortOrder: 6, isActive: true, isVisible: true, visibilityMode: "always", visibleFrom: "", visibleUntil: "", isSpecial: true };
// Unknown metadata the app never edits, a string sortOrder, a null value.
const CAT_META = { id: "cat_meta", name: "Grill", emoji: "🔥", sortOrder: "5", isActive: true, posCode: "GR-01", meta: { color: "#a33", tags: ["bbq"] }, legacyExtra: null };
// Empty category (no products) — the deletable one.
const CAT_EMPTY = { id: "cat_empty", name: { en: "Seasonal", ar: "موسمي" }, emoji: "🍂", imageUrl: "", sortOrder: 7, isActive: true, isVisible: true, visibilityMode: "always", visibleFrom: "", visibleUntil: "", isSpecial: false };

// Stored deliberately OUT of sortOrder order, so a re-sort shows up as a diff.
const CATS_A = [CAT_META, CAT_LEGACY, CAT_SPECIAL, CAT_MODERN, CAT_EMPTY, CAT_AR, CAT_EN];
const DISPLAY_A = ["cat_modern", "cat_legacy", "cat_en", "cat_ar", "cat_meta", "cat_special", "cat_empty"];

// Products, including a legacy one whose choice group the item read
// normalizer rewrites — so any category write that re-saved products would show.
const ITEMS_A = [
  { id: "it_hummus", categoryId: "cat_legacy", name: "Hummus", description: "", price: 4, imageUrl: null, isAvailable: true, isFeatured: false, isPopular: false, sortOrder: 1,
    removableIngredients: [], choices: [{ id: "ch1", name: "Bread", required: true, options: [{ id: "o1", name: "Pita", price: 0 }] }], paidAddOns: [] },
  { id: "it_grill", categoryId: "cat_meta", name: { en: "Mixed Grill", ar: "مشاوي" }, description: "", price: 12, imageUrl: null, isAvailable: true, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "it_kebab", categoryId: "cat_modern", name: "Kebab", price: 9, sortOrder: 2, choices: [], paidAddOns: [] },
  { id: "it_tea", categoryId: "cat_ar", name: { en: "", ar: "شاي" }, price: 1, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "it_cake", categoryId: "cat_en", name: "Cake", price: 5, sortOrder: 1, choices: [], paidAddOns: [] },
  { id: "it_pick", categoryId: "cat_special", name: "Chef plate", price: 15, sortOrder: 1, choices: [], paidAddOns: [] },
];
const CATS_B = [
  { id: "cat_legacy", name: "Other venue starters", emoji: "🥗", sortOrder: 2, isActive: true },
  { id: "cat_b_only", name: { en: "B Mains", ar: "رئيسي" }, emoji: "🍽️", sortOrder: 1, isActive: true, isSpecial: true },
];
const ITEMS_B = [{ id: "b_item", categoryId: "cat_legacy", name: "Soup", price: 3, sortOrder: 1, choices: [{ id: "bc", name: "Size", required: true, options: [{ id: "bo", name: "Bowl", price: 0 }] }], paidAddOns: [] }];
const LABELS_A = { promo: [{ id: "lbl_x", name: { en: "House", ar: "خاص" } }], attribute: [] };
const ORDERS = [{ id: "ord_1", restaurantSlug: A, items: [{ itemId: "it_hummus", name: "Hummus", unitPrice: 4, quantity: 1 }] }];

function reset(cats = CATS_A) {
  ls.m.clear(); ls.throwing = false;
  ls.setItem(CAT_KEY(A), JSON.stringify(cats));
  ls.setItem(ITEM_KEY(A), JSON.stringify(ITEMS_A));
  ls.setItem(LABELS_KEY(A), JSON.stringify(LABELS_A));
  ls.setItem(CAT_KEY(B), JSON.stringify(CATS_B));
  ls.setItem(ITEM_KEY(B), JSON.stringify(ITEMS_B));
  ls.setItem(ORDERS_KEY, JSON.stringify(ORDERS));
  events.length = 0;
}
const rawCats = (s) => ls.m.get(CAT_KEY(s));
const storedCats = (s) => JSON.parse(rawCats(s));
const dump = () => JSON.stringify([...ls.m.entries()]);
const dumpExcept = (key) => JSON.stringify([...ls.m.entries()].filter(([k]) => k !== key));
const byId = (list, id) => list.find((c) => c && c.id === id);

/* ── reporting ──────────────────────────────────────────────────────────── */
let pass = 0, fail = 0;
const failures = [];
const outcomes = {};
const scenarios = new Set();
function check(name, cond, detail) {
  scenarios.add(currentSection);
  if (cond) pass++; else { fail++; failures.push(name); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
let currentSection = "";
function section(t) { currentSection = t; console.log(`\n── ${t}`); }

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

/**
 * The invariant. Every category NOT listed in `except` must be byte-identical
 * (per-record JSON.stringify) and keep its array position relative to the
 * other untouched records. With `samePositions`, untouched records must also
 * sit at exactly the same index as before (update / special operations).
 */
function assertUntouched(tag, before, after, except = [], { samePositions = false, keepsSequence = true } = {}) {
  const b = new Map(before.map((c) => [c.id, JSON.stringify(c)]));
  const a = new Map(after.filter(Boolean).map((c) => [c.id, JSON.stringify(c)]));
  const changed = [];
  for (const [id, s] of b) {
    if (except.includes(id)) continue;
    if (a.get(id) !== s) changed.push({ id, diff: a.has(id) ? diffPaths(JSON.parse(s), JSON.parse(a.get(id))) : "MISSING" });
  }
  check(`${tag}: unrelated categories byte-identical (per-record raw JSON)`, changed.length === 0, changed);
  const ids = new Set(before.map((c) => c.id).filter((id) => !except.includes(id)));
  const order = (list) => list.filter((c) => c && ids.has(c.id)).map((c) => c.id).join(",");
  if (keepsSequence) check(`${tag}: unrelated categories keep their stored order`, order(before) === order(after), `${order(before)}  vs  ${order(after)}`);
  if (samePositions) {
    const moved = before.map((c, i) => (except.includes(c.id) || after[i]?.id === c.id ? null : `${c.id}@${i}→${after.findIndex((x) => x?.id === c.id)}`)).filter(Boolean);
    check(`${tag}: unrelated categories keep their exact array index`, moved.length === 0, moved);
  }
  return changed;
}
/** Everything except restaurant A's category key: products, labels, orders, restaurant B. */
function assertNothingElseWritten(tag, beforeOthers) {
  check(`${tag}: products, labels, orders and restaurant ${B} byte-identical`, dumpExcept(CAT_KEY(A)) === beforeOthers);
}
function assertNoWrite(tag, beforeDump) {
  check(`${tag}: storage byte-identical (no write)`, dump() === beforeDump);
  check(`${tag}: no change event`, events.length === 0, events);
}
function assertOneEvent(tag) {
  check(`${tag}: exactly one change event, for ${A}`, events.length === 1 && events[0] === A, events);
}
/** Reading back ("refresh / reopen") must not write, and must agree with storage. */
function assertRereadStable(tag) {
  const d0 = dump();
  const e0 = events.length;
  const v1 = M.getCategories(A);
  const v2 = M.getCategories(A);
  M.getSpecialCategory(A);
  check(`${tag}: re-read (refresh) writes nothing`, dump() === d0 && events.length === e0);
  check(`${tag}: re-read is stable`, JSON.stringify(v1) === JSON.stringify(v2));
  return v1;
}
/** Every product's category reference resolves; no duplicate category ids. */
function assertRelationships(tag) {
  const cats = storedCats(A);
  const ids = cats.map((c) => c.id);
  check(`${tag}: no duplicate category ids`, new Set(ids).size === ids.length, ids);
  const items = JSON.parse(ls.m.get(ITEM_KEY(A)));
  const orphans = items.filter((i) => !ids.includes(i.categoryId)).map((i) => i.id);
  check(`${tag}: every product's categoryId still resolves`, orphans.length === 0, orphans);
}

/* Mirrors CategoryEditorModal's onSave payload AS IT WAS BEFORE PHASE 127.0,
   built from the NORMALIZED category the editor is opened with
   (AdminCategoriesScreen passed the getCategories() view). `{}` means the
   "Add Category" form. Phase 127.0's editor no longer sends emoji, isActive
   or isVisible (see category-availability.harness.mjs, which mirrors the new
   payload); this one is kept as what it now is — a legacy caller sending the
   full older field set — so every guarantee below still holds for it. */
function editorPayload(view = {}, overrides = {}) {
  const visibilityMode = view.visibilityMode === "scheduled" ? "scheduled" : "always";
  const visibleFrom = view.visibleFrom || "07:00";
  const visibleUntil = view.visibleUntil || "12:00";
  return {
    name: trimLocalizedText(view.name ?? ""),
    emoji: (view.emoji || "").trim(),
    imageUrl: (view.imageUrl || "").trim(),
    isActive: view.isActive !== false,
    isVisible: view.isVisible !== false,
    visibilityMode,
    visibleFrom: visibilityMode === "scheduled" ? visibleFrom : "",
    visibleUntil: visibilityMode === "scheduled" ? visibleUntil : "",
    isSpecial: view.isSpecial === true,
    ...overrides,
  };
}
const viewOf = (slug, id) => M.getCategories(slug).find((c) => c.id === id);

/* ════════════════════════════════════════════════════════════════════════ */
console.log("Phase 126.2 category write-isolation suite");
console.log(`node ${process.version}; source: ${label}`);

section("R. Reading normalizes for consumers and never writes");
reset();
{
  const d0 = dump();
  const view = M.getCategories(A);
  check("R: view sorted by sortOrder", view.map((c) => c.id).join(",") === DISPLAY_A.join(","), view.map((c) => c.id));
  const lg = byId(view, "cat_legacy");
  check("R: legacy category reads isVisible:true / always / not special", lg.isVisible === true && lg.visibilityMode === "always" && lg.isSpecial === false && lg.visibleFrom === "");
  check("R: unknown metadata visible to consumers", byId(view, "cat_meta").posCode === "GR-01");
  check("R: Arabic-only name read as stored", JSON.stringify(byId(view, "cat_ar").name) === JSON.stringify(CAT_AR.name));
  check("R: getSpecialCategory finds the designated category", M.getSpecialCategory(A)?.id === "cat_special");
  M.getMenuItems(A);
  assertNoWrite("R: getCategories / getSpecialCategory / getMenuItems", d0);
  // Opening the editor and cancelling never calls the data layer: building the
  // draft from the view is a read, and Cancel only closes the dialog.
  editorPayload(viewOf(A, "cat_legacy"), { name: trimLocalizedText({ en: "Abandoned", ar: "" }) });
  assertNoWrite("R: editor opened + draft built + cancelled", d0);
}

section("C1. Create one category (Add Category form, bilingual name)");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  const r = M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: " Breakfast ", ar: " فطور " }), emoji: "🍳" }));
  outcomes["create.bilingual"] = r && { keys: Object.keys(r), sortOrder: r.sortOrder, isSpecial: r.isSpecial, emoji: r.emoji, imageUrl: r.imageUrl };
  const after = storedCats(A);
  const changed = assertUntouched("C1", before, after);
  if (changed.length) console.log("        evidence (first rewritten record):\n          " + changed[0].diff.join("\n          "));
  check("C1: existing records keep their exact array index (new one appended)", before.every((c, i) => after[i]?.id === c.id), after.map((c) => c.id));
  check("C1: count +1, new record last", after.length === before.length + 1 && after[after.length - 1].id === r?.id);
  const n = after[after.length - 1];
  check("C1: sortOrder = max + 1 (8)", n.sortOrder === 8, n.sortOrder);
  check("C1: name stored trimmed and bilingual", n.name?.en === "Breakfast" && n.name?.ar === "فطور", n.name);
  check("C1: defaults as before (imageUrl null, visible, always, not special)", n.imageUrl === null && n.isVisible === true && n.visibilityMode === "always" && n.isSpecial === false && n.isActive === true);
  check("C1: new id is a generated cat_ id, distinct", /^cat_/.test(n.id) && !before.some((c) => c.id === n.id));
  check("C1: an explicit emoji from a legacy caller is still stored as given (Phase 127.0)", n.emoji === "🍳", n.emoji);
  check("C1: Special designation unchanged", byId(after, "cat_special").isSpecial === true);
  assertOneEvent("C1");
  assertNothingElseWritten("C1", others);
  const v = assertRereadStable("C1");
  check("C1: new category displays last", v[v.length - 1].id === n.id);
  assertRelationships("C1");
}

section("C2. Create with an English-only, then an Arabic-only name; no emoji invented");
reset();
{
  const before = storedCats(A);
  const r1 = M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: "Sides", ar: "" }) }));
  const r2 = M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: "", ar: "سلطات" }) }));
  const after = storedCats(A);
  assertUntouched("C2", before, after);
  check("C2: two appended, sortOrders 8 then 9", after.length === before.length + 2 && after[7].sortOrder === 8 && after[8].sortOrder === 9);
  /* Updated in Phase 127.0, transparently. Until then this asserted that a
     blank emoji defaulted to "🍽️". The owner discontinued category emoji as
     a system feature (nothing shows or edits it), and a new category "should
     not require emoji data" — so createCategory no longer invents one. What
     the assertion protected is kept: a blank emoji yields a defined,
     predictable record. An explicit emoji from a legacy caller is still
     stored as given (C1), and existing records keep theirs (U2, R). */
  check("C2: blank emoji invents none (Phase 127.0; was the 🍽️ default)", r1 && !("emoji" in r1) && !("emoji" in after[7]) && !("emoji" in after[8]));
  check("C2: English-only and Arabic-only names stored as given", after[7].name.en === "Sides" && after[7].name.ar === "" && after[8].name.ar === "سلطات" && after[8].name.en === "");
  check("C2: two events", events.length === 2);
  assertRelationships("C2");
  void r2;
}

section("C3. Create a category already designated Special (replaces the holder)");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  const r = M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: "Tonight", ar: "الليلة" }), isSpecial: true }));
  const after = storedCats(A);
  assertUntouched("C3", before, after, ["cat_special"]);
  check("C3: previous holder: only isSpecial true → false", JSON.stringify(diffPaths(CAT_SPECIAL, byId(after, "cat_special"))) === JSON.stringify(["isSpecial: true → false"]), diffPaths(CAT_SPECIAL, byId(after, "cat_special")));
  check("C3: new category holds the designation", byId(after, r?.id)?.isSpecial === true && after.filter((c) => c.isSpecial === true).length === 1);
  check("C3: one write", events.length === 1);
  assertNothingElseWritten("C3", others);
  check("C3: getSpecialCategory returns the new one", M.getSpecialCategory(A)?.id === r?.id);
}

section("U1. Edit one category through the editor (rename a current-format record)");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  const r = M.updateCategory(A, "cat_modern", editorPayload(viewOf(A, "cat_modern"), { name: trimLocalizedText({ en: "Grills & Mains", ar: "مشاوي وأطباق" }) }));
  outcomes["update.rename"] = r && { keys: Object.keys(r), isSpecial: r.isSpecial, sortOrder: r.sortOrder };
  const after = storedCats(A);
  const changed = assertUntouched("U1", before, after, ["cat_modern"], { samePositions: true });
  if (changed.length) console.log("        evidence (first rewritten record):\n          " + changed[0].diff.join("\n          "));
  const t = byId(after, "cat_modern");
  // The editor sends imageUrl: "" for "no image" (its own payload, unchanged
  // existing behaviour on the edited record), so null → "" is expected here.
  check("U1: target changed only in its name (+ the editor's own empty imageUrl)", JSON.stringify(diffPaths(CAT_MODERN, t)) === JSON.stringify(['name.en: "Mains" → "Grills & Mains"', 'name.ar: "أطباق رئيسية" → "مشاوي وأطباق"', 'imageUrl: null → ""']), diffPaths(CAT_MODERN, t));
  check("U1: target keeps id and sortOrder", t.id === "cat_modern" && t.sortOrder === 1);
  check("U1: returned category is the normalized view", r && r.isSpecial === false && r.visibilityMode === "always");
  assertOneEvent("U1");
  assertNothingElseWritten("U1", others);
  const v = assertRereadStable("U1");
  check("U1: display order unchanged", v.map((c) => c.id).join(",") === DISPLAY_A.join(","));
  check("U1: renamed category's products still reference it", JSON.parse(ls.m.get(ITEM_KEY(A))).filter((i) => i.categoryId === "cat_modern").length === 1);
  assertRelationships("U1");
}

section("U2. Edit a LEGACY category: others (legacy included) are not migrated");
reset();
{
  const before = storedCats(A);
  const r = M.updateCategory(A, "cat_legacy", editorPayload(viewOf(A, "cat_legacy"), { emoji: "🫒" }));
  const after = storedCats(A);
  assertUntouched("U2", before, after, ["cat_legacy"], { samePositions: true });
  const t = byId(after, "cat_legacy");
  check("U2: target keeps id, sortOrder, image, isActive", t.id === "cat_legacy" && t.sortOrder === 2 && t.imageUrl === CAT_LEGACY.imageUrl && t.isActive === true);
  check("U2: target emoji saved", t.emoji === "🫒");
  check("U2: target receives the editor's own fields (existing behaviour)", t.isVisible === true && t.visibilityMode === "always" && t.isSpecial === false && t.visibleFrom === "" && t.visibleUntil === "");
  check("U2: legacy string name becomes { en, ar } only on the edited record", JSON.stringify(t.name) === JSON.stringify({ en: "Starters", ar: "" }), t.name);
  check("U2: the other legacy-shaped record still has no isSpecial / isVisible keys", !("isSpecial" in byId(after, "cat_meta")) && !("isVisible" in byId(after, "cat_meta")));
  check("U2: returned view normalized", r?.isSpecial === false);
}

section("U3. Partial patch (no UI caller): fields outside the patch stay as stored");
reset();
{
  const before = storedCats(A);
  M.updateCategory(A, "cat_meta", { name: "Charcoal Grill" });
  const after = storedCats(A);
  assertUntouched("U3", before, after, ["cat_meta"], { samePositions: true });
  check("U3: target differs only in name", JSON.stringify(diffPaths(CAT_META, byId(after, "cat_meta"))) === JSON.stringify(['name: "Grill" → "Charcoal Grill"']), diffPaths(CAT_META, byId(after, "cat_meta")));
}

section("U4. Re-saving an unchanged current-format category writes identical bytes");
reset();
{
  const b0 = rawCats(A);
  M.updateCategory(A, "cat_empty", editorPayload(viewOf(A, "cat_empty")));
  check("U4: stored list byte-identical after a no-change save", rawCats(A) === b0, diffPaths(JSON.parse(b0), storedCats(A)).slice(0, 6));
}

section("U5. Edit preserves Arabic-only, English-only and scheduled records");
reset();
{
  const before = storedCats(A);
  M.updateCategory(A, "cat_en", editorPayload(viewOf(A, "cat_en"), { name: trimLocalizedText({ en: "Sweets", ar: "" }) }));
  const after = storedCats(A);
  assertUntouched("U5", before, after, ["cat_en"], { samePositions: true });
  const t = byId(after, "cat_en");
  check("U5: target keeps schedule, off-menu flag, asset image", t.visibilityMode === "scheduled" && t.visibleFrom === "18:00" && t.visibleUntil === "02:00" && t.isActive === false && t.imageUrl === "asset:img_qa_dessert");
  check("U5: Arabic-only record untouched (no imageUrl key added)", !("imageUrl" in byId(after, "cat_ar")) && byId(after, "cat_ar").isVisible === false);
}

section("S1. Special: replace the holder via the editor (Confirm → one write)");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  const r = M.updateCategory(A, "cat_modern", editorPayload(viewOf(A, "cat_modern"), { isSpecial: true }));
  const after = storedCats(A);
  assertUntouched("S1", before, after, ["cat_modern", "cat_special"], { samePositions: true });
  check("S1: previous holder: only isSpecial true → false", JSON.stringify(diffPaths(CAT_SPECIAL, byId(after, "cat_special"))) === JSON.stringify(["isSpecial: true → false"]), diffPaths(CAT_SPECIAL, byId(after, "cat_special")));
  check("S1: target: only isSpecial false → true (+ the editor's own empty imageUrl)", JSON.stringify(diffPaths(CAT_MODERN, byId(after, "cat_modern"))) === JSON.stringify(['imageUrl: null → ""', "isSpecial: false → true"]), diffPaths(CAT_MODERN, byId(after, "cat_modern")));
  check("S1: exactly one Special in storage", after.filter((c) => c.isSpecial === true).length === 1);
  check("S1: returned view is special", r?.isSpecial === true);
  assertOneEvent("S1");
  assertNothingElseWritten("S1", others);
  check("S1: getSpecialCategory → cat_modern", M.getSpecialCategory(A)?.id === "cat_modern");
}

section("S2. Special: remove the designation from its holder");
reset();
{
  const before = storedCats(A);
  M.updateCategory(A, "cat_special", editorPayload(viewOf(A, "cat_special"), { isSpecial: false }));
  const after = storedCats(A);
  assertUntouched("S2", before, after, ["cat_special"], { samePositions: true });
  check("S2: holder: only isSpecial true → false (+ the editor's own empty imageUrl)", JSON.stringify(diffPaths(CAT_SPECIAL, byId(after, "cat_special"))) === JSON.stringify(['imageUrl: null → ""', "isSpecial: true → false"]), diffPaths(CAT_SPECIAL, byId(after, "cat_special")));
  check("S2: no Special remains", M.getSpecialCategory(A) === null);
}

section("S3. Special: assign when none exists (legacy target)");
reset(CATS_A.map((c) => (c.id === "cat_special" ? { ...c, isSpecial: false } : c)));
{
  const before = storedCats(A);
  M.updateCategory(A, "cat_legacy", editorPayload(viewOf(A, "cat_legacy"), { isSpecial: true }));
  const after = storedCats(A);
  assertUntouched("S3", before, after, ["cat_legacy"], { samePositions: true });
  check("S3: target is the only Special", byId(after, "cat_legacy").isSpecial === true && after.filter((c) => c.isSpecial === true).length === 1);
}

section("S4. Special: turning it OFF on a non-holder never clears the real holder");
reset();
{
  const before = storedCats(A);
  M.updateCategory(A, "cat_meta", { isSpecial: false });
  const after = storedCats(A);
  assertUntouched("S4", before, after, ["cat_meta"], { samePositions: true });
  check("S4: holder still holds it", byId(after, "cat_special").isSpecial === true);
  check("S4: target only gains isSpecial:false", JSON.stringify(diffPaths(CAT_META, byId(after, "cat_meta"))) === JSON.stringify(["isSpecial: (absent) → false"]), diffPaths(CAT_META, byId(after, "cat_meta")));
}

section("S5. Editing an unrelated category leaves the Special holder untouched");
reset();
{
  const b = JSON.stringify(CAT_SPECIAL);
  M.updateCategory(A, "cat_ar", editorPayload(viewOf(A, "cat_ar"), { name: trimLocalizedText({ en: "", ar: "مشروبات باردة" }) }));
  check("S5: Special holder byte-identical", JSON.stringify(byId(storedCats(A), "cat_special")) === b);
}

section("S6. Two stored holders (corrupt state): the holder consumers see is the one kept");
// Not producible through the app; checks that the holder the write keeps is
// still the first one in display order, as getSpecialCategory() reports it.
reset(CATS_A.map((c) => (c.id === "cat_meta" ? { ...c, isSpecial: true } : c)));
{
  const seen = M.getSpecialCategory(A)?.id; // meta sortOrder "5" < special 6
  M.updateCategory(A, "cat_ar", editorPayload(viewOf(A, "cat_ar"), { emoji: "🧃" }));
  const after = storedCats(A);
  check("S6: consumers saw cat_meta as Special", seen === "cat_meta", seen);
  check("S6: that holder kept, the other cleared, nothing else on them",
    byId(after, "cat_meta").isSpecial === true &&
    JSON.stringify(diffPaths(CAT_SPECIAL, byId(after, "cat_special"))) === JSON.stringify(["isSpecial: true → false"]),
    after.filter((c) => c.isSpecial === true).map((c) => c.id));
  outcomes["special.twoHolders"] = after.filter((c) => c.isSpecial === true).map((c) => c.id);
}

section("D1. Delete an empty category (permitted)");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  const r = M.deleteCategory(A, "cat_empty");
  outcomes["delete.empty"] = r;
  const after = storedCats(A);
  check("D1: ok", r?.ok === true, r);
  check("D1: removed, count -1", after.length === before.length - 1 && !byId(after, "cat_empty"));
  assertUntouched("D1", before, after, ["cat_empty"]);
  check("D1: remaining records keep their stored sequence", after.map((c) => c.id).join(",") === before.filter((c) => c.id !== "cat_empty").map((c) => c.id).join(","));
  assertOneEvent("D1");
  assertNothingElseWritten("D1", others);
  assertRereadStable("D1");
  assertRelationships("D1");
}

section("D2. Delete blocked: category still has products");
reset();
{
  const d0 = dump();
  const r = M.deleteCategory(A, "cat_legacy");
  outcomes["delete.hasItems"] = r;
  check("D2: refused with has_items / itemCount 1", r?.ok === false && r.reason === "has_items" && r.itemCount === 1, r);
  assertNoWrite("D2", d0);
}

section("D3. Delete a missing id");
reset();
{
  const d0 = dump();
  const r = M.deleteCategory(A, "cat_nope");
  outcomes["delete.notFound"] = r;
  check("D3: refused with not_found", r?.ok === false && r.reason === "not_found", r);
  assertNoWrite("D3", d0);
}

section("D4. Delete the Special category (when empty): no designation transfer");
reset(CATS_A.map((c) => c));
{
  // Move the special's product away first, through the real product writer.
  M.updateMenuItem(A, "it_pick", { categoryId: "cat_modern" });
  events.length = 0;
  const before = storedCats(A);
  const r = M.deleteCategory(A, "cat_special");
  const after = storedCats(A);
  check("D4: ok", r?.ok === true, r);
  assertUntouched("D4", before, after, ["cat_special"]);
  check("D4: nobody else becomes Special", after.every((c) => c.isSpecial !== true));
}

/* ── Phase 126.2a — delete decisions rest on what is actually stored ──────
   checkCategoryDelete() is the read-only twin the confirmation dialog uses;
   it must answer exactly as deleteCategory() does. With product storage
   unreadable, the products are unknown: the delete is refused as
   storage_unavailable, never decided on the demo seed products (which used
   to delete a custom category blind, or refuse a seed-id one as has_items). */
const checkDelete = (slug, id) =>
  typeof M.checkCategoryDelete === "function" ? M.checkCategoryDelete(slug, id) : { missing: "checkCategoryDelete is not exported" };
const SEED_ID_WITH_ITEMS = SEED_CATEGORIES.find((c) => SEED_ITEMS.some((i) => i.categoryId === c.id)).id;
const OWN_SEED_ID_CAT = { id: SEED_ID_WITH_ITEMS, name: "Own category sharing a seed id", emoji: "🍽️", sortOrder: 9, isActive: true };

section("DL1. checkCategoryDelete answers exactly as deleteCategory, and writes nothing");
for (const [tag, id, expected] of [
  ["empty", "cat_empty", { ok: true }],
  ["has items", "cat_legacy", { ok: false, reason: "has_items", itemCount: 1 }],
  ["missing", "cat_nope", { ok: false, reason: "not_found" }],
]) {
  reset();
  const d0 = dump();
  const c = checkDelete(A, id);
  outcomes[`checkDelete.${tag}`] = c;
  check(`DL1 (${tag}): check answers ${JSON.stringify(expected)}`, JSON.stringify(c) === JSON.stringify(expected), c);
  assertNoWrite(`DL1 (${tag}): the check itself`, d0);
  const r = M.deleteCategory(A, id);
  check(`DL1 (${tag}): deleteCategory gives the same answer`, JSON.stringify(r) === JSON.stringify(c), r);
}

section("DL2. Product storage unreadable: delete refused as storage_unavailable");
for (const [tag, bad] of [["not JSON", '{"truncated product data'], ["not an array", '{"items":[]}'], ["empty string", ""]]) {
  for (const id of ["cat_empty", SEED_ID_WITH_ITEMS]) {
    reset([...CATS_A, OWN_SEED_ID_CAT]);
    ls.m.set(ITEM_KEY(A), bad);
    const d0 = dump();
    const c = checkDelete(A, id);
    const r = M.deleteCategory(A, id);
    outcomes[`delete.productsUnreadable.${tag}.${id}`] = r;
    const t2 = `DL2 (${tag}, ${id === "cat_empty" ? "own empty category" : "own category sharing a seed id"})`;
    check(`${t2}: refused with storage_unavailable`, r?.ok === false && r.reason === "storage_unavailable", r);
    check(`${t2}: check agrees`, JSON.stringify(c) === JSON.stringify(r), c);
    assertNoWrite(t2, d0);
  }
}

section("DL3. Category storage unreadable: check and delete both refuse, nothing written");
for (const id of [SEED_ID_WITH_ITEMS, "cat_empty"]) {
  reset();
  ls.m.set(CAT_KEY(A), "{corrupt-qa");
  const d0 = dump();
  const c = checkDelete(A, id);
  const r = M.deleteCategory(A, id);
  check(`DL3 (${id}): refused with storage_unavailable`, r?.ok === false && r.reason === "storage_unavailable", r);
  check(`DL3 (${id}): check agrees`, JSON.stringify(c) === JSON.stringify(r), c);
  assertNoWrite(`DL3 (${id})`, d0);
}

section("DL4. Storage inaccessible: check refuses without throwing");
{
  reset();
  const d0 = dump();
  ls.throwing = true;
  let c, threw = null;
  try { c = checkDelete(A, "cat_empty"); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("DL4: does not throw", threw === null, threw);
  check("DL4: storage_unavailable", c?.ok === false && c.reason === "storage_unavailable", c);
  check("DL4: nothing changed", dump() === d0);
}

section("DL5. Category already removed elsewhere: not_found, nothing written");
reset();
{
  M.deleteCategory(A, "cat_empty"); // the other tab
  events.length = 0;
  const d0 = dump();
  const c = checkDelete(A, "cat_empty");
  const r = M.deleteCategory(A, "cat_empty");
  check("DL5: refused with not_found", r?.ok === false && r.reason === "not_found", r);
  check("DL5: check agrees", JSON.stringify(c) === JSON.stringify(r), c);
  assertNoWrite("DL5", d0);
}

/* ── Phase 127.1 — the Delete Category dialog offers Delete only when
   deleting is actually possible ─────────────────────────────────────────
   describeCategoryDelete() (src/screens/admin/categories/deletePresentation.js)
   turns checkCategoryDelete()'s answer into what the dialog may show. A
   category with products, a missing one and an unreadable menu get no Delete
   button; an unknown answer is never read as permission. The dialog is still
   only a presentation: deleteCategory() re-checks at the moment it runs. */
let describeDelete = null;
try {
  ({ describeCategoryDelete: describeDelete } = await mod("src/screens/admin/categories/deletePresentation.js"));
} catch { /* an older tree without the module: the checks below report it */ }
const describe = (c) => (typeof describeDelete === "function" ? describeDelete(c) : { missing: "deletePresentation.js not found" });

section("DP1. Dialog view from the real check: Delete offered only for an empty category");
for (const [tag, setup, id, kind, canDelete, itemCount] of [
  ["empty", () => reset(), "cat_empty", "confirm", true, 0],
  ["has products", () => reset(), "cat_legacy", "blocked", false, 1],
  ["missing", () => reset(), "cat_nope", "missing", false, 0],
  ["product storage unreadable", () => { reset(); ls.m.set(ITEM_KEY(A), "{broken"); }, "cat_empty", "unavailable", false, 0],
  ["category storage unreadable", () => { reset(); ls.m.set(CAT_KEY(A), "{broken"); }, "cat_empty", "unavailable", false, 0],
]) {
  setup();
  const d0 = dump();
  const v = describe(checkDelete(A, id));
  outcomes[`deleteView.${tag}`] = v;
  check(`DP1 (${tag}): kind ${kind}`, v.kind === kind, v);
  check(`DP1 (${tag}): Delete ${canDelete ? "offered" : "NOT offered"}`, v.canDelete === canDelete, v);
  check(`DP1 (${tag}): item count ${itemCount}`, v.itemCount === itemCount, v);
  assertNoWrite(`DP1 (${tag}): opening the dialog`, d0);
}

section("DP2. Dialog view: storage inaccessible, and answers it does not recognise");
{
  reset();
  ls.throwing = true;
  let v, threw = null;
  try { v = describe(checkDelete(A, "cat_empty")); } catch (e) { threw = String(e); }
  ls.throwing = false;
  check("DP2 (inaccessible): no throw", threw === null, threw);
  check("DP2 (inaccessible): unavailable, Delete NOT offered", v?.kind === "unavailable" && v.canDelete === false, v);
  for (const [tag, answer] of [
    ["null", null], ["undefined", undefined], ["empty object", {}],
    ["ok as a string", { ok: "true" }], ["ok as 1", { ok: 1 }],
    ["write_failed", { ok: false, reason: "write_failed" }], ["unknown reason", { ok: false, reason: "mystery" }],
    ["has_items without a count", { ok: false, reason: "has_items" }],
  ]) {
    const w = describe(answer);
    check(`DP2 (${tag}): Delete NOT offered`, w.canDelete === false, w);
  }
  check("DP2 (has_items without a count): still blocked, count 0", describe({ ok: false, reason: "has_items" }).kind === "blocked" && describe({ ok: false, reason: "has_items" }).itemCount === 0);
}

section("DP3. Dialog opened as deletable, products added before Delete: the data layer still refuses");
{
  reset();
  const v = describe(checkDelete(A, "cat_empty"));
  check("DP3: the dialog offered Delete when it opened", v.canDelete === true, v);
  // Another tab adds a product to the category while the dialog is open.
  const items = JSON.parse(ls.m.get(ITEM_KEY(A)));
  items.push({ id: "it_late", categoryId: "cat_empty", name: "Late addition", price: 2, sortOrder: 1, choices: [], paidAddOns: [] });
  ls.m.set(ITEM_KEY(A), JSON.stringify(items));
  events.length = 0;
  const d0 = dump();
  const r = M.deleteCategory(A, "cat_empty");
  check("DP3: deleteCategory refused with has_items", r?.ok === false && r.reason === "has_items" && r.itemCount === 1, r);
  assertNoWrite("DP3: the refused delete", d0);
}

section("V. Rejected updates never write");
reset();
{
  const d0 = dump();
  const r = M.updateCategory(A, "cat_nope", { name: "Ghost" });
  outcomes["update.notFound"] = r;
  check("V: update of a missing id returns null", r === null, r);
  assertNoWrite("V: update missing id", d0);
}

section("O1. Reorder: move one category up");
reset();
{
  const before = storedCats(A);
  const others = dumpExcept(CAT_KEY(A));
  // Display order: modern(1) legacy(2) en(3) ar(4) meta("5") special(6) empty(7). Move legacy up.
  M.moveCategory(A, "cat_legacy", -1);
  const after = storedCats(A);
  const expectedOrder = ["cat_legacy", "cat_modern", "cat_en", "cat_ar", "cat_meta", "cat_special", "cat_empty"];
  const v = assertRereadStable("O1");
  check("O1: display order", v.map((c) => c.id).join(",") === expectedOrder.join(","), v.map((c) => c.id));
  // Records whose stored sortOrder is not already exactly their new 1..N
  // position must change sortOrder ONLY; every other record byte-identical.
  const want = Object.fromEntries(expectedOrder.map((id, i) => [id, i + 1]));
  const expectChange = before.filter((c) => c.sortOrder !== want[c.id]).map((c) => c.id);
  assertUntouched("O1", before, after, expectChange, { keepsSequence: false });
  check("O1: stored sequence = new display order (the existing reorder serialization)", after.map((c) => c.id).join(",") === expectedOrder.join(","), after.map((c) => c.id));
  const bad = expectChange.map((id) => ({ id, d: diffPaths(byId(before, id), byId(after, id)) }))
    .filter(({ id, d }) => JSON.stringify(d) !== JSON.stringify([`sortOrder: ${JSON.stringify(byId(before, id).sortOrder)} → ${want[id]}`]));
  check(`O1: only sortOrder changes, on exactly ${expectChange.join(", ")}`, bad.length === 0, bad);
  check("O1: no normalization reached storage (legacy keys still absent)", !("isSpecial" in byId(after, "cat_legacy")) && !("isVisible" in byId(after, "cat_meta")));
  assertOneEvent("O1");
  assertNothingElseWritten("O1", others);
  assertRelationships("O1");
}

section("O2. Reorder: move at the edge is a no-op");
reset();
{
  const d0 = dump();
  M.moveCategory(A, "cat_modern", -1);
  M.moveCategory(A, "cat_empty", 1);
  assertNoWrite("O2", d0);
}

section("O3. Reorder: contiguous 1..N, swap two neighbours changes exactly two records");
reset(CATS_A.map((c) => ({ ...c, sortOrder: DISPLAY_A.indexOf(c.id) + 1 })));
{
  const before = storedCats(A);
  M.moveCategory(A, "cat_ar", 1); // swap ar(4) and meta(5)
  const after = storedCats(A);
  assertUntouched("O3", before, after, ["cat_ar", "cat_meta"], { keepsSequence: false });
  check("O3: ar 4 → 5, meta 5 → 4, nothing else on them",
    JSON.stringify(diffPaths(byId(before, "cat_ar"), byId(after, "cat_ar"))) === JSON.stringify(["sortOrder: 4 → 5"]) &&
    JSON.stringify(diffPaths(byId(before, "cat_meta"), byId(after, "cat_meta"))) === JSON.stringify(["sortOrder: 5 → 4"]),
    [diffPaths(byId(before, "cat_ar"), byId(after, "cat_ar")), diffPaths(byId(before, "cat_meta"), byId(after, "cat_meta"))]);
}

section("O4. reorderCategories with an incomplete id list (defensive path)");
reset(CATS_A.map((c) => ({ ...c, sortOrder: DISPLAY_A.indexOf(c.id) + 1 })));
{
  const before = storedCats(A);
  M.reorderCategories(A, ["cat_legacy", "cat_modern"]);
  const after = storedCats(A);
  check("O4: listed ids get 1..2", byId(after, "cat_legacy").sortOrder === 1 && byId(after, "cat_modern").sortOrder === 2);
  check("O4: unlisted ids keep their sortOrder and their exact JSON",
    before.filter((c) => !["cat_legacy", "cat_modern"].includes(c.id)).every((c) => JSON.stringify(byId(after, c.id)) === JSON.stringify(c)));
  check("O4: count unchanged", after.length === before.length);
}

/* ── Phase 126.2a — reorder input validation ──────────────────────────────
   reorderCategories() is exported, so it must protect the stored list on its
   own, whatever its caller sends. A request naming the same value twice, a
   request that is not an array, and a stored list whose ids are not unique
   are all refused before anything is written; every supported input (full
   order, partial order, unknown ids, empty order, no-op) keeps its existing
   result. */
const IN_ORDER_A = () => CATS_A
  .map((c) => ({ ...c, sortOrder: DISPLAY_A.indexOf(c.id) + 1 }))
  .sort((a, b) => a.sortOrder - b.sortOrder);
function assertReorderRejected(tag, orderedIds, reason) {
  const d0 = dump(), cats0 = rawCats(A), items0 = ls.m.get(ITEM_KEY(A)), b0 = rawCats(B), bi0 = ls.m.get(ITEM_KEY(B));
  let r, threw = null;
  try { r = M.reorderCategories(A, orderedIds); } catch (e) { threw = String(e); }
  outcomes[`reorder.${tag}`] = threw ? { threw } : r;
  check(`${tag}: does not throw`, threw === null, threw);
  check(`${tag}: refused with ${reason}`, r?.ok === false && r.reason === reason, r);
  check(`${tag}: raw category storage unchanged`, rawCats(A) === cats0, diffPaths(JSON.parse(cats0), storedCats(A)).slice(0, 4));
  check(`${tag}: product storage unchanged`, ls.m.get(ITEM_KEY(A)) === items0);
  check(`${tag}: restaurant ${B} unchanged`, rawCats(B) === b0 && ls.m.get(ITEM_KEY(B)) === bi0);
  check(`${tag}: no write at all, no change event`, dump() === d0 && events.length === 0, events);
}
const notIn = (...ids) => DISPLAY_A.filter((id) => !ids.includes(id));

section("RV1. Reorder refused: one id repeated mid-request (B, A, B, C, …)");
reset();
assertReorderRejected("RV1", ["cat_legacy", "cat_modern", "cat_legacy", ...notIn("cat_legacy", "cat_modern")], "duplicate_ids");

section("RV2. Reorder refused: several ids repeated");
reset();
assertReorderRejected("RV2", ["cat_modern", "cat_modern", "cat_legacy", "cat_legacy", ...notIn("cat_modern", "cat_legacy"), "cat_empty"], "duplicate_ids");

section("RV3. Reorder refused: duplicate at the beginning of the request");
reset();
assertReorderRejected("RV3", [DISPLAY_A[0], ...DISPLAY_A], "duplicate_ids");

section("RV4. Reorder refused: duplicate at the end of the request");
reset();
assertReorderRejected("RV4", [...DISPLAY_A, DISPLAY_A[DISPLAY_A.length - 1]], "duplicate_ids");

section("RV5. Reorder refused: duplicate inside a partial request");
reset();
assertReorderRejected("RV5", ["cat_legacy", "cat_legacy"], "duplicate_ids");

section("RV6. Reorder refused: request is not an array");
for (const [tag, bad] of [["null", null], ["undefined", undefined], ["string", "cat_legacy"], ["object", { 0: "cat_legacy" }], ["number", 7]]) {
  reset();
  assertReorderRejected(`RV6 (${tag})`, bad, "invalid_order");
}

section("RV7. Reorder refused when it names an id two stored records share — no record lost");
{
  // Before 126.2a this request kept only one of the two records and dropped the other.
  const twin = { id: "cat_legacy", name: "Starters (stored twin)", emoji: "🥗", sortOrder: 8, isActive: true };
  reset([...CATS_A, twin]);
  assertReorderRejected("RV7", DISPLAY_A, "duplicate_stored_ids");
  events.length = 0;
  const d0 = dump();
  M.moveCategory(A, "cat_legacy", -1);
  check("RV7: moveCategory on that list writes nothing either", dump() === d0 && events.length === 0);
  check("RV7: both stored twins still present", storedCats(A).filter((c) => c.id === "cat_legacy").length === 2);
  // A partial order that does not name the shared id was never unsafe and still works.
  const before = storedCats(A);
  const r = M.reorderCategories(A, ["cat_meta", "cat_modern"]);
  const after = storedCats(A);
  check("RV7: partial order not naming the shared id: ok", r?.ok === true, r);
  check("RV7: partial order: both twins kept, byte-identical",
    JSON.stringify(after.filter((c) => c.id === "cat_legacy")) === JSON.stringify(before.filter((c) => c.id === "cat_legacy").sort((a, b) => a.sortOrder - b.sortOrder)));
  check("RV7: partial order: no record added or lost", after.length === before.length);
  check("RV7: partial order: named ids took 1..2", byId(after, "cat_meta").sortOrder === 1 && byId(after, "cat_modern").sortOrder === 2);
}

section("RV8. Reorder on an unusable stored list reports it");
{
  ls.m.clear(); events.length = 0;
  ls.setItem(CAT_KEY("qa-bad"), "{not json");
  const r = M.reorderCategories("qa-bad", SEED_CATEGORIES.map((c) => c.id));
  outcomes["reorder.unusable"] = r;
  check("RV8: refused with storage_unavailable", r?.ok === false && r.reason === "storage_unavailable", r);
  check("RV8: stored value untouched, no event", ls.m.get(CAT_KEY("qa-bad")) === "{not json" && events.length === 0);
}

section("RV9. A valid reorder still works after a refused one");
reset();
{
  M.reorderCategories(A, ["cat_legacy", "cat_legacy"]);
  const before = storedCats(A);
  const target = [...DISPLAY_A].reverse();
  const r = M.reorderCategories(A, target);
  outcomes["reorder.validAfterRefusal"] = r;
  const after = storedCats(A);
  check("RV9: ok", r?.ok === true, r);
  check("RV9: display order is the requested order", M.getCategories(A).map((c) => c.id).join(",") === target.join(","));
  const bad = before.map((c) => ({ id: c.id, d: diffPaths(c, byId(after, c.id)) }))
    .filter(({ id, d }) => d.length && JSON.stringify(d) !== JSON.stringify([`sortOrder: ${JSON.stringify(byId(before, id).sortOrder)} → ${target.indexOf(id) + 1}`]));
  check("RV9: only sortOrder changed, on any record", bad.length === 0, bad);
  check("RV9: no record added or lost", after.length === before.length && new Set(after.map((c) => c.id)).size === after.length);
  assertOneEvent("RV9");
}

section("RV10. moveCategory still works after a refused reorder");
reset();
{
  M.reorderCategories(A, [DISPLAY_A[0], ...DISPLAY_A]);
  M.moveCategory(A, "cat_legacy", -1);
  check("RV10: legacy moved above modern", M.getCategories(A).map((c) => c.id).slice(0, 2).join(",") === "cat_legacy,cat_modern");
  check("RV10: exactly one write (the move)", events.length === 1 && events[0] === A, events);
  M.moveCategory(A, "cat_legacy", 1);
  check("RV10: and back down", M.getCategories(A).map((c) => c.id).join(",") === DISPLAY_A.join(","));
}

section("RV11. No-op reorder writes nothing and reports success");
reset(IN_ORDER_A());
{
  const d0 = dump();
  const r = M.reorderCategories(A, DISPLAY_A);
  outcomes["reorder.noop"] = r;
  check("RV11: ok", r?.ok === true, r);
  assertNoWrite("RV11", d0);
}

section("RV12. Existing contract kept: unknown ids are ignored");
{
  reset();
  const swapped = ["cat_legacy", "cat_modern", ...notIn("cat_legacy", "cat_modern")];
  M.reorderCategories(A, swapped);
  const withoutUnknown = rawCats(A);
  reset();
  const r = M.reorderCategories(A, ["cat_ghost", ...swapped, "cat_other_ghost"]);
  check("RV12: ok", r?.ok === true, r);
  check("RV12: same stored result as the same order without the unknown ids", rawCats(A) === withoutUnknown);
  reset(IN_ORDER_A());
  const d0 = dump();
  M.reorderCategories(A, ["cat_ghost", ...DISPLAY_A]);
  assertNoWrite("RV12: unknown id + current order", d0);
}

section("RV13. Existing contract kept: an empty order changes no record");
{
  reset();
  const before = storedCats(A);
  const r = M.reorderCategories(A, []);
  const after = storedCats(A);
  check("RV13: ok", r?.ok === true, r);
  assertUntouched("RV13", before, after, [], { keepsSequence: false });
  check("RV13: list re-sequenced into display order, as the existing algorithm writes it", after.map((c) => c.id).join(",") === DISPLAY_A.join(","));
  reset(IN_ORDER_A());
  const d0 = dump();
  M.reorderCategories(A, []);
  assertNoWrite("RV13: already in display order", d0);
}

section("RV14. Ids matching built-in object property names are unknown ids too");
{
  // Before 126.2a "toString" / "constructor" matched Object.prototype members
  // and each wrote an id-less {sortOrder} record into the list.
  reset(IN_ORDER_A());
  const d0 = dump();
  const r = M.reorderCategories(A, ["toString", ...DISPLAY_A, "constructor", "__proto__", "hasOwnProperty"]);
  check("RV14: ok", r?.ok === true, r);
  assertNoWrite("RV14", d0);
  check("RV14: every stored record still has an id", storedCats(A).every((c) => typeof c.id === "string"));
}

section("RV15. Id types are matched exactly — no record written twice");
{
  // A legacy record with a numeric id. Before 126.2a a request for "42" moved
  // it AND left it among the leftovers, so it was written twice.
  const numeric = { id: 42, name: "Legacy numeric id", sortOrder: 8 };
  reset([...IN_ORDER_A(), numeric]);
  const before = storedCats(A);
  const r = M.reorderCategories(A, ["42", ...DISPLAY_A]);
  const after = storedCats(A);
  check("RV15: ok", r?.ok === true, r);
  check("RV15: text form of the id is an unknown id: list unchanged", JSON.stringify(after) === JSON.stringify(before));
  check("RV15: numeric record present exactly once", after.filter((c) => c.id === 42).length === 1);
  // The exact value (as moveCategory passes it) still reorders it.
  const r2 = M.reorderCategories(A, [42, ...DISPLAY_A]);
  const after2 = storedCats(A);
  check("RV15: exact id still moves it: ok", r2?.ok === true, r2);
  check("RV15: exact id: moved to the top, once", after2[0].id === 42 && after2[0].sortOrder === 1 && after2.filter((c) => c.id === 42).length === 1);
  check("RV15: exact id: no record added or lost", after2.length === before.length);
}

section("Vis. Availability toggle (Phase 95.2 regression)");
reset();
{
  const before = storedCats(A);
  M.setCategoryVisible(A, "cat_legacy", false);
  const after = storedCats(A);
  assertUntouched("Vis", before, after, ["cat_legacy"], { samePositions: true });
  check("Vis: only isVisible added on the target", JSON.stringify(diffPaths(CAT_LEGACY, byId(after, "cat_legacy"))) === JSON.stringify(["isVisible: (absent) → false"]));
}

section("X. Cross-restaurant isolation over a run of writes");
reset();
{
  const bCats = rawCats(B), bItems = ls.m.get(ITEM_KEY(B));
  M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: "X", ar: "" }), isSpecial: true }));
  M.updateCategory(A, "cat_legacy", editorPayload(viewOf(A, "cat_legacy"), { name: trimLocalizedText({ en: "Y", ar: "" }) }));
  M.deleteCategory(A, "cat_empty");
  M.moveCategory(A, "cat_ar", -1);
  M.setCategoryVisible(A, "cat_modern", false);
  check("X: restaurant B categories byte-identical (same ids as A included)", rawCats(B) === bCats);
  check("X: restaurant B products byte-identical", ls.m.get(ITEM_KEY(B)) === bItems);
  check("X: B's own Special untouched by A's Special create", JSON.parse(rawCats(B))[1].isSpecial === true);
  check("X: every event named restaurant A", events.length === 5 && events.every((s) => s === A), events);
}

section("F. Seed on first use (nothing stored yet)");
{
  const seedJson = SEED_CATEGORIES.map((c) => JSON.stringify(c));
  ls.m.clear(); events.length = 0;
  const r = M.createCategory("qa-fresh", editorPayload({}, { name: trimLocalizedText({ en: "Fresh", ar: "" }) }));
  const after = JSON.parse(ls.m.get(CAT_KEY("qa-fresh")));
  check("F: seeded list + 1", after.length === SEED_CATEGORIES.length + 1 && after[after.length - 1].id === r?.id);
  const drifted = after.slice(0, SEED_CATEGORIES.length).map((c, k) => (JSON.stringify(c) === seedJson[k] ? null : { id: c.id, diff: diffPaths(SEED_CATEGORIES[k], c) })).filter(Boolean);
  check("F: seeded categories stored exactly as shipped (not normalized)", drifted.length === 0, drifted.slice(0, 2));
  ls.m.clear();
  M.updateCategory("qa-fresh2", SEED_CATEGORIES[2].id, { name: "Pasta & Risotto" });
  const after2 = JSON.parse(ls.m.get(CAT_KEY("qa-fresh2")));
  check("F: update on a fresh restaurant changes only its target", after2.every((c, k) => k === 2 || JSON.stringify(c) === seedJson[k]) && after2[2].name === "Pasta & Risotto");
  ls.m.clear();
  M.moveCategory("qa-fresh3", SEED_CATEGORIES[3].id, -1);
  const after3 = JSON.parse(ls.m.get(CAT_KEY("qa-fresh3")));
  check("F: move on a fresh restaurant changes only the two swapped records' sortOrder",
    after3.filter((c) => !seedJson.includes(JSON.stringify(c))).map((c) => c.id).sort().join(",") === [SEED_CATEGORIES[2].id, SEED_CATEGORIES[3].id].sort().join(","),
    after3.map((c) => `${c.id}:${c.sortOrder}`));
}

section("M. Malformed stored list is never replaced");
for (const [tag, bad] of [["corrupt JSON", "{not json"], ["object not array", '{"a":1}'], ["empty string", ""], ["JSON null", "null"], ["array with a null entry", '[null,{"id":"cat_x","name":"X","sortOrder":1}]']]) {
  ls.m.clear(); events.length = 0;
  ls.setItem(CAT_KEY("qa-bad"), bad);
  ls.setItem(ITEM_KEY("qa-bad"), JSON.stringify([]));
  const d0 = dump();
  let threw = null;
  const res = {};
  try {
    res.create = M.createCategory("qa-bad", editorPayload({}, { name: trimLocalizedText({ en: "Would overwrite", ar: "" }) }));
    res.update = M.updateCategory("qa-bad", SEED_CATEGORIES[0].id, { name: "Would overwrite" });
    res.delete = M.deleteCategory("qa-bad", SEED_CATEGORIES[5].id);
    res.move = M.moveCategory("qa-bad", SEED_CATEGORIES[1].id, -1);
    res.reorder = M.reorderCategories("qa-bad", SEED_CATEGORIES.map((c) => c.id).reverse());
    res.visible = M.setCategoryVisible("qa-bad", SEED_CATEGORIES[0].id, false);
  } catch (e) { threw = String(e); }
  outcomes[`malformed.${tag}`] = { ...res, threw };
  check(`M (${tag}): no writer threw`, threw === null, threw);
  check(`M (${tag}): stored value left exactly as found`, ls.m.get(CAT_KEY("qa-bad")) === bad, ls.m.get(CAT_KEY("qa-bad"))?.slice(0, 90));
  check(`M (${tag}): create does not report a created category`, res.create == null, res.create && { id: res.create.id });
  check(`M (${tag}): update does not report an updated category`, res.update == null, res.update && { id: res.update.id });
  check(`M (${tag}): delete refused`, res.delete?.ok === false, res.delete);
  check(`M (${tag}): no writes, no events`, dump() === d0 && events.length === 0, events);
}

section("I. Storage inaccessible (getItem/setItem throw)");
{
  reset();
  const d0 = dump();
  ls.throwing = true;
  let threw = null;
  const res = {};
  try {
    res.create = M.createCategory(A, editorPayload({}, { name: trimLocalizedText({ en: "Nowhere", ar: "" }) }));
    res.update = M.updateCategory(A, "cat_legacy", { name: "Nowhere" });
    res.delete = M.deleteCategory(A, "cat_empty");
    M.moveCategory(A, "cat_legacy", -1);
  } catch (e) { threw = String(e); }
  const view = M.getCategories(A);
  ls.throwing = false;
  outcomes.inaccessible = { ...res, threw };
  check("I: no writer threw", threw === null, threw);
  check("I: create does not report success", res.create == null, res.create && { id: res.create.id });
  check("I: update does not report success", res.update == null, res.update && { id: res.update.id });
  check("I: delete refused", res.delete?.ok === false, res.delete);
  check("I: consumers still read the seed fallback", view.length === SEED_CATEGORIES.length);
  check("I: nothing changed once storage returns", dump() === d0);
}

if (outcomesFile) fs.writeFileSync(path.resolve(outcomesFile), JSON.stringify(outcomes, null, 2));
console.log(`\nCategory write isolation: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
