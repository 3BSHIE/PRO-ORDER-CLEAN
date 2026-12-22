/**
 * standPrintReadiness — Phase 129.1. Make the printed table stand complete
 * before the browser's print dialog snapshots it.
 *
 * The stand sheet lives off-screen inside the Table Access dialog. Its images
 * (the restaurant logo, the PRO·ORDER attribution icon) and web fonts may not
 * be loaded or decoded at the instant window.print() runs; when they are not,
 * the print engine paints a broken-image glyph and the image's alt text onto
 * the card — exactly the "PRO·ORDER icon" text the owner saw in the footer.
 *
 * This waits, boundedly, for:
 *   · one rendered frame (rAF, with a timer fallback for throttled tabs),
 *   · every image in the sheet to load or fail, then decode,
 *   · document.fonts.ready.
 * It never waits longer than `timeoutMs` in total. Afterwards, any image that
 * still has no pixels is marked data-print-failed="true"; the stand CSS hides
 * a marked image, so the card prints its text-only form (name without logo,
 * "Powered by PRO·ORDER" without the icon) instead of a broken one.
 *
 * Modelled on usePrintReceipt's readiness step (same 3 s budget and 250 ms
 * frame fallback) but kept separate: the receipt transport is not touched.
 */

export const STAND_READY_TIMEOUT_MS = 3000;
const FRAME_FALLBACK_MS = 250;

function nextFrame() {
  return new Promise((resolve) => {
    let done = false;
    const finish = () => { if (!done) { done = true; resolve(); } };
    try { requestAnimationFrame(() => finish()); } catch { /* no rAF */ }
    setTimeout(finish, FRAME_FALLBACK_MS);
  });
}

function hasPixels(img) {
  return img.complete && img.naturalWidth > 0;
}

function imageSettled(img) {
  const loaded = img.complete
    ? Promise.resolve()
    : new Promise((resolve) => {
        img.addEventListener("load", resolve, { once: true });
        img.addEventListener("error", resolve, { once: true });
      });
  /* decode() rejects for a broken image; that is a settled outcome here. */
  return loaded.then(() => (hasPixels(img) && img.decode ? img.decode().catch(() => {}) : undefined));
}

function withTimeout(promise, ms) {
  let timedOut = false;
  return Promise.race([
    promise.then(() => timedOut),
    new Promise((resolve) => setTimeout(() => { timedOut = true; resolve(true); }, ms)),
  ]);
}

/**
 * @param {Element|null} root — the .qr-stand-sheet element
 * @param {{timeoutMs?: number}} [options]
 * @returns {Promise<{images:number, failed:number, timedOut:boolean}>}
 *   Never rejects: a failure here must not stop the Admin from printing.
 */
export async function prepareStandForPrint(root, { timeoutMs = STAND_READY_TIMEOUT_MS } = {}) {
  if (!root) return { images: 0, failed: 0, timedOut: false };
  const images = Array.from(root.querySelectorAll("img"));
  /* A previous attempt's mark is re-evaluated: the image may have loaded since. */
  for (const img of images) delete img.dataset.printFailed;

  let timedOut = false;
  try {
    const fonts = typeof document !== "undefined" && document.fonts?.ready
      ? document.fonts.ready.catch(() => {})
      : Promise.resolve();
    timedOut = await withTimeout(
      nextFrame().then(() => Promise.all([...images.map(imageSettled), fonts])),
      timeoutMs
    );
  } catch {
    /* Fall through: whatever has no pixels is marked below. */
  }

  let failed = 0;
  for (const img of images) {
    if (!hasPixels(img)) { img.dataset.printFailed = "true"; failed++; }
  }
  return { images: images.length, failed, timedOut };
}
