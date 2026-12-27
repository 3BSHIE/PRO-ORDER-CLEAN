import { useEffect, useId, useRef, useState } from "react";
import { Copy } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { WEEKDAY_KEYS } from "../../../lib/acceptingOrders.js";
import { describeDay, copySourceKeys, suggestedCopySource, planCopyHours } from "../../../lib/settingsSchedule.js";
import { ReservationTimeField } from "../tables/ReservationPickers.jsx";
import { SettingsSwitch, SegmentedChoice } from "./SettingsControls.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   WeeklyHoursEditor — Phase 130.2. Seven independent weekday rows over the
   ONE settings draft; nothing here writes storage.

   Each row: the full weekday name, one Open / Closed switch, and the two
   time fields of the approved reservation Time picker (Hour · Minute ·
   AM / PM, five-minute steps with "Every minute", exact HH:mm kept, Done to
   apply; Escape, outside press or Tab leave the draft untouched). A row's
   status is the evaluator's own reading of it (settingsSchedule.describeDay):
   "24 hours" for equal times, "Next day" beside a closing time earlier than
   the opening, "Time missing" for a time the evaluator cannot read — never
   shown as midnight and never repaired by itself.

   A closed day keeps its times, dormant and inert, so reopening restores
   them exactly. "Copy hours" copies one valid open day's two times to the
   other OPEN days in a single draft change, only after an explicit choice.
   ═══════════════════════════════════════════════════════════════════════ */

export const DAY_LABEL_KEY = {
  sun: "admin.sunday", mon: "admin.monday", tue: "admin.tuesday",
  wed: "admin.wednesday", thu: "admin.thursday", fri: "admin.friday",
  sat: "admin.saturday",
};
export const DAY_LABEL_FALLBACK = {
  sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday",
  thu: "Thursday", fri: "Friday", sat: "Saturday",
};

export default function WeeklyHoursEditor({ hours, onDayField, onToggleDay, onReplaceHours, bounds }) {
  const { t } = useLanguage();
  const uid = useId().replace(/:/g, "");
  const [openField, setOpenField] = useState(null);
  const dayLabel = (key) => t(DAY_LABEL_KEY[key], DAY_LABEL_FALLBACK[key]);
  const setTime = t("admin.hoursSetTime", "Set time");

  return (
    <div className="wh2">
      <div className="wh2__head" aria-hidden="true">
        <span>{t("admin.hoursDay", "Day")}</span>
        <span>{t("admin.hoursStatus", "Status")}</span>
        <span>{t("admin.hoursOpens", "Opens")}</span>
        <span>{t("admin.hoursCloses", "Closes")}</span>
        <span />
      </div>
      <ul className="wh2__list">
        {WEEKDAY_KEYS.map((key) => {
          const row = hours?.[key] || {};
          const info = describeDay(row);
          const closed = info.state === "closed";
          const label = dayLabel(key);
          const ids = {
            day: `${uid}-${key}-day`, open: `${uid}-${key}-open`, close: `${uid}-${key}-close`,
            lo: `${uid}-${key}-lo`, lc: `${uid}-${key}-lc`, note: `${uid}-${key}-note`,
          };
          const note = info.state === "allDay"
            ? t("admin.hours24", "24 hours")
            : info.state === "overnight"
              ? t("admin.hoursNextDay", "Next day")
              : info.state === "invalid"
                ? t("admin.hoursMissing", "Time missing")
                : "";
          const field = (which) => {
            const raw = which === "open" ? row.openTime : row.closeTime;
            const canonical = which === "open" ? info.openKey : info.closeKey;
            const valid = which === "open" ? info.openValid : info.closeValid;
            const fieldKey = `${key}:${which}`;
            return (
              <div className="wh2__cell">
                <span className="wh2__cell-label" id={which === "open" ? ids.lo : ids.lc}>
                  {which === "open" ? t("admin.hoursOpens", "Opens") : t("admin.hoursCloses", "Closes")}
                </span>
                <ReservationTimeField
                  id={which === "open" ? ids.open : ids.close}
                  labelId={`${ids.day} ${which === "open" ? ids.lo : ids.lc}`}
                  describedBy={note && (which === "close" || info.state !== "overnight") ? ids.note : undefined}
                  className="wh2__pick"
                  value={canonical || ""}
                  invalid={!closed && !valid}
                  placeholder={(typeof raw === "string" && raw.trim()) || setTime}
                  disabled={closed}
                  bounds={bounds}
                  open={openField === fieldKey}
                  onOpen={() => setOpenField(fieldKey)}
                  onClose={() => setOpenField((f) => (f === fieldKey ? null : f))}
                  onChange={(next) => {
                    /* Done on the minute already held is not an edit
                       ("9:17" and "09:17" are the same minute). */
                    if (next !== canonical) onDayField(key, which === "open" ? "openTime" : "closeTime", next);
                  }}
                />
              </div>
            );
          };
          return (
            <li key={key} className={`wh2__row wh2__row--${info.state}`}>
              <span className="wh2__day" id={ids.day}>{label}</span>
              <SettingsSwitch
                className="wh2__switch"
                checked={!closed}
                label={`${label}: ${t("accepting.dayOpen", "Open")}`}
                onText={t("accepting.dayOpen", "Open")}
                offText={t("accepting.dayClosed", "Closed")}
                onChange={() => onToggleDay(key)}
              />
              {field("open")}
              {field("close")}
              <span className={`wh2__note wh2__note--${info.state}`} id={ids.note}>{note}</span>
            </li>
          );
        })}
      </ul>
      <CopyHours hours={hours} dayLabel={dayLabel} onApply={onReplaceHours} />
    </div>
  );
}

