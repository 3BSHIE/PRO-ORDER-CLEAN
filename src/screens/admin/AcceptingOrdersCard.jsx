import { Store, CircleCheck, CircleSlash, CalendarClock, TriangleAlert } from "lucide-react";
import Card from "../../components/ui/Card.jsx";
import { useLanguage } from "../../i18n/useLanguage.js";
import { useAcceptingOrders } from "../../lib/useAcceptingOrders.js";
import { setAcceptingOrdersMode } from "../../lib/acceptingOrdersData.js";
import { ACCEPTING_ORDERS_MODES } from "../../lib/acceptingOrders.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";

/**
 * AcceptingOrdersCard — Phase 79. The Operations control for whether the
 * restaurant is taking NEW orders.
 *
 * MODE IS NOT THE SAME THING AS THE RESULT (§9)
 *   The single most important thing this card does is stop a manager having
 *   to run the schedule in their head. "Auto" is a choice; "not accepting
 *   orders because it is 02:40" is the consequence. Both are printed: the
 *   selected mode sits in the segmented control, and the effective state gets
 *   its own line above it, in words, with the reason. A manager glancing at
 *   this card should never have to check the clock to know whether guests can
 *   order.
 *
 * PERMISSIONS (Phase 95.1)
 *   Admin AND Cashier. Phase 79 deliberately withheld this from Cashier
 *   because the capability had not been approved for them; Unit 13 approves
 *   it explicitly — Overview is one shared operational dashboard, and a
 *   control that only one role can see would reintroduce exactly the hidden
 *   difference this phase removes. The gate is now the capability
 *   acceptingOrders.view, held by both roles, so the card still renders
 *   nothing (never a greyed control) for any future role without it.
 *
 * NOT DESTRUCTIVE (§38)
 *   Closed is amber, not red. It stops revenue, so it is not neutral either —
 *   but it is an ordinary operational state a manager sets on purpose every
 *   night, and dressing it as an error would make the one genuinely alarming
 *   colour in the product meaningless.
 */

/* Icon per effective state, kept beside the mode list so the two never drift.
   Deliberately three distinct marks rather than one mark in three colours —
   colour is never the only carrier (§41). */
const MODE_ICON = { auto: CalendarClock, open: CircleCheck, closed: CircleSlash };

/* Phase 79.1 — used only to name the service day when an overnight shift has
   run past midnight. Same keys as WEEKDAY_KEYS and the Settings editor. */
const DAY_LABEL_KEY = {
  sun: "admin.sunday", mon: "admin.monday", tue: "admin.tuesday",
  wed: "admin.wednesday", thu: "admin.thursday", fri: "admin.friday",
  sat: "admin.saturday",
};
const DAY_LABEL_FALLBACK = {
  sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday",
  thu: "Thursday", fri: "Friday", sat: "Saturday",
};

export default function AcceptingOrdersCard({ restaurant, session, onNotify }) {
  const { t } = useLanguage();
  const { mode, accepting, reason, workingHours, refresh } = useAcceptingOrders(restaurant.slug);

  /* Phase 95.1 — this card used to return null for a Cashier, which is why a
     Cashier's Operations section was a short version of the Admin's. Overview
     is now operationally identical for both roles, so the check asks for the
     capability instead of the role, and both roles hold it. Kept as a real
     check rather than deleted: it is layer 3, and a future role without
     acceptingOrders.view must still be refused here. */
  if (!can(session, PERMISSIONS.ACCEPTING_ORDERS_VIEW)) return null;

  function handleSelect(next) {
    if (next === mode) return;
    setAcceptingOrdersMode(restaurant.slug, next);
    /* The change event already reaches this hook, but refreshing directly
       keeps the card correct even if a listener were ever missed. */
    refresh();
    onNotify?.(
      next === "auto"
        ? t("accepting.toastAuto", "Following working hours")
        : next === "open"
          ? t("accepting.toastOpen", "Accepting new orders")
          : t("accepting.toastClosed", "New orders stopped")
    );
  }

  return (
    <AcceptingOrdersCardView
      mode={mode}
      accepting={accepting}
      reason={reason}
      workingHours={workingHours}
      radioName={`accepting-orders-${restaurant.slug}`}
      onSelect={handleSelect}
    />
  );
}

/**
 * Phase 130.1b — the card's markup, with no data source of its own. The live
 * card above feeds it from the store; Settings' Preview Experience feeds it
 * from the draft and keeps the selection in local state, so the preview shows
 * the very same control without writing anything.
 */
