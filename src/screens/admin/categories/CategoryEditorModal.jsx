import { useEffect, useId, useRef, useState } from "react";
import { Star } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Modal from "../../../components/ui/Modal.jsx";
import LocalizedField, { findLocalizedInput } from "../../../components/ui/LocalizedField.jsx";
import ImageAssetField from "../../../components/admin/ImageAssetField.jsx";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { getLocalizedText, hasLocalizedText, trimLocalizedText } from "../../../lib/localizedContent.js";
import { IMAGE_ERROR, deleteImageAsset } from "../../../lib/imageAssets.js";
import { registerNavigationGuard } from "../../../lib/navigationGuard.js";
import { useDialogFocus } from "./dialogFocus.js";

/* ═══════════════════════════════════════════════════════════════════════════
   CategoryEditorModal — Phase 127.0

   Replaces the Phase 21 editor (one tall column: name, emoji, a plain image
   URL, "On the Menu", Special, "Available Now", a select and two times, then
   Cancel + Save). What it edits now is what a category IS — its name, its
   picture, its schedule and whether it is the Special Category — and nothing
   that is a decision taken during service:

     • no emoji        — discontinued by the owner; a legacy emoji stays in
                         storage untouched because the payload never names it
     • no isActive     — the catalog flag is no longer edited anywhere; a
                         legacy inactive category is returned from its card
     • no isVisible    — operational availability is the card's one control,
                         so saving a new name or picture can never switch a
                         category on or off as a side effect
     • no sort order   — ordering is drag-and-drop on the grid

   Composition (Phase 127.1 — compact, two regions):

     identity      picture + its three tools │ "Category name"   ☆ Special
                   (148x88 preview, icon     │ [EN][English name        ]
                   tools like the Product    │ [        Arabic name][ ع ]
                   editor's)                 │
     availability  [ Always available | Scheduled ]  ← full width
                   [ Always | Scheduled ][From 07:00][Until 12:00]  ← Scheduled

   The Special Category control is a compact star switch in the name
   group's own heading row — part of what the category IS, beside its name —
   not a panel at the bottom and not in the title bar. The picture column is
   on the inline-start side, which Arabic mirrors because it is a grid in
   document direction; the two name rows keep English on the physical left
   and Arabic on the physical right in both interface languages (126.1h).
   On a narrow editor the identity region stacks and the times drop below
   the selector instead of beside it (container queries on the dialog's own
   width, in global.css).

   The title bar and the Save bar sit outside the scrolling body (see
   .modal--cat-editor in global.css), so the header never scrolls away and
   the footer can never cover a field. The bottom Cancel is gone: the X, the
   backdrop and Escape all dismiss, and all three go through
   handleRequestClose, which asks before discarding real edits.

   The save itself is the parent's (onCommit); this component owns the flow
   around it: validation, the Special replacement confirmation, the
   unsaved-changes guard, and the images uploaded while it was open.
   ═══════════════════════════════════════════════════════════════════════ */

/* The Product editor's limits and wording (AdminMenuItemsScreen), reused so a
   category picture goes through the same optimisation and storage as a
   product picture — one image architecture, not two. */
const MAX_CATEGORY_IMAGE_EDGE = 1024;
const MAX_CATEGORY_IMAGE_BYTES = 8 * 1024 * 1024;
const IMAGE_ERROR_COPY = {
  [IMAGE_ERROR.TYPE]: ["admin.imageTypeError", "Choose a PNG, JPG or WebP image."],
  [IMAGE_ERROR.SIZE]: ["admin.imageSizeError", "That image is too large. Choose one under 8 MB."],
  [IMAGE_ERROR.DECODE]: ["admin.imageDecodeError", "That file could not be read as an image."],
  [IMAGE_ERROR.STORAGE]: ["admin.imageStorageError", "The image could not be stored on this device. The previous image is unchanged."],
};

/* Per CONTENT language, not per interface language (Phase 126.1h): the
   English row always suggests English and the Arabic row Arabic. */
const NAME_PLACEHOLDER = { en: "e.g. Breakfast", ar: "مثال: فطور" };

