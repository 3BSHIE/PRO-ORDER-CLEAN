import { useEffect, useId, useRef, useState } from "react";
import {
  CalendarDays, ChevronLeft, ChevronRight, Users, Link2, Pencil, SlidersHorizontal, RotateCcw,
  UserCheck, CheckCheck, XCircle, UserX, AlertTriangle,
} from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import PeriodCalendar from "../PeriodCalendar.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { formatCounted } from "../../../i18n/counts.js";
import {
  dayKeyOf, formatClock, formatDayKey, formatDayAndClock, compareDayKeys, addDays,
} from "../../../lib/reservationTime.js";
import { reservationPhase, linkedTables, durationMinutes, previewBookings } from "../../../lib/reservationFilters.js";
import { RESERVATION_STATUS as S, STATUS_TRANSITIONS } from "../../../lib/reservationStore.js";

/* ═══════════════════════════════════════════════════════════════════════════
   Reservation pieces for Tables & Access (Phase 129.3, refined 129.4/129.5).

   Everything here READS. The only writes happen in the screen, through
   src/lib/reservationData.js, and only after a staff member presses a
   button that says what it does. Filters, the day, the calendar and Reset
   change what is SHOWN, never what is stored.
   ═══════════════════════════════════════════════════════════════════════ */

const PHASE_KEY = {
  upcoming: ["reservations.phaseUpcoming", "Upcoming"],
  current: ["reservations.phaseCurrent", "Booked now"],
  overdue: ["reservations.phaseOverdue", "Unresolved"],
  seated: ["reservations.phaseSeated", "Arrived"],
  overstay: ["reservations.phaseOverstay", "Past end time"],
  completed: ["reservations.phaseCompleted", "Completed"],
  cancelled: ["reservations.phaseCancelled", "Cancelled"],
  noShow: ["reservations.phaseNoShow", "No-show"],
};

/** Labels and spelling shared by every reservation surface. */
export function useReservationText(timeZone) {
  const { t, language } = useLanguage();
  const phaseLabel = (phase) => t(...(PHASE_KEY[phase] || PHASE_KEY.upcoming));
  const guests = (n) => formatCounted(t, "reservations.guests", n);
  const tableWord = t("admin.tableWord", "Table");
  const tableLabel = (num) => `${tableWord} ${num ?? ""}`.trim();
  /** "7:00 PM – 8:30 PM"; an end (or start) on another day carries its date. */
  const range = (r, dayKey) => {
    const s = Date.parse(r.startAt), e = Date.parse(r.endAt);
    const spell = (ms) => (dayKey && dayKeyOf(timeZone, ms) === dayKey
      ? formatClock(ms, language, timeZone)
      : formatDayAndClock(ms, language, timeZone));
    return `${spell(s)} – ${spell(e)}`;
  };
  const day = (key, opts) => formatDayKey(key, language, opts);
  /** "45 min" · "1 h 30 min" · "2 h" */
  const durationText = (m) => {
    if (!Number.isFinite(m) || m <= 0) return "—";
    if (m < 60) return t("reservations.minutes", "{n} min").replace("{n}", m);
    const h = Math.floor(m / 60), r = m % 60;
    return r ? t("reservations.hoursMinutes", "{h} h {m} min").replace("{h}", h).replace("{m}", r) : t("reservations.hours", "{h} h").replace("{h}", h);
  };
  /** "Table 5" · "Tables 2, 5" — numbers only, the word once. */
  const tablesPhrase = (nums) => {
    const list = nums.map((n) => (n == null || n === "" ? "?" : String(n)));
    if (list.length === 1) return tableLabel(list[0]);
    return t("reservations.tablesList", "Tables {list}").replace("{list}", list.join(language === "ar" ? "، " : ", "));
  };
  return { t, language, phaseLabel, guests, tableLabel, range, day, durationText, tablesPhrase };
}

/* ── Toolbar: one service day — Phase 129.5 ───────────────────────────────
   The Revenue Analytics window stepper (‹ date ›, the label opens the same
   calendar popover), on its own classes, re-pointed at ONE reservation day:
   both arrows always work and the calendar opens the future too, because
   bookings are made ahead. Picking a day only changes what is shown. */
