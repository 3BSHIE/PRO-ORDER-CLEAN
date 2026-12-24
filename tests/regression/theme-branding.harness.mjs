// Phase 130.1 — Branding & Theme regression checks.
//
// Pure checks for the pieces behind the Branding console:
//   · src/lib/colorModel.js   — the colour picker's parse/convert rules
//   · src/lib/fontCatalog.js  — verified families, weights, request planning
//   · src/lib/fontLoader.js   — per-document dedupe, batching, failure retry
//   · src/lib/theme.js        — font catalogue, own-key lookups, contrast inks
//   · src/lib/menuData.js     — peekMenu() reads without writing
//
// No browser, no network and no restaurant data: storage is an in-memory
// shim and the font loader runs against a fake document.
//
//   node tests/regression/theme-branding.harness.mjs [--root <dir>]
// Exit code: 0 when every check passes, 1 when any fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));

/* ── In-memory storage, counting every write ─────────────────────────────── */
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
Object.defineProperty(globalThis, "window", { value: new EventTarget(), configurable: true, writable: true });

const load = (p) => import(pathToFileURL(path.join(repoRoot, p)).href).catch(() => null);
const CM = await load("src/lib/colorModel.js");
const FC = await load("src/lib/fontCatalog.js");
const FL = await load("src/lib/fontLoader.js");
const TH = await load("src/lib/theme.js");
const MD = await load("src/lib/menuData.js");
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

section("modules load");
check("colorModel.js", !!CM);
check("fontCatalog.js", !!FC);
check("fontLoader.js", !!FL);
check("theme.js", !!TH);
check("menuData.js", !!MD);
check("translations.js", !!TR);

