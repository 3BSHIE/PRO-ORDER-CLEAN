import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { SearchX, ShoppingBag, UtensilsCrossed } from "lucide-react";
import Topbar from "../../../components/layout/Topbar.jsx";
import Button from "../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../components/brand/BrandMarkStatic.jsx";
import LanguageSwitcher from "../../../components/i18n/LanguageSwitcher.jsx";
import MenuSearchField from "../../../components/menu/MenuSearchField.jsx";
import CategoryTab from "../../../components/menu/CategoryTab.jsx";
import RestaurantIdentity from "./RestaurantIdentity.jsx";
import TableBadge from "./TableBadge.jsx";
import MenuCover from "./MenuCover.jsx";
import RestaurantInfo from "./RestaurantInfo.jsx";
import ZaatarEntry from "../ai/ZaatarEntry.jsx";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { getLocalizedText, localizedVariants } from "../../../lib/localizedContent.js";
import { isCategoryVisibleNow } from "../../../lib/categoryVisibility.js";
import { prefersReducedMotion } from "../../../lib/motion.js";

/**
 * MenuChrome — Phase 130.1c.
 *
 * The guest menu's presentational chrome — topbar, compact identity bar,
 * expanded header, search with its collapse sentinel, category strip and
 * section bar — and the scroll behaviour that drives it, moved out of
 * CustomerMenuScreen so the live menu and Settings' Preview Experience render
 * the SAME markup with the SAME rules. There is one copy of the sticky
 * structure, not a look-alike in the preview.
 *
 * Nothing here reads or writes data. Every live concern — the session, the
 * table, the cart, staff calls, the AI conversation — stays in
 * CustomerMenuScreen and arrives as props (handlers, or a ready-made node for
 * the assistance control), so the preview can pass inert stand-ins and mount
 * no live hook.
 *
 * REALM-AWARE. The preview renders this tree into a same-origin iframe through
 * a portal, so `window` and `document` here would be the Admin page, not the
 * page being scrolled. Every lookup goes through the realm of the rendered
 * nodes (ownerDocument / defaultView): scroll position, scrollTo, the
 * topbar's measured height, the CSS-declared bar height, getElementById,
 * activeElement, requestAnimationFrame, and IntersectionObserver — whose root
 * is set to that document when it is not this one, because an implicit-root
 * observer would measure against the top-level viewport instead. On the live
 * menu the realm IS this window and every call is the one it always was.
 */

/* ── Pure menu derivations (one rule for both surfaces) ─────────────────── */

/** Categories a guest may see right now, the Special Category leading.
    Phase 113.0 — applied after availability, so Special is never a way around
    it, and to the one list every consumer derives from. */
export function visibleMenuCategories(allCategories, timeZone) {
  const visible = allCategories.filter((c) => isCategoryVisibleNow(c, { timeZone }));
  const at = visible.findIndex((c) => c.isSpecial);
  if (at <= 0) return visible;
  return [visible[at], ...visible.slice(0, at), ...visible.slice(at + 1)];
}

/** Items of visible categories, searched across every language a field holds
    (Phase 97.7 §29) and across category names, in menu order. */
export function filterMenuItems(allItems, categories, query) {
  const catOrder = Object.fromEntries(categories.map((c) => [c.id, c.sortOrder]));
  const catNames = Object.fromEntries(
    categories.map((c) => [c.id, localizedVariants(c.name).map((n) => n.toLowerCase())])
  );
  const visibleCategoryIds = new Set(categories.map((c) => c.id));
  let items = allItems.filter((i) => visibleCategoryIds.has(i.categoryId));
  const q = query.trim().toLowerCase();
  if (q) {
    const matches = (value) =>
      localizedVariants(value).some((text) => text.toLowerCase().includes(q));
    items = items.filter(
      (i) =>
        matches(i.name) ||
        matches(i.description) ||
        (catNames[i.categoryId] || []).some((n) => n.includes(q))
    );
  }
  return items.sort((a, b) => {
    const cd = (catOrder[a.categoryId] || 99) - (catOrder[b.categoryId] || 99);
    return cd !== 0 ? cd : (a.sortOrder || 0) - (b.sortOrder || 0);
  });
}

/* ── Realm helpers ──────────────────────────────────────────────────────── */

