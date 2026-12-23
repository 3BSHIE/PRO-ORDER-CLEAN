import { useState, useEffect, useMemo, useRef, useId } from "react";
import { X, AlertTriangle, Check, Users, CalendarClock, LayoutGrid, UserRound, Ban, ChevronDown } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import MenuSearchField from "../../../components/menu/MenuSearchField.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { registerNavigationGuard } from "../../../lib/navigationGuard.js";
import { useLanguage } from "../../../i18n/useLanguage.js";
import {
  dayKeyOf, timeKeyOf, addDays, compareDayKeys, formatClock, formatDayKey,
} from "../../../lib/reservationTime.js";
import { validateReservationInput, START_GRACE_MINUTES, LIMITS } from "../../../lib/reservationData.js";
import { tableAvailability, normalizeQuery } from "../../../lib/reservationFilters.js";
import {
  DEFAULT_DURATION_MINUTES, durationChoices, scheduleOfRecord, resolveSchedule, editSessionStatus,
} from "../../../lib/reservationSchedule.js";
import { DiscardDialog } from "./TableDialogs.jsx";
import { useReservationText } from "./ReservationParts.jsx";
import { ReservationDateField, ReservationTimeField } from "./ReservationPickers.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   ReservationEditor — Phase 129.3; full-screen workspace since 129.4;
   made efficient in Phase 129.5. ONE editor for a new booking and for
   correcting an open one.

   Shell: the Product Editor's workspace (fixed title bar, fixed Save /
   Cancel bar) on its own scoped class — no shared rule changes.

   Layout (129.5): booking information on one side — Schedule (Date ·
   Reservation time · Estimated duration, in one row) with Guest directly
   under it at its natural height — and the table picker on the other, its
   head (title, availability, selection, search) fixed and ONLY its tile
   grid scrolling. Narrow or short screens use one column in the order
   schedule → tables → guest with ordinary body scrolling.

   Time model: date + start + a chosen duration. The end is derived
   (reservationSchedule.resolveSchedule), the same interval for the preview
   and for the save. An edit that leaves the schedule alone resubmits the
   ORIGINAL instants; a stored length that is not a preset stays offered.

   Draft safety (129.5 §6): the screen hands over the record as it was when
   Edit was opened and, separately, whatever storage says now. The form is
   initialised once and never re-derived from the live list, so a store
   that becomes unreadable, a vanished record or a newer revision changes
   only what may be SAVED — never what has been typed.

   The editor never writes. It calls onSave(payload, baseRevision) and shows
   whatever the data layer answers — the data layer re-reads storage and is
   all-or-nothing.
   ═══════════════════════════════════════════════════════════════════════ */

function minutesOf(timeKey) {
  const [h, m] = timeKey.split(":").map(Number);
  return h * 60 + m;
}
function timeOfMinutes(total) {
  const m = ((total % 1440) + 1440) % 1440;
  return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
}

/** Next quarter hour after `now` at the restaurant, as {day, time}. */
function nextSlot(timeZone, now) {
  const day = dayKeyOf(timeZone, now);
  const mins = minutesOf(timeKeyOf(timeZone, now));
  const slot = Math.ceil((mins + 1) / 15) * 15;
  return slot >= 1440 ? { day: addDays(day, 1), time: "00:00" } : { day, time: timeOfMinutes(slot) };
}

function formOfRecord(record, timeZone) {
  const sched = scheduleOfRecord(record, timeZone);
  return {
    tableIds: [...record.tableIds],
    guestName: record.guestName,
    partySize: String(record.partySize),
    phone: record.phone || "",
    notes: record.notes || "",
    day: sched ? sched.day : dayKeyOf(timeZone, Date.now()),
    time: sched ? sched.time : "19:00",
    duration: sched ? sched.duration : DEFAULT_DURATION_MINUTES,
  };
}

function newForm({ defaultDay, timeZone, now }) {
  const today = dayKeyOf(timeZone, now);
  const slot = nextSlot(timeZone, now);
  const isToday = compareDayKeys(defaultDay, today) === 0;
  return {
    tableIds: [],
    guestName: "", partySize: "", phone: "", notes: "",
    day: isToday ? slot.day : defaultDay,
    time: isToday ? slot.time : "19:00",
    duration: DEFAULT_DURATION_MINUTES,
  };
}

