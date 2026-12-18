import { useEffect, useRef } from "react";
import { X } from "lucide-react";
import { useLanguage } from "../../i18n/useLanguage.js";

/* Modal shell — bottom sheet on mobile, centered dialog ≥640px.
   Real flows (item customization, payment choice…) will reuse this. */
/* Phase 93.3 — `className` lands on the dialog box so one modal can opt
   into its own width without moving every other Admin dialog. Optional and
   additive: omitted, the shell renders exactly as before. */
/* Phase 108.0 — `stickyHead` is an OPTIONAL region rendered with the title
   and the X inside one sticky block, for a dialog whose body is long enough
   that losing its header hurts (the Product Editor).

   The wrapper is rendered ONLY when something is passed, so every other
   modal in the app keeps byte-identical DOM and the shell renders exactly as
   before when the prop is omitted. */
/* Phase 126.1 — `aside` is a second OPTIONAL region, for a dialog that wants
   two side-by-side panes rather than one column: the content passed here
   becomes a sibling of the body and the footer, inside a wrapper the CSS can
   lay out as a row (the Product Editor's preview rail) or leave stacked (the
   same dialog on a phone).

   Same contract as stickyHead and for the same reason: pass nothing and the
   body and footer render exactly where they always did, as direct children,
   so every other modal in the app keeps byte-identical DOM. The two props
   are independent; the Product Editor now uses `aside` alone. */
/* Phase 126.1i — `layered` is OPTIONAL, for a family of dialogs that open on
   top of one another (the Product Editor, and the label manager, discard,
   delete and refusal dialogs it raises). Every Modal listens for Escape on
   window, so one press used to reach every open layer at once: the editor
   closed together with the label manager open on top of it, or, with
   unsaved edits, raised "Discard changes?" over a manager that stayed open.

   A layered Modal joins the stack below when it opens and leaves when it
   closes. On Escape only the most recently opened layer still in the stack
   answers; the layers under it ignore that press. A held key's auto-repeats
   are ignored too, so holding Escape closes one layer, never a run of them.
   The X and the backdrop are untouched: each only ever reaches its own
   dialog.

   Left out, the Modal behaves exactly as before — it listens, answers every
   Escape and never consults the stack — so a screen that does not opt in
   keeps its current behaviour. */
const escapeLayers = [];

export default function Modal({ open, onClose, title, children, footer, className = "", stickyHead = null, aside = null, layered = false }) {
  /* The X's accessible name follows the interface language, like every other
     close control in the app (common.close). Called before the early return
     below so the hook order never changes between open and closed. */
  const { t } = useLanguage();

  useEffect(() => {
    if (!open || layered) return;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose, layered]);

  /* The layer's place in the stack is fixed when it opens. Its onClose is
     read through a ref, so a parent re-rendering with a new inline handler
     does not move it to the top of the stack — or drop its listener in the
     middle of the very keypress that caused the re-render. */
  const onCloseRef = useRef(onClose);
  useEffect(() => { onCloseRef.current = onClose; }, [onClose]);

  useEffect(() => {
    if (!open || !layered) return;
    const layer = {};
    escapeLayers.push(layer);
    const onKey = (e) => {
      if (e.key !== "Escape" || e.repeat) return;
      if (escapeLayers[escapeLayers.length - 1] !== layer) return;
      onCloseRef.current?.();
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      const at = escapeLayers.indexOf(layer);
      if (at !== -1) escapeLayers.splice(at, 1);
    };
  }, [open, layered]);

  if (!open) return null;

  /* Extracted so the sticky and non-sticky paths cannot drift apart. */
  const head = (
    <div className="modal__head">
      <h3 className="modal__title">{title}</h3>
      <button
        type="button"
        className="modal__x"
        onClick={onClose}
        aria-label={t("common.close", "Close")}
      >
        <X size={15} />
      </button>
    </div>
  );

  return (
    <div
      className="modal__overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div className={("modal " + className).trim()} role="dialog" aria-modal="true" aria-label={title}>
        <div className="modal__handle" />
        {stickyHead ? (
          <div className="modal__sticky">
            {head}
            {stickyHead}
          </div>
        ) : (
          head
        )}
        {aside ? (
          <div className="modal__split">
            <div className="modal__aside">{aside}</div>
            <div className="modal__main">
              <div className="modal__body">{children}</div>
              {footer && <div className="modal__foot">{footer}</div>}
            </div>
          </div>
        ) : (
          <>
            <div className="modal__body">{children}</div>
            {footer && <div className="modal__foot">{footer}</div>}
          </>
        )}
      </div>
    </div>
  );
}
