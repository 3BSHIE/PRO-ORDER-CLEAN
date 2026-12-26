import { useState, useEffect, useLayoutEffect, useRef, useCallback } from "react";
import {
  Settings as SettingsIcon, Save, Undo2, Store, Palette, Clock3, Smile, HandHelping, Bell,
  Phone, Mail, MapPin, MonitorSmartphone, RotateCcw,
} from "lucide-react";
import Card    from "../../components/ui/Card.jsx";
import Button  from "../../components/ui/Button.jsx";
import Input   from "../../components/ui/Input.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import GoogleGlyph from "../../components/brand/GoogleGlyph.jsx";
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
import { resolveAppearance } from "../../lib/theme.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { prefersReducedMotion } from "../../lib/motion.js";
import { resolveEnabledLanguages, coerceDefaultLanguage } from "../../i18n/language.js";
import { SUPPORTED_CURRENCY } from "../../lib/format.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { MAX_LOGO_EDGE, MAX_LOGO_BYTES } from "../../lib/restaurantLogoAssets.js";
import ImageAssetField from "../../components/admin/ImageAssetField.jsx";
import { ensureFontsLoaded } from "../../lib/fontLoader.js";
import { RECEIPT_LANGUAGES, resolveReceiptLanguage } from "../../lib/receiptModel.js";
import {
  defaultThemeFields,
  isDefaultTheme,
  HEADING_FONTS,
  BODY_FONTS,
  fontFamiliesForSettings,
} from "../../lib/theme.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";
import ColorPickerField from "./settings/ColorPickerField.jsx";
import FontPickerField from "./settings/FontPickerField.jsx";
import AppearanceSwitch from "./settings/AppearanceSwitch.jsx";
import PreviewFrame from "./settings/PreviewFrame.jsx";
import BrandPreview from "./settings/BrandPreview.jsx";
import PreviewExperienceWorkspace from "./settings/PreviewExperienceWorkspace.jsx";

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

/* Phase 117.0 — so a blocked Save can put the cursor on the thing that
   blocked it, exactly as the colour and sound gates already do. */
const GOOGLE_REVIEW_FIELD_ID = "st-google-review-url";
const LANGUAGES_FIELD_ID = "st-default-language";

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

/* Phase 130.0a — where height is scarce the sticky block keeps only the
   section navigation on screen (the title scrolls away under the top bar):
   on a phone, and wherever the pinned chrome — Admin top bar + this block +
   the save bar — would take more than this share of the window's height (a
   short laptop window, a phone held sideways). Compact mode never changes
   the block's size, only its offset, so the decision cannot feed back on
   itself. Phase 130.0b — measured against all pinned chrome now that the
   block is always two rows. */
