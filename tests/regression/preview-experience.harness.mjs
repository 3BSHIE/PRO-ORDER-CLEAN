/**
 * Phase 130.1a — Preview Experience & Branding polish harness.
 * Phase 130.1b — monitors for Cashier, a true-ratio phone, in-device
 * language, the full Admin Overview, colour undo/redo and the identity
 * specimen.
 *
 *   node tests/regression/preview-experience.harness.mjs [--root <repo>]
 *
 * Covers the pure pieces behind the four-experience preview and the compact
 * colour swatches:
 *   · the four experience models (ids, devices, logical viewports, labels);
 *   · preview languages independent of the restaurant's enabled locales;
 *   · device fitting (layout first, never enlarged, chrome subtracted);
 *   · deterministic, fictional demo data that writes nothing;
 *   · inert data and links (source-level guarantees on the preview tree);
 *   · colour trigger validation and focus mapping (swatch + picker ids);
 *   · revealDelta, the popover "open whole" scroll amount.
 *
 * Node only, no DOM: modules are imported directly and storage is an
 * in-memory stand-in that counts every write.
 */
import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";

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
const ss = new MemStorage();
Object.defineProperty(globalThis, "localStorage", { value: ls, configurable: true, writable: true });
Object.defineProperty(globalThis, "sessionStorage", { value: ss, configurable: true, writable: true });
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });

const load = (p) => import(pathToFileURL(path.join(repoRoot, p)).href).catch((e) => { console.log(`  (load ${p}: ${e.message})`); return null; });
const src = (p) => { try { return readFileSync(path.join(repoRoot, p), "utf8"); } catch { return ""; } };
/* Code only: block and line comments removed, so a word in prose is not a call. */
const code = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\{\/\*[\s\S]*?\*\/\}/g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

const PX = await load("src/lib/previewExperiences.js");
const PP = await load("src/lib/popoverPlacement.js");
const SS = await load("src/lib/settingsSave.js");
const TR = await load("src/i18n/translations.js");
const CH = await load("src/lib/colorHistory.js");
const SC = await load("src/lib/screenColor.js");

