import { useEffect } from "react";
import { X } from "lucide-react";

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
export default function Modal({ open, onClose, title, children, footer, className = "", stickyHead = null, aside = null }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  /* Extracted so the sticky and non-sticky paths cannot drift apart. */
  const head = (
    <div className="modal__head">
      <h3 className="modal__title">{title}</h3>
      <button
        type="button"
        className="modal__x"
        onClick={onClose}
        aria-label="Close"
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