const DEFAULT_FROM = "07:00";
const DEFAULT_UNTIL = "12:00";

/**
 * @param {object}   props.category       normalized category, or {} for a new one
 * @param {object|null} props.currentSpecial the category holding Special now
 * @param {(data: object) => object|null} props.onCommit writes; returns the saved category or null
 * @param {() => void} props.onSaved      after a successful write
 * @param {() => void} props.onClose      dismissed without saving
 * @param {string}   props.restaurantSlug
 */
export default function CategoryEditorModal({ category, currentSpecial, onCommit, onSaved, onClose, restaurantSlug }) {
  const { t, language } = useLanguage();
  const isNew = !category.id;
  const baseId = useId();
  const nameId = `cat-name-${baseId.replace(/[^a-zA-Z0-9_-]/g, "")}`;

  /* Phase 97.7 §21 — the draft holds the stored value exactly, legacy string
     names included; the bilingual object appears only when Save runs. */
  const [name, setName] = useState(category.name ?? "");
  const [imageUrl, setImageUrl] = useState(category.imageUrl || "");
  const [visibilityMode, setVisibilityMode] = useState(category.visibilityMode === "scheduled" ? "scheduled" : "always");
  const [visibleFrom, setVisibleFrom] = useState(category.visibleFrom || DEFAULT_FROM);
  const [visibleUntil, setVisibleUntil] = useState(category.visibleUntil || DEFAULT_UNTIL);
  const [isSpecial, setIsSpecial] = useState(category.isSpecial === true);
  const [nameError, setNameError] = useState(null);
  const [scheduleError, setScheduleError] = useState(null);
  const [pendingReplace, setPendingReplace] = useState(null); // the payload awaiting "Replace"
  const [showDiscard, setShowDiscard] = useState(false);

  useDialogFocus(true);
  /* A new category starts at its name; an existing one opens on the dialog
     itself, so nothing is selected for overtyping by accident. */
  useEffect(() => {
    if (!isNew) return undefined;
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => findLocalizedInput(nameId)?.focus()));
    return () => cancelAnimationFrame(frame);
  }, []); // once, on open

  /* ── Dirtiness, as the Product editor measures it ───────────────────────
     One signature of everything the Save would write. The times only count
     while Scheduled is selected — flipping to Always and back is not an
     edit — and the name is compared trimmed, so a stray space is not one
     either. */
  const signature = JSON.stringify({
    name: trimLocalizedText(name),
    imageUrl: imageUrl.trim(),
    visibilityMode,
    from: visibilityMode === "scheduled" ? visibleFrom : "",
    until: visibilityMode === "scheduled" ? visibleUntil : "",
    isSpecial,
  });
  const initialSignature = useRef(null);
  if (initialSignature.current === null) initialSignature.current = signature;
  const isDirty = signature !== initialSignature.current;

  /* ── Images uploaded while this editor is open (Phase 115.0 §14) ────────
     Written to IndexedDB on selection, so a picture tried and replaced, or a
     draft abandoned, leaves an orphan unless it is released. Only images
     created HERE are ever released; the one the category was saved with is
     never touched. */
  const createdImageRefs = useRef([]);
  function releaseUnusedImages(keepRef) {
    const orphans = createdImageRefs.current.filter((ref) => ref !== keepRef);
    createdImageRefs.current = [];
    for (const ref of orphans) deleteImageAsset(ref);
  }

  function handleRequestClose() {
    if (showDiscard || pendingReplace) return;
    if (isDirty) { setShowDiscard(true); return; }
    releaseUnusedImages(null);
    onClose();
  }

  /* ── Navigation started elsewhere (Phase 59/60/79.3) ────────────────────
     The same registry the Product editor uses: a clean draft lets the
     navigation through; a dirty one parks it behind "Discard changes?". */
  const pendingNavRef = useRef(null);
  useEffect(() => registerNavigationGuard((proceed) => {
    if (!isDirty) return false;
    if (pendingNavRef.current) return true;
    pendingNavRef.current = proceed;
    setShowDiscard(true);
    return true;
  }, isDirty), [isDirty]);

  function resolveDiscard(discard) {
    setShowDiscard(false);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;
    if (!discard) return;
    releaseUnusedImages(null);
    onClose();
    if (pending) pending();
  }

  /* One write per press: the save is synchronous, but two clicks in one
     tick would otherwise both reach onCommit, and on a NEW category that is
     two categories. */
  const savingRef = useRef(false);

  function commit(data) {
    if (savingRef.current) return;
    savingRef.current = true;
    try {
      const saved = onCommit(data);
      if (saved) {
        releaseUnusedImages(data.imageUrl);
        onSaved();
      }
    } finally {
      savingRef.current = false;
      setPendingReplace(null);
    }
  }

  function handleSave() {
    if (!hasLocalizedText(name)) {
      setNameError(t("admin.nameRequiredAnyLanguage", "Enter a name in at least one language."));
      return;
    }
    if (visibilityMode === "scheduled" && (!visibleFrom || !visibleUntil)) {
      setScheduleError(t("admin.scheduleTimesRequired", "Please set both a start and an end time."));
      return;
    }
    /* Phase 127.0 — the payload names only what this editor edits. Fields it
       leaves out (emoji, isActive, isVisible, sortOrder, an override, unknown
       metadata) stay exactly as stored; updateCategory merges onto the
       stored record. */
    const data = {
      name: trimLocalizedText(name),
      imageUrl: imageUrl.trim(),
      visibilityMode,
      visibleFrom: visibilityMode === "scheduled" ? visibleFrom : "",
      visibleUntil: visibilityMode === "scheduled" ? visibleUntil : "",
      isSpecial,
    };
    /* Phase 113.0 — taking Special from ANOTHER category asks first. Saving
       the category that already holds it, or turning it off, does not. */
    const heldByAnother = currentSpecial && currentSpecial.id !== (category.id ?? null);
    if (isSpecial && heldByAnother) {
      setPendingReplace(data);
      return;
    }
    commit(data);
  }

  const otherSpecialName = currentSpecial && currentSpecial.id !== category.id
    ? getLocalizedText(currentSpecial.name, language)
    : "";

  return (
    <>
      <Modal
        open
        layered
        onClose={handleRequestClose}
        title={isNew ? t("admin.addCategory", "Add Category") : t("admin.editCategory", "Edit Category")}
        className="modal--cat-editor"
        footer={
          <Button onClick={handleSave}>{t("common.save", "Save")}</Button>
        }
      >
        <div className="cg-ed">
          <div className="cg-ed__identity">
            <div className="cg-ed__img">
              <ImageAssetField
                label={t("admin.catImage", "Category image")}
                value={imageUrl}
                onChange={setImageUrl}
                onAssetCreated={(ref) => createdImageRefs.current.push(ref)}
                restaurantSlug={restaurantSlug}
                maxEdge={MAX_CATEGORY_IMAGE_EDGE}
                maxBytes={MAX_CATEGORY_IMAGE_BYTES}
                idPrefix="catimg"
                errorCopy={IMAGE_ERROR_COPY}
                urlLabel={t("admin.categoryImageUrl", "Image URL")}
                previewAlt=""
                actionsLayout="icons"
              />
            </div>

            <div className="cg-ed__names">
              {/* The visible heading of the name group, with the Special switch
                  at its end. LocalizedField keeps its own label for the two
                  boxes' accessible names ("Category name — English"); only
                  its visible copy is hidden in this dialog, in favour of this
                  row. */}
              <div className="cg-ed__namehead">
                <span className="field__label">
                  {t("admin.categoryName", "Category name")}
                  <span aria-hidden="true"> *</span>
                </span>
                <SpecialToggle
                  checked={isSpecial}
                  onChange={setIsSpecial}
                  otherName={otherSpecialName}
                />
              </div>
              <LocalizedField
                id={nameId}
                label={t("admin.categoryName", "Category name")}
                value={name}
                error={nameError}
                required
                placeholder={NAME_PLACEHOLDER}
                onChange={(next) => { setName(next); if (nameError) setNameError(null); }}
              />
            </div>
          </div>

          <AvailabilityModeField
            mode={visibilityMode}
            onMode={(m) => { setVisibilityMode(m); setScheduleError(null); }}
            from={visibleFrom}
            until={visibleUntil}
            onFrom={(v) => { setVisibleFrom(v); setScheduleError(null); }}
            onUntil={(v) => { setVisibleUntil(v); setScheduleError(null); }}
            error={scheduleError}
          />
        </div>
      </Modal>

      {pendingReplace && (
        <ReplaceSpecialDialog
          currentName={otherSpecialName}
          onCancel={() => setPendingReplace(null)}
          onConfirm={() => commit(pendingReplace)}
        />
      )}

      {showDiscard && (
        <DiscardDialog onKeep={() => resolveDiscard(false)} onDiscard={() => resolveDiscard(true)} />
      )}
    </>
  );
}

