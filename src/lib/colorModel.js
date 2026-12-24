/* Phase 130.1 — the colour model behind the Branding colour picker.
 *
 * Pure functions only: no DOM, no React, no storage. The picker, the Settings
 * screen and the regression harness all go through these, so "what does this
 * input mean" has one answer everywhere.
 *
 * Rules:
 *   · No alpha channel. Ever. A restaurant colour is an opaque sRGB value.
 *   · Parsing never guesses. A value that is invalid or incomplete returns
 *     null and the caller keeps its last valid colour; nothing here rounds a
 *     bad entry into a "nearby" good one.
 *   · Round trips are lossless at 8-bit precision: hex → rgb → hex is exact,
 *     and hex → hsv/hsl → hex lands back on the same hex.
 */

const HEX_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** True for 3- or 6-digit hex, with or without the leading #. */
export function isHexText(text) {
  return HEX_RE.test(String(text ?? "").trim());
}

/** Canonical form: "#rrggbb", lowercase. Null for anything that is not hex. */
export function normalizeHexText(text) {
  const m = String(text ?? "").trim().match(HEX_RE);
  if (!m) return null;
  let v = m[1].toLowerCase();
  if (v.length === 3) v = v.split("").map((c) => c + c).join("");
  return `#${v}`;
}

export function hexToRgb(hex) {
  const n = normalizeHexText(hex);
  if (!n) return null;
  return [
    parseInt(n.slice(1, 3), 16),
    parseInt(n.slice(3, 5), 16),
    parseInt(n.slice(5, 7), 16),
  ];
}

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function rgbToHex([r, g, b]) {
  return (
    "#" +
    [r, g, b]
      .map((c) => clamp(Math.round(c), 0, 255).toString(16).padStart(2, "0"))
      .join("")
  );
}

/** HSV with h in [0,360), s and v in [0,100]. */
export function rgbToHsv([r, g, b]) {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
  const d = max - min;
  let h = 0;
  if (d !== 0) {
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s = max === 0 ? 0 : d / max;
  return [h, s * 100, max * 100];
}

export function hsvToRgb([h, s, v]) {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100, vv = clamp(v, 0, 100) / 100;
  const c = vv * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = vv - c;
  let rgb;
  if (hh < 60) rgb = [c, x, 0];
  else if (hh < 120) rgb = [x, c, 0];
  else if (hh < 180) rgb = [0, c, x];
  else if (hh < 240) rgb = [0, x, c];
  else if (hh < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map((ch) => Math.round((ch + m) * 255));
}

/** HSL with h in [0,360), s and l in [0,100]. */
export function rgbToHsl([r, g, b]) {
  const rr = r / 255, gg = g / 255, bb = b / 255;
  const max = Math.max(rr, gg, bb), min = Math.min(rr, gg, bb);
  const l = (max + min) / 2;
  const d = max - min;
  let h = 0, s = 0;
  if (d !== 0) {
    s = d / (1 - Math.abs(2 * l - 1));
    if (max === rr) h = ((gg - bb) / d) % 6;
    else if (max === gg) h = (bb - rr) / d + 2;
    else h = (rr - gg) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return [h, s * 100, l * 100];
}

export function hslToRgb([h, s, l]) {
  const hh = ((h % 360) + 360) % 360;
  const ss = clamp(s, 0, 100) / 100, ll = clamp(l, 0, 100) / 100;
  const c = (1 - Math.abs(2 * ll - 1)) * ss;
  const x = c * (1 - Math.abs(((hh / 60) % 2) - 1));
  const m = ll - c / 2;
  let rgb;
  if (hh < 60) rgb = [c, x, 0];
  else if (hh < 120) rgb = [x, c, 0];
  else if (hh < 180) rgb = [0, c, x];
  else if (hh < 240) rgb = [0, x, c];
  else if (hh < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map((ch) => Math.round((ch + m) * 255));
}

export const hexToHsv = (hex) => { const rgb = hexToRgb(hex); return rgb ? rgbToHsv(rgb) : null; };
export const hsvToHex = (hsv) => rgbToHex(hsvToRgb(hsv));
export const hexToHsl = (hex) => { const rgb = hexToRgb(hex); return rgb ? rgbToHsl(rgb) : null; };
export const hslToHex = (hsl) => rgbToHex(hslToRgb(hsl));

/* ── Numeric entry ────────────────────────────────────────────────────────
   One integer per field, typed by a person. Accepted only when every field is
   a whole number inside its range; "", "12.5", "-1", "256" and "1e2" are all
   refused rather than coerced. */
const INT_RE = /^\d{1,3}$/;

export const FORMAT_RANGES = {
  rgb: [255, 255, 255],
  hsl: [360, 100, 100],
};

/**
 * @param {"rgb"|"hsl"} format
 * @param {string[]} values three raw strings as typed
 * @returns {{hex:string|null, invalid:boolean[]}} hex is null unless all
 *   three are valid; invalid flags which fields are wrong (empty included).
 */
export function parseChannels(format, values) {
  const ranges = FORMAT_RANGES[format];
  if (!ranges || !Array.isArray(values) || values.length !== 3) {
    return { hex: null, invalid: [true, true, true] };
  }
  const nums = values.map((raw) => {
    const t = String(raw ?? "").trim();
    return INT_RE.test(t) ? Number(t) : NaN;
  });
  /* Hue 360 is the same angle as 0 and is accepted as such; nothing above. */
  const invalid = nums.map((n, i) => !Number.isFinite(n) || n < 0 || n > ranges[i]);
  if (invalid.some(Boolean)) return { hex: null, invalid };
  const hex = format === "rgb" ? rgbToHex(nums) : hslToHex(nums);
  return { hex, invalid };
}

/** The three integer strings a valid hex shows in a format. */
export function channelsFor(format, hex) {
  const rgb = hexToRgb(hex);
  if (!rgb) return ["", "", ""];
  if (format === "rgb") return rgb.map(String);
  return rgbToHsl(rgb).map((v) => String(Math.round(v)));
}

/**
 * HSL as shown can round to a different hex than the one held (e.g. a hex
 * whose exact lightness is 45.6%). The picker therefore never re-derives the
 * colour from the fields it displayed — only from fields the person edited.
 * This reports whether showing a format would be lossless, for the harness.
 */
export function channelsRoundTrip(format, hex) {
  const { hex: back } = parseChannels(format, channelsFor(format, hex));
  return back === normalizeHexText(hex);
}
