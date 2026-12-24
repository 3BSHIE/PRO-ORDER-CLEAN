import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ImagePlus, ImageUp, Link2, Trash2 } from "lucide-react";
import Button from "../ui/Button.jsx";
import { useLanguage } from "../../i18n/useLanguage.js";
import { isSafeImageSrc } from "../../lib/safeImage.js";
import {
  ACCEPTED_IMAGE_TYPES,
  IMAGE_ERROR,
  isAssetRef,
  processImageFile,
  saveImageAsset,
  useImageAssetSrc,
} from "../../lib/imageAssets.js";
import { intersectRects, placePopover } from "../../lib/popoverPlacement.js";

/**
 * ImageAssetField — Phase 115.0
 *
 * One compact control for "the picture that belongs to this record": a small
 * preview, an upload, a remove, and the hosted-URL field folded away behind
 * a text toggle.
 *
 * ── WHY ONE COMPONENT FOR TWO PLACES ─────────────────────────────────────
 * The restaurant logo and a product image are the same interaction with
 * different limits. Phase 112.2 built the logo one inline in the Settings
 * screen; building a second one inline in the Product editor would have been
 * two copies of the file picker, the busy state, the error mapping, the
 * staged-asset bookkeeping and the URL fallback — and the first divergence
 * would be the one nobody notices.
 *
 * ── THE COMPACTNESS RULE (§2/§19) ────────────────────────────────────────
 * This replaces a single-line text input in the Product editor, so the thing
 * it must not do is cost a block of height. The whole control is ONE ROW —
 * preview, then actions beside it — with a label above, which is the same
 * shape every other field on these forms has. The URL input is not rendered
 * at all until asked for, the hint is optional and off by default, and the
 * error line exists only when there is an error. No dropzone, no card, no
 * second heading, nothing nested.
 *
 * ── WHAT IT DOES NOT DO ──────────────────────────────────────────────────
 * It does not save anything to the record. It reports a new value through
 * onChange and the parent's existing Save/Discard decides what becomes real
 * (§13). The IMAGE itself is written to IndexedDB on selection, because that
 * is the only way to have a reference to put in the draft at all, so the
 * parent is told about every asset created through onAssetCreated and
 * releases the ones its own save or discard leaves unreferenced (§14).
 *
 * Props:
 *   label           — the field label
 *   value           — current image field value: "", a URL, or "asset:<id>"
 *   onChange        — (next:string) => void
 *   onAssetCreated  — (ref:string) => void, for the parent's cleanup list
 *   restaurantSlug  — recorded on the stored asset
 *   maxEdge/maxBytes— optimisation limits for this kind of image
 *   idPrefix        — "img" or "logo"
 *   errorCopy       — { [IMAGE_ERROR code]: [key, fallback] }
 *   urlLabel        — label for the collapsed hosted-URL input
 *   hint            — optional one-line hint, shown only when there is no error
 *   previewAlt      — alt text for the preview image
 *   actionsLayout   — "text" (default) or "icons". Phase 126.1d, opt-in.
 *   popoverBounds   — optional () => {left,top,right,bottom} | null, in
 *                     viewport pixels: the area the URL popover must stay
 *                     inside. Phase 130.0b, opt-in; only Settings passes it.
 *   popoverAlign    — optional "start" (default) | "end": which edge of the
 *                     tools the URL popover hangs from first. Phase 130.0b.
 *
 * ── THE ICON LAYOUT (Phase 126.1d) ───────────────────────────────────────
 * The Product editor asked for a larger picture and the three actions as one
 * compact strip under it: Change, then URL, then Remove, in reading order —
 * which is DOM order, so Arabic reverses it with no rule of its own. Each is
 * a real button with a localized accessible name and the same text as its
 * tooltip; none depends on hover to be understood. Removing hands focus to
 * the upload button, because the button that was pressed has just become
 * disabled and a disabled button cannot keep focus — without this a
 * keyboard user would be dropped back to the top of the page.
 *
 * Nothing about what the actions DO changed. Change drives the same file
 * input through the same handleFile; URL opens the same input (in a popover
 * since Phase 126.1f — see below); Remove
 * is the same draft-only handleRemove. What differs is presentation, plus two
 * states the text layout expresses by omission: Remove is DISABLED rather
 * than absent when there is no image, so the strip never shifts, and all
 * three are disabled while a file is being processed.
 *
 * "text" stays the default, and it renders exactly what it rendered before
 * this prop existed — the restaurant logo in Settings is untouched.
 *
 * ── THE URL POPOVER (Phase 126.1f, icon layout only) ─────────────────────
 * In the icon layout the hosted-URL input no longer opens inline under the
 * tools. Inline, it pushed every field below it down by 58px and was only as
 * wide as the picture (140px) — too narrow to read a URL in. It now opens in
 * a small popover anchored to the tools: out of flow, so no grid row changes
 * height and nothing moves, and wide enough to edit an address.
 *
 * It is portalled into the enclosing dialog rather than <body>, for two
 * reasons: the dialog is aria-modal, so anything outside it would be hidden
 * from assistive technology, and the dialog is where the restaurant's theme
 * and the reading direction already apply. Being outside the form's scroll
 * container is what stops the scroller clipping it.
 *
 * Escape, Enter, a click outside and Tab all close it; Escape and Enter hand
 * focus back to the URL button. Escape and a press on the backdrop are
 * consumed while it is open, so closing the popover never closes the editor
 * behind it — the first dismissal belongs to the innermost thing. The value
 * is the same draft value as before, through the same onChange.
 */