/* ── Copy hours ───────────────────────────────────────────────────────── */

function CopyHours({ hours, dayLabel, onApply }) {
  const { t } = useLanguage();
  const uid = useId().replace(/:/g, "");
  const [open, setOpen] = useState(false);
  const [picked, setPicked] = useState(null);
  const [said, setSaid] = useState("");
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const sources = copySourceKeys(hours);
  /* Judged against the CURRENT draft every render: a source that stopped
     qualifying while the chooser was open falls back to the suggestion. */
  const source = sources.includes(picked) ? picked : suggestedCopySource(hours);
  const plan = source ? planCopyHours(hours, source) : null;
  const canCopy = !!plan?.ok && plan.changed.length > 0;
  const days = (keys) => keys.map(dayLabel).join(t("admin.listSeparator", ", "));

  useEffect(() => {
    if (!open) return undefined;
    const f = requestAnimationFrame(() => panelRef.current?.querySelector('[role="radio"][tabindex="0"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, [open]);

  const close = (refocus) => {
    setOpen(false);
    setPicked(null);
    // Synchronous: the trigger sits outside the popover, so focus never
    // falls to <body> between unmount and the next frame.
    if (refocus) btnRef.current?.focus({ preventScroll: true });
  };

  let summary;
  if (!source) summary = t("admin.copyNoSource", "Set an open day's hours first; closed days and days with a missing time can't be copied.");
  else if (!plan.targets.length) summary = t("admin.copyNoTargets", "There are no other open days to copy to.");
  else if (!plan.changed.length) summary = t("admin.copyNothing", "Every open day already has these hours.");
  else summary = t("admin.copySummary", "Copies {day}'s hours to {count} open days: {days}.")
    .replace("{day}", dayLabel(source)).replace("{count}", String(plan.changed.length)).replace("{days}", days(plan.changed));
  const skipped = plan?.skippedClosed?.length
    ? t("admin.copySkipped", "Closed days keep their own times: {days}.").replace("{days}", days(plan.skippedClosed))
    : "";

  return (
    <div className="wh2__foot">
      <div className="wh2__foot-row">
        <button
          ref={btnRef}
          type="button"
          className="btn btn--outline btn--sm wh2__copy-btn"
          aria-expanded={open}
          aria-controls={`${uid}-copy`}
          onClick={() => (open ? close(false) : (setSaid(""), setOpen(true)))}
        >
          <Copy size={14} strokeWidth={2.2} aria-hidden="true" />
          <span>{t("admin.copyHours", "Copy hours")}</span>
        </button>
        <p className="wh2__hint">{t("admin.hoursUsedBy", "Used by Accepting Orders in Auto mode.")}</p>
      </div>
      <p className="sr-only" role="status" aria-live="polite">{said}</p>
      {open && (
        <div
          ref={panelRef}
          id={`${uid}-copy`}
          className="wh2__copy"
          role="group"
          aria-labelledby={`${uid}-from`}
          onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } }}
        >
          <span className="field__label" id={`${uid}-from`}>{t("admin.copyFrom", "Copy from")}</span>
          <SegmentedChoice
            className="wh2__days"
            labelledBy={`${uid}-from`}
            describedBy={`${uid}-sum`}
            value={source}
            onChange={setPicked}
            options={WEEKDAY_KEYS.map((key) => ({ value: key, label: dayLabel(key), disabled: !sources.includes(key) }))}
          />
          <p className="wh2__copy-sum" id={`${uid}-sum`}>
            {summary}{skipped && <> {skipped}</>}
          </p>
          <div className="wh2__copy-actions">
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => close(true)}>
              {t("common.cancel", "Cancel")}
            </button>
            <button
              type="button"
              className="btn btn--primary btn--sm"
              disabled={!canCopy}
              onClick={() => {
                const fresh = planCopyHours(hours, source);
                if (!fresh.ok || !fresh.changed.length) return;
                onApply(fresh.next);
                setSaid(t("admin.copyDone", "{day}'s hours copied to {count} open days.")
                  .replace("{day}", dayLabel(source)).replace("{count}", String(fresh.changed.length)));
                close(true);
              }}
            >
              {t("admin.copyToOpenDays", "Copy to open days")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