function realmOf(...nodes) {
  const node = nodes.find(Boolean);
  const doc = node?.ownerDocument || document;
  return { doc, win: doc.defaultView || window };
}

/* An observer whose root is the realm's own viewport. */
function observerIn(doc, win, callback, options) {
  const IO = win.IntersectionObserver;
  if (typeof IO === "undefined") return null;
  return new IO(callback, win === window ? options : { ...options, root: doc });
}

/**
 * Phase 73 §12 — bring a just-selected chip fully into the horizontal strip.
 * `inline:"nearest"` leaves a fully visible chip where it is, and
 * `block:"nearest"` keeps the page from scrolling vertically. Reduced motion
 * gets an instant move.
 */
function revealChip(el) {
  if (!el?.scrollIntoView) return;
  el.scrollIntoView({
    behavior: prefersReducedMotion() ? "auto" : "smooth",
    inline: "nearest",
    block: "nearest",
  });
}

/* ── The scroll behaviour ───────────────────────────────────────────────── */

/**
 * useMenuChrome — the collapsible header, the active-category observer, the
 * category jump and the home shortcut. Pure UI state: no data, no storage.
 *
 * @param {object}  args
 * @param {Array}   args.categories  the visible categories, in display order
 * @param {boolean} args.isSearching a query is active (sections are replaced)
 * @param {number}  args.contentKey  changes when the rendered sections change
 */
