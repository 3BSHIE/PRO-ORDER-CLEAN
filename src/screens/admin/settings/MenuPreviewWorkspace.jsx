import { useCallback, useEffect, useRef, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import Modal from "../../../components/ui/Modal.jsx";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { resolveEnabledLanguages } from "../../../i18n/language.js";
import PreviewFrame from "./PreviewFrame.jsx";
import GuestMenuPreview from "./GuestMenuPreview.jsx";
import { fontFamiliesForSettings } from "../../../lib/theme.js";

/**
 * MenuPreviewWorkspace — Phase 130.1, "Preview Menu".
 *
 * A read-only, full-screen look at the guest menu with the current draft, in
 * the same workspace dialog shape as the Product Editor. Desktop renders the
 * menu at the stage's width; Mobile renders it in a 390px frame, a real
 * reflow because the frame's own media queries answer to that width. EN/AR
 * switches the preview only.
 *
 * Mounted only while open (the Settings screen renders it conditionally),
 * so nothing of it survives a close, a section change or a sign-out.
 */
export default function MenuPreviewWorkspace({ open, onClose, settings, restaurantSlug, restaurantName }) {
  const { t, language: appLanguage } = useLanguage();
  const enabled = resolveEnabledLanguages(settings.languagesEnabled);
  const initial = enabled.includes(appLanguage) ? appLanguage : (enabled[0] || "en");
  const [device, setDevice] = useState("desktop");
  const [language, setLanguage] = useState(initial);
  const onLanguageChange = useCallback((next) => setLanguage(next), []);

  /* Focus lands on the dialog's first control, and returns to the button
     that opened it when it closes (the caller passes its ref). */
  const headRef = useRef(null);
  useEffect(() => {
    if (open) headRef.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);

  const appearance = settings.appearance === "light" ? "light" : "dark";
  const families = fontFamiliesForSettings(settings);

  const seg = (value, current, set, label, Icon) => (
    <button
      type="button"
      className={`stp-seg__btn${current === value ? " is-on" : ""}`}
      aria-pressed={current === value}
      onClick={() => set(value)}
    >
      {Icon && <Icon size={14} strokeWidth={2.2} aria-hidden="true" />}
      <span>{label}</span>
    </button>
  );

  return (
    <Modal
      open={open}
      onClose={onClose}
      layered
      className="stp-workspace"
      title={t("admin.previewMenu", "Preview Menu")}
      stickyHead={
        <div className="stp-workspace__bar" ref={headRef}>
          <div className="stp-seg" role="group" aria-label={t("admin.previewDevice", "Device")}>
            {seg("desktop", device, setDevice, t("admin.previewDesktop", "Desktop"), Monitor)}
            {seg("mobile", device, setDevice, t("admin.previewMobile", "Mobile"), Smartphone)}
          </div>
          {enabled.length > 1 && (
            <div className="stp-seg" role="group" aria-label={t("admin.previewLanguage", "Preview language")}>
              {seg("en", language, setLanguage, "EN")}
              {seg("ar", language, setLanguage, "AR")}
            </div>
          )}
          <span className="stp-workspace__note">{t("admin.previewReadOnly", "Read-only · unsaved changes included")}</span>
        </div>
      }
    >
      <div className={`stp-stage stp-stage--${device}`}>
        <PreviewFrame
          className={`stp-frame--${device}`}
          title={t("admin.previewFrameTitle", "Guest menu preview")}
          appearance={appearance}
          language={language}
          fontFamilies={families}
        >
          <GuestMenuPreview
            settings={settings}
            restaurantSlug={restaurantSlug}
            restaurantName={restaurantName}
            language={language}
            onLanguageChange={onLanguageChange}
            density="full"
          />
        </PreviewFrame>
      </div>
    </Modal>
  );
}
