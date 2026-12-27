import { useEffect, useLayoutEffect, useMemo, useRef, useState, useId } from "react";
import { createPortal } from "react-dom";
import { CalendarDays, Clock } from "lucide-react";
import PeriodCalendar from "../PeriodCalendar.jsx";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { formatDayKey, formatTimeKey, dayPeriodNames } from "../../../lib/reservationTime.js";
import { MINUTE_STEP, clockParts, timeKeyFromParts, minuteChoices } from "../../../lib/reservationSchedule.js";
import { hasArea } from "../../../lib/popoverPlacement.js";

/* ═══════════════════════════════════════════════════════════════════════════
   ReservationPickers — Phase 129.5a. The Date and Reservation time fields of
   the reservation editor, without the browser's own calendar and clock.

   Date: the field opens the SAME PeriodCalendar the Tables & Access date
   control and Revenue Analytics use (opt-in `allowFuture`, its own labels),
   so the editor speaks the approved calendar language. One day, past or
   future; the reservation rules still decide what can be saved.

   Time: Hour · Minute · AM / PM columns in the same popover surface. The
   editor's draft stays the 24-hour "HH:MM" it always was; the columns are
   only a view of it (clockParts / timeKeyFromParts, exact, never rounded).
   Choices are local until Done — Escape, a click outside or Tab away leave
   the draft exactly as it was. Five-minute steps by default; "Every minute"
   lists all sixty, and a time between the steps opens in that mode.

   Placement: the popover is rendered into the editor's own dialog element,
   so it stays inside the dialog (focus, Escape order, outside clicks) yet
   outside the scrolling information pane, which would otherwise clip it.
   It is placed beside its field with fixed coordinates measured against
   whatever box actually contains it, flips above when there is no room
   below, stays inside the dialog and the viewport, and scrolls itself only
   when neither side is tall enough. Only one picker is open at a time —
   the editor owns which.

   Neither picker writes anything: they hand a day key or a time key back to
   the editor's draft, and Save Reservation remains the only write.

   Phase 130.2 — Restaurant Settings' weekly hours use the same Time field.
   Three optional props, all absent in the reservation editor (whose
   behaviour is therefore unchanged): `bounds` keeps the popover inside a
   caller-supplied band (Settings: between its sticky header and save bar),
   `placeholder` is what the field says when it holds no readable time, and
   `disabled` makes the field inert (a closed day). FieldPopover is exported
   for the Settings time-zone list, with the same `bounds` option.

   Phase 130.2b — the theme travels with the field. A portal does not inherit
   custom properties from its React parent, only from its DOM parent, and
   Settings has no dialog: its pickers went to <body>, outside the
   `.restaurant-theme` scope, and painted the shipped gold beside burgundy
   controls. The popover now lands in the nearest themed ancestor — the
   dialog when there is one (unchanged for reservations), otherwise the
   field's own `.restaurant-theme` — so every token the field sees (primary,
   ink, ring, the contrast-solved foreground, surfaces) is the one the popup
   sees, with nothing copied. That host is display:contents, so it has no box:
   a box-less host is treated as the viewport rather than clamped to 0x0
   (the Phase 130.0b lesson). The period column is a fixed pair, not a wheel:
   two equal halves that fill the column (`rsv-tp__list--period`).
   ═══════════════════════════════════════════════════════════════════════ */

const GAP = 6;
const EDGE = 8;

const FOCUSABLE = 'button:not(:disabled), [tabindex="0"], input:not(:disabled)';

/** Fixed-position popover beside `anchorRef`, inside the nearest dialog
    (or, when `bounds` returns a box, inside that box and the viewport).
    Rendered into the nearest themed ancestor so it inherits its tokens. */