export function ReservationDayNavigator({ dayKey, todayKey, onChange }) {
  const { t, language } = useLanguage();
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  const closedAt = useRef(0);
  const isToday = dayKey === todayKey;
  const sameYear = dayKey.slice(0, 4) === todayKey.slice(0, 4);
  const dateText = formatDayKey(dayKey, language, sameYear
    ? { weekday: "short", day: "numeric", month: "short" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const fullDate = formatDayKey(dayKey, language, { weekday: "long", day: "numeric", month: "long", year: "numeric" });

  const close = (refocus) => {
    closedAt.current = Date.now();
    setOpen(false);
    if (refocus) requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  };

  return (
    <div className="ad-period ad-period--range tb-day" role="group" aria-label={t("reservations.date", "Date")}>
      <button type="button" className="ad-period__arrow" onClick={() => onChange(addDays(dayKey, -1))} aria-label={t("reservations.prevDay", "Previous day")}>
        <ChevronLeft size={15} strokeWidth={2.4} aria-hidden="true" />
      </button>
      <button
        ref={triggerRef}
        type="button"
        className="ad-period__label ad-period__label--pick tb-day__pick"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`${isToday ? `${t("reservations.today", "Today")}, ` : ""}${fullDate} — ${t("reservations.chooseDate", "Choose date")}`}
        onClick={() => { if (Date.now() - closedAt.current < 250) return; setOpen((o) => !o); }}
      >
        <span aria-live="polite" className="tb-day__text">
          {isToday && <span className="tb-day__rel">{t("reservations.today", "Today")}</span>}
          <span>{dateText}</span>
        </span>
        <CalendarDays size={13} strokeWidth={2} aria-hidden="true" />
      </button>
      <button type="button" className="ad-period__arrow" onClick={() => onChange(addDays(dayKey, 1))} aria-label={t("reservations.nextDay", "Next day")}>
        <ChevronRight size={15} strokeWidth={2.4} aria-hidden="true" />
      </button>
      {open && (
        <PeriodCalendar
          type="day"
          anchor={dayKey}
          todayKey={todayKey}
          allowFuture
          todayLabel={t("reservations.today", "Today")}
          dialogLabel={t("reservations.chooseDate", "Choose date")}
          onPick={(key) => { close(true); onChange(key); }}
          onClose={() => close(document.activeElement === document.body || !!document.activeElement?.closest?.(".ad-cal"))}
        />
      )}
    </div>
  );
}

/* ── Toolbar: filters, inside the search field — Phase 129.5 ──────────────
   A sliders icon at the search field's logical end opens one anchored
   panel: QR access, the booking filter and Reset view. The icon carries a
   small count when filters narrow the list, so no chip row is needed
   outside. Every choice applies at once and nothing here writes. */
const BOOKING_MAIN = [
  ["all", "reservations.filterAll", "All tables"],
  ["booked", "reservations.filterBooked", "With bookings"],
  ["free", "reservations.filterFree", "No bookings"],
  ["now", "reservations.filterNow", "Booked now"],
];
const BOOKING_STATUS = [
  ["arrived", "reservations.filterArrived", "Arrived"],
  ["completed", "reservations.filterCompleted", "Completed"],
  ["cancelled", "reservations.filterCancelled", "Cancelled"],
  ["noShow", "reservations.filterNoShow", "No-show"],
];
const QR_OPTIONS = [["all", "admin.filterAll", "All"], ["active", "admin.active", "Active"], ["inactive", "admin.inactive", "Inactive"]];

export function TableFilterControl({
  statusFilter, onStatus, bookingFilter, onBooking, showBookings, bookingsReadable, isToday, activeCount, canReset, onReset,
}) {
  const { t } = useLanguage();
  const uid = useId();
  const [open, setOpen] = useState(false);
  const rootRef = useRef(null);
  const btnRef = useRef(null);
  const panelRef = useRef(null);

  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } };
    const onDown = (e) => { if (rootRef.current && !rootRef.current.contains(e.target)) close(false); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    const frame = requestAnimationFrame(() => {
      (panelRef.current?.querySelector("input:checked:not(:disabled)") || panelRef.current?.querySelector("input,button"))?.focus({ preventScroll: true });
    });
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const label = activeCount > 0
    ? t("reservations.filtersActiveLabel", "Filters, {n} active").replace("{n}", activeCount)
    : t("reservations.filtersButton", "Filters");
  const radio = (name, value, current, onPick, text, disabled = false, hint = null) => (
    <label key={value} className={`tb-filter__opt ${current === value ? "is-on" : ""} ${disabled ? "is-disabled" : ""}`}>
      <input type="radio" name={name} value={value} checked={current === value} disabled={disabled} onChange={() => onPick(value)} />
      <span className="tb-filter__opt-text">{text}</span>
      {hint && <span className="tb-filter__opt-hint">{hint}</span>}
    </label>
  );

  return (
    <div
      className="tb-filter"
      ref={rootRef}
      /* Non-modal: Tab or Shift+Tab past either end simply moves on, and the
         panel follows focus out instead of staying open behind it. */
      onBlur={(e) => { if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) close(false); }}
    >
      <button
        ref={btnRef}
        type="button"
        className={`tb-filter__btn ${activeCount > 0 ? "is-active" : ""} ${open ? "is-open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? `${uid}-panel` : undefined}
        aria-label={label}
        title={t("reservations.filtersButton", "Filters")}
        onClick={() => setOpen((o) => !o)}
      >
        <SlidersHorizontal size={16} strokeWidth={2.1} aria-hidden="true" />
        {activeCount > 0 && <span className="tb-filter__badge" aria-hidden="true">{activeCount}</span>}
      </button>
      {open && (
        <div ref={panelRef} id={`${uid}-panel`} className="tb-filter__panel" role="dialog" aria-modal="false" aria-label={t("reservations.filtersButton", "Filters")}>
          <fieldset className="tb-filter__group">
            <legend className="tb-filter__legend">{t("reservations.qrAccessGroup", "QR access")}</legend>
            <div className="tb-filter__seg">
              {QR_OPTIONS.map(([v, k, f]) => radio(`${uid}-qr`, v, statusFilter, onStatus, t(k, f)))}
            </div>
          </fieldset>
          {showBookings && (
            <fieldset className="tb-filter__group" disabled={!bookingsReadable}>
              <legend className="tb-filter__legend">{t("reservations.bookingsLabel", "Bookings")}</legend>
              {!bookingsReadable && <p className="tb-filter__note">{t("reservations.filterUnreadable", "Bookings can't be read right now.")}</p>}
              <div className="tb-filter__list">
                {BOOKING_MAIN.map(([v, k, f]) => radio(`${uid}-bk`, v, bookingFilter, onBooking, t(k, f),
                  v === "now" && !isToday, v === "now" && !isToday ? t("reservations.todayOnly", "Today only") : null))}
              </div>
              <p className="tb-filter__sub" aria-hidden="true">{t("reservations.filterGroupStatus", "Booking status")}</p>
              <div className="tb-filter__list" role="group" aria-label={t("reservations.filterGroupStatus", "Booking status")}>
                {BOOKING_STATUS.map(([v, k, f]) => radio(`${uid}-bk`, v, bookingFilter, onBooking, t(k, f)))}
              </div>
            </fieldset>
          )}
          <div className="tb-filter__foot">
            <button type="button" className="tb-filter__reset" disabled={!canReset} onClick={() => { onReset(); close(true); }}>
              <RotateCcw size={14} strokeWidth={2.2} aria-hidden="true" />
              {t("reservations.resetView", "Reset view")}
            </button>
            <p className="tb-filter__reset-hint">{t("reservations.resetViewHint", "Clears the search and filters and returns to today.")}</p>
          </div>
        </div>
      )}
    </div>
  );
}

/* ── One booking, as a compact summary ─────────────────────────────────── */
/* Phase 129.5 — a summary sized for a two-up grid: state and party on the
   first line, the time on its own line (an overnight end keeps its date),
   the guest, then the other tables of a multi-table booking. The button's
   name carries everything, including tables beyond the "+N". */
export const LINKED_LIMIT = 2;
export function BookingEntry({ reservation, tableId, dayKey, now, timeZone, match, onOpen, labelForTable, numberForTable }) {
  const { t, phaseLabel, guests, range, tablesPhrase } = useReservationText(timeZone);
  const phase = reservationPhase(reservation, now);
  const links = linkedTables(reservation, tableId, LINKED_LIMIT);
  const when = range(reservation, dayKey);
  const otherNames = links.all.map(labelForTable).join(", ");
  const numOf = numberForTable || ((id) => labelForTable(id).replace(/^\D+/, ""));
  const linkedText = links.all.length
    ? t("reservations.withTables", "With {tables}").replace("{tables}", tablesPhrase(links.shown.map(numOf)))
    : "";
  const aria = [
    t("reservations.openLabel", "{status}: {guest}, {time}")
      .replace("{status}", phaseLabel(phase)).replace("{guest}", reservation.guestName).replace("{time}", when),
    guests(reservation.partySize),
    links.all.length ? t("reservations.alsoLabel", "Also reserves {tables}").replace("{tables}", otherNames) : "",
  ].filter(Boolean).join(". ");
  return (
    <button
      type="button"
      className={`tb-bk tb-bk--${phase} ${match ? "is-match" : ""}`}
      data-focus-key={`booking:${reservation.id}:${tableId || ""}`}
      aria-label={aria}
      onClick={() => onOpen(reservation.id)}
    >
      <span className="tb-bk__top">
        <span className="tb-bk__state">{phaseLabel(phase)}</span>
        <span className="tb-bk__party"><Users size={12} strokeWidth={2.2} aria-hidden="true" />{guests(reservation.partySize)}</span>
      </span>
      <span className="tb-bk__time">{when}</span>
      <bdi className="tb-bk__guest">{reservation.guestName}</bdi>
      {links.all.length > 0 && (
        <span className="tb-bk__links">
          <Link2 size={12} strokeWidth={2.2} aria-hidden="true" />
          <span className="tb-bk__links-text">{linkedText}</span>
          {links.more > 0 && <span className="tb-bk__links-more">{t("reservations.moreTablesShort", "+{n}").replace("{n}", links.more)}</span>}
        </span>
      )}
    </button>
  );
}

/**
 * The card's booking previews for the chosen day — at most two, side by
 * side when the card is wide enough — then "+N more" for the full list.
 * Matches lead (previewBookings), and a guest-search match is never hidden.
 */
export function CardBookings({ bookings, tableId, tableLabel, dayKey, now, timeZone, filter, ctx, guestHits, onOpen, onMore, labelForTable, numberForTable }) {
  const { t, day } = useReservationText(timeZone);
  if (!bookings || bookings.length === 0) return null;
  const { shown, hidden, isMatch } = previewBookings(bookings, { filter, ctx, guestHits });
  return (
    <div className="tb-card__bookings">
      <div className="tb-bks" role="group" aria-label={t("reservations.bookingsOnCard", "Reservations on {date}").replace("{date}", day(dayKey))}>
        {shown.map((r) => (
          <BookingEntry
            key={r.id}
            reservation={r}
            tableId={tableId}
            dayKey={dayKey}
            now={now}
            timeZone={timeZone}
            match={isMatch(r)}
            onOpen={onOpen}
            labelForTable={labelForTable}
            numberForTable={numberForTable}
          />
        ))}
        {hidden > 0 && (
          <button
            type="button"
            className="tb-bk-more"
            data-focus-key={`more:${tableId}`}
            aria-label={t("reservations.moreLabel", "Show all {n} reservations for {table}").replace("{n}", bookings.length).replace("{table}", tableLabel)}
            onClick={onMore}
          >
            {t("reservations.moreCount", "+{n} more").replace("{n}", hidden)}
          </button>
        )}
      </div>
    </div>
  );
}

/* ── Every booking of one table on one day ─────────────────────────────── */
export function DayBookingsDialog({ title, dayKey, bookings, tableId, now, timeZone, onOpen, onClose, labelForTable, numberForTable }) {
  const { t, day } = useReservationText(timeZone);
  useDialogFocus(true);
  return (
    <Modal open layered onClose={onClose} title={title} className="modal--rsv-list">
      <p className="rsv-list__day">{day(dayKey, { weekday: "long", day: "numeric", month: "long", year: "numeric" })}</p>
      <div className="rsv-list" role="group" aria-label={t("reservations.bookingsOnCard", "Reservations on {date}").replace("{date}", day(dayKey))}>
        {bookings.map((r) => (
          <BookingEntry key={r.id} reservation={r} tableId={tableId} dayKey={dayKey} now={now} timeZone={timeZone} onOpen={onOpen} labelForTable={labelForTable} numberForTable={numberForTable} />
        ))}
      </div>
    </Modal>
  );
}

/* ── One reservation: details and the actions its status allows ────────── */
/* Phase 129.5 — an identity header (guest, the state that matters now, the
   party) over ONE aligned fact table: Date, Time, Duration, Tables, then
   Phone and Notes only when they exist. The stored lifecycle is spelled out
   beside the state only where time has overtaken it ("Unresolved" is still
   Confirmed, "Past end time" is still Arrived). Stamps stay last and quiet. */
export function ReservationDetailModal({ reservation, now, timeZone, canAct, writable, onEdit, onStatus, onClose, labelForTable, isLiveTable }) {
  const { t, language, phaseLabel, guests, durationText } = useReservationText(timeZone);
  useDialogFocus(true);
  const title = t("reservations.detailTitle", "Reservation");

  if (!reservation) {
    return (
      <Modal open layered onClose={onClose} title={title} className="modal--rsv-detail">
        <p className="ad-cancel-modal__msg">{t("reservations.errNotFound", "This reservation no longer exists.")}</p>
      </Modal>
    );
  }

  const r = reservation;
  const phase = reservationPhase(r, now);
  const allowed = STATUS_TRANSITIONS[r.status] || [];
  const open = allowed.length > 0;
  const start = Date.parse(r.startAt), end = Date.parse(r.endAt);
  const startDay = dayKeyOf(timeZone, start);
  const endDay = dayKeyOf(timeZone, end);
  const arriveTooEarly = compareDayKeys(startDay, dayKeyOf(timeZone, now)) > 0;
  const started = now >= start;
  const can = (s) => canAct && writable && allowed.includes(s);
  const statusText = r.status === S.CONFIRMED ? t("reservations.statusConfirmed", "Confirmed") : phaseLabel(r.status === S.ARRIVED ? "seated" : r.status);
  /* "Upcoming" / "Booked now" already mean confirmed; only a state that
     time has overtaken ("Unresolved", "Past end time") needs the stored one. */
  const showStored = phase === "overdue" || phase === "overstay";

  const closing = [
    can(S.NO_SHOW) && started && (
      <Button key="noshow" variant="warn" icon={UserX} onClick={() => onStatus(S.NO_SHOW)}>{t("reservations.markNoShow", "No-show")}</Button>
    ),
    /* A quieter, still-red text action: it closes the booking (after a
       confirmation), so it must never look like the primary step. */
    can(S.CANCELLED) && (
      <Button key="cancel" variant="ghost" icon={XCircle} onClick={() => onStatus(S.CANCELLED)}>{t("reservations.cancelReservation", "Cancel Reservation")}</Button>
    ),
  ].filter(Boolean);
  const footer = open && canAct ? (
    <div className="rsv-detail__actions">
      {closing.length > 0 && <div className="rsv-detail__group rsv-detail__group--close">{closing}</div>}
      <div className="rsv-detail__group rsv-detail__group--main">
        <Button variant="outline" icon={Pencil} disabled={!writable} onClick={onEdit}>{t("reservations.edit", "Edit")}</Button>
        {can(S.ARRIVED) && (
          <Button icon={UserCheck} disabled={arriveTooEarly} title={arriveTooEarly ? t("reservations.errTooEarly", "Arrival can be recorded from the day of the booking.") : undefined} onClick={() => onStatus(S.ARRIVED)}>
            {t("reservations.markArrived", "Mark Arrived")}
          </Button>
        )}
        {can(S.COMPLETED) && (
          <Button icon={CheckCheck} onClick={() => onStatus(S.COMPLETED)}>{t("reservations.complete", "Complete")}</Button>
        )}
      </div>
    </div>
  ) : null;

  const stamp = (iso) => (Number.isFinite(Date.parse(iso)) ? formatDayAndClock(Date.parse(iso), language, timeZone) : "—");
  const minutes = durationMinutes(r);
  const dateText = formatDayKey(startDay, language, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const timeText = endDay === startDay
    ? `${formatClock(start, language, timeZone)} – ${formatClock(end, language, timeZone)}`
    : `${formatClock(start, language, timeZone)} – ${formatDayAndClock(end, language, timeZone)}`;
  const row = (key, label, value, extra = "") => (
    <div className={`rsv-detail__row ${extra}`} key={key}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );

  return (
    <Modal open layered onClose={onClose} title={title} className="modal--rsv-detail" footer={footer}>
      <div className="rsv-detail">
        <div className="rsv-detail__id">
          <h4 className="rsv-detail__guest"><bdi>{r.guestName}</bdi></h4>
          <div className="rsv-detail__chips">
            <span className={`rsv-phase rsv-phase--${phase}`}>{phaseLabel(phase)}</span>
            {showStored && (
              <span className="rsv-detail__stored">{t("reservations.statusIs", "Status: {status}").replace("{status}", statusText)}</span>
            )}
            <span className="rsv-detail__party"><Users size={14} strokeWidth={2.2} aria-hidden="true" />{guests(r.partySize)}</span>
          </div>
        </div>

        <dl className="rsv-detail__table">
          {row("date", t("reservations.date", "Date"), dateText)}
          {row("time", t("reservations.time", "Time"), <span className="rsv-detail__num">{timeText}</span>)}
          {minutes != null && row("dur", t("reservations.duration", "Duration"), durationText(minutes))}
          {row("tables", t("reservations.tables", "Tables"), (
            <ul className="rsv-detail__tables">
              {r.tableIds.map((id) => (
                <li key={id} className={`rsv-detail__tbl ${isLiveTable(id) ? "" : "is-gone"}`}>
                  <bdi>{labelForTable(id)}</bdi>
                  {!isLiveTable(id) && <span className="rsv-detail__tbl-tag">{t("reservations.removedTag", "Removed")}</span>}
                </li>
              ))}
            </ul>
          ))}
          {r.phone && row("phone", t("reservations.phoneLabel", "Phone"), <span dir="ltr" className="rsv-detail__phone">{r.phone}</span>)}
          {r.notes && row("notes", t("reservations.notesLabel", "Notes"), <bdi className="rsv-detail__notes">{r.notes}</bdi>, "rsv-detail__row--notes")}
        </dl>

        {!open && <p className="rsv-detail__closed">{t("reservations.closedNote", "This reservation is closed and kept for history.")}</p>}
        {open && can(S.ARRIVED) && arriveTooEarly && (
          <p className="rsv-detail__hint">{t("reservations.errTooEarly", "Arrival can be recorded from the day of the booking.")}</p>
        )}

        {(r.createdAt || r.updatedAt) && (
          <p className="rsv-detail__stamps">
            {r.createdAt && <span>{t("reservations.created", "Created")} {stamp(r.createdAt)}</span>}
            {r.updatedAt && r.updatedAt !== r.createdAt && <span>{t("reservations.updated", "Updated")} {stamp(r.updatedAt)}</span>}
          </p>
        )}
      </div>
    </Modal>
  );
}

/* ── A table that still has live bookings cannot be deleted ────────────── */
export function DeleteBlockedDialog({ tableLabel, unavailable, bookings, now, timeZone, onOpen, onClose, labelForTable, numberForTable, tableId }) {
  const { t } = useLanguage();
  useDialogFocus(true);
  return (
    <Modal
      open
      layered
      onClose={onClose}
      title={t("reservations.deleteBlockedTitle", "This table can't be deleted yet")}
      footer={<Button variant="outline" onClick={onClose} data-autofocus>{t("common.close", "Close")}</Button>}
    >
      <p className="ad-cancel-modal__msg rsv-blocked__msg">
        <AlertTriangle size={16} strokeWidth={2.1} aria-hidden="true" />
        <span>
          {unavailable
            ? t("reservations.deleteUnavailableMsg", "Reservations can't be read right now, so it isn't safe to delete this table. Nothing was changed.")
            : t("reservations.deleteBlockedMsg", "{table} has current or upcoming reservations. Move them to other tables or cancel them first.").replace("{table}", tableLabel)}
        </span>
      </p>
      {!unavailable && bookings.length > 0 && (
        <div className="rsv-list">
          {bookings.map((r) => (
            <BookingEntry key={r.id} reservation={r} tableId={tableId} dayKey={null} now={now} timeZone={timeZone} onOpen={onOpen} labelForTable={labelForTable} numberForTable={numberForTable} />
          ))}
        </div>
      )}
    </Modal>
  );
}
