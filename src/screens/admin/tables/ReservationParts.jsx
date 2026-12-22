import { useRef } from "react";
import {
  CalendarDays, ChevronLeft, ChevronRight, ChevronDown, CalendarCheck, Users, Link2, Pencil,
  UserCheck, CheckCheck, XCircle, UserX, Phone, StickyNote, Clock, AlertTriangle,
} from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { formatCounted } from "../../../i18n/counts.js";
import {
  dayKeyOf, formatClock, formatDayKey, formatDayAndClock, compareDayKeys,
} from "../../../lib/reservationTime.js";
import { reservationPhase, reservationMatchesFilter, linkedTables, durationMinutes } from "../../../lib/reservationFilters.js";
import { RESERVATION_STATUS as S, STATUS_TRANSITIONS } from "../../../lib/reservationStore.js";

/* ═══════════════════════════════════════════════════════════════════════════
   Reservation pieces for Tables & Access (Phase 129.3).

   Everything here READS. The only writes happen in the screen, through
   src/lib/reservationData.js, and only after a staff member presses a
   button that says what it does.
   ═══════════════════════════════════════════════════════════════════════ */

export const PREVIEW_LIMIT = 2;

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

/* ── Toolbar: one day, with Previous / Next / Today ───────────────────── */
export function DateControl({ dayKey, isToday, onChange, onToday, onStep }) {
  const { t, language } = useLanguage();
  const inputRef = useRef(null);
  /* Back / forward in reading order. global.css already mirrors every
     lucide chevron under [dir="rtl"], so no swap here. */
  const Prev = ChevronLeft;
  const Next = ChevronRight;
  return (
    <div className="tb-date" role="group" aria-label={t("reservations.date", "Date")}>
      <button type="button" className="tb-date__step" onClick={() => onStep(-1)} aria-label={t("reservations.prevDay", "Previous day")} title={t("reservations.prevDay", "Previous day")}>
        <Prev size={16} strokeWidth={2.2} aria-hidden="true" />
      </button>
      <label className={`tb-date__pick ${isToday ? "" : "is-set"}`}>
        <CalendarDays size={15} strokeWidth={2.1} aria-hidden="true" className="tb-date__icon" />
        <span className="tb-date__value" aria-hidden="true">
          {isToday && <span className="tb-date__rel">{t("reservations.today", "Today")}</span>}
          <span>{formatDayKey(dayKey, language, { weekday: "short", day: "numeric", month: "short" })}</span>
        </span>
        <input
          ref={inputRef}
          type="date"
          className="tb-date__input"
          value={dayKey}
          aria-label={t("reservations.chooseDate", "Choose date")}
          onClick={(e) => { try { e.currentTarget.showPicker?.(); } catch { /* not supported */ } }}
          onChange={(e) => { if (e.target.value) onChange(e.target.value); }}
        />
      </label>
      <button type="button" className="tb-date__step" onClick={() => onStep(1)} aria-label={t("reservations.nextDay", "Next day")} title={t("reservations.nextDay", "Next day")}>
        <Next size={16} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {!isToday && (
        <button type="button" className="tb-date__today" onClick={onToday}>
          {t("reservations.today", "Today")}
        </button>
      )}
    </div>
  );
}

