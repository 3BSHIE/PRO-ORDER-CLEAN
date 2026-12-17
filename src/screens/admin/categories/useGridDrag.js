/**
 * useGridDrag — Phase 127.0. Reordering the Categories grid by its handles,
 * with a mouse, a finger or the keyboard, and dragging a category into or out
 * of the Special slot.
 *
 * ── WHY THERE IS NO LIBRARY ───────────────────────────────────────────────
 * The project has no drag-and-drop dependency (package.json: react,
 * react-dom, react-router-dom, lucide-react, qrcode.react, html2canvas,
 * jspdf). The native HTML5 drag API was rejected: it does not fire for touch
 * on iOS or Android, gives no control over the drag image, and has no
 * keyboard story. One grid with one handle per card is small enough that a
 * focused implementation on Pointer Events is less code than an adapter
 * around a framework would be, and adds nothing to the bundle.
 *
 * ── THE RULES IT KEEPS ────────────────────────────────────────────────────
 *   • Only the handle starts a drag. Edit, Delete, the product count and the
 *     availability control are ordinary buttons and never do.
 *   • The card tracks the pointer 1:1: every move writes one transform
 *     straight to the element. No React state changes while the pointer
 *     moves, and nothing is ever written to storage until the drop.
 *   • One drop is one call to onDrop, which makes at most one write.
 *     Escape, a cancelled pointer, a drop outside the grid, a resize or the
 *     tab being hidden all end the drag with no call at all.
 *   • The cards that make room move with a short ease-out transition (≤200
 *     ms), interruptible because it is a transition and not a keyframe.
 *     Under prefers-reduced-motion nothing animates; the card still follows
 *     the pointer, which is direct manipulation, not decoration.
 *   • Phase 127.2 — cards are no longer one fixed height (a schedule line
 *     makes a card taller than its neighbours), so a card that makes room by
 *     moving into a shorter row would hang over the row below it. While it
 *     stands in for that shorter cell its overflow is clipped (clip-path,
 *     which neither moves nor resizes anything, so the measured geometry
 *     stays true); the clip is removed when the drag ends.
 *   • Whatever happened — a write, a refusal, a cancel — every card settles
 *     with FLIP from where it was drawn to where the data now puts it. On a
 *     refused write that is "back where it started", so the grid can never
 *     show an order that storage does not have.
 *
 * ── GEOMETRY ──────────────────────────────────────────────────────────────
 * The grid's cells are measured once, when a drag starts, in DOCUMENT
 * coordinates (viewport + scroll). Edge auto-scroll therefore never
 * invalidates them. Cell 0 is the Special slot; ordinary position p is cell
 * p + 1. A position one past the last card (where the Special category can
 * be dropped at the very end) is extrapolated from the column and row pitch,
 * which also makes the arithmetic direction-agnostic: in Arabic the column
 * pitch is simply negative.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

const DRAG_THRESHOLD = 4; // px before a press on the handle becomes a drag
const SHIFT_MS = 180; // cards making room
const SETTLE_MS = 200; // FLIP after the drop
const EASE = "cubic-bezier(0.23, 1, 0.32, 1)";
const EDGE = 72; // auto-scroll band at the top and bottom of the viewport
const MAX_SCROLL_STEP = 16; // px per frame at the very edge

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function docRect(el) {
  const r = el.getBoundingClientRect();
  return { left: r.left + window.scrollX, top: r.top + window.scrollY, width: r.width, height: r.height };
}

/**
 * @param {object} options
 * @param {boolean} options.enabled         the session may reorder
 * @param {boolean} options.specialEnabled  the session may change the Special designation
 * @param {string[]} options.ordinaryIds    ordinary cards, in grid order
 * @param {string|null} options.specialId   the category in the Special slot
 * @param {boolean} options.rtl
 * @param {(drop: {id: string, source: "grid"|"special", target: {zone: "special"}|{zone: "grid", index: number}|null}) => void} options.onDrop
 * @param {(event: object) => void} options.onAnnounce
 */