export function useMenuChrome({ categories, isSearching, contentKey }) {
  const [activeCategory, setActiveCategory] = useState(null); // null = none yet

  /* Phase 113.0 §14–§22 — the smart collapsible header. The expanded header
     scrolls away in the normal flow (nothing reflows, nothing jumps); the
     compact identity bar is position:fixed, outside the flow, and appears once
     the expanded header has passed behind the topbar. The category strip
     stays one sticky element whose top moves only by the bar's declared
     height (--menu-idbar-h, one source for the CSS and the measurement). */
  const sentinelRef = useRef(null);
  const idBarRef = useRef(null);
  const catNavRef = useRef(null);
  /* The two visual instances of ONE search control (Phase 113.1). */
  const expandedSearchRef = useRef(null);
  const compactSearchRef = useRef(null);
  const [headerCompact, setHeaderCompact] = useState(false);
  const compactRef = useRef(false);
  useEffect(() => { compactRef.current = headerCompact; }, [headerCompact]);

  const realm = useCallback(
    () => realmOf(sentinelRef.current, idBarRef.current, catNavRef.current),
    []
  );

  const spyPausedUntil = useRef(0);
  /* The pending settle frame of a jump, with the realm that scheduled it, so
     it can be cancelled on unmount and when a new jump starts. */
  const settle = useRef({ id: 0, win: null });
  const cancelSettle = () => {
    const { id, win } = settle.current;
    if (id && win) win.cancelAnimationFrame(id);
    settle.current = { id: 0, win: null };
  };
  useEffect(() => cancelSettle, []);

  /* A category hidden underneath the guest (staff toggled it, or its
     schedule ended) drops the highlight rather than underlining nothing. */
  const activeKnown = categories.some((c) => c.id === activeCategory);
  useEffect(() => {
    if (activeCategory && !activeKnown) setActiveCategory(null);
  }, [activeCategory, activeKnown]);

  /* The compact bar's height: measured while mounted, else as declared in
     CSS. Used when a jump starts from the expanded header — that jump is
     about to collapse it, so the landing has to leave room for it. */
  const idBarHeight = useCallback(() => {
    const live = idBarRef.current?.getBoundingClientRect().height;
    if (live) return live;
    try {
      const { doc, win } = realm();
      const px = parseFloat(win.getComputedStyle(doc.documentElement).getPropertyValue("--menu-idbar-h"));
      return Number.isFinite(px) ? px : 0;
    } catch {
      return 0;
    }
  }, [realm]);

  /* Phase 130.2a — the sticky stack follows the topbar's REAL height. The
     compact bar (fixed) and the category strip (sticky) used to sit at a
     hardcoded 61px, so any wrap of the topbar — a long label, a larger
     system font, browser zoom — slid the compact bar underneath it. The menu
     topbar is measured in its own document (the live page, or the preview's
     iframe) and published there as --menu-topbar-h, which the CSS reads with
     61px as the fallback; topbarH re-arms the collapse sentinel below. */
  const [topbarH, setTopbarH] = useState(0);
  useLayoutEffect(() => {
    const { doc, win } = realm();
    const bar = doc.querySelector(".topbar--menu");
    if (!bar) return undefined;
    const root = doc.documentElement;
    const apply = () => {
      const h = Math.round(bar.getBoundingClientRect().height);
      if (h <= 0) return;
      root.style.setProperty("--menu-topbar-h", `${h}px`);
      setTopbarH(h);
    };
    apply();
    const RO = win.ResizeObserver;
    const ro = typeof RO === "function" ? new RO(apply) : null;
    ro?.observe(bar);
    return () => {
      ro?.disconnect();
      root.style.removeProperty("--menu-topbar-h");
    };
  }, [realm]);

  /* Phase 99.0 — measured, never hardcoded: the topbar and the strip change
     height with the viewport and the language. The bar counts only while it
     is actually shown (Phase 113.1). */
  const stickyOffset = useCallback(() => {
    const { doc } = realm();
    const bar = doc.querySelector(".topbar--menu") || doc.querySelector(".topbar");
    const barH = bar ? bar.getBoundingClientRect().height : 61;
    const navH = catNavRef.current ? catNavRef.current.getBoundingClientRect().height : 0;
    const idH = compactRef.current && idBarRef.current
      ? idBarRef.current.getBoundingClientRect().height
      : 0;
    return barH + navH + idH;
  }, [realm]);

  /* Tap a category → scroll its section clear of the sticky stack. The strip
     updates at once and the observer is muted, then the tapped category is
     re-asserted once scrollY has held still for two frames (§23): an
     edge-triggered observer otherwise strands whichever section a long
     smooth scroll happened to cross last. */
  const jumpToCategory = useCallback((catId, el) => {
    setActiveCategory(catId);
    spyPausedUntil.current = Date.now() + 700;
    if (el) revealChip(el);
    const { doc, win } = realm();
    const target = doc.getElementById(`menu-cat-${catId}`);
    if (!target) return;
    const incomingBar = compactRef.current ? 0 : idBarHeight();
    const y = win.scrollY + target.getBoundingClientRect().top - stickyOffset() - incomingBar - 10;
    try {
      win.scrollTo({ top: Math.max(0, y), behavior: prefersReducedMotion() ? "auto" : "smooth" });
    } catch {
      win.scrollTo(0, Math.max(0, y));
    }

    cancelSettle();
    const deadline = Date.now() + 1800;
    let lastY = Number.NaN;
    let stillFor = 0;
    const step = () => {
      const now = Math.round(win.scrollY);
      stillFor = now === lastY ? stillFor + 1 : 0;
      lastY = now;
      if (stillFor >= 2 || Date.now() > deadline) {
        setActiveCategory(catId);
        spyPausedUntil.current = 0;
        settle.current = { id: 0, win: null };
        return;
      }
      settle.current = { id: win.requestAnimationFrame(step), win };
    };
    /* Long enough that the pause cannot expire before the settle does. */
    spyPausedUntil.current = Date.now() + 2000;
    settle.current = { id: win.requestAnimationFrame(step), win };
  }, [realm, stickyOffset, idBarHeight]);

  /* Phase 84 §5 — the PRO·ORDER mark on the Menu returns to the top of it:
     no reload, and the search, category, cart and session are untouched. */
  const scrollHome = useCallback(() => {
    const { win } = realm();
    try {
      win.scrollTo({ top: 0, behavior: prefersReducedMotion() ? "auto" : "smooth" });
    } catch {
      win.scrollTo(0, 0);
    }
  }, [realm]);

  /* Which section is the guest looking at? The top margin subtracts the
     sticky stack; the bottom margin makes it "the one at the top of the
     screen" rather than "any section on screen". */
  useEffect(() => {
    if (isSearching) return undefined;
    const { doc, win } = realm();
    const els = categories
      .map((c) => doc.getElementById(`menu-cat-${c.id}`))
      .filter(Boolean);
    if (!els.length) return undefined;

    const seen = new Set();
    const io = observerIn(doc, win,
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) seen.add(e.target.id);
          else seen.delete(e.target.id);
        });
        if (Date.now() < spyPausedUntil.current) return;
        const first = els.find((el) => seen.has(el.id));
        if (first && first.dataset.catId) {
          setActiveCategory(first.dataset.catId);
          return;
        }
        /* Nothing inside the band (the very top, or a gap between sections):
           the last section already passed above it, or the first. */
        const bandTop = stickyOffset() + 4;
        const passed = els.filter((el) => el.getBoundingClientRect().top < bandTop);
        const pick = passed.length ? passed[passed.length - 1] : els[0];
        if (pick && pick.dataset.catId) setActiveCategory(pick.dataset.catId);
      },
      { rootMargin: `-${Math.round(stickyOffset()) + 4}px 0px -62% 0px`, threshold: 0 }
    );
    if (!io) return undefined;
    els.forEach((el) => io.observe(el));
    return () => io.disconnect();
  }, [categories, isSearching, contentKey, stickyOffset, realm]);

  /* §20 — the collapse trigger is a zero-height sentinel at the end of the
     expanded header: compact once it has passed behind the topbar, expanded
     only when it comes back, near the true top — hysteresis for free.
     isSearching is a dependency because a search can hand over a different
     sentinel node (Phase 113.1, measured). */
  useEffect(() => {
    const el = sentinelRef.current;
    if (!el) return undefined;
    const { doc, win } = realmOf(el);
    const bar = doc.querySelector(".topbar--menu") || doc.querySelector(".topbar");
    const barH = bar ? Math.round(bar.getBoundingClientRect().height) : 61;
    const io = observerIn(doc, win,
      ([entry]) => setHeaderCompact(!entry.isIntersecting),
      { rootMargin: `-${barH}px 0px 0px 0px`, threshold: 0 }
    );
    if (!io) return undefined;
    io.observe(el);
    return () => io.disconnect();
  }, [isSearching, topbarH]);

  /* §3.2 — hand the caret over when the header changes state, only if the
     outgoing field had focus, with the same selection, in the same frame. */
  useLayoutEffect(() => {
    const from = headerCompact ? expandedSearchRef.current : compactSearchRef.current;
    const to   = headerCompact ? compactSearchRef.current : expandedSearchRef.current;
    if (!from || !to || from.ownerDocument.activeElement !== from) return;
    const start = from.selectionStart;
    const end = from.selectionEnd;
    /* Force the style recalculation so the incoming field is visible to
       focus() — measured: without it the collapse kept the outgoing focus. */
    void to.offsetHeight;
    to.focus({ preventScroll: true });
    try { to.setSelectionRange(start, end); } catch { /* type=search on some engines */ }
  }, [headerCompact]);

  /* Seed the first category so the strip never paints with no selection. */
  useEffect(() => {
    if (!isSearching && !activeCategory && categories.length) {
      setActiveCategory(categories[0].id);
    }
  }, [categories, isSearching, activeCategory]);

  return {
    activeCategory,
    headerCompact,
    jumpToCategory,
    scrollHome,
    sentinelRef,
    idBarRef,
    catNavRef,
    expandedSearchRef,
    compactSearchRef,
  };
}

