// Phase 130.0b — popover placement regression checks.
//
// Protects the pure geometry in src/lib/popoverPlacement.js that positions
// the image field's hosted-URL popover. The defect it guards against: in
// Restaurant Settings the popover's portal host is `.restaurant-theme`
// (display: contents, a 0×0 rect), the old clamp collapsed to that empty box
// and the popover was pinned at x = 8 over the Admin sidebar, flipped above
// its button. The module is loaded softly, so the baseline tree (where it
// does not exist) reports every check as a failure instead of a setup error.
//
//   node tests/regression/popover-placement.harness.mjs [--root <dir>]
// Exit code: 0 when every check passes, 1 when any fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const P = await import(pathToFileURL(path.join(repoRoot, "src/lib/popoverPlacement.js")).href).catch(() => null);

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
const rect = (left, top, right, bottom) => ({ left, top, right, bottom });

/* Geometry measured in the real Settings page at 1440×900 (Phase 130.0b
   baseline): content column 274–1415, sticky header bottom 169, save bar top
   841, sidebar 20–248; the logo's tools 293–435 at y 526–564, its URL button
   345–383; the popover's natural size 360×120. */
const VIEW = rect(0, 0, 1440, 900);
const HOST_CONTENTS = rect(0, 0, 0, 0);          // .restaurant-theme, display:contents
const SETTINGS = rect(274, 169, 1415, 841);
const LOGO_TOOLS = rect(293, 526, 435, 564);
const LOGO_URL = rect(345, 526, 383, 564);
const SIZE = { width: 360, height: 120 };
const SIDEBAR_RIGHT = 248;