export default function ImageAssetField({
  label,
  value,
  onChange,
  onAssetCreated,
  restaurantSlug,
  maxEdge,
  maxBytes,
  idPrefix = "img",
  errorCopy,
  urlLabel,
  hint = null,
  previewAlt = "",
  actionsLayout = "text",
  /* Phase 130.0 — both optional; no existing caller passes them. A screen
     that validates the value on Save (Restaurant Settings) gives the field a
     focus target — the hosted-URL control, since a bad value can only come
     from a typed URL — and a message to show under it. */
  controlId,
  error: fieldError = null,
  popoverBounds,
  popoverAlign = "start",
}) {
  const { t } = useLanguage();
  const fileRef = useRef(null);
  const baseId = useId();
  const urlInputId = `${baseId}-url`;
  const urlPopId = `${baseId}-urlpop`;
  const messageId = `${baseId}-msg`;
  /* Phase 126.1f — what the popover is anchored to and gives focus back to. */
  const toolsRef = useRef(null);
  const urlBtnRef = useRef(null);
  const icons = actionsLayout === "icons";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [imgErr, setImgErr] = useState(false);

  const uploaded = isAssetRef(value);
  /* Always folded to begin with, including for a record that already holds
     a typed URL.

     The first build of this opened the row automatically in that case, on
     the reasoning that the admin should see what is there. Measured in the
     editor it cost 52px of a 93px field — the URL input more than doubled
     the control for every product that had ever been given a URL, which is
     exactly the permanent vertical cost §11 asks to collapse away. The
     image itself is already visible in the preview beside the toggle, and
     the URL is one click away and labelled. */
  const [showUrl, setShowUrl] = useState(false);

  const src = useImageAssetSrc(value);
  /* A failed load belongs to the source that failed. When the source changes
     from outside the field — the parent's Discard restoring the saved image
     after a draft URL that would not load, or a different record — the new
     source gets a fresh attempt instead of the stale placeholder. Typing,
     upload and remove already reset it themselves. */
  useEffect(() => { setImgErr(false); }, [src]);
  const showPreview = isSafeImageSrc(src) && !imgErr;

  async function handleFile(event) {
    const file = event.target.files?.[0];
    /* Cleared straight away so re-picking the SAME file still fires a change
       event; a browser will not re-fire for an unchanged input value. */
    event.target.value = "";
    if (!file) return;

    setError(null);
    setBusy(true);
    try {
      /* Validate and optimise first, store second: nothing reaches the
         device until we know it really is a decodable image of a supported
         type. */
      const asset = await processImageFile(file, { maxEdge, maxBytes });
      const ref = await saveImageAsset(asset, restaurantSlug, idPrefix);
      onAssetCreated?.(ref);
      setImgErr(false);
      onChange(ref);
      /* An upload is now the effective source, so a URL row left open from
         earlier would be showing an empty box next to a picture. */
      setShowUrl(false);
    } catch (err) {
      /* The draft is left exactly as it was, so a rejected file cannot
         disturb the image already in place — saved or in progress — and no
         other field on the form is touched (§16). */
      const [key, fallback] =
        errorCopy[err?.message] || errorCopy[IMAGE_ERROR.STORAGE];
      setError(t(key, fallback));
    } finally {
      setBusy(false);
    }
  }

  function handleRemove() {
    setError(null);
    setImgErr(false);
    /* Clears the DRAFT only. The stored image survives until the parent's
       Save or Discard establishes that nothing points at it any more (§15). */
    onChange("");
    setShowUrl(false);
  }

  return (
    <div className={icons ? "field img-field img-field--icons" : "field img-field"}>
      <span className="field__label">{label}</span>

      <div className="img-field__row">
        {/* Bounded box, contain-fitted on a chequerboard: the image is shown
            at the real proportions it will keep, and a transparent PNG reads
            as transparent rather than as one with a grey background baked
            in. */}
        <div className="img-field__preview">
          {showPreview ? (
            <img
              className="img-field__img"
              src={src}
              alt={previewAlt}
              onError={() => setImgErr(true)}
            />
          ) : (
            <ImagePlus size={17} strokeWidth={1.7} aria-hidden="true" />
          )}
        </div>

        {icons ? (
          <IconActions
            t={t}
            fileRef={fileRef}
            label={label}
            urlLabel={urlLabel}
            urlPopId={urlPopId}
            toolsRef={toolsRef}
            urlBtnRef={urlBtnRef}
            controlId={controlId}
            describedBy={error || fieldError ? messageId : undefined}
            hasImage={Boolean(value)}
            busy={busy}
            showUrl={showUrl}
            onToggleUrl={() => setShowUrl((open) => !open)}
            onFile={handleFile}
            onRemove={handleRemove}
          />
        ) : (
        <div className="img-field__actions">
          {/* The native picker is driven by the button beside it so the
              control matches every other button on the form; it stays in the
              DOM and focusable rather than hidden from assistive technology. */}
          <input
            ref={fileRef}
            type="file"
            className="img-field__file"
            accept={ACCEPTED_IMAGE_TYPES.join(",")}
            aria-label={label}
            onChange={handleFile}
          />
          <Button
            type="button"
            variant="outline"
            size="sm"
            icon={ImagePlus}
            disabled={busy}
            onClick={() => fileRef.current?.click()}
          >
            {busy
              ? t("common.saving", "Saving…")
              : value
                ? t("admin.imageChange", "Change")
                : t("admin.imageUpload", "Upload image")}
          </Button>
          {value && (
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={handleRemove}>
              {t("admin.imageRemove", "Remove")}
            </Button>
          )}
          {/* The legacy hosted-URL field, folded away. Restrained on purpose:
              uploading is the primary action now, and a permanently visible
              URL input was costing a full field of height on a form that has
              no height to spare. */}
          <button
            type="button"
            id={controlId}
            className="img-field__urltoggle"
            aria-describedby={error || fieldError ? messageId : undefined}
            aria-expanded={showUrl}
            onClick={() => setShowUrl((open) => !open)}
          >
            {urlLabel}
          </button>
        </div>
        )}
      </div>

      {!icons && showUrl && (
        <div className="img-field__url">
          <input
            className="input"
            type="url"
            inputMode="url"
            aria-label={urlLabel}
            placeholder="https://…"
            /* An uploaded image has no URL to show, so the box is empty —
               and typing one here is how the admin swaps back to a hosted
               image, which replaces the upload in the draft (§11/§12). */
            value={uploaded ? "" : value}
            onChange={(e) => onChange(e.target.value)}
          />
          {uploaded && (
            <span className="field__hint">
              {t("admin.imageUrlReplacesUpload", "Entering a URL replaces the uploaded image.")}
            </span>
          )}
        </div>
      )}

      {icons && showUrl && (
        <UrlPopover
          id={urlPopId}
          inputId={urlInputId}
          label={urlLabel}
          anchorRef={toolsRef}
          triggerRef={urlBtnRef}
          bounds={popoverBounds}
          align={popoverAlign}
          onClose={() => setShowUrl(false)}
        >
          <input
            id={urlInputId}
            className="input"
            type="url"
            inputMode="url"
            placeholder="https://…"
            value={uploaded ? "" : value}
            onChange={(e) => {
              /* A new address gets a fresh attempt: without this, one that
                 failed to load kept the box on the placeholder even after it
                 was corrected, while the preview card showed the right
                 picture. Upload and Remove already reset it. */
              setImgErr(false);
              onChange(e.target.value);
            }}
          />
          {uploaded && (
            <span className="field__hint">
              {t("admin.imageUrlReplacesUpload", "Entering a URL replaces the uploaded image.")}
            </span>
          )}
        </UrlPopover>
      )}

      {error
        ? <span id={messageId} className="field__hint field__hint--error" role="alert">{error}</span>
        : fieldError
          ? <span id={messageId} className="field__hint field__hint--error">{fieldError}</span>
          : hint
            ? <span className="field__hint">{hint}</span>
            : null}
    </div>
  );
}

