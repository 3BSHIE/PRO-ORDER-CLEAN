import { useState, useEffect } from "react";
import { createPortal } from "react-dom";
import { Info, Phone, Mail, MapPin, X } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { useBodyScrollLock } from "../../../lib/useBodyScrollLock.js";
import RestaurantIdentity from "./RestaurantIdentity.jsx";
import { isSafeImageUrl, isSafeImageSrc } from "../../../lib/safeImage.js";
import { isAssetRef, useImageAssetSrc } from "../../../lib/imageAssets.js";

/**
 * RestaurantInfo — Phase 81. The one customer-facing surface for the things a
 * restaurant says about itself: description, cover image, phone, email,
 * address.
 *
 * ── WHY ONE SURFACE ──────────────────────────────────────────────────────
 *   These five fields have been editable in Admin Settings for many phases
 *   and visible to a guest in none of them. The obvious fix — scatter them
 *   across the menu header, the cart and tracking — would have put a postal
 *   address above someone's food four times over. They belong together, in
 *   one lightweight place a guest opens when they actually want it (§19).
 *
 * ── WHEN IT EXISTS AT ALL ────────────────────────────────────────────────
 *   The button renders only when at least one of the five fields has a value
 *   (see hasRestaurantInfo). A restaurant that filled none of them gets no
 *   entry point rather than a modal saying "No information available" (§49) —
 *   the name and logo are already in the header, so an Info sheet showing
 *   only those would be a dead end dressed as a feature.
 *
 * ── PLAIN TEXT ONLY ──────────────────────────────────────────────────────
 *   Every value here is restaurant-authored free text rendered as a text
 *   node. No dangerouslySetInnerHTML anywhere, so a description containing
 *   markup is shown, not executed (§43).
 */

/** The five fields that make an Info surface worth opening. */
export function hasRestaurantInfo(settings) {
  if (!settings) return false;
  const filled = (v) => typeof v === "string" && v.trim() !== "";
  return (
    filled(settings.description) ||
    filled(settings.coverImageUrl) ||
    filled(settings.contactPhone) ||
    filled(settings.contactEmail) ||
    filled(settings.contactAddress)
  );
}

/**
 * A phone number reduced to what is safe inside a tel: URL — digits, a
 * leading +, and nothing else. Returns "" when nothing usable survives, in
 * which case the caller shows plain text instead of a link (§44).
 *
 * Deliberately not a validator: the DISPLAYED value is always exactly what
 * the restaurant typed. This only decides whether an action is offered and
 * what goes in the href.
 */
export function toTelHref(raw) {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const plus = trimmed.startsWith("+") ? "+" : "";
  const digits = trimmed.replace(/[^0-9]/g, "");
  return digits.length >= 4 ? `tel:${plus}${digits}` : "";
}

/**
 * A mailto: href, or "" when the value could not be an address. The check is
 * intentionally shallow — one @, something either side, no whitespace — which
 * is enough to keep a nonsensical string out of a URL without pretending to
 * validate email (§44).
 */
export function toMailtoHref(raw) {
  if (typeof raw !== "string") return "";
  const value = raw.trim();
  return /^[^\s@]+@[^\s@.]+\.[^\s@]+$/.test(value) ? `mailto:${value}` : "";
}

/* Only http(s) images are honoured — never javascript:, data: or blob: (§43).

   Phase 84.1 moved the implementation to lib/safeImage.js so RestaurantIdentity
   could use it without importing this module (which imports RestaurantIdentity —
   a cycle). Re-exported here so every existing import site keeps working
   unchanged; there is still exactly one implementation. */
export { isSafeImageUrl };

/* ── The sheet ─────────────────────────────────────────────────────────── */