const COMPACT_HEAD_QUERY = "(max-width: 600px)";
const COMPACT_CHROME_SHARE = 0.32;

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
  const { t, language } = useLanguage();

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

  /* ── Phase 130.1 — RGB/HSL entry that does not parse yet ──────────────
     The picker's numeric fields can hold "12, , 300" on the way to a real
     colour. Like half-typed HEX, that is the owner's text, so it is kept
     here (it survives closing the picker), marks Branding unsaved, and
     blocks Save; the draft keeps the last valid colour meanwhile. */
  const [colorEntry, setColorEntry] = useState({ primaryColor: null, accentColor: null });
  const setEntry = (field, entry) => setColorEntry((prev) => (prev[field] === entry ? prev : { ...prev, [field]: entry }));
  /* Which colour picker is open (null | field), and a token that asks it to
     focus its invalid entry — set by a blocked Save. */
  const [pickerOpen, setPickerOpen] = useState(null);
  const [pickerFocusToken, setPickerFocusToken] = useState(0);
  /* Phase 130.1c — one undo-history generation per colour. Bumping a
     field's number gives its picker a fresh, empty history (colorHistory
     documents the policy): a Save that committed settings, Discard, Reset,
     and a clean refresh that adopted a DIFFERENT committed colour. A save
     that did not commit settings leaves them alone, so pending edits keep
     their undo. */
  const [colorEpoch, setColorEpoch] = useState({ primaryColor: 0, accentColor: 0 });
  const newColorBaseline = (fields = ["primaryColor", "accentColor"]) =>
    setColorEpoch((prev) => {
      const next = { ...prev };
      for (const f of fields) next[f] = (prev[f] || 0) + 1;
      return next;
    });
  const [previewOpen, setPreviewOpen] = useState(false);
  const previewButtonRef = useRef(null);
  /* Focus goes back to the header control AFTER the workspace has unmounted
     (an effect runs post-commit), so the dialog can never pull it back in
     and drop it on <body> as it leaves. */
  const previewWasOpen = useRef(false);
  useEffect(() => {
    if (previewOpen) { previewWasOpen.current = true; return; }
    if (!previewWasOpen.current) return;
    previewWasOpen.current = false;
    previewButtonRef.current?.focus({ preventScroll: true });
  }, [previewOpen]);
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

  /* Phase 130.1 — only the pairing being edited, at its full weights. The
     font pickers request the faces of the rows the owner actually scrolls
     to, one sample weight at a time; nothing loads the whole catalogue. */
  const pairingFamilies = fontFamiliesForSettings(draft);
  useEffect(() => { ensureFontsLoaded(pairingFamilies); }, [pairingFamilies.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── What would Save write? ─────────────────────────────────────────────
     Derived, never stored, from the drafts against the session baseline.
     Empty patches mean nothing to write — and nothing will be written. */
  const finalized = finalizeDraft(draft, hexDraft);
  const settingsChanges = settingsPatch(finalized, committed.settings);
  const kitchenChanges = alertPatch(alertDraft, committed.kitchen, KITCHEN_ALERT_FIELDS);
  const staffChanges = alertPatch(staffAlertDraft, committed.staffCall, STAFF_ALERT_FIELDS);
  /* A half-typed, unparseable colour is unsaved work too: it is not in the
     patch (it cannot be), but leaving would lose it. */
  const entryPending = Boolean(colorEntry.primaryColor || colorEntry.accentColor);
  const hexPending = hexErrors.primaryColor || hexErrors.accentColor || entryPending;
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
    /* An unparsed RGB/HSL entry blocks Save through the same invalid_hex
       rule as unparsed HEX text — one model, one message, one focus. */
    hexText: {
      primaryColor: colorEntry.primaryColor ? "\u0000" : hexDraft.primaryColor,
      accentColor: colorEntry.accentColor ? "\u0000" : hexDraft.accentColor,
    },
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
    warningFor(field) ? t("admin.legacyValueWarning", "Saved value looks invalid. Please correct it.") : null;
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
  const committedColorsRef = useRef(null);
  committedColorsRef.current = committed.settings;
  useEffect(() => {
    function refresh(event) {
      if (event?.detail?.restaurantSlug && event.detail.restaurantSlug !== slug) return;
      if (!quietRef.current || savingRef.current) return;
      const fresh = loadCommitted(slug);
      /* A colour that changed elsewhere is a new baseline for its undo. A
         plain focus that re-reads the same values keeps the history. */
      const was = committedColorsRef.current || {};
      const moved = ["primaryColor", "accentColor"].filter(
        (f) => String(fresh.settings?.[f] ?? "").toLowerCase() !== String(was[f] ?? "").toLowerCase()
      );
      if (moved.length) newColorBaseline(moved);
      /* Quiet means any colour text still held equals the OLD baseline (an
         undo back to it leaves the text behind); left in place it would be
         what Save writes, silently reverting the adopted colour. */
      setHexDraft({ primaryColor: null, accentColor: null });
      setColorEntry({ primaryColor: null, accentColor: null });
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

  /* ── Phase 130.0a — one continuous page, sticky header, jump navigation ─
     Every section is rendered in the normal document flow; the navigation
     only scrolls the window (the Admin shell's real scroll root) and follows
     where the reader is. Nothing here writes, validates or touches a draft.

     The title + navigation block is ONE sticky element under the Admin top
     bar. Where height is scarce (a short window, a phone) it sticks with a
     negative offset equal to the title's height, so only the navigation
     stays on screen — the same element, no second header, no layout change
     while scrolling. Offsets are measured, never hard-coded. */
  const headRef = useRef(null);
  const navRef = useRef(null);
  const stripRef = useRef(null);
  const [stick, setStick] = useState({ top: 0, collapse: 0, height: 0 });
  const stickRef = useRef(stick);
  stickRef.current = stick;
  const [stuck, setStuck] = useState(false);

  useLayoutEffect(() => {
    const head = headRef.current;
    if (!head) return undefined;
    const bar = document.querySelector(".topbar");
    const compact = window.matchMedia(COMPACT_HEAD_QUERY);
    const measure = () => {
      const top = bar ? Math.round(bar.getBoundingClientRect().height) : 0;
      const nav = navRef.current;
      const height = head.offsetHeight;
      const saveBar = document.querySelector(".ad-settings__save-bar");
      const chrome = top + height + (saveBar ? saveBar.offsetHeight : 0);
      const isCompact = compact.matches || chrome > window.innerHeight * COMPACT_CHROME_SHARE;
      const collapse = isCompact && nav ? nav.offsetTop : 0;
      setStick((prev) =>
        prev.top === top && prev.collapse === collapse && prev.height === height
          ? prev
          : { top, collapse, height });
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(head);
    if (bar) ro?.observe(bar);
    compact.addEventListener?.("change", measure);
    window.addEventListener("resize", measure);
    return () => {
      ro?.disconnect();
      compact.removeEventListener?.("change", measure);
      window.removeEventListener("resize", measure);
    };
  }, []);

  /* Stuck or not (compact mode only): the title is hidden once the block
     has fully settled at its raised offset, i.e. while the title sits under
     the translucent top bar. Visibility only — no size change, so it can
     never feed back into the scroll position. Read from the element's own
     position by the scroll handler below. */
  function updateStuck() {
    const head = headRef.current;
    const { top, collapse } = stickRef.current;
    const next = !!head && collapse > 0 && window.scrollY > 0 &&
      head.getBoundingClientRect().top <= top - collapse + 0.5;
    setStuck((prev) => (prev === next ? prev : next));
  }

  /* Where the visible sticky header ends, and where the sticky save bar
     begins — the band in which a section heading or a field is clear. */
  const headerBottom = () => {
    const { top, collapse, height } = stickRef.current;
    return top - collapse + height;
  };
  const footerTop = () => {
    const bar = document.querySelector(".ad-settings__save-bar");
    return window.innerHeight - (bar ? bar.getBoundingClientRect().height : 0);
  };

  /* Phase 130.0b — where an image field's URL popover may open: this page's
     content column (the sticky block spans exactly that width), between the
     visible sticky header and the save bar. Never over the Admin sidebar. */
  const popoverBounds = useCallback(() => {
    const head = headRef.current;
    if (!head) return null;
    const r = head.getBoundingClientRect();
    const bar = document.querySelector(".ad-settings__save-bar");
    const bottom = bar ? bar.getBoundingClientRect().top : window.innerHeight;
    return { left: r.left, right: r.right, top: Math.max(r.bottom, 0), bottom };
  }, []);

  /* Keyboard focus moving down the form must never land under the sticky
     header or the save bar: the browser honours the scroll port's
     scroll-padding when it brings a focused control into view. Set only
     while this page is mounted, and restored exactly. */
  useEffect(() => {
    const root = document.documentElement;
    const prevTop = root.style.scrollPaddingTop;
    const prevBottom = root.style.scrollPaddingBottom;
    return () => {
      root.style.scrollPaddingTop = prevTop;
      root.style.scrollPaddingBottom = prevBottom;
    };
  }, []);
  useEffect(() => {
    const root = document.documentElement;
    root.style.scrollPaddingTop = `${Math.max(0, headerBottom()) + 12}px`;
    root.style.scrollPaddingBottom = `${Math.max(0, window.innerHeight - footerTop()) + 12}px`;
  });

  /* Which section is the reader in? The last one whose heading has crossed
     a line just under the sticky header. Near the end of the page that
     line slides down toward the save bar, so a short final section (or two)
     still becomes current instead of being unreachable by scrolling. */
  function pickSection() {
    const els = SETTINGS_SECTIONS
      .map((s) => document.getElementById(`st-section-${s.id}`))
      .filter(Boolean);
    if (!els.length) return SETTINGS_SECTIONS[0].id;
    const base = headerBottom() + 24;
    const floor = footerTop() - 24;
    const maxScroll = document.documentElement.scrollHeight - window.innerHeight;
    const remaining = maxScroll - window.scrollY;
    const ramp = Math.min(window.innerHeight * 0.6, 480);
    let line = base;
    if (maxScroll > 0 && remaining < ramp) {
      line = base + Math.max(0, floor - base) * (1 - Math.max(0, remaining) / ramp);
    }
    let current = els[0];
    for (const el of els) if (el.getBoundingClientRect().top <= line) current = el;
    return current.dataset.section;
  }

  /* A jump pins the chosen section until its scroll has settled, then until
     the reader scrolls again. A wheel, touch, key or scrollbar press during
     the movement releases it at once, so manual scrolling always wins. */
  const spyLock = useRef(null); // { id, target, settledY: number | null }
  const settleFrame = useRef(0);
  const spySchedule = useRef(() => {});
  useEffect(() => {
    let frame = 0;
    const compute = () => {
      frame = 0;
      updateStuck();
      const lock = spyLock.current;
      if (lock) {
        if (lock.settledY === null) return;
        if (Math.abs(window.scrollY - lock.settledY) <= 2) return;
        spyLock.current = null;
      }
      const next = pickSection();
      setActiveSection((prev) => (prev === next ? prev : next));
    };
    const schedule = () => { if (!frame) frame = requestAnimationFrame(compute); };
    spySchedule.current = schedule;
    const interrupt = () => {
      if (spyLock.current && spyLock.current.settledY === null) {
        spyLock.current = null;
        cancelAnimationFrame(settleFrame.current);
        schedule();
      }
    };
    window.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    for (const name of ["wheel", "touchstart", "mousedown"]) {
      window.addEventListener(name, interrupt, { passive: true });
    }
    window.addEventListener("keydown", interrupt);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      cancelAnimationFrame(settleFrame.current);
      window.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      for (const name of ["wheel", "touchstart", "mousedown"]) {
        window.removeEventListener(name, interrupt);
      }
      window.removeEventListener("keydown", interrupt);
    };
  }, []);

  function settleLock(lock) {
    cancelAnimationFrame(settleFrame.current);
    const deadline = Date.now() + 2600;
    let lastY = Number.NaN;
    let still = 0;
    const tick = () => {
      if (spyLock.current !== lock) return;
      const y = Math.round(window.scrollY);
      still = y === lastY ? still + 1 : 0;
      lastY = y;
      if (still >= 3 || Date.now() > deadline) {
        /* Arrived where the jump was going? Then keep the chosen section.
           Moved somewhere else on the way (any other scroll won)? Then
           follow the real position instead. */
        if (Math.abs(window.scrollY - lock.target) <= 4) {
          lock.settledY = window.scrollY;
        } else {
          spyLock.current = null;
          spySchedule.current();
        }
        return;
      }
      settleFrame.current = requestAnimationFrame(tick);
    };
    settleFrame.current = requestAnimationFrame(tick);
  }

  function scrollWindowTo(y, smooth) {
    const max = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const top = Math.min(max, Math.max(0, Math.round(y)));
    try {
      window.scrollTo({ top, behavior: smooth && !prefersReducedMotion() ? "smooth" : "auto" });
    } catch {
      window.scrollTo(0, top);
    }
    return top;
  }

  /* An in-page jump: no hash, no history entry, no route, no guard. Focus
     moves to the section's heading (without a second scroll) so keyboard
     and screen-reader users continue from where they landed. */
  function jumpToSection(id) {
    const el = document.getElementById(`st-section-${id}`);
    if (!el) return;
    setActiveSection(id);
    const target = scrollWindowTo(window.scrollY + el.getBoundingClientRect().top - headerBottom() - 12, true);
    const lock = { id, target, settledY: null };
    spyLock.current = lock;
    settleLock(lock);
    document.getElementById(`st-section-${id}-title`)?.focus({ preventScroll: true });
  }

  /* A blocking field anywhere on the page: brought clear of the sticky
     header and the save bar, focused, and its section made current. */
  function revealField(el, section) {
    const r = el.getBoundingClientRect();
    const top = headerBottom() + 16;
    const bottom = footerTop() - 16;
    if (r.top < top || r.bottom > bottom) {
      const room = Math.max(0, bottom - top - r.height);
      scrollWindowTo(window.scrollY + r.top - top - room / 3, false);
    }
    el.focus({ preventScroll: true });
    if (section) {
      setActiveSection(section);
      spyLock.current = { id: section, target: window.scrollY, settledY: window.scrollY };
    }
  }

  /* ── Focus after the error has rendered ────────────────────────────────
     The field's message may change the layout, so it is revealed after
     that render rather than from the click handler. */
  useEffect(() => {
    if (!pendingFocus) return;
    const el = document.getElementById(pendingFocus.id);
    if (el && el.getClientRects().length > 0) revealField(el, pendingFocus.section);
    /* Phase 130.1 — an invalid RGB/HSL entry lives inside the colour picker:
       reveal its swatch first (above), then open the picker on that entry. */
    if (pendingFocus.openPicker) {
      setPickerOpen(pendingFocus.openPicker);
      setPickerFocusToken(Date.now());
    }
    setPendingFocus(null);
  }, [pendingFocus]);

  function focusField(section, id, openPicker = null) {
    setPendingFocus({ id, section, at: Date.now(), openPicker });
  }

  /* Keep the current destination in view inside the navigation strip when
     it scrolls sideways — adjusted on the strip itself, never the page. */
  useEffect(() => {
    const strip = stripRef.current;
    const link = strip?.querySelector('[aria-current="location"]');
    if (!strip || !link || strip.scrollWidth <= strip.clientWidth) return;
    const s = strip.getBoundingClientRect();
    const r = link.getBoundingClientRect();
    const pad = 16;
    if (r.left < s.left + pad) strip.scrollLeft -= s.left + pad - r.left;
    else if (r.right > s.right - pad) strip.scrollLeft += r.right - (s.right - pad);
  }, [activeSection, stick]);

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
    setColorEntry({ primaryColor: null, accentColor: null });
    setPickerOpen(null);
    newColorBaseline();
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
      if (blocking.code === "invalid_hex") {
        /* Phase 130.1a — every colour entry (HEX, RGB, HSL) lives inside the
           picker now: reveal the swatch clear of the sticky bars, then reopen
           its picker on the exact field that is wrong. */
        focusField(blocking.section, blocking.focusId, blocking.field);
      } else {
        focusField(blocking.section, blocking.focusId);
      }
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
      setColorEntry({ primaryColor: null, accentColor: null });
      newColorBaseline();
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
    /* Phase 130.1 — unparsed RGB/HSL entry goes with it, so Reset is the
       way out of an invalid colour too. Appearance is not a theme field and
       is left exactly as it is. */
    setColorEntry({ primaryColor: null, accentColor: null });
    setPickerOpen(null);
    /* A deliberate new draft boundary: pre-reset colours are not undoable. */
    newColorBaseline();
    setError(null);
  }

  /* The guest menu preview shows what guests would see: the finalized draft
     (valid typed HEX normalised), and the same name rule the menu uses. */
  const guestName = restaurantDisplayName(finalized, restaurant.name);
  const themeIsDefault = isDefaultTheme(draft);
  /* Reset also clears unparsed colour input, so it is offered whenever there
     is any — even when the stored values already match the defaults. */
  const resetDisabled = themeIsDefault && !hexPending;
  const fontOptions = (registry) => Object.entries(registry).map(([key, font]) => ({ key, ...font }));
  const arabicSample = t("admin.themePreviewTextAr", "طعام طازج يُحضّر خصيصًا لك");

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

  /* Phase 130.0a — every section is in the page at once: a labelled
     region with a real heading the navigation can land on. */
  const sectionProps = (id) => ({
    id: `st-section-${id}`,
    "data-section": id,
    "aria-labelledby": `st-section-${id}-title`,
    className: "ad-settings__group st-section",
  });
  const sectionHead = (id, hintKey, hintFallback) => {
    const section = SETTINGS_SECTIONS.find((s) => s.id === id);
    return (
      <header className="ad-settings__group-head st-section__head">
        <h2 id={`st-section-${id}-title`} className="ad-settings__group-title st-section__title" tabIndex={-1}>
          {t(section.labelKey, section.fallback)}
        </h2>
        <p className="ad-settings__group-hint">{t(hintKey, hintFallback)}</p>
      </header>
    );
  };

  /* An unchanged-but-invalid saved image value: an amber note under the
     preview, never blocking, never hidden to make the columns line up. */
  const warnHint = (text) => (text ? <span className="st-hint--warn">{text}</span> : null);

  const descriptionField = (
    <label className="field mm-field st-prof__desc">
      <span className="field__label">{t("admin.restaurantDescription", "Restaurant Description")}</span>
      <textarea className="mm-textarea" value={draft.description} onChange={(e) => setField("description", e.target.value)} rows={2} />
    </label>
  );

  return (
    <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="settings" onNavigate={onNavigate}>
      {/* ── Phase 130.0a — the sticky header: title, context line and the
          six-destination section navigation, as ONE block under the Admin
          top bar. Phase 130.0b — always two rows: the title row, then the
          navigation in its own full-width row starting at the content
          column's edge, so it never moves sideways when the title is tucked
          away. The title row's trailing space is intentionally empty. The
          links are ordinary in-page links with real targets; activating one
          scrolls, it never routes, writes or prompts. */}
      <div
        ref={headRef}
        className={`st-sticky${stick.collapse ? " st-sticky--compact" : ""}${stuck ? " st-sticky--stuck" : ""}`}
        style={{ top: `${stick.top - stick.collapse}px` }}
      >
        <header className="ad-header anim-rise st-head">
          <div className="st-head__row">
            <div className="st-head__text">
              <h1 className="ad-header__title st-head__title">{t("admin.restaurantSettings", "Restaurant Settings")}</h1>
              <p className="ad-header__subtitle st-head__sub">{t("admin.settingsSubtitle", "Customize your restaurant's identity, business details, and customer options.")}</p>
            </div>
          </div>
          {/* Phase 130.1b — the navigation row carries "Preview Experience"
              at its far end, so the control stays on screen with the sticky
              strip wherever the page is scrolled, and uses the strip's empty
              trailing space instead of the title row's. It opens the
              four-experience workspace over this page: no route change, no
              guard prompt, nothing saved. */}
          <div className="st-head__navrow">
          <nav ref={navRef} className="st-nav" aria-label={t("admin.settingsSectionsLabel", "Settings sections")}>
            <ul className="st-nav__strip" ref={stripRef}>
              {SETTINGS_SECTIONS.map((section) => {
                const Icon = SECTION_ICONS[section.id];
                const current = section.id === activeSection;
                const hasError = errorSections.has(section.id);
                const hasChanges = dirtySections.has(section.id);
                return (
                  <li key={section.id} className="st-nav__item">
                    <a
                      href={`#st-section-${section.id}`}
                      className={`st-nav__link${current ? " st-nav__link--current" : ""}`}
                      aria-current={current ? "location" : undefined}
                      onClick={(event) => {
                        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                        event.preventDefault();
                        jumpToSection(section.id);
                      }}
                    >
                      <Icon size={16} strokeWidth={1.8} aria-hidden="true" />
                      <span className="st-nav__label">{t(section.labelKey, section.fallback)}</span>
                      {(hasError || hasChanges) && (
                        <span className={`st-tab__mark${hasError ? " st-tab__mark--error" : ""}`}>
                          <span className="sr-only">
                            {hasError
                              ? t("admin.settingsTabHasError", "Needs attention")
                              : t("admin.settingsTabUnsaved", "Unsaved changes")}
                          </span>
                        </span>
                      )}
                    </a>
                  </li>
                );
              })}
            </ul>
          </nav>
            <button
              ref={previewButtonRef}
              type="button"
              className="st-head__preview"
              aria-haspopup="dialog"
              onClick={() => setPreviewOpen(true)}
            >
              <span className="st-head__preview-icon" aria-hidden="true">
                <MonitorSmartphone size={16} strokeWidth={2} />
              </span>
              <span className="st-head__preview-label">{t("admin.previewExperience", "Preview Experience")}</span>
            </button>
          </div>
        </header>
      </div>

      {committed.unavailable.length > 0 && (
        <p className="ad-settings__error" role="alert">
          {t("admin.settingsUnreadable", "Some saved settings on this device couldn't be read ({stores}). Defaults are shown and nothing will overwrite them.")
            .replace("{stores}", storeNames(committed.unavailable))}
        </p>
      )}

      {/* ── Profile ──────────────────────────────────────────────────────── */}
      <section {...sectionProps("profile")}>
        {sectionHead("profile", "admin.groupProfileHint", "Identity and contact details shown to guests.")}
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
                    popoverBounds={popoverBounds}
                    hint={warnHint(fieldWarning("logoUrl"))}
                  />
                </div>
                <div className="st-prof__image st-prof__image--cover">
                  <ImageAssetField
                    label={t("admin.menuCover", "Menu Cover")}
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
                    popoverBounds={popoverBounds}
                    popoverAlign="end"
                    hint={warnHint(fieldWarning("coverImageUrl")) || t("admin.menuCoverHint", "Shown behind the welcome area at the top of your menu.")}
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
                  validation. Phase 130.0a — it carries the app's existing,
                  unmodified Google "G" (GoogleGlyph, Phase 117.1) so it is
                  unmistakable at a glance; no rating, no count, no request.
                  Phase 130.0b — its own group at the lower end of Contact,
                  level with Description (CSS auto margin, nothing measured). */}
              <div className="st-prof__review">
                <ContactField
                  id={GOOGLE_REVIEW_FIELD_ID}
                  icon={GoogleGlyph}
                  label={t("admin.googleReviewUrl", "Google Review Link")}
                  value={draft.googleReviewUrl}
                  placeholder="https://g.page/r/…/review"
                  inputMode="url"
                  spellCheck="false"
                  ltr
                  error={googleReviewError ? t("admin.googleReviewInvalid", "Enter a valid Google review link.") : null}
                  hint={t("admin.googleReviewHint", "Optional. Paste the direct review link from your Google Business Profile.")}
                  onChange={(e) => setField("googleReviewUrl", e.target.value)}
                />
              </div>
            </section>
          </div>
        </Card>
      </section>

      {/* ── Branding ─────────────────────────────────────────────────────── */}
      <section {...sectionProps("branding")}>
        {sectionHead("branding", "admin.groupBrandingHint", "How your restaurant looks to guests.")}
          {/* Phase 107.0 §37–§39 — Branding and Theme were two cards in a
              paired row: a short identity strip stretched to match a card
              carrying appearance, two colours, two fonts, a preview and a
              reset. The equal-height rule then padded the short one out with
              dead space. One card now, reading as one workflow — identity,
              then a divider, then everything that styles it.

              §39 — the group heading says "Branding & Theme" and the card
              carries no heading of its own, so the page no longer prints
              "Branding" directly above "Branding". */}
          {/* Phase 130.1 — one compact console: the controls beside a bounded,
              non-scrolling live preview of the guest menu, stacking naturally
              when the column is narrow. Everything edits the ONE draft; Save
              is still the only thing that applies it. */}
          <div className="ad-settings__row">
        <Card className="ad-settings__section stb">
          <div className="stb__grid">
            <div className="stb__controls">
              {/* Phase 130.1a — the identity strip is gone: the restaurant's
                  logo and name live in Profile and in the live preview.
                  Phase 130.1b — the three decisions that define the look
                  share ONE row at equal weight: the appearance switch (a
                  pill-shaped control of its own, so it never reads as a
                  third colour) and the two colour tiles. */}
              <div className="stb__top">
              <div className="stb__block stb__cell stb__cell--mode">
                <span className="field__label" id="st-appearance-label">{t("admin.appearance", "Appearance")}</span>
                <AppearanceSwitch
                  value={draftAppearance}
                  labelledBy="st-appearance-label"
                  onChange={(value) => setField("appearance", value)}
                />
                <p className="stb__hint">{t("admin.appearanceHintShort", "Applies to guest and staff screens.")}</p>
              </div>

              <div className="stb__block stb__cell stb__cell--colors">
                <span className="field__label" id="st-colors-label">{t("admin.brandColors", "Brand colours")}</span>
                <div className="stb__swatches" role="group" aria-labelledby="st-colors-label">
                  {["primaryColor", "accentColor"].map((field) => (
                    <ColorPickerField
                      key={`${slug}:${field}`}
                      field={field}
                      historyEpoch={colorEpoch[field]}
                      label={field === "primaryColor" ? t("admin.primaryColor", "Primary Color") : t("admin.secondaryColor", "Secondary Color")}
                      color={draft[field]}
                      hexText={hexText(field)}
                      error={hexErrors[field] ? t("admin.invalidHex", "Enter a valid colour, e.g. #C8A96A.") : null}
                      entry={colorEntry[field]}
                      onHexText={(next) => { setEntry(field, null); setHexField(field, next); }}
                      onPick={(next) => setPickerField(field, next)}
                      onEntry={(entry) => setEntry(field, entry)}
                      open={pickerOpen === field}
                      onOpenChange={(next) => setPickerOpen(next ? field : null)}
                      focusEntryToken={pickerOpen === field ? pickerFocusToken : 0}
                      bounds={popoverBounds}
                    />
                  ))}
                </div>
                <p className="stb__hint">{t("admin.colorRolesHint", "Primary drives buttons and actions; Secondary colours supporting details.")}</p>
              </div>
              </div>

              <div className="stb__block">
                <div className="stb__pair stb__pair--fonts">
                  <FontPickerField
                    id="st-font-heading"
                    role="heading"
                    label={t("admin.headingFont", "Heading Font")}
                    value={draft.headingFont}
                    options={fontOptions(HEADING_FONTS)}
                    arabicSample={arabicSample}
                    onChange={(key) => setField("headingFont", key)}
                    bounds={popoverBounds}
                  />
                  <FontPickerField
                    id="st-font-body"
                    role="body"
                    label={t("admin.bodyFont", "Body Font")}
                    value={draft.bodyFont}
                    options={fontOptions(BODY_FONTS)}
                    arabicSample={arabicSample}
                    onChange={(key) => setField("bodyFont", key)}
                    bounds={popoverBounds}
                  />
                </div>
                <p className="stb__hint">{t("admin.fontsHint", "Fonts apply to the guest menu.")}</p>
              </div>
            </div>

            <div className="stb__preview">
              {/* Phase 130.1b — an identity specimen sized to its content
                  (autoHeight) and level with the controls: logo, mark,
                  both fonts, a category, a badge and both button roles. The
                  whole menu lives in Preview Experience. */}
              <div className="stb__live">
                <PreviewFrame
                  className="stb__frame"
                  title={t("admin.brandPreviewTitle", "Brand preview")}
                  appearance={draftAppearance}
                  language={resolveEnabledLanguages(finalized.languagesEnabled).includes(language) ? language : (resolveEnabledLanguages(finalized.languagesEnabled)[0] || "en")}
                  fontFamilies={pairingFamilies}
                  scrolling={false}
                  autoHeight
                  inert
                >
                  <BrandPreview
                    settings={finalized}
                    restaurantName={guestName}
                    language={resolveEnabledLanguages(finalized.languagesEnabled).includes(language) ? language : (resolveEnabledLanguages(finalized.languagesEnabled)[0] || "en")}
                  />
                </PreviewFrame>
              </div>
            </div>
          </div>
          {/* Phase 130.1c — Reset is the card's footer, under BOTH columns, so
              neither column is padded to match the other. Same semantics:
              colours and fonts only, on the draft; Save applies. */}
          <div className="stb__reset">
            <button type="button" className="btn btn--ghost btn--sm stb__reset-btn" onClick={handleResetTheme} disabled={resetDisabled}>
              <RotateCcw size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{t("admin.resetToDefault", "Reset to Default")}</span>
            </button>
            <span className="stb__hint">{t("admin.themeResetNoteShort", "Colours and fonts only. Save to apply.")}</span>
          </div>
        </Card>
          </div>
      </section>

      {/* ── Operations ───────────────────────────────────────────────────── */}
      <section {...sectionProps("operations")}>
        {sectionHead("operations", "admin.groupOperationsHint", "When and how the restaurant takes orders.")}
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
      <section {...sectionProps("experience")}>
        {sectionHead("experience", "admin.groupExperienceHint", "What guests can choose when they order.")}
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
      <section {...sectionProps("assistance")}>
        {sectionHead("assistance", "assist.groupHint", "What guests can ask you for, and what they can simply be told.")}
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
      <section {...sectionProps("alerts")}>
        {sectionHead("alerts", "admin.groupAlertsHint", "Sounds that tell your team something needs attention.")}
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
      {/* Phase 130.1a — mounted only while open, and keyed by restaurant so
          a change of restaurant can never carry a preview across. */}
      {previewOpen && (
        <PreviewExperienceWorkspace
          key={slug}
          onClose={() => setPreviewOpen(false)}
          settings={finalized}
          restaurantSlug={slug}
          restaurantName={guestName}
        />
      )}
    </AdminLayout>
  );
}