export function AcceptingOrdersCardView({ mode, accepting, reason, workingHours, radioName, onSelect }) {
  const { t } = useLanguage();

  const MODE_LABEL = {
    auto: t("accepting.modeAuto", "Auto"),
    open: t("accepting.modeOpen", "Open"),
    closed: t("accepting.modeClosed", "Closed"),
  };
  const MODE_HINT = {
    auto: t("accepting.modeAutoHint", "Follow working hours"),
    open: t("accepting.modeOpenHint", "Accept orders now"),
    closed: t("accepting.modeClosedHint", "Stop new orders"),
  };

  /* One sentence explaining the effective state. In auto mode this is the
     schedule context §10 asks for; under an override it says plainly that a
     manual choice is in force, so nobody mistakes it for the schedule. */
  /* "00:00–00:00" is how the module spells "around the clock", which is not
     a range a manager should have to decode. */
  const window = workingHours.alwaysOpen
    ? t("accepting.open24Hours", "Open 24 hours")
    : workingHours.openTime && workingHours.closeTime
      ? `${workingHours.openTime}–${workingHours.closeTime}`
      : "";

  let detail;
  if (reason === "forced_open") {
    detail = t("accepting.detailForcedOpen", "Manually open — working hours are being overridden.");
  } else if (reason === "forced_closed") {
    detail = t("accepting.detailForcedClosed", "Manually closed — working hours are being overridden.");
  } else if (reason === "closed_day") {
    detail = t("accepting.detailClosedDay", "Closed today.");
  } else if (reason === "invalid_schedule") {
    detail = t(
      "accepting.detailInvalidSchedule",
      "Working hours aren't set for today, so orders are being accepted. Check them in Settings."
    );
  } else if (workingHours.overnightFromPreviousDay) {
    /* Phase 79.1 §20 — after midnight the governing row is yesterday's, and
       saying "today's hours · 18:00–02:00" while today's row might be closed
       would be actively misleading. Naming the day the shift belongs to is
       the whole clarification. */
    detail = `${t("accepting.detailStillOpenFrom", "Still open from {day}").replace(
      "{day}",
      t(DAY_LABEL_KEY[workingHours.serviceDay], DAY_LABEL_FALLBACK[workingHours.serviceDay])
    )} · ${window}`;
  } else if (window) {
    detail = `${t("accepting.detailFollowingToday", "Following today's hours")} · ${window}`;
  } else {
    detail = t("accepting.detailFollowingToday", "Following today's hours");
  }

  const StateIcon = accepting ? CircleCheck : CircleSlash;

  return (
    <Card className={`ao-card ${accepting ? "ao-card--on" : "ao-card--off"}`}>
      <div className="ao-card__head">
        <span className="ao-card__icon">
          <Store size={16} strokeWidth={2} />
        </span>
        <div className="ao-card__head-text">
          <h2 className="ao-card__title">{t("accepting.title", "Accepting Orders")}</h2>

          {/* §9 — the effective state, in words, never inferred from colour.
              role="status" so a change announces itself to assistive tech
              without stealing focus. */}
          <p className="ao-card__state" role="status">
            <StateIcon size={13} strokeWidth={2.4} aria-hidden="true" />
            <span className="ao-card__state-text">
              {accepting
                ? t("accepting.stateOn", "Accepting orders")
                : t("accepting.stateOff", "Not accepting orders")}
            </span>
          </p>
        </div>
      </div>

      {/* §8/§41 — native radios in a fieldset. The segmented look is CSS over
          real inputs, so selection is exposed to assistive tech and keyboard
          arrow-key navigation works for free; a div with aria-pressed would
          have had to reimplement both. */}
      <fieldset className="ao-modes">
        <legend className="sr-only">{t("accepting.legend", "Accepting orders mode")}</legend>
        {ACCEPTING_ORDERS_MODES.map((value) => {
          const Icon = MODE_ICON[value];
          return (
            <label
              key={value}
              className={`ao-mode ${mode === value ? "ao-mode--active" : ""} ao-mode--${value}`}
            >
              <input
                type="radio"
                name={radioName}
                className="ao-mode__input"
                value={value}
                checked={mode === value}
                onChange={() => onSelect(value)}
              />
              <span className="ao-mode__label">
                <Icon size={13} strokeWidth={2.3} aria-hidden="true" />
                {MODE_LABEL[value]}
              </span>
              <span className="ao-mode__hint">{MODE_HINT[value]}</span>
            </label>
          );
        })}
      </fieldset>

      <p className="ao-card__detail">
        {reason === "invalid_schedule" && (
          <TriangleAlert size={12} strokeWidth={2.3} aria-hidden="true" />
        )}
        {detail}
      </p>
    </Card>
  );
}
