import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Smartphone, Laptop, Monitor, MonitorSmartphone } from "lucide-react";
import Modal from "../../../components/ui/Modal.jsx";
import { LanguageOverrideContext, useLanguage, useLanguageOverride } from "../../../i18n/useLanguage.js";
import { resolveEnabledLanguages } from "../../../i18n/language.js";
import { fontFamiliesForSettings } from "../../../lib/theme.js";
import {
  DEFAULT_EXPERIENCE,
  PREVIEW_EXPERIENCES,
  experienceById,
  fitDevice,
  fitPhone,
  guestPreviewLanguage,
  initialPreviewLanguage,
} from "../../../lib/previewExperiences.js";
import PreviewFrame from "./PreviewFrame.jsx";
import GuestMenuPreview from "./GuestMenuPreview.jsx";
import { AdminDashboardPreview, CashierPreview, KitchenPreview } from "./experiences/StaffPreviews.jsx";

const ICONS = { guest: Smartphone, admin: Laptop, cashier: Monitor, kitchen: Monitor };
const DEVICE_LABEL = {
  phone: ["admin.previewDevicePhone", "Phone"],
  laptop: ["admin.previewDeviceLaptop", "Laptop"],
  monitor: ["admin.previewDeviceMonitor", "Monitor"],
};

/* The device body drawn around each screen, in stage pixels. It does not
   scale with the screen, so it is subtracted before the screen is fitted. */
const CHROME = {
  phone: { x: 20, y: 20 },
  laptop: { x: 24, y: 48 },
  monitor: { x: 24, y: 70 },
};

/**
 * PreviewExperienceWorkspace — Phase 130.1a, "Preview Experience".
 *
 * One modal, four experiences: the guest menu on a phone, the Admin
 * dashboard on a laptop, the Cashier workspace and the Kitchen board on
 * monitors (Phase 130.1b) — each drawn with the CURRENT DRAFT (unsaved valid
 * changes included) from real presentational components.
 *
 *   · Only the active experience is mounted. Switching unmounts the previous
 *     one; closing unmounts everything (the Settings screen renders this only
 *     while open and keys it by restaurant).
 *   · Each device is a static frame. Its screen is an iframe laid out at the
 *     device's LOGICAL viewport (390 × 844 / 1280 / 1440 CSS px) so the page
 *     truly reflows; only then is the finished picture scaled to the stage.
 *     Any scrolling happens inside that screen; the workspace never scrolls
 *     and the Settings page behind it is held still.
 *   · Phase 130.1b — language is changed only from INSIDE the screens, with
 *     their own EN | AR controls and the live app's availability rules (the
 *     guest menu offers only enabled languages). It is the preview's own
 *     state; the app's language is never set.
 *   · Nothing writes. No storage, session, network, navigation, print, audio
 *     or history — see the staff and guest previews for how.
 */
