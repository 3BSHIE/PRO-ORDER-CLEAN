import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { ensureFontsLoaded } from "../../../lib/fontLoader.js";
import { familyWeights } from "../../../lib/fontCatalog.js";
import AnchoredPopover from "./AnchoredPopover.jsx";

/* The Latin family a preset is named after (its first family), or null for
   presets that use the device's own faces (Georgia, System). */
function latinFamily(option) {
  const first = option.families?.[0];
  return first && first !== option.arabic ? first : null;
}

/* One weight is enough to draw a row's name: the heading weight the menu sets
   titles in (or the family's only weight), 400 for body faces. */
function sampleWeight(family, role) {
  const weights = familyWeights(family);
  if (weights.length === 0) return null;
  const want = role === "heading" ? 600 : 400;
  return weights.includes(want) ? want : weights.includes(400) ? 400 : weights[0];
}

/**
 * FontPickerField — Phase 130.1. A searchable listbox of font presets.
 *
 * Each row shows the preset's name set in that face, its kind, and an Arabic
 * sample in its Arabic companion. Faces are fetched LAZILY: only rows that
 * scroll into view request their family, at one sample weight, in small
 * deduplicated batches (fontLoader). Opening the list never downloads the
 * whole catalogue.
 *
 * Keyboard: the search field is a combobox over the list — ↑/↓ move, Home /
 * End jump, Enter chooses, Escape closes and returns focus to the trigger.
 * Hovering or scrolling never changes the selection; only a click or Enter
 * does.
 */
export default function FontPickerField({ id, label, role, value, options, onChange, arabicSample, bounds }) {
  const { t } = useLanguage();
  const triggerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const current = options.find((o) => o.key === value) || options[0];

  const close = () => setOpen(false);
  const choose = (key) => {
    if (key !== value) onChange(key);
    setOpen(false);
    triggerRef.current?.focus({ preventScroll: true });
  };

  return (
    <div className="field mm-field stf-field">
      <span className="field__label" id={`${id}-label`}>{label}</span>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        className="stf-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-labelledby={`${id}-label ${id}-value`}
        onClick={() => setOpen((o) => !o)}
      >
        <span id={`${id}-value`} className="stf-trigger__name" style={{ fontFamily: current.stack }}>
          {t(current.labelKey, current.key)}
        </span>
        <ChevronDown size={15} strokeWidth={2.2} aria-hidden="true" />
      </button>
      {open && (
        <AnchoredPopover
          anchorRef={triggerRef}
          bounds={bounds}
          onClose={close}
          className="stf-pop"
          labelledBy={`${id}-label`}
          revealToFit
          contentScrolls
        >
          <FontList
            id={id}
            role={role}
            label={label}
            value={value}
            options={options}
            arabicSample={arabicSample}
            onChoose={choose}
            onCancel={() => { close(); triggerRef.current?.focus({ preventScroll: true }); }}
          />
        </AnchoredPopover>
      )}
    </div>
  );
}

