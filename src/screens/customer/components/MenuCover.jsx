import { useEffect, useState } from "react";
import { isSafeImageUrl, isSafeImageSrc } from "../../../lib/safeImage.js";
import { isAssetRef, useImageAssetSrc } from "../../../lib/imageAssets.js";

/**
 * MenuCover — Phase 130.0a. The restaurant's saved cover photo as the
 * atmospheric background of the guest menu's existing welcome area (logo and
 * name, table badge, greeting, Restaurant Info, Ask Zaatar).
 *
 * ── WHAT IT IS ───────────────────────────────────────────────────────────
 * A decorative layer BEHIND that header's content: aria-hidden, no alt text,
 * pointer-events none, nothing focusable. It adds no height — it is
 * absolutely positioned inside the header — so a missing, unresolvable or
 * broken cover simply leaves the header exactly as it was before this phase.
 *
 * ── WHERE THE VALUE COMES FROM ───────────────────────────────────────────
 * The COMMITTED settings the menu already reads (useSettingsData), never an
 * Admin draft. An uploaded cover is an `asset:` reference and resolves
 * through the same hook the logo and Restaurant Info use; it must come back
 * as a safe raster data URL. A hosted cover keeps the http(s)-only rule. The
 * raw value is never put into CSS: the picture is an <img> with object-fit.
 *
 * ── STALE RESULTS ────────────────────────────────────────────────────────
 * The inner layer is keyed by the cover value (and the caller keys this by
 * restaurant), so a new cover or a different restaurant starts from a fresh
 * component: its first render peeks only ITS OWN ref, and the async read of
 * an earlier ref is cancelled by the hook. An old photo cannot flash in.
 *
 * `onVisibleChange(true|false)` tells the header when a photo is actually on
 * screen, so only then does it set its greeting in the primary ink and give
 * Restaurant Info and Ask Zaatar a theme-coloured backing.
 */
export default function MenuCover({ value, onVisibleChange }) {
  const cover = typeof value === "string" ? value.trim() : "";
  useEffect(() => {
    if (!cover) onVisibleChange?.(false);
  }, [cover, onVisibleChange]);
  if (!cover) return null;
  return <CoverLayer key={cover} value={cover} onVisibleChange={onVisibleChange} />;
}

function CoverLayer({ value, onVisibleChange }) {
  const src = useImageAssetSrc(value);
  const resolvable = isAssetRef(value)
    ? isSafeImageSrc(src)
    : isSafeImageUrl(value) && src === value;
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const visible = resolvable && loaded && !failed;

  useEffect(() => {
    onVisibleChange?.(visible);
  }, [visible, onVisibleChange]);
  useEffect(() => () => onVisibleChange?.(false), [onVisibleChange]);

  if (!resolvable || failed) return null;
  return (
    <div className={`menu-cover${visible ? " menu-cover--ready" : ""}`} aria-hidden="true">
      <img
        className="menu-cover__img"
        src={src}
        alt=""
        decoding="async"
        draggable={false}
        onLoad={() => setLoaded(true)}
        onError={() => setFailed(true)}
      />
    </div>
  );
}
