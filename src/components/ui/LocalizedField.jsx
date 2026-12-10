import { useCallback, useLayoutEffect, useRef } from "react";
import {
  CONTENT_LANGUAGES,
  setLocalizedText,
  BASE_CONTENT_LANGUAGE,
} from "../../lib/localizedContent.js";
import { useLanguage } from "../../i18n/useLanguage.js";

/* The language chip's own label, written in that language. Deliberately not
   translated: "English" must read as English to an Arabic-speaking manager and
   "العربية" as Arabic to an English-speaking one, because the chip's whole job
   is to say WHICH language this box holds (§38). A chip that changed with the
   interface would leave a manager guessing which box is which. */
const LANGUAGE_CHIP = { en: "EN", ar: "ع" };
const LANGUAGE_NAME = { en: "English", ar: "العربية" };
const LANGUAGE_DIR  = { en: "ltr", ar: "rtl" };

/**
 * The DOM id of ONE language box inside a LocalizedField.
 *
 * A caller passes `id` for the field as a whole, but a localized field is two
 * controls, so nothing in the document ever carries that bare id. A caller
 * that needs to reach a box — to focus it after a failed save, say — has to
 * ask for a language, and it must ask through this function rather than
 * writing the suffix itself: `getElementById` on a hand-built id that drifts
 * out of step fails silently, which is exactly the bug this replaces.
 */
export const localizedInputId = (id, language) => (id ? `${id}-${language}` : undefined);

/**
 * The first language box of a localized field that actually exists in the
 * document, or null. The base language is tried first, so a manager lands on
 * the box they are most likely to be working in.
 */
export function findLocalizedInput(id, doc = document) {
  if (!id) return null;
  const ordered = [
    BASE_CONTENT_LANGUAGE,
    ...CONTENT_LANGUAGES.filter((code) => code !== BASE_CONTENT_LANGUAGE),
  ];
  for (const code of ordered) {
    const el = doc.getElementById(localizedInputId(id, code));
    if (el) return el;
  }
  return null;
}

/**
 * LocalizedField — one merchant-authored value, edited in every content
 * language at once.
 *
 * Phase 97.7 §15/§17/§38.
 *
 * ── WHY PAIRED FIELDS RATHER THAN TABS ────────────────────────────────────
 * A tabbed editor hides half the content behind a control the manager has to
 * discover, and this form already has real tabs' worth of structure —
 * customization groups, options, add-ons. Stacking the two languages keeps
 * the second one visible without adding a mode: the manager can see at a
 * glance which products are translated and which are not, which is the
 * question they actually have. The cost is one extra row per field, paid for
 * by a compact chip instead of a second full label.
 *
 * ── WHAT IT DOES NOT DO ───────────────────────────────────────────────────
 * It never writes to storage and never normalizes on its own. It hands the
 * caller a new localized object and the caller's existing draft/dirty/save
 * lifecycle carries it, unchanged — so viewing a legacy product still cannot
 * rewrite it (§21).
 *
 * Props:
 *   label       the field's name, already translated by the caller
 *   value       string (legacy) | { en, ar } | null
 *   onChange    (nextLocalizedValue) => void
 *   error       message shown under the pair, or null
 *   required    marks the LABEL only; validity is "at least one language"
 *   multiline   render textareas instead of inputs
 *   rows        textarea rows
 *   placeholder optional, per-language placeholder text
 *   compact     smaller type, for nested rows (options, add-ons, ingredients)
 *   maxLength   optional character cap per language box
 */
