import { useEffect, useId, useMemo, useRef, useState } from "react";
import { Globe2, Search, Check } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { isUsableTimeZone, FALLBACK_TIME_ZONE } from "../../../lib/categoryVisibility.js";
import { timeZoneCatalogue, buildZoneEntries, searchZones, zoneParts, zoneOffsetLabel, zoneDisplayName } from "../../../lib/timeZones.js";
import { FieldPopover } from "../tables/ReservationPickers.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   TimeZoneField — Phase 130.2. The restaurant's time zone, chosen from the
   real IANA zones this browser supports (lib/timeZones.js), searchable by
   identifier, city, region and the zone's own name in English and the page
   language. The identifier is shown literally and kept left-to-right.

   Opening, searching, moving through the list and closing (Escape, outside
   press, Tab) change nothing. Only choosing a zone hands a new value to the
   draft — and choosing the zone already held is not a change. An unusable
   stored value is shown as it is, with a warning; the clock keeps using
   Asia/Amman for it, as before, until the owner explicitly picks a zone.
   Offsets are "now" (Intl, at the moment the list opened), labelled so.
   ═══════════════════════════════════════════════════════════════════════ */

export default function TimeZoneField({ id, labelId, value, onChange, bounds, invalidEdited = false }) {
  const { t, language } = useLanguage();
  const uid = useId().replace(/:/g, "");
  const btnRef = useRef(null);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const closedAt = useRef(0);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const usable = isUsableTimeZone(value);
  const offsetNow = usable ? zoneOffsetLabel(value) : "";
  /* The zone's own name in the UI language ("Jordan Time"), else its city. */
  const nameNow = usable ? zoneDisplayName(value, language) : "";
  const noteId = `${uid}-note`;

  /* Built once per opening, from the draft's value at that moment. */
  const entries = useMemo(() => {
    if (!open) return [];
    const { ids } = timeZoneCatalogue(usable ? value : undefined);
    return buildZoneEntries(ids, { languages: language === "ar" ? ["en", "ar"] : ["en"], now: new Date() });
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const typed = query.trim();
  const results = useMemo(() => {
    const hits = searchZones(entries, typed);
    /* A full identifier the engine accepts but does not list (an alias). */
    if (typed && isUsableTimeZone(typed) && !entries.some((e) => e.id === typed)) {
      const { city, region } = zoneParts(typed);
      return [{ id: typed, city, region, names: [], offset: zoneOffsetLabel(typed), custom: true }, ...hits];
    }
    return hits;
  }, [entries, typed]);

  useEffect(() => { setActive(0); }, [typed]);
  useEffect(() => {
    if (!open) return undefined;
    const at = Math.max(0, entries.findIndex((e) => e.id === value));
    setActive(at);
    const f = requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(f);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  /* Keep the active option in view inside the list (never the page). */
  useEffect(() => {
    const list = listRef.current;
    const opt = list?.querySelector(`#${uid}-o${active}`);
    if (!list || !opt) return;
    const top = opt.offsetTop;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (top + opt.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = top + opt.offsetHeight - list.clientHeight;
  }, [active, open, results.length, uid]);

  const close = (refocus) => {
    closedAt.current = Date.now();
    setOpen(false);
    setQuery("");
    // Synchronous: the trigger sits outside the popover, so focus never
    // falls to <body> between unmount and the next frame.
    if (refocus) btnRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); close(true); } };
    const onDown = (e) => {
      const pop = listRef.current?.closest(".rsv-pop");
      if (pop?.contains(e.target) || btnRef.current?.contains(e.target)) return;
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

  const choose = (zone) => {
    if (zone && zone !== value && isUsableTimeZone(zone)) onChange(zone);
    close(true);
  };

  const onInputKey = (e) => {
    const n = results.length;
    if (e.key === "ArrowDown") { e.preventDefault(); if (n) setActive((a) => (a + 1) % n); }
    else if (e.key === "ArrowUp") { e.preventDefault(); if (n) setActive((a) => (a - 1 + n) % n); }
    else if (e.key === "Home" && e.ctrlKey) { e.preventDefault(); setActive(0); }
    else if (e.key === "End" && e.ctrlKey) { e.preventDefault(); setActive(Math.max(0, n - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); if (results[active]) choose(results[active].id); }
  };

  const { city } = zoneParts(value);
  const subName = nameNow || city;

  return (
    <>
      <button
        ref={btnRef}
        id={id}
        type="button"
        className={`input tz-pick ${!usable ? "tz-pick--invalid" : ""} ${invalidEdited ? "input--error" : ""} ${open ? "is-open" : ""}`.trim()}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-labelledby={`${labelId} ${uid}-val`}
        aria-describedby={!usable ? noteId : undefined}
        onClick={() => {
          if (open) { close(true); return; }
          if (Date.now() - closedAt.current < 250) return;
          setOpen(true);
        }}
      >
        <Globe2 className="tz-pick__icon" size={16} strokeWidth={2} aria-hidden="true" />
        <span className="tz-pick__text" id={`${uid}-val`}>
          <bdi dir="ltr" className="tz-pick__id">{value || "—"}</bdi>
          {usable && (subName || offsetNow) && (
            <span className="tz-pick__sub">
              {subName}{subName && offsetNow ? " · " : ""}{offsetNow && <bdi dir="ltr">{offsetNow}</bdi>}
            </span>
          )}
        </span>
      </button>
      {!usable && (
        <p className="st-hint--warn tz-note" id={noteId}>
          {t("admin.timeZoneInvalid", "This saved time zone isn't recognised, so the restaurant clock uses {fallback}. Choose a zone to replace it.")
            .replace("{fallback}", FALLBACK_TIME_ZONE)}
        </p>
      )}
      {open && (
        <FieldPopover
          anchorRef={btnRef}
          className="tz-pop"
          bounds={bounds}
          onTabAway={(dir) => { close(false); if (dir === "prev") btnRef.current?.focus({ preventScroll: true }); }}
        >
          <div className="tz-panel" role="dialog" aria-modal="false" aria-label={t("admin.timeZoneChoose", "Choose a time zone")}>
            <label className="tz-search">
              <Search size={15} strokeWidth={2} aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                className="tz-search__input"
                role="combobox"
                aria-expanded="true"
                aria-controls={`${uid}-list`}
                aria-autocomplete="list"
                aria-activedescendant={results[active] ? `${uid}-o${active}` : undefined}
                aria-label={t("admin.timeZoneSearch", "Search city, region or zone")}
                placeholder={t("admin.timeZoneSearch", "Search city, region or zone")}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={onInputKey}
                autoComplete="off"
                spellCheck={false}
              />
            </label>
            <div ref={listRef} id={`${uid}-list`} className="tz-list" role="listbox" aria-label={t("admin.timeZone", "Time Zone")}>
              {results.map((e, i) => (
                <div
                  key={e.id}
                  id={`${uid}-o${i}`}
                  role="option"
                  aria-selected={e.id === value}
                  className={`tz-opt ${i === active ? "is-active" : ""} ${e.id === value ? "is-on" : ""}`.trim()}
                  onMouseDown={(ev) => ev.preventDefault()}
                  onMouseMove={() => { if (i !== active) setActive(i); }}
                  onClick={() => choose(e.id)}
                >
                  <span className="tz-opt__main">
                    <bdi dir="ltr" className="tz-opt__id">{e.id}</bdi>
                    <span className="tz-opt__sub">
                      {e.custom ? t("admin.timeZoneUseTyped", "Use this zone") : (e.names[e.names.length - 1] || e.city)}
                    </span>
                  </span>
                  <span className="tz-opt__end">
                    {e.offset && <bdi dir="ltr" className="tz-opt__off">{e.offset}</bdi>}
                    {e.id === value && <Check size={14} strokeWidth={2.4} aria-hidden="true" />}
                  </span>
                </div>
              ))}
              {!results.length && <p className="tz-empty">{t("admin.timeZoneNone", "No time zone matches that search.")}</p>}
            </div>
            <p className="tz-foot">{t("admin.timeZoneOffsetNote", "Offsets are for today and can change with daylight saving.")}</p>
          </div>
        </FieldPopover>
      )}
    </>
  );
}