export function FieldPopover({ anchorRef, onTabAway, className = "", bounds = null, children }) {
  const popRef = useRef(null);
  const [host, setHost] = useState(null);
  const [rtl, setRtl] = useState(false);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    setHost(anchor?.closest(".modal") || anchor?.closest(".restaurant-theme") || document.body);
    setRtl(getComputedStyle(anchor || document.documentElement).direction === "rtl");
  }, [anchorRef]);

  useLayoutEffect(() => {
    const pop = popRef.current;
    const anchor = anchorRef.current;
    if (!pop || !anchor || !host) return undefined;
    const place = () => {
      if (!anchor.isConnected) return;
      const a = anchor.getBoundingClientRect();
      const hostBox = host === document.body ? null : host.getBoundingClientRect();
      const box = (bounds && bounds()) || (hasArea(hostBox) ? hostBox : { left: 0, top: 0, right: innerWidth, bottom: innerHeight });
      const L = Math.max(box.left + EDGE, EDGE);
      const R = Math.min(box.right - EDGE, innerWidth - EDGE);
      const T = Math.max(box.top + EDGE, EDGE);
      const B = Math.min(box.bottom - EDGE, innerHeight - EDGE);
      pop.style.maxHeight = "none";
      const w = pop.offsetWidth;
      const h = pop.scrollHeight;
      const below = B - (a.bottom + GAP);
      const above = (a.top - GAP) - T;
      let top;
      if (h <= below) top = a.bottom + GAP;
      else if (h <= above) top = a.top - GAP - h;
      /* Neither side is tall enough (short landscape): use the dialog's whole
         height, sliding over the field rather than squeezing into a sliver,
         and scroll only if even that is too short. */
      else if (h <= B - T) top = Math.min(Math.max(a.bottom + GAP, T), B - h);
      else { top = T; pop.style.maxHeight = `${B - T}px`; }
      let left = rtl ? a.right - w : a.left;
      left = Math.min(Math.max(left, L), Math.max(L, R - w));
      /* Measure where (0,0) actually lands: a transformed dialog becomes
         the containing block of fixed content, so correct by the offset. */
      pop.style.left = "0px"; pop.style.top = "0px";
      const origin = pop.getBoundingClientRect();
      pop.style.left = `${Math.round(left - origin.left)}px`;
      pop.style.top = `${Math.round(top - origin.top)}px`;
    };
    place();
    const ro = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    ro?.observe(pop);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      ro?.disconnect();
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [host, anchorRef, rtl, bounds]);

  if (!host) return null;
  return createPortal(
    <div
      ref={popRef}
      className={`rsv-pop ${className}`}
      onKeyDown={(e) => {
        if (e.key !== "Tab") return;
        const list = [...popRef.current.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null);
        if (!list.length) return;
        const first = list[0], last = list[list.length - 1];
        if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); onTabAway("next"); }
        else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); onTabAway("prev"); }
      }}
    >
      {children}
    </div>,
    host,
  );
}

/* After the picker closes on Tab, focus continues from its field. */
function focusFrom(anchor, dir) {
  if (!anchor) return;
  if (dir === "prev") { anchor.focus({ preventScroll: true }); return; }
  const scope = anchor.closest(".modal") || document;
  const all = [...scope.querySelectorAll(FOCUSABLE)].filter((el) => el.offsetParent !== null && !el.closest(".rsv-pop"));
  const at = all.indexOf(anchor);
  let next = all[at + 1] || anchor;
  /* A radio group is one Tab stop, on its checked option — as the browser does. */
  if (next.type === "radio" && next.name) {
    next = [...scope.querySelectorAll(`input[type="radio"][name="${CSS.escape(next.name)}"]`)].find((r) => r.checked) || next;
  }
  next.focus({ preventScroll: true });
}

/** One field's open / close: a press on the trigger that has just closed
    the picker (its mousedown counted as "outside") must not reopen it in the
    same gesture, and closing can hand focus back to the field. */
function usePicker(open, onOpen, onClose, btnRef) {
  const closedAt = useRef(0);
  const close = (refocus) => {
    closedAt.current = Date.now();
    onClose();
    if (refocus) requestAnimationFrame(() => btnRef.current?.focus({ preventScroll: true }));
  };
  const toggle = () => {
    if (open) { close(true); return; }
    if (Date.now() - closedAt.current < 250) return;
    onOpen();
  };
  return { close, toggle };
}

/* ── Date ─────────────────────────────────────────────────────────────── */

