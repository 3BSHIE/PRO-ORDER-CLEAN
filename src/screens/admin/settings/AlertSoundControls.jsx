import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronLeft, ChevronRight, ChevronDown, Play, Square, Check, Search,
  Volume1, Volume2, VolumeX,
} from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { SOUND_TYPES, soundLabel } from "../../../lib/alertSound.js";
import { ALERT_PURPOSE_IDS } from "../../../lib/alertPurposes.js";
import AnchoredPopover from "./AnchoredPopover.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   AlertSoundControls — Phase 130.3. The controls both alert cards share.

   SoundSelectField — ONE component for all three alert purposes (New Order,
   Canceled Order, Staff Call): previous · current sound (opens the chooser)
   · next · play. Presentation only — the card reports a deliberate choice
   upward through its existing onChange(patch, purposeId) and the screen's
   one draft holds it until Save.

     A deliberate choice — a chooser row, Previous, Next — changes that one
     field and plays the new sound once at the group's draft volume.
     Opening, hovering, focusing, searching, closing, moving the volume and
     every re-render play nothing. A row's own Play button only previews:
     it neither selects nor closes. Previous / Next step through the
     catalogue in order and wrap, and never skip a sound another purpose
     holds — the screen's distinct-sound rule decides at Save, and a
     temporary duplicate is what makes a straight swap possible.

   VolumeControl — the 0–100 % slider over the stored 0..1 value, same step
   and conversion as before, with a readable value and a speaker that says
   muted / low / high.
   ═══════════════════════════════════════════════════════════════════════ */

const PURPOSE_TAG = {
  [ALERT_PURPOSE_IDS.NEW_ORDER]: ["kitchen.usedForNewOrder", "New order"],
  [ALERT_PURPOSE_IDS.CANCELED_ORDER]: ["kitchen.usedForCanceled", "Canceled order"],
  [ALERT_PURPOSE_IDS.STAFF_CALL]: ["kitchen.usedForStaffCall", "Staff call"],
};

/**
 * @param {object} p
 * @param {string} p.id          alertSoundFieldId(purposeId) — lands on the main button
 * @param {string} p.group       "kitchen" | "staffCall" — audition ownership
 * @param {string} p.purposeId
 * @param {string} p.label
 * @param {string} p.value       the draft sound id
 * @param {(sound:string)=>void} p.onSelect
 * @param {boolean} p.disabled   the group's sound is off
 * @param {string|null} p.error  conflict message, or null
 * @param {number} p.volume      the group's draft volume, 0..1
 * @param {Array<{id:string, sound:string}>} p.assignments every purpose's current draft sound
 * @param {ReturnType<import("./useSoundAudition.js").useSoundAudition>} p.audition
 * @param {() => object|null} [p.bounds]
 * @param {string} [p.fallbackFocusId] where a blocked Save lands while this field is off
 */
