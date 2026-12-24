import { useState, useEffect, useRef } from "react";
import {
  Settings as SettingsIcon, Save, Undo2, Store, Palette, Clock3, Smile, HandHelping, Bell,
  Phone, Mail, MapPin, Star,
} from "lucide-react";
import Card    from "../../components/ui/Card.jsx";
import Button  from "../../components/ui/Button.jsx";
import Input   from "../../components/ui/Input.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import Logo    from "../../components/brand/Logo.jsx";
import AdminLayout from "./AdminLayout.jsx";
import KitchenAlertsCard from "./KitchenAlertsCard.jsx";
import StaffCallAlertsCard from "./StaffCallAlertsCard.jsx";
import AssistanceServicesCard from "./AssistanceServicesCard.jsx";
import { getSettings, readSettingsStored, SETTINGS_CHANGE_EVENT } from "../../lib/settingsData.js";
import { WEEKDAY_KEYS } from "../../lib/acceptingOrders.js";
import { registerNavigationGuard } from "../../lib/navigationGuard.js";
import { useAssistanceServices } from "../../lib/useAssistanceServices.js";
import {
  getStaffCallAlertSettings,
  readStaffCallAlertsStored,
  STAFF_CALL_ALERT_CHANGE_EVENT,
} from "../../lib/staffCallAlertData.js";
import {
  getKitchenAlertSettings,
  readKitchenAlertsStored,
  KITCHEN_ALERT_CHANGE_EVENT,
} from "../../lib/kitchenAlertData.js";
import { findAlertSoundConflict, alertSoundFieldId } from "../../lib/alertPurposes.js";
import {
  SETTINGS_SECTIONS,
  FIELD_IDS,
  KITCHEN_ALERT_FIELDS,
  STAFF_ALERT_FIELDS,
  alertPatch,
  commitSettingsSession,
  releasableAssetRefs,
  sectionForField,
  settingsPatch,
  validateSettingsDraft,
} from "../../lib/settingsSave.js";
import { deleteImageAsset, IMAGE_ERROR } from "../../lib/imageAssets.js";
import { applyAppearance } from "../../lib/appearance.js";
import { resolveAppearance, APPEARANCE_DARK, APPEARANCE_LIGHT } from "../../lib/theme.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { resolveEnabledLanguages, coerceDefaultLanguage } from "../../i18n/language.js";
import { SUPPORTED_CURRENCY } from "../../lib/format.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import RestaurantLogo from "../../components/brand/RestaurantLogo.jsx";
import { MAX_LOGO_EDGE, MAX_LOGO_BYTES } from "../../lib/restaurantLogoAssets.js";
import ImageAssetField from "../../components/admin/ImageAssetField.jsx";
import { ensureFontsLoaded } from "../../lib/fontLoader.js";
import { RECEIPT_LANGUAGES, resolveReceiptLanguage } from "../../lib/receiptModel.js";
import {
  buildCustomerThemeVars,
  defaultThemeFields,
  isDefaultTheme,
  HEADING_FONTS,
  BODY_FONTS,
  allFontFamilies,
} from "../../lib/theme.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminSettingsScreen — Phase 23

   A single restaurant-scoped settings record covering General, Branding,
   Business, Languages, Payment Methods, Contact, and Working Hours — all
   edited here as one draft.

   Phase 130.0 — six in-page sections (Profile, Branding, Operations,
   Customer Experience, Assistance, Alerts) over ONE draft and ONE Save.
   Save goes through lib/settingsSave.js: checked reads, validation and a
   preflight of every dirty store, patch writes of the edited fields only,
   verified persistence, and a truthful saved / failed / partial outcome.
   Customer Assistance stays immediate CRUD, outside the draft.

   Brand identity rule: the Branding section's live preview — and every
   customer screen this data feeds — always renders PRO·ORDER's own logo
   (src/components/brand/Logo.jsx) *together with* the restaurant's name/
   logo, never instead of it. This screen never edits, hides, or overrides
   the PRO·ORDER logo itself; it only customizes the restaurant identity
   that appears alongside it.

   Payment "enabled" here is a *visibility* toggle layered on top of
   paymentMethods.js's own functional-readiness `enabled` flag — Online
   Payment stays functionally disabled ("coming soon") no matter what Admin
   sets here, matching the phase's explicit instruction.

   Admin-only — enforced with the same three-layer pattern as every other
   Admin-only screen (Menu, Categories, Tables & QR): nav filtering in
   AdminLayout, a route guard in App.jsx, and this screen's own role check
   below as a third, redundant layer.
   ═══════════════════════════════════════════════════════════════════════ */

/* Phase 79.1 — the day list is no longer declared here. WEEKDAY_KEYS is the
   project's one weekday vocabulary (see acceptingOrders.js) and the schedule
   evaluator reads the very same keys, so a second list in this file could
   only ever be a way for the editor and the rule to disagree. Labels come
   from translations, keyed by the same strings. */
const DAY_LABEL_KEY = {
  sun: "admin.sunday", mon: "admin.monday", tue: "admin.tuesday",
  wed: "admin.wednesday", thu: "admin.thursday", fri: "admin.friday",
  sat: "admin.saturday",
};
const DAY_LABEL_FALLBACK = {
  sun: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday",
  thu: "Thursday", fri: "Friday", sat: "Saturday",
};

/* ── Phase 79.2 — dirty detection ─────────────────────────────────────────
   Key order is not meaning. The draft is built by spreading over the loaded
   settings while a fresh read rebuilds them from defaults, so two objects
   holding identical values can serialise differently — and comparing those
   strings would leave the page permanently dirty from the moment it mounted.
   Sorting keys at every level removes that as a source of false positives. */
/* §52/§59 — what counts as a colour. Accepts 3- and 6-digit HEX with or
   without the leading #, because a manager pasting from a brand guide should
   not have to care which form it was written in. */
const HEX_PATTERN = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

function isValidHex(value) {
  return HEX_PATTERN.test(String(value || "").trim());
}