/* ── Presentational pieces ──────────────────────────────────────────────── */

/**
 * The Menu's topbar. Phase 84 §4–§6: the static PRO·ORDER mark is a
 * wayfinding shortcut (22px art in a 44×44 target, theme-derived colour,
 * never animated). Phase 120.0: four controls, so the labels stay at every
 * width. `assistance` is the ready-made Call Staff control (the live one
 * owns staff-call state; the preview passes an inert stand-in).
 */
export function MenuTopbar({ onHome, assistance, onOrders, enabledLanguages }) {
  const { t } = useLanguage();
  return (
    <Topbar
      className="topbar--menu"
      left={
        <div className="menu-topbar-left">
          <button
            type="button"
            className="menu-home-btn"
            onClick={onHome}
            aria-label={t("common.backToMenu", "Back to menu")}
          >
            <BrandMarkStatic size={22} />
          </button>
        </div>
      }
      right={
        <div className="menu-topbar-right">
          {assistance}
          {/* No className: Button spreads ...rest after its own, so one would
              strip `btn btn--ghost btn--sm`. The label collapses on narrow
              phones (§36); aria-label keeps the name. */}
          <Button
            variant="ghost"
            size="sm"
            icon={ShoppingBag}
            onClick={onOrders}
            aria-label={t("customer.myOrders", "My Orders")}
            style={{ fontSize: 13 }}
          >
            <span className="menu-orders-label">
              {t("customer.myOrders", "My Orders")}
            </span>
          </Button>
          {/* Phase 84 §2 — renders nothing when one language is offered. */}
          <LanguageSwitcher variant="compact" enabled={enabledLanguages} />
        </div>
      }
    />
  );
}