export default function ReservationEditor({
  reservation, live = null, defaultDay, timeZone, tables, tablesReadable = true, reservations, readable = true,
  isLiveTable, labelForTable, numberForTable, onSave, onClose, fallbackFocus, returnFocus,
}) {
  const { t, language } = useLanguage();
  const { range, durationText, guests } = useReservationText(timeZone);
  const isNew = !reservation;
  const uid = useId();
  const ids = {
    guest: `${uid}-guest`, party: `${uid}-party`, phone: `${uid}-phone`, notes: `${uid}-notes`,
    day: `${uid}-day`, time: `${uid}-time`, dur: `${uid}-dur`,
    tables: `${uid}-tables`, tsearch: `${uid}-tsearch`,
    hSched: `${uid}-h-sched`, hTables: `${uid}-h-tables`, hGuest: `${uid}-h-guest`,
  };

  /* Captured ONCE: the record as opened, its schedule and its revision.
     Later refreshes of the live list never reset these (only an explicit
     "Load latest version" does). */
  const [base, setBase] = useState(() => (reservation
    ? { id: reservation.id, revision: reservation.revision, schedule: scheduleOfRecord(reservation, timeZone) }
    : null));
  const openedAt = useRef(Date.now()).current;
  const [form, setForm] = useState(() => (reservation
    ? formOfRecord(reservation, timeZone)
    : newForm({ defaultDay, timeZone, now: openedAt })));
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [conflicts, setConflicts] = useState([]);
  const [tableQuery, setTableQuery] = useState("");
  const [showDiscard, setShowDiscard] = useState(false);
  const [selOpen, setSelOpen] = useState(false);
  /* Phase 129.5a — which in-app picker is open: "day" | "time" | null (one at a time). */
  const [pick, setPick] = useState(null);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  useDialogFocus(true, { fallback: fallbackFocus });
  /* Opened from a dialog that closed in the same render (Edit in the
     reservation details): hand focus back to the booking that started it. */
  const returnRef = useRef(returnFocus);
  returnRef.current = returnFocus;
  useEffect(() => () => {
    requestAnimationFrame(() => {
      const a = document.activeElement;
      if (a && a !== document.body && a.isConnected) return;
      const el = returnRef.current?.() || fallbackFocus?.();
      if (el && typeof el.focus === "function") el.focus({ preventScroll: true });
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    /* A text field would open the on-screen keyboard over the workspace on
       touch devices, so there the dialog itself keeps focus. */
    const fine = typeof window.matchMedia !== "function" || window.matchMedia("(pointer: fine)").matches;
    if (!fine) return undefined;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(ids.day)?.focus({ preventScroll: true });
    }));
    return () => cancelAnimationFrame(frame);
  }, []); // once, on open

  /* ── the edit session against live storage (129.5 §6) ─────────────── */
  const session = isNew ? (readable ? "ok" : "unavailable") : editSessionStatus(base, { readable, live });
  const canSave = session === "ok" && tablesReadable;

  /* ── derived time: one interval for preview AND save ───────────────── */
  const sched = resolveSchedule({ timeZone, day: form.day, time: form.time, duration: form.duration, original: base?.schedule || null });
  const startMs = sched.ok ? sched.startMs : NaN;
  const endMs = sched.ok ? sched.endMs : NaN;
  const endDay = Number.isFinite(endMs) ? dayKeyOf(timeZone, endMs) : "";
  const today = dayKeyOf(timeZone, Date.now());
  const pastDay = isNew && compareDayKeys(form.day, today) < 0;
  const choices = useMemo(() => durationChoices(base?.schedule?.duration ?? null), [base]);

  /* Availability: never "free" unless reservations AND tables are readable. */
  const liveIds = useMemo(() => tables.map((tb) => tb.id), [tables]);
  const avail = useMemo(() => tableAvailability(reservations, [...new Set([...liveIds, ...form.tableIds])], {
    startMs, endMs, excludeId: base?.id ?? null, readable: readable && tablesReadable,
  }), [reservations, liveIds, form.tableIds, startMs, endMs, base, readable, tablesReadable]);
  const scheduleKnown = readable && tablesReadable && Number.isFinite(endMs);

  /* ── dirty / discard (the Product Editor's contract) ─────────────────── */
  const signature = JSON.stringify(form);
  const initialSignature = useRef(signature);
  const isDirty = signature !== initialSignature.current;

  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  function requestClose() {
    if (savingRef.current || showDiscard) return;
    if (isDirty) { setShowDiscard(true); return; }
    onClose();
  }
  const pendingNavRef = useRef(null);
  useEffect(() => registerNavigationGuard((proceed) => {
    if (!isDirty) return false;
    if (pendingNavRef.current) return true;
    pendingNavRef.current = proceed;
    setShowDiscard(true);
    return true;
  }, isDirty), [isDirty]);
  function resolveDiscard(discard) {
    setShowDiscard(false);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;
    if (!discard) return;
    onClose();
    if (pending) pending();
  }

  /* ── messages ────────────────────────────────────────────────────────── */
  const FIELD = {
    tables_required: t("reservations.errTablesRequired", "Choose at least one table."),
    tables_invalid: t("reservations.errTablesRequired", "Choose at least one table."),
    tables_duplicate: t("reservations.errTablesRequired", "Choose at least one table."),
    tables_too_many: t("reservations.errTablesRequired", "Choose at least one table."),
    guest_required: t("reservations.errGuestRequired", "Enter the guest's name."),
    guest_too_long: t("reservations.errGuestLong", "Use 80 characters or fewer."),
    party_invalid: t("reservations.errParty", "Enter the number of guests (1 to 999)."),
    phone_invalid: t("reservations.errPhone", "Use digits, spaces, brackets, + or - (3 to 20 digits)."),
    notes_too_long: t("reservations.errNotes", "Notes can be up to 500 characters."),
    time_invalid: t("reservations.errTime", "Enter a valid date and start time."),
    duration: t("reservations.errDuration", "A booking lasts between 1 minute and 24 hours."),
    end_before_start: t("reservations.errDuration", "A booking lasts between 1 minute and 24 hours."),
    duration_too_long: t("reservations.errDuration", "A booking lasts between 1 minute and 24 hours."),
    start_in_past: t("reservations.errStartPast", "Reservations can be made for now or later. Choose a current or future date and time."),
    end_in_past: t("reservations.errEndPast", "This booking would already be over. Choose a later time."),
    too_far_ahead: t("reservations.errFarAhead", "Choose a date within the next two years."),
    nonexistent: t("reservations.errNonexistent", "That time doesn't exist on this date because the clocks change. Choose another time."),
    ambiguous: t("reservations.errAmbiguous", "That time happens twice on this date because the clocks change. Choose another time."),
  };
  const FORM = {
    storage_unavailable: t("reservations.errStorage", "Saved reservations can't be read right now, so nothing was saved."),
    tables_unavailable: t("reservations.errTablesUnavailable", "Saved table data can't be read right now, so nothing was saved."),
    unknown_tables: t("reservations.errUnknownTables", "A selected table no longer exists. Remove it and try again."),
    ambiguous_tables: t("reservations.errAmbiguousTables", "A selected table can't be identified safely, so nothing was saved."),
    write_failed: t("reservations.errWrite", "The reservation could not be saved. Your details are still here. Try again."),
    not_found: t("reservations.errNotFound", "This reservation no longer exists."),
    read_only: t("reservations.errReadOnly", "This reservation is closed and can no longer be edited."),
    conflict: t("reservations.errConflict", "A selected table is already booked at this time. Nothing was saved. Choose another time or table, or change the other booking first."),
    stale: t("reservations.errStale", "This reservation was changed after you opened it, so your edits were not saved. They are still here."),
  };
  /* The standing condition of this session — shown for as long as it lasts. */
  const SESSION = {
    unavailable: t("reservations.editUnavailable", "Saved reservations can't be read right now. Your changes are kept here, but nothing can be saved until they can be read again."),
    missing: t("reservations.editMissing", "This reservation no longer exists, so these changes can't be saved. They're still shown so you can copy them."),
    stale: t("reservations.editStale", "This reservation was changed somewhere else. Your changes are kept and haven't been saved. Load the latest version to continue."),
  };
  const sessionNote = !isNew && session !== "ok" ? SESSION[session]
    : isNew && !readable ? SESSION.unavailable
      : !tablesReadable ? t("reservations.editTablesUnavailable", "Saved table data can't be read right now, so nothing can be saved until it can.")
        : null;

  function buildPayload() {
    return {
      tableIds: form.tableIds,
      guestName: form.guestName,
      partySize: form.partySize,
      phone: form.phone,
      notes: form.notes,
      startAt: Number.isFinite(startMs) ? new Date(startMs).toISOString() : "",
      endAt: Number.isFinite(endMs) ? new Date(endMs).toISOString() : "",
    };
  }

  function focusFirst(errs) {
    const order = [["time", ids.time], ["tableIds", ids.tsearch], ["guestName", ids.guest], ["partySize", ids.party], ["phone", ids.phone], ["notes", ids.notes]];
    const hit = order.find(([k]) => errs[k]);
    if (hit) document.getElementById(hit[1])?.focus();
  }

  async function handleSubmit() {
    if (savingRef.current) return;
    setFormError(null);
    setConflicts([]);
    /* A session that can't be trusted never reaches the data layer. */
    if (!canSave) {
      /* The standing banner already says why; point to it rather than
         repeating it, and announce it again. */
      const banner = document.getElementById(`${uid}-session`);
      if (banner) {
        banner.focus({ preventScroll: false });
        banner.setAttribute("role", "status");
        requestAnimationFrame(() => banner.setAttribute("role", "alert"));
      } else {
        setFormError(FORM.storage_unavailable);
      }
      return;
    }
    /* A selected table that no longer exists stays selected and flagged;
       staff remove it themselves — it is never dropped or saved silently. */
    if (ghostIds.length > 0) {
      setFormError(FORM.unknown_tables);
      return;
    }
    const errs = {};
    if (!sched.ok) errs.time = sched.reason === "invalid" ? "time_invalid" : sched.reason;
    const v = validateReservationInput(buildPayload());
    if (!v.ok) Object.assign(errs, v.errors, errs.time ? { time: errs.time } : {});
    if (!errs.time && isNew && Number.isFinite(startMs) && startMs < Date.now() - START_GRACE_MINUTES * 60000) errs.time = "start_in_past";
    if (Object.keys(errs).length) { setErrors(errs); focusFirst(errs); return; }
    setErrors({});
    savingRef.current = true;
    setIsSaving(true);
    try {
      const result = await onSave(v.value, base?.revision ?? null);
      if (!result || result.ok) return;
      if (result.reason === "invalid") { setErrors(result.errors || {}); focusFirst(result.errors || {}); return; }
      if (result.reason === "conflict") setConflicts(result.conflicts || []);
      setFormError(FORM[result.reason] || FORM.write_failed);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setIsSaving(false);
    }
  }

  /* Explicit, never automatic: replace the draft with the newer record. */
  function loadLatest() {
    if (!live) return;
    const next = formOfRecord(live, timeZone);
    setForm(next);
    initialSignature.current = JSON.stringify(next);
    setBase({ id: live.id, revision: live.revision, schedule: scheduleOfRecord(live, timeZone) });
    setFormError(null);
    setConflicts([]);
    setErrors({});
  }

  /* ── tables ──────────────────────────────────────────────────────────── */
  const q = normalizeQuery(tableQuery);
  const matchesQ = (tb) => !q || String(tb.tableNumber ?? "").includes(q) || normalizeQuery(tb.displayName).includes(q);
  /* Selected ids with no live table (deleted, or tables unreadable) stay as
     flagged tiles first — a selection is never dropped silently. */
  const ghostIds = form.tableIds.filter((id) => !liveIds.includes(id));
  const listed = tables.filter(matchesQ);
  const clearTimeError = () => { if (errors.time) setErrors((e) => ({ ...e, time: undefined })); };
  const toggleTable = (id) => {
    const on = form.tableIds.includes(id);
    /* A free or unknown table can be added; a booked one only removed. */
    if (!on && avail.get(id)?.state === "conflict") return;
    set({ tableIds: on ? form.tableIds.filter((x) => x !== id) : [...form.tableIds, id] });
    if (errors.tableIds) setErrors((e) => ({ ...e, tableIds: undefined }));
  };

  const err = (k) => (errors[k] ? FIELD[errors[k]] || FIELD.time_invalid : null);
  const liveTimeError = !sched.ok ? FIELD[sched.reason === "invalid" ? "time_invalid" : sched.reason] : null;
  const timeError = err("time") || liveTimeError;

  /* Selected tables booked at this time — the live preview, plus anything
     the last save was refused on (fresher than the preview). */
  const conflictRows = [];
  const seenRows = new Set();
  const pushRow = (id, c) => {
    const key = `${c.id || c.reservationId}:${id}`;
    if (!form.tableIds.includes(id) || seenRows.has(key)) return;
    seenRows.add(key);
    conflictRows.push({ key, id, c });
  };
  for (const c of conflicts) for (const id of c.tableIds) pushRow(id, c);
  if (scheduleKnown) for (const id of form.tableIds) for (const c of avail.get(id)?.conflicts || []) pushRow(id, c);

  const freeCount = scheduleKnown ? tables.filter((tb) => avail.get(tb.id)?.state === "free").length : 0;
  const availSummary = !readable || !tablesReadable
    ? t("reservations.availUnreadable", "Availability can't be checked right now. No table is shown as free.")
    : !scheduleKnown
      ? t("reservations.availUnknown", "Set a valid date and time to see which tables are free.")
      : t("reservations.availSummary", "Free at this time: {n} of {total}").replace("{n}", freeCount).replace("{total}", tables.length);

  const endsText = Number.isFinite(endMs)
    ? (endDay !== form.day
      ? t("reservations.endsNextDay", "Ends {date} at {time}")
        .replace("{date}", formatDayKey(endDay, language)).replace("{time}", formatClock(endMs, language, timeZone))
      : t("reservations.endsSameDay", "Ends at {time}").replace("{time}", formatClock(endMs, language, timeZone)))
    : "";

  const numOf = (id) => numberForTable?.(id) ?? labelForTable(id).replace(/^\D+/, "");
  const SEL_SHOWN = 4;
  const selNums = form.tableIds.slice(0, SEL_SHOWN).map(numOf).join(language === "ar" ? "، " : ", ");
  const selMore = form.tableIds.length - SEL_SHOWN;

  /* The selected-tables list: a small anchored panel, so tables hidden by the
     search can be seen and removed without a permanent chip row. */
  const selRef = useRef(null);
  const selBtnRef = useRef(null);
  useEffect(() => {
    if (!selOpen) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); setSelOpen(false); selBtnRef.current?.focus(); } };
    const onDown = (e) => { if (selRef.current && !selRef.current.contains(e.target)) setSelOpen(false); };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    return () => { document.removeEventListener("keydown", onKey, true); document.removeEventListener("mousedown", onDown); };
  }, [selOpen]);
  useEffect(() => { if (form.tableIds.length === 0) setSelOpen(false); }, [form.tableIds.length]);

  function tile(id, tb) {
    const on = form.tableIds.includes(id);
    const gone = !tb;
    const a = avail.get(id) || { state: "unknown", conflicts: [] };
    const booked = a.state === "conflict";
    const blocked = booked && !on; // cannot be added at this time
    const name = tb ? String(tb.displayName || "").trim() : "";
    const showName = name && !new RegExp(`^table\\s+${tb.tableNumber}$`, "i").test(name);
    const when = booked ? range(a.conflicts[0], form.day) : "";
    const stateText = gone
      ? (tablesReadable ? t("reservations.removedTag", "Removed") : t("reservations.tileUnavailable", "Can't be checked"))
      : booked
        ? t("reservations.availBooked", "Booked {range}").replace("{range}", when)
        : a.state === "free" ? t("reservations.availFree", "Free") : "";
    const reasonId = `${uid}-r-${id}`;
    const num = tb ? tb.tableNumber : numOf(id);
    return (
      <label
        key={id}
        className={`rsv-tile ${on ? "is-on" : ""} ${booked ? "is-booked" : ""} ${blocked ? "is-blocked" : ""} ${a.state === "free" ? "is-free" : ""} ${gone ? "is-gone" : ""}`}
      >
        <input
          type="checkbox"
          className="rsv-tile__box"
          checked={on}
          disabled={blocked || (gone && !on)}
          aria-label={`${labelForTable(id)}${showName ? `, ${name}` : ""}`}
          aria-describedby={stateText || tb?.isActive === false ? reasonId : undefined}
          onChange={() => toggleTable(id)}
        />
        <span className="rsv-tile__head" aria-hidden="true">
          <span className="rsv-tile__num" dir="ltr">{num}</span>
          <span className="rsv-tile__check">
            {on ? (booked ? <AlertTriangle size={11} strokeWidth={2.6} /> : <Check size={11} strokeWidth={3} />) : blocked ? <Ban size={12} strokeWidth={2.4} /> : null}
          </span>
        </span>
        {showName && <bdi className="rsv-tile__name" dir="auto" aria-hidden="true">{name}</bdi>}
        {(stateText || tb?.isActive === false) && (
          <span id={reasonId} className="rsv-tile__meta">
            {stateText && <span className="rsv-tile__state">{stateText}</span>}
            {tb?.isActive === false && <span className="rsv-tile__tag">{t("reservations.inactiveTag", "QR inactive")}</span>}
          </span>
        )}
      </label>
    );
  }

  return (
    <>
      <Modal
        open
        layered
        onClose={requestClose}
        title={isNew ? t("reservations.newTitle", "Reserve Table") : t("reservations.editTitle", "Edit Reservation")}
        className="modal--rsv-ws"
        footer={
          <>
            <Button variant="ghost" disabled={isSaving} onClick={requestClose}>{t("common.cancel", "Cancel")}</Button>
            <Button disabled={isSaving} onClick={handleSubmit}>
              {isSaving ? t("common.saving", "Saving…") : t("reservations.saveReservation", "Save Reservation")}
            </Button>
          </>
        }
      >
        <div
          className="rsv-ws"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "checkbox" && e.target.type !== "radio"
              && e.target.id !== ids.tsearch && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        >
          {(sessionNote || formError) && (
            <div className="rsv-ws__banner">
              {sessionNote && (
                <div id={`${uid}-session`} tabIndex={-1} className="tb-ed__error rsv-ed__error rsv-ws__session" role="alert">
                  <p className="rsv-ed__error-text">{sessionNote}</p>
                  {session === "stale" && live && (
                    <Button variant="outline" size="sm" onClick={loadLatest}>{t("reservations.staleReload", "Load latest version")}</Button>
                  )}
                </div>
              )}
              {formError && formError !== sessionNote && (
                <div className="tb-ed__error rsv-ed__error" role="alert">
                  <p className="rsv-ed__error-text">{formError}</p>
                </div>
              )}
            </div>
          )}

          <div className="rsv-ws__info">
            {/* ── Schedule: Date · Reservation time · Estimated duration ── */}
            <section className="rsv-ws__sec rsv-ws__sched" aria-labelledby={ids.hSched}>
              <h4 id={ids.hSched} className="mm-section-title rsv-ws__title">
                <CalendarClock size={16} strokeWidth={2} aria-hidden="true" />
                {t("reservations.scheduleHeading", "Schedule")}
              </h4>
              <div className="rsv-ws__when">
                <div className="field rsv-ws__f-day">
                  <label className="field__label" id={`${ids.day}-label`} htmlFor={ids.day}>{t("reservations.date", "Date")}</label>
                  <ReservationDateField
                    id={ids.day}
                    labelId={`${ids.day}-label`}
                    describedBy={`${ids.time}-msg`}
                    invalid={!!timeError}
                    value={form.day}
                    todayKey={today}
                    open={pick === "day"}
                    onOpen={() => { setSelOpen(false); setPick("day"); }}
                    onClose={() => setPick((p) => (p === "day" ? null : p))}
                    onChange={(day) => { set({ day }); clearTimeError(); }}
                  />
                </div>
                <div className="field rsv-ws__f-time">
                  <label className="field__label" id={`${ids.time}-label`} htmlFor={ids.time}>{t("reservations.reservationTime", "Reservation time")}</label>
                  <ReservationTimeField
                    id={ids.time}
                    labelId={`${ids.time}-label`}
                    describedBy={`${ids.time}-msg`}
                    invalid={!!timeError}
                    value={form.time}
                    open={pick === "time"}
                    onOpen={() => { setSelOpen(false); setPick("time"); }}
                    onClose={() => setPick((p) => (p === "time" ? null : p))}
                    onChange={(time) => { set({ time }); clearTimeError(); }}
                  />
                </div>
                <div className="field rsv-ws__f-dur">
                  <span className="field__label" id={ids.dur}>{t("reservations.estDuration", "Estimated duration")}</span>
                  <div className="rsv-dur" role="radiogroup" aria-labelledby={ids.dur} aria-describedby={`${ids.time}-msg`}>
                    {choices.map(({ minutes, legacy }) => (
                      <label key={minutes} className={`rsv-dur__opt ${form.duration === minutes ? "is-on" : ""} ${legacy ? "is-legacy" : ""}`}
                        title={legacy ? t("reservations.durationCurrent", "Current length of this booking") : undefined}>
                        <input
                          type="radio"
                          name={`${uid}-dur`}
                          value={minutes}
                          checked={form.duration === minutes}
                          aria-label={legacy
                            ? `${durationText(minutes)} — ${t("reservations.durationCurrent", "Current length of this booking")}`
                            : undefined}
                          onChange={() => { set({ duration: minutes }); clearTimeError(); }}
                        />
                        <span>{durationText(minutes)}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </div>
              <p id={`${ids.time}-msg`} className={`rsv-ws__when-msg ${timeError ? "is-error" : ""}`} role={timeError ? "alert" : undefined}>
                {timeError || endsText}
              </p>
              {pastDay && !timeError && (
                <p className="rsv-ed__past">
                  <span>{t("reservations.errStartPast", "Reservations can be made for now or later. Choose a current or future date and time.")}</span>
                  <Button variant="outline" size="sm" onClick={() => { const s = nextSlot(timeZone, Date.now()); set({ day: s.day, time: s.time }); clearTimeError(); }}>
                    {t("reservations.useToday", "Use today")}
                  </Button>
                </p>
              )}
            </section>

            {/* ── Guest ── */}
            <section className="rsv-ws__sec rsv-ws__guest" aria-labelledby={ids.hGuest}>
              <h4 id={ids.hGuest} className="mm-section-title rsv-ws__title">
                <UserRound size={16} strokeWidth={2} aria-hidden="true" />
                {t("reservations.guestHeading", "Guest")}
              </h4>
              <div className="rsv-ws__guest-row">
                <label className="field rsv-ws__f-name" htmlFor={ids.guest}>
                  <span className="field__label">{t("reservations.guestName", "Guest name")}</span>
                  <input
                    id={ids.guest}
                    className={`input ${errors.guestName ? "input--error" : ""}`}
                    value={form.guestName}
                    dir="auto"
                    maxLength={LIMITS.guestName + 20}
                    autoComplete="off"
                    aria-invalid={errors.guestName ? true : undefined}
                    aria-describedby={errors.guestName ? `${ids.guest}-err` : undefined}
                    onChange={(e) => { set({ guestName: e.target.value }); if (errors.guestName) setErrors((x) => ({ ...x, guestName: undefined })); }}
                  />
                  {errors.guestName && <span id={`${ids.guest}-err`} className="field__hint field__hint--error">{err("guestName")}</span>}
                </label>
                <label className="field rsv-ws__party" htmlFor={ids.party}>
                  <span className="field__label rsv-ws__party-label">
                    <Users size={13} strokeWidth={2.2} aria-hidden="true" />
                    {t("reservations.partySize", "Guests")}
                  </span>
                  <input
                    id={ids.party}
                    className={`input ${errors.partySize ? "input--error" : ""}`}
                    type="number"
                    inputMode="numeric"
                    min="1"
                    max={LIMITS.partySize}
                    step="1"
                    dir="ltr"
                    value={form.partySize}
                    aria-invalid={errors.partySize ? true : undefined}
                    aria-describedby={`${ids.party}-hint`}
                    onChange={(e) => { set({ partySize: e.target.value }); if (errors.partySize) setErrors((x) => ({ ...x, partySize: undefined })); }}
                  />
                  <span id={`${ids.party}-hint`} className={`field__hint ${errors.partySize ? "field__hint--error" : ""}`}>
                    {err("partySize") || (Number(form.partySize) >= 1 ? guests(Number(form.partySize)) : t("reservations.partyHintShort", "Whole booking"))}
                  </span>
                </label>
                <label className="field rsv-ws__f-phone" htmlFor={ids.phone}>
                  <span className="field__label">{t("reservations.phone", "Phone (optional)")}</span>
                  <input
                    id={ids.phone}
                    className={`input ${errors.phone ? "input--error" : ""}`}
                    type="tel"
                    inputMode="tel"
                    dir="ltr"
                    autoComplete="off"
                    maxLength={LIMITS.phone}
                    value={form.phone}
                    aria-invalid={errors.phone ? true : undefined}
                    aria-describedby={errors.phone ? `${ids.phone}-err` : undefined}
                    onChange={(e) => { set({ phone: e.target.value }); if (errors.phone) setErrors((x) => ({ ...x, phone: undefined })); }}
                  />
                  {errors.phone && <span id={`${ids.phone}-err`} className="field__hint field__hint--error">{err("phone")}</span>}
                </label>
              </div>
              <label className="field" htmlFor={ids.notes}>
                <span className="field__label">{t("reservations.notes", "Notes (optional)")}</span>
                <textarea
                  id={ids.notes}
                  className={`input rsv-ed__notes ${errors.notes ? "input--error" : ""}`}
                  rows={2}
                  dir="auto"
                  maxLength={LIMITS.notes}
                  value={form.notes}
                  aria-describedby={errors.notes ? `${ids.notes}-err` : undefined}
                  onChange={(e) => set({ notes: e.target.value })}
                />
                {errors.notes && <span id={`${ids.notes}-err`} className="field__hint field__hint--error">{err("notes")}</span>}
              </label>
            </section>
          </div>

          {/* ── Tables: fixed head, scrolling tiles ── */}
          <section className="rsv-ws__sec rsv-ws__tables" aria-labelledby={ids.hTables}>
            <div className="rsv-ws__thead">
              <div className="rsv-ws__tables-head">
                <h4 id={ids.hTables} className="mm-section-title rsv-ws__title">
                  <LayoutGrid size={16} strokeWidth={2} aria-hidden="true" />
                  {t("reservations.tables", "Tables")}
                </h4>
                <span className={`rsv-ws__avail ${!scheduleKnown ? "is-unknown" : ""}`} id={`${ids.tables}-avail`}>{availSummary}</span>
                <div className="rsv-sel" ref={selRef}>
                  {form.tableIds.length === 0 ? (
                    <span className="rsv-sel__none" aria-live="polite">{t("reservations.selectedNone", "None selected")}</span>
                  ) : (
                    <>
                      <button
                        ref={selBtnRef}
                        type="button"
                        className={`rsv-sel__btn ${conflictRows.length ? "has-conflict" : ""}`}
                        aria-expanded={selOpen}
                        aria-haspopup="true"
                        aria-label={t("reservations.selectedShow", "{n} selected: {tables}. Show selected tables")
                          .replace("{n}", form.tableIds.length).replace("{tables}", form.tableIds.map(labelForTable).join(", "))}
                        onClick={() => setSelOpen((o) => !o)}
                      >
                        <span className="rsv-sel__count" aria-live="polite">{t("reservations.selectedCount", "{n} selected").replace("{n}", form.tableIds.length)}</span>
                        <span className="rsv-sel__sep" aria-hidden="true">·</span>
                        <span className="rsv-sel__nums" dir="ltr">{selNums}{selMore > 0 ? ` +${selMore}` : ""}</span>
                        <ChevronDown size={13} strokeWidth={2.4} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="rsv-ws__clear"
                        aria-label={t("reservations.clearSelectionLabel", "Clear selected tables")}
                        onClick={() => set({ tableIds: [] })}
                      >
                        {t("reservations.clearSelection", "Clear")}
                      </button>
                      {selOpen && (
                        <ul className="rsv-sel__panel" aria-label={t("reservations.selectedTables", "Selected tables")}>
                          {form.tableIds.map((id) => {
                            const bookedSel = scheduleKnown && avail.get(id)?.state === "conflict";
                            return (
                              <li key={id} className={`rsv-sel__item ${bookedSel ? "is-booked" : ""}`}>
                                <span className="rsv-sel__label"><bdi>{labelForTable(id)}</bdi>
                                  {!isLiveTable(id) && <span className="rsv-sel__tag">{t("reservations.removedTag", "Removed")}</span>}
                                  {bookedSel && <span className="rsv-sel__tag rsv-sel__tag--warn">{t("reservations.bookedShort", "Booked")}</span>}
                                </span>
                                <button
                                  type="button"
                                  className="rsv-sel__x"
                                  aria-label={t("reservations.removeTable", "Remove {table}").replace("{table}", labelForTable(id))}
                                  onClick={() => set({ tableIds: form.tableIds.filter((x) => x !== id) })}
                                >
                                  <X size={13} strokeWidth={2.4} aria-hidden="true" />
                                </button>
                              </li>
                            );
                          })}
                        </ul>
                      )}
                    </>
                  )}
                </div>
              </div>

              {conflictRows.length > 0 && (
                <div className="rsv-ed__warn rsv-ws__warn" role="status">
                  <p className="rsv-ed__warn-title">
                    <AlertTriangle size={15} strokeWidth={2.2} aria-hidden="true" />
                    {t("reservations.conflictWarn", "Some selected tables are already booked at this time.")}
                  </p>
                  <ul className="rsv-ed__conflicts">
                    {conflictRows.map(({ key, id, c }) => (
                      <li key={key}>
                        {t("reservations.conflictLine", "{table}: booked {range}")
                          .replace("{table}", labelForTable(id)).replace("{range}", range(c, form.day))}
                      </li>
                    ))}
                  </ul>
                  <p className="rsv-ed__conflicts-hint">{t("reservations.conflictKeepHint", "They stay selected. Change the time, or remove those tables, before saving.")}</p>
                </div>
              )}

              <MenuSearchField
                className="rsv-ws__search"
                value={tableQuery}
                onChange={setTableQuery}
                placeholder={t("reservations.tableSearch", "Find a table")}
                ariaLabel={t("reservations.tableSearch", "Find a table")}
                clearLabel={t("admin.clearSearch", "Clear search")}
                inputRef={(el) => {
                  if (!el) return;
                  el.id = ids.tsearch;
                  el.onkeydown = (e) => { if (e.key === "Enter") e.preventDefault(); };
                  if (errors.tableIds) { el.setAttribute("aria-invalid", "true"); el.setAttribute("aria-describedby", `${ids.tables}-err`); }
                  else { el.removeAttribute("aria-invalid"); el.setAttribute("aria-describedby", `${ids.tables}-avail`); }
                }}
              />
              {errors.tableIds && <p id={`${ids.tables}-err`} className="field__hint field__hint--error rsv-ws__terr">{err("tableIds")}</p>}
            </div>

            <div className="rsv-ws__grid" role="group" aria-label={t("reservations.tables", "Tables")}>
              {ghostIds.map((id) => tile(id, null))}
              {listed.map((tb) => tile(tb.id, tb))}
              {listed.length === 0 && ghostIds.length === 0 && (
                <p className="rsv-ed__hint rsv-ws__none">
                  {!tablesReadable
                    ? t("reservations.tilesUnreadable", "Tables can't be read right now.")
                    : tables.length === 0 ? t("reservations.reserveNeedsTables", "Add a table before making a reservation.")
                      : t("reservations.noTableMatch", "No tables match.")}
                </p>
              )}
            </div>
          </section>
        </div>
      </Modal>
      {showDiscard && <DiscardDialog onKeep={() => resolveDiscard(false)} onDiscard={() => resolveDiscard(true)} />}
    </>
  );
}
