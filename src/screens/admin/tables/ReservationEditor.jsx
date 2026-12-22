import { useState, useEffect, useMemo, useRef, useId } from "react";
import { Search, X, AlertTriangle, Check, Users, CalendarClock, LayoutGrid, UserRound, Ban } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { registerNavigationGuard } from "../../../lib/navigationGuard.js";
import { useLanguage } from "../../../i18n/useLanguage.js";
import {
  zonedToInstant, dayKeyOf, timeKeyOf, addDays, compareDayKeys, formatClock, formatDayKey, isValidTimeKey,
} from "../../../lib/reservationTime.js";
import { validateReservationInput, START_GRACE_MINUTES, LIMITS } from "../../../lib/reservationData.js";
import { tableAvailability, normalizeQuery } from "../../../lib/reservationFilters.js";
import { DiscardDialog } from "./TableDialogs.jsx";
import { useReservationText } from "./ReservationParts.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   ReservationEditor — Phase 129.3, rebuilt as a full-screen workspace in
   Phase 129.4. ONE editor for a new booking and for correcting an open one.

   Shell: the same workspace the Product Editor uses (a tall dialog with a
   fixed title bar, ONE scrolling body and a fixed Save / Cancel bar), built
   from the shared Modal with its own scoped class so neither the Product
   Editor nor any other dialog changes. Because the body is the only thing
   that scrolls, the footer can never sit on top of a field.

   Order is time first: schedule → tables → guest. Once the schedule is a
   real interval, every live table shows whether it is free at that time.
   A booked table that is not selected cannot be picked (the reason is on
   the tile); a selected table that becomes booked STAYS selected and is
   flagged — nothing is silently removed, substituted or re-timed. Without a
   valid interval or a readable store no table is called free.

   Time model: a restaurant date, a start time and a duration in minutes.
   The end is start + duration, so a booking that crosses midnight simply
   ends on the next day. Editing End sets the duration to the wall-clock
   distance from the start (an end before the start means "after midnight").

   The editor never writes. It calls onSave(payload, baseRevision) and shows
   whatever the data layer answers — the data layer re-reads storage and is
   all-or-nothing. On any refusal every typed value stays.
   ═══════════════════════════════════════════════════════════════════════ */

const PRESETS = [60, 90, 120, 180];
const DEFAULT_DURATION = 90;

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

function initialForm({ reservation, defaultDay, presetTableId, timeZone, now }) {
  if (reservation) {
    const start = Date.parse(reservation.startAt), end = Date.parse(reservation.endAt);
    return {
      tableIds: [...reservation.tableIds],
      guestName: reservation.guestName,
      partySize: String(reservation.partySize),
      phone: reservation.phone || "",
      notes: reservation.notes || "",
      day: dayKeyOf(timeZone, start),
      time: timeKeyOf(timeZone, start),
      duration: Math.round((end - start) / 60000),
    };
  }
  const today = dayKeyOf(timeZone, now);
  const slot = nextSlot(timeZone, now);
  const isToday = compareDayKeys(defaultDay, today) === 0;
  return {
    tableIds: presetTableId ? [presetTableId] : [],
    guestName: "", partySize: "", phone: "", notes: "",
    day: isToday ? slot.day : defaultDay,
    time: isToday ? slot.time : "19:00",
    duration: DEFAULT_DURATION,
  };
}

