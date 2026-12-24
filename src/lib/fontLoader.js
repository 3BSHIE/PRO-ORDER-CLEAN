import { familyWeights, isKnownFamily, planFontRequests, fontRequestUrl } from "./fontCatalog.js";

/**
 * fontLoader — Phase 116.0. Webfonts fetched when a restaurant actually
 * needs them, instead of all of them for everybody.
 *
 * ── WHY THIS EXISTS ──────────────────────────────────────────────────────
 * Until this phase every font lived in one @import at the top of
 * global.css, which was fine while there were four families. Phase 116.0
 * takes the presets to ten, and an @import of ten families would mean every
 * guest of every restaurant downloading nine faces to look at one. §10 rules
 * that out, and it would be the wrong trade anyway: these are phone menus.
 *
 * So the original four stay in the stylesheet — they are the app's own
 * typography, needed on the very first paint of every surface including
 * Admin and Kitchen, and loading them any later would only add a flash —
 * and everything ADDED here is fetched on demand. A restaurant on the
 * default pairing therefore downloads exactly what it downloaded before
 * this phase: nothing new.
 *
 * ── WHY LINK AND NOT @import ─────────────────────────────────────────────
 * An injected <link rel="stylesheet"> does not block rendering the way a
 * nested @import does, and Google Fonts serves these with display=swap, so
 * text paints immediately in the fallback and reflows once when the face
 * arrives. The alternative — waiting on the font — is a blank menu on a slow
 * connection, which is worse than a moment of the wrong serif.
 *
 * ── FAILURE IS NOT A FAILURE ─────────────────────────────────────────────
 * If the request never completes the stack simply falls through to the next
 * entry, which is why every stack in theme.js ends in real device fonts.
 * Nothing here throws, nothing retries, and no menu waits on it.
 */

/* Families already in global.css's @import. Asking for one of these is a
   no-op: the stylesheet has them before this module ever runs. Playfair's
   @import carries 500–700 only, which is every weight the app sets it in. */
const PRELOADED = new Set([
  "Playfair Display",
  "DM Sans",
  "DM Serif Display",
  "Inter",
]);

/* ── Phase 130.1 — per family, per weight, per document ──────────────────
   The weights now come from fontCatalog.js, one list per family, because the
   css2 API refuses a whole request when any family in it is asked for a
   weight it does not have. Requests are deduplicated per DOCUMENT (the guest
   menu preview renders inside its own iframe, with its own font set) and per
   family+weight, so the font picker can ask for one sample weight of a
   family now and the full set later without a duplicate download.

   Batches stay small (FONT_BATCH_SIZE). If a batch still fails — offline, a
   blocked host — each family in it is retried once on its own, so one bad
   family can never take its neighbours down with it, and after that the
   stack simply falls through to its device fonts until the next request. */
const requestedByDoc = new WeakMap();

function requestedFor(doc) {
  let map = requestedByDoc.get(doc);
  if (!map) { map = new Map(); requestedByDoc.set(doc, map); }
  return map;
}

function appendLink(doc, batch, { retry }) {
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = fontRequestUrl(batch);
  /* So a failed fetch is visibly a font problem in the network panel and
     nothing else, and so a future audit can find these. */
  link.dataset.proOrderFonts = batch.map((b) => b.family).join(",");
  link.addEventListener("error", () => {
    link.remove();
    if (retry && batch.length > 1) {
      for (const one of batch) appendLink(doc, [one], { retry: false });
      return;
    }
    /* The last attempt failed: the stack is already falling through to its
       device fonts. Forget the request, so the next time this pairing is
       asked for (the network back, the picker reopened) it is tried again. */
    const done = requestedFor(doc);
    for (const { family, weights } of batch) {
      const have = done.get(family);
      if (!have) continue;
      for (const w of weights) have.delete(w);
      if (have.size === 0) done.delete(family);
    }
  }, { once: true });
  doc.head.appendChild(link);
}

/**
 * Ask for webfont families, optionally at specific weights.
 *
 * @param {Array<string|{family:string, weights?:number[]}>} families
 * @param {{doc?:Document}} [options] defaults to the app's own document
 */
export function ensureFontsLoaded(families, { doc } = {}) {
  const target = doc || (typeof document === "undefined" ? null : document);
  if (!target || !target.head) return;
  const done = requestedFor(target);

  const wanted = [];
  for (const item of Array.isArray(families) ? families : []) {
    const family = typeof item === "string" ? item : item?.family;
    if (typeof family !== "string" || family.trim() === "" || !isKnownFamily(family)) continue;
    /* The base stylesheet's families are already in every document that
       copies it (the app, and the preview iframe, which clones its styles). */
    if (PRELOADED.has(family)) continue;
    const weights = typeof item === "object" && Array.isArray(item.weights) ? item.weights : familyWeights(family);
    const have = done.get(family) || new Set();
    const missing = weights.filter((w) => familyWeights(family).includes(w) && !have.has(w));
    if (missing.length === 0) continue;
    wanted.push({ family, weights: missing });
  }
  if (wanted.length === 0) return;

  const { batches } = planFontRequests(wanted);
  for (const batch of batches) {
    for (const { family, weights } of batch) {
      const have = done.get(family) || new Set();
      for (const w of weights) have.add(w);
      done.set(family, have);
    }
    try {
      appendLink(target, batch, { retry: true });
    } catch {
      /* A font that cannot be requested is a font the stack falls through —
         never a reason to interrupt anything. The families stay marked as
         requested so a render loop cannot retry this every frame. */
    }
  }
}

/** Test/QA aid: which family weights a document has asked for. */
export function requestedFontWeights(doc) {
  const map = requestedByDoc.get(doc || document);
  const out = {};
  if (map) for (const [family, set] of map) out[family] = [...set].sort((a, b) => a - b);
  return out;
}