/**
 * Phase 126.1d — the three actions as one ordered strip of icon buttons.
 *
 * Same file input as the text layout, kept in the DOM and focusable rather
 * than display:none'd, and driven by the first button. The accessible name of
 * each button is its full action ("Upload image" / "Change image", "Image
 * URL", "Remove image"); title repeats it, so a mouse user gets the same words
 * a screen reader does. The URL button reports its disclosure state with
 * aria-expanded and names the popover it controls.
 */
function IconActions({
  t, fileRef, label, urlLabel, urlPopId, toolsRef, urlBtnRef, controlId, describedBy, hasImage, busy, showUrl,
  onToggleUrl, onFile, onRemove,
}) {
  const uploadRef = useRef(null);
  const changeLabel = busy
    ? t("common.saving", "Saving…")
    : hasImage
      ? t("admin.imageChangeAction", "Change image")
      : t("admin.imageUpload", "Upload image");
  const removeLabel = t("admin.imageRemoveAction", "Remove image");

  return (
    <div className="img-field__tools" ref={toolsRef}>
      <input
        ref={fileRef}
        type="file"
        className="img-field__file"
        accept={ACCEPTED_IMAGE_TYPES.join(",")}
        aria-label={label}
        onChange={onFile}
      />
      <button
        ref={uploadRef}
        type="button"
        className="mm-icon-btn img-field__tool"
        aria-label={changeLabel}
        title={changeLabel}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={() => fileRef.current?.click()}
      >
        <ImageUp size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <button
        ref={urlBtnRef}
        id={controlId}
        aria-describedby={describedBy}
        type="button"
        className="mm-icon-btn img-field__tool"
        aria-label={urlLabel}
        title={urlLabel}
        aria-haspopup="dialog"
        aria-expanded={showUrl}
        aria-controls={showUrl ? urlPopId : undefined}
        disabled={busy}
        onClick={onToggleUrl}
      >
        <Link2 size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="mm-icon-btn img-field__tool img-field__tool--remove"
        aria-label={removeLabel}
        title={removeLabel}
        disabled={busy || !hasImage}
        onClick={() => {
          onRemove();
          uploadRef.current?.focus();
        }}
      >
        <Trash2 size={16} strokeWidth={1.8} aria-hidden="true" />
      </button>
    </div>
  );
}