/* ═══ Colour model ═══════════════════════════════════════════════════════ */
if (CM) {
  section("hex text: normalisation and refusal");
  check("#RGB → #rrggbb lowercase", CM.normalizeHexText("#AbC") === "#aabbcc");
  check("no leading # accepted", CM.normalizeHexText("d4a94e") === "#d4a94e");
  check("surrounding spaces trimmed", CM.normalizeHexText("  #D4A94E ") === "#d4a94e");
  for (const bad of ["", "#", "#12", "#1234", "#12345", "#1234567", "#ggg", "red", "#d4a94e80", null, undefined]) {
    check(`refused: ${JSON.stringify(bad)}`, CM.normalizeHexText(bad) === null && !CM.isHexText(bad));
  }

  section("round trips");
  let rgbOk = true, hsvOk = true, hslOk = true, shortOk = true, firstBad = null;
  for (let i = 0; i < 4096; i++) {
    const s = i.toString(16).padStart(3, "0");
    const long = "#" + s.split("").map((c) => c + c).join("");
    if (CM.normalizeHexText("#" + s) !== long) { shortOk = false; firstBad ??= s; }
  }
  /* Every 7th 24-bit colour (≈2.4M / 7) is slow in Node; a deterministic
     stride over the cube plus every grey and every primary/secondary edge. */
  const samples = [];
  for (let r = 0; r < 256; r += 15) for (let g = 0; g < 256; g += 17) for (let b = 0; b < 256; b += 13) samples.push([r, g, b]);
  for (let v = 0; v < 256; v++) samples.push([v, v, v], [v, 0, 0], [0, v, 0], [0, 0, v], [255, v, 0], [0, 255, v], [v, 0, 255]);
  for (const rgb of samples) {
    const hex = CM.rgbToHex(rgb);
    if (CM.rgbToHex(CM.hexToRgb(hex)) !== hex) { rgbOk = false; firstBad ??= hex; }
    if (CM.hsvToHex(CM.hexToHsv(hex)) !== hex) { hsvOk = false; firstBad ??= hex; }
    if (CM.hslToHex(CM.hexToHsl(hex)) !== hex) { hslOk = false; firstBad ??= hex; }
  }
  check("all 4096 #RGB expand to #rrggbb", shortOk, firstBad);
  check(`hex → rgb → hex exact (${samples.length} colours)`, rgbOk, firstBad);
  check(`hex → hsv → hex exact (${samples.length} colours)`, hsvOk, firstBad);
  check(`hex → hsl → hex exact (${samples.length} colours)`, hslOk, firstBad);
  check("RGB channels always round-trip", samples.every((c) => CM.channelsRoundTrip("rgb", CM.rgbToHex(c))));

  section("extrema and zero saturation");
  check("black → hsv [0,0,0]", JSON.stringify(CM.hexToHsv("#000000")) === "[0,0,0]", CM.hexToHsv("#000000"));
  check("white → hsv s 0, v 100", CM.hexToHsv("#ffffff")[1] === 0 && CM.hexToHsv("#ffffff")[2] === 100);
  check("grey has zero saturation, hue 0", CM.hexToHsv("#808080")[0] === 0 && CM.hexToHsv("#808080")[1] === 0);
  check("hsl grey back to the same grey", CM.hslToHex([0, 0, 50.19607843137255]) === "#808080");
  check("hue 0 and hue 360 are the same red", CM.hsvToHex([0, 100, 100]) === "#ff0000" && CM.hsvToHex([360, 100, 100]) === "#ff0000");
  check("zero saturation ignores hue", CM.hsvToHex([123, 0, 50]) === CM.hsvToHex([300, 0, 50]));
  check("primaries", CM.hsvToHex([120, 100, 100]) === "#00ff00" && CM.hsvToHex([240, 100, 100]) === "#0000ff");
  check("rgbToHex clamps out-of-range numbers (internal use only)", CM.rgbToHex([300, -5, 12.4]) === "#ff000c");

  section("numeric entry never coerces");
  const ok = CM.parseChannels("rgb", ["212", "169", "78"]);
  check("valid RGB → hex", ok.hex === "#d4a94e" && ok.invalid.every((x) => !x), ok);
  for (const [vals, idx] of [[["", "169", "78"], 0], [["212", "12.5", "78"], 1], [["212", "169", "-1"], 2], [["256", "0", "0"], 0], [["1e2", "0", "0"], 0], [["0x1", "0", "0"], 0], [["2 1", "0", "0"], 0]]) {
    const r = CM.parseChannels("rgb", vals);
    check(`refused ${JSON.stringify(vals)} → null, field ${idx} flagged`, r.hex === null && r.invalid[idx] === true, r);
  }
  check("HSL hue 360 accepted, 361 refused", CM.parseChannels("hsl", ["360", "50", "50"]).hex !== null && CM.parseChannels("hsl", ["361", "50", "50"]).hex === null);
  check("HSL saturation 101 refused", CM.parseChannels("hsl", ["10", "101", "50"]).hex === null);
  check("unknown format refused", CM.parseChannels("cmyk", ["1", "2", "3"]).hex === null);
  check("wrong arity refused", CM.parseChannels("rgb", ["1", "2"]).hex === null);

  section("no-change interaction");
  /* Opening the picker or switching format shows channels derived from the
     held hex; the held hex itself is never recomputed from them. Showing a
     format must not change the colour: RGB always lossless; HSL may not be,
     which is why the picker never re-derives from displayed HSL fields. */
  const held = "#d4a94e";
  check("channelsFor rgb", JSON.stringify(CM.channelsFor("rgb", held)) === '["212","169","78"]');
  check("channelsFor hsl are integers", CM.channelsFor("hsl", held).every((v) => /^\d+$/.test(v)));
  check("channelsFor invalid hex → blanks", JSON.stringify(CM.channelsFor("rgb", "#12")) === '["","",""]');
  check("normalising a normalised hex is a no-op", CM.normalizeHexText(CM.normalizeHexText(held)) === held);
  let lossy = 0; for (const c of samples) if (!CM.channelsRoundTrip("hsl", CM.rgbToHex(c))) lossy++;
  check(`displayed HSL can be lossy (${lossy} of ${samples.length}) — picker never re-derives from it`, lossy > 0);
}