if (!P) {
  section("module");
  check("src/lib/popoverPlacement.js exists and loads", false, "not found — baseline tree");
} else {
  const { intersectRects, hasArea, placePopover } = P;

  section("usable bounds");
  check("a display:contents host (0×0) has no area", !hasArea(HOST_CONTENTS));
  const b0 = intersectRects(VIEW, HOST_CONTENTS);
  check("a box-less host is ignored, not used as the clamp", JSON.stringify(b0) === JSON.stringify(VIEW), b0);
  const b1 = intersectRects(VIEW, HOST_CONTENTS, SETTINGS);
  check("viewport ∩ Settings area = the Settings area", JSON.stringify(b1) === JSON.stringify(SETTINGS), b1);
  check("no rects with area → null", intersectRects(null, HOST_CONTENTS) === null);
  const dialog = rect(34, 36, 1402, 864);
  check("a real dialog host still bounds it", JSON.stringify(intersectRects(VIEW, dialog)) === JSON.stringify(dialog));

  section("Settings logo URL (the reproduced defect)");
  const p = placePopover({ anchor: LOGO_TOOLS, trigger: LOGO_URL, size: SIZE, bounds: b1 });
  check("hangs from the logo's tools (x = tools left)", p.x === LOGO_TOOLS.left, p);
  check("never over the sidebar", p.x > SIDEBAR_RIGHT, p);
  check("opens below the button when there is room", p.side === "bottom" && p.y === LOGO_URL.bottom + 8, p);
  check("stays inside the Settings area", p.x >= b1.left + 8 && p.x + p.width <= b1.right - 8 && p.y + SIZE.height <= b1.bottom - 8, p);
  check("no max height needed", p.maxHeight === null);
  check("the anchor is in view", p.anchorOut === false);

  section("Menu Cover tools at the end of the wide preview");
  const coverTools = rect(1255, 526, 1397, 564);
  const coverUrl = rect(1307, 526, 1345, 564);
  const c = placePopover({ anchor: coverTools, trigger: coverUrl, size: SIZE, bounds: b1 });
  check("would overflow at start alignment → aligned by its end edge", c.align === "end", c);
  check("its end edge meets the tools' end edge", c.x + c.width === coverTools.right, c);
  check("inside the content column", c.x >= b1.left + 8 && c.x + c.width <= b1.right - 8, c);

  section("preferred end alignment (Settings cover tools at the preview's end)");
  const cvTools = rect(691, 552, 821, 590);
  const cvUrl = rect(737, 552, 775, 590);
  const pe = placePopover({ anchor: cvTools, trigger: cvUrl, size: SIZE, bounds: b1, prefer: "end" });
  check("end edge meets the cover tools' end edge", pe.align === "end" && pe.x + pe.width === cvTools.right, pe);
  check("so it stays over the Identity column (left of the 845 divider)", pe.x + pe.width <= 845, pe);
  const pe2 = placePopover({ anchor: rect(293, 552, 423, 590), trigger: rect(339, 552, 377, 590), size: SIZE, bounds: b1, prefer: "end" });
  check("no room at the end edge → falls back to the start edge", pe2.align === "start" && pe2.x === 293, pe2);
  const peR = placePopover({ anchor: rect(619, 552, 749, 590), trigger: rect(665, 552, 703, 590), size: SIZE, bounds: b1, prefer: "end", rtl: true });
  check("RTL preferred end = the LEFT edge of the tools", peR.align === "end" && peR.x === 619, peR);

  section("Arabic (RTL)");
  const rtlTools = rect(1240, 526, 1382, 564);
  const rtlUrl = rect(1292, 526, 1330, 564);
  const r = placePopover({ anchor: rtlTools, trigger: rtlUrl, size: SIZE, bounds: b1, rtl: true });
  check("start alignment is the RIGHT edge", r.align === "start" && r.x + r.width === rtlTools.right, r);
  const rtlCover = rect(300, 526, 442, 564);
  const r2 = placePopover({ anchor: rtlCover, trigger: rect(352, 526, 390, 564), size: SIZE, bounds: b1, rtl: true });
  check("near the left end it aligns by its left (end) edge", r2.align === "end" && r2.x === rtlCover.left, r2);
  check("never past the content column's left edge", r2.x >= b1.left + 8, r2);

  section("vertical room");
  const low = placePopover({ anchor: rect(293, 760, 435, 798), trigger: rect(345, 760, 383, 798), size: SIZE, bounds: b1 });
  check("too close to the save bar → flips above", low.side === "top" && low.y === 760 - 8 - SIZE.height, low);
  const shortB = rect(274, 106, 1415, 330);
  const s = placePopover({ anchor: rect(293, 180, 435, 218), trigger: rect(345, 180, 383, 218), size: SIZE, bounds: shortB });
  check("fits neither side → the roomier side with a max height", s.side === "bottom" && s.maxHeight === Math.floor(330 - 8 - (218 + 8)), s);
  check("…and that height ends inside the area", s.y + s.maxHeight <= shortB.bottom - 8, s);

  section("narrow screens");
  const phone = rect(20, 106, 370, 784);
  const n = placePopover({ anchor: rect(20, 400, 140, 438), trigger: rect(61, 400, 99, 438), size: SIZE, bounds: phone });
  check("width shrinks to the usable width", n.width === 350 - 16, n);
  check("and starts at the safe margin", n.x === 28, n);
  const tiny = placePopover({ anchor: rect(20, 400, 140, 438), trigger: rect(61, 400, 99, 438), size: SIZE, bounds: rect(16, 106, 304, 520) });
  check("320px: still inside both edges", tiny.x >= 24 && tiny.x + tiny.width <= 296, tiny);

  section("anchor leaving the usable area");
  const under = placePopover({ anchor: rect(293, 120, 435, 158), trigger: rect(345, 120, 383, 158), size: SIZE, bounds: b1 });
  check("trigger scrolled under the sticky header → anchorOut", under.anchorOut === true, under);
  const below = placePopover({ anchor: rect(293, 850, 435, 888), trigger: rect(345, 850, 383, 888), size: SIZE, bounds: b1 });
  check("trigger behind the save bar → anchorOut", below.anchorOut === true, below);

  section("Product editor dialog (unchanged behaviour)");
  const dlg = intersectRects(VIEW, rect(34, 36, 1402, 864));
  const e = placePopover({ anchor: rect(962, 272, 1102, 310), trigger: rect(1013, 272, 1051, 310), size: { width: 360, height: 96 }, bounds: dlg });
  check("same as the 130.0a baseline: x = tools left, below", e.x === 962 && e.side === "bottom" && e.y === 318, e);
}

console.log(`\nPopover placement: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) console.log("FAILED:\n  " + failures.join("\n  "));
process.exitCode = fail ? 1 : 0;