export function SoundSelectField({
  id, group, purposeId, label, value, onSelect, disabled, error, volume,
  assignments, audition, bounds, fallbackFocusId,
}) {
  const { t } = useLanguage();
  const triggerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const errorId = `${id}-error`;
  const fieldOwner = `${group}:${purposeId}`;
  const rowOwner = `${group}:row:${purposeId}`;

  /* The value a rapid second step builds on: the draft prop is refreshed on
     every render, and this follows it — but a step updates it at once, so
     two clicks inside one frame never both start from the same sound. */
  const valueRef = useRef(value);
  useEffect(() => { valueRef.current = value; }, [value]);

  const name = soundLabel(value, t);
  const playing = audition.isPlaying(fieldOwner);
  const note = audition.state.owner === fieldOwner ? audition.state.status : null;
  const { stop } = audition;

  function choose(next) {
    if (next === valueRef.current) return false;
    valueRef.current = next;
    onSelect(next);
    audition.play(next, volume, fieldOwner);
    return true;
  }

  function step(dir) {
    const n = SOUND_TYPES.length;
    const at = Math.max(0, SOUND_TYPES.indexOf(valueRef.current));
    choose(SOUND_TYPES[(at + dir + n) % n]);
  }

  /* Switching the group off while its chooser is open closes it, stops the
     preview it owns and puts focus somewhere that still works. */
  useEffect(() => {
    if (!disabled || !open) return;
    const pop = document.querySelector(".ssf-pop");
    const hadFocus = !!pop && pop.contains(document.activeElement);
    setOpen(false);
    stop(rowOwner);
    if (hadFocus && fallbackFocusId) document.getElementById(fallbackFocusId)?.focus({ preventScroll: true });
  }, [disabled, open, stop, rowOwner, fallbackFocusId]);

  const prevLabel = `${t("kitchen.previousSound", "Previous sound")}: ${label}`;
  const nextLabel = `${t("kitchen.nextSound", "Next sound")}: ${label}`;
  const playLabel = (playing ? t("kitchen.stopSound", "Stop {sound}") : t("kitchen.playSound", "Play {sound}"))
    .replace("{sound}", name);

  return (
    <div className={`field mm-field ssf ${error ? "ssf--error" : ""}`}>
      <span className="field__label" id={`${id}-label`}>{label}</span>
      <div className="ssf__row">
        <button
          type="button"
          className="ssf__btn ssf__step ssf__step--prev"
          onClick={() => step(-1)}
          disabled={disabled}
          aria-label={prevLabel}
          title={prevLabel}
        >
          <ChevronLeft size={17} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <button
          ref={triggerRef}
          id={id}
          type="button"
          className={`ssf__trigger ${error ? "input--error" : ""}`}
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-labelledby={`${id}-label ${id}-value`}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? errorId : undefined}
          data-focus-fallback={fallbackFocusId}
          disabled={disabled}
          title={name}
          onClick={() => setOpen((o) => !o)}
        >
          <span id={`${id}-value`} className="ssf__name">{name}</span>
          <ChevronDown size={15} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="ssf__btn ssf__step ssf__step--next"
          onClick={() => step(1)}
          disabled={disabled}
          aria-label={nextLabel}
          title={nextLabel}
        >
          <ChevronRight size={17} strokeWidth={2.2} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={`ssf__btn ssf__play ${playing ? "is-playing" : ""}`}
          onClick={() => (playing ? stop(fieldOwner) : audition.play(valueRef.current, volume, fieldOwner))}
          disabled={disabled}
          aria-label={playLabel}
          title={playLabel}
        >
          {playing
            ? <Square size={13} strokeWidth={2.4} fill="currentColor" aria-hidden="true" />
            : <Play size={15} strokeWidth={2.4} aria-hidden="true" />}
        </button>
      </div>

      {error && (
        <p className="th-color__error ssf__error" id={errorId} role="alert">{error}</p>
      )}
      {(note === "muted" || note === "unavailable") && (
        <p className="ssf__note" role="status">
          {note === "muted"
            ? t("kitchen.auditionMuted", "Volume is at 0% — nothing plays.")
            : t("kitchen.auditionUnavailable", "This browser can't play the sound right now.")}
        </p>
      )}

      {open && (
        <AnchoredPopover
          anchorRef={triggerRef}
          bounds={bounds}
          onClose={() => { setOpen(false); stop(rowOwner); }}
          className="ssf-pop"
          label={`${label}: ${t("kitchen.chooseSound", "Choose a sound")}`}
          revealToFit
          contentScrolls
        >
          <SoundList
            id={id}
            purposeId={purposeId}
            value={value}
            volume={volume}
            assignments={assignments}
            audition={audition}
            rowOwner={rowOwner}
            onChoose={(sound) => {
              setOpen(false);
              stop(rowOwner);
              choose(sound);
              triggerRef.current?.focus({ preventScroll: true });
            }}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

function SoundList({ id, purposeId, value, volume, assignments, audition, rowOwner, onChoose }) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState("");
  const listRef = useRef(null);
  const { stop } = audition;

  const taken = useMemo(() => {
    const map = {};
    for (const a of assignments || []) if (a.id !== purposeId && a.sound) (map[a.sound] ||= []).push(a.id);
    return map;
  }, [assignments, purposeId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    const all = SOUND_TYPES.map((sound) => ({ sound, name: soundLabel(sound, t) }));
    return q ? all.filter((o) => o.name.toLowerCase().includes(q) || o.sound.toLowerCase().includes(q)) : all;
  }, [query, language]); // eslint-disable-line react-hooks/exhaustive-deps

  const [active, setActive] = useState(() => Math.max(0, SOUND_TYPES.indexOf(value)));
  useEffect(() => {
    if (!query) setActive(Math.max(0, filtered.findIndex((o) => o.sound === value)));
    else setActive(0);
  }, [filtered]); // eslint-disable-line react-hooks/exhaustive-deps

  const focusRow = (i) => {
    const btn = listRef.current?.querySelector(`[data-index="${i}"] .ssf-opt__pick`);
    btn?.focus({ preventScroll: true });
  };

  /* Open on the chosen sound, scrolled into view inside the list only. */
  useEffect(() => {
    const frame = requestAnimationFrame(() => focusRow(active));
    return () => cancelAnimationFrame(frame);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector(`[data-index="${active}"]`);
    if (!list || !row) return;
    const lr = list.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top + 4;
    else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom + 4;
  }, [active]);

  /* A row preview never outlives its list. */
  useEffect(() => () => stop(rowOwner), [stop, rowOwner]);

  function onKeyDown(e) {
    const last = filtered.length - 1;
    if (last < 0) return;
    let next = null;
    const inSearch = e.target.classList?.contains("ssf-search__input");
    if (e.key === "ArrowDown") next = inSearch ? active : Math.min(last, active + 1);
    else if (e.key === "ArrowUp") next = Math.max(0, active - 1);
    else if (e.key === "Home" && !inSearch) next = 0;
    else if (e.key === "End" && !inSearch) next = last;
    else if (e.key === "Enter" && inSearch) { e.preventDefault(); onChoose(filtered[active].sound); return; }
    if (next === null) return;
    e.preventDefault();
    setActive(next);
    focusRow(next);
  }

  const listId = `${id}-list`;
  return (
    <div className="ssf-pop__body" onKeyDown={onKeyDown}>
      <div className="stf-search ssf-search">
        <Search size={14} strokeWidth={2.2} aria-hidden="true" />
        <input
          type="text"
          className="stf-search__input ssf-search__input"
          value={query}
          placeholder={t("kitchen.searchSounds", "Search sounds")}
          aria-label={t("kitchen.searchSounds", "Search sounds")}
          aria-controls={listId}
          autoComplete="off"
          spellCheck="false"
          onChange={(e) => setQuery(e.target.value)}
        />
      </div>
      <ul ref={listRef} id={listId} className="ssf-list">
        {filtered.map((o, i) => {
          const selected = o.sound === value;
          const isActive = i === active;
          const previewing = audition.isPlaying(rowOwner, o.sound);
          const usedBy = taken[o.sound];
          const rowPlay = (previewing ? t("kitchen.stopSound", "Stop {sound}") : t("kitchen.playSound", "Play {sound}"))
            .replace("{sound}", o.name);
          return (
            <li
              key={o.sound}
              data-index={i}
              className={`ssf-opt${selected ? " is-selected" : ""}${isActive ? " is-active" : ""}`}
            >
              <button
                type="button"
                className="ssf-opt__pick"
                tabIndex={isActive ? 0 : -1}
                aria-current={selected ? "true" : undefined}
                onFocus={() => setActive(i)}
                onClick={() => onChoose(o.sound)}
              >
                <span className="ssf-opt__check" aria-hidden="true">{selected && <Check size={14} strokeWidth={2.6} />}</span>
                <span className="ssf-opt__name">{o.name}</span>
                {usedBy && (
                  <span className="ssf-opt__tag">
                    {usedBy.map((p) => t(PURPOSE_TAG[p][0], PURPOSE_TAG[p][1])).join(" · ")}
                  </span>
                )}
                {selected && <span className="sr-only">, {t("kitchen.soundSelected", "selected")}</span>}
              </button>
              <button
                type="button"
                className={`ssf-opt__play ${previewing ? "is-playing" : ""}`}
                tabIndex={isActive ? 0 : -1}
                aria-label={rowPlay}
                title={rowPlay}
                onFocus={() => setActive(i)}
                onClick={() => (previewing ? stop(rowOwner) : audition.play(o.sound, volume, rowOwner))}
              >
                {previewing
                  ? <Square size={11} strokeWidth={2.4} fill="currentColor" aria-hidden="true" />
                  : <Play size={13} strokeWidth={2.4} aria-hidden="true" />}
              </button>
            </li>
          );
        })}
      </ul>
      {filtered.length === 0 && (
        <p className="stf-empty" role="status">{t("kitchen.noSoundsMatch", "No sounds match your search.")}</p>
      )}
    </div>
  );
}

/**
 * The group volume: 0–100 % over the stored 0..1, step 5, as before.
 */
export function VolumeControl({ id, value, onChange, disabled }) {
  const { t } = useLanguage();
  const pct = Math.round(value * 100);
  const Icon = pct === 0 ? VolumeX : pct < 50 ? Volume1 : Volume2;
  return (
    <div className={`field mm-field svol ${disabled ? "is-disabled" : ""}`}>
      <div className="svol__head">
        <label className="field__label" htmlFor={id}>{t("kitchen.volume", "Volume")}</label>
        <output className="svol__value" htmlFor={id}>
          {pct}%{pct === 0 && <span className="svol__muted"> · {t("kitchen.volumeMuted", "Muted")}</span>}
        </output>
      </div>
      <div className="svol__row">
        <Icon className="svol__icon" size={17} strokeWidth={2} aria-hidden="true" />
        <input
          id={id}
          className="svol__range"
          type="range"
          min="0"
          max="100"
          step="5"
          value={pct}
          aria-valuetext={`${pct}%`}
          disabled={disabled}
          style={{ "--svol-fill": `${pct}%` }}
          onChange={(e) => onChange(Number(e.target.value) / 100)}
        />
      </div>
    </div>
  );
}
