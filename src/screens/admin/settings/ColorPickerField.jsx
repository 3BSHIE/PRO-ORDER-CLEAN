import { useEffect, useRef, useState } from "react";
import { Pipette } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import {
  channelsFor,
  hexToHsv,
  hsvToHex,
  normalizeHexText,
  parseChannels,
} from "../../../lib/colorModel.js";
import { createColorHistory, historyKey, isTextEntryEvent, recordEdit, redoColor, undoColor } from "../../../lib/colorHistory.js";
import { sampleScreenColor, screenColorSupported } from "../../../lib/screenColor.js";
import AnchoredPopover from "./AnchoredPopover.jsx";

const FORMATS = ["hex", "rgb", "hsl"];

/* Pointer capture keeps a drag tracking outside the plane; if the browser
   refuses it (an unknown or finished pointer), picking still works. */
function capture(el, pointerId) {
  try { el?.setPointerCapture?.(pointerId); } catch { /* not capturable */ }
}
const CHANNEL_LABELS = { rgb: ["R", "G", "B"], hsl: ["H", "S", "L"] };
const CHANNEL_NAMES = {
  rgb: ["admin.colorRed", "admin.colorGreen", "admin.colorBlue"],
  hsl: ["admin.colorHue", "admin.colorSaturation", "admin.colorLightness"],
};
const CHANNEL_FALLBACK = { rgb: ["Red", "Green", "Blue"], hsl: ["Hue", "Saturation", "Lightness"] };

/**
 * ColorPickerField — Phase 130.1, compacted in 130.1a.
 *
 * Closed, a Branding colour is one compact swatch button (a 44px target with
 * a two-tone safe border, so black and white both stay visible) that names
 * the field and its exact colour: "Primary Color, #C8A96A. Open colour
 * picker". All HEX / RGB / HSL entry lives inside the picker.
 *
 * An invalid colour is never hidden by closing the picker: the swatch keeps
 * an error mark and an anchored message below it (linked by
 * aria-describedby), and a blocked Save reopens this picker on the exact
 * field that is wrong (the Settings screen passes focusEntryToken).
 *
 * The draft model is the Settings screen's, unchanged:
 *   · `hexText` is what the owner typed (HEX); `onHexText` keeps it verbatim
 *     and the screen previews whatever parses;
 *   · `onPick(hex)` is a complete valid colour (plane, hue, valid RGB/HSL);
 *   · `entry` is RGB/HSL input that does not parse yet. It lives in the
 *     screen's state (`onEntry`), so it survives closing the picker, marks
 *     Branding unsaved and blocks Save exactly as an invalid HEX does — the
 *     last valid colour stays on screen and nothing is ever rounded into a
 *     different, "nearby" colour.
 *
 * Opening the picker, closing it or switching format never changes the
 * colour: all three only display the current one.
 *
 * Phase 130.1b — Ctrl+Z / Ctrl+Shift+Z (and Ctrl+Y, ⌘ on a Mac) step this
 * colour back and forward while the picker is open. A whole drag, one arrow
 * press or hold, or one visit to a text field is ONE step. The history is
 * kept here, so it survives closing and reopening the picker, and it moves
 * only this field's draft colour — nothing is saved. With nothing to undo,
 * the keys are left to the text field's own native undo.
 *
 * Phase 130.1c —
 *   · the history is scoped to an editing baseline: `historyEpoch` changes
 *     (Save that committed settings, Discard, Reset, a clean refresh that
 *     adopted a new colour) start a fresh one, and an edit still open across
 *     that change is dropped (see colorHistory);
 *   · text fields (HEX, R/G/B, H/S/L) ALWAYS keep the browser's own text
 *     undo/redo — the colour history answers only on the plane, the hue
 *     strip, the format buttons and the eyedropper, and on the closed swatch
 *     while it has focus;
 *   · the eyedropper samples a colour from the screen through the browser's
 *     EyeDropper (screenColor.js): one sample is one history step, a cancel
 *     or failure changes nothing.
 */