export default function PreviewExperienceWorkspace({ onClose, settings, restaurantSlug, restaurantName }) {
  const { t, language: appLanguage } = useLanguage();
  const [experience, setExperience] = useState(DEFAULT_EXPERIENCE);
  const [language, setLanguage] = useState(() => initialPreviewLanguage(appLanguage));
  const onLanguageChange = useCallback((next) => setLanguage(next), []);
  const guestLanguage = guestPreviewLanguage(language, resolveEnabledLanguages(settings.languagesEnabled));
  /* One moment for every timestamp in the demo data, fixed for as long as
     the workspace is open: tickets do not tick and nothing is re-generated. */
  const [now] = useState(() => Date.now());
  const exp = experienceById(experience);

  useHoldPageStill();

  /* Focus lands on the selected experience; Close returns it to the opener
     (the Settings screen does that). */
  const selectorRef = useRef(null);
  useEffect(() => {
    const id = requestAnimationFrame(() =>
      selectorRef.current?.querySelector('[aria-selected="true"]')?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(id);
  }, []);

  const onSelectorKey = (e) => {
    const keys = ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight", "Home", "End"];
    if (!keys.includes(e.key)) return;
    e.preventDefault();
    const ids = PREVIEW_EXPERIENCES.map((x) => x.id);
    const at = ids.indexOf(experience);
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let next = at;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = ids.length - 1;
    else if (e.key === "ArrowDown" || e.key === (rtl ? "ArrowLeft" : "ArrowRight")) next = (at + 1) % ids.length;
    else next = (at - 1 + ids.length) % ids.length;
    setExperience(ids[next]);
    requestAnimationFrame(() => selectorRef.current?.querySelector(`#stx-tab-${ids[next]}`)?.focus({ preventScroll: true }));
  };

  const title = t("admin.previewExperience", "Preview Experience");

  return (
    <Modal
      open
      onClose={onClose}
      layered
      className="stp-workspace stx"
      title={title}
      stickyHead={
        <div className="stx__bar">
          <p className="stx__notice">
            <MonitorSmartphone size={14} strokeWidth={2.1} aria-hidden="true" />
            <span>{t("admin.previewExpNotice", "Preview only — unsaved valid changes included. Real actions are off; staff screens show demo data.")}</span>
          </p>
        </div>
      }
    >
      <div className="stx__body">
        <div
          ref={selectorRef}
          className="stx__selector"
          role="tablist"
          aria-orientation="vertical"
          aria-label={t("admin.previewExpChoose", "Experience")}
          onKeyDown={onSelectorKey}
        >
          {PREVIEW_EXPERIENCES.map((x) => {
            const Icon = ICONS[x.id];
            const selected = x.id === experience;
            return (
              <button
                key={x.id}
                id={`stx-tab-${x.id}`}
                type="button"
                role="tab"
                aria-selected={selected}
                aria-controls="stx-stage"
                tabIndex={selected ? 0 : -1}
                className={`stx__opt${selected ? " is-on" : ""}`}
                onClick={() => setExperience(x.id)}
              >
                <span className="stx__opt-icon" aria-hidden="true"><Icon size={18} strokeWidth={1.9} /></span>
                <span className="stx__opt-text">
                  <span className="stx__opt-title">{t(x.labelKey, x.label)}</span>
                  <span className="stx__opt-desc">{t(x.descKey, x.desc)}</span>
                  <span className="stx__opt-device">{t(DEVICE_LABEL[x.device][0], DEVICE_LABEL[x.device][1])}</span>
                </span>
              </button>
            );
          })}
        </div>

        <div id="stx-stage" className="stx__stage" role="tabpanel" aria-labelledby={`stx-tab-${exp.id}`}>
          <DeviceStage
            key={exp.id}
            exp={exp}
            title={`${t(exp.labelKey, exp.label)} — ${t("admin.previewWord", "preview")}`}
            settings={settings}
            language={exp.id === "guest" ? guestLanguage : language}
            onLanguageChange={onLanguageChange}
            restaurantSlug={restaurantSlug}
            restaurantName={restaurantName}
            now={now}
          />
        </div>
      </div>
    </Modal>
  );
}

/* While the workspace is open the Settings page behind it must not scroll.
   Hiding the root's overflow keeps window.scrollY exactly where it was (no
   position:fixed jump, no scroll event for the section spy) and the stable
   gutter keeps the page from shifting sideways. Restored on close. */
function useHoldPageStill() {
  useLayoutEffect(() => {
    const root = document.documentElement;
    const saved = { overflow: root.style.overflow, gutter: root.style.scrollbarGutter };
    root.style.scrollbarGutter = "stable";
    root.style.overflow = "hidden";
    return () => {
      root.style.overflow = saved.overflow;
      root.style.scrollbarGutter = saved.gutter;
    };
  }, []);
}

/* Measures the room available and fits the device into it. */
function DeviceStage({ exp, title, settings, language, onLanguageChange, restaurantSlug, restaurantName, now }) {
  const stageRef = useRef(null);
  const [room, setRoom] = useState(null);

  useLayoutEffect(() => {
    const el = stageRef.current;
    if (!el) return undefined;
    const read = () => {
      const r = el.getBoundingClientRect();
      setRoom((prev) => (prev && prev.w === Math.floor(r.width) && prev.h === Math.floor(r.height)
        ? prev : { w: Math.floor(r.width), h: Math.floor(r.height) }));
    };
    read();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const chrome = CHROME[exp.device];
  const pad = 12;
  let fit = null;
  let viewport = exp.viewport;
  if (room) {
    const availWidth = room.w - pad * 2;
    const availHeight = room.h - pad * 2;
    if (exp.device === "phone") {
      const p = fitPhone({ availWidth, availHeight, chrome });
      fit = p;
      viewport = p.viewport;
    } else {
      fit = fitDevice({ availWidth, availHeight, viewport, chrome });
    }
  }

  const guest = exp.id === "guest";
  const appearance = settings.appearance === "light" ? "light" : "dark";

  return (
    <div ref={stageRef} className="stx__room">
      {fit && fit.scale > 0 && (
        <div
          className={`stx-device stx-device--${exp.device}`}
          style={{ width: fit.width + chrome.x, height: fit.height + chrome.y }}
          data-scale={fit.scale}
          data-viewport={`${viewport.width}x${viewport.height}`}
        >
          <div className="stx-device__screen" style={{ width: fit.width, height: fit.height }}>
            <div
              className="stx-device__viewport"
              style={{ width: viewport.width, height: viewport.height, transform: fit.scale === 1 ? undefined : `scale(${fit.scale})` }}
            >
              <PreviewFrame
                className="stx-device__frame"
                title={title}
                appearance={appearance}
                language={language}
                fontFamilies={guest ? fontFamiliesForSettings(settings) : []}
                overlayScrollbar={exp.device === "phone"}
              >
                {guest ? (
                  <GuestMenuPreview
                    settings={settings}
                    restaurantSlug={restaurantSlug}
                    restaurantName={restaurantName}
                    language={language}
                    onLanguageChange={onLanguageChange}
                    density="full"
                  />
                ) : (
                  <StaffExperience
                    id={exp.id}
                    settings={settings}
                    restaurantName={restaurantName}
                    language={language}
                    onLanguageChange={onLanguageChange}
                    now={now}
                  />
                )}
              </PreviewFrame>
            </div>
          </div>
          {exp.device === "laptop" && <span className="stx-device__base" aria-hidden="true" />}
          {exp.device === "monitor" && <span className="stx-device__stand" aria-hidden="true" />}
        </div>
      )}
    </div>
  );
}

function StaffExperience({ id, settings, restaurantName, language, onLanguageChange, now }) {
  const override = useLanguageOverride(language, onLanguageChange);
  const props = { settings, restaurantName, now };
  return (
    <LanguageOverrideContext.Provider value={override}>
      {id === "admin" && <AdminDashboardPreview {...props} />}
      {id === "cashier" && <CashierPreview {...props} />}
      {id === "kitchen" && <KitchenPreview {...props} />}
    </LanguageOverrideContext.Provider>
  );
}