export function useGridDrag({ enabled, specialEnabled, ordinaryIds, specialId, rtl, onDrop, onAnnounce }) {
  const cards = useRef(new Map()); // id → the element that moves
  const handles = useRef(new Map()); // id → its handle button
  const refFns = useRef(new Map());
  const gridRef = useRef(null);
  const slotRef = useRef(null);
  const indicatorRef = useRef(null);

  const live = useRef({});
  live.current = { enabled, specialEnabled, ordinaryIds, specialId, rtl, onDrop, onAnnounce };

  const session = useRef(null);
  const [drag, setDrag] = useState(null); // {id, source, keyboard} — for class names only
  const [settleTick, setSettleTick] = useState(0);
  const flip = useRef(null); // {rects: Map, refocus: string|null}

  /* Stable ref callbacks per id, so React does not detach and reattach them
     on every render. A remount (the Special card moving between the slot and
     the grid) calls the same function with null and then the new element. */
  const refFor = useCallback((kind, id) => {
    const key = `${kind}:${id}`;
    let fn = refFns.current.get(key);
    if (!fn) {
      const map = kind === "card" ? cards : handles;
      fn = (el) => {
        if (el) { map.current.set(id, el); return; }
        /* Detached. Checked once the commit has finished, because a remount
           attaches the new element after detaching the old one. */
        queueMicrotask(() => {
          const cur = map.current.get(id);
          if (cur && !cur.isConnected) map.current.delete(id);
        });
      };
      refFns.current.set(key, fn);
    }
    return fn;
  }, []);

  /* ── geometry ───────────────────────────────────────────────────────── */
  function measure(s) {
    const { ordinaryIds: ids } = live.current;
    for (const el of cards.current.values()) {
      el.style.transition = "none";
      el.style.transform = "";
      el.style.clipPath = "";
    }
    const cells = [slotRef.current ? docRect(slotRef.current) : null];
    for (const id of ids) {
      const el = cards.current.get(id);
      if (!el) return false;
      cells.push(docRect(el));
    }
    const first = cells[0] || cells[1];
    if (!first) return false;
    const tops = cells.filter(Boolean).map((r) => r.top);
    const cols = Math.max(1, tops.filter((t) => Math.abs(t - first.top) < 2).length);
    const gap = gridRef.current ? parseFloat(getComputedStyle(gridRef.current).rowGap) || 0 : 0;
    const base = cells[0] || { ...cells[1], left: cells[1].left - (cells[2] ? cells[2].left - cells[1].left : 0) };
    const colPitch = cols > 1 && cells[1] ? cells[1].left - base.left : 0;
    const rowPitch = cells[cols] && cells[cols].top !== base.top ? cells[cols].top - base.top : base.height + gap;
    const sample = cells[1] || base;
    s.geo = {
      cells,
      cols,
      grid: gridRef.current ? docRect(gridRef.current) : null,
      cell(c) {
        if (c < cells.length && cells[c]) return cells[c];
        const col = c % cols;
        const row = Math.floor(c / cols);
        return { left: base.left + col * colPitch, top: base.top + row * rowPitch, width: sample.width, height: sample.height };
      },
    };
    return true;
  }

  /** Ordinary positions this drag can land on, and the cell range keyboard moves may use. */
  function positionsFor(s) {
    const n = live.current.ordinaryIds.length;
    const count = s.source === "special" ? n + 1 : n;
    const slotAllowed = Boolean(s.geo.cells[0]) && (s.source === "special" || live.current.specialEnabled);
    return { count, minCell: slotAllowed ? 0 : 1, maxCell: count };
  }

  function targetAtPoint(s, px, py) {
    const { count } = positionsFor(s);
    const { geo } = s;
    const slot = geo.cells[0];
    const lastCell = geo.cell(count);
    const minX = Math.min(...geo.cells.filter(Boolean).map((r) => r.left), lastCell.left) - 56;
    const maxX = Math.max(...geo.cells.filter(Boolean).map((r) => r.left + r.width), lastCell.left + lastCell.width) + 56;
    const minY = Math.min(...geo.cells.filter(Boolean).map((r) => r.top)) - 56;
    const maxY = Math.max(lastCell.top + lastCell.height, ...geo.cells.filter(Boolean).map((r) => r.top + r.height)) + 56;
    if (px < minX || px > maxX || py < minY || py > maxY) return null;

    if (slot && px >= slot.left && px <= slot.left + slot.width && py >= slot.top && py <= slot.top + slot.height) {
      if (s.source === "special" || live.current.specialEnabled) return { zone: "special" };
    }
    let best = null;
    let bestD = Infinity;
    for (let p = 0; p < count; p++) {
      const r = geo.cell(p + 1);
      const d = Math.hypot(px - (r.left + r.width / 2), py - (r.top + r.height / 2));
      if (d < bestD) { bestD = d; best = p; }
    }
    return best === null ? null : { zone: "grid", index: best };
  }

  function sameTarget(a, b) {
    if (!a || !b) return a === b;
    return a.zone === b.zone && (a.zone === "special" || a.index === b.index);
  }

  /* ── what the grid shows for a target ───────────────────────────────── */
  function paint(s) {
    const { ordinaryIds: ids } = live.current;
    const { geo, target } = s;
    const animate = !s.reduce;
    ids.forEach((id, k) => {
      if (id === s.id) return;
      let p = k;
      if (target?.zone === "grid") {
        const j = target.index;
        if (s.source === "grid") {
          const i = s.from;
          if (j > i && k > i && k <= j) p = k - 1;
          else if (j < i && k >= j && k < i) p = k + 1;
        } else if (k >= j) {
          p = k + 1;
        }
      }
      const el = cards.current.get(id);
      if (!el) return;
      const from = geo.cell(k + 1);
      const to = geo.cell(p + 1);
      el.style.transition = animate ? `transform ${SHIFT_MS}ms ${EASE}, clip-path ${SHIFT_MS}ms ${EASE}` : "none";
      el.style.transform = p === k ? "" : `translate(${to.left - from.left}px, ${to.top - from.top}px)`;
      /* Taller than the cell it now stands in: clip the overflow (rule in
         the header). Always an inset() while dragging, so it can animate. */
      const overflow = p === k ? 0 : Math.max(0, from.height - to.height);
      el.style.clipPath = `inset(0 0 ${overflow}px 0 round var(--r-lg))`;
    });

    const slotEl = slotRef.current;
    if (slotEl) slotEl.classList.toggle("cg-slot--over", target?.zone === "special" && s.source === "grid");

    const ind = indicatorRef.current;
    if (ind && geo.grid) {
      if (target?.zone === "grid") {
        const r = geo.cell(target.index + 1);
        ind.style.width = `${r.width}px`;
        ind.style.height = `${r.height}px`;
        ind.style.transform = `translate(${r.left - geo.grid.left}px, ${r.top - geo.grid.top}px)`;
        ind.classList.add("cg-drop--on");
      } else {
        ind.classList.remove("cg-drop--on");
      }
    }
  }

  function moveDraggedTo(s, px, py) {
    const el = cards.current.get(s.id);
    if (!el) return;
    el.style.transition = "none";
    el.style.transform = `translate(${px - s.originX}px, ${py - s.originY}px)`;
  }

  function moveDraggedToTarget(s) {
    const el = cards.current.get(s.id);
    if (!el) return;
    const origin = s.source === "special" ? s.geo.cells[0] : s.geo.cell(s.from + 1);
    const dest = s.target?.zone === "special" ? s.geo.cells[0] : s.target ? s.geo.cell(s.target.index + 1) : origin;
    el.style.transition = s.reduce ? "none" : `transform ${SHIFT_MS}ms ${EASE}`;
    el.style.transform = `translate(${dest.left - origin.left}px, ${dest.top - origin.top}px)`;
  }

  /* ── start / finish ─────────────────────────────────────────────────── */
  function begin(s) {
    if (!measure(s)) return false;
    s.reduce = prefersReducedMotion();
    s.started = true;
    session.current = s;
    document.documentElement.classList.add(s.keyboard ? "cg-kbdrag" : "cg-dragging");
    window.addEventListener("resize", cancelFromOutside);
    document.addEventListener("visibilitychange", cancelFromOutside);
    if (!s.keyboard) window.addEventListener("keydown", onWindowKey, true);
    setDrag({ id: s.id, source: s.source, keyboard: Boolean(s.keyboard) });
    return true;
  }

  function teardown(s) {
    cancelAnimationFrame(s.scrollFrame);
    for (const el of cards.current.values()) el.style.clipPath = "";
    document.documentElement.classList.remove("cg-dragging", "cg-kbdrag");
    window.removeEventListener("resize", cancelFromOutside);
    document.removeEventListener("visibilitychange", cancelFromOutside);
    window.removeEventListener("keydown", onWindowKey, true);
    if (s.handleEl && s.pointerId != null && s.handleEl.hasPointerCapture?.(s.pointerId)) {
      try { s.handleEl.releasePointerCapture(s.pointerId); } catch { /* already released */ }
    }
    slotRef.current?.classList.remove("cg-slot--over");
    indicatorRef.current?.classList.remove("cg-drop--on");
  }

  /** Ends the drag. `commit` true hands the target to onDrop; false cancels. */
  function finish(commit) {
    const s = session.current;
    if (!s) return;
    session.current = null;
    if (!s.started) { teardown(s); return; }

    const rects = new Map();
    for (const [id, el] of cards.current) if (el.isConnected) rects.set(id, el.getBoundingClientRect());
    flip.current = { rects, refocus: s.keyboard ? s.id : null, reduce: s.reduce, dragged: s.id };
    teardown(s);

    const target = commit ? s.target : null;
    live.current.onAnnounce?.({ type: commit ? "drop" : "cancel", id: s.id, source: s.source, target, keyboard: s.keyboard });
    if (commit) live.current.onDrop({ id: s.id, source: s.source, target });
    setDrag(null);
    setSettleTick((n) => n + 1);
  }

  function cancelFromOutside() { finish(false); }

  function onWindowKey(e) {
    if (e.key === "Escape" && session.current?.started) {
      e.preventDefault();
      e.stopPropagation();
      finish(false);
    }
  }

  /* ── FLIP settle, after the render the drop caused ──────────────────── */
  useLayoutEffect(() => {
    const f = flip.current;
    if (!f) return;
    flip.current = null;
    const els = [...cards.current.entries()].filter(([, el]) => el.isConnected);
    for (const [, el] of els) {
      el.style.transition = "none";
      el.style.transform = "";
    }
    if (!f.reduce) {
      const moving = [];
      for (const [id, el] of els) {
        const before = f.rects.get(id);
        if (!before) continue;
        const after = el.getBoundingClientRect();
        const dx = before.left - after.left;
        const dy = before.top - after.top;
        if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
        el.style.transform = `translate(${dx}px, ${dy}px)`;
        if (id === f.dragged) el.setAttribute("data-settling", "");
        moving.push(el);
      }
      if (moving.length) {
        void gridRef.current?.offsetWidth; // commit the inverted positions before animating
        for (const el of moving) {
          el.style.transition = `transform ${SETTLE_MS}ms ${EASE}`;
          el.style.transform = "";
          const done = (ev) => {
            if (ev && ev.target !== el) return;
            el.style.transition = "";
            el.removeAttribute("data-settling");
            el.removeEventListener("transitionend", done);
          };
          el.addEventListener("transitionend", done);
          setTimeout(done, SETTLE_MS + 80);
        }
      }
    }
    if (f.refocus) handles.current.get(f.refocus)?.focus({ preventScroll: true });
  }, [settleTick]);

  /* Unmounting mid-drag (navigation away) ends it without a write. */
  useEffect(() => () => { if (session.current) finish(false); }, []);

  /* ── pointer ────────────────────────────────────────────────────────── */
  function onPointerDown(e, id, source) {
    const { enabled: on, specialEnabled: sp } = live.current;
    if (!on || session.current) return;
    if (source === "special" && !sp) return;
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    const handleEl = e.currentTarget;
    try { handleEl.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
    session.current = {
      id,
      source,
      from: source === "grid" ? live.current.ordinaryIds.indexOf(id) : -1,
      pointerId: e.pointerId,
      handleEl,
      startX: e.clientX,
      startY: e.clientY,
      started: false,
      keyboard: false,
      target: null,
    };
  }

  function update(s, cx, cy) {
    s.lastX = cx;
    s.lastY = cy;
    const px = cx + window.scrollX;
    const py = cy + window.scrollY;
    moveDraggedTo(s, px, py);
    const next = targetAtPoint(s, px, py);
    if (!sameTarget(next, s.target)) {
      s.target = next;
      paint(s);
    }
  }

  function autoScroll() {
    const s = session.current;
    if (!s || !s.started || s.keyboard) return;
    let step = 0;
    if (s.lastY < EDGE) step = -Math.ceil(((EDGE - s.lastY) / EDGE) * MAX_SCROLL_STEP);
    else if (s.lastY > window.innerHeight - EDGE) step = Math.ceil(((s.lastY - (window.innerHeight - EDGE)) / EDGE) * MAX_SCROLL_STEP);
    if (step) {
      const before = window.scrollY;
      window.scrollBy(0, step);
      if (window.scrollY !== before) update(s, s.lastX, s.lastY);
    }
    s.scrollFrame = requestAnimationFrame(autoScroll);
  }

  function onPointerMove(e) {
    const s = session.current;
    if (!s || s.keyboard || e.pointerId !== s.pointerId) return;
    if (!s.started) {
      if (Math.hypot(e.clientX - s.startX, e.clientY - s.startY) < DRAG_THRESHOLD) return;
      if (!begin(s)) { finish(false); return; }
      /* The card keeps the offset at which it was grabbed. */
      s.originX = s.startX + window.scrollX;
      s.originY = s.startY + window.scrollY;
      s.target = s.source === "special" ? { zone: "special" } : { zone: "grid", index: s.from };
      paint(s);
      s.scrollFrame = requestAnimationFrame(autoScroll);
    }
    update(s, e.clientX, e.clientY);
  }

  function onPointerUp(e) {
    const s = session.current;
    if (!s || s.keyboard || e.pointerId !== s.pointerId) return;
    finish(true);
  }

  function onPointerCancel(e) {
    const s = session.current;
    if (!s || s.keyboard || e.pointerId !== s.pointerId) return;
    finish(false);
  }

  /* ── keyboard ───────────────────────────────────────────────────────── */
  function announceMove(s) {
    const { count } = positionsFor(s);
    live.current.onAnnounce?.({ type: "move", id: s.id, source: s.source, target: s.target, total: count });
  }

  function onKeyDown(e, id, source) {
    const s = session.current;
    const pick = e.key === " " || e.key === "Enter";

    if (!s) {
      if (!pick || !live.current.enabled) return;
      if (source === "special" && !live.current.specialEnabled) return;
      e.preventDefault();
      const next = {
        id,
        source,
        from: source === "grid" ? live.current.ordinaryIds.indexOf(id) : -1,
        keyboard: true,
        handleEl: e.currentTarget,
        target: source === "special" ? { zone: "special" } : { zone: "grid", index: live.current.ordinaryIds.indexOf(id) },
      };
      if (!begin(next)) { session.current = null; return; }
      live.current.onAnnounce?.({ type: "pick", id, source, target: next.target, total: positionsFor(next).count });
      return;
    }
    if (!s.keyboard || s.id !== id) return;

    if (pick) { e.preventDefault(); finish(true); return; }
    if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); finish(false); return; }
    if (e.key === "Tab") { finish(false); return; }

    const { minCell, maxCell } = positionsFor(s);
    const cell = s.target?.zone === "special" ? 0 : s.target.index + 1;
    const { rtl } = live.current;
    const cols = s.geo.cols;
    let nextCell = null;
    if (e.key === "ArrowRight") nextCell = cell + (rtl ? -1 : 1);
    else if (e.key === "ArrowLeft") nextCell = cell + (rtl ? 1 : -1);
    else if (e.key === "ArrowDown") nextCell = cell + cols;
    else if (e.key === "ArrowUp") nextCell = cell - cols;
    else if (e.key === "Home") nextCell = minCell;
    else if (e.key === "End") nextCell = maxCell;
    if (nextCell === null) return;
    e.preventDefault();
    nextCell = Math.max(minCell, Math.min(maxCell, nextCell));
    if (nextCell === cell) return;
    s.target = nextCell === 0 ? { zone: "special" } : { zone: "grid", index: nextCell - 1 };
    paint(s);
    moveDraggedToTarget(s);
    announceMove(s);
  }

  function onBlur(id) {
    const s = session.current;
    if (s && s.keyboard && s.id === id) finish(false);
  }

  function handleProps(id, source) {
    return {
      ref: refFor("handle", id),
      onPointerDown: (e) => onPointerDown(e, id, source),
      onPointerMove,
      onPointerUp,
      onPointerCancel,
      onLostPointerCapture: (e) => {
        const s = session.current;
        if (s && !s.keyboard && e.pointerId === s.pointerId && s.started) finish(false);
      },
      onKeyDown: (e) => onKeyDown(e, id, source),
      onBlur: () => onBlur(id),
    };
  }

  return {
    drag,
    gridRef,
    slotRef,
    indicatorRef,
    cardRef: (id) => refFor("card", id),
    handleProps,
  };
}