/* What Tab can land on. Used only to move focus past the URL button when Tab
   leaves the popover, because the popover sits at the end of the dialog in
   DOM order and the browser's own next stop would be the wrong one. */
const TABBABLE =
  'a[href],button:not([disabled]),input:not([disabled]):not([type="hidden"]),' +
  'select:not([disabled]),textarea:not([disabled]),[tabindex]:not([tabindex="-1"])';

function focusAfter(el) {
  const scope = el.closest('[role="dialog"]') || document.body;
  const list = [...scope.querySelectorAll(TABBABLE)].filter(
    (n) => n.tabIndex >= 0 && n.getClientRects().length > 0 && !n.closest(".img-pop")
  );
  const next = list[list.indexOf(el) + 1];
  (next || el).focus();
}

/**
 * Phase 126.1f — the hosted-URL input, as a popover anchored to the tools.
 *
 * Positioned by measurement, not by a library: it is rendered at the origin
 * of whatever its containing block turns out to be, that origin is read back,
 * and the offset to the anchor is applied. That makes the one function right
 * inside a transformed dialog, a scrolling bottom sheet or <body> alike,
 * without knowing which it is in. Below the tools by default, above them if
 * there is no room below, and clamped inside the dialog's box so it can never
 * run off a narrow screen. Its inline-start edge lines up with the picture's,
 * which is the left edge in English and the right edge in Arabic.
 *
 * Phase 130.0b — the geometry now lives in popoverPlacement.js. The usable
 * area is the VISIBLE viewport (visualViewport: pinch zoom, an on-screen
 * keyboard) ∩ the host's box, but only when the host HAS a box: Settings
 * portals into `.restaurant-theme`, which is display:contents, and clamping
 * to its 0×0 rect is what pinned the popover over the sidebar. A screen can
 * narrow the area further (`bounds`). Tools near the inline-end edge get a
 * popover aligned by its end edge, still hanging from them. If neither side
 * has room it takes the roomier one and scrolls inside. If the button leaves
 * the usable area while it is open (scrolled under a sticky bar), it closes
 * rather than float over another section.
 */
