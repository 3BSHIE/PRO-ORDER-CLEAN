import { useState, useEffect, useMemo, useRef, useId } from "react";
import { Search, X, AlertTriangle, Check } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { registerNavigationGuard } from "../../../lib/navigationGuard.js";
import { useLanguage } from "../../../i18n/useLanguage.js";
import {
  zonedToInstant, dayKeyOf, timeKeyOf, addDays, compareDayKeys, formatClock, formatDayKey, isValidTimeKey,
} from "../../../lib/reservationTime.js";
import { validateReservationInput, findConflicts, START_GRACE_MINUTES, LIMITS } from "../../../lib/reservationData.js";
import { DiscardDialog } from "./TableDialogs.jsx";
import { useReservationText } from "./ReservationParts.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   ReservationEditor — Phase 129.3. ONE form for a new booking and for
   correcting an open one.

   Time model: a restaurant date, a start time and a duration in minutes.
   The end is start + duration (an exact span, so a booking that crosses
   midnight simply ends on the next day). Editing the End field sets the
   duration to the wall-clock distance from the start — an end earlier than
   the start means "after midnight". The two always agree because only the
   duration is stored in the form.

   The form never writes. It calls onSave(payload, baseRevision) and shows
   whatever the data layer answers; on any refusal every typed value stays.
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

function initialForm({ reservation, defaultDay, timeZone, now }) {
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
  const day = compareDayKeys(defaultDay, today) === 0 ? slot.day : defaultDay;
  const time = compareDayKeys(defaultDay, today) === 0 ? slot.time : "19:00";
  return { tableIds: [], guestName: "", partySize: "", phone: "", notes: "", day, time, duration: DEFAULT_DURATION };
}

