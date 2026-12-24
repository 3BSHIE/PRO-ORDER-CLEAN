import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { intersectRects, placePopover, revealDelta } from "../../../lib/popoverPlacement.js";

/* ── One picker open at a time ─────────────────────────────────────────────
   Every Branding picker (both colours, both fonts) claims this slot when it
   opens; claiming closes whichever one held it. */
let releaseCurrent = null;
function claimSlot(close) {
  if (releaseCurrent && releaseCurrent !== close) releaseCurrent();
  releaseCurrent = close;
  return () => { if (releaseCurrent === close) releaseCurrent = null; };
}

/* Under this width — or, Phase 130.1a, on a viewport too short to hold the
   picker beside its trigger (a landscape phone) — the picker is a bottom
   sheet rather than an anchored popover. */
export const SHEET_QUERY = "(max-width: 600px), (max-height: 520px)";

/**
 * AnchoredPopover — Phase 130.1. The shared shell for the Branding pickers.
 *
 * Same placement model as the image field's URL popover (Phase 130.0b,
 * src/lib/popoverPlacement.js): the usable area is the visible viewport ∩
 * the caller's `bounds` (Settings passes the band between its sticky header
 * and its save bar), the popover hangs from its trigger, flips above when
 * there is no room below, scrolls inside when neither side fits, and closes
 * if its trigger is scrolled out of the usable area.
 *
 * Phase 130.1a — `revealToFit`: when the picker fits in the usable band but
 * not on either side of its trigger where the trigger currently sits, the
 * page is scrolled ONCE, by the smallest amount, so it opens whole — no
 * scrollbar inside the picker and no plane clipped at the top. Only when the
 * band itself is too short does it fall back to a bounded height.
 * `contentScrolls`: the picker's own list is the one scroller (the font
 * list), so a bounded height shrinks the list instead of adding a second
 * scrollbar around it. Escape and a press
 * outside close it and hand focus back to the trigger; Escape is taken in
 * the capture phase so a dialog behind it never hears that press.
 */
export default function AnchoredPopover({
  anchorRef,
  bounds,
  onClose,
  className = "",
  role = "dialog",
  labelledBy,
  label,
  id,
  children,
  onKeyDown,
  revealToFit = false,
  contentScrolls = false,
}) {
  const revealed = useRef(false);
  const popRef = useRef(null);
  const [host, setHost] = useState(null);
  const [sheet, setSheet] = useState(() =>
    typeof window !== "undefined" && window.matchMedia ? window.matchMedia(SHEET_QUERY).matches : false
  );

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    setHost(anchor?.closest('[role="dialog"]') || anchor?.closest(".restaurant-theme") || document.body);
  }, [anchorRef]);

  useEffect(() => {
    if (!window.matchMedia) return undefined;
    const mq = window.matchMedia(SHEET_QUERY);
    const on = () => setSheet(mq.matches);
    mq.addEventListener?.("change", on);
    return () => mq.removeEventListener?.("change", on);
  }, []);

  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; }, [onClose]);
  useEffect(() => claimSlot(() => closeRef.current?.()), []);

  const place = useCallback(() => {
    const pop = popRef.current;
    const anchor = anchorRef.current;
    if (!pop || !anchor || !host) return true;
    if (sheet) {
      pop.style.left = ""; pop.style.top = ""; pop.style.maxHeight = ""; pop.style.maxWidth = "";
      pop.dataset.side = "sheet";
      return true;
    }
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
    pop.style.left = "0px";
    pop.style.top = "0px";
    pop.style.maxWidth = `${Math.max(0, area.right - area.left - gap * 2)}px`;
    pop.style.maxHeight = "";
    pop.style.overflowY = "";
    let origin = pop.getBoundingClientRect();
    let rect = anchor.getBoundingClientRect();
    const rtl = getComputedStyle(anchor).direction === "rtl";
    const compute = () => placePopover({
      anchor: rect,
      trigger: rect,
      size: { width: origin.width, height: origin.height },
      bounds: area,
      rtl,
      prefer: "start",
      gap,
    });
    let p = compute();
    if (p.maxHeight !== null && revealToFit && !revealed.current) {
      revealed.current = true;
      const delta = revealDelta(rect, origin.height, area, gap);
      if (delta !== 0) {
        window.scrollTo({ top: window.scrollY + delta, behavior: "instant" });
        origin = pop.getBoundingClientRect();
        rect = anchor.getBoundingClientRect();
        p = compute();
      }
    }
    if (p.maxHeight !== null) {
      pop.style.maxHeight = `${p.maxHeight}px`;
      pop.style.overflowY = contentScrolls ? "hidden" : "auto";
    }
    pop.dataset.side = p.side;
    pop.style.left = `${p.x - origin.left}px`;
    pop.style.top = `${p.y - origin.top}px`;
    return !p.anchorOut;
  }, [anchorRef, host, bounds, sheet, revealToFit, contentScrolls]);

  useLayoutEffect(() => { place(); });

  useEffect(() => {
    if (!host) return undefined;
    let frame = 0;
    const inside = (node) => popRef.current?.contains(node) || anchorRef.current?.contains(node);
    const giveBack = () => anchorRef.current?.focus({ preventScroll: true });
    const follow = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (place()) return;
        const hadFocus = popRef.current?.contains(document.activeElement);
        closeRef.current?.();
        if (hadFocus) giveBack();
      });
    };
    const vv = window.visualViewport;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(follow);
    ro?.observe(document.documentElement);
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      closeRef.current?.();
      giveBack();
    };
    const onDown = (e) => {
      if (inside(e.target)) return;
      if (e.target instanceof Element && e.target.classList.contains("modal__overlay")) e.stopPropagation();
      closeRef.current?.();
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) giveBack();
      }, 0);
    };
    const onFocus = (e) => { if (!inside(e.target)) closeRef.current?.(); };
    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    vv?.addEventListener("resize", follow);
    vv?.addEventListener("scroll", follow);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("focusin", onFocus, true);
    return () => {
      cancelAnimationFrame(frame);
      ro?.disconnect();
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      vv?.removeEventListener("resize", follow);
      vv?.removeEventListener("scroll", follow);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("focusin", onFocus, true);
    };
  }, [host, place, anchorRef]);

  if (!host) return null;
  return createPortal(
    <>
      {sheet && <div className="stp-pop__scrim" aria-hidden="true" />}
      <div
        ref={popRef}
        id={id}
        className={`stp-pop ${sheet ? "stp-pop--sheet" : ""} ${contentScrolls ? "stp-pop--list" : ""} ${className}`.trim()}
        role={role}
        aria-labelledby={labelledBy}
        aria-label={labelledBy ? undefined : label}
        onKeyDown={onKeyDown}
      >
        {children}
      </div>
    </>,
    host
  );
}