let pass = 0, fail = 0;
const failures = [];
const scenarios = new Set();
let current = "";
function section(t) { current = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  scenarios.add(current);
  if (cond) pass++; else { fail++; failures.push(`[${current}] ${name}`); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}
const tr = (lang, dotted) => dotted.split(".").reduce((o, k) => (o ? o[k] : undefined), TR?.translations?.[lang]);

/* ═══ modules ════════════════════════════════════════════════════════════ */
section("modules load");
check("previewExperiences.js", !!PX);
check("popoverPlacement.js", !!PP);
check("settingsSave.js", !!SS);
check("translations.js", !!TR?.translations);
check("colorHistory.js", !!CH);

/* ═══ four experience models ════════════════════════════════════════════ */
section("four experience models");
if (PX) {
  const ids = PX.PREVIEW_EXPERIENCES.map((e) => e.id);
  check("exactly four, in order", JSON.stringify(ids) === JSON.stringify(["guest", "admin", "cashier", "kitchen"]), ids);
  check("devices phone / laptop / monitor / monitor (Cashier on a counter monitor)",
    JSON.stringify(PX.PREVIEW_EXPERIENCES.map((e) => e.device)) === JSON.stringify(["phone", "laptop", "monitor", "monitor"]));
  check("device captions translated", ["Phone", "Laptop", "Monitor"].every((d) => !!tr("en", `admin.previewDevice${d}`) && !!tr("ar", `admin.previewDevice${d}`)));
  const vp = Object.fromEntries(PX.PREVIEW_EXPERIENCES.map((e) => [e.id, e.viewport]));
  check("guest is a 390px phone", vp.guest.width === 390);
  check("admin and cashier are real desktop viewports (1280/1440)", [1280, 1440].includes(vp.admin.width) && [1280, 1440].includes(vp.cashier.width));
  check("kitchen is wide (16:9) and above the board's 920px column threshold",
    vp.kitchen.width >= 920 && Math.abs(vp.kitchen.width / vp.kitchen.height - 16 / 9) < 0.01, vp.kitchen);
  check("default is Guest", PX.DEFAULT_EXPERIENCE === "guest");
  check("unknown id falls back to Guest", PX.experienceById("nope").id === "guest" && PX.experienceById("kitchen").id === "kitchen");
  for (const e of PX.PREVIEW_EXPERIENCES) {
    const en = tr("en", e.labelKey), ar = tr("ar", e.labelKey);
    const enD = tr("en", e.descKey), arD = tr("ar", e.descKey);
    check(`${e.id}: label + description translated EN and AR`, !!en && !!ar && !!enD && !!arD && en !== ar && enD !== arD, { en, ar, enD, arD });
  }
  check("header control is 'Preview Experience' / 'معاينة الواجهات'",
    tr("en", "admin.previewExperience") === "Preview Experience" && tr("ar", "admin.previewExperience") === "معاينة الواجهات");
  check("exactly one notice key, translated", !!tr("en", "admin.previewExpNotice") && !!tr("ar", "admin.previewExpNotice"));
}

/* ═══ preview languages ═════════════════════════════════════════════════ */
section("language changes only inside the devices");
if (PX) {
  check("staff screens offer both languages", JSON.stringify(PX.PREVIEW_LANGUAGES) === JSON.stringify(["en", "ar"]));
  check("starts in the app language", PX.initialPreviewLanguage("ar") === "ar" && PX.initialPreviewLanguage("en") === "en");
  check("unknown app language → English", PX.initialPreviewLanguage("fr") === "en" && PX.initialPreviewLanguage(undefined) === "en");
  check("guest keeps an enabled language", PX.guestPreviewLanguage("ar", ["en", "ar"]) === "ar" && PX.guestPreviewLanguage("en", ["en", "ar"]) === "en");
  check("guest falls back to the first enabled language", PX.guestPreviewLanguage("ar", ["en"]) === "en" && PX.guestPreviewLanguage("en", ["ar"]) === "ar");
  check("guest with no list → English", PX.guestPreviewLanguage("ar", []) === "en" && PX.guestPreviewLanguage("ar", undefined) === "en");
  const ws = src("src/screens/admin/settings/PreviewExperienceWorkspace.jsx");
  check("no language control outside the devices", ws.length > 0 && !ws.includes("stp-seg") && !ws.includes("PREVIEW_LANGUAGES.map"));
  check("guest language clamped by the live availability rule", ws.includes("guestPreviewLanguage(language, resolveEnabledLanguages(settings.languagesEnabled))"));
  check("in-device switchers drive the preview language", ws.includes("onLanguageChange={onLanguageChange}") && ws.includes("useLanguageOverride(language, onLanguageChange)"));
  check("workspace never calls the app's setLanguage", !/useLanguage\(\)[^;]*setLanguage/.test(ws) && !ws.includes("persistLanguage"));
}

/* ═══ device fitting ════════════════════════════════════════════════════ */
section("device fitting");
if (PX) {
  const a = PX.fitDevice({ availWidth: 1000, availHeight: 640, viewport: { width: 1280, height: 800 }, chrome: { x: 24, y: 48 } });
  check("laptop fits inside the room", a.width + 24 <= 1000 && a.height + 48 <= 640, a);
  check("scale = min(width ratio, height ratio)", Math.abs(a.scale - Math.min(976 / 1280, 592 / 800)) < 0.002, a);
  const big = PX.fitDevice({ availWidth: 4000, availHeight: 3000, viewport: { width: 1280, height: 800 } });
  check("never enlarged past 1:1", big.scale === 1 && big.width === 1280);
  check("no room → scale 0", PX.fitDevice({ availWidth: 10, availHeight: 10, viewport: { width: 1280, height: 800 }, chrome: { x: 24, y: 48 } }).scale === 0);
  const p = PX.fitPhone({ availWidth: 900, availHeight: 700, chrome: { x: 20, y: 20 } });
  check("phone is always a real 390 × 844 handset", p.viewport.width === 390 && p.viewport.height === 844, p);
  check("short stage scales the whole phone to fit its height", p.scale < 1 && p.height + 20 <= 700 && Math.abs(p.scale - 680 / 844) < 0.002, p);
  check("phone keeps its proportions when scaled", Math.abs(p.width / p.height - 390 / 844) < 0.01, p);
  const tall = PX.fitPhone({ availWidth: 900, availHeight: 2000, chrome: { x: 20, y: 20 } });
  check("tall stage: 1:1, never enlarged", tall.scale === 1 && tall.height === 844);
  const narrow = PX.fitPhone({ availWidth: 300, availHeight: 600, chrome: { x: 20, y: 20 } });
  check("narrow stage scales the whole phone (layout stays 390)", narrow.viewport.width === 390 && narrow.scale < 1 && narrow.width + 20 <= 300, narrow);
}

/* ═══ demo data ═════════════════════════════════════════════════════════ */
section("deterministic fictional demo data");
if (PX) {
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  ls.writes = 0; ss.writes = 0;
  const a = PX.buildPreviewOrders(now, "en");
  const b = PX.buildPreviewOrders(now, "en");
  check("same now → identical data", JSON.stringify(a) === JSON.stringify(b));
  check("building writes nothing", ls.writes === 0 && ss.writes === 0 && ls.length === 0);
  check("every id is fictional DEMO-*", a.every((o) => /^DEMO-\d+$/.test(o.orderId)));
  check("ids unique", new Set(a.map((o) => o.orderId)).size === a.length);
  check("every timestamp is derived from now (never later)", a.every((o) => new Date(o.createdAt).getTime() <= now && o.statusHistory.every((h) => new Date(h.at).getTime() <= now)));
  check("covers received, preparing, ready, delivered", ["received", "preparing", "ready", "delivered"].every((s) => a.some((o) => o.status === s)));
  check("includes a direct (no-table) staff order", a.some((o) => !o.tableId));
  check("totals equal the sum of their lines", a.every((o) => Math.abs(o.total - o.items.reduce((s, l) => s + l.lineTotal, 0)) < 1e-9));
  const ar = PX.buildPreviewOrders(now, "ar");
  check("Arabic names in Arabic", /[\u0600-\u06FF]/.test(ar[0].items[0].name) && !/[\u0600-\u06FF]/.test(a[0].items[0].name));
  check("same shape in both languages", JSON.stringify(ar.map((o) => o.orderId)) === JSON.stringify(a.map((o) => o.orderId)));
  const sum = PX.summarizePreviewOrders(a);
  check("summary counts agree with the orders", sum.ordersToday === a.length && sum.waitingPrep + sum.preparing + sum.readyToServe === sum.activeOrders);
  const att = PX.buildPreviewAttention(a);
  check("attention rows name a real table number", att.length >= 2 && att.every((i) => Number.isInteger(i.tableNumber)), att);
  check("demo sessions are preview-only roles", PX.PREVIEW_SESSIONS.admin.role === "admin" && PX.PREVIEW_SESSIONS.cashier.role === "cashier" && PX.PREVIEW_SESSIONS.cashier.preview === true);
  check("demo tables are fictional preview ids", PX.PREVIEW_TABLES.length === 12 && PX.PREVIEW_TABLES.every((t) => t.id.startsWith("preview-table-")));
  const unpaidAt7 = a.filter((o) => o.tableNumber === 7 && o.paymentStatus !== "paid" && o.status !== "canceled");
  check("one table holds two unpaid orders (the Combine bills offer shows)", unpaidAt7.length === 2);
  ls.writes = 0;
  const h = PX.buildPreviewHistory(now, "en");
  check("history: settled, paid, fictional, before now, writes nothing",
    h.length >= 6 && h.every((o) => o.status === "delivered" && o.paymentStatus === "paid" && /^DEMO-\d+$/.test(o.orderId) && new Date(o.createdAt).getTime() < now) && ls.writes === 0);
  check("history ids never collide with the live demo", h.every((o) => !a.some((x) => x.orderId === o.orderId)));
  check("history uses both payment methods", new Set(h.map((o) => o.paymentMethod.id)).size === 2);
  check("history in Arabic too", /[\u0600-\u06FF]/.test(PX.buildPreviewHistory(now, "ar")[0].items[0].name));
}

/* ═══ Admin Overview fidelity ═══════════════════════════════════════════ */
section("Admin Overview matches the live screen");
{
  const staff = src("src/screens/admin/settings/experiences/StaffPreviews.jsx");
  const live = src("src/screens/admin/AdminDashboardScreen.jsx");
  const order = (text, marks) => marks.map((m) => text.indexOf(m));
  /* Phase 131 — the Overview was recomposed (heading + quick control,
     Revenue Analytics, Product and Service Performance, Live activity); the
     KPI row, Operations cards, Needs Attention, Order status and Recent
     orders left the page by owner-approved design. The fidelity rule is
     unchanged — the preview draws the live sections, in the live order, from
     the live calculation modules — only the section markers follow the new
     composition. */
  const marks = ['className="ov-header', "QuickControl", "<RevenueAnalytics", 'className="ov-perf', "<ProductPerformance", "<ServicePerformance", "<LiveActivityStrip"];
  const sOrder = order(staff.slice(staff.indexOf("export function AdminDashboardPreview")), marks);
  const lOrder = order(live.slice(live.indexOf("<AdminLayout")), marks);
  check("every live Overview section is in the preview", sOrder.every((i) => i >= 0), sOrder);
  check("…in the live order", sOrder.every((v, i) => i === 0 || v > sOrder[i - 1]) && lOrder.every((v, i) => i === 0 || v > lOrder[i - 1]), { sOrder, lOrder });
  check("figures come from the live calculation modules",
    ["summarizeRevenue", "buildComparison", "summarizeServicePerformance", "summarizeLiveActivity", "getAcceptingOrdersState", "filterOrdersToPeriod"].every((f) => staff.includes(f)));
  check("the removed Overview sections are gone from the live screen and the preview",
    !/ad-kpis|NeedsAttentionSection|admin\.recentOrders|admin\.orderStatus/.test(live) && !/ad-kpis|NeedsAttentionSection|admin\.recentOrders/.test(staff));
  check("report and drill-down are inert", staff.includes("onOpenReport={noop}") && staff.includes("onOpenDetail={noop}"));
  const ao = src("src/screens/admin/AcceptingOrdersCard.jsx");
  const bm = src("src/screens/admin/BusyModeCard.jsx");
  /* Phase 131 — the cards became compact controls (AcceptingOrdersControl /
     ServiceSpeedControl); the one-view rule is the same, under new names. */
  check("Accepting Orders: one view, live control still writes through its store", ao.includes("export function AcceptingOrdersControlView") && /setAcceptingOrdersMode\(restaurant\.slug, next\)/.test(ao) && ao.includes("<AcceptingOrdersControlView"));
  check("Service speed: one view, live control still writes through its store", bm.includes("export function ServiceSpeedControlView") && bm.includes("setBusyMode(restaurant.slug, next)") && bm.includes("updatePrepTimeConfig(restaurant.slug, values)"));
  check("the views themselves write nothing", !/setAcceptingOrdersMode|setBusyMode|updatePrepTimeConfig/.test(ao.slice(ao.indexOf("export function AcceptingOrdersControlView"))) && !/setBusyMode\(|updatePrepTimeConfig\(/.test(bm.slice(bm.indexOf("export function ServiceSpeedControlView"))));
  check("preview keeps Operations in local state", staff.includes('useState("auto")') && staff.includes("setPrep((p) =>"));
  const lo = src("src/screens/admin/AdminLiveOrdersScreen.jsx");
  check("Cashier: live predicates, counts and Combine row reused", staff.includes("FILTER_PREDICATE") && staff.includes("FILTER_COUNT_TABS") && staff.includes("<CombineHintRow") && lo.includes("export function CombineHintRow") && lo.includes("<CombineHintRow"));
  check("Kitchen: tickets advance only in local state", staff.includes("setMoved((prev) =>") && !staff.includes("updateCustomerOrderStatus"));
}

/* ═══ translation fix ═══════════════════════════════════════════════════ */
section("Live Orders subtitle translated");
{
  const lo = src("src/screens/admin/AdminLiveOrdersScreen.jsx");
  check("hard-coded English subtitle gone", !/order\{restaurantOrders\.length !== 1 \? "s" : ""\} total for/.test(lo));
  check("live screen and preview share liveOrdersSubtitle", lo.includes("liveOrdersSubtitle(t, restaurantOrders.length, restaurant.name)") && src("src/screens/admin/settings/experiences/StaffPreviews.jsx").includes("liveOrdersSubtitle(t, orders.length, restaurantName)"));
  for (const k of ["liveOrdersTotalOne", "liveOrdersTotalOther"]) {
    const en = tr("en", `admin.${k}`), ar = tr("ar", `admin.${k}`);
    check(`${k}: EN and AR with {name}`, !!en && !!ar && en.includes("{name}") && ar.includes("{name}") && /[\u0600-\u06FF]/.test(ar));
  }
  check("plural forms carry {n}", tr("en", "admin.liveOrdersTotalOther").includes("{n}") && tr("ar", "admin.liveOrdersTotalOther").includes("{n}"));
}

/* ═══ colour undo / redo ════════════════════════════════════════════════ */
section("colour undo / redo");
if (CH) {
  let h = CH.createColorHistory();
  h = CH.recordEdit(h, "#D4A94E", "#916d1d");
  h = CH.recordEdit(h, "#916d1d", "#24221e");
  check("two edits → two steps", h.past.length === 2 && h.future.length === 0);
  check("no-op edit records nothing", CH.recordEdit(h, "#24221e", "#24221E") === h);
  const u1 = CH.undoColor(h, "#24221e");
  check("undo returns the colour before the last edit", u1.color === "#916d1d");
  const u2 = CH.undoColor(u1.history, u1.color);
  check("undo again returns the original", u2.color === "#d4a94e" && CH.undoColor(u2.history, u2.color) === null);
  const r1 = CH.redoColor(u2.history, u2.color);
  check("redo steps forward", r1.color === "#916d1d" && CH.redoColor(r1.history, r1.color).color === "#24221e");
  const branched = CH.recordEdit(u1.history, "#916d1d", "#000000");
  check("a new edit clears redo", branched.future.length === 0 && CH.redoColor(branched, "#000000") === null);
  let big = CH.createColorHistory();
  for (let i = 0; i < 80; i++) big = CH.recordEdit(big, `#0000${String(i).padStart(2, "0")}`, `#0001${String(i).padStart(2, "0")}`);
  check("history is bounded", big.past.length === CH.COLOR_HISTORY_LIMIT);
  const k = (o) => CH.historyKey({ ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, key: "", code: "", ...o });
  check("Ctrl+Z / ⌘Z = undo", k({ ctrlKey: true, key: "z" }) === "undo" && k({ metaKey: true, key: "z" }) === "undo");
  check("Ctrl+Shift+Z and Ctrl+Y = redo", k({ ctrlKey: true, shiftKey: true, key: "Z" }) === "redo" && k({ ctrlKey: true, key: "y" }) === "redo");
  check("Arabic layout (physical Z key) works", k({ ctrlKey: true, key: "ئ", code: "KeyZ" }) === "undo");
  check("plain Z, Alt+Ctrl+Z → nothing", k({ key: "z" }) === null && k({ ctrlKey: true, altKey: true, key: "z" }) === null);
  const cp = src("src/screens/admin/settings/ColorPickerField.jsx");
  check("a drag is one step (opened on change, closed on pointer-up)", cp.includes("onPointerUp={endEdit}") && cp.includes("onLostPointerCapture={endEdit}") && /const apply = \(nextHsv\) => \{\s*beginEdit\(\);/.test(cp));
  check("an arrow press/hold is one step", (cp.match(/onKeyUp=\{endEdit\}/g) || []).length === 2);
  check("a text-field visit is one step, opened before the text is applied", /beginEdit\(\);\s*onHexText\(e\.target\.value\)/.test(cp) && (cp.match(/onBlur=\{endEdit\}/g) || []).length >= 3);
  check("text fields keep native undo (returned before any preventDefault)", /if \(isTextEntryEvent\(e\)\) return;\s*endEdit\(\);\s*const applied = stepHistory/.test(cp));
  check("nothing to undo → the key passes through (no preventDefault)", cp.includes("if (!applied) return;\n    e.preventDefault();"));
  check("undo moves only this draft colour (no save)", !/saveSettings|persist|localStorage/.test(cp));
} else {
  check("colorHistory loads", false);
}

/* ═══ Branding layout and header control ════════════════════════════════ */
section("Branding row, picker centring, specimen, header control");
{
  const st = src("src/screens/admin/AdminSettingsScreen.jsx");
  const css = src("src/theme/global.css");
  const bp = src("src/screens/admin/settings/BrandPreview.jsx");
  check("Appearance and both colours share one row", /className="stb__top"[\s\S]{0,900}stb__cell--mode[\s\S]{0,1500}stb__cell--colors/.test(st));
  check("three equal columns (gap-aware third)", css.includes("grid-template-columns:calc((100% - 2 * var(--stb-gap)) / 3) minmax(0,1fr)"));
  check("switch is a pill of its own, as tall as the tiles", /\.stsw\{[^}]*min-height:64px[^}]*border-radius:999px/.test(css) && /\.stb__top \.stc-swatch\{[^}]*min-height:64px/.test(css));
  check("format switch and HEX centred; HEX sized to 7 chars", /\.stc-formats\{[^}]*align-self:center/.test(css) && /\.stc-entry__hex\{width:132px;text-align:center/.test(css));
  check("Preview Experience sits in the sticky navigation row", /className="st-head__navrow"[\s\S]{0,4000}className="st-head__preview"/.test(st) && st.indexOf("st-head__navrow") < st.indexOf('className="st-head__preview"'));
  check("inline preview is the identity specimen, not the long menu", st.includes("<BrandPreview") && !st.includes("<GuestMenuPreview") && !st.includes('density="inline"'));
  check("specimen shows mark, logo, both fonts, category, badge, both buttons",
    ["BrandMarkStatic", "RestaurantIdentity", "stp-brand__heading", "stp-brand__body", "<CategoryTab", "badge--neutral", 'variant="primary"', 'variant="outline"'].every((x) => bp.includes(x)));
  check("specimen uses the guest token builder and writes nothing", bp.includes("buildCustomerThemeVars") && !/localStorage|sessionStorage|fetch\(|window\.open/.test(bp));
  check("specimen copy translated", ["brandSampleHeading", "brandSampleBody", "brandSampleCategory", "brandSampleBadge", "brandSamplePrimary", "brandSampleSecondary", "brandPreviewTag", "brandPreviewTitle"].every((k) => !!tr("en", `admin.${k}`) && !!tr("ar", `admin.${k}`) && tr("en", `admin.${k}`) !== tr("ar", `admin.${k}`)));
  check("workspace options fill the column height", /\.stx__selector\{display:grid;grid-auto-rows:minmax\(0,1fr\);align-self:stretch/.test(css));
  check("workspace header is one row", css.includes(".modal.stp-workspace .modal__head{display:contents}"));
}

/* ═══ inert data and links ══════════════════════════════════════════════ */
section("inert data and links");
{
  const staff = src("src/screens/admin/settings/experiences/StaffPreviews.jsx");
  const ws = src("src/screens/admin/settings/PreviewExperienceWorkspace.jsx");
  const guest = src("src/screens/admin/settings/GuestMenuPreview.jsx");
  const footer = src("src/screens/customer/components/CustomerFooter.jsx");
  const info = src("src/screens/customer/components/RestaurantInfo.jsx");
  check("sources readable", staff && ws && guest && footer && info ? true : false);
  const banned = /localStorage|sessionStorage|indexedDB|fetch\(|window\.open|history\.(push|replace)State|\.print\(|new Audio|playAlertSound|navigator\.sendBeacon/;
  check("staff previews: no storage / network / navigation / print / audio", !banned.test(staff), staff.match(banned)?.[0]);
  check("workspace: no storage / network / navigation / print / audio", !banned.test(ws), ws.match(banned)?.[0]);
  check("guest preview: no storage / network / navigation / print / audio", !banned.test(guest), guest.match(banned)?.[0]);
  const liveHooks = /use(StaffCalls|SettingsData|TableData|AcceptingOrders|PrepTime|KitchenAlertSettings|StaffCallAlertSettings|PrintReceipt|QaRevenuePreview)\b|customerOrders\.js|alertSound\.js/;
  check("staff previews mount no live data hooks or order store", !liveHooks.test(staff), staff.match(liveHooks)?.[0]);
  check("staff previews do not mount AdminLayout or the live screens",
    !/import AdminLayout|import AdminDashboardScreen|import AdminLiveOrdersScreen|import KitchenBoardScreen/.test(staff));
  check("staff theme uses buildRestaurantThemeVars only (no guest fonts)", staff.includes("buildRestaurantThemeVars") && !staff.includes("buildCustomerThemeVars") && !staff.includes("fontFamiliesForSettings"));
  check("staff frames request no webfonts", /fontFamilies=\{guest \? fontFamiliesForSettings\(settings\) : \[\]\}/.test(ws));
  check("only the active experience is mounted (keyed stage, no display:none tree)", ws.includes("key={exp.id}") && !/display:\s*["']?none/.test(ws));
  check("footer contact rendered without href when inert", /if \(!entry\.href \|\| inert\)/.test(footer) && guest.includes("<CustomerFooter showContact inertLinks />"));
  check("Restaurant Info preview has no handler, portal or scroll lock", (() => {
    const m = info.replace(/\r\n/g, "\n").match(/if \(preview\) \{([\s\S]*?)\n  \}\n/);
    return !!m && m[1].includes("rinfo-btn") && !/onClick|createPortal|useBodyScrollLock/.test(m[1]);
  })());
  const chromeSrc = src("src/screens/customer/components/MenuChrome.jsx");
  check("guest preview places Restaurant Info by the live rule (preview flag)",
    /<RestaurantInfo[\s\S]{0,200}preview=\{infoPreview\}/.test(chromeSrc) && /<MenuHeader[\s\S]{0,400}\binfoPreview\b/.test(guest));
  check("link guard is cross-realm: the target's own Element", guest.includes("ownerDocument?.defaultView?.Element") && !/e\.target instanceof Element/.test(guest));
  check("no repeated read-only ribbon in the guest preview", !guest.includes("stp-guest__ribbon"));
}

/* ═══ colour trigger validation ═════════════════════════════════════════ */
section("colour trigger validation and focus");
if (SS) {
  const draft = { languagesEnabled: { en: true }, contactPhone: "", contactEmail: "" };
  const v1 = SS.validateSettingsDraft(draft, draft, { hexText: { primaryColor: "#12", accentColor: null } });
  const e1 = v1.errors.find((e) => e.code === "invalid_hex");
  check("invalid HEX blocks with the swatch as focus target", e1 && e1.field === "primaryColor" && e1.focusId === "st-swatch-primaryColor" && e1.section === "branding", e1);
  const v2 = SS.validateSettingsDraft(draft, draft, { hexText: { primaryColor: null, accentColor: "\u0000" } });
  const e2 = v2.errors.find((e) => e.code === "invalid_hex");
  check("unparsed RGB/HSL entry blocks on the Secondary swatch", e2 && e2.field === "accentColor" && e2.focusId === "st-swatch-accentColor", e2);
  const v3 = SS.validateSettingsDraft(draft, draft, { hexText: { primaryColor: "#C8A96A", accentColor: "#0D0D0D" } });
  check("valid colours do not block", !v3.errors.some((e) => e.code === "invalid_hex"));
  check("FIELD_IDS point at the swatches", SS.FIELD_IDS.primaryColor === "st-swatch-primaryColor" && SS.FIELD_IDS.accentColor === "st-swatch-accentColor");
}
{
  const cp = src("src/screens/admin/settings/ColorPickerField.jsx");
  const st = src("src/screens/admin/AdminSettingsScreen.jsx");
  check("swatch id and picker HEX id rendered", cp.includes("`st-swatch-${field}`") && cp.includes("id={`st-hexpop-${field}`}"));
  check("no closed-state HEX input any more", !cp.includes('className={`stc__hex') && !cp.includes("st-hex-${field}") && !st.includes("st-hex-"));
  check("closed-state error is anchored and described", cp.includes("aria-describedby={message ? errorId : undefined}") && cp.includes("stc-swatch--error"));
  check("accessible name carries field + exact colour", cp.includes('.replace("{label}", label)') && cp.includes('.replace("{value}", shown.toUpperCase())'));
  check("a blocked Save reopens the picker on the HEX field too", cp.includes("hexRef.current?.focus") && st.includes("focusField(blocking.section, blocking.focusId, blocking.field)"));
  check("Reset clears pending colour entry", /function handleResetTheme\(\) \{[\s\S]{0,600}setColorEntry\(\{ primaryColor: null, accentColor: null \}\)/.test(st));
  check("identity strip removed", !st.includes("stb__lockup"));
}

/* ═══ Phase 130.1c — colour history lifecycle ══════════════════════════ */
section("130.1c colour history lifecycle");
if (CH && typeof CH.isTextEntryEvent === "function") {
  const ev = (target, extra = {}) => ({ target, ...extra });
  check("text input is native text undo", CH.isTextEntryEvent(ev({ tagName: "INPUT", type: "text" })) === true);
  check("textarea / contenteditable are native", CH.isTextEntryEvent(ev({ tagName: "TEXTAREA" })) && CH.isTextEntryEvent(ev({ tagName: "DIV", isContentEditable: true })));
  check("range / button / plain div are not text", !CH.isTextEntryEvent(ev({ tagName: "INPUT", type: "range" })) && !CH.isTextEntryEvent(ev({ tagName: "BUTTON" })) && !CH.isTextEntryEvent(ev({ tagName: "DIV" })));
  check("IME composition is left alone", CH.isTextEntryEvent(ev({ tagName: "DIV" }, { isComposing: true })) && CH.isTextEntryEvent(ev({ tagName: "DIV" }, { keyCode: 229 })));
} else {
  check("isTextEntryEvent exported", false);
}
{
  const cp = src("src/screens/admin/settings/ColorPickerField.jsx");
  const st = src("src/screens/admin/AdminSettingsScreen.jsx").replace(/\r\n/g, "\n");
  check("history resets when the epoch moves (render-time, per field)", /if \(epochRef\.current !== historyEpoch\) \{\s*epochRef\.current = historyEpoch;\s*historyRef\.current = createColorHistory\(\);/.test(cp));
  check("an edit begun before a baseline change is not recorded", /if \(editEpoch\.current === epochRef\.current\) \{\s*historyRef\.current = recordEdit/.test(cp));
  check("a cancelled pointer ends the drag as one step", (cp.match(/onPointerCancel=\{endEdit\}/g) || []).length === 2);
  check("closed swatch handles Ctrl/Cmd+Z and announces it", cp.includes("onKeyDown={onSwatchKey}") && (cp.match(/aria-keyshortcuts="Control\+Z Control\+Shift\+Z"/g) || []).length >= 2);
  check("Primary and Secondary keep independent histories", st.includes("key={`${slug}:${field}`}") && st.includes("historyEpoch={colorEpoch[field]}"));
  check("Discard starts a new baseline", /function discardAll\(\) \{[\s\S]{0,700}newColorBaseline\(\);/.test(st));
  check("Reset to Default starts a new baseline", /function handleResetTheme\(\) \{[\s\S]{0,900}newColorBaseline\(\);/.test(st));
  check("only a Save that committed settings starts a new baseline", /if \(committedNow\("settings"\) && out\.persisted\.settings\) \{[\s\S]{0,300}newColorBaseline\(\);/.test(st));
  check("a refused save returns before any baseline change", /setSaveOutcome\("failed"\);\s*return;\s*\}\s*const committedNow/.test(st));
  check("a clean external refresh rebases only the colours that moved", st.includes("if (moved.length) newColorBaseline(moved);"));
  check("quiet adoption drops stale colour text (no silent revert on Save)", /newColorBaseline\(moved\);[\s\S]{0,400}setHexDraft\(\{ primaryColor: null, accentColor: null \}\);\s*setColorEntry\(\{ primaryColor: null, accentColor: null \}\);\s*setCommitted\(fresh\);/.test(st));
}

/* ═══ Phase 130.1c — eyedropper ═════════════════════════════════════════ */
section("130.1c eyedropper");
if (SC) {
  check("unsupported without EyeDropper", SC.screenColorSupported({}) === false && SC.screenColorSupported({ EyeDropper: function () {}, isSecureContext: false }) === false);
  check("supported with EyeDropper in a secure context", SC.screenColorSupported({ EyeDropper: function () {}, isSecureContext: true }) === true);
  const winWith = (open) => ({ isSecureContext: true, EyeDropper: class { open(o) { return open(o); } } });
  const picked = await SC.sampleScreenColor({ win: winWith(() => Promise.resolve({ sRGBHex: "#AABBCC" })) });
  check("a pick returns the exact normalised colour", picked.status === "picked" && picked.hex === "#aabbcc", picked);
  const cancel = await SC.sampleScreenColor({ win: winWith(() => Promise.reject(Object.assign(new Error("x"), { name: "AbortError" }))) });
  check("Escape / abort → canceled", cancel.status === "canceled", cancel);
  const failed = await SC.sampleScreenColor({ win: winWith(() => Promise.reject(Object.assign(new Error("x"), { name: "NotAllowedError" }))) });
  check("a refusal → failed, never thrown", failed.status === "failed", failed);
  const none = await SC.sampleScreenColor({ win: {} });
  check("no API → unsupported", none.status === "unsupported", none);
} else {
  check("screenColor.js loads", false);
}
{
  const sc = src("src/lib/screenColor.js");
  const cp = src("src/screens/admin/settings/ColorPickerField.jsx");
  const banned = /getDisplayMedia|getUserMedia|mediaDevices|clipboard|fetch\(|XMLHttpRequest|sendBeacon|localStorage|sessionStorage|indexedDB/;
  check("no camera, screen capture, clipboard, network or storage", !banned.test(code(sc)) && !banned.test(code(cp)), (code(sc).match(banned) || code(cp).match(banned) || [])[0]);
  check("started from the button's own click", cp.includes("onClick={sampleFromScreen}"));
  check("a stale or closed sample is ignored", cp.includes("if (sampling.current !== ctl) return;") && cp.includes("if (epoch !== epochRef.current) return;"));
  check("same colour adds no step; a pick is one recorded edit", cp.includes("=== out.hex) return;") && cp.includes("recordEdit(historyRef.current, before, out.hex)"));
  check("closing the picker aborts a pending sample", cp.includes("sampling.current?.abort()"));
  check("unsupported keeps the control, disabled and explained", cp.includes('aria-disabled={eyeSupported ? undefined : "true"}') || /aria-disabled=\{[^}]*eyeSupported/.test(cp));
  for (const lang of ["en", "ar"]) {
    check(`eyedropper copy present (${lang})`, ["colorEyedropper", "colorEyedropperUnavailable", "colorEyedropperFailed"].every((k) => typeof tr(lang, `admin.${k}`) === "string" && tr(lang, `admin.${k}`).length > 0));
  }
}

/* ═══ Phase 130.1c — Branding switch and footer ═════════════════════════ */
section("130.1c Branding switch and footer");
{
  const sw = src("src/screens/admin/settings/AppearanceSwitch.jsx");
  const st = src("src/screens/admin/AdminSettingsScreen.jsx").replace(/\r\n/g, "\n");
  const css = src("src/theme/global.css").replace(/\r\n/g, "\n");
  check("one native switch: role=switch, aria-checked = Light", sw.includes('role="switch"') && sw.includes("aria-checked={light}") && (sw.match(/<button/g) || []).length === 1);
  check("no radio group or side buttons", !/radiogroup|role="radio"/.test(sw));
  check("one sliding selected surface", sw.includes("stsw__thumb") && css.includes(".stsw--on .stsw__thumb{inset-inline-start:50%}"));
  check("arrow keys follow the reading direction", /ArrowLeft|ArrowRight/.test(sw) && /rtl|dir/.test(sw));
  check("reduced motion stops the slide", /prefers-reduced-motion[\s\S]{0,400}\.stsw__thumb\{transition:none\}|\.stsw,\.stsw__thumb\{transition:none\}/.test(css));
  {
    const grid = st.indexOf('<div className="stb__grid">');
    const reset = st.indexOf('<div className="stb__reset">');
    const between = code(st.slice(grid, reset));
    const opens = (between.match(/<div\b/g) || []).length;
    const closes = (between.match(/<\/div>/g) || []).length;
    check("Reset is a card footer below both columns", grid > 0 && reset > grid && opens === closes && css.includes(".stb > .stb__reset{margin-top:16px}"), { opens, closes });
  }
  check("specimen merges the Guest-menu strip into its header row", !src("src/screens/admin/settings/BrandPreview.jsx").includes("stp-brand__bar") && src("src/screens/admin/settings/BrandPreview.jsx").includes("stp-brand__head"));
}

/* ═══ Phase 130.1c — guest preview is the live menu's chrome ════════════ */
section("130.1c guest preview uses the live chrome");
{
  const guest = src("src/screens/admin/settings/GuestMenuPreview.jsx");
  const live = src("src/screens/customer/CustomerMenuScreen.jsx").replace(/\r\n/g, "\n");
  const chromeSrc = src("src/screens/customer/components/MenuChrome.jsx");
  check("no second copy of the sticky markup in the preview", !/className=\{?["`]menu-idbar|menu-header-sentinel|className="menu-cats"|className=\{`menu-header/.test(guest));
  for (const piece of ["useMenuChrome", "MenuTopbar", "MenuIdBar", "MenuHeader", "MenuSearchBlock", "MenuCategoryNav", "MenuSectionBar"]) {
    check(`live menu and preview both render ${piece}`, live.includes(piece) && guest.includes(piece));
  }
  check("one search rule for both", live.includes("filterMenuItems(") && guest.includes("filterMenuItems(") && live.includes("visibleMenuCategories(") && guest.includes("visibleMenuCategories("));
  check("chrome is realm-aware (frame document, window and observer root)", chromeSrc.includes("node?.ownerDocument") && chromeSrc.includes("doc.defaultView") && chromeSrc.includes("root: doc") && !/\bwindow\.scroll(To|Y)\b|document\.(getElementById|querySelector|activeElement)/.test(chromeSrc));
  check("chrome cleans up its observers and frames", (chromeSrc.match(/io\.disconnect\(\)/g) || []).length === 2 && chromeSrc.includes("useEffect(() => cancelSettle, [])"));
  const liveHooks = /use(MenuData|SettingsData|AiChat|AcceptingOrders|PrepTime|StaffCalls)\b|AssistanceButton|AiChatOverlay|customerCart|customerSession/;
  check("preview and shared chrome mount no live hooks", !liveHooks.test(code(guest)) && !liveHooks.test(code(chromeSrc)), (code(guest).match(liveHooks) || code(chromeSrc).match(liveHooks) || [])[0]);
  check("language switch is the live rule (both languages enabled)", guest.includes("resolveEnabledLanguages(settings.languagesEnabled)") && chromeSrc.includes("<LanguageSwitcher variant=\"compact\" enabled={enabledLanguages} />"));
  check("home shortcut scrolls the frame, not the Admin page", chromeSrc.includes("const scrollHome") && guest.includes("onHome={chrome.scrollHome}"));
  check("inert footer keeps the live link row height", src("src/screens/customer/components/CustomerFooter.jsx").includes("cust-footer__contact-text--target"));
}

/* ═══ revealDelta ═══════════════════════════════════════════════════════ */
section("revealDelta — open whole, scroll once");
if (PP && typeof PP.revealDelta === "function") {
  const area = { top: 100, bottom: 600, left: 0, right: 1000 };
  const trig = (top) => ({ top, bottom: top + 44, left: 10, right: 160 });
  check("fits below already → 0", PP.revealDelta(trig(120), 280, area) === 0);
  check("fits above already → 0", PP.revealDelta(trig(500), 280, area) === 0);
  const d = PP.revealDelta(trig(350), 280, area);
  check("mid-band trigger scrolls by the smallest amount", d !== 0 && Math.abs(d) <= 120, d);
  const t2 = trig(350); const shifted = { ...t2, top: t2.top - d, bottom: t2.bottom - d };
  const fitsBelow = shifted.bottom + 8 + 280 <= area.bottom - 8;
  const fitsAbove = shifted.top - 8 - 280 >= area.top + 8;
  check("after the scroll it fits on one side", fitsBelow || fitsAbove, { d, shifted });
  check("band too short → 0 (bounded height instead)", PP.revealDelta(trig(300), 480, area) === 0);
  check("placePopover unchanged for an ordinary fit", PP.placePopover({ anchor: trig(120), trigger: trig(120), size: { width: 280, height: 200 }, bounds: area }).side === "bottom");
} else {
  check("revealDelta exported", false);
}

section("130.2 Zaatar visibility, settings controls and picker reuse");
{
  const chrome = src("src/screens/customer/components/MenuChrome.jsx");
  const guest = src("src/screens/customer/CustomerMenuScreen.jsx");
  const prev = src("src/screens/admin/settings/GuestMenuPreview.jsx");
  const pick = src("src/screens/admin/tables/ReservationPickers.jsx");
  const admin = src("src/screens/admin/AdminSettingsScreen.jsx");
  const wh = src("src/screens/admin/settings/WeeklyHoursEditor.jsx");
  const tz = src("src/screens/admin/settings/TimeZoneField.jsx");
  const exp = src("src/screens/admin/settings/ExperienceControls.jsx");
  const card = src("src/screens/admin/settings/ZaatarSettingsCard.jsx");
  const zaatarLines = (s) => s.split("\n").filter((l) => /zaatarEnabled/.test(l));
  check("both chrome bars take zaatarEnabled, default true", (chrome.match(/zaatarEnabled = true/g) || []).length === 2);
  check("both Zaatar seats are conditional and reflow classes exist", /zaatarEnabled && \(/.test(chrome) && /menu-idbar__row--noai/.test(chrome) && /menu-header__idrow--noai/.test(chrome));
  check("the guest menu resolves the setting through the shared resolver", /resolveZaatarEnabled\(settings\.zaatarEnabled\)/.test(guest) && (guest.match(/zaatarEnabled=\{zaatarOn\}/g) || []).length === 2);
  check("the overlay is never open while hidden, and opening is gated", /open: ai\.isOpen && zaatarOn/.test(guest) && /if \(zaatarOnRef\.current\) aiOpen\(\)/.test(guest));
  check("hiding closes the panel without reset or send", /aiClose\(\)/.test(guest) && !zaatarLines(guest).some((l) => /reset|send|clear|removeItem/.test(l)));
  check("focus moves to the Home control when the panel is closed by the setting", /\.menu-home-btn"\)\?\.focus/.test(guest) && /zaatarGateClosedRef/.test(guest));
  check("the preview uses the same resolver and the same chrome conditional", /resolveZaatarEnabled\(settings\.zaatarEnabled\)/.test(prev) && (prev.match(/zaatarEnabled=\{zaatarOn\}/g) || []).length === 2);
  check("the preview mounts no AI hook and no overlay", !/useAiChat|AiChatOverlay/.test(prev));
  check("no AI dev flag or network call implements the setting", ![guest, prev, card, chrome].some((s) => zaatarLines(s).some((l) => /fetch\(|aiDev|dev\//.test(l))));
  check("the Zaatar card is one draft switch with the honest status", /setField\("zaatarEnabled"/.test(admin) && /admin\.zaatarStatus/.test(card) && /id="st-zaatar-enabled"/.test(card) && /character\.headerImage|headerImage/.test(card));
  check("ReservationTimeField keeps its defaults (bounds null, not disabled, no placeholder)", /bounds = null, placeholder = "", disabled = false, className = ""/.test(pick) && /export function FieldPopover\(\{ anchorRef, onTabAway, className = "", bounds = null, children \}\)/.test(pick));
  check("the weekly editor reuses ReservationTimeField, not a native time input", /ReservationTimeField/.test(wh) && !/type="time"/.test(wh) && !/type="time"/.test(admin));
  check("the time-zone field reuses FieldPopover and validates with the runtime seam", /FieldPopover/.test(tz) && /isUsableTimeZone/.test(tz));
  check("online payment is a row with no control", /common\.comingSoon/.test(exp) && !/onMethod\("online_payment"/.test(exp));
  check("the last language cannot be switched off in the UI", /admin\.languagesKeepOne/.test(exp) && /function setGuestLanguage/.test(admin));
  /* Phase 131 reverses this placement by owner approval: Settings →
     Operations now carries the live Accepting Orders and Service speed
     controls. What must still hold is that they are NOT part of the
     settings draft — Save Settings never writes them. */
  /* Phase 131.1: the Settings element spans several lines (layout/note
     props), so the tag may be followed by a newline rather than a space. */
  check("live operations controls sit in Settings, outside the draft",
    /<AcceptingOrdersControl\s/.test(admin) && /<ServiceSpeedControl\s/.test(admin) &&
    !/setField\("(busyModeEnabled|basePrepMinutes|busyExtraMinutes|acceptingOrdersMode)"/.test(admin));
}


section("130.2a guest topbar and the measured sticky stack");
{
  const chrome = src("src/screens/customer/components/MenuChrome.jsx");
  const css = src("src/theme/global.css").replace(/\r\n/g, "\n");
  const rule = (sel) => (css.match(new RegExp("\\n" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{[^}]*\\}")) || [""])[0];
  const cats = rule(".menu-cats");
  const idbar = rule(".menu-idbar");
  check("the category strip sits under the measured topbar, not a literal", /top:calc\(var\(--menu-topbar-h,61px\) \+ var\(--menu-idbar-shown,0px\)\)/.test(cats) && !/top:calc\(61px/.test(cats));
  check("the compact bar sits under the measured topbar, not a literal", /top:var\(--menu-topbar-h,61px\)/.test(idbar) && !/top:61px/.test(idbar));
  check("the menu topbar carries its own class", /className="topbar--menu"/.test(chrome));
  check("MenuChrome measures the topbar in its own realm and publishes the variable", /doc\.querySelector\("\.topbar--menu"\)/.test(chrome) && /setProperty\("--menu-topbar-h"/.test(chrome) && /win\.ResizeObserver/.test(chrome) && /removeProperty\("--menu-topbar-h"\)/.test(chrome));
  check("the collapse sentinel re-arms when the topbar height changes", /\[isSearching, topbarH\]\)/.test(chrome));
  check("the JS offsets prefer the menu topbar", (chrome.match(/querySelector\("\.topbar--menu"\) \|\| doc\.querySelector\("\.topbar"\)/g) || []).length === 2);
  const narrow = (css.match(/@media\(max-width:340px\)\{\n  \.topbar--menu[\s\S]*?\n\}/) || [""])[0];
  check("the 320px fit is scoped to the menu topbar", narrow.length > 0 && narrow.split("\n").filter((l) => /^\s+\./.test(l)).every((l) => /^\s+\.topbar--menu /.test(l)));
  const narrowRules = narrow.split("\n").slice(1).join("\n");
  check("the fit keeps 44px targets and 11px type (no size, font or width rules)", narrowRules.length > 0 && !/font-size|width:|height:|display:none/.test(narrowRules));
  check("Need Help and My Orders keep their labels", /menu-orders-label/.test(chrome) && /\n\.menu-topbar-right \.menu-orders-label\{display:inline\}/.test(css) && !/\.menu-topbar-right[^{,]*(?:menu-orders-label|help-btn__label)\{[^}]*display:none/.test(css));
}

section("130.2b picker theme, period column and Customer Experience grouping");
{
  const pick = src("src/screens/admin/tables/ReservationPickers.jsx").replace(/\r\n/g, "\n");
  const css = src("src/theme/global.css").replace(/\r\n/g, "\n");
  const admin = src("src/screens/admin/AdminSettingsScreen.jsx").replace(/\r\n/g, "\n");
  const exp = src("src/screens/admin/settings/ExperienceControls.jsx");
  const card = src("src/screens/admin/settings/ZaatarSettingsCard.jsx");
  const tr = src("src/i18n/translations.js");
  const rule = (sel) => (css.match(new RegExp("\\n" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "\\{[^}]*\\}")) || [""])[0];
  // Theme: the popover lands in the nearest themed ancestor, dialog first.
  check("FieldPopover hosts in the dialog, else the field's .restaurant-theme, else body", /anchor\?\.closest\("\.modal"\) \|\| anchor\?\.closest\("\.restaurant-theme"\) \|\| document\.body/.test(pick));
  check("a box-less (display:contents) host is treated as the viewport, never clamped to 0x0", /import \{ hasArea \} from "\.\.\/\.\.\/\.\.\/lib\/popoverPlacement\.js"/.test(pick) && /hasArea\(hostBox\) \? hostBox : \{ left: 0, top: 0, right: innerWidth, bottom: innerHeight \}/.test(pick));
  check("the popover copies no theme value and touches no root style", !/setProperty\(|getComputedStyle\([^)]*\)\.getPropertyValue\("--/.test(pick) && !/documentElement\.style/.test(pick));
  check("selected choice and Done use the solved gradient / --on-primary pair", /linear-gradient\(180deg,var\(--btn-primary-from\),var\(--btn-primary-to\)\);color:var\(--on-primary\);border-color:var\(--gold-ring\)/.test(rule(".rsv-tp__opt.is-on")) && /var\(--btn-primary-from\)/.test(rule(".rsv-tp__done")) && /var\(--on-primary\)/.test(rule(".rsv-tp__done")));
  check("picker focus rings and the zone search use --gold-ring", /var\(--gold-ring\)/.test(rule(".rsv-tp__list:focus-visible")) && /var\(--gold-ring\)/.test(rule(".rsv-tp__fine:focus-visible,.rsv-tp__done:focus-visible")) && /var\(--gold-ring\)/.test(rule(".tz-search:focus-within")));
  check("the committed zone is tinted, the keyboard row stays neutral", /var\(--gold-soft\)/.test(rule(".tz-opt.is-on")) && /var\(--surface-3\)/.test(rule(".tz-opt.is-active")) && /var\(--gold-ring\)/.test(rule(".tz-opt.is-on.is-active")));
  // Period column.
  check("only the AM / PM column is a period column (explicit prop, not DOM order)", (pick.match(/ period\n/g) || []).length === 1 && /value=\{draft\.period\} period/.test(pick) && /period \? "rsv-tp__list--period" : ""/.test(pick) && !/nth-child|last-child/.test(rule(".rsv-tp__list--period")));
  check("AM and PM are two equal rows filling the list, nothing to scroll, no fixed px", /grid-template-rows:repeat\(2,minmax\(0,1fr\)\)/.test(rule(".rsv-tp__list--period")) && /overflow:hidden/.test(rule(".rsv-tp__list--period")) && !/height:\d/.test(rule(".rsv-tp__list--period")) && /min-height:0/.test(rule(".rsv-tp__list--period .rsv-tp__opt")));
  check("hour and minute stay wheels; 12-hour conversion untouched", (pick.match(/ wheel\n/g) || []).length === 2 && /timeKeyFromParts\(draft\)/.test(pick) && /clockParts\(value\)/.test(pick));
  // Customer Experience grouping.
  const iLang = admin.indexOf("<LanguageControls"), iZ = admin.indexOf("<ZaatarSettingsCard"), iPay = admin.indexOf("<PaymentControls"), iRec = admin.indexOf("<ReceiptLanguageControl"), iPayEnd = admin.indexOf("</PaymentControls>");
  check("DOM order is guest languages, Zaatar, then Payments & Receipts", iLang > 0 && iLang < iZ && iZ < iPay && iPay < iRec && iRec < iPayEnd);
  check("guest languages and Zaatar share one column; the old one-card grid is gone", /className="ste-layout__col"/.test(admin) && !/ste__grid|ste__pair/.test(admin + exp) && !/\.ste__grid|\.ste__pair/.test(css));
  check("one instance of each control id", ["st-default-language", "st-receipt-language", "st-zaatar-enabled", "st-lang-receipt"].every((id) => (exp + card).split(`id="${id}"`).length === 2) && /FIELD_IDS\.languages/.test(exp));
  check("the receipt control keeps its values and is not tied to guest languages", /export function ReceiptLanguageControl\(\{ draft, onReceipt \}\)/.test(exp) && /resolveReceiptLanguage\(draft\.receiptLanguage\)/.test(exp) && /RECEIPT_LANGUAGES\.includes\(code\)/.test(exp) && !/onReceipt/.test(exp.slice(exp.indexOf("export function LanguageControls"), exp.indexOf("export function ReceiptLanguageControl"))));
  check("Payments & Receipts heading is a real EN / AR key; online payment stays control-free", /paymentsReceipts: "Payments & Receipts"/.test(tr) && /paymentsReceipts: "الدفع والإيصالات"/.test(tr) && /\{children\}/.test(exp) && !/ste__pay-sub/.test(exp));
  check("the Zaatar switch sits on the title line, beside the mascot", /className="stz__head"[\s\S]*?id="st-zaatar-title"[\s\S]*?id="st-zaatar-enabled"/.test(card) && /character\.headerImage/.test(card));
  check("columns follow the section width; segmented choices span their card", /@container stew \(min-width:700px\)\{\n  \.ste-layout\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/.test(css) && /\.ste-layout \.st-seg\{max-width:none\}/.test(css) && /max-width:420px/.test(rule(".st-seg")));
}

console.log(`\nPreview experience: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
