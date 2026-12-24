/**
 * Phase 130.1a — Preview Experience & Branding polish harness.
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

const PX = await load("src/lib/previewExperiences.js");
const PP = await load("src/lib/popoverPlacement.js");
const SS = await load("src/lib/settingsSave.js");
const TR = await load("src/i18n/translations.js");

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

/* ═══ four experience models ════════════════════════════════════════════ */
section("four experience models");
if (PX) {
  const ids = PX.PREVIEW_EXPERIENCES.map((e) => e.id);
  check("exactly four, in order", JSON.stringify(ids) === JSON.stringify(["guest", "admin", "cashier", "kitchen"]), ids);
  check("devices phone / laptop / laptop / monitor",
    JSON.stringify(PX.PREVIEW_EXPERIENCES.map((e) => e.device)) === JSON.stringify(["phone", "laptop", "laptop", "monitor"]));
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
section("preview languages independent of enabled locales");
if (PX) {
  check("both languages always offered", JSON.stringify(PX.PREVIEW_LANGUAGES) === JSON.stringify(["en", "ar"]));
  check("starts in the app language", PX.initialPreviewLanguage("ar") === "ar" && PX.initialPreviewLanguage("en") === "en");
  check("unknown app language → English", PX.initialPreviewLanguage("fr") === "en" && PX.initialPreviewLanguage(undefined) === "en");
  const ws = src("src/screens/admin/settings/PreviewExperienceWorkspace.jsx");
  check("workspace does not filter by enabled languages", ws.length > 0 && !ws.includes("resolveEnabledLanguages") && !ws.includes("languagesEnabled"));
  check("workspace never calls the app's setLanguage", !/useLanguage\(\)[^;]*setLanguage/.test(ws) && !ws.includes("persistLanguage"));
  check("language selector is always rendered (no enabled.length gate)", !/enabled\.length\s*>\s*1/.test(ws) && ws.includes("PREVIEW_LANGUAGES.map"));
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
  check("phone keeps 390 logical width and real height", p.viewport.width === 390 && p.viewport.height === 680 && p.scale === 1, p);
  const tall = PX.fitPhone({ availWidth: 900, availHeight: 2000, chrome: { x: 20, y: 20 } });
  check("phone height capped at 844", tall.viewport.height === 844);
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
  check("guest preview places Restaurant Info by the live rule (preview flag)", /<RestaurantInfo[\s\S]{0,200}preview\s*\/>/.test(guest));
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

console.log(`\nPreview experience: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
