import { CircleCheck, CircleSlash, TriangleAlert } from "lucide-react";
import { useLanguage } from "../../i18n/useLanguage.js";
import { useAcceptingOrders } from "../../lib/useAcceptingOrders.js";
import { setAcceptingOrdersMode, getAcceptingOrdersMode } from "../../lib/acceptingOrdersData.js";
import { ACCEPTING_ORDERS_MODES } from "../../lib/acceptingOrders.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { SegmentedChoice } from "./settings/SettingsControls.jsx";

/**
 * Accepting Orders — Phase 79, recomposed as a compact control in Phase 131.
 *
 * WHERE IT LIVES NOW
 *   Two surfaces, one control: Restaurant Settings → Operations (beside the
 *   working hours it follows) and the Overview's quick-control popover. The
 *   card that used to sit in an Operations row on the Overview is gone.
 *
 * MODE IS NOT THE SAME THING AS THE RESULT (§9, unchanged)
 *   "Auto" is a choice; "not accepting orders because it is 02:40" is the
 *   consequence. Both are printed: the effective state in words (never colour
 *   alone), the selected mode in a single-choice segmented control, and one
 *   line of schedule context.
 *
 * IMMEDIATE, NOT A DRAFT
 *   A mode change is written at once through acceptingOrdersData, exactly as
 *   before — it is a live operational switch, not part of Restaurant
 *   Settings' Save. The verdict reads COMMITTED working hours (getSettings),
 *   so hours still being edited in Settings change nothing until saved.
 *
 * PERMISSIONS
 *   Rendered only for acceptingOrders.view; the choice is enabled only for
 *   acceptingOrders.change. Admin and Cashier hold both (Phase 95.1).
 */

/* Phase 79.1 — names the service day when an overnight shift has run past
   midnight. Same keys as WEEKDAY_KEYS and the Settings editor. */
const DAY_LABEL_KEY = {
  sun: "admin.sunday", mon: "admin.monday", tue: "admin.tuesday",
  wed: "admin.wednesday", thu: "admin.thursday", fri: "admin.friday",
  sat: "admin.saturday",
};
const DAY_LABEL_FALLBACK = {
  sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday",
  thu: "Thursday", fri: "Friday", sat: "Saturday",
};

/**
 * The schedule-context sentence for an effective state. Shared by the
 * control and the Overview trigger's accessible description, so both say
 * the same thing.
 */
export function describeAcceptingDetail(t, reason, workingHours) {
  const hours = workingHours || {};
  /* "00:00–00:00" is how the module spells "around the clock". */
  const window = hours.alwaysOpen
    ? t("accepting.open24Hours", "Open 24 hours")
    : hours.openTime && hours.closeTime
      ? `${hours.openTime}–${hours.closeTime}`
      : "";

  if (reason === "forced_open") return t("accepting.detailForcedOpen", "Manually open — working hours are being overridden.");
  if (reason === "forced_closed") return t("accepting.detailForcedClosed", "Manually closed — working hours are being overridden.");
  if (reason === "closed_day") return t("accepting.detailClosedDay", "Closed today.");
  if (reason === "invalid_schedule") {
    return t(
      "accepting.detailInvalidSchedule",
      "Working hours aren't set for today, so orders are being accepted. Check them in Settings."
    );
  }
  if (hours.overnightFromPreviousDay) {
    return `${t("accepting.detailStillOpenFrom", "Still open from {day}").replace(
      "{day}",
      t(DAY_LABEL_KEY[hours.serviceDay], DAY_LABEL_FALLBACK[hours.serviceDay])
    )} · ${window}`;
  }
  if (window) return `${t("accepting.detailFollowingToday", "Following today's hours")} · ${window}`;
  return t("accepting.detailFollowingToday", "Following today's hours");
}

/**
 * The live control: reads the store through useAcceptingOrders and writes a
 * new mode through setAcceptingOrdersMode. Nothing else in this file writes.
 */
export default function AcceptingOrdersControl({ restaurant, session, onNotify, idPrefix = "ops" }) {
  const { t } = useLanguage();
  const { mode, accepting, reason, workingHours, refresh } = useAcceptingOrders(restaurant.slug);

  if (!can(session, PERMISSIONS.ACCEPTING_ORDERS_VIEW)) return null;
  const canChange = can(session, PERMISSIONS.ACCEPTING_ORDERS_CHANGE);

  function handleSelect(next) {
    if (!canChange || next === mode) return;
    setAcceptingOrdersMode(restaurant.slug, next);
    refresh();
    /* The store fails silently when storage is unavailable; reading it back
       is how the operator learns the switch did not take, instead of being
       told it did. */
    if (getAcceptingOrdersMode(restaurant.slug) !== next) {
      onNotify?.(t("overview.opsSaveFailed", "The change could not be saved. Please try again."));
      return;
    }
    onNotify?.(
      next === "auto"
        ? t("accepting.toastAuto", "Following working hours")
        : next === "open"
          ? t("accepting.toastOpen", "Accepting new orders")
          : t("accepting.toastClosed", "New orders stopped")
    );
  }

  return (
    <AcceptingOrdersControlView
      mode={mode}
      accepting={accepting}
      reason={reason}
      workingHours={workingHours}
      disabled={!canChange}
      onSelect={handleSelect}
      idPrefix={idPrefix}
    />
  );
}

/**
 * The control's markup, with no data source of its own. Settings Preview
 * feeds it from the draft and local state, so it shows the very same control
 * without writing anything.
 */
export function AcceptingOrdersControlView({
  mode, accepting, reason, workingHours, onSelect, disabled = false, idPrefix = "ops",
}) {
  const { t } = useLanguage();
  const titleId = `${idPrefix}-accepting-title`;
  const detailId = `${idPrefix}-accepting-detail`;
  const StateIcon = accepting ? CircleCheck : CircleSlash;

  const options = ACCEPTING_ORDERS_MODES.map((value) => ({
    value,
    label: value === "auto"
      ? t("accepting.modeAuto", "Auto")
      : value === "open" ? t("accepting.modeOpen", "Open") : t("accepting.modeClosed", "Closed"),
  }));

  return (
    <div className={`ops-ctl ops-accept ${accepting ? "is-on" : "is-off"}`} role="group" aria-labelledby={titleId}>
      <div className="ops-ctl__head">
        <h3 className="ops-ctl__title" id={titleId}>{t("accepting.title", "Accepting Orders")}</h3>
        {/* §9 — the effective state, in words. role="status" announces a
            change without moving focus. */}
        <p className="ops-accept__state" role="status">
          <StateIcon size={13} strokeWidth={2.4} aria-hidden="true" />
          <span>
            {accepting
              ? t("accepting.stateOn", "Accepting orders")
              : t("accepting.stateOff", "Not accepting orders")}
          </span>
        </p>
      </div>
      <SegmentedChoice
        id={`${idPrefix}-accepting-mode`}
        labelledBy={titleId}
        describedBy={detailId}
        options={options}
        value={mode}
        onChange={onSelect}
        disabled={disabled}
        className="ops-seg"
      />
      <p className="ops-ctl__detail" id={detailId}>
        {reason === "invalid_schedule" && <TriangleAlert size={12} strokeWidth={2.3} aria-hidden="true" />}
        {describeAcceptingDetail(t, reason, workingHours)}
      </p>
    </div>
  );
}
