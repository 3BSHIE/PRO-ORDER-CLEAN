import { useEffect, useId, useRef, useState } from "react";
import { Star } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import Input from "../../../components/ui/Input.jsx";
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

   Composition: picture on the inline-start side, fields on the other, which
   Arabic mirrors because it is a grid in document direction. Below 720px the
   two stack — picture, name, availability, Special, Save — in DOM order.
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

          <div className="cg-ed__fields">
            <LocalizedField
              id={nameId}
              label={t("admin.categoryName", "Category name")}
              value={name}
              error={nameError}
              required
              placeholder={NAME_PLACEHOLDER}
              onChange={(next) => { setName(next); if (nameError) setNameError(null); }}
            />

            <AvailabilityModeField
              mode={visibilityMode}
              onMode={(m) => { setVisibilityMode(m); setScheduleError(null); }}
              from={visibleFrom}
              until={visibleUntil}
              onFrom={(v) => { setVisibleFrom(v); setScheduleError(null); }}
              onUntil={(v) => { setVisibleUntil(v); setScheduleError(null); }}
              error={scheduleError}
            />

            <SpecialSwitch
              checked={isSpecial}
              onChange={setIsSpecial}
              otherName={otherSpecialName}
            />
          </div>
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

   The times are revealed by animating the row's grid track from 0fr to 1fr,
   so Always Available reserves no space at all; `visibility` follows the
   track with a delay, so the collapsed inputs cannot be tabbed into. */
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
    <div className="cg-ed__group">
      <span id={labelId} className="field__label">{t("admin.visibilityMode", "Availability")}</span>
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

      <div className={`cg-times ${scheduled ? "cg-times--open" : ""}`}>
        <div className="cg-times__inner">
          <div className="cg-times__row">
            <Input
              label={t("admin.startTime", "Start time")}
              type="time"
              value={from}
              onChange={(e) => onFrom(e.target.value)}
            />
            <Input
              label={t("admin.endTime", "End time")}
              type="time"
              value={until}
              onChange={(e) => onUntil(e.target.value)}
            />
          </div>
          {error ? (
            <p className="field__hint field__hint--error cg-times__msg" role="alert">{error}</p>
          ) : (
            <p className="field__hint cg-times__msg">
              {t("admin.scheduleHint", "Uses the restaurant time zone from Settings. Overnight ranges are supported (e.g. 20:00 → 02:00).")}
            </p>
          )}
        </div>
      </div>
    </div>
  );
}

/* ── Special Category: a featured switch, not a checkbox ─────────────────
   One button with role="switch": the whole panel is the target, the star
   medallion and the track state the value twice over (shape and position,
   not colour alone), and the hint says what the designation does. When
   another category holds it, the panel names that category, so the
   replacement confirmation that follows is never a surprise. */
function SpecialSwitch({ checked, onChange, otherName }) {
  const { t } = useLanguage();
  const hintId = useId();
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-describedby={hintId}
      className={`cg-special ${checked ? "cg-special--on" : ""}`}
      onClick={() => onChange(!checked)}
    >
      <span className="cg-special__medal" aria-hidden="true">
        <Star size={16} strokeWidth={2} />
      </span>
      <span className="cg-special__text">
        <span className="cg-special__title">{t("admin.specialCategory", "Special Category")}</span>
        <span id={hintId} className="cg-special__hint">
          {t("admin.specialCategoryHint", "Shows this category first on the customer menu, with a highlighted chip. Only one category can be special.")}
          {otherName && !checked && (
            <span className="cg-special__current">
              {t("admin.catSpecialCurrently", "Currently: {name}").replace("{name}", otherName)}
            </span>
          )}
        </span>
      </span>
      <span className="cg-special__track" aria-hidden="true"><span className="cg-special__knob" /></span>
    </button>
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
