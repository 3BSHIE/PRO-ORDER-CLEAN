import { Moon, Sun } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";

/**
 * AppearanceSwitch — Phase 130.1.
 *
 * One switch for the restaurant's appearance: on = Light, off = Dark. It
 * binds to draft.appearance only; the Settings screen's reference-counted
 * applyAppearance claim previews it and releases it on leave, as before.
 * No clock, no device preference — the saved choice is the only input.
 *
 * The thumb travels toward the inline END when on, so in Arabic "on" is the
 * left side, matching the reading direction rather than a fixed screen side.
 * The two words are part of the control: pressing either sets that value.
 */
export default function AppearanceSwitch({ value, onChange, labelledBy }) {
  const { t } = useLanguage();
  const light = value === "light";
  return (
    <div className={`stsw${light ? " stsw--on" : ""}`}>
      <button type="button" className="stsw__word" tabIndex={-1} aria-hidden="true" onClick={() => onChange("dark")}>
        <Moon size={14} strokeWidth={2.2} />
        <span>{t("admin.appearanceDark", "Dark")}</span>
      </button>
      <button
        type="button"
        role="switch"
        id="st-appearance-switch"
        className="stsw__track"
        aria-checked={light}
        aria-labelledby={labelledBy ? `${labelledBy} st-appearance-state` : undefined}
        onClick={() => onChange(light ? "dark" : "light")}
      >
        <span className="stsw__thumb" aria-hidden="true">
          {light ? <Sun size={12} strokeWidth={2.4} /> : <Moon size={12} strokeWidth={2.4} />}
        </span>
        <span id="st-appearance-state" className="sr-only">{t("admin.appearanceLight", "Light")}</span>
      </button>
      <button type="button" className="stsw__word" tabIndex={-1} aria-hidden="true" onClick={() => onChange("light")}>
        <Sun size={14} strokeWidth={2.2} />
        <span>{t("admin.appearanceLight", "Light")}</span>
      </button>
    </div>
  );
}
