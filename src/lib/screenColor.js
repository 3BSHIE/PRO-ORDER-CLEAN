/**
 * screenColor — Phase 130.1c.
 *
 * Screen colour sampling ("eyedropper") for the Branding colour picker,
 * through the browser's own EyeDropper API only. The old native
 * <input type="color"> offered this through the platform picker; the custom
 * picker that replaced it (Phase 130.1) lost it, and this brings it back
 * without giving up the custom design.
 *
 * Boundaries, on purpose:
 *   · feature-detected — no EyeDropper, no sampling, and the picker says so;
 *   · started only from the owner's own click (the API itself refuses
 *     anything else);
 *   · nothing but the browser's picker: no camera, no screen capture, no
 *     clipboard, no network, nothing stored. The browser returns one sRGB
 *     colour and that is all this module ever sees.
 *
 * The result goes through normalizeHexText, the same check every other colour
 * entry passes, so a sample is an ordinary valid "#rrggbb" or nothing.
 */
import { normalizeHexText } from "./colorModel.js";

/** The EyeDropper constructor of `win`, or null when it is not available. */
function eyeDropperOf(win) {
  try {
    const ctor = win?.EyeDropper;
    if (typeof ctor !== "function") return null;
    /* The API exists only in secure contexts; a page served elsewhere may
       expose the name without being allowed to use it. */
    if (win.isSecureContext === false) return null;
    return ctor;
  } catch {
    return null;
  }
}

export function screenColorSupported(win = typeof window === "undefined" ? undefined : window) {
  return eyeDropperOf(win) !== null;
}

/**
 * Opens the browser's eyedropper.
 *
 * → { status: "picked", hex }      a valid, normalised "#rrggbb"
 * → { status: "canceled" }         Escape, or the signal was aborted
 * → { status: "unsupported" }      no EyeDropper in this browser/context
 * → { status: "failed" }           anything else (refused, invalid result)
 *
 * Never throws, so a caller cannot forget a rejection path.
 */
export async function sampleScreenColor({ signal, win = typeof window === "undefined" ? undefined : window } = {}) {
  const EyeDropperCtor = eyeDropperOf(win);
  if (!EyeDropperCtor) return { status: "unsupported" };
  if (signal?.aborted) return { status: "canceled" };
  try {
    const result = await new EyeDropperCtor().open(signal ? { signal } : undefined);
    if (signal?.aborted) return { status: "canceled" };
    const hex = normalizeHexText(result?.sRGBHex ?? "");
    return hex ? { status: "picked", hex } : { status: "failed" };
  } catch (error) {
    if (error?.name === "AbortError" || signal?.aborted) return { status: "canceled" };
    return { status: "failed" };
  }
}
