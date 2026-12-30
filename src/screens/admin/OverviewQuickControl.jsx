import { useEffect, useRef, useState } from "react";
import { ChevronDown, Timer, X } from "lucide-react";
import AnchoredPopover from "./settings/AnchoredPopover.jsx";
import AcceptingOrdersControl, { AcceptingOrdersControlView } from "./AcceptingOrdersCard.jsx";
import ServiceSpeedControl, { ServiceSpeedControlView, usePrepDraft } from "./BusyModeCard.jsx";
import { useAcceptingOrders } from "../../lib/useAcceptingOrders.js";
import { usePrepTime } from "../../lib/usePrepTime.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { useLanguage } from "../../i18n/useLanguage.js";

/* ═══════════════════════════════════════════════════════════════════════════
   OverviewQuickControl — Phase 131

   The ONLY Operations representation on the Overview: a quiet trigger in the
   trailing space of the page heading,

       [ ● Accepting orders · ⏱ 20 min ⌄ ]

   that opens an anchored popover (a bottom sheet on small screens) holding
   the same two controls Restaurant Settings → Operations shows: Accepting
   Orders (Auto / Open / Closed) and Service speed (Busy Mode, base and extra
   preparation minutes). No second copy of any business rule — the controls
   are the shared components, reading and writing the same stores.

   ── STATE IN WORDS ─────────────────────────────────────────────────────
   The dot is green or red, and the words say the same thing, so colour is
   never the only carrier. Closed never reads as accepting; the estimate stays
   visible because it is still what the next order will be told once open.

   ── THE PREP-TIME DRAFT ────────────────────────────────────────────────
   Held HERE, above the popover. Closing the popover neither saves nor drops
   an edit: the trigger gains an "unsaved" marker and reopening shows the
   draft with Save and Discard. A change made elsewhere replaces it, as the
   card always did.
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * The trigger. Presentational: the live control and the Preview both draw it.
 */
export function QuickControlTrigger({
  accepting, estimate, busy, unsaved, expanded, onClick, buttonRef, controlsId,
}) {
  const { t } = useLanguage();
  const stateText = accepting
    ? t("accepting.stateOn", "Accepting orders")
    : t("accepting.stateOff", "Not accepting orders");
  const minutes = t("overview.minutesShort", "{n} min").replace("{n}", estimate);
  const label = [
    stateText,
    t("overview.estimateAria", "New orders estimate {n} minutes").replace("{n}", estimate),
    busy ? t("prep.busyModeActive", "Busy Mode is active") : null,
    unsaved ? t("overview.prepUnsaved", "Unsaved preparation time") : null,
  ].filter(Boolean).join(". ");

  return (
    <button
      ref={buttonRef}
      type="button"
      className={`ovq ${accepting ? "ovq--on" : "ovq--off"} ${busy ? "ovq--busy" : ""}`}
      aria-haspopup="dialog"
      aria-expanded={!!expanded}
      aria-controls={expanded ? controlsId : undefined}
      aria-label={`${label}. ${t("overview.changeOperations", "Change operations")}`}
      onClick={onClick}
    >
      <span className="ovq__dot" aria-hidden="true" />
      <span className="ovq__state">{stateText}</span>
      <span className="ovq__sep" aria-hidden="true">·</span>
      <span className="ovq__eta">
        <Timer size={12} strokeWidth={2.2} aria-hidden="true" />
        <span dir="auto">{minutes}</span>
      </span>
      {busy && <span className="ovq__busy">{t("overview.busyShort", "Busy")}</span>}
      {unsaved && <span className="ovq__unsaved" aria-hidden="true" />}
      <ChevronDown className="ovq__chev" size={14} strokeWidth={2.2} aria-hidden="true" />
    </button>
  );
}

/** The popover's frame: a heading, the two controls, and how they save. */
function QuickControlPanel({ titleId, onClose, children }) {
  const { t } = useLanguage();
  return (
    <div className="ovq-pop__body">
      <div className="ovq-pop__head">
        <h2 className="ovq-pop__title" id={titleId} tabIndex={-1}>{t("admin.operations", "Operations")}</h2>
        <button type="button" className="ovq-pop__close" onClick={onClose} aria-label={t("common.close", "Close")}>
          <X size={16} strokeWidth={2.2} aria-hidden="true" />
        </button>
      </div>
      <p className="ovq-pop__hint">
        {t("overview.opsImmediateHint", "Accepting Orders and Busy Mode apply immediately. Preparation time is saved with its own button.")}
      </p>
      {children}
    </div>
  );
}

