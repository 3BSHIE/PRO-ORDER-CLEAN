import { useState } from "react";
import { useImageAssetSrc } from "../../lib/imageAssets.js";
import { isSafeImageSrc } from "../../lib/safeImage.js";

/**
 * Phase 127.2 — one category tab, shared by the Customer menu's section strip
 * and the category filter of Menu Management (Admin and Cashier).
 *
 * Presentation only. The caller decides what a press does (the Customer strip
 * jumps to a section, Menu Management filters), which tab is the current one,
 * the order and which categories appear at all; none of that lives here.
 *
 * Every tab is the same themed tile, with or without a picture. A category
 * with a usable picture shows it at the tile's inline-end edge, blended into
 * the tile by a soft mask; one without — or whose picture fails, or is an
 * uploaded picture not on this device — is the same tile without it. No
 * placeholder, no icon, no emoji. The picture is decoration: the button's
 * name is the category name (plus the count, where there is one), so the
 * image is empty-alt and hidden from assistive technology.
 *
 * `selection` keeps each surface's own semantics:
 *   "current" — aria-current on the Customer strip, which is navigation;
 *   "pressed" — aria-pressed on the Menu Management filter, a toggle group.
 *
 * Special and selected are independent classes, so a Special tab reads as
 * Special while another tab is selected and as selected when it is chosen.
 */
export default function CategoryTab({
  label,
  imageUrl = null,
  active = false,
  special = false,
  count,
  selection = "current",
  onClick,
}) {
  const resolved = useImageAssetSrc(imageUrl || null);
  const src = isSafeImageSrc(resolved) ? resolved : null;
  const [failedSrc, setFailedSrc] = useState(null);
  const cover = Boolean(src) && failedSrc !== src;
  const hasCount = count !== undefined && count !== null;

  return (
    <button
      type="button"
      className={[
        "cat-tab",
        active ? "cat-tab--active" : "",
        special ? "cat-tab--special" : "",
        cover ? "cat-tab--cover" : "",
      ].filter(Boolean).join(" ")}
      aria-current={selection === "current" && active ? "true" : undefined}
      aria-pressed={selection === "pressed" ? active : undefined}
      onClick={onClick}
    >
      {cover && (
        <img
          className="cat-tab__cover"
          src={src}
          alt=""
          aria-hidden="true"
          loading="lazy"
          decoding="async"
          draggable="false"
          onError={() => setFailedSrc(src)}
        />
      )}
      <span className="cat-tab__label">{label}</span>
      {hasCount && <span className="cat-tab__count">{count}</span>}
    </button>
  );
}