/* Stored in one canonical shape: lowercase, six digits, leading #. */
function normalizeHex(value) {
  let hex = String(value).trim().replace(/^#/, "").toLowerCase();
  if (hex.length === 3) hex = hex.split("").map((c) => c + c).join("");
  return `#${hex}`;
}

/* ── §10 — partial-HEX preview ────────────────────────────────────────────
   Maps whatever the manager has typed so far onto a real colour so the swatch
   can respond to every keystroke (§8), WITHOUT ever touching their text.

   The rule is deliberately simple and predictable:
     3 or 6 digits  the standard reading, so "F24" previews as #FF2244 —
                    exactly the colour it will become at Save (§9)
     1,2,4,5 digits the digits repeated to fill six, so the preview grows
                    smoothly instead of jumping between unrelated hues
     anything else  null, meaning "no safe preview" — the caller falls back to
                    a neutral swatch and the saved theme is left alone (§11)

   Returns null rather than a guess for non-hex input, which is what stops an
   invalid value ever reaching a CSS custom property. */
function previewHex(value) {
  const raw = String(value ?? "").trim().replace(/^#/, "");
  if (raw === "" || !/^[0-9a-fA-F]+$/.test(raw) || raw.length > 6) return null;
  if (raw.length === 3) return `#${raw.split("").map((c) => c + c).join("")}`;
  if (raw.length === 6) return `#${raw}`;
  let filled = raw;
  while (filled.length < 6) filled += raw;
  return `#${filled.slice(0, 6)}`;
}

const hexFieldId = (field) => `st-hex-${field}`;
/* Phase 117.0 — so a blocked Save can put the cursor on the thing that
   blocked it, exactly as the colour and sound gates already do. */
const GOOGLE_REVIEW_FIELD_ID = "st-google-review-url";
const LANGUAGES_FIELD_ID = "st-default-language";

/* One colour control: a real picker, a free-text HEX field, and its own error
   line. Declared here rather than inline so the two colours cannot drift
   apart (§17), and each instance keeps its own draft (§18).

   §5/§46 — the swatch is a live <input type="color">, not a preview box: it
   still opens the platform picker. Its `value` is the PREVIEW colour, so it
   tracks partial typing (§8), while the text input shows the raw draft. */
function ColorField({ field, label, pickerLabel, text, swatch, error, onText, onPick }) {
  const id = hexFieldId(field);
  const errorId = `${id}-error`;
  return (
    <div className="field mm-field">
      <span className="field__label">{label}</span>
      <div className="th-color">
        <input
          type="color"
          className="th-color__swatch"
          /* §11 — with no previewable text the picker falls back to a neutral
             mid grey rather than an invalid value, which a colour input would
             silently reject and replace with #000000. */
          value={swatch || "#888888"}
          aria-label={pickerLabel}
          onChange={(e) => onPick(e.target.value)}
        />
        <input
          id={id}
          type="text"
          className={`input th-color__hex ${error ? "input--error" : ""}`}
          value={text}
          spellCheck="false"
          autoComplete="off"
          aria-label={`${label} HEX`}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => onText(e.target.value)}
        />
      </div>
      {error && <p className="th-color__error" id={errorId}>{error}</p>}
    </div>
  );
}

/* Phase 112.2 — one localized message per refusal reason, so an owner whose
   file was rejected is told which rule it broke. */
const LOGO_ERROR_COPY = {
  "unsupported-type": ["admin.logoTypeError", "Choose a PNG, JPG or WebP image."],
  "too-large": ["admin.logoSizeError", "That image is too large. Choose one under 6 MB."],
  "not-an-image": ["admin.logoDecodeError", "That file could not be read as an image."],
  "storage-failed": ["admin.logoStorageError", "The logo could not be stored on this device. The previous logo is unchanged."],
};

/* ── Phase 130.0 — the six in-page sections ────────────────────────────── */
const SECTION_ICONS = {
  profile: Store,
  branding: Palette,
  operations: Clock3,
  experience: Smile,
  assistance: HandHelping,
  alerts: Bell,
};

/* A cover is a wide banner in the guest's Info sheet, so it keeps more
   pixels than a logo. Same ceiling as product photos. */
const MAX_COVER_EDGE = 1600;
const MAX_COVER_BYTES = 8 * 1024 * 1024;
const COVER_ERROR_COPY = {
  [IMAGE_ERROR.TYPE]: ["admin.imageTypeError", "Choose a PNG, JPG or WebP image."],
  [IMAGE_ERROR.SIZE]: ["admin.imageSizeError", "That image is too large. Choose one under 8 MB."],
  [IMAGE_ERROR.DECODE]: ["admin.imageDecodeError", "That file could not be read as an image."],
  [IMAGE_ERROR.STORAGE]: ["admin.imageStorageError", "The image could not be stored on this device. The previous image is unchanged."],
};

const STORE_LABEL = {
  settings: ["admin.storeSettings", "restaurant settings"],
  kitchen: ["admin.storeKitchenAlerts", "kitchen alerts"],
  staffCall: ["admin.storeStaffAlerts", "staff call alerts"],
};

/* Translated copy for each blocking validation code. */
const ERROR_COPY = {
  invalid_phone: ["admin.invalidPhone", "Enter a valid phone number, e.g. +962 6 555 0100."],
  invalid_email: ["admin.invalidEmail", "Enter a valid email address, e.g. name@example.com."],
  invalid_image_url: ["admin.invalidImageUrl", "Use an image link that starts with https://"],
  invalid_google: ["admin.googleReviewInvalid", "Enter a valid Google review link."],
};
const BANNER_COPY = {
  invalid_phone: ["admin.fixFieldBeforeSave", "Fix the highlighted field before saving."],
  invalid_email: ["admin.fixFieldBeforeSave", "Fix the highlighted field before saving."],
  invalid_image_url: ["admin.fixFieldBeforeSave", "Fix the highlighted field before saving."],
  invalid_google: ["admin.googleReviewInvalidBlocksSave", "Fix the Google review link before saving."],
  no_language: ["admin.atLeastOneLanguageRequired", "At least one language must stay enabled."],
  invalid_hex: ["admin.invalidHexBlocksSave", "Fix the colour value before saving."],
  sound_conflict: ["kitchen.soundConflictBlocksSave", "Give each alert its own sound before saving."],
};
/* Contact and image checks are new in Phase 130.0, so they speak up once the
   owner has left the field or pressed Save — never mid-keystroke. The rules
   that already existed keep showing live, exactly as before. */
const LIVE_FIELDS = new Set(["googleReviewUrl", "primaryColor", "accentColor"]);

/**
 * The committed state this editing session starts from, read through the
 * CHECKED reads: nothing here seeds or repairs. A store that cannot be read
 * is shown with its display defaults and named in `unavailable`; the save
 * preflight refuses to write over it.
 */
function loadCommitted(slug) {
  const s = readSettingsStored(slug);
  const k = readKitchenAlertsStored(slug);
  const c = readStaffCallAlertsStored(slug);
  return {
    settings: s.settings ?? getSettings(slug),
    kitchen: k.settings ?? getKitchenAlertSettings(slug),
    staffCall: c.settings ?? getStaffCallAlertSettings(slug),
    unavailable: [
      s.state === "unavailable" && "settings",
      k.state === "unavailable" && "kitchen",
      c.state === "unavailable" && "staffCall",
    ].filter(Boolean),
  };
}

/* The HEX text becomes the stored value only once it parses (§15/§57): the
   draft keeps the preview colour, the patch takes the normalised text. */
function finalizeDraft(draft, hexDraft) {
  const next = { ...draft };
  for (const field of ["primaryColor", "accentColor"]) {
    const text = hexDraft[field];
    if (text !== null && text !== undefined && isValidHex(text)) next[field] = normalizeHex(text);
  }
  return next;
}

/* Profile contact row: a small leading icon, the label above, and — for
   phone, e-mail and links — the value isolated left-to-right so an Arabic
   page never reorders "+962 …" or an address with an @ in it. */
function ContactField({ id, icon: Icon, label, value, onChange, onBlur, error, warning, hint, ltr = false, ...rest }) {
  const messageId = `${id}-msg`;
  const message = error || warning || hint;
  return (
    <div className="field st-cfield">
      <label className="field__label" htmlFor={id}>{label}</label>
      <div className={`st-cfield__box${ltr ? " st-cfield__box--ltr" : ""}`}>
        <Icon className="st-cfield__icon" size={16} strokeWidth={1.8} aria-hidden="true" />
        <input
          id={id}
          className={`input st-cfield__input${error ? " input--error" : ""}`}
          value={value ?? ""}
          dir={ltr ? "ltr" : undefined}
          aria-invalid={error ? "true" : undefined}
          aria-describedby={message ? messageId : undefined}
          onChange={onChange}
          onBlur={onBlur}
          {...rest}
        />
      </div>
      {message && (
        <span
          id={messageId}
          className={`field__hint${error ? " field__hint--error" : warning ? " st-hint--warn" : ""}`}
        >
          {message}
        </span>
      )}
    </div>
  );
}

export default function AdminSettingsScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { t } = useLanguage();

  /* Phase 21-pattern architecture guard — redundant, defense-in-depth. The
     App root's route guard already refuses to render this component at all
     for a Cashier session; this second check protects against any future
     code path that might reach it another way. Phase 130.0 — it now runs
     BEFORE any editor state exists, so a refused session never even reads
     the stores. */
  if (!can(session, PERMISSIONS.SETTINGS_MANAGE)) {
    return (
      <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="settings" onNavigate={onNavigate}>
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <SettingsIcon size={28} strokeWidth={1.7} />
          </span>
          <h3 className="ad-empty__title">{t("admin.accessRestricted", "Access restricted")}</h3>
          <p className="ad-empty__sub">{t("admin.accessRestrictedMsg", "This section is only available to Admin accounts.")}</p>
          <Button onClick={() => onNavigate("overview")} style={{ marginTop: 16 }}>
            {t("admin.backToOverview", "Back to Overview")}
          </Button>
        </div>
      </AdminLayout>
    );
  }

  /* Phase 130.0 — keyed by restaurant AND session. The drafts used to be
     initialised once from whatever was on screen and never re-synced, so a
     restaurant or account switch while this screen stayed mounted could show
     (and save) the previous restaurant's edits. A new key is a new editor
     with nothing carried over. */
  const editorKey = `${restaurant.slug}::${session?.role ?? ""}::${session?.username ?? ""}`;
  return (
    <SettingsEditor
      key={editorKey}
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      onNavigate={onNavigate}
    />
  );
}