export default function ReservationEditor({
  reservation, defaultDay, timeZone, tables, reservations, isLiveTable, labelForTable,
  onSave, onClose, fallbackFocus, initialRevision,
}) {
  const { t, language } = useLanguage();
  const { range } = useReservationText(timeZone);
  const isNew = !reservation;
  const uid = useId();
  const ids = {
    guest: `${uid}-guest`, party: `${uid}-party`, phone: `${uid}-phone`, notes: `${uid}-notes`,
    day: `${uid}-day`, time: `${uid}-time`, end: `${uid}-end`, tables: `${uid}-tables`, tsearch: `${uid}-tsearch`,
  };

  const openedAt = useRef(Date.now()).current;
  const [form, setForm] = useState(() => initialForm({ reservation, defaultDay, timeZone, now: openedAt }));
  const [baseRevision, setBaseRevision] = useState(initialRevision ?? reservation?.revision ?? null);
  const [errors, setErrors] = useState({});
  const [formError, setFormError] = useState(null);
  const [stale, setStale] = useState(null); // the newer stored record, when a save hit a stale revision
  const [conflicts, setConflicts] = useState([]);
  const [tableQuery, setTableQuery] = useState("");
  const [showDiscard, setShowDiscard] = useState(false);
  const set = (patch) => setForm((f) => ({ ...f, ...patch }));

  useDialogFocus(true, { fallback: fallbackFocus });
  useEffect(() => {
    /* A text field opens the on-screen keyboard over the sheet on touch
       devices, so there the dialog itself keeps focus (useDialogFocus). */
    const fine = typeof window.matchMedia !== "function" || window.matchMedia("(pointer: fine)").matches;
    if (!fine) return undefined;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      document.getElementById(isNew ? ids.tsearch : ids.guest)?.focus();
    }));
    return () => cancelAnimationFrame(frame);
  }, []); // once, on open

  /* ── derived time ────────────────────────────────────────────────────── */
  const startConv = zonedToInstant(timeZone, form.day, form.time);
  const startMs = startConv.ok ? startConv.ms : NaN;
  const endMs = Number.isFinite(startMs) && form.duration > 0 ? startMs + form.duration * 60000 : NaN;
  const endTime = Number.isFinite(endMs) ? timeKeyOf(timeZone, endMs) : "";
  const endDay = Number.isFinite(endMs) ? dayKeyOf(timeZone, endMs) : "";
  const today = dayKeyOf(timeZone, Date.now());
  const pastDay = isNew && compareDayKeys(form.day, today) < 0;

  /* Live conflict preview against the current list (the save re-checks). */
  const liveConflicts = useMemo(() => {
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];
    return findConflicts(reservations, {
      tableIds: tables.map((tb) => tb.id),
      startAt: new Date(startMs).toISOString(),
      endAt: new Date(endMs).toISOString(),
      excludeId: reservation?.id ?? null,
    });
  }, [reservations, tables, startMs, endMs, reservation?.id]);
  const conflictFor = (tableId) => liveConflicts.find((c) => c.tableIds.includes(tableId)) || null;
  const selectedConflicts = liveConflicts.filter((c) => c.tableIds.some((id) => form.tableIds.includes(id)));

  /* ── dirty / discard (same contract as the table editor) ─────────────── */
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
    const order = [["tableIds", ids.tsearch], ["guestName", ids.guest], ["partySize", ids.party], ["time", ids.time], ["phone", ids.phone], ["notes", ids.notes]];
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
  const q = tableQuery.trim().toLowerCase();
  const listed = tables.filter((tb) => !q
    || String(tb.tableNumber).includes(q)
    || String(tb.displayName || "").toLowerCase().includes(q));
  const toggleTable = (id) => {
    set({ tableIds: form.tableIds.includes(id) ? form.tableIds.filter((x) => x !== id) : [...form.tableIds, id] });
    if (errors.tableIds) setErrors((e) => ({ ...e, tableIds: undefined }));
  };
  const durationText = (m) => {
    if (m < 60) return t("reservations.minutes", "{n} min").replace("{n}", m);
    const h = Math.floor(m / 60), r = m % 60;
    return r ? t("reservations.hoursMinutes", "{h} h {m} min").replace("{h}", h).replace("{m}", r) : t("reservations.hours", "{h} h").replace("{h}", h);
  };

  function onEndChange(value) {
    if (!isValidTimeKey(value) || !isValidTimeKey(form.time)) return;
    const d = (minutesOf(value) - minutesOf(form.time) + 1440) % 1440;
    set({ duration: d });
    if (errors.time) setErrors((e) => ({ ...e, time: undefined }));
  }

  const err = (k) => (errors[k] ? FIELD[errors[k]] || FIELD.time_invalid : null);
  const timeError = err("time") || (form.duration <= 0 ? FIELD.end_before_start : null);
  /* The live preview plus whatever the last save refused on (fresher data). */
  const conflictRows = [];
  const seenRows = new Set();
  for (const c of [...conflicts, ...selectedConflicts]) {
    for (const id of c.tableIds) {
      const key = `${c.reservationId}:${id}`;
      if (!form.tableIds.includes(id) || seenRows.has(key)) continue;
      seenRows.add(key);
      conflictRows.push({ key, id, c });
    }
  }

  return (
    <>
      <Modal
        open
        layered
        onClose={requestClose}
        title={isNew ? t("reservations.newTitle", "Reserve Table") : t("reservations.editTitle", "Edit Reservation")}
        className="modal--rsv-editor"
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
          className="rsv-ed"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement && e.target.type !== "checkbox"
              && e.target.id !== ids.tsearch && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        >
          {formError && (
            <div className="tb-ed__error rsv-ed__error" role="alert">
              <p className="rsv-ed__error-text">{formError}</p>
              {stale && <Button variant="outline" size="sm" onClick={loadLatest}>{t("reservations.staleReload", "Load latest version")}</Button>}
            </div>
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
            </div>
          )}

          {/* ── Tables ── */}
          <fieldset className="rsv-ed__tables" aria-describedby={`${ids.tables}-hint`}>
            <legend className="field__label">{t("reservations.tables", "Tables")}</legend>
            <p id={`${ids.tables}-hint`} className="rsv-ed__hint">
              {t("reservations.tablesHint", "Choose one or more tables.")}
              {form.tableIds.length > 0 && <> {t("reservations.selectedCount", "{n} selected").replace("{n}", form.tableIds.length)}</>}
            </p>
            {form.tableIds.length > 0 && (
              <ul className="rsv-ed__chips">
                {form.tableIds.map((id) => (
                  <li key={id}>
                    <button
                      type="button"
                      className={`rsv-tchip rsv-tchip--btn ${isLiveTable(id) ? "" : "rsv-tchip--gone"} ${conflictFor(id) ? "rsv-tchip--conflict" : ""}`}
                      onClick={() => toggleTable(id)}
                      aria-label={t("reservations.removeTable", "Remove {table}").replace("{table}", labelForTable(id))}
                    >
                      <bdi>{labelForTable(id)}</bdi>
                      {!isLiveTable(id) && <span className="rsv-tchip__tag">{t("reservations.removedTag", "Removed")}</span>}
                      <X size={12} strokeWidth={2.4} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ul>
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
                aria-describedby={errors.tableIds ? `${ids.tables}-err` : undefined}
                onChange={(e) => setTableQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") e.preventDefault(); }}
              />
            </div>
            <div className="rsv-ed__tlist" role="group" aria-label={t("reservations.tables", "Tables")}>
              {listed.length === 0 && <p className="rsv-ed__hint">{t("reservations.noTableMatch", "No tables match.")}</p>}
              {listed.map((tb) => {
                const on = form.tableIds.includes(tb.id);
                const c = conflictFor(tb.id);
                const name = String(tb.displayName || "").trim();
                const showName = name && !new RegExp(`^table\\s+${tb.tableNumber}$`, "i").test(name);
                return (
                  <label key={tb.id} className={`rsv-trow ${on ? "is-on" : ""} ${c ? "has-conflict" : ""}`}>
                    <input type="checkbox" className="rsv-trow__box" checked={on} onChange={() => toggleTable(tb.id)} />
                    <span className="rsv-trow__check" aria-hidden="true">{on && <Check size={12} strokeWidth={3} />}</span>
                    <span className="rsv-trow__main">
                      <span className="rsv-trow__num">{t("admin.tableWord", "Table")} <span dir="ltr">{tb.tableNumber}</span></span>
                      {showName && <span className="rsv-trow__name"><bdi>{name}</bdi></span>}
                    </span>
                    {tb.isActive === false && <span className="rsv-trow__tag">{t("reservations.inactiveTag", "QR inactive")}</span>}
                    {c && (
                      <span className="rsv-trow__tag rsv-trow__tag--conflict">
                        <AlertTriangle size={11} strokeWidth={2.4} aria-hidden="true" />
                        {t("reservations.conflictTag", "Booked {range}").replace("{range}", range(c, form.day))}
                      </span>
                    )}
                  </label>
                );
              })}
            </div>
            {errors.tableIds && <p id={`${ids.tables}-err`} className="field__hint field__hint--error">{err("tableIds")}</p>}
          </fieldset>

          {/* ── Guest ── */}
          <div className="rsv-ed__row rsv-ed__row--guest">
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
            <label className="field" htmlFor={ids.party}>
              <span className="field__label">{t("reservations.partySize", "Guests")}</span>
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
                {err("partySize") || t("reservations.partyHint", "For the whole booking.")}
              </span>
            </label>
          </div>

          {/* ── When ── */}
          <div className="rsv-ed__when">
            <label className="field" htmlFor={ids.day}>
              <span className="field__label">{t("reservations.date", "Date")}</span>
              <input
                id={ids.day}
                className={`input rsv-ed__native ${timeError ? "input--error" : ""}`}
                type="date"
                value={form.day}
                onChange={(e) => { if (e.target.value) { set({ day: e.target.value }); setErrors((x) => ({ ...x, time: undefined })); } }}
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
                onChange={(e) => { if (e.target.value) { set({ time: e.target.value }); setErrors((x) => ({ ...x, time: undefined })); } }}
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
          <div className="rsv-ed__duration">
            <span className="rsv-ed__duration-label">
              {t("reservations.duration", "Duration")}: <strong>{form.duration > 0 ? durationText(form.duration) : "—"}</strong>
            </span>
            <div className="rsv-ed__presets" role="group" aria-label={t("reservations.durationPresets", "Quick durations")}>
              {PRESETS.map((m) => (
                <button
                  key={m}
                  type="button"
                  className={`rsv-ed__preset ${form.duration === m ? "is-on" : ""}`}
                  aria-pressed={form.duration === m}
                  onClick={() => { set({ duration: m }); setErrors((x) => ({ ...x, time: undefined })); }}
                >
                  {durationText(m)}
                </button>
              ))}
            </div>
          </div>
          <p id={`${ids.time}-msg`} className={`rsv-ed__when-msg ${timeError ? "is-error" : ""}`} role={timeError ? "alert" : undefined}>
            {timeError || (Number.isFinite(endMs)
              ? (endDay !== form.day
                ? t("reservations.endsNextDay", "Ends {date} at {time}")
                  .replace("{date}", formatDayKey(endDay, language)).replace("{time}", formatClock(endMs, language, timeZone))
                : t("reservations.endsSameDay", "Ends at {time}").replace("{time}", formatClock(endMs, language, timeZone)))
              : "")}
          </p>
          {pastDay && !timeError && (
            <p className="rsv-ed__past">
              <span>{t("reservations.errStartPast", "Reservations can be made for now or later. Choose a current or future date and time.")}</span>
              <Button variant="outline" size="sm" onClick={() => { const s = nextSlot(timeZone, Date.now()); set({ day: s.day, time: s.time }); }}>
                {t("reservations.useToday", "Use today")}
              </Button>
            </p>
          )}

          {/* ── Contact and notes ── */}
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
              rows={2}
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
        </div>
      </Modal>
      {showDiscard && <DiscardDialog onKeep={() => resolveDiscard(false)} onDiscard={() => resolveDiscard(true)} />}
    </>
  );
}