/* ── Toolbar: the booking filter, a labelled pill over a native select ─── */
export function BookingFilterPick({ value, onChange, isToday, disabled }) {
  const { t } = useLanguage();
  const main = [
    ["all", t("reservations.filterAll", "All tables")],
    ["booked", t("reservations.filterBooked", "With bookings")],
    ["free", t("reservations.filterFree", "No bookings")],
    ["now", isToday ? t("reservations.filterNow", "Booked now") : t("reservations.filterNowTodayOnly", "Booked now (today only)")],
  ];
  const statuses = [
    ["arrived", t("reservations.filterArrived", "Arrived")],
    ["completed", t("reservations.filterCompleted", "Completed")],
    ["cancelled", t("reservations.filterCancelled", "Cancelled")],
    ["noShow", t("reservations.filterNoShow", "No-show")],
  ];
  const current = [...main, ...statuses].find(([v]) => v === value)?.[1] ?? main[0][1];
  return (
    <label className={`tb-pick ${value !== "all" ? "is-set" : ""} ${disabled ? "is-disabled" : ""}`}>
      <CalendarCheck size={15} strokeWidth={2.1} aria-hidden="true" className="tb-pick__icon" />
      <span className="tb-pick__label" aria-hidden="true">{t("reservations.bookingsLabel", "Bookings")}</span>
      <span className="tb-pick__value" aria-hidden="true">{current}</span>
      <ChevronDown className="tb-pick__chev" size={14} strokeWidth={2.2} aria-hidden="true" />
      <select
        className="tb-pick__select"
        value={value}
        disabled={disabled}
        aria-label={t("reservations.bookingFilter", "Filter by bookings")}
        onChange={(e) => onChange(e.target.value)}
      >
        {main.map(([v, text]) => (
          <option key={v} value={v} disabled={v === "now" && !isToday}>{text}</option>
        ))}
        <optgroup label={t("reservations.filterGroupStatus", "Booking status")}>
          {statuses.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
        </optgroup>
      </select>
    </label>
  );
}

/* ── One booking, as a compact button ──────────────────────────────────── */
/* Phase 129.4 — the guest leads the second line, the whole party is spelled
   out ("8 guests"), and the other tables of a multi-table booking are named
   ("With Table 5", "With Tables 2, 5 +1") — the full list is in the details. */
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
      <span className="tb-bk__line">
        <span className="tb-bk__state">{phaseLabel(phase)}</span>
        <span className="tb-bk__time">{when}</span>
      </span>
      <span className="tb-bk__line tb-bk__line--sub">
        <bdi className="tb-bk__guest">{reservation.guestName}</bdi>
        <span className="tb-bk__party"><Users size={12} strokeWidth={2.2} aria-hidden="true" />{guests(reservation.partySize)}</span>
      </span>
      {links.all.length > 0 && (
        <span className="tb-bk__line tb-bk__links">
          <Link2 size={12} strokeWidth={2.2} aria-hidden="true" />
          <span className="tb-bk__links-text">{linkedText}</span>
          {links.more > 0 && <span className="tb-bk__links-more">{t("reservations.moreTablesShort", "+{n}").replace("{n}", links.more)}</span>}
        </span>
      )}
    </button>
  );
}

/**
 * The card's booking list for the chosen day: up to PREVIEW_LIMIT entries,
 * then "+N more" which opens the full list. Matches come first — a status
 * filter's matches, and (Phase 129.4) every booking whose guest matches the
 * page search, even one that would otherwise sit behind "+N more".
 */