/* ═══ Font catalogue ═════════════════════════════════════════════════════ */
const LEGACY_HEADING = {
  playfair: { labelKey: "admin.fontPlayfair", stack: "'Playfair Display',\"Noto Naskh Arabic\",\"Segoe UI\",Tahoma,Georgia,serif", families: ["Playfair Display", "Noto Naskh Arabic"] },
  dmSerif: { labelKey: "admin.fontDmSerif", stack: "'DM Serif Display',\"Noto Naskh Arabic\",\"Segoe UI\",Tahoma,Georgia,serif", families: ["DM Serif Display", "Noto Naskh Arabic"] },
  georgia: { labelKey: "admin.fontGeorgia", stack: "\"Noto Naskh Arabic\",\"Segoe UI\",Tahoma,Georgia,serif", families: ["Noto Naskh Arabic"] },
  lora: { labelKey: "admin.fontLora", stack: "'Lora',\"Noto Naskh Arabic\",\"Segoe UI\",Tahoma,Georgia,serif", families: ["Lora", "Noto Naskh Arabic"] },
  outfit: { labelKey: "admin.fontOutfit", stack: "'Outfit',\"Cairo\",\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["Outfit", "Cairo"] },
};
const LEGACY_BODY = {
  dmSans: { labelKey: "admin.fontDmSans", stack: "'DM Sans',\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["DM Sans", "Noto Sans Arabic"] },
  inter: { labelKey: "admin.fontInter", stack: "'Inter',\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["Inter", "Noto Sans Arabic"] },
  system: { labelKey: "admin.fontSystem", stack: "ui-sans-serif,system-ui,\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["Noto Sans Arabic"] },
  manrope: { labelKey: "admin.fontManrope", stack: "'Manrope',\"Cairo\",\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["Manrope", "Cairo"] },
  plusJakarta: { labelKey: "admin.fontPlusJakarta", stack: "'Plus Jakarta Sans',\"Noto Sans Arabic\",\"Segoe UI\",Tahoma,Arial,sans-serif", families: ["Plus Jakarta Sans", "Noto Sans Arabic"] },
};

if (TH && FC) {
  section("catalogue size and legacy entries");
  const H = TH.HEADING_FONTS, B = TH.BODY_FONTS;
  check(`≥ 20 heading presets (${Object.keys(H).length})`, Object.keys(H).length >= 20);
  check(`≥ 20 body presets (${Object.keys(B).length})`, Object.keys(B).length >= 20);
  for (const [k, v] of Object.entries(LEGACY_HEADING)) {
    const e = H[k];
    check(`heading ${k} unchanged (label, stack, families)`, !!e && e.labelKey === v.labelKey && e.stack === v.stack && JSON.stringify(e.families) === JSON.stringify(v.families), e);
  }
  for (const [k, v] of Object.entries(LEGACY_BODY)) {
    const e = B[k];
    check(`body ${k} unchanged (label, stack, families)`, !!e && e.labelKey === v.labelKey && e.stack === v.stack && JSON.stringify(e.families) === JSON.stringify(v.families), e);
  }
  check("legacy keys keep their order at the head of each list", JSON.stringify(Object.keys(H).slice(0, 5)) === JSON.stringify(Object.keys(LEGACY_HEADING)) && JSON.stringify(Object.keys(B).slice(0, 5)) === JSON.stringify(Object.keys(LEGACY_BODY)));
  check("defaults unchanged", TH.DEFAULT_HEADING_FONT === "playfair" && TH.DEFAULT_BODY_FONT === "dmSans");

  section("every entry is complete and real");
  const entries = [...Object.entries(H).map(([k, v]) => ["heading", k, v]), ...Object.entries(B).map(([k, v]) => ["body", k, v])];
  const en = TR?.translations?.en?.admin || {}, ar = TR?.translations?.ar?.admin || {};
  let bad = [];
  for (const [kind, k, v] of entries) {
    const key = v.labelKey?.replace(/^admin\./, "");
    if (!/^[a-z][A-Za-z0-9]*$/.test(k)) bad.push(`${k}: id`);
    if (!key || typeof en[key] !== "string" || typeof ar[key] !== "string") bad.push(`${k}: translation`);
    if (typeof v.stack !== "string" || !/(serif|sans-serif)$/.test(v.stack)) bad.push(`${k}: stack fallback`);
    if (!Array.isArray(v.families)) { bad.push(`${k}: families`); continue; }
    for (const f of v.families) {
      if (!FC.isKnownFamily(f)) bad.push(`${k}: ${f} not in verified weights`);
      if (!v.stack.includes(f)) bad.push(`${k}: ${f} not in stack`);
    }
    if (!/Arabic|Amiri|Markazi|Messiri|Lalezar|Ruqaa|Kufi|Changa|Cairo|Tajawal|Alexandria|Almarai|Baloo|Readex|Rubik/.test(v.stack)) bad.push(`${k}: no Arabic companion`);
    if (!["serif", "display", "sans"].includes(v.category)) bad.push(`${k}: category`);
  }
  check(`${entries.length} entries: id, EN+AR label, stack, verified families, Arabic partner`, bad.length === 0, bad.slice(0, 8));
  const famCount = Object.keys(FC.FONT_FAMILY_WEIGHTS).length;
  check(`every verified family is used by some preset (${famCount})`, Object.keys(FC.FONT_FAMILY_WEIGHTS).every((f) => entries.some(([, , v]) => v.families.includes(f)) || ["Playfair Display", "DM Sans", "DM Serif Display", "Inter"].includes(f)));
  check("weights are sorted, unique, 100–900", Object.values(FC.FONT_FAMILY_WEIGHTS).every((w) => w.length && w.every((x, i) => x >= 100 && x <= 900 && x % 100 === 0 && (i === 0 || x > w[i - 1]))));

  section("own-key lookups only");
  check("resolveHeadingFont('toString') → playfair", TH.resolveHeadingFont("toString") === "playfair");
  check("resolveHeadingFont('__proto__') → playfair", TH.resolveHeadingFont("__proto__") === "playfair");
  check("resolveBodyFont('constructor') → dmSans", TH.resolveBodyFont("constructor") === "dmSans");
  check("resolveBodyFont('hasOwnProperty') → dmSans", TH.resolveBodyFont("hasOwnProperty") === "dmSans");
  check("resolve keeps a real new key", TH.resolveHeadingFont("cinzel") === "cinzel" && TH.resolveBodyFont("lato") === "lato");
  check("isKnownFamily('constructor') false", FC.isKnownFamily("constructor") === false && FC.isKnownFamily("__proto__") === false);
  check("familyWeights('toString') → []", Array.isArray(FC.familyWeights("toString")) && FC.familyWeights("toString").length === 0);
  check("fontFamiliesForSettings of a hostile key → default pairing", JSON.stringify(TH.fontFamiliesForSettings({ headingFont: "__proto__", bodyFont: "valueOf" })) === JSON.stringify(TH.fontFamiliesForSettings({})));

  section("request planning");
  const p1 = FC.planFontRequests(["Lato", "Abril Fatface", "Nope Sans", "Lato", { family: "Abril Fatface", weights: [700] }, "Cinzel", "Tajawal", "Amiri"]);
  check("unknown family skipped, reported", JSON.stringify(p1.skipped) === '["Nope Sans"]', p1.skipped);
  check("duplicates merged", p1.batches.flat().filter((b) => b.family === "Lato").length === 1);
  check("batches of ≤ FONT_BATCH_SIZE", p1.batches.every((b) => b.length <= FC.FONT_BATCH_SIZE) && p1.batches.length === 2, p1.batches.map((b) => b.length));
  check("unavailable weight never requested (Abril Fatface 700)", !p1.urls.join("").includes("Abril+Fatface:wght"), p1.urls);
  check("single-weight family has no axis", p1.urls[0].includes("family=Abril+Fatface&") || p1.urls[0].endsWith("family=Abril+Fatface&display=swap"), p1.urls[0]);
  check("Lato asks only its real weights", p1.urls[0].includes("family=Lato:wght@400;700"), p1.urls[0]);
  check("display=swap on every URL", p1.urls.every((u) => u.endsWith("&display=swap")));
  const p2 = FC.planFontRequests([{ family: "Cinzel", weights: [600] }]);
  check("sample weight only when asked", p2.urls[0] === "https://fonts.googleapis.com/css2?family=Cinzel:wght@600&display=swap", p2.urls[0]);
  check("empty / hostile input → nothing", FC.planFontRequests(null).urls.length === 0 && FC.planFontRequests([{}, 5, "toString"]).urls.length === 0);
}

/* ═══ Font loader against a fake document ════════════════════════════════ */
function fakeDoc() {
  const head = {
    children: [],
    appendChild(n) { n.parent = this; this.children.push(n); return n; },
  };
  return {
    head,
    createElement() {
      const listeners = {};
      return {
        dataset: {}, rel: "", href: "",
        addEventListener(t, fn) { listeners[t] = fn; },
        fire(t) { const fn = listeners[t]; delete listeners[t]; fn?.(); },
        remove() { const i = head.children.indexOf(this); if (i >= 0) head.children.splice(i, 1); },
      };
    },
  };
}
if (FL) {
  section("font loader: dedupe, batching, preloaded");
  const d = fakeDoc();
  FL.ensureFontsLoaded(["Cinzel", "Reem Kufi"], { doc: d });
  check("one link for a pairing", d.head.children.length === 1, d.head.children.map((l) => l.href));
  FL.ensureFontsLoaded(["Cinzel", "Reem Kufi"], { doc: d });
  check("asking again requests nothing", d.head.children.length === 1);
  FL.ensureFontsLoaded(["Playfair Display", "DM Sans", "Inter", "DM Serif Display", "Not A Font", "toString"], { doc: d });
  check("preloaded and unknown families request nothing", d.head.children.length === 1);
  const d2 = fakeDoc();
  FL.ensureFontsLoaded([{ family: "Lato", weights: [400] }], { doc: d2 });
  FL.ensureFontsLoaded(["Lato"], { doc: d2 });
  check("later full request asks only the missing weight", d2.head.children.length === 2 && d2.head.children[1].href.includes("Lato:wght@700") && !d2.head.children[1].href.includes("400"), d2.head.children.map((l) => l.href));
  check("documents are independent", d.head.children.every((l) => !l.href.includes("Lato")));
  const d3 = fakeDoc();
  FL.ensureFontsLoaded(["Lato", "Tajawal", "Cinzel", "Reem Kufi", "Oswald", "Cairo"], { doc: d3 });
  check("six families → two batches", d3.head.children.length === 2);
  check("links are tagged data-pro-order-fonts", d3.head.children.every((l) => typeof l.dataset.proOrderFonts === "string" && l.dataset.proOrderFonts.length > 0));
  check("requestedFontWeights reports per family", JSON.stringify(FL.requestedFontWeights(d2).Lato) === "[400,700]", FL.requestedFontWeights(d2));

  section("font loader: failure and recovery");
  const d4 = fakeDoc();
  FL.ensureFontsLoaded(["Sora", "Alexandria"], { doc: d4 });
  const batch = d4.head.children[0];
  batch.fire("error");
  check("failed batch removed, each family retried alone", d4.head.children.length === 2 && !d4.head.children.includes(batch) && d4.head.children.every((l) => l.dataset.proOrderFonts.split(",").length === 1), d4.head.children.map((l) => l.dataset.proOrderFonts));
  check("weights still marked while the retry is in flight", !!FL.requestedFontWeights(d4).Sora);
  for (const l of [...d4.head.children]) l.fire("error");
  check("final failure removes its links", d4.head.children.length === 0);
  check("final failure forgets the request", !FL.requestedFontWeights(d4).Sora && !FL.requestedFontWeights(d4).Alexandria, FL.requestedFontWeights(d4));
  FL.ensureFontsLoaded(["Sora", "Alexandria"], { doc: d4 });
  check("next request tries again", d4.head.children.length === 1);
  check("no document → no throw", (() => { try { FL.ensureFontsLoaded(["Lato"], { doc: {} }); return true; } catch { return false; } })());
}

/* ═══ Contrast inks ══════════════════════════════════════════════════════ */
if (TH) {
  section("default theme emits nothing new");
  const def = { primaryColor: TH.DEFAULT_PRIMARY_COLOR, accentColor: TH.DEFAULT_ACCENT_COLOR, headingFont: "playfair", bodyFont: "dmSans", appearance: "dark" };
  check("buildRestaurantThemeVars(default) is empty", Object.keys(TH.buildRestaurantThemeVars(def)).length === 0, TH.buildRestaurantThemeVars(def));
  check("buildCustomerThemeVars(default) is empty", Object.keys(TH.buildCustomerThemeVars(def)).length === 0);
  check("buildInkVars(default gold) is empty", Object.keys(TH.buildInkVars(TH.DEFAULT_PRIMARY_COLOR)).length === 0);
  check("invalid primary → no ink vars", Object.keys(TH.buildInkVars("#12")).length === 0 && Object.keys(TH.buildInkVars(null)).length === 0);

  section("inks meet 4.5:1 text and 3:1 graphics on every surface");
  const palettes = ["#8b2042", "#a21d45", "#00897b", "#1e88e5", "#ffeb3b", "#808080", "#000000", "#0d0d0d", "#ffffff", "#f8c8dc", "#00ff00", "#ff00ff", "#d4a94e", "#7b1fa2", "#c62828", "#fff59d", "#263238", "#b0bec5"];
  const mix = (a, b, t) => { const A = CM ? CM.hexToRgb(a) : null, Bc = CM ? CM.hexToRgb(b) : null; return CM.rgbToHex(A.map((v, i) => v * t + Bc[i] * (1 - t))); };
  for (const p of palettes) {
    const v = TH.buildInkVars(p);
    const darkInk = v["--gold-ink-dark"] || p;
    const ring = v["--gold-ring-dark"] || p;
    const lightInk = v["--gold-ink-light"] || mix(p, TH.LIGHT_INK_ANCHOR, TH.LIGHT_INK_SHARE);
    const darkAll = [...TH.DARK_SURFACES, ...TH.DARK_SURFACES.map((s) => mix(p, s, 0.13))];
    const lightAll = [...TH.LIGHT_SURFACES, ...TH.LIGHT_SURFACES.map((s) => mix(p, s, 0.13))];
    const wd = TH.worstContrast(darkInk, darkAll), wr = TH.worstContrast(ring, TH.DARK_SURFACES), wl = TH.worstContrast(lightInk, lightAll);
    check(`${p}: dark ink ${wd.toFixed(2)} · ring ${wr.toFixed(2)} · light ink ${wl.toFixed(2)}`, wd >= 4.5 && wr >= 3 && wl >= 4.5, v);
  }

  section("raw colours are never changed");
  for (const p of ["#8b2042", "#ffffff", "#000000", "#00897b"]) {
    const vars = TH.buildRestaurantThemeVars({ primaryColor: p, accentColor: TH.DEFAULT_ACCENT_COLOR });
    check(`${p}: --gold stays the saved colour`, String(vars["--gold"]).toLowerCase() === p, vars["--gold"]);
  }
  const dr = TH.buildInkVars("#8b2042");
  check("dark red needs a dark-surface ink (raw is ~1.75:1)", !!dr["--gold-ink-dark"] && !!dr["--gold-ring-dark"], dr);
  check("ink vars only emitted when the plain ink fails", Object.keys(TH.buildInkVars("#ffeb3b")).every((k) => k !== "--gold-ink-dark"));
  check("light ink only for light-failing colours", !TH.buildInkVars("#8b2042")["--gold-ink-light"] && !!TH.buildInkVars("#ffffff")["--gold-ink-light"]);
  check("the result is deterministic", JSON.stringify(TH.buildInkVars("#a21d45")) === JSON.stringify(TH.buildInkVars("#A21D45")));
}

/* ═══ peekMenu reads without writing ═════════════════════════════════════ */
if (MD && typeof MD.peekMenu === "function") {
  section("peekMenu writes nothing");
  ls.m.clear(); ls.writes = 0;
  const empty = MD.peekMenu("qa-preview");
  check("empty storage → seed menu returned", Array.isArray(empty?.categories) && empty.categories.length > 0 && Array.isArray(empty?.items) && empty.items.length > 0, empty && Object.keys(empty));
  check("empty storage → zero writes", ls.writes === 0 && ls.length === 0, { writes: ls.writes, length: ls.length });
  const cats = [{ id: "c1", name: "Fictional", sortOrder: 1, isActive: true }];
  ls.m.set("pro_order_menu_categories:qa-preview", JSON.stringify(cats));
  ls.m.set("pro_order_menu_items:qa-preview", JSON.stringify([]));
  const before = JSON.stringify([...ls.m]);
  const stored = MD.peekMenu("qa-preview");
  check("stored menu is read", stored.categories.some((c) => c.id === "c1"), stored.categories);
  check("stored menu → zero writes, bytes unchanged", ls.writes === 0 && JSON.stringify([...ls.m]) === before);
  ls.m.set("pro_order_menu_categories:qa-preview", "{not json");
  const broken = MD.peekMenu("qa-preview");
  check("corrupt storage → seed, still zero writes", broken.categories.length > 0 && ls.writes === 0);
} else {
  section("peekMenu writes nothing");
  check("peekMenu exported", false);
}

console.log(`\nTheme & branding: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