export default function LocalizedField({
  label,
  value,
  onChange,
  error = null,
  required = false,
  multiline = false,
  rows = 3,
  placeholder = "",
  compact = false,
  /* Phase 108.1 §7/§8 — `inline` makes this field render as display:contents
     so its two language rows become direct items of the CALLER's grid. That
     is what lets a choice-group name sit EN | AR on one line, and an option
     row sit EN | price | AR with the price genuinely between the two
     languages rather than after them. */
  inline = false,
  id,
  /* Phase 123.0 — an OPTIONAL per-language character limit, for a field whose
     store clamps on save (assistance service names and answers). Without it
     the manager types 500 characters, presses Save and silently gets 60. Left
     undefined it renders exactly as before. */
  maxLength,
  /* Phase 126.1c — OPTIONAL, multiline only: the box starts at `rows` and
     grows to fit what is in it, instead of standing at a fixed height with
     its own scrollbar inside the form's scrollbar.

     Opt-in rather than default, because the other LocalizedFields in the app
     sit in rows whose height is the row's business (a choice option, an
     add-on). Left out, the textarea renders exactly as before. */
  autoGrow = false,
}) {
  const { t } = useLanguage();

  function handle(language, text) {
    onChange(setLocalizedText(value, language, text));
  }

  return (
    <div className={`lfield ${compact ? "lfield--compact" : ""} ${inline ? "lfield--inline" : ""} ${error ? "lfield--error" : ""}`}>
      {label && (
        <span className="field__label lfield__label">
          {label}
          {/* Named so a single form can drop the VISIBLE marker without
              touching the rest of the app. It was already aria-hidden, so
              what a class lets a stylesheet hide is a decoration and never
              the field's accessible identification — the label, the
              per-language accessible name and the validation that actually
              decides a save are all untouched by it. */}
          {required && <span className="lfield__req" aria-hidden="true"> *</span>}
        </span>
      )}

      {CONTENT_LANGUAGES.map((code) => {
        const inputId = localizedInputId(id, code);
        /* The accessible name carries the language in words; the visible chip
           is short so the row stays one line on a phone. */
        const aria = `${label || ""} — ${LANGUAGE_NAME[code]}`.trim();
        return (
          /* Phase 108.1 §5 — the row carries its own language class so the
             stylesheet can give it that language's own direction. The marker
             then lands on the side that language reads FROM: EN on the left
             with the box to its right, ع on the right with the box to its
             left. Setting direction explicitly per row is also what keeps
             this stable when the whole Admin UI is Arabic (§31) — a logical
             rule would flip with the page and undo the distinction. */
          <div className={`lfield__row lfield__row--${code}`} key={code}>
            <label className="lfield__chip" htmlFor={inputId} title={LANGUAGE_NAME[code]}>
              {LANGUAGE_CHIP[code]}
            </label>
            {multiline ? (
              <AutoGrowTextarea
                grow={autoGrow}
                id={inputId}
                className={`input lfield__input ${autoGrow ? "lfield__input--grow" : ""} ${error ? "input--error" : ""}`}
                dir={LANGUAGE_DIR[code]}
                rows={rows}
                maxLength={maxLength}
                value={getOwn(value, code)}
                placeholder={placeholder}
                aria-label={aria}
                onChange={(e) => handle(code, e.target.value)}
              />
            ) : (
              <input
                id={inputId}
                className={`input lfield__input ${error ? "input--error" : ""}`}
                dir={LANGUAGE_DIR[code]}
                maxLength={maxLength}
                value={getOwn(value, code)}
                placeholder={placeholder}
                aria-label={aria}
                onChange={(e) => handle(code, e.target.value)}
              />
            )}
          </div>
        );
      })}

      {error && <span className="field__hint field__hint--error">{error}</span>}
      {!error && required && (
        <span className="field__hint lfield__hint">
          {t("admin.oneLanguageIsEnough", "One language is enough — the other is optional.")}
        </span>
      )}
    </div>
  );
}

/**
 * A textarea that is as tall as its contents, when asked to be.
 *
 * Phase 126.1c. `grow={false}` renders a plain <textarea> with exactly the
 * props it was given — the same element, the same attributes, no observer and
 * no inline style — so every existing caller is unaffected.
 *
 * WHY MEASURE RATHER THAN `field-sizing: content`. The CSS property does this
 * natively and in one line, but its support is still partial across engines,
 * and the failure mode is the one this exists to prevent: a long description
 * trapped behind a two-row scrollbar. Measuring works the same everywhere.
 *
 * `height:auto` first, then scrollHeight, because scrollHeight can only grow
 * while an explicit height is standing — without the reset the box would
 * never shrink again after text is deleted. The border is added back because
 * these inputs are border-box, where `height` includes the border and
 * scrollHeight does not; offsetHeight - clientHeight is that difference,
 * measured rather than assumed.
 *
 * It re-measures when the value changes, and on resize: the two languages
 * wrap differently, the pane's width changes with the dialog, and a web font
 * landing after first layout rewraps every line.
 */
function AutoGrowTextarea({ grow = false, ...props }) {
  const ref = useRef(null);

  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, []);

  useLayoutEffect(() => {
    if (!grow) return undefined;
    fit();
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return undefined;
    /* The OBSERVED element is the parent: observing the textarea itself would
       see the height this very effect just set and loop. The row's width is
       what actually changes the wrap. */
    const host = el.parentElement;
    if (!host) return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => ro.disconnect();
  }, [grow, fit, props.value]);

  if (!grow) return <textarea {...props} />;
  return <textarea ref={ref} {...props} />;
}

/**
 * The raw stored text for ONE language — NOT the resolved display value.
 *
 * An editor must show exactly what is in that box, or the English field would
 * appear to contain the Arabic text (via fallback) and typing would overwrite
 * a translation the manager never meant to touch. The one exception is a
 * legacy string, which getLocalizedText correctly reports for the base
 * language and as empty for the other.
 */
function getOwn(value, code) {
  /* A legacy string belongs to the base language — the same assumption
     normalizeLocalizedText makes on save, so what the manager sees here is
     what will be stored. */
  if (typeof value === "string") return code === BASE_CONTENT_LANGUAGE ? value : "";
  if (!value || typeof value !== "object") return "";
  return typeof value[code] === "string" ? value[code] : "";
}