export function CardBookings({ bookings, tableId, tableLabel, dayKey, now, timeZone, filter, ctx, guestHits, onOpen, onMore, labelForTable, numberForTable }) {
  const { t, day } = useReservationText(timeZone);
  if (!bookings || bookings.length === 0) return null;
  const narrowing = filter !== "all" && filter !== "free";
  const hitIds = guestHits && guestHits.length ? new Set(guestHits.map((r) => r.id)) : null;
  const isMatch = (r) => (hitIds ? hitIds.has(r.id) : narrowing && reservationMatchesFilter(r, filter, ctx));
  let shown;
  if (hitIds) {
    /* Every guest match is shown; the rest of the preview keeps time order. */
    const hits = bookings.filter((r) => hitIds.has(r.id));
    const rest = bookings.filter((r) => !hitIds.has(r.id));
    shown = [...hits, ...rest.slice(0, Math.max(0, PREVIEW_LIMIT - hits.length))];
    if (bookings.length <= PREVIEW_LIMIT + 1) shown = [...hits, ...rest];
  } else {
    const ordered = narrowing
      ? [...bookings.filter((r) => reservationMatchesFilter(r, filter, ctx)), ...bookings.filter((r) => !reservationMatchesFilter(r, filter, ctx))]
      : bookings;
    /* Truncating: keep chronological order, but start the window at the first
       booking still open (confirmed or arrived), so a finished lunch never
       hides the table that is seated now. The full day is one click away. */
    shown = ordered;
    if (ordered.length > PREVIEW_LIMIT + 1) {
      let from = narrowing ? 0 : ordered.findIndex((r) => r.status === S.CONFIRMED || r.status === S.ARRIVED);
      if (from < 0) from = ordered.length - PREVIEW_LIMIT;
      from = Math.min(from, ordered.length - PREVIEW_LIMIT);
      shown = ordered.slice(from, from + PREVIEW_LIMIT);
    }
  }
  const hidden = bookings.length - shown.length;
  return (
    <div className="tb-card__bookings" role="group" aria-label={t("reservations.bookingsOnCard", "Reservations on {date}").replace("{date}", day(dayKey))}>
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
  const start = Date.parse(r.startAt);
  const startDay = dayKeyOf(timeZone, start);
  const arriveTooEarly = compareDayKeys(startDay, dayKeyOf(timeZone, now)) > 0;
  const started = now >= start;
  const can = (s) => canAct && writable && allowed.includes(s);
  const statusText = r.status === S.CONFIRMED ? t("reservations.statusConfirmed", "Confirmed") : phaseLabel(r.status === S.ARRIVED ? "seated" : r.status);

  /* Two groups: closing actions hold the start edge, Edit and the forward
     step hold the end. When the row is too narrow the main group stays on
     top (wrap-reverse) and the closing actions drop below it. */
  const closing = [
    can(S.NO_SHOW) && started && (
      <Button key="noshow" variant="warn" icon={UserX} onClick={() => onStatus(S.NO_SHOW)}>{t("reservations.markNoShow", "No-show")}</Button>
    ),
    /* Phase 129.4 — a quieter, still-red text action: it closes the booking
       (after a confirmation), so it must never look like the primary step. */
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

  return (
    <Modal open layered onClose={onClose} title={title} className="modal--rsv-detail" footer={footer}>
      <div className="rsv-detail">
        <div className="rsv-detail__head">
          <span className={`rsv-phase rsv-phase--${phase}`}>{phaseLabel(phase)}</span>
          <h4 className="rsv-detail__guest"><bdi>{r.guestName}</bdi></h4>
          <p className="rsv-detail__party"><Users size={14} strokeWidth={2.2} aria-hidden="true" />{guests(r.partySize)}</p>
        </div>

        <dl className="rsv-detail__facts">
          <div className="rsv-detail__fact">
            <dt><Clock size={14} strokeWidth={2.2} aria-hidden="true" />{t("reservations.when", "When")}</dt>
            <dd>
              {formatDayAndClock(start, language, timeZone)}{" – "}
              {dayKeyOf(timeZone, Date.parse(r.endAt)) === startDay
                ? formatClock(Date.parse(r.endAt), language, timeZone)
                : formatDayAndClock(Date.parse(r.endAt), language, timeZone)}
              {minutes != null && (
                <span className="rsv-detail__dur">{t("reservations.durationValue", "Duration: {d}").replace("{d}", durationText(minutes))}</span>
              )}
            </dd>
          </div>
          <div className="rsv-detail__fact">
            <dt><Link2 size={14} strokeWidth={2.2} aria-hidden="true" />{t("reservations.tables", "Tables")}</dt>
            <dd>
              <ul className="rsv-detail__tables">
                {r.tableIds.map((id) => (
                  <li key={id} className={`rsv-tchip ${isLiveTable(id) ? "" : "rsv-tchip--gone"}`}>
                    <bdi>{labelForTable(id)}</bdi>
                    {!isLiveTable(id) && <span className="rsv-tchip__tag">{t("reservations.removedTag", "Removed")}</span>}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
          <div className="rsv-detail__fact">
            <dt>{t("reservations.status", "Status")}</dt>
            <dd>{statusText}</dd>
          </div>
          {r.phone && (
            <div className="rsv-detail__fact">
              <dt><Phone size={14} strokeWidth={2.2} aria-hidden="true" />{t("reservations.phoneLabel", "Phone")}</dt>
              <dd dir="ltr" className="rsv-detail__phone">{r.phone}</dd>
            </div>
          )}
          {r.notes && (
            <div className="rsv-detail__fact rsv-detail__fact--wide">
              <dt><StickyNote size={14} strokeWidth={2.2} aria-hidden="true" />{t("reservations.notesLabel", "Notes")}</dt>
              <dd className="rsv-detail__notes"><bdi>{r.notes}</bdi></dd>
            </div>
          )}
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
