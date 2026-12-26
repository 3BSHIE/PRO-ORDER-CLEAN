/**
 * colorHistory — Phase 130.1b.
 *
 * Undo / redo for ONE Branding colour inside its picker. Pure: the picker
 * keeps the history object and asks these functions what the next one is.
 *
 * What counts as one step is decided by the caller, not here: a whole drag
 * across the plane or the hue strip, one press (or hold) of an arrow key, or
 * one visit to a text field is ONE edit, however many intermediate colours
 * it passed through — recordEdit is called once, with the colour from before
 * the edit began and the colour it ended on.
 *
 * Only the draft colour moves. Nothing here saves, and an undo never reaches
 * any other field.
 *
 * Phase 130.1c — lifecycle. A history belongs to ONE editing baseline. The
 * Settings screen hands each colour a generation number and starts a fresh,
 * empty history whenever that baseline changes: a successful Save that
 * committed the settings store, Discard, Reset to Default (a deliberate new
 * draft boundary, although it does not persist), and a clean refresh that
 * adopted a different committed colour from elsewhere. A Save that did not
 * commit the settings store (refused, failed, or one that only touched the
 * alerts) keeps the history, because the pending colour edits are still the
 * owner's unsaved work. An edit that was still open when its generation
 * ended is dropped, never recorded into the new history.
 */
export const COLOR_HISTORY_LIMIT = 50;

const norm = (hex) => (typeof hex === "string" ? hex.toLowerCase() : null);

export function createColorHistory() {
  return { past: [], future: [] };
}

/** One finished edit. A no-op edit (same colour) records nothing. */
export function recordEdit(history, before, after, limit = COLOR_HISTORY_LIMIT) {
  const b = norm(before);
  const a = norm(after);
  if (!b || !a || a === b) return history;
  return { past: [...history.past, b].slice(-limit), future: [] };
}

/** → { history, color } or null when there is nothing to undo. */
export function undoColor(history, current) {
  if (history.past.length === 0) return null;
  const color = history.past[history.past.length - 1];
  return {
    color,
    history: { past: history.past.slice(0, -1), future: [norm(current), ...history.future] },
  };
}

/** → { history, color } or null when there is nothing to redo. */
export function redoColor(history, current) {
  if (history.future.length === 0) return null;
  const [color, ...rest] = history.future;
  return {
    color,
    history: { past: [...history.past, norm(current)], future: rest },
  };
}

/** True when the key event belongs to a text-editing element (a text-like
    <input>, a <textarea>, anything contentEditable) or to an IME
    composition. Those keep the browser's own text undo/redo and caret
    handling, even while this colour has history steps (Phase 130.1c). */
const NON_TEXT_INPUTS = new Set(["button", "checkbox", "color", "file", "hidden", "image", "radio", "range", "reset", "submit"]);
export function isTextEntryEvent(e) {
  if (e?.isComposing || e?.nativeEvent?.isComposing || e?.keyCode === 229) return true;
  const el = e?.target;
  if (!el || typeof el !== "object") return false;
  if (el.isContentEditable) return true;
  const tag = (el.tagName || "").toLowerCase();
  if (tag === "textarea") return true;
  if (tag === "input") return !NON_TEXT_INPUTS.has((el.type || "text").toLowerCase());
  return false;
}

/** Ctrl+Z / ⌘Z → "undo"; Ctrl+Shift+Z / ⌘⇧Z / Ctrl+Y → "redo"; else null.
    The physical key (e.code) is checked too, so it works on an Arabic
    keyboard layout, where the Z key does not produce "z". */
export function historyKey(e) {
  if (!(e.ctrlKey || e.metaKey) || e.altKey) return null;
  const key = (e.key || "").toLowerCase();
  if (key === "z" || e.code === "KeyZ") return e.shiftKey ? "redo" : "undo";
  if ((key === "y" || e.code === "KeyY") && !e.shiftKey) return "redo";
  return null;
}