export default function ReservationEditor({
  reservation, defaultDay, presetTableId, timeZone, tables, reservations, readable = true,
  isLiveTable, labelForTable, onSave, onClose, fallbackFocus, returnFocus, initialRevision,
}) {
  const { t, language } = useLanguage();
  const { range, durationText, guests } = useReservationText(timeZone);
  const isNew = !reservation;
  const uid = useId();
  const ids = {
    guest: `${uid}-guest`, party: `${uid}-party`, phone: `${uid}-phone`, notes: `${uid}-notes`,
    day: `${uid}-day`, time: `${uid}-time`, end: `${uid}-end`, dur: `${uid}-dur`,
    tables: `${uid}-tables`, tsearch: `${uid}-tsearch`,
    hSched: `${uid}-h-sched`, hTables: `${uid}-h-tables`, hGuest: `${uid}-h-guest`,
  };

  const openedAt = useRef(Date.now()).current;
  const [form, setForm] = useState(() => initialForm({ reservation, defaultDay, presetTableId, timeZone, now: openedAt }));
  const [baseRevision, setBaseRevision] = useState(initialRevision ?? reservation?.revision ?? null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [stale, setStale] = useState(null); // the newer stored record, when a save hit a stale revision
  const [conflicts, setConflicts] = useState([]);
  const [tableQuery, setTableQuery] = useState("");
  const [showDiscard, setShowDiscard] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  useDialogFocus(true, { fallback: fallbackFocus });
  /* Opened from a dialog that closed in the same render (Edit in the
     reservation details): there was no live control to return to, so hand
     focus to the booking that started it. Runs after useDialogFocus. */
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

  /* ── derived time ────────────────────────────────────────────────────── */
  const startConv = zonedToInstant(timeZone, form.day, form.time);
  const startMs = startConv.ok ? startConv.ms : NaN;
  const durationOk = Number.isInteger(form.duration) && form.duration > 0 && form.duration <= LIMITS.maxDurationMinutes;
  const endMs = Number.isFinite(startMs) && durationOk ? startMs + form.duration * 60000 : NaN;
  const endTime = Number.isFinite(endMs) ? timeKeyOf(timeZone, endMs) : "";
  const endDay = Number.isFinite(endMs) ? dayKeyOf(timeZone, endMs) : "";
  const today = dayKeyOf(timeZone, Date.now());
  const pastDay = isNew && compareDayKeys(form.day, today) < 0;

  /* Time-first availability for every live table (the save re-checks). */
  const avail = useMemo(() => tableAvailability(reservations, tables.map((tb) => tb.id), {
    startMs, endMs, excludeId: reservation?.id ?? null, readable,
  }), [reservations, tables, startMs, endMs, reservation?.id, readable]);
  const scheduleKnown = readable && Number.isFinite(endMs);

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
    setStale(null);
    setConflicts([]);
    const errs = {};
    if (!startConv.ok) errs.time = startConv.reason === "invalid" ? "time_invalid" : startConv.reason;
    else if (!durationOk) errs.time = form.duration > LIMITS.maxDurationMinutes ? "duration_too_long" : "end_before_start";
    const v = validateReservationInput(buildPayload());
    if (!v.ok) Object.assign(errs, v.errors, errs.time ? { time: errs.time } : {});
    if (!errs.time && isNew && Number.isFinite(startMs) && startMs < Date.now() - START_GRACE_MINUTES * 60000) errs.time = "start_in_past";
    if (Object.keys(errs).length) { setErrors(errs); focusFirst(errs); return; }
    setErrors({});
    savingRef.current = true;
    setIsSaving(true);
    try {
      const result = await onSave(v.value, baseRevision);
      if (!result || result.ok) return;
      if (result.reason === "invalid") { setErrors(result.errors || {}); focusFirst(result.errors || {}); return; }
      if (result.reason === "conflict") setConflicts(result.conflicts || []);
      if (result.reason === "stale") setStale(result.current || null);
      setFormError(FORM[result.reason] || FORM.write_failed);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setIsSaving(false);
    }
  }

  function loadLatest() {
    if (!stale) return;
    const next = initialForm({ reservation: stale, defaultDay: form.day, timeZone, now: Date.now() });
    setForm(next);
    initialSignature.current = JSON.stringify(next);
    setBaseRevision(stale.revision);
    setStale(null);
    setFormError(null);
  }

  /* ── tables ──────────────────────────────────────────────────────────── */
  const q = normalizeQuery(tableQuery);
  const listed = tables.filter((tb) => !q
    || String(tb.tableNumber ?? "").includes(q)
    || normalizeQuery(tb.displayName).includes(q));
  const clearTimeError = () => { if (errors.time) setErrors((e) => ({ ...e, time: undefined })); };
  const toggleTable = (id) => {
    const on = form.tableIds.includes(id);
    /* A free or unknown table can be added; a booked one only removed. */
    if (!on && avail.get(id)?.state === "conflict") return;
    set({ tableIds: on ? form.tableIds.filter((x) => x !== id) : [...form.tableIds, id] });
    if (errors.tableIds) setErrors((e) => ({ ...e, tableIds: undefined }));
  };

  function onEndChange(value) {
    if (!isValidTimeKey(value) || !isValidTimeKey(form.time)) return;
    const d = (minutesOf(value) - minutesOf(form.time) + 1440) % 1440;
    set({ duration: d });
    clearTimeError();
  }
  function onDurationInput(value) {
    const n = value === "" ? 0 : Number(value);
    set({ duration: Number.isFinite(n) ? Math.trunc(n) : 0 });
    clearTimeError();
  }

  const err = (k) => (errors[k] ? FIELD[errors[k]] || FIELD.time_invalid : null);
  const durationProblem = !durationOk
    ? (form.duration > LIMITS.maxDurationMinutes ? FIELD.duration_too_long : FIELD.end_before_start)
    : null;
  const timeError = err("time") || (startConv.ok ? durationProblem : null);

  /* Selected tables that are booked at this time — the live preview, plus
     anything the last save was refused on (fresher than the preview). */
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
  const availSummary = !readable
    ? t("reservations.availUnreadable", "Availability can't be checked right now. No table is shown as free.")
    : !scheduleKnown
      ? t("reservations.availUnknown", "Set a valid date, start and duration to see which tables are free.")
      : t("reservations.availSummary", "Free at this time: {n} of {total}").replace("{n}", freeCount).replace("{total}", tables.length);

  const endsText = Number.isFinite(endMs)
    ? (endDay !== form.day
      ? t("reservations.endsNextDay", "Ends {date} at {time}")
        .replace("{date}", formatDayKey(endDay, language)).replace("{time}", formatClock(endMs, language, timeZone))
      : t("reservations.endsSameDay", "Ends at {time}").replace("{time}", formatClock(endMs, language, timeZone)))
    : "";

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
            if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "checkbox"
              && e.target.id !== ids.tsearch && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        >
          {formError && (
            <div className="tb-ed__error rsv-ed__error rsv-ws__banner" role="alert">
              <p className="rsv-ed__error-text">{formError}</p>
              {stale && <Button variant="outline" size="sm" onClick={loadLatest}>{t("reservations.staleReload", "Load latest version")}</Button>}
            </div>
          )}

          {/* ── 1. Schedule ── */}
          <section className="rsv-ws__sec rsv-ws__sched" aria-labelledby={ids.hSched}>
            <h4 id={ids.hSched} className="mm-section-title rsv-ws__title">
              <CalendarClock size={16} strokeWidth={2} aria-hidden="true" />
              {t("reservations.scheduleHeading", "Schedule")}
            </h4>
            <div className="rsv-ws__when">
              <label className="field rsv-ws__f-day" htmlFor={ids.day}>
                <span className="field__label">{t("reservations.date", "Date")}</span>
                <input
                  id={ids.day}
                  className={`input rsv-ed__native ${timeError ? "input--error" : ""}`}
                  type="date"
                  value={form.day}
                  aria-describedby={`${ids.time}-msg`}
                  onChange={(e) => { if (e.target.value) { set({ day: e.target.value }); clearTimeError(); } }}
                />
              </label>
              <label className="field" htmlFor={ids.time}>
                <span className="field__label">{t("reservations.startTime", "Start")}</span>
                <input
                  id={ids.time}
                  className={`input rsv-ed__native ${timeError ? "input--error" : ""}`}
                  type="time"
                  step="300"
                  dir="ltr"
                  value={form.time}
                  aria-invalid={timeError ? true : undefined}
                  aria-describedby={`${ids.time}-msg`}
                  onChange={(e) => { if (e.target.value) { set({ time: e.target.value }); clearTimeError(); } }}
                />
              </label>
              <label className="field" htmlFor={ids.end}>
                <span className="field__label">{t("reservations.endTime", "End")}</span>
                <input
                  id={ids.end}
                  className={`input rsv-ed__native ${timeError ? "input--error" : ""}`}
                  type="time"
                  step="300"
                  dir="ltr"
                  value={endTime}
                  aria-describedby={`${ids.time}-msg`}
                  onChange={(e) => onEndChange(e.target.value)}
                />
              </label>
            </div>
            <div className="rsv-ws__dur">
              <label className="field rsv-ws__dur-field" htmlFor={ids.dur}>
                <span className="field__label">{t("reservations.durationMinutes", "Duration (minutes)")}</span>
                <input
                  id={ids.dur}
                  className={`input ${durationProblem ? "input--error" : ""}`}
                  type="number"
                  inputMode="numeric"
                  min="1"
                  max={LIMITS.maxDurationMinutes}
                  step="5"
                  dir="ltr"
                  value={form.duration > 0 ? String(form.duration) : ""}
                  aria-invalid={durationProblem ? true : undefined}
                  aria-describedby={`${ids.time}-msg`}
                  onChange={(e) => onDurationInput(e.target.value)}
                />
              </label>
              <div className="rsv-ws__presets-wrap">
                <span className="field__label" aria-hidden="true">{t("reservations.durationPresets", "Quick durations")}</span>
                <div className="rsv-ed__presets" role="group" aria-label={t("reservations.durationPresets", "Quick durations")}>
                  {PRESETS.map((m) => (
                    <button
                      key={m}
                      type="button"
                      className={`rsv-ed__preset ${form.duration === m ? "is-on" : ""}`}
                      aria-pressed={form.duration === m}
                      onClick={() => { set({ duration: m }); clearTimeError(); }}
                    >
                      {durationText(m)}
                    </button>
                  ))}
                </div>
              </div>
            </div>
            <p id={`${ids.time}-msg`} className={`rsv-ed__when-msg rsv-ws__when-msg ${timeError ? "is-error" : ""}`} role={timeError ? "alert" : undefined}>
              {timeError || (endsText && `${endsText} · ${durationText(form.duration)}`)}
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

          {/* ── 2. Tables ── */}
          <section className="rsv-ws__sec rsv-ws__tables" aria-labelledby={ids.hTables}>
            <div className="rsv-ws__tables-head">
              <h4 id={ids.hTables} className="mm-section-title rsv-ws__title">
                <LayoutGrid size={16} strokeWidth={2} aria-hidden="true" />
                {t("reservations.tables", "Tables")}
              </h4>
              <span className="rsv-ws__count" aria-live="polite">
                {form.tableIds.length
                  ? t("reservations.selectedCount", "{n} selected").replace("{n}", form.tableIds.length)
                  : t("reservations.selectedNone", "None selected")}
              </span>
              {form.tableIds.length > 0 && (
                <button
                  type="button"
                  className="rsv-ws__clear"
                  aria-label={t("reservations.clearSelectionLabel", "Clear selected tables")}
                  onClick={() => set({ tableIds: [] })}
                >
                  {t("reservations.clearSelection", "Clear")}
                </button>
              )}
            </div>
            <p className={`rsv-ws__avail ${!scheduleKnown ? "is-unknown" : ""}`} id={`${ids.tables}-avail`}>{availSummary}</p>

            {form.tableIds.length > 0 && (
              <ul className="rsv-ed__chips" aria-label={t("reservations.selectedTables", "Selected tables")}>
                {form.tableIds.map((id) => {
                  const booked = scheduleKnown && avail.get(id)?.state === "conflict";
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        className={`rsv-tchip rsv-tchip--btn ${isLiveTable(id) ? "" : "rsv-tchip--gone"} ${booked ? "rsv-tchip--conflict" : ""}`}
                        onClick={() => set({ tableIds: form.tableIds.filter((x) => x !== id) })}
                        aria-label={t("reservations.removeTable", "Remove {table}").replace("{table}", labelForTable(id))}
                      >
                        <bdi>{labelForTable(id)}</bdi>
                        {!isLiveTable(id) && <span className="rsv-tchip__tag">{t("reservations.removedTag", "Removed")}</span>}
                        {booked && <AlertTriangle size={12} strokeWidth={2.4} aria-hidden="true" className="rsv-tchip__warn" />}
                        <X size={12} strokeWidth={2.4} aria-hidden="true" />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}

            {conflictRows.length > 0 && (
              <div className="rsv-ed__warn" role="status">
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

            <div className="rsv-ed__tsearch">
              <Search size={14} strokeWidth={2.2} aria-hidden="true" />
              <input
                id={ids.tsearch}
                type="search"
                className="rsv-ed__tsearch-input"
                value={tableQuery}
                placeholder={t("reservations.tableSearch", "Find a table")}
                aria-label={t("reservations.tableSearch", "Find a table")}
                aria-invalid={errors.tableIds ? true : undefined}
                aria-describedby={errors.tableIds ? `${ids.tables}-err` : `${ids.tables}-avail`}
                autoComplete="off"
                onChange={(e) => setTableQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              />
              {tableQuery && (
                <button type="button" className="rsv-ws__tsearch-x" aria-label={t("admin.clearSearch", "Clear search")} onClick={() => setTableQuery("")}>
                  <X size={13} strokeWidth={2.4} aria-hidden="true" />
                </button>
              )}
            </div>

            <div className="rsv-ws__grid" role="group" aria-label={t("reservations.tables", "Tables")}>
              {listed.length === 0 && <p className="rsv-ed__hint rsv-ws__none">{t("reservations.noTableMatch", "No tables match.")}</p>}
              {listed.map((tb) => {
                const on = form.tableIds.includes(tb.id);
                const a = avail.get(tb.id) || { state: "unknown", conflicts: [] };
                const booked = a.state === "conflict";
                const blocked = booked && !on; // cannot be added at this time
                const name = String(tb.displayName || "").trim();
                const showName = name && !new RegExp(`^table\\s+${tb.tableNumber}$`, "i").test(name);
                const when = booked ? range(a.conflicts[0], form.day) : "";
                const stateText = booked
                  ? (on
                    ? t("reservations.availSelectedBooked", "Selected · booked {range}").replace("{range}", when)
                    : t("reservations.availBooked", "Booked {range}").replace("{range}", when))
                  : a.state === "free"
                    ? (on ? t("reservations.availSelected", "Selected · free") : t("reservations.availFree", "Free"))
                    : (on ? t("reservations.availSelectedOnly", "Selected") : "");
                const reasonId = `${uid}-r-${tb.id}`;
                return (
                  <label
                    key={tb.id}
                    className={`rsv-tile ${on ? "is-on" : ""} ${booked ? "is-booked" : ""} ${blocked ? "is-blocked" : ""} ${a.state === "free" ? "is-free" : ""}`}
                  >
                    <input
                      type="checkbox"
                      className="rsv-tile__box"
                      checked={on}
                      disabled={blocked}
                      aria-describedby={stateText || tb.isActive === false ? reasonId : undefined}
                      onChange={() => toggleTable(tb.id)}
                    />
                    <span className="rsv-tile__check" aria-hidden="true">
                      {on ? <Check size={12} strokeWidth={3} /> : blocked ? <Ban size={12} strokeWidth={2.4} /> : null}
                    </span>
                    <span className="rsv-tile__main">
                      <span className="rsv-tile__num">{t("admin.tableWord", "Table")} <span dir="ltr">{tb.tableNumber}</span></span>
                      {showName && <bdi className="rsv-tile__name" dir="auto">{name}</bdi>}
                      <span id={reasonId} className="rsv-tile__meta">
                        {stateText && <span className="rsv-tile__state">{stateText}</span>}
                        {tb.isActive === false && <span className="rsv-tile__tag">{t("reservations.inactiveTag", "QR inactive")}</span>}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>
            {errors.tableIds && <p id={`${ids.tables}-err`} className="field__hint field__hint--error">{err("tableIds")}</p>}
          </section>

          {/* ── 3. Guest and contact ── */}
          <section className="rsv-ws__sec rsv-ws__guest" aria-labelledby={ids.hGuest}>
            <h4 id={ids.hGuest} className="mm-section-title rsv-ws__title">
              <UserRound size={16} strokeWidth={2} aria-hidden="true" />
              {t("reservations.guestHeading", "Guest")}
            </h4>
            <div className="rsv-ws__guest-row">
              <label className="field" htmlFor={ids.guest}>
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
                  {err("partySize") || (Number(form.partySize) >= 1 ? guests(Number(form.partySize)) : t("reservations.partyHint", "For the whole booking."))}
                </span>
              </label>
            </div>
            <label className="field" htmlFor={ids.phone}>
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
            <label className="field" htmlFor={ids.notes}>
              <span className="field__label">{t("reservations.notes", "Notes (optional)")}</span>
              <textarea
                id={ids.notes}
                className={`input rsv-ed__notes ${errors.notes ? "input--error" : ""}`}
                rows={3}
                dir="auto"
                maxLength={LIMITS.notes}
                value={form.notes}
                aria-describedby={`${ids.notes}-hint`}
                onChange={(e) => set({ notes: e.target.value })}
              />
              <span id={`${ids.notes}-hint`} className={`field__hint ${errors.notes ? "field__hint--error" : ""}`}>
                {err("notes") || t("reservations.notesHint", "Only shown inside the reservation.")}
              </span>
            </label>
          </section>
        </div>
      </Modal>
      {showDiscard && <DiscardDialog onKeep={() => resolveDiscard(false)} onDiscard={() => resolveDiscard(true)} />}
    </>
  );
}
