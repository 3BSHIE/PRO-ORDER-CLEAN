/**
 * popoverPlacement — Phase 130.0b.
 *
 * Pure geometry for a small popover that hangs from a control (the image
 * field's hosted-URL popover). Everything is in viewport (client) pixels, the
 * coordinate space getBoundingClientRect() and visualViewport report, so the
 * caller never mixes page and viewport coordinates.
 *
 * ── WHY IT EXISTS ────────────────────────────────────────────────────────
 * The popover used to clamp itself inside its portal host's box. In Settings
 * that host is `.restaurant-theme`, which is `display: contents` — it has no
 * box, so its rect is 0×0 at the origin. The clamp collapsed to
 * [8px … −8px]: the popover was pinned to x = 8 (over the Admin sidebar) and
 * always "lacked room below", so it flipped above the button. A box-less host
 * is now ignored, and a screen can pass its own usable area (Settings: its
 * content column between the sticky header and the save bar).
 */

/** A rect with a real area. A display:contents host reports 0×0. */
export function hasArea(r) {
  return !!r && r.right - r.left > 0 && r.bottom - r.top > 0;
}

/** The overlap of every rect that has an area; ignores null/empty ones. */
export function intersectRects(...rects) {
  let out = null;
  for (const r of rects) {
    if (!hasArea(r)) continue;
    out = out
      ? {
          left: Math.max(out.left, r.left),
          top: Math.max(out.top, r.top),
          right: Math.min(out.right, r.right),
          bottom: Math.min(out.bottom, r.bottom),
        }
      : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }
  return out;
}

/**
 * Where to put the popover.
 *
 * @param {object} p
 * @param {{left,top,right,bottom}} p.anchor   the tools group it belongs to
 * @param {{left,top,right,bottom}} p.trigger  the button that opened it
 * @param {{width,height}} p.size              its natural size
 * @param {{left,top,right,bottom}} p.bounds   the usable area (viewport ∩ host ∩ screen area)
 * @param {boolean} [p.rtl]
 * @param {"start"|"end"} [p.prefer="start"]   which edge of the tools to hang from first
 * @param {number}  [p.gap=8]                  distance from the trigger and from the bounds
 * @returns {{x,y,side:"bottom"|"top",align:"start"|"end",width,maxHeight:number|null,anchorOut:boolean}}
 *
 * Horizontal: the popover's inline-start edge lines up with the tools'
 * (left in English, right in Arabic). If that would run past the usable
 * inline-end edge, its inline-END edge lines up with the tools' instead, so
 * it still hangs from them; either way it is finally clamped inside.
 * `prefer: "end"` tries the end edge first (tools that sit at the inline end
 * of a wide field), falling back to the start edge if that does not fit.
 * Vertical: below the trigger when it fits, above when only that fits,
 * otherwise on the roomier side with a max height (the popover scrolls).
 * `anchorOut` is true when the trigger has left the usable area (scrolled
 * under a sticky bar or off screen) — the caller closes the popover rather
 * than leave it floating over another section.
 */
export function placePopover({ anchor, trigger, size, bounds, rtl = false, prefer = "start", gap = 8 }) {
  const inner = {
    left: bounds.left + gap,
    right: bounds.right - gap,
    top: bounds.top + gap,
    bottom: bounds.bottom - gap,
  };
  const width = Math.max(0, Math.min(size.width, inner.right - inner.left));
  const height = size.height;

  const startX = rtl ? anchor.right - width : anchor.left;
  const endX = rtl ? anchor.left : anchor.right - width;
  const fits = (x) => x >= inner.left && x + width <= inner.right;
  let align = prefer === "end" ? "end" : "start";
  let x = align === "end" ? endX : startX;
  if (!fits(x)) {
    const other = align === "end" ? startX : endX;
    if (fits(other)) {
      align = align === "end" ? "start" : "end";
      x = other;
    }
  }
  x = Math.max(inner.left, Math.min(x, inner.right - width));

  const roomBelow = inner.bottom - (trigger.bottom + gap);
  const roomAbove = trigger.top - gap - inner.top;
  let side = "bottom";
  let maxHeight = null;
  if (height <= roomBelow) {
    side = "bottom";
  } else if (height <= roomAbove) {
    side = "top";
  } else {
    side = roomBelow >= roomAbove ? "bottom" : "top";
    maxHeight = Math.max(0, Math.floor(side === "bottom" ? roomBelow : roomAbove));
  }
  const shown = maxHeight === null ? height : Math.min(height, maxHeight);
  const y = side === "bottom" ? trigger.bottom + gap : trigger.top - gap - shown;

  const mid = (trigger.top + trigger.bottom) / 2;
  const anchorOut = mid < bounds.top || mid > bounds.bottom ||
    trigger.right < bounds.left || trigger.left > bounds.right;

  return { x, y, side, align, width, maxHeight, anchorOut };
}

/* Phase 130.1a — additive; nothing above changes.
   How far to scroll the page so a popover of `height` fits wholly below (or
   else above) its trigger inside `area`. 0 when it cannot fit either way or
   already fits. Positive scrolls down. */
export function revealDelta(trigger, height, area, gap = 8) {
  const top = area.top + gap;
  const bottom = area.bottom - gap;
  if (height + (trigger.bottom - trigger.top) + gap > bottom - top) return 0;
  const below = trigger.bottom + gap + height - bottom;   // scroll down by this
  const above = trigger.top - gap - height - top;         // negative: scroll up
  if (below <= 0 || above >= 0) return 0;                 // already fits a side
  const options = [];
  if (below > 0 && trigger.top - below >= top) options.push(Math.ceil(below));
  if (above < 0 && trigger.bottom - above <= bottom) options.push(Math.floor(above));
  if (!options.length) return 0;
  return options.reduce((a, b) => (Math.abs(b) < Math.abs(a) ? b : a));
}
