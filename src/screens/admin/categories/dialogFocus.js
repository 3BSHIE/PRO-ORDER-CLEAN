/**
 * dialogFocus — Phase 127.0, for the Categories dialogs only.
 *
 * The shared Modal (components/ui/Modal.jsx) manages Escape but not focus:
 * opening a dialog leaves keyboard focus on the button that opened it,
 * behind the overlay, and closing one drops focus to <body>. Changing that
 * for every dialog in the app is a global modal change this phase was told
 * not to make, so the Categories screen does it for its own dialogs:
 *
 *   • on open, focus moves into the newest dialog — to the element marked
 *     data-autofocus if there is one, otherwise to the dialog itself;
 *   • on close, focus returns to the control that opened it. When that
 *     element was replaced — the category moved into or out of the Special
 *     slot, so its card was rebuilt in the other place — focus goes to the
 *     control that took its place, found by its data-focus-key. When the
 *     category is gone altogether (it was just deleted), it goes to a
 *     fallback the caller names.
 */
import { useEffect, useRef } from "react";

/** The live element carrying the same data-focus-key as a removed one. */
function successorOf(el) {
  const key = el?.getAttribute?.("data-focus-key");
  if (!key) return null;
  return document.querySelector(`[data-focus-key="${CSS.escape(key)}"]`);
}

function topDialog() {
  const dialogs = document.querySelectorAll('.modal[role="dialog"]');
  return dialogs.length ? dialogs[dialogs.length - 1] : null;
}

/**
 * Moves focus into the newest dialog once `open` becomes true, and hands it
 * back when `open` becomes false.
 *
 * @param {boolean} open
 * @param {{fallback?: () => HTMLElement|null}} [options]
 */
export function useDialogFocus(open, { fallback } = {}) {
  const returnTo = useRef(null);
  const fallbackRef = useRef(fallback);
  fallbackRef.current = fallback;

  useEffect(() => {
    if (!open) return undefined;
    returnTo.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const frame = requestAnimationFrame(() => {
      const dialog = topDialog();
      if (!dialog || dialog.contains(document.activeElement)) return;
      const target = dialog.querySelector("[data-autofocus]") || dialog;
      if (target === dialog && !dialog.hasAttribute("tabindex")) dialog.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: target === dialog });
    });
    return () => {
      cancelAnimationFrame(frame);
      const back = returnTo.current;
      returnTo.current = null;
      requestAnimationFrame(() => {
        /* Another dialog of the family may have opened in the same render
           (the editor raising "Discard changes?"); it owns focus now. */
        if (topDialog()?.contains(document.activeElement)) return;
        const target = back && back.isConnected ? back : successorOf(back) || fallbackRef.current?.();
        if (target && typeof target.focus === "function") target.focus({ preventScroll: true });
      });
    };
  }, [open]);
}