/* ── Availability: Always Available | Scheduled ──────────────────────────
   A two-option radiogroup with roving focus: Tab reaches the selected
   option, the arrow keys move between the two (mirrored in Arabic, where
   the visual order is mirrored). The thumb behind the selected option slides
   with inset-inline-start, so it follows the reading direction on its own.

   Phase 127.1 — one horizontal band, the full width of the editor. Always
   Available: the selector alone, and nothing reserved for the times.
   Scheduled: the selector gives up part of its width and the Start and End
   times open beside it, in the same band, so the editor does not grow. The
   band is a two-track grid whose second track animates from 0fr to 1fr
   (global.css .cg-av); on a narrow editor the same thing happens on a row
   track instead, and the times open underneath. `visibility` follows the
   track with a delay, so the collapsed inputs cannot be tabbed into.

   One hint line sits under the band in both modes — what Always Available
   means, or the time-zone note for Scheduled — so switching does not change
   the dialog's height either; a validation message takes its place. */
function AvailabilityModeField({ mode, onMode, from, until, onFrom, onUntil, error }) {
  const { t, language } = useLanguage();
  const labelId = useId();
  const refs = { always: useRef(null), scheduled: useRef(null) };
  const options = [
    ["always", t("admin.alwaysAvailable", "Always available")],
    ["scheduled", t("admin.scheduled", "Scheduled")],
  ];
  const scheduled = mode === "scheduled";

  function onKeyDown(e) {
    const rtl = language === "ar";
    const forward = e.key === (rtl ? "ArrowLeft" : "ArrowRight") || e.key === "ArrowDown";
    const back = e.key === (rtl ? "ArrowRight" : "ArrowLeft") || e.key === "ArrowUp";
    if (!forward && !back) return;
    e.preventDefault();
    const next = mode === "always" ? "scheduled" : "always";
    onMode(next);
    refs[next].current?.focus();
  }

  return (
    <div className="cg-ed__avail">
      <span id={labelId} className="field__label">{t("admin.visibilityMode", "Availability")}</span>
      <div className={`cg-av ${scheduled ? "cg-av--sched" : ""}`}>
        <div
          className="cg-seg"
          role="radiogroup"
          aria-labelledby={labelId}
          style={{ "--cg-seg-i": scheduled ? 1 : 0 }}
          onKeyDown={onKeyDown}
        >
          <span className="cg-seg__thumb" aria-hidden="true" />
          {options.map(([value, label]) => (
            <button
              key={value}
              ref={refs[value]}
              type="button"
              role="radio"
              aria-checked={mode === value}
              tabIndex={mode === value ? 0 : -1}
              className={`cg-seg__opt ${mode === value ? "cg-seg__opt--on" : ""}`}
              onClick={() => onMode(value)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="cg-av__times">
          <div className="cg-av__inner">
            <TimeField
              label={t("admin.catTimeFrom", "From")}
              name={t("admin.startTime", "Start time")}
              value={from}
              onChange={onFrom}
              invalid={Boolean(error) && !from}
            />
            <TimeField
              label={t("admin.catTimeUntil", "Until")}
              name={t("admin.endTime", "End time")}
              value={until}
              onChange={onUntil}
              invalid={Boolean(error) && !until}
            />
          </div>
        </div>
      </div>
      {error ? (
        <p className="field__hint field__hint--error cg-av__msg" role="alert">{error}</p>
      ) : (
        <p className="field__hint cg-av__msg">
          {scheduled
            ? t("admin.scheduleHint", "Uses the restaurant time zone from Settings. Overnight ranges are supported (e.g. 20:00 → 02:00).")
            : t("admin.catAlwaysHint", "Shown whenever it is switched on, with no set hours.")}
        </p>
      )}
    </div>
  );
}

/* One time, with a short visible word inside the box ("From", "Until")
   rather than a label row above it, so a time is exactly as tall as the
   selector beside it and keeps room for a 12-hour "07:00 AM". The input's
   accessible name begins with that visible word and then says which time it
   is ("From — Start time"), so speech users can say what they see (WCAG
   2.5.3) and screen-reader users still hear the full meaning; the visible
   word itself is hidden from assistive technology so it is not read twice. */
function TimeField({ label, name, value, onChange, invalid }) {
  return (
    <label className={`cg-time ${invalid ? "cg-time--error" : ""}`}>
      <span className="cg-time__label" aria-hidden="true">{label}</span>
      <input
        className="cg-time__input"
        type="time"
        aria-label={`${label} — ${name}`}
        value={value}
        aria-invalid={invalid || undefined}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

/* ── Special Category: a compact star switch ─────────────────────────────
   Phase 127.1 — replaces 127.0's full-width panel. One button with
   role="switch" in the name group's heading row: an outlined star and the
   words "Special Category" when off; a filled star on the accent tint when
   on — shape and fill, not colour alone. Its description says what the
   designation does and, when another category holds it, which one, so the
   replacement confirmation that follows on Save is never a surprise. The
   value is a draft like every other field here: nothing is written until
   Save. */
function SpecialToggle({ checked, onChange, otherName }) {
  const { t } = useLanguage();
  const hintId = useId();
  const hint = [
    t("admin.specialCategoryHint", "Shows this category first on the customer menu, with a highlighted chip. Only one category can be special."),
    otherName && !checked ? t("admin.catSpecialCurrently", "Currently: {name}").replace("{name}", otherName) : "",
  ].filter(Boolean).join(" ");
  return (
    <>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-describedby={hintId}
        title={hint}
        className={`cg-star ${checked ? "cg-star--on" : ""}`}
        onClick={() => onChange(!checked)}
      >
        <Star size={15} strokeWidth={2} aria-hidden="true" className="cg-star__icon" />
        <span>{t("admin.specialCategory", "Special Category")}</span>
      </button>
      <span id={hintId} className="sr-only">{hint}</span>
    </>
  );
}

function ReplaceSpecialDialog({ currentName, onCancel, onConfirm }) {
  const { t } = useLanguage();
  useDialogFocus(true);
  return (
    <Modal
      open
      layered
      onClose={onCancel}
      title={t("admin.replaceSpecialTitle", "Replace Special Category?")}
      footer={
        <>
          <Button variant="ghost" onClick={onCancel}>{t("common.cancel", "Cancel")}</Button>
          <Button onClick={onConfirm} data-autofocus>{t("admin.replaceSpecialConfirm", "Replace")}</Button>
        </>
      }
    >
      <p className="ad-cancel-modal__msg">
        {t(
          "admin.replaceSpecialMsg",
          "{current} is currently the Special Category. Making this one special will remove that designation."
        ).replace("{current}", currentName)}
      </p>
    </Modal>
  );
}

function DiscardDialog({ onKeep, onDiscard }) {
  const { t } = useLanguage();
  useDialogFocus(true);
  return (
    <Modal
      open
      layered
      onClose={onKeep}
      title={t("admin.discardChangesTitle", "Discard changes?")}
      footer={
        <>
          <Button variant="ghost" onClick={onKeep} data-autofocus>{t("admin.keepEditing", "Keep Editing")}</Button>
          <Button variant="danger" onClick={onDiscard}>{t("admin.discardChanges", "Discard Changes")}</Button>
        </>
      }
    >
      <p className="ad-cancel-modal__msg">
        {t("admin.discardChangesMsg", "You have unsaved changes. If you leave now, your changes will be lost.")}
      </p>
    </Modal>
  );
}
