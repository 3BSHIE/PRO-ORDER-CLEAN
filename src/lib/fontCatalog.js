/* Phase 130.1 — per-family webfont metadata.
 *
 * Every family a font preset (src/lib/theme.js) can ask for, with the static
 * weights Google Fonts actually serves for it. Verified against the live
 * css2 API on 2026-12-24 (HTTP 200, one @font-face per listed weight) and
 * against the family's directory in github.com/google/fonts — every entry is
 * under ofl/ (SIL Open Font License 1.1). See
 * design-audit/PHASE_130_1_EVIDENCE/ for the recorded responses.
 *
 * Why per family: the css2 endpoint answers a request for a weight a family
 * does not have with HTTP 400 for the WHOLE request, so a single fixed
 * "wght@400;500;600;700" broke every batch that contained a single-weight
 * display face (Abril Fatface, Bebas Neue, Lalezar…). Asking each family for
 * exactly what it has is what lets families share a request safely.
 */

export const FONT_FAMILY_WEIGHTS = Object.freeze({
  /* Latin — heading */
  "Playfair Display": [400, 500, 600, 700],
  "DM Serif Display": [400],
  "Lora": [400, 500, 600, 700],
  "Outfit": [400, 500, 600, 700],
  "Cormorant Garamond": [400, 500, 600, 700],
  "Libre Baskerville": [400, 700],
  "EB Garamond": [400, 500, 600, 700],
  "Merriweather": [400, 700],
  "Fraunces": [400, 500, 600, 700],
  "Abril Fatface": [400],
  "Yeseva One": [400],
  "Prata": [400],
  "Marcellus": [400],
  "Cinzel": [400, 500, 600, 700],
  "Bodoni Moda": [400, 500, 600, 700],
  "Montserrat": [400, 500, 600, 700],
  "Poppins": [400, 500, 600, 700],
  "Raleway": [400, 500, 600, 700],
  "Josefin Sans": [400, 500, 600, 700],
  "Bebas Neue": [400],
  "Oswald": [400, 500, 600, 700],
  /* Latin — body */
  "DM Sans": [400, 500, 600, 700],
  "Inter": [400, 500, 600, 700],
  "Manrope": [400, 500, 600, 700],
  "Plus Jakarta Sans": [400, 500, 600, 700],
  "Lato": [400, 700],
  "Open Sans": [400, 500, 600, 700],
  "Nunito": [400, 500, 600, 700],
  "Work Sans": [400, 500, 600, 700],
  "Karla": [400, 500, 600, 700],
  "Source Sans 3": [400, 500, 600, 700],
  "IBM Plex Sans": [400, 500, 600, 700],
  "Rubik": [400, 500, 600, 700],
  "Figtree": [400, 500, 600, 700],
  "Public Sans": [400, 500, 600, 700],
  "Mulish": [400, 500, 600, 700],
  "Libre Franklin": [400, 500, 600, 700],
  "Lexend": [400, 500, 600, 700],
  "Sora": [400, 500, 600, 700],
  "Noto Sans": [400, 500, 600, 700],
  "Source Serif 4": [400, 500, 600, 700],
  "Literata": [400, 500, 600, 700],
  /* Arabic companions */
  "Noto Naskh Arabic": [400, 500, 600, 700],
  "Noto Sans Arabic": [400, 500, 600, 700],
  "Cairo": [400, 500, 600, 700],
  "Amiri": [400, 700],
  "Tajawal": [400, 500, 700],
  "Almarai": [400, 700],
  "Reem Kufi": [400, 500, 600, 700],
  "Lalezar": [400],
  "El Messiri": [400, 500, 600, 700],
  "Changa": [400, 500, 600, 700],
  "IBM Plex Sans Arabic": [400, 500, 600, 700],
  "Readex Pro": [400, 500, 600, 700],
  "Markazi Text": [400, 500, 600, 700],
  "Alexandria": [400, 500, 600, 700],
  "Aref Ruqaa": [400, 700],
  "Noto Kufi Arabic": [400, 500, 600, 700],
  "Baloo Bhaijaan 2": [400, 500, 600, 700],
});

const own = (obj, key) => typeof key === "string" && Object.prototype.hasOwnProperty.call(obj, key);

export function isKnownFamily(family) {
  return own(FONT_FAMILY_WEIGHTS, family);
}

/** The weights a family serves, or [] for anything not in the catalogue. */
export function familyWeights(family) {
  return own(FONT_FAMILY_WEIGHTS, family) ? FONT_FAMILY_WEIGHTS[family] : [];
}

/* The css2 "family=" value for one family and a set of weights. A family
   with a single 400 weight is requested with no axis at all, which is the
   form the API documents for static single-style families. */
export function familyParam(family, weights) {
  const name = family.replace(/ /g, "+");
  const list = [...new Set(weights)].sort((a, b) => a - b);
  if (list.length === 0 || (list.length === 1 && list[0] === 400 && familyWeights(family).length === 1)) {
    return name;
  }
  return `${name}:wght@${list.join(";")}`;
}

export const FONT_BATCH_SIZE = 4;

/**
 * Pure request planner. Given wanted families (and optionally the weights
 * wanted from each), returns the css2 URLs to request — never a family the
 * catalogue does not know, never a weight a family does not have, and never
 * more than FONT_BATCH_SIZE families per URL.
 *
 * @param {Array<string|{family:string, weights?:number[]}>} wanted
 * @returns {{urls:string[], batches:Array<Array<{family:string, weights:number[]}>>, skipped:string[]}}
 */
export function planFontRequests(wanted, { batchSize = FONT_BATCH_SIZE } = {}) {
  const merged = new Map();
  const skipped = [];
  for (const item of Array.isArray(wanted) ? wanted : []) {
    const family = typeof item === "string" ? item : item?.family;
    if (!isKnownFamily(family)) { if (family) skipped.push(String(family)); continue; }
    const available = familyWeights(family);
    const asked = typeof item === "object" && Array.isArray(item.weights) ? item.weights : available;
    const ok = asked.filter((w) => available.includes(w));
    const use = ok.length ? ok : [available[0]];
    const prev = merged.get(family) || [];
    merged.set(family, [...new Set([...prev, ...use])].sort((a, b) => a - b));
  }
  const entries = [...merged].map(([family, weights]) => ({ family, weights }));
  const batches = [];
  for (let i = 0; i < entries.length; i += batchSize) batches.push(entries.slice(i, i + batchSize));
  const urls = batches.map((batch) => fontRequestUrl(batch));
  return { urls, batches, skipped };
}

export function fontRequestUrl(batch) {
  return (
    "https://fonts.googleapis.com/css2?" +
    batch.map(({ family, weights }) => `family=${familyParam(family, weights)}`).join("&") +
    "&display=swap"
  );
}