export default function ColorPickerField({
  field,
  label,
  color,          // the last valid colour, "#rrggbb"
  hexText,        // raw HEX text (may be invalid)
  error,          // translated message for invalid HEX, or null
  entry,          // {format, values} | null — invalid RGB/HSL entry
  onHexText,
  onPick,
  onEntry,
  open,
  onOpenChange,
  focusEntryToken,
  bounds,
  historyEpoch = 0,
}) {
  const { t } = useLanguage();
  const swatchRef = useRef(null);
  /* Undo history for this colour (see colorHistory), one per editing
     baseline. Reset during render, so nothing — not even the cleanup of a
     picker closing in the same commit — can write into the old one after
     the baseline moved. */
  const historyRef = useRef(createColorHistory());
  const epochRef = useRef(historyEpoch);
  if (epochRef.current !== historyEpoch) {
    epochRef.current = historyEpoch;
    historyRef.current = createColorHistory();
  }
  const swatchId = `st-swatch-${field}`;
  const errorId = `${swatchId}-error`;
  const popId = `st-colorpop-${field}`;
  const shown = normalizeHexText(color) || "#888888";
  const entryError = entry
    ? (entry.format === "rgb"
        ? t("admin.colorRgbError", "Enter whole numbers from 0 to 255 for R, G and B.")
        : t("admin.colorHslError", "Enter whole numbers: H 0–360, S and L 0–100."))
    : null;
  const message = error || entryError;

  const openLabel = t("admin.colorPickerOpen", "{label}, {value}. Open colour picker")
    .replace("{label}", label)
    .replace("{value}", shown.toUpperCase());

  /* One undo/redo step on this colour → the colour applied, or null. */
  const stepHistory = (action, current) => {
    const step = action === "undo"
      ? undoColor(historyRef.current, current)
      : redoColor(historyRef.current, current);
    if (!step) return null;
    historyRef.current = step.history;
    onEntry(null);
    onPick(step.color);
    return step.color;
  };
  /* The closed swatch answers Ctrl/⌘+Z and Ctrl/⌘+Shift+Z (Ctrl+Y) while it
     has focus, for this field only. Open, the picker body handles them. */
  const onSwatchKey = (e) => {
    if (open) return;
    const action = historyKey(e);
    if (!action) return;
    if (stepHistory(action, shown)) { e.preventDefault(); e.stopPropagation(); }
  };

  return (
    <div className="stc-field">
      <button
        ref={swatchRef}
        id={swatchId}
        type="button"
        className={`stc-swatch${message ? " stc-swatch--error" : ""}`}
        aria-label={openLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-describedby={message ? errorId : undefined}
        aria-keyshortcuts="Control+Z Control+Shift+Z"
        onClick={() => onOpenChange(!open)}
        onKeyDown={onSwatchKey}
      >
        <span className="stc-swatch__chip" style={{ "--stc-color": shown }} aria-hidden="true">
          {message && <span className="stc-swatch__flag">!</span>}
        </span>
        <span className="stc-swatch__text" aria-hidden="true">
          <span className="stc-swatch__label">{label}</span>
          <span className="stc-swatch__value" dir="ltr">{shown.toUpperCase()}</span>
        </span>
      </button>
      {message && (
        <p className="th-color__error stc-field__error" id={errorId}>
          <span className="sr-only">{label}: </span>{message}
        </p>
      )}
      {open && (
        <AnchoredPopover
          id={popId}
          anchorRef={swatchRef}
          bounds={bounds}
          onClose={() => onOpenChange(false)}
          className="stc-pop"
          revealToFit
          label={t("admin.colorPickerTitle", "{label} colour").replace("{label}", label)}
        >
          <PickerBody
            field={field}
            label={label}
            color={shown}
            hexText={hexText}
            hexError={error}
            entry={entry}
            entryError={entryError}
            onHexText={onHexText}
            onPick={onPick}
            onEntry={onEntry}
            focusEntryToken={focusEntryToken}
            historyRef={historyRef}
            epochRef={epochRef}
            stepHistory={stepHistory}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

function PickerBody({ field, label, color, hexText, hexError, entry, entryError, onHexText, onPick, onEntry, focusEntryToken, historyRef, epochRef, stepHistory }) {
  const { t } = useLanguage();
  const [format, setFormat] = useState(entry?.format || "hex");

  /* ── Undo / redo ──────────────────────────────────────────────────────
     `live` is the colour as of the latest change, including a drag move
     that has not re-rendered yet. An edit opens on its first change and
     closes on pointer-up, key-up or leaving a field. */
  const live = useRef(color);
  live.current = color;
  const editFrom = useRef(null);
  const editEpoch = useRef(null);
  const beginEdit = () => {
    if (editFrom.current !== null) return;
    editFrom.current = live.current;
    editEpoch.current = epochRef.current;
  };
  const endEdit = () => {
    if (editFrom.current === null) return;
    /* An edit that began under an older baseline (Discard, Save, Reset
       landed mid-gesture) is dropped rather than written into the new one. */
    if (editEpoch.current === epochRef.current) {
      historyRef.current = recordEdit(historyRef.current, editFrom.current, live.current);
    }
    editFrom.current = null;
  };
  /* Closing the picker mid-drag or mid-entry finishes that edit: the colour
     it reached is already the draft, so it becomes one step. */
  const endEditRef = useRef(endEdit);
  endEditRef.current = endEdit;
  useEffect(() => () => endEditRef.current(), []);
  const onHistoryKey = (e) => {
    const action = historyKey(e);
    if (!action) return;
    /* Text fields keep native text undo/redo, history or not. */
    if (isTextEntryEvent(e)) return;
    endEdit();
    const applied = stepHistory(action, live.current);
    if (!applied) return;
    e.preventDefault();
    e.stopPropagation();
    live.current = applied;
  };

  /* ── Eyedropper (screen colour sampling) ─────────────────────────────────
     Feature-detected; the browser's own picker, started by this click only.
     A pick is ONE edit through the same draft path as every other colour.
     Cancel, failure, closing the picker or a new baseline change nothing. */
  const eyeRef = useRef(null);
  const sampling = useRef(null);
  const [sampleNote, setSampleNote] = useState(null); // null | "unsupported" | "failed"
  const eyeSupported = screenColorSupported();
  useEffect(() => () => { sampling.current?.abort(); sampling.current = null; }, []);
  const sampleFromScreen = async () => {
    if (!eyeSupported) { setSampleNote("unsupported"); return; }
    if (sampling.current) return;
    endEdit();
    setSampleNote(null);
    const ctl = new AbortController();
    sampling.current = ctl;
    const epoch = epochRef.current;
    const out = await sampleScreenColor({ signal: ctl.signal });
    if (sampling.current !== ctl) return; // closed (aborted) meanwhile
    sampling.current = null;
    if (epoch !== epochRef.current) return; // baseline moved: stale sample
    eyeRef.current?.focus({ preventScroll: true });
    if (out.status === "failed") { setSampleNote("failed"); return; }
    if (out.status !== "picked") return; // canceled
    const before = live.current;
    if ((before || "").toLowerCase() === out.hex) return; // same colour: no step
    historyRef.current = recordEdit(historyRef.current, before, out.hex);
    live.current = out.hex;
    onEntry(null);
    onPick(out.hex);
  };
  /* HSV is held here so the hue survives a fully desaturated or black colour,
     where the hex alone no longer carries one. Re-derived only when the
     colour changes from OUTSIDE (typed HEX, Reset), never from our own drag. */
  const [hsv, setHsv] = useState(() => hexToHsv(color) || [0, 0, 53]);
  const ownHex = useRef(color);
  useEffect(() => {
    if (color === ownHex.current) return;
    ownHex.current = color;
    const next = hexToHsv(color);
    if (next) setHsv((prev) => (next[1] === 0 || next[2] === 0 ? [prev[0], next[1], next[2]] : next));
  }, [color]);

  const apply = (nextHsv) => {
    beginEdit();
    setHsv(nextHsv);
    const hex = hsvToHex(nextHsv);
    ownHex.current = hex;
    live.current = hex;
    onPick(hex);
  };

  /* ── Saturation/brightness plane ─────────────────────────────────────── */
  const planeRef = useRef(null);
  const fromPointer = (e) => {
    const r = planeRef.current.getBoundingClientRect();
    const x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    const y = Math.min(1, Math.max(0, (e.clientY - r.top) / r.height));
    apply([hsv[0], Math.round(x * 100), Math.round((1 - y) * 100)]);
  };
  const planeDown = (e) => {
    e.preventDefault();
    planeRef.current.focus({ preventScroll: true });
    capture(planeRef.current, e.pointerId);
    fromPointer(e);
  };
  const planeMove = (e) => {
    if (e.buttons & 1) fromPointer(e);
  };
  const planeKey = (e) => {
    const step = e.shiftKey ? 10 : 1;
    let [h, s, v] = hsv;
    if (e.key === "ArrowLeft") s -= step;
    else if (e.key === "ArrowRight") s += step;
    else if (e.key === "ArrowUp") v += step;
    else if (e.key === "ArrowDown") v -= step;
    else return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    if (rtl && (e.key === "ArrowLeft" || e.key === "ArrowRight")) s = hsv[1] + (hsv[1] - s);
    apply([h, Math.min(100, Math.max(0, s)), Math.min(100, Math.max(0, v))]);
  };

  /* ── Hue ──────────────────────────────────────────────────────────────── */
  const hueRef = useRef(null);
  const hueFromPointer = (e) => {
    const r = hueRef.current.getBoundingClientRect();
    let x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
    if (getComputedStyle(hueRef.current).direction === "rtl") x = 1 - x;
    apply([Math.round(x * 359), hsv[1], hsv[2]]);
  };
  const hueDown = (e) => {
    e.preventDefault();
    hueRef.current.focus({ preventScroll: true });
    capture(hueRef.current, e.pointerId);
    hueFromPointer(e);
  };
  const hueMove = (e) => {
    if (e.buttons & 1) hueFromPointer(e);
  };
  const hueKey = (e) => {
    const step = e.shiftKey ? 10 : 1;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let h = hsv[0];
    if (e.key === "ArrowRight" || e.key === "ArrowUp") h += (rtl && e.key === "ArrowRight") ? -step : step;
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") h -= (rtl && e.key === "ArrowLeft") ? -step : step;
    else if (e.key === "Home") h = 0;
    else if (e.key === "End") h = 359;
    else return;
    e.preventDefault();
    apply([Math.min(359, Math.max(0, h)), hsv[1], hsv[2]]);
  };

  /* ── Numeric entry (RGB / HSL) ────────────────────────────────────────── */
  const [chan, setChan] = useState(() =>
    entry && entry.format !== "hex" ? entry.values : channelsFor(format === "hex" ? "rgb" : format, color)
  );
  const typedHex = useRef(null);
  useEffect(() => {
    if (format === "hex") return;
    if (entry && entry.format === format) { setChan(entry.values); return; }
    /* A colour that came from these very fields is not re-derived into them:
       HSL rounding would rewrite what the owner is typing. */
    if (typedHex.current === color) return;
    setChan(channelsFor(format, color));
  }, [format, color]); // eslint-disable-line react-hooks/exhaustive-deps

  const editChannel = (i, raw) => {
    /* Kept exactly as typed — "12.5" or "-4" is shown and refused, never
       quietly turned into a different number. */
    const values = chan.map((v, j) => (j === i ? raw.slice(0, 4) : v));
    setChan(values);
    const { hex } = parseChannels(format, values);
    if (hex) {
      beginEdit();
      typedHex.current = hex;
      live.current = hex;
      onEntry(null);
      onPick(hex);
    } else {
      onEntry({ format, values });
    }
  };

  const invalid = entry && entry.format === format ? parseChannels(format, entry.values).invalid : [false, false, false];
  const chanRefs = useRef([]);
  const hexRef = useRef(null);
  /* A blocked Save reopens the picker on what is wrong: the first invalid
     RGB/HSL channel, or — Phase 130.1a, now that HEX lives only here — the
     HEX field itself. */
  useEffect(() => {
    if (!focusEntryToken || (!entry && !hexError)) return;
    if (entry) setFormat(entry.format);
    else setFormat("hex");
    const id = requestAnimationFrame(() => {
      if (entry) {
        const bad = parseChannels(entry.format, entry.values).invalid.findIndex(Boolean);
        chanRefs.current[Math.max(0, bad)]?.focus({ preventScroll: true });
      } else {
        hexRef.current?.focus({ preventScroll: true });
        hexRef.current?.select?.();
      }
    });
    return () => cancelAnimationFrame(id);
  }, [focusEntryToken]); // eslint-disable-line react-hooks/exhaustive-deps

  /* First focus goes to the plane, so the arrow keys work at once. */
  useEffect(() => {
    if (focusEntryToken && (entry || hexError)) return;
    const id = requestAnimationFrame(() => planeRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const hueColor = hsvToHex([hsv[0], 100, 100]);
  const valueText = t("admin.colorPlaneValue", "Saturation {s}%, brightness {v}%")
    .replace("{s}", String(Math.round(hsv[1])))
    .replace("{v}", String(Math.round(hsv[2])));

  return (
    <div className="stc-pop__body" onKeyDown={onHistoryKey}>
      <div
        ref={planeRef}
        className="stc-plane"
        style={{ "--stc-hue": hueColor }}
        role="slider"
        tabIndex={0}
        aria-label={t("admin.colorPlane", "Saturation and brightness")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(hsv[1])}
        aria-valuetext={valueText}
        aria-keyshortcuts="Control+Z Control+Shift+Z"
        onPointerDown={planeDown}
        onPointerMove={planeMove}
        onPointerUp={endEdit}
        onPointerCancel={endEdit}
        onLostPointerCapture={endEdit}
        onKeyDown={planeKey}
        onKeyUp={endEdit}
        onBlur={endEdit}
      >
        <span
          className="stc-plane__thumb"
          style={{ insetInlineStart: `${hsv[1]}%`, top: `${100 - hsv[2]}%`, background: color }}
          aria-hidden="true"
        />
      </div>
      <div
        ref={hueRef}
        className="stc-hue"
        role="slider"
        tabIndex={0}
        aria-label={t("admin.colorHue", "Hue")}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={Math.round(hsv[0])}
        aria-valuetext={`${Math.round(hsv[0])}°`}
        onPointerDown={hueDown}
        onPointerMove={hueMove}
        onPointerUp={endEdit}
        onPointerCancel={endEdit}
        onLostPointerCapture={endEdit}
        onKeyDown={hueKey}
        onKeyUp={endEdit}
        onBlur={endEdit}
      >
        <span className="stc-hue__thumb" style={{ insetInlineStart: `${(hsv[0] / 359) * 100}%`, background: hueColor }} aria-hidden="true" />
      </div>

      <div className="stc-entry">
        <div className="stc-entry__top">
          <div className="stc-formats" role="group" aria-label={t("admin.colorFormat", "Colour format")}>
            {FORMATS.map((f) => (
              <button
                key={f}
                type="button"
                className={`stc-formats__btn${format === f ? " is-on" : ""}${entry && entry.format === f ? " has-error" : ""}`}
                aria-pressed={format === f}
                onClick={() => setFormat(f)}
              >
                {f.toUpperCase()}
              </button>
            ))}
          </div>
          <button
            ref={eyeRef}
            type="button"
            className={`stc-eye${eyeSupported ? "" : " is-unavailable"}`}
            aria-label={t("admin.colorEyedropper", "Pick a colour from the screen")}
            title={eyeSupported
              ? t("admin.colorEyedropper", "Pick a colour from the screen")
              : t("admin.colorEyedropperUnavailable", "Picking a colour from the screen isn't available in this browser.")}
            aria-disabled={eyeSupported ? undefined : "true"}
            aria-describedby={eyeSupported ? undefined : `st-eye-note-${field}`}
            onClick={sampleFromScreen}
          >
            <Pipette size={16} strokeWidth={2.1} aria-hidden="true" />
          </button>
        </div>
        {format === "hex" ? (
          <input
            ref={hexRef}
            id={`st-hexpop-${field}`}
            className={`stc-entry__hex ${hexError ? "is-invalid" : ""}`}
            type="text"
            dir="ltr"
            value={hexText ?? ""}
            maxLength={9}
            spellCheck="false"
            autoComplete="off"
            aria-label={`${label} HEX`}
            aria-invalid={hexError ? "true" : undefined}
            onChange={(e) => {
              /* Opened BEFORE the text is handed over: the screen previews
                 whatever parses (even "#1"), so the colour from before this
                 keystroke is the one to return to. */
              beginEdit();
              onHexText(e.target.value);
            }}
            onBlur={endEdit}
            onKeyDown={(e) => { if (e.key === "Enter") endEdit(); }}
          />
        ) : (
          <div className="stc-entry__chans" dir="ltr">
            {CHANNEL_LABELS[format].map((short, i) => (
              <label key={short} className="stc-chan">
                <span className="stc-chan__k" aria-hidden="true">{short}</span>
                <input
                  ref={(el) => { chanRefs.current[i] = el; }}
                  className={`stc-chan__in ${invalid[i] ? "is-invalid" : ""}`}
                  type="text"
                  inputMode="numeric"
                  value={chan[i] ?? ""}
                  aria-label={`${label} ${t(CHANNEL_NAMES[format][i], CHANNEL_FALLBACK[format][i])}`}
                  aria-invalid={invalid[i] ? "true" : undefined}
                  onChange={(e) => editChannel(i, e.target.value)}
                  onBlur={endEdit}
                />
              </label>
            ))}
          </div>
        )}
      </div>
      {(hexError || entryError) && (
        <p className="th-color__error stc-pop__error" role="alert">{hexError || entryError}</p>
      )}
      {!eyeSupported && (
        <span id={`st-eye-note-${field}`} className="sr-only">
          {t("admin.colorEyedropperUnavailable", "Picking a colour from the screen isn't available in this browser.")}
        </span>
      )}
      <p className="stc-pop__note" role="status">
        {sampleNote === "unsupported"
          ? t("admin.colorEyedropperUnavailable", "Picking a colour from the screen isn't available in this browser.")
          : sampleNote === "failed"
            ? t("admin.colorEyedropperFailed", "Couldn't pick a colour from the screen. Nothing was changed.")
            : ""}
      </p>
    </div>
  );
}