/**
 * The live quick control. Reads the committed stores for the trigger and
 * mounts the shared live controls inside the popover.
 */
export default function OverviewQuickControl({ restaurant, session, onNotify }) {
  const { accepting } = useAcceptingOrders(restaurant.slug);
  const { settings } = usePrepTime(restaurant.slug);
  const draft = usePrepDraft(settings);
  const [open, setOpen] = useState(false);
  const anchorRef = useRef(null);
  const titleId = "ovq-pop-title";

  const canSee = can(session, PERMISSIONS.ACCEPTING_ORDERS_VIEW) || can(session, PERMISSIONS.BUSY_MODE_VIEW);
  useFocusOnOpen(open, titleId);
  if (!canSee) return null;

  const estimate = settings.basePrepMinutes + (settings.busyModeEnabled ? settings.busyExtraMinutes : 0);
  const close = () => {
    setOpen(false);
    anchorRef.current?.focus({ preventScroll: true });
  };

  return (
    <>
      <QuickControlTrigger
        buttonRef={anchorRef}
        accepting={accepting}
        estimate={estimate}
        busy={settings.busyModeEnabled}
        unsaved={draft.isDirty}
        expanded={open}
        controlsId="ovq-pop"
        onClick={() => setOpen((v) => !v)}
      />
      {open && (
        <AnchoredPopover
          id="ovq-pop"
          anchorRef={anchorRef}
          onClose={() => setOpen(false)}
          labelledBy={titleId}
          className="ovq-pop"
        >
          <QuickControlPanel titleId={titleId} onClose={close}>
            <AcceptingOrdersControl restaurant={restaurant} session={session} onNotify={onNotify} idPrefix="ovq" />
            <ServiceSpeedControl restaurant={restaurant} session={session} onNotify={onNotify} draft={draft} idPrefix="ovq" />
          </QuickControlPanel>
        </AnchoredPopover>
      )}
    </>
  );
}

/** Move focus to the popover heading when it opens, so keyboard users land inside it. */
function useFocusOnOpen(open, titleId) {
  useEffect(() => {
    if (!open) return undefined;
    const id = requestAnimationFrame(() => document.getElementById(titleId)?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, [open, titleId]);
}

/**
 * The Preview's quick control: the same trigger and the same two views, fed
 * from the preview's local state. The panel opens inline inside the preview
 * frame (no portal, no page scroll), and nothing is written.
 */
export function QuickControlPreview({ mode, accepting, prep, onMode, onPrep, session }) {
  const [open, setOpen] = useState(false);
  const titleId = "ovq-preview-title";
  const estimate = prep.basePrepMinutes + (prep.busyModeEnabled ? prep.busyExtraMinutes : 0);
  return (
    <div className="ovq-wrap">
      <QuickControlTrigger
        accepting={accepting.accepting}
        estimate={estimate}
        busy={prep.busyModeEnabled}
        unsaved={false}
        expanded={open}
        controlsId="ovq-preview-pop"
        onClick={() => setOpen((v) => !v)}
      />
      {open && (
        <div className="stp-pop ovq-pop ovq-pop--inline" id="ovq-preview-pop" role="dialog" aria-labelledby={titleId}>
          <QuickControlPanel titleId={titleId} onClose={() => setOpen(false)}>
            {can(session, PERMISSIONS.ACCEPTING_ORDERS_VIEW) && (
              <AcceptingOrdersControlView
                mode={mode}
                accepting={accepting.accepting}
                reason={accepting.reason}
                workingHours={accepting.workingHours}
                onSelect={onMode}
                idPrefix="ovq-preview"
              />
            )}
            <ServiceSpeedControlView
              settings={prep}
              canChange={can(session, PERMISSIONS.BUSY_MODE_CHANGE)}
              onToggle={(next) => onPrep({ busyModeEnabled: next })}
              onSaveConfig={(values) => onPrep(values)}
              idPrefix="ovq-preview"
            />
          </QuickControlPanel>
        </div>
      )}
    </div>
  );
}