function UrlPopover({ id, inputId, label, anchorRef, triggerRef, bounds, align, onClose, children }) {
  const popRef = useRef(null);
  const labelId = `${id}-label`;
  const [host, setHost] = useState(null);

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    setHost(anchor?.closest('[role="dialog"]') || anchor?.closest(".restaurant-theme") || document.body);
  }, [anchorRef]);

  /* Returns false when the button has left the usable area. */
  const place = useCallback(() => {
    const pop = popRef.current;
    const anchor = anchorRef.current;
    const trigger = triggerRef.current;
    if (!pop || !anchor || !trigger || !host) return true;
    const vv = window.visualViewport;
    const view = vv
      ? { left: vv.offsetLeft, top: vv.offsetTop, right: vv.offsetLeft + vv.width, bottom: vv.offsetTop + vv.height }
      : { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const area = intersectRects(
      view,
      host === document.body ? null : host.getBoundingClientRect(),
      bounds ? bounds() : null
    ) || view;
    const gap = 8;
    /* Measured at the containing block's origin, at the width it may have. */
    pop.style.left = "0px";
    pop.style.top = "0px";
    pop.style.maxWidth = `${Math.max(0, area.right - area.left - gap * 2)}px`;
    pop.style.maxHeight = "";
    pop.style.overflowY = "";
    const origin = pop.getBoundingClientRect();
    const p = placePopover({
      anchor: anchor.getBoundingClientRect(),
      trigger: trigger.getBoundingClientRect(),
      size: { width: origin.width, height: origin.height },
      bounds: area,
      rtl: getComputedStyle(anchor).direction === "rtl",
      prefer: align,
      gap,
    });
    if (p.maxHeight !== null) {
      pop.style.maxHeight = `${p.maxHeight}px`;
      pop.style.overflowY = "auto";
    }
    pop.dataset.side = p.side;
    pop.dataset.align = p.align;
    pop.style.left = `${p.x - origin.left}px`;
    pop.style.top = `${p.y - origin.top}px`;
    return !p.anchorOut;
  }, [anchorRef, triggerRef, host, bounds, align]);

  /* Every render, so a hint appearing inside it re-places it at once. */
  useLayoutEffect(() => { place(); });

  /* Focus moves in once it exists, without scrolling anything. */
  useEffect(() => {
    if (host) popRef.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [host]);

  useEffect(() => {
    if (!host) return undefined;
    let frame = 0;
    const inside = (node) =>
      popRef.current?.contains(node) || triggerRef.current?.contains(node);
    const giveBack = () => triggerRef.current?.focus({ preventScroll: true });
    /* Re-placed on scroll, resize and layout changes. A button that has been
       scrolled out of the usable area closes the popover; focus goes back to
       it only if focus was inside, and never scrolls the page. */
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (place()) return;
        const hadFocus = popRef.current?.contains(document.activeElement);
        onClose();
        if (hadFocus) giveBack();
      });
    };
    const vv = window.visualViewport;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    ro?.observe(document.documentElement);

    /* Capture phase on window, so this runs before the dialog's own Escape
       listener and stopping it there means the editor never hears it. */
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose();
      giveBack();
    };
    /* A press anywhere else closes it. A press on the backdrop is consumed as
       well: it closes the popover, not the editor. */
    const onDown = (e) => {
      if (inside(e.target)) return;
      if (e.target instanceof Element && e.target.classList.contains("modal__overlay")) {
        e.stopPropagation();
      }
      onClose();
      /* If the press landed on nothing focusable, focus would otherwise fall
         to <body>; it goes back to the button that opened the popover. */
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) giveBack();
      }, 0);
    };
    const onFocus = (e) => { if (!inside(e.target)) onClose(); };

    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    vv?.addEventListener("resize", follow);
    vv?.addEventListener("scroll", follow);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("focusin", onFocus, true);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      vv?.removeEventListener("resize", follow);
      vv?.removeEventListener("scroll", follow);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("focusin", onFocus, true);
    };
  }, [host, place, onClose, triggerRef]);

  if (!host) return null;

  return createPortal(
    <div
      ref={popRef}
      id={id}
      className="img-pop"
      role="dialog"
      aria-labelledby={labelId}
      onKeyDown={(e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          onClose();
          triggerRef.current?.focus({ preventScroll: true });
        } else if (e.key === "Tab") {
          e.preventDefault();
          const trigger = triggerRef.current;
          onClose();
          if (trigger) (e.shiftKey ? trigger.focus() : focusAfter(trigger));
        }
      }}
    >
      <label id={labelId} className="field__label img-pop__label" htmlFor={inputId}>
        {label}
      </label>
      {children}
    </div>,
    host
  );
}