function RestaurantInfoSheet({ settings, restaurantName, onClose }) {
  const { t } = useLanguage();
  const [coverFailed, setCoverFailed] = useState(false);

  useBodyScrollLock(true);

  useEffect(() => {
    const onKey = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const description = (settings.description || "").trim();
  const address = (settings.contactAddress || "").trim();
  const phone = (settings.contactPhone || "").trim();
  const email = (settings.contactEmail || "").trim();
  const telHref = toTelHref(phone);
  const mailHref = toMailtoHref(email);
  /* §16 — a malformed or unreachable cover simply is not rendered, so the
     sheet falls back to the identity block above it rather than showing the
     browser's broken-image glyph. */
  /* Phase 130.0 — the cover can now be an image uploaded to this device
     (an asset reference), exactly like the logo. It resolves through the
     same hook the logo uses; a hosted value keeps the original http(s)-only
     rule, and an uploaded one must resolve to a safe raster data URL. */
  const coverValue = (settings.coverImageUrl || "").trim();
  const coverSrc = useImageAssetSrc(coverValue || null);
  const coverOk = isAssetRef(coverValue)
    ? isSafeImageSrc(coverSrc)
    : isSafeImageUrl(coverValue) && coverSrc === coverValue;
  const showCover = coverOk && !coverFailed;
  useEffect(() => { setCoverFailed(false); }, [coverValue]);
  const hasContact = !!(phone || email || address);

  return (
    <div
      className="rinfo__overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div
        className="rinfo"
        role="dialog"
        aria-modal="true"
        aria-label={t("customer.restaurantInfo", "Restaurant info")}
      >
        <div className="rinfo__handle" />
        <button
          type="button"
          className="rinfo__x"
          onClick={onClose}
          aria-label={t("common.close", "Close")}
        >
          <X size={16} strokeWidth={2.4} />
        </button>

        {/* §17 — one image, fixed ratio, object-fit: cover, no carousel and no
            full-screen hero. Loads naturally; the sheet never waits on it. */}
        {showCover && (
          <div className="rinfo__cover">
            <img
              src={coverSrc}
              alt=""
              onError={() => setCoverFailed(true)}
            />
          </div>
        )}

        <div className="rinfo__body">
          {/* §22 — the restaurant leads. PRO·ORDER is not repeated here; the
              footer attribution on the screen behind already carries it. */}
          <RestaurantIdentity
            name={restaurantName}
            logoUrl={settings.logoUrl}
            variant="compact"
          />

          {description && <p className="rinfo__description">{description}</p>}

          {/* §50 — small readable rows, not three CTA cards. Each row is
              withheld entirely when its field is empty (§26), so a restaurant
              with only a phone number gets exactly one row. */}
          {hasContact && (
            <div className="rinfo__contact">
              <h3 className="rinfo__contact-title">{t("customer.contact", "Contact")}</h3>

              {phone && (
                <div className="rinfo__row">
                  <Phone size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span className="rinfo__row-label">{t("customer.phone", "Phone")}</span>
                  {telHref ? (
                    <a className="rinfo__row-value rinfo__row-value--link" href={telHref}>
                      {phone}
                    </a>
                  ) : (
                    <span className="rinfo__row-value">{phone}</span>
                  )}
                </div>
              )}

              {email && (
                <div className="rinfo__row">
                  <Mail size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span className="rinfo__row-label">{t("customer.email", "Email")}</span>
                  {mailHref ? (
                    <a className="rinfo__row-value rinfo__row-value--link" href={mailHref}>
                      {email}
                    </a>
                  ) : (
                    <span className="rinfo__row-value">{email}</span>
                  )}
                </div>
              )}

              {address && (
                <div className="rinfo__row rinfo__row--address">
                  <MapPin size={14} strokeWidth={2.1} aria-hidden="true" />
                  <span className="rinfo__row-label">{t("customer.address", "Address")}</span>
                  {/* §25 — plain readable text for v1. No maps, no geocoding,
                      no new dependency. */}
                  <span className="rinfo__row-value">{address}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── The entry point ───────────────────────────────────────────────────── */

/**
 * A small labelled button that opens the sheet, and the sheet itself. Owns its
 * own open state so a screen needs one import and no extra plumbing (§20).
 *
 * Renders nothing at all when there is nothing to show.
 */
/**
 * @param {"label"|"icon"} variant — Phase 83.1, Finding #1. "icon" drops the
 *   text and renders a bare Info glyph for the entry screen's top utility
 *   corner, where a labelled pill sat too centrally under the venue's name
 *   and read as part of the main hierarchy. The sheet it opens, and the rule
 *   about when it exists at all, are identical in both variants.
 */
export default function RestaurantInfo({ settings, restaurantName, className = "", variant = "label", preview = false }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);

  /* Unchanged (§1): a restaurant that filled none of the five fields still
     gets no entry point rather than an empty Info button. */
  if (!hasRestaurantInfo(settings)) return null;

  const isIcon = variant === "icon";
  const label = t("customer.restaurantInfo", "Restaurant info");

  /* Phase 130.1a — the Settings preview shows the entry point exactly where
     the live rule puts it, as a picture: no handler, no sheet, no portal into
     the Admin's document, no scroll lock. */
  if (preview) {
    return (
      <span className={`rinfo-btn ${isIcon ? "rinfo-btn--icon" : ""} ${className}`} aria-hidden="true">
        <Info size={isIcon ? 19 : 14} strokeWidth={2.2} aria-hidden="true" />
        {!isIcon && <span className="rinfo-btn__label">{label}</span>}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        className={`rinfo-btn ${isIcon ? "rinfo-btn--icon" : ""} ${className}`}
        onClick={() => setOpen(true)}
        /* The icon variant has no text, so the accessible name has to come
           from here in both cases (§1, §32). */
        aria-label={label}
      >
        <Info size={isIcon ? 19 : 14} strokeWidth={2.2} aria-hidden="true" />
        {!isIcon && <span className="rinfo-btn__label">{label}</span>}
      </button>

      {/* Phase 81.1 — portalled to <body>.
          The entry button lives inside .menu-header / .access__identity, and
          both carry an entrance animation whose fill-mode leaves a transform
          on the element permanently — an identity matrix, but a transform all
          the same. That makes the element a containing block for
          position:fixed descendants, so the overlay was being sized to the
          header (280x130) instead of the viewport (320x720) and the sheet was
          rendering inline, partly under the sticky topbar.

          A portal takes the sheet out of that subtree entirely, which is the
          fix for the cause rather than a z-index war with the topbar. Nothing
          about the markup, the styles or the close behaviour changed. */}
      {open &&
        createPortal(
          <RestaurantInfoSheet
            settings={settings}
            restaurantName={restaurantName}
            onClose={() => setOpen(false)}
          />,
          document.body
        )}
    </>
  );
}
