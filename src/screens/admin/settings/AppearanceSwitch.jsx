import { Moon, Sun } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";

/**
 * AppearanceSwitch — Phase 130.1, rebuilt in 130.1c.
 *
 * One switch for the restaurant's appearance: on = Light, off = Dark. It
 * binds to draft.appearance only; the Settings screen's reference-counted
 * applyAppearance claim previews it and releases it on leave, as before.
 * No clock, no device preference — the saved choice is the only input.
 *
 * Phase 130.1c — the WHOLE control is the switch. 130.1b drew a pill around
 * a miniature switch with two extra (keyboard-hidden) word buttons, which
 * read as a button inside a button. Now there is exactly one native button
 * with role="switch": its track is the full-width control, "Dark" and
 * "Light" (with their icons) are its two halves, and one selected surface
 * slides under the chosen half. Pressing anywhere on it — a word, an icon,
 * the gap — toggles it; one tab stop; Space/Enter toggle (native button);
 * the arrow keys choose a side.
 *
 * Direction follows the reading order: Light is the inline END in both
 * languages, so in Arabic the selected surface travels left for Light and
 * the arrow pointing toward that end selects it.
 */
export default function AppearanceSwitch({ value, onChange, labelledBy }) {
  const { t } = useLanguage();
  const light = value === "light";

  const onKeyDown = (e) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const towardEnd = (e.key === "ArrowRight") !== rtl;
    e.preventDefault();
    const next = towardEnd ? "light" : "dark";
    if (next !== value) onChange(next);
  };

  return (
    <button
      type="button"
      role="switch"
      id="st-appearance-switch"
      className={`stsw${light ? " stsw--on" : ""}`}
      aria-checked={light}
      aria-labelledby={labelledBy ? `${labelledBy} st-appearance-state` : "st-appearance-state"}
      onClick={() => onChange(light ? "dark" : "light")}
      onKeyDown={onKeyDown}
    >
      <span className="stsw__thumb" aria-hidden="true" />
      <span className={`stsw__half${light ? "" : " is-selected"}`} aria-hidden="true">
        <Moon size={16} strokeWidth={2.2} />
        <span className="stsw__word">{t("admin.appearanceDark", "Dark")}</span>
      </span>
      <span className={`stsw__half${light ? " is-selected" : ""}`} aria-hidden="true">
        <Sun size={16} strokeWidth={2.2} />
        <span className="stsw__word">{t("admin.appearanceLight", "Light")}</span>
      </span>
      {/* The switch's stable name: "Appearance Light", checked when Light. */}
      <span id="st-appearance-state" className="sr-only">{t("admin.appearanceLight", "Light")}</span>
    </button>
  );
}