/**
 * Phase 113.0–113.2 / 121.0 — the compact identity bar. position:fixed and
 * mounted for the whole session, SHOWN by a class, so the search inside it
 * never remounts and loses a half-typed query. Logo only where there is one
 * (the name returns as a constrained fallback), the same search control
 * shorter, and the compact Zaatar entry in the seat opposite.
 */
export function MenuIdBar({ chrome, logoUrl, restaurantName, query, onQueryChange, onAiOpen, zaatarEnabled = true }) {
  const { t } = useLanguage();
  const logoShown = (logoUrl || "").trim() !== "";
  const nameFallback = !logoShown && (restaurantName || "").trim() !== "";
  return (
    <div
      ref={chrome.idBarRef}
      className={`menu-idbar ${chrome.headerCompact ? "menu-idbar--shown" : ""}`}
    >
      <div className={`container menu-idbar__row ${nameFallback ? "menu-idbar__row--nologo" : ""} ${zaatarEnabled ? "" : "menu-idbar__row--noai"}`}>
        <RestaurantIdentity
          name={logoShown ? "" : restaurantName}
          logoUrl={logoUrl}
          variant="compact"
        />
        <MenuSearchField
          className="menu-idbar__search"
          inputRef={chrome.compactSearchRef}
          value={query}
          onChange={onQueryChange}
          placeholder={t("customer.searchMenuPlaceholder", "Search menu…")}
          ariaLabel={t("customer.searchMenuPlaceholder", "Search menu…")}
          clearLabel={t("customer.clearSearch", "Clear search")}
          iconSize={14}
          clearIconSize={14}
        />
        {/* Phase 130.2 — absent, not hidden, when the restaurant turns
            Zaatar off: the search takes the seat (see --noai). */}
        {zaatarEnabled && (
          <div className="menu-idbar__ai">
            <ZaatarEntry variant="compact" onOpen={onAiOpen} />
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * The expanded header: the saved cover behind it (Phase 130.0a), a page
 * title for assistive technology (Phase 110.3), the identity row with Zaatar
 * opposite (Phase 120.0 / 121.0), the table badge beside the greeting, and
 * Restaurant Info (Phase 81). `infoPreview` renders Restaurant Info's entry
 * point without its sheet (Settings preview).
 */
export function MenuHeader({
  settings,
  restaurantName,
  coverKey,
  coverVisible,
  onCoverVisibleChange,
  onAiOpen,
  tableNumber,
  guestName,
  infoPreview = false,
  zaatarEnabled = true,
}) {
  const { t } = useLanguage();
  return (
    <header className={`menu-header anim-identity-in${coverVisible ? " menu-header--cover" : ""}`}>
      <MenuCover key={coverKey} value={settings.coverImageUrl} onVisibleChange={onCoverVisibleChange} />
      <h1 className="sr-only">{t("customer.menuWord", "Menu")}</h1>
      <div className={`menu-header__idrow${zaatarEnabled ? "" : " menu-header__idrow--noai"}`}>
        <RestaurantIdentity name={restaurantName} logoUrl={settings.logoUrl} variant="hero" />
        {zaatarEnabled && (
          <div className="menu-header__ai">
            <ZaatarEntry variant="hero" onOpen={onAiOpen} />
          </div>
        )}
      </div>
      <div className="menu-header__context">
        <TableBadge variant="mini" number={tableNumber} className="anim-identity-in" />
        <div className="menu-header__lines">
          <p className="menu-header__meta">
            {t("customer.greeting", "Hi,")} <i>{guestName}</i>
          </p>
          <p className="menu-header__prompt">
            {t("customer.orderPrompt", "What would you like to order today?")}
          </p>
        </div>
      </div>
      <RestaurantInfo
        settings={settings}
        restaurantName={restaurantName}
        className="menu-header__info-btn"
        preview={infoPreview}
      />
    </header>
  );
}

/**
 * The expanded search field and, right after it, the collapse sentinel
 * (Phase 113.0 §20: zero height, no paint, no semantics). Exactly one search
 * field is reachable at a time (§3.2): the compact twin is visibility:hidden
 * while expanded, and this one leaves the tab order once it has scrolled away.
 */
export function MenuSearchBlock({ chrome, query, onQueryChange }) {
  const { t } = useLanguage();
  return (
    <>
      <MenuSearchField
        className="anim-rise"
        style={{ animationDelay: "80ms" }}
        inputRef={chrome.expandedSearchRef}
        tabIndex={chrome.headerCompact ? -1 : 0}
        value={query}
        onChange={onQueryChange}
        placeholder={t("customer.searchMenuPlaceholder", "Search menu…")}
        clearLabel={t("customer.clearSearch", "Clear search")}
      />
      <div ref={chrome.sentinelRef} className="menu-header-sentinel" aria-hidden="true" />
    </>
  );
}

/** Phase 99.0 §7 / 127.2 — the sticky category strip: navigation, not a
    filter. Hidden by the caller while searching. */
export function MenuCategoryNav({ chrome, categories }) {
  const { t, language } = useLanguage();
  return (
    <nav ref={chrome.catNavRef} className="menu-cats" aria-label={t("customer.menuWord", "Menu")}>
      <div className="cat-tabs">
        {categories.map((cat) => (
          <CategoryTab
            key={cat.id}
            label={getLocalizedText(cat.name, language)}
            imageUrl={cat.imageUrl}
            active={chrome.activeCategory === cat.id}
            special={Boolean(cat.isSpecial)}
            selection="current"
            onClick={(e) => chrome.jumpToCategory(cat.id, e.currentTarget)}
          />
        ))}
      </div>
    </nav>
  );
}

/** The list's label: "Menu · N items", or the result count while searching. */
export function MenuSectionBar({ title, count }) {
  return (
    <div className="menu-section-bar anim-rise" style={{ animationDelay: "160ms" }}>
      <h2 className="menu-section-title">{title}</h2>
      {count && <span className="menu-section-count">{count}</span>}
    </div>
  );
}

/* ── Menu unavailable — rare zero-products safety net (Phase 74 §44) ─────
   A deliberate state rather than a rendering failure, in the neutral/gold
   family because nothing has gone wrong. */
export function MenuUnavailable() {
  const { t } = useLanguage();
  return (
    <div className="menu-unavailable anim-rise" role="status">
      <span className="menu-unavailable__icon">
        <UtensilsCrossed size={26} strokeWidth={1.8} />
      </span>
      <h3 className="menu-unavailable__title">
        {t("customer.menuUnavailableTitle", "Menu temporarily unavailable")}
      </h3>
      <p className="menu-unavailable__sub">
        {t(
          "customer.menuUnavailableSub",
          "There are no items available to order right now. Please ask a staff member for assistance."
        )}
      </p>
    </div>
  );
}

/* ── Search empty state (Phase 73 §14 / 97.6 §4) ──────────────────────────
   "The menu HAS products, this query matched none" — kept apart from the
   no-products case. Without a query it is an empty category, not a failed
   search. The query keeps its own <strong> and is never translated. */
export function SearchEmpty({ query }) {
  const { t } = useLanguage();
  const hasQuery = !!query.trim();
  return (
    <div className="menu-search-empty anim-fade-in">
      <span className="menu-search-empty__icon">
        <SearchX size={26} strokeWidth={1.8} />
      </span>
      <h3 className="menu-search-empty__title">
        {hasQuery
          ? t("customer.noItemsFound", "No items found")
          : t("customer.noItemsInCategory", "No items available in this category right now")}
      </h3>
      {hasQuery && (
        <p className="menu-search-empty__sub">
          {t("customer.nothingMatched", "Nothing matched")}{" "}
          <strong>"{query.trim()}"</strong>.<br />
          {t("customer.tryDifferentWord", "Try a different word or browse by category.")}
        </p>
      )}
    </div>
  );
}