function SettingsEditor({ restaurant, session, onSignOut, onNavigate }) {
  const slug = restaurant.slug;
  const { t } = useLanguage();

  /* ── Phase 130.0 — one source of draft truth, above every section ──────
     `committed` is what this session loaded (or last VERIFIABLY saved) from
     the three stores; it is the baseline every patch is computed against,
     so Save writes only what the owner changed and can tell a newer edit
     from another tab apart from a stale one here. The drafts below sit
     above the section panels, so switching section, language or viewport
     never touches them. */
  const initialRef = useRef(null);
  if (initialRef.current === null) initialRef.current = loadCommitted(slug);
  const [committed, setCommitted] = useState(initialRef.current);
  const [draft, setDraft] = useState(initialRef.current.settings);
  const [alertDraft, setAlertDraft] = useState(initialRef.current.kitchen);
  const [staffAlertDraft, setStaffAlertDraft] = useState(initialRef.current.staffCall);
  const [activeSection, setActiveSection] = useState("profile");

  /* Phase 112.2 / 130.0 — images uploaded during this visit (logo and cover).
     Stored on the device the moment they are picked; the SETTING that points
     at one is a draft until Save. Only refs in this list are ever released,
     only once the outcome is known, and never one that was committed. */
  const createdAssetRefs = useRef([]);

  /* Which alert purpose was touched most recently, so a conflict is reported
     against the control the manager just used (Phase 96.3). */
  const [lastSoundPurpose, setLastSoundPurpose] = useState(null);

  /* Phase 123.0 — assistance services are CRUD and commit immediately, so
     they are read live here rather than copied into this page's draft. */
  const { services: assistanceServices } = useAssistanceServices(slug);
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [error, setError] = useState(null);
  /* null | "failed" | "partial" — what the last Save really did, so the
     status line never claims success it did not get. */
  const [saveOutcome, setSaveOutcome] = useState(null);
  const [discardMode, setDiscardMode] = useState(null); // null | "nav" | "explicit"
  const [touched, setTouched] = useState(() => new Set());
  const [attempted, setAttempted] = useState(false);
  const [pendingFocus, setPendingFocus] = useState(null);

  /* Phase 94 §52/§59 — the HEX text a manager is mid-way through typing.
     Kept separate from the draft because "#C8A" is a legitimate keystroke on
     the way to "#C8A96A". Only a value that parses reaches the draft;
     anything else is remembered as text and flagged, which is what lets Save
     refuse it. Lives here, above the sections, so leaving Branding with a
     half-typed colour and coming back finds it exactly as it was. */
  const [hexDraft, setHexDraft] = useState({ primaryColor: null, accentColor: null });
  const hexErrors = {
    primaryColor: hexDraft.primaryColor !== null && !isValidHex(hexDraft.primaryColor),
    accentColor: hexDraft.accentColor !== null && !isValidHex(hexDraft.accentColor),
  };

  /* Phase 94.1 §2/§9 — typed text belongs to the user. A value that can be
     previewed repaints the swatch and the live theme; the preview NEVER
     writes back into the text. Normalisation happens once, at Save. */
  function setHexField(field, next) {
    setHexDraft((prev) => ({ ...prev, [field]: next }));
    const previewed = previewHex(next);
    if (previewed) setField(field, previewed);
  }
  function setPickerField(field, next) {
    setHexDraft((prev) => ({ ...prev, [field]: next }));
    setField(field, next);
  }
  const hexText = (field) =>
    hexDraft[field] !== null && hexDraft[field] !== undefined ? hexDraft[field] : draft[field];

  /* Phase 94.1 §24/§44/§61 — the draft appearance is previewed on the whole
     application immediately and released when this editor unmounts.
     applyAppearance is reference-counted, so releasing restores the SAVED
     appearance exactly. Nothing here persists it. */
  const draftAppearance = resolveAppearance(draft.appearance);
  useEffect(() => applyAppearance(draftAppearance), [draftAppearance]);

  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const mountedRef = useRef(true);
  /* Phase 107.0 — idempotent under StrictMode's mount/cleanup/mount. */
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  /* Phase 116.0 §10 — Settings legitimately wants every face loaded, to
     judge a font before choosing it. Runs once per mount. */
  useEffect(() => { ensureFontsLoaded(allFontFamilies()); }, []);

  /* ── What would Save write? ─────────────────────────────────────────────
     Derived, never stored, from the drafts against the session baseline.
     Empty patches mean nothing to write — and nothing will be written. */
  const finalized = finalizeDraft(draft, hexDraft);
  const settingsChanges = settingsPatch(finalized, committed.settings);
  const kitchenChanges = alertPatch(alertDraft, committed.kitchen, KITCHEN_ALERT_FIELDS);
  const staffChanges = alertPatch(staffAlertDraft, committed.staffCall, STAFF_ALERT_FIELDS);
  /* A half-typed, unparseable colour is unsaved work too: it is not in the
     patch (it cannot be), but leaving would lose it. */
  const hexPending = hexErrors.primaryColor || hexErrors.accentColor;
  const isDirty =
    Object.keys(settingsChanges).length > 0 ||
    Object.keys(kitchenChanges).length > 0 ||
    Object.keys(staffChanges).length > 0 ||
    hexPending;

  const dirtySections = new Set(Object.keys(settingsChanges).map(sectionForField));
  if (Object.keys(kitchenChanges).length || Object.keys(staffChanges).length) dirtySections.add("alerts");
  if (hexPending) dirtySections.add("branding");

  /* Phase 96.3 — ONE validation pass over every configurable alert sound,
     across both drafts. */
  const soundConflict = findAlertSoundConflict(
    { kitchen: alertDraft, staffCall: staffAlertDraft },
    lastSoundPurpose
  );

  const validation = validateSettingsDraft(finalized, committed.settings, {
    hexText: hexDraft,
    alerts: { kitchen: alertDraft, staffCall: staffAlertDraft },
    lastSoundPurpose,
  });
  const errorFor = (field) => validation.errors.find((e) => e.field === field) || null;
  const warningFor = (field) => validation.warnings.find((w) => w.field === field) || null;
  const errorVisible = (entry) =>
    !!entry && (attempted || touched.has(entry.field) || LIVE_FIELDS.has(entry.field) || entry.section === "alerts");
  const fieldError = (field) => {
    const entry = errorFor(field);
    if (!errorVisible(entry)) return null;
    const copy = ERROR_COPY[entry.code];
    return copy ? t(copy[0], copy[1]) : null;
  };
  const fieldWarning = (field) =>
    warningFor(field) ? t("admin.legacyValueWarning", "This saved value doesn't look valid. Correct it when you can.") : null;
  const errorSections = new Set(validation.errors.filter(errorVisible).map((e) => e.section));
  const markTouched = (field) =>
    setTouched((prev) => (prev.has(field) ? prev : new Set(prev).add(field)));

  /* Phase 117.0 — derived from the draft, so it clears the moment the value
     becomes valid. EMPTY IS NOT AN ERROR: clearing the link is how a
     restaurant turns the invitation off. */
  const googleReviewError = !!errorFor("googleReviewUrl");

  /* Phase 82.1 — derived, never stored. */
  const draftEnabledLanguages = resolveEnabledLanguages(draft.languagesEnabled);
  const effectiveDefaultLanguage = coerceDefaultLanguage(
    draft.defaultLanguage,
    draft.languagesEnabled
  );

  /* ── Phase 79.2 — unsaved-changes guard (real exit, sign-out, refresh) ──
     Switching section is NOT navigation: it never reaches this guard,
     never writes and never asks. */
  const pendingNavRef = useRef(null);
  useEffect(() => {
    return registerNavigationGuard((proceed) => {
      if (!isDirty) return false;
      if (pendingNavRef.current) return true;
      pendingNavRef.current = proceed;
      setDiscardMode("nav");
      return true;
    }, isDirty);
  }, [isDirty]);

  /* ── Phase 130.0 — follow saves made elsewhere while nothing is edited ──
     If another tab (or the Overview card) commits while this page is clean,
     adopt it, so the baseline is current. While there is unsaved work the
     page is left alone; Save's preflight decides what is a conflict. */
  const quietRef = useRef(true);
  quietRef.current = !isDirty;
  useEffect(() => {
    function refresh(event) {
      if (event?.detail?.restaurantSlug && event.detail.restaurantSlug !== slug) return;
      if (!quietRef.current || savingRef.current) return;
      const fresh = loadCommitted(slug);
      setCommitted(fresh);
      setDraft(fresh.settings);
      setAlertDraft(fresh.kitchen);
      setStaffAlertDraft(fresh.staffCall);
    }
    const events = [SETTINGS_CHANGE_EVENT, KITCHEN_ALERT_CHANGE_EVENT, STAFF_CALL_ALERT_CHANGE_EVENT];
    for (const name of events) window.addEventListener(name, refresh);
    window.addEventListener("focus", refresh);
    return () => {
      for (const name of events) window.removeEventListener(name, refresh);
      window.removeEventListener("focus", refresh);
    };
  }, [slug]);

  /* ── Focus after the owning section has rendered ───────────────────────
     A Save blocked by a field in another section switches to it first; the
     field is focused here, after that render, and only if it is actually
     on screen. */
  useEffect(() => {
    if (!pendingFocus) return;
    const el = document.getElementById(pendingFocus.id);
    if (el && el.getClientRects().length > 0) {
      el.focus({ preventScroll: true });
      el.scrollIntoView({ block: "center", behavior: "auto" });
    }
    setPendingFocus(null);
  }, [pendingFocus, activeSection]);

  function focusField(section, id) {
    setActiveSection(section);
    setPendingFocus({ id, at: Date.now() });
  }

  /* Keep the selected tab in view inside the scrolling strip on small
     screens — adjusted on the strip itself, never the page. */
  const stripRef = useRef(null);
  useEffect(() => {
    const strip = stripRef.current;
    const tab = strip?.querySelector('[aria-selected="true"]');
    if (!strip || !tab) return;
    const s = strip.getBoundingClientRect();
    const r = tab.getBoundingClientRect();
    const pad = 12;
    if (r.left < s.left + pad) strip.scrollLeft -= s.left + pad - r.left;
    else if (r.right > s.right - pad) strip.scrollLeft += r.right - (s.right - pad);
  }, [activeSection]);

  function onTabKey(event) {
    const ids = SETTINGS_SECTIONS.map((s) => s.id);
    const index = ids.indexOf(activeSection);
    const rtl = document.documentElement.dir === "rtl";
    let next = null;
    if (event.key === "ArrowRight") next = index + (rtl ? -1 : 1);
    else if (event.key === "ArrowLeft") next = index + (rtl ? 1 : -1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    if (next === null) return;
    event.preventDefault();
    const id = ids[(next + ids.length) % ids.length];
    setActiveSection(id);
    document.getElementById(`st-tab-${id}`)?.focus();
  }

  /* ── Images: release only what provably nothing points at ──────────────
     keepRefs === null means the committed state is not known for certain,
     and then nothing is released. A ref that reached storage is never
     released here: it leaves the candidate list once committed. */
  function releaseAssets(keepRefs) {
    const release = releasableAssetRefs(createdAssetRefs.current, keepRefs);
    if (!keepRefs) return;
    const keep = new Set(keepRefs.filter(Boolean));
    createdAssetRefs.current = createdAssetRefs.current.filter(
      (ref) => !release.includes(ref) && !keep.has(ref)
    );
    for (const ref of release) deleteImageAsset(ref);
  }

  /* Discard restores the COMMITTED state — re-read, so it is the latest
     saved data rather than a copy from when the page opened. */
  function discardAll() {
    const fresh = loadCommitted(slug);
    const settingsReadable = !fresh.unavailable.includes("settings");
    setCommitted(fresh);
    setDraft(fresh.settings);
    setAlertDraft(fresh.kitchen);
    setStaffAlertDraft(fresh.staffCall);
    setHexDraft({ primaryColor: null, accentColor: null });
    setLastSoundPurpose(null);
    setError(null);
    setSaveOutcome(null);
    setAttempted(false);
    setTouched(new Set());
    releaseAssets(settingsReadable
      ? [fresh.settings.logoUrl, fresh.settings.coverImageUrl,
         committed.settings.logoUrl, committed.settings.coverImageUrl]
      : null);
  }

  /* Both outcomes funnel through here so a parked navigation can never be
     left dangling: discarding runs it, staying clears it. */
  function resolveDiscard(discard) {
    setDiscardMode(null);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;
    if (!discard) return;
    discardAll();
    if (pending) pending();
  }

  function setField(key, value) {
    setDraft((prev) => ({ ...prev, [key]: value }));
  }
  function setNested(key, subKey, value) {
    setDraft((prev) => ({ ...prev, [key]: { ...prev[key], [subKey]: value } }));
  }
  /* Phase 79.1 — one weekday row's field. */
  function setDayField(dayKey, field, value) {
    setDraft((prev) => ({
      ...prev,
      workingHours: {
        ...prev.workingHours,
        [dayKey]: { ...prev.workingHours[dayKey], [field]: value },
      },
    }));
  }
  /* Closing a day never clears its times (§9). */
  function toggleDayClosed(dayKey) {
    setDraft((prev) => ({
      ...prev,
      workingHours: {
        ...prev.workingHours,
        [dayKey]: {
          ...prev.workingHours[dayKey],
          isClosed: !prev.workingHours[dayKey]?.isClosed,
        },
      },
    }));
  }
  /* Skips days marked Closed — those were a decision. */
  function copyMondayToOpenDays() {
    setDraft((prev) => {
      const source = prev.workingHours.mon;
      if (!source) return prev;
      const next = { ...prev.workingHours };
      for (const key of WEEKDAY_KEYS) {
        if (key === "mon" || next[key]?.isClosed) continue;
        next[key] = { ...next[key], openTime: source.openTime, closeTime: source.closeTime };
      }
      return { ...prev, workingHours: next };
    });
  }

  const storeNames = (names) => names.map((n) => t(STORE_LABEL[n][0], STORE_LABEL[n][1])).join(", ");

  /* ── Phase 130.0 — Save ──────────────────────────────────────────────────
     1. Validate everything; a blocking problem opens its section and puts
        the cursor on the field. Nothing is written.
     2. commitSettingsSession preflights every dirty store, then writes only
        the changed fields of each, in order, verifying every write.
     3. Adopt ONLY what was verifiably committed. A store that did not save
        keeps its draft and its old baseline, so Save simply retries it.
     4. Success copy, a clean state and image clean-up happen only after
        verified persistence. */
  async function handleSaveAll() {
    if (savingRef.current) return;
    setAttempted(true);

    const blocking = validation.errors[0];
    if (blocking) {
      const banner = BANNER_COPY[blocking.code] || BANNER_COPY.invalid_phone;
      setError(t(banner[0], banner[1]));
      setSaveOutcome(null);
      focusField(blocking.section, blocking.focusId);
      return;
    }
    if (!isDirty) return;

    savingRef.current = true;
    setIsSaving(true);
    setError(null);
    try {
      const has = (patch) => Object.keys(patch).length > 0;
      const out = commitSettingsSession(slug, {
        settings: has(settingsChanges) ? { patch: settingsChanges, baseline: committed.settings } : null,
        kitchen: has(kitchenChanges) ? { patch: kitchenChanges, baseline: committed.kitchen } : null,
        staffCall: has(staffChanges) ? { patch: staffChanges, baseline: committed.staffCall } : null,
      });
      applyOutcome(out);
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setIsSaving(false);
    }
  }

  function applyOutcome(out) {
    if (out.status === "refused") {
      const { store, reason } = out.refusal;
      if (reason === "sound_conflict") {
        setError(t("kitchen.soundConflictBlocksSave", "Give each alert its own sound before saving."));
        focusField("alerts", alertSoundFieldId(out.refusal.conflict.id));
      } else {
        const key = reason === "conflict" ? "admin.saveRefusedConflict" : "admin.saveRefusedUnavailable";
        const fallback = reason === "conflict"
          ? "The {store} changed somewhere else after you opened this page. Nothing was saved, so those changes are safe. Discard to load the latest, then redo your edit."
          : "The saved {store} on this device couldn't be read, so nothing was overwritten and nothing was saved.";
        setError(t(key, fallback).replace("{store}", storeNames([store])));
      }
      setSaveOutcome("failed");
      return;
    }

    const committedNow = (name) => ["saved", "unchanged", "saved_unresolved"].includes(out.stores[name].state);
    const nextCommitted = { ...committed };
    for (const name of ["settings", "kitchen", "staffCall"]) {
      if (committedNow(name) && out.persisted[name]) nextCommitted[name] = out.persisted[name];
    }
    setCommitted(nextCommitted);
    if (committedNow("settings") && out.persisted.settings) {
      setDraft(out.persisted.settings);
      setHexDraft({ primaryColor: null, accentColor: null });
    }
    if (committedNow("kitchen") && out.persisted.kitchen) setAlertDraft(out.persisted.kitchen);
    if (committedNow("staffCall") && out.persisted.staffCall) setStaffAlertDraft(out.persisted.staffCall);

    /* Images: only once the settings outcome is KNOWN. "clean" means this
       save never touched the settings key, which is also a known outcome. */
    const settingsKnown = committedNow("settings") || out.stores.settings.state === "clean";
    if (settingsKnown && out.persisted.settings) {
      const s = committedNow("settings") ? out.persisted.settings : finalized;
      releaseAssets([
        out.persisted.settings.logoUrl, out.persisted.settings.coverImageUrl,
        s.logoUrl, s.coverImageUrl,
      ]);
    }

    if (out.status === "saved" || out.status === "unchanged") {
      setLastSoundPurpose(null);
      setSaveOutcome(null);
      setAttempted(false);
      setTouched(new Set());
      setToastMessage(t("admin.settingsSaved", "Settings saved"));
      setToastVisible(true);
      return;
    }

    if (out.status === "failed") {
      setError(t("admin.saveFailedNothingSaved", "Couldn't save. Nothing was changed and your edits are still here. Try again."));
      setSaveOutcome("failed");
    } else {
      const dirty = ["settings", "kitchen", "staffCall"].filter((n) => out.stores[n].state !== "clean");
      const saved = dirty.filter((n) => committedNow(n));
      const unsaved = dirty.filter((n) => !committedNow(n));
      setError(
        t("admin.savePartial", "Only part of your changes was saved ({saved}). Not saved: {unsaved}. Those edits are still here, so press Save to try again.")
          .replace("{saved}", storeNames(saved))
          .replace("{unsaved}", storeNames(unsaved))
      );
      setSaveOutcome("partial");
    }
    if (out.soundConflictOnDisk) {
      setError((prev) => `${prev ?? ""} ${t("admin.saveSoundClashOnDisk", "Two alerts on this device may now share a sound. Open Alerts and save again.")}`.trim());
    }
  }

  /* Phase 31 — restores ONLY the four theme fields on the draft, and
     releases the local HEX text with them (Phase 107.1). Never saves. */
  function handleResetTheme() {
    setDraft((prev) => ({ ...prev, ...defaultThemeFields() }));
    setHexDraft({ primaryColor: null, accentColor: null });
    setError(null);
  }

  /* Phase 112.2c — an empty name previews as empty: no fallback. */
  const previewName = draft.name.trim();
  const themePreviewVars = buildCustomerThemeVars(draft);
  const themeIsDefault = isDefaultTheme(draft);

  const statusText = isSaving
    ? t("common.saving", "Saving…")
    : isDirty && saveOutcome === "partial"
      ? t("admin.saveStatusPartial", "Partly saved")
      : isDirty && saveOutcome === "failed"
        ? t("admin.saveStatusFailed", "Not saved")
        : isDirty
          ? t("admin.unsavedChanges", "Unsaved changes")
          : t("admin.allChangesSaved", "All changes saved");
  const statusTone = isSaving
    ? ""
    : isDirty && saveOutcome
      ? " ad-settings__dirty--error"
      : isDirty
        ? ""
        : " ad-settings__dirty--clean";

  const panel = (id) => ({
    id: `st-panel-${id}`,
    role: "tabpanel",
    "aria-labelledby": `st-tab-${id}`,
    hidden: activeSection !== id,
    className: "ad-settings__group st-panel",
  });

  const descriptionField = (
    <label className="field mm-field st-prof__desc">
      <span className="field__label">{t("admin.restaurantDescription", "Restaurant Description")}</span>
      <textarea className="mm-textarea" value={draft.description} onChange={(e) => setField("description", e.target.value)} rows={3} />
    </label>
  );

  return (
    <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="settings" onNavigate={onNavigate}>
      <header className="ad-header anim-rise st-head">
        <h1 className="ad-header__title">{t("admin.restaurantSettings", "Restaurant Settings")}</h1>
        <p className="ad-header__subtitle">{t("admin.settingsSubtitle", "Customize your restaurant's identity, business details, and customer options.")}</p>
      </header>

      {committed.unavailable.length > 0 && (
        <p className="ad-settings__error" role="alert">
          {t("admin.settingsUnreadable", "Some saved settings on this device couldn't be read ({stores}). Defaults are shown and nothing will overwrite them.")
            .replace("{stores}", storeNames(committed.unavailable))}
        </p>
      )}

      {/* ── Phase 130.0 — persistent in-page section navigation ─────────────
          Six sections of ONE page and ONE draft. Switching swaps the panel in
          place: no route, no write, no prompt. Inactive panels stay mounted
          (hidden), so nothing typed anywhere is lost and the cards keep their
          own transient state too. */}
      <nav className="st-tabs" aria-label={t("admin.settingsSectionsLabel", "Settings sections")}>
        <div className="st-tabs__strip" role="tablist" ref={stripRef}>
          {SETTINGS_SECTIONS.map((section) => {
            const Icon = SECTION_ICONS[section.id];
            const selected = section.id === activeSection;
            const hasError = errorSections.has(section.id);
            const hasChanges = dirtySections.has(section.id);
            return (
              <button
                key={section.id}
                type="button"
                role="tab"
                id={`st-tab-${section.id}`}
                aria-selected={selected}
                aria-controls={`st-panel-${section.id}`}
                tabIndex={selected ? 0 : -1}
                className={`st-tab${selected ? " st-tab--active" : ""}`}
                onClick={() => setActiveSection(section.id)}
                onKeyDown={onTabKey}
              >
                <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                <span className="st-tab__label">{t(section.labelKey, section.fallback)}</span>
                {(hasError || hasChanges) && (
                  <span className={`st-tab__mark${hasError ? " st-tab__mark--error" : ""}`}>
                    <span className="sr-only">
                      {hasError
                        ? t("admin.settingsTabHasError", "Needs attention")
                        : t("admin.settingsTabUnsaved", "Unsaved changes")}
                    </span>
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </nav>

      {/* ── Profile ──────────────────────────────────────────────────────── */}
      <section {...panel("profile")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("admin.groupProfileHint", "Identity and contact details shown to guests.")}</p>
        {/* Phase 130.0 §4 — two regions instead of one interleaved grid:
            who the restaurant IS (name, logo, cover, description) and how a
            guest REACHES it. Both images use the Product editor's control —
            preview, upload/replace/remove and the hosted URL behind the link
            button — so there are no oversized URL fields any more. DOM order
            is identity then contact, which is also the phone order. */}
        <Card className="ad-settings__section st-prof">
          <div className="st-prof__grid">
            <section className="st-prof__region" aria-labelledby="st-prof-identity">
              <h3 id="st-prof-identity" className="st-prof__title">{t("admin.profileIdentity", "Identity")}</h3>
              <Input label={t("admin.restaurantNameLabel", "Restaurant Name")} value={draft.name}
                placeholder={restaurant.name} onChange={(e) => setField("name", e.target.value)} />
              <div className="st-prof__images">
                <div className="st-prof__image st-prof__image--logo">
                  <ImageAssetField
                    label={t("admin.restaurantLogo", "Restaurant Logo")}
                    value={draft.logoUrl}
                    onChange={(next) => { setField("logoUrl", next); markTouched("logoUrl"); }}
                    onAssetCreated={(ref) => createdAssetRefs.current.push(ref)}
                    restaurantSlug={slug}
                    maxEdge={MAX_LOGO_EDGE}
                    maxBytes={MAX_LOGO_BYTES}
                    idPrefix="logo"
                    errorCopy={LOGO_ERROR_COPY}
                    urlLabel={t("admin.logoUrl", "Restaurant Logo URL")}
                    previewAlt=""
                    actionsLayout="icons"
                    controlId={FIELD_IDS.logoUrl}
                    error={fieldError("logoUrl")}
                    hint={fieldWarning("logoUrl")}
                  />
                </div>
                <div className="st-prof__image st-prof__image--cover">
                  <ImageAssetField
                    label={t("admin.coverImage", "Cover Image")}
                    value={draft.coverImageUrl}
                    onChange={(next) => { setField("coverImageUrl", next); markTouched("coverImageUrl"); }}
                    onAssetCreated={(ref) => createdAssetRefs.current.push(ref)}
                    restaurantSlug={slug}
                    maxEdge={MAX_COVER_EDGE}
                    maxBytes={MAX_COVER_BYTES}
                    idPrefix="cover"
                    errorCopy={COVER_ERROR_COPY}
                    urlLabel={t("admin.coverImageUrl", "Cover Image URL")}
                    previewAlt=""
                    actionsLayout="icons"
                    controlId={FIELD_IDS.coverImageUrl}
                    error={fieldError("coverImageUrl")}
                    hint={fieldWarning("coverImageUrl")}
                  />
                </div>
              </div>
              {descriptionField}
            </section>

            <section className="st-prof__region" aria-labelledby="st-prof-contact">
              <h3 id="st-prof-contact" className="st-prof__title">{t("admin.profileContact", "Contact")}</h3>
              <ContactField
                id={FIELD_IDS.contactPhone}
                icon={Phone}
                label={t("admin.phone", "Phone")}
                value={draft.contactPhone}
                type="tel"
                inputMode="tel"
                autoComplete="tel"
                ltr
                error={fieldError("contactPhone")}
                warning={fieldWarning("contactPhone")}
                onChange={(e) => setField("contactPhone", e.target.value)}
                onBlur={() => markTouched("contactPhone")}
              />
              <ContactField
                id={FIELD_IDS.contactEmail}
                icon={Mail}
                label={t("admin.email", "Email")}
                value={draft.contactEmail}
                type="email"
                inputMode="email"
                autoComplete="email"
                spellCheck="false"
                ltr
                error={fieldError("contactEmail")}
                warning={fieldWarning("contactEmail")}
                onChange={(e) => setField("contactEmail", e.target.value)}
                onBlur={() => markTouched("contactEmail")}
              />
              <ContactField
                id="st-contact-address"
                icon={MapPin}
                label={t("admin.address", "Address")}
                value={draft.contactAddress}
                autoComplete="street-address"
                onChange={(e) => setField("contactAddress", e.target.value)}
              />
              {/* Phase 117.0 — the review link keeps its hint, its id and its
                  validation; it gains a restrained star and LTR isolation. */}
              <ContactField
                id={GOOGLE_REVIEW_FIELD_ID}
                icon={Star}
                label={t("admin.googleReviewUrl", "Google Review Link")}
                value={draft.googleReviewUrl}
                placeholder="https://g.page/…"
                inputMode="url"
                spellCheck="false"
                ltr
                error={googleReviewError ? t("admin.googleReviewInvalid", "Enter a valid Google review link.") : null}
                hint={t("admin.googleReviewHint", "Optional. Paste the direct review link from your Google Business Profile.")}
                onChange={(e) => setField("googleReviewUrl", e.target.value)}
              />
            </section>
          </div>
        </Card>
      </section>

      {/* ── Branding ─────────────────────────────────────────────────────── */}
      <section {...panel("branding")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("admin.groupBrandingHint", "How your restaurant looks to guests.")}</p>
          {/* Phase 107.0 §37–§39 — Branding and Theme were two cards in a
              paired row: a short identity strip stretched to match a card
              carrying appearance, two colours, two fonts, a preview and a
              reset. The equal-height rule then padded the short one out with
              dead space. One card now, reading as one workflow — identity,
              then a divider, then everything that styles it.

              §39 — the group heading says "Branding & Theme" and the card
              carries no heading of its own, so the page no longer prints
              "Branding" directly above "Branding". */}
          <div className="ad-settings__row">
        <Card className="ad-settings__section">
          {/* Live preview — PRO·ORDER always appears together with the
              restaurant's own branding, never replaced by it. */}
          <div className="ad-brand-preview" data-preview-appearance={draftAppearance} style={{ "--preview-primary": draft.primaryColor, "--preview-accent": draft.accentColor }}>
            <Logo variant="icon" size="sm" />
            <div className="ad-brand-preview__divider" />
            <div className="ad-brand-preview__restaurant">
              {/* Phase 112.2 — through the shared component, so an uploaded
                  logo previews here the way it will appear to guests. */}
              <RestaurantLogo src={draft.logoUrl} className="ad-brand-preview__logo" />
              {previewName && <span className="ad-brand-preview__name">{previewName}</span>}
            </div>
          </div>
          <p className="ad-settings__hint">
            {t("admin.brandLockupHint", "PRO·ORDER always appears alongside your restaurant's identity.")}
          </p>

          {/* §38 — one hairline between identity and the controls that style
              it. A divider, not a second card. */}
          <div className="st-divider" role="presentation" />

          <p className="ad-settings__hint" style={{ margin: "0 0 4px" }}>
            {t("admin.themeHint", "Applies to your customer menu and ordering screens only.")}
          </p>

          {/* Phase 94 §52 — a swatch AND a HEX field for each colour.
              The picker alone could never produce an invalid value, which is
              also why it could never be typed, pasted from a brand guide, or
              read aloud. The HEX input makes the value first-class — and
              introduces the invalid case §59 asks us to catch. */}
          {/* Phase 94.1 §20/§21 — a real radio group, not a switch: two named
              choices a screen reader can announce as "Appearance, Dark
              selected" (§77). Nothing here consults the clock, the device or
              prefers-color-scheme — the restaurant's saved choice is the only
              input. */}
          <fieldset className="field mm-field ap-fieldset">
            <legend className="field__label">{t("admin.appearance", "Appearance")}</legend>
            <div className="ap-choice">
              {[
                { value: APPEARANCE_DARK, label: t("admin.appearanceDark", "Dark") },
                { value: APPEARANCE_LIGHT, label: t("admin.appearanceLight", "Light") },
              ].map((opt) => (
                <div className="ap-choice__option" key={opt.value}>
                  <input
                    className="ap-choice__input"
                    type="radio"
                    name="appearance"
                    id={`st-appearance-${opt.value}`}
                    value={opt.value}
                    checked={draftAppearance === opt.value}
                    onChange={() => setField("appearance", opt.value)}
                  />
                  <label className="ap-choice__label" htmlFor={`st-appearance-${opt.value}`}>
                    <span className={`ap-choice__swatch ap-choice__swatch--${opt.value}`} aria-hidden="true" />
                    {opt.label}
                  </label>
                </div>
              ))}
            </div>
            <p className="ad-settings__hint">
              {t("admin.appearanceHint", "Applies to your guest and staff screens. It does not follow the time of day.")}
            </p>
          </fieldset>

          <div className="th-row">
            <ColorField
              field="primaryColor"
              label={t("admin.primaryColor", "Primary Color")}
              pickerLabel={t("admin.choosePrimaryColor", "Choose Primary Color")}
              text={hexText("primaryColor")}
              swatch={previewHex(hexText("primaryColor"))}
              error={hexErrors.primaryColor ? t("admin.invalidHex", "Enter a valid colour, e.g. #C8A96A.") : null}
              onText={(next) => setHexField("primaryColor", next)}
              onPick={(next) => setPickerField("primaryColor", next)}
            />
            <ColorField
              field="accentColor"
              label={t("admin.secondaryColor", "Secondary Color")}
              pickerLabel={t("admin.chooseSecondaryColor", "Choose Secondary Color")}
              text={hexText("accentColor")}
              swatch={previewHex(hexText("accentColor"))}
              error={hexErrors.accentColor ? t("admin.invalidHex", "Enter a valid colour, e.g. #C8A96A.") : null}
              onText={(next) => setHexField("accentColor", next)}
              onPick={(next) => setPickerField("accentColor", next)}
            />
          </div>

          <div className="th-row" style={{ marginTop: 12 }}>
            <label className="field mm-field">
              <span className="field__label">{t("admin.headingFont", "Heading Font")}</span>
              <select
                className="mm-select mm-select--full"
                value={draft.headingFont}
                onChange={(e) => setField("headingFont", e.target.value)}
              >
                {Object.entries(HEADING_FONTS).map(([key, font]) => (
                  <option key={key} value={key}>{t(font.labelKey, key)}</option>
                ))}
              </select>
            </label>
            <label className="field mm-field">
              <span className="field__label">{t("admin.bodyFont", "Body Font")}</span>
              <select
                className="mm-select mm-select--full"
                value={draft.bodyFont}
                onChange={(e) => setField("bodyFont", e.target.value)}
              >
                {Object.entries(BODY_FONTS).map(([key, font]) => (
                  <option key={key} value={key}>{t(font.labelKey, key)}</option>
                ))}
              </select>
            </label>
          </div>

          {/* Compact preview of the DRAFT values, produced by the same
              buildCustomerThemeVars() the customer screens run through. */}
          <span className="field__label" style={{ display: "block", margin: "14px 0 8px" }}>
            {t("admin.preview", "Preview")}
          </span>
          <div className="th-preview" style={themePreviewVars}>
            {/* A type specimen, not an identity: with no name it falls back to
                the neutral word "Preview" so the heading font and colour can
                still be judged. Never a fabricated restaurant name. */}
            <h4 className="th-preview__heading">{previewName || t("admin.preview", "Preview")}</h4>
            <p className="th-preview__body">
              {t("admin.themePreviewText", "Your guests see this typography and accent while ordering.")}
            </p>
            {/* ── Phase 116.0 §3/§6 — the other half of the decision ───────
                Every stack pairs a Latin face with an Arabic one, and until
                now the preview showed only the Latin half: an Admin could
                choose a font without ever seeing what their Arabic menu
                would look like in it. This line renders the SAME draft
                stack with dir="rtl", so the pairing is judged, not assumed.

                Shown in both interface languages on purpose. The menu is
                bilingual whichever language the Admin happens to be
                configuring in, so the Arabic specimen is never irrelevant. */}
            <p className="th-preview__body th-preview__body--ar" dir="rtl" lang="ar">
              {t("admin.themePreviewTextAr", "طعام طازج يُحضّر خصيصًا لك")}
            </p>
            <div className="th-preview__row">
              <span className="th-preview__swatch" />
              <span className="th-preview__btn">{t("customer.addToCart", "Add to cart")}</span>
              <span className="th-preview__chip">{t("customer.popular", "Popular")}</span>
            </div>
          </div>

          {/* §46 — quiet secondary, unchanged behaviour: it edits the theme
              fields on the DRAFT only, and Save is still what applies it. */}
          <div className="th-actions">
            <Button variant="outline" size="sm" onClick={handleResetTheme} disabled={themeIsDefault}>
              {t("admin.resetToDefault", "Reset to Default")}
            </Button>
            <p className="th-note">
              {t("admin.themeResetNote", "Restores theme colors and fonts only. Save to apply.")}
            </p>
          </div>
        </Card>
          </div>
      </section>

      {/* ── Operations ───────────────────────────────────────────────────── */}
      <section {...panel("operations")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("admin.groupOperationsHint", "When and how the restaurant takes orders.")}</p>
          <div className="ad-settings__row">
        <Card className="ad-settings__section">
          <h3 className="mm-section-title">{t("admin.workingHours", "Working Hours")}</h3>
          {/* Phase 79 §31 — these fields had no effect on anything until that
              phase, so the section said nothing about what they were for. Now
              that Accepting Orders' Auto mode consumes them, the one sentence
              a manager needs is which control reads them and where it lives. */}
          <p className="ad-settings__hint" style={{ margin: "0 0 14px" }}>
            {t(
              "accepting.workingHoursHint",
              "Used by Accepting Orders on the Overview page when its mode is set to Auto. Each day is independent: a closing time earlier than the opening time keeps that day open past midnight, and setting both to the same time means open 24 hours."
            )}
          </p>

          {/* Phase 79.1 — seven independent rows, one per weekday.
              Deliberately a plain vertical list rather than a table or a
              timeline: a manager scans down the days looking for the one they
              need to change, and every extra structure between them is
              something to read past. Each row is self-contained, so nothing
              here can make one day's hours depend on another's. */}
          <div className="wh-list">
            {WEEKDAY_KEYS.map((key) => {
              const day = draft.workingHours[key] || {};
              const label = t(DAY_LABEL_KEY[key], DAY_LABEL_FALLBACK[key]);
              const closed = !!day.isClosed;
              return (
                <div key={key} className={`wh-row ${closed ? "wh-row--closed" : ""}`}>
                  <span className="wh-row__day">{label}</span>

                  {/* The state is written out, never carried by colour alone
                      (§31). aria-pressed exposes it to assistive tech, and the
                      accessible name names the day so a screen reader user
                      knows which row they are on. */}
                  <button
                    type="button"
                    className={`wh-toggle ${closed ? "wh-toggle--closed" : "wh-toggle--open"}`}
                    onClick={() => toggleDayClosed(key)}
                    aria-pressed={!closed}
                    aria-label={`${label} — ${closed ? t("accepting.dayClosed", "Closed") : t("accepting.dayOpen", "Open")}`}
                  >
                    {closed ? t("accepting.dayClosed", "Closed") : t("accepting.dayOpen", "Open")}
                  </button>

                  <div className="wh-row__times">
                    <input
                      type="time"
                      className="wh-time"
                      value={day.openTime || ""}
                      disabled={closed}
                      onChange={(e) => setDayField(key, "openTime", e.target.value)}
                      aria-label={`${label} — ${t("admin.openingTime", "Opening Time")}`}
                    />
                    <span className="wh-row__dash" aria-hidden="true">–</span>
                    <input
                      type="time"
                      className="wh-time"
                      value={day.closeTime || ""}
                      disabled={closed}
                      onChange={(e) => setDayField(key, "closeTime", e.target.value)}
                      aria-label={`${label} — ${t("admin.closingTime", "Closing Time")}`}
                    />
                  </div>
                </div>
              );
            })}
          </div>

          <div className="wh-actions">
            <Button variant="outline" size="sm" onClick={copyMondayToOpenDays}>
              {t("accepting.copyMondayToAll", "Copy Monday to all open days")}
            </Button>
          </div>
        </Card>
          </div>
          <div className="ad-settings__row">
        <Card className="ad-settings__section">
          <h3 className="mm-section-title">{t("admin.business", "Business Settings")}</h3>
          {/* Phase 107.0 §25 — three short values that were stacked down a
              full-width card, so the card was 300px tall to hold about 60px of
              content. Service Charge, Currency and Time Zone sit on one row on
              desktop and stack on a phone. Nothing about any of the three
              values, their validation or their storage changes. */}
          <div className="st-grid-3">
          <Input label={t("admin.serviceChargeLabel", "Service Charge %")} type="number" min="0" step="0.1"
            value={draft.serviceChargePercent ?? ""} placeholder={String(restaurant.serviceChargePercent)}
            onChange={(e) => setField("serviceChargePercent", e.target.value === "" ? null : Number(e.target.value))} />
          {/* Phase 82.1 — Currency is shown, not edited.

              This was a free-text input for many phases, and nothing ever read
              what it stored: every price in Customer, Kitchen and Admin comes
              from fmtPrice(), which formats JOD. A manager could type "USD",
              save successfully, and change nothing anywhere — the exact
              "saves but does nothing" class of defect Phase 82 called a P0
              blocker.

              Rendered as a plain read-only value rather than a disabled input
              (§23): a greyed-out field still reads as "editable, just not
              right now", which would be a second small lie. The field itself
              stays in the settings record — it is the seam multi-currency
              grows from — and normalizeCurrency() in settingsData resolves
              whatever is stored, including a legacy "USD", to JOD. */}
          <div className="ad-settings__readonly">
            <span className="ad-settings__readonly-label">{t("admin.currency", "Currency")}</span>
            <span className="ad-settings__readonly-value">{SUPPORTED_CURRENCY}</span>
            <span className="ad-settings__readonly-note">
              {t("admin.currencyFixedHint", "JOD only in this version.")}
            </span>
          </div>
          {/* §28 — still the restaurant's own timezone field, still editable,
              still resolved through the existing fallback. Only its column
              changed. */}
          <Input label={t("admin.timeZone", "Time Zone")} value={draft.timeZone}
            onChange={(e) => setField("timeZone", e.target.value)} />
          </div>
        </Card>
          </div>
      </section>

      {/* ── Customer Experience ──────────────────────────────────────────── */}
      <section {...panel("experience")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("admin.groupExperienceHint", "What guests can choose when they order.")}</p>
          <div className="ad-settings__row ad-settings__row--pair">
        <Card className="ad-settings__section">
          <h3 className="mm-section-title">{t("admin.languages", "Languages")}</h3>
          {/* ── Phase 118.0 §31 — one compact setting, no receipt page ────
              Printed bills and payment receipts follow the restaurant's
              choice rather than whichever language the cashier happens to
              be working in: a till set to English in Amman still hands out
              Arabic receipts. Sits with Languages because that is what it
              is — no Receipt Settings section, no paper size, no margins. */}
          <label className="field mm-field" style={{ marginBottom: 14 }}>
            <span className="field__label">{t("admin.receiptLanguage", "Receipt Language")}</span>
            <select
              className="mm-select mm-select--full"
              value={resolveReceiptLanguage(draft.receiptLanguage)}
              onChange={(e) => setField("receiptLanguage", e.target.value)}
            >
              {RECEIPT_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {code === "ar"
                    ? t("admin.receiptLanguageAr", "Arabic")
                    : code === "en"
                      ? t("admin.receiptLanguageEn", "English")
                      : t("admin.receiptLanguageBoth", "Bilingual")}
                </option>
              ))}
            </select>
            <span className="field__hint">
              {t("admin.receiptLanguageHint", "Used for printed bills and payment receipts.")}
            </span>
          </label>

          <label className="field mm-field" style={{ marginBottom: 14 }}>
            <span className="field__label">{t("admin.defaultLanguage", "Default Language")}</span>
            {/* Phase 82.1 — the list offers exactly the languages this
                restaurant has enabled, so a default it cannot honour is not
                selectable in the first place (§12). The displayed value is the
                COERCED one, which matters when the admin unticks the language
                that was the default: the control immediately shows what Save
                would actually store instead of continuing to display a choice
                that no longer exists.

                draft.defaultLanguage itself is left alone, so re-ticking that
                language restores their original default rather than silently
                keeping the fallback. Save-side coercion in settingsData
                remains the last word regardless of what this control does. */}
            <select
              className="mm-select mm-select--full"
              value={effectiveDefaultLanguage}
              id={LANGUAGES_FIELD_ID}
              onChange={(e) => setField("defaultLanguage", e.target.value)}
            >
              {draftEnabledLanguages.map((code) => (
                <option key={code} value={code}>
                  {code === "ar" ? t("common.arabic", "Arabic") : t("common.english", "English")}
                </option>
              ))}
            </select>
          </label>
          <p className="ad-settings__hint">{t("admin.defaultLanguageHint", "Used only for first-time visitors — returning visitors keep their own saved language.")}</p>
          <div className="mm-toggles">
            <label className="mm-toggle-row">
              <input type="checkbox" checked={draft.languagesEnabled.en} onChange={(e) => setNested("languagesEnabled", "en", e.target.checked)} />
              <span>{t("admin.enableEnglish", "Enable English")}</span>
            </label>
            <label className="mm-toggle-row">
              <input type="checkbox" checked={draft.languagesEnabled.ar} onChange={(e) => setNested("languagesEnabled", "ar", e.target.checked)} />
              <span>{t("admin.enableArabic", "Enable Arabic")}</span>
            </label>
          </div>
        </Card>
        <Card className="ad-settings__section">
          <h3 className="mm-section-title">{t("admin.paymentMethodsSection", "Payment Methods")}</h3>
          {/* §15 — the inline flex overrides are gone; .ad-settings__section
              .mm-toggles is already a column, and the page-scoped rule now
              renders these as plain setting rows rather than a filled box. */}
          <div className="mm-toggles">
            <label className="mm-toggle-row">
              <input type="checkbox" checked={draft.paymentMethodsEnabled.cash_at_table} onChange={(e) => setNested("paymentMethodsEnabled", "cash_at_table", e.target.checked)} />
              <span>{t("payment.cashAtTable", "Cash at the table")}</span>
            </label>
            <label className="mm-toggle-row">
              <input type="checkbox" checked={draft.paymentMethodsEnabled.card_at_table} onChange={(e) => setNested("paymentMethodsEnabled", "card_at_table", e.target.checked)} />
              <span>{t("payment.cardAtTable", "Card / Visa at the table")}</span>
            </label>
            <label className="mm-toggle-row">
              <input type="checkbox" checked={draft.paymentMethodsEnabled.online_payment} onChange={(e) => setNested("paymentMethodsEnabled", "online_payment", e.target.checked)} />
              <span>{t("payment.onlinePayment", "Online payment")}</span>
            </label>
          </div>
          <p className="ad-settings__hint">{t("admin.onlinePaymentStillDisabledHint", "Online Payment remains functionally disabled — this only controls whether it's shown as an upcoming option.")}</p>
        </Card>
          </div>
      </section>

      {/* ── Customer Assistance (Phase 123.0) ────────────────────────────────
          Immediate CRUD with its own label, deliberately outside the draft:
          Save and Discard never touch it. */}
      <section {...panel("assistance")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("assist.groupHint", "What guests can ask you for, and what they can simply be told.")}</p>
          <div className="ad-settings__row">
            <AssistanceServicesCard
              restaurantSlug={restaurant.slug}
              services={assistanceServices}
              onToast={(message) => {
                setToastMessage(message);
                setToastVisible(true);
              }}
            />
          </div>
      </section>

      {/* ── Alerts ───────────────────────────────────────────────────────── */}
      <section {...panel("alerts")}>
        <p className="ad-settings__group-hint st-panel__hint">{t("admin.groupAlertsHint", "Sounds that tell your team something needs attention.")}</p>
          <div className="ad-settings__row ad-settings__row--pair">
        {/* ── Kitchen Alerts (Phase 27) ────────────────────────────────────
            Writes to its own storage key, but commits through THIS page's
            Save along with everything else (Phase 96.2). The comment that
            used to sit here still said it was not wired to Save; that stopped
            being true two phases ago and is corrected rather than carried
            forward. */}
        <KitchenAlertsCard
          value={alertDraft}
          conflict={soundConflict}
          onChange={(patch, touchedPurposeId) => {
            setAlertDraft((prev) => ({ ...prev, ...patch }));
            if (touchedPurposeId) setLastSoundPurpose(touchedPurposeId);
          }}
        />
        {/* ── Staff Call Alerts (Phase 59) ─────────────────────────────────
            Sits beside Kitchen Alerts because they are the same kind of
            control. Front-of-house and kitchen are tuned separately on
            purpose — different rooms, different noise.

            Phase 96.2 — both cards now commit through this page's Save, so
            the inconsistency Phase 96.1 introduced (and flagged here) is
            closed. They still write to separate storage keys. */}
        <StaffCallAlertsCard
          value={staffAlertDraft}
          conflict={soundConflict}
          onChange={(patch, touchedPurposeId) => {
            setStaffAlertDraft((prev) => ({ ...prev, ...patch }));
            if (touchedPurposeId) setLastSoundPurpose(touchedPurposeId);
          }}
        />
          </div>
      </section>

      {/* Phase 107.0 / 130.0 — the compact sticky bar, shared by every
          section. Save is enabled only when there is something to write, the
          status says what really happened, and Discard appears only when
          there is something to discard. */}
      <div className="ad-settings__save-bar anim-rise">
        {error && <p className="ad-settings__save-msg" role="alert">{error}</p>}
        <span className={`ad-settings__dirty${statusTone}`} role="status">
          <span className="ad-settings__dirty-dot" aria-hidden="true" />
          {statusText}
        </span>
        <div className="ad-settings__save-actions">
          {isDirty && !isSaving && (
            <Button variant="ghost" icon={Undo2} onClick={() => setDiscardMode("explicit")}>
              {t("admin.discardChanges", "Discard Changes")}
            </Button>
          )}
          <Button icon={Save} disabled={isSaving || !isDirty} onClick={handleSaveAll}>
            {isSaving ? t("common.saving", "Saving…") : t("admin.saveSettings", "Save Settings")}
          </Button>
        </div>
      </div>

      {/* Phase 79.2 — the SAME dialog the Product editor raises. Phase 130.0
          reuses it for the explicit Discard button, with a message that
          fits staying on the page. */}
      {discardMode && (
        <Modal
          open
          onClose={() => resolveDiscard(false)}
          title={t("admin.discardChangesTitle", "Discard changes?")}
          footer={
            <>
              <Button variant="ghost" onClick={() => resolveDiscard(false)}>
                {t("admin.keepEditing", "Keep Editing")}
              </Button>
              <Button variant="danger" onClick={() => resolveDiscard(true)}>
                {t("admin.discardChanges", "Discard Changes")}
              </Button>
            </>
          }
        >
          <p className="ad-cancel-modal__msg">
            {discardMode === "explicit"
              ? t("admin.discardSettingsMsg", "Discard all unsaved changes and restore the saved settings?")
              : t("admin.discardChangesMsg", "You have unsaved changes. If you leave now, your changes will be lost.")}
          </p>
        </Modal>
      )}

      <Toast visible={toastVisible} message={toastMessage} onDone={() => setToastVisible(false)} />
    </AdminLayout>
  );
}