export function ReservationDateField({ id, labelId, describedBy, invalid, value, todayKey, open, onOpen, onClose, onChange }) {
  const { t, language } = useLanguage();
  const btnRef = useRef(null);
  const valueId = `${id}-value`;
  const sameYear = value?.slice(0, 4) === todayKey?.slice(0, 4);
  const text = formatDayKey(value, language, sameYear
    ? { weekday: "short", day: "numeric", month: "short" }
    : { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const full = formatDayKey(value, language, { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  const { close, toggle } = usePicker(open, onOpen, onClose, btnRef);

  /* Arrow keys move through the day grid (the calendar itself is a set of
     buttons); the month only changes through its own arrows. */
  function onGridKey(e) {
    const cell = e.target.closest?.(".ad-cal__day");
    if (!cell) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    if (step === undefined) return;
    const rtl = getComputedStyle(cell).direction === "rtl";
    const delta = rtl && (e.key === "ArrowLeft" || e.key === "ArrowRight") ? -step : step;
    const cells = [...cell.parentElement.querySelectorAll(".ad-cal__day")];
    const next = cells[cells.indexOf(cell) + delta];
    if (next && !next.disabled) { e.preventDefault(); next.focus(); }
  }

  /* Start on the chosen day rather than the month arrow. */
  useEffect(() => {
    if (!open) return undefined;
    const f = requestAnimationFrame(() => {
      document.querySelector(".rsv-pop--date .ad-cal__day[data-selected='true']")?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(f);
  }, [open]);

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`input rsv-pick ${invalid ? "input--error" : ""} ${open ? "is-open" : ""}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-describedby={describedBy}
        onClick={toggle}
      >
        <span id={valueId} className="rsv-pick__value" aria-label={full}>{text}</span>
        <CalendarDays className="rsv-pick__icon" size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        <FieldPopover anchorRef={btnRef} className="rsv-pop--date" onTabAway={(dir) => { close(false); focusFrom(btnRef.current, dir); }}>
          <div onKeyDown={onGridKey}>
            <PeriodCalendar
              type="day"
              anchor={value}
              todayKey={todayKey}
              allowFuture
              todayLabel={t("reservations.today", "Today")}
              dialogLabel={t("reservations.chooseDate", "Choose date")}
              onPick={(key) => { onChange(key); close(true); }}
              onClose={() => close(document.activeElement === document.body || !!document.activeElement?.closest?.(".rsv-pop"))}
            />
          </div>
        </FieldPopover>
      )}
    </>
  );
}

/* ── Time ─────────────────────────────────────────────────────────────── */

const HOURS = [12, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const two = (n) => String(n).padStart(2, "0");

/** One scrollable column of choices: a listbox with a roving selection. */
function Column({ id, label, options, value, onChange, onEnter, render, wheel = false, period = false }) {
  const listRef = useRef(null);
  const first = useRef(true);
  const at = options.indexOf(value);

  /* Keep the chosen value in view, centred; instantly on open. */
  useLayoutEffect(() => {
    const list = listRef.current;
    const opt = list?.querySelector('[aria-selected="true"]');
    if (!list || !opt) return;
    const top = opt.offsetTop - (list.clientHeight - opt.offsetHeight) / 2;
    const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
    list.scrollTo({ top, behavior: first.current || reduce ? "auto" : "smooth" });
    first.current = false;
  }, [value, options.length]);

  function onKey(e) {
    const n = options.length;
    const map = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: n - 1, PageDown: at + 4, PageUp: at - 4 };
    if (e.key === "Enter") { e.preventDefault(); onEnter(); return; }
    if (!(e.key in map)) return;
    e.preventDefault();
    const raw = map[e.key];
    const i = e.key === "ArrowDown" || e.key === "ArrowUp" ? (raw + n) % n : Math.min(Math.max(raw, 0), n - 1);
    onChange(options[i]);
  }

  return (
    <div className="rsv-tp__col">
      <span className="rsv-tp__head" id={`${id}-h`}>{label}</span>
      <div
        ref={listRef}
        className={`rsv-tp__list ${wheel ? "rsv-tp__list--wheel" : ""} ${period ? "rsv-tp__list--period" : ""}`}
        role="listbox"
        tabIndex={0}
        aria-labelledby={`${id}-h`}
        aria-activedescendant={at >= 0 ? `${id}-${at}` : undefined}
        onKeyDown={onKey}
      >
        {options.map((o, i) => (
          <div
            key={o}
            id={`${id}-${i}`}
            role="option"
            aria-selected={o === value}
            className={`rsv-tp__opt ${o === value ? "is-on" : ""}`}
            onClick={() => onChange(o)}
          >
            {render(o)}
          </div>
        ))}
      </div>
    </div>
  );
}

function TimePanel({ value, onApply, panelRef }) {
  const { t, language } = useLanguage();
  const uid = useId();
  const start = useMemo(() => clockParts(value) || { hour: 7, minute: 0, period: "pm" }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [draft, setDraft] = useState(start);
  const [fine, setFine] = useState(start.minute % MINUTE_STEP !== 0);
  const names = useMemo(() => dayPeriodNames(language), [language]);
  const minutes = useMemo(() => minuteChoices(fine ? 1 : MINUTE_STEP, draft.minute), [fine, draft.minute]);
  const apply = () => { const key = timeKeyFromParts(draft); if (key) onApply(key); };
  const preview = formatTimeKey(timeKeyFromParts(draft), language);

  /* The hour column takes focus first: the keyboard starts on a choice. */
  useEffect(() => {
    const f = requestAnimationFrame(() => panelRef.current?.querySelector(".rsv-tp__list")?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={panelRef} className="rsv-tp" role="dialog" aria-modal="false" aria-label={t("reservations.chooseTime", "Choose time")}>
      <p className="rsv-tp__preview" aria-live="polite"><bdi>{preview}</bdi></p>
      <div className="rsv-tp__cols" dir="ltr">
        <Column
          id={`${uid}-h`} label={t("reservations.hour", "Hour")} options={HOURS} value={draft.hour} wheel
          onChange={(hour) => setDraft((d) => ({ ...d, hour }))} onEnter={apply} render={two}
        />
        <Column
          id={`${uid}-m`} label={t("reservations.minute", "Minute")} options={minutes} value={draft.minute} wheel
          onChange={(minute) => setDraft((d) => ({ ...d, minute }))} onEnter={apply} render={two}
        />
        <Column
          id={`${uid}-p`} label={t("reservations.dayPeriod", "AM / PM")} options={["am", "pm"]} value={draft.period} period
          onChange={(period) => setDraft((d) => ({ ...d, period }))} onEnter={apply} render={(p) => names[p]}
        />
      </div>
      <div className="rsv-tp__foot">
        <button type="button" className="rsv-tp__fine" aria-pressed={fine} onClick={() => setFine((f) => !f)}>
          {t("reservations.everyMinute", "Every minute")}
        </button>
        <button type="button" className="rsv-tp__done" onClick={apply}>{t("reservations.timeDone", "Done")}</button>
      </div>
    </div>
  );
}

export function ReservationTimeField({ id, labelId, describedBy, invalid, value, open, onOpen, onClose, onChange, bounds = null, placeholder = "", disabled = false, className = "" }) {
  const { language } = useLanguage();
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const valueId = `${id}-value`;
  const { close, toggle } = usePicker(open, onOpen, onClose, btnRef);

  /* Escape and a press outside cancel: the draft keeps its time. */
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } };
    const onDown = (e) => {
      if (panelRef.current?.contains(e.target) || btnRef.current?.contains(e.target)) return;
      close(false);
    };
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("touchstart", onDown);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("touchstart", onDown);
    };
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`input rsv-pick ${invalid ? "input--error" : ""} ${open ? "is-open" : ""} ${className}`.trim()}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-invalid={invalid || undefined}
        disabled={disabled || undefined}
        aria-labelledby={`${labelId} ${valueId}`}
        aria-describedby={describedBy}
        onClick={toggle}
      >
        <bdi id={valueId} className="rsv-pick__value">{formatTimeKey(value, language) || placeholder}</bdi>
        <Clock className="rsv-pick__icon" size={16} strokeWidth={2} aria-hidden="true" />
      </button>
      {open && (
        <FieldPopover anchorRef={btnRef} className="rsv-pop--time" bounds={bounds} onTabAway={(dir) => { close(false); focusFrom(btnRef.current, dir); }}>
          <TimePanel
            value={value}
            panelRef={panelRef}
            onApply={(key) => { onChange(key); close(true); }}
          />
        </FieldPopover>
      )}
    </>
  );
}