function FontList({ id, role, label, value, options, arabicSample, onChoose, onCancel }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const listId = `${id}-list`;
  const searchRef = useRef(null);
  const listRef = useRef(null);

  const kindLabel = (category) =>
    category === "serif" ? t("admin.fontKindSerif", "Serif")
      : category === "display" ? t("admin.fontKindDisplay", "Display")
        : t("admin.fontKindSans", "Sans");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    return options.filter((o) =>
      [t(o.labelKey, o.key), o.key, latinFamily(o) || "", o.arabic || "", kindLabel(o.category)]
        .some((s) => s.toLowerCase().includes(q)));
  }, [query, options]); // eslint-disable-line react-hooks/exhaustive-deps

  const [active, setActive] = useState(() => Math.max(0, options.findIndex((o) => o.key === value)));
  useEffect(() => {
    const at = filtered.findIndex((o) => o.key === value);
    setActive(query ? 0 : Math.max(0, at));
  }, [filtered]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const id = requestAnimationFrame(() => searchRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, []);

  /* Keep the active row in view — inside the list only, never the page. */
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector(`[data-index="${active}"]`);
    if (!list || !row) return;
    const lr = list.getBoundingClientRect();
    const rr = row.getBoundingClientRect();
    if (rr.top < lr.top) list.scrollTop -= lr.top - rr.top;
    else if (rr.bottom > lr.bottom) list.scrollTop += rr.bottom - lr.bottom;
  }, [active]);

  /* ── Lazy faces: request what is visible, in batches ─────────────────── */
  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof IntersectionObserver === "undefined") {
      ensureFontsLoaded(filtered.slice(0, 8).flatMap((o) => wantedFor(o, role)));
      return undefined;
    }
    const queue = new Set();
    let frame = 0;
    const flush = () => {
      const wanted = [];
      for (const key of queue) {
        const o = options.find((x) => x.key === key);
        if (o) wanted.push(...wantedFor(o, role));
      }
      queue.clear();
      if (wanted.length) ensureFontsLoaded(wanted);
    };
    const io = new IntersectionObserver((entries) => {
      for (const e of entries) if (e.isIntersecting) queue.add(e.target.dataset.key);
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(flush);
    }, { root: list, rootMargin: "48px 0px" });
    for (const row of list.querySelectorAll("[data-key]")) io.observe(row);
    return () => { cancelAnimationFrame(frame); io.disconnect(); };
  }, [filtered, options, role]);

  const onKeyDown = (e) => {
    const last = filtered.length - 1;
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(last, a + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(0, a - 1)); }
    else if (e.key === "Home") { e.preventDefault(); setActive(0); }
    else if (e.key === "End") { e.preventDefault(); setActive(Math.max(0, last)); }
    else if (e.key === "Enter") { e.preventDefault(); if (filtered[active]) onChoose(filtered[active].key); }
    else if (e.key === "Tab") { onCancel(); }
  };

  const optionId = (i) => `${id}-opt-${i}`;

  return (
    <div className="stf-pop__body">
      <div className="stf-search">
        <Search size={14} strokeWidth={2.2} aria-hidden="true" />
        <input
          ref={searchRef}
          type="text"
          role="combobox"
          className="stf-search__input"
          value={query}
          placeholder={t("admin.fontSearch", "Search fonts")}
          aria-label={`${label}: ${t("admin.fontSearch", "Search fonts")}`}
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={filtered[active] ? optionId(active) : undefined}
          autoComplete="off"
          spellCheck="false"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onKeyDown}
        />
      </div>
      <ul ref={listRef} id={listId} className="stf-list" role="listbox" aria-label={label}>
        {filtered.map((o, i) => {
          const latin = latinFamily(o);
          return (
            <li
              key={o.key}
              id={optionId(i)}
              data-index={i}
              data-key={o.key}
              role="option"
              aria-selected={o.key === value}
              className={`stf-opt${i === active ? " is-active" : ""}${o.key === value ? " is-selected" : ""}`}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onChoose(o.key)}
            >
              <span className="stf-opt__name" style={{ fontFamily: o.stack }}>{t(o.labelKey, o.key)}</span>
              <span className="stf-opt__kind">{kindLabel(o.category)}{latin ? "" : ` · ${t("admin.fontDevice", "device")}`}</span>
              <span className="stf-opt__ar" lang="ar" dir="rtl" style={{ fontFamily: `"${o.arabic}",${o.stack}` }}>{arabicSample}</span>
            </li>
          );
        })}
      </ul>
      {filtered.length === 0 && (
        <p className="stf-empty" role="status">{t("admin.fontNoResults", "No fonts match your search.")}</p>
      )}
    </div>
  );
}

function wantedFor(option, role) {
  const out = [];
  const latin = latinFamily(option);
  if (latin) {
    const w = sampleWeight(latin, role);
    if (w) out.push({ family: latin, weights: [w] });
  }
  if (option.arabic) {
    const w = sampleWeight(option.arabic, "body");
    if (w) out.push({ family: option.arabic, weights: [w] });
  }
  return out;
}
