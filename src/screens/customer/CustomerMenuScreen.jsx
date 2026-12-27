import {
  useState, useMemo, useCallback, useEffect, useRef,
  useSyncExternalStore,
} from "react";
import { ShoppingCart, Clock } from "lucide-react";
import Topbar  from "../../components/layout/Topbar.jsx";
import Logo    from "../../components/brand/Logo.jsx";
import ItemDetailsModal from "./components/ItemDetailsModal.jsx";
import { GroupedView, ItemGrid } from "./components/ProductCard.jsx";
import AiChatOverlay from "./ai/AiChatOverlay.jsx";
import { useAiChat } from "../../lib/aiChat.js";
import { DEV_FLAG_AI_RECS, readFlag, subscribeFlags } from "../../lib/devFlags.js";
/* Phase 121.4 — the layout comparison prototype and its dev-only switch.
   Both are referenced ONLY under import.meta.env.DEV below, which Vite
   replaces with the literal false, so the branch folds to the shipping
   overlay and Rollup drops these two modules (and their CSS) from a
   production build. */
import { devPreviewIds } from "../../lib/aiRecommendations.js";
import AssistanceButton from "./components/AssistanceButton.jsx";
import { resolveEnabledLanguages } from "../../i18n/language.js";
import CustomerFooter     from "./components/CustomerFooter.jsx";
import RestaurantClosedNotice from "./components/RestaurantClosedNotice.jsx";
import {
  useMenuChrome, visibleMenuCategories, filterMenuItems,
  MenuTopbar, MenuIdBar, MenuHeader, MenuSearchBlock, MenuCategoryNav,
  MenuSectionBar, MenuUnavailable, SearchEmpty,
} from "./components/MenuChrome.jsx";
import { useLanguage } from "../../i18n/useLanguage.js";
import { formatItemCount, formatResultCount } from "../../i18n/counts.js";
import { resolveCustomerAccess } from "../../lib/tableData.js";
import InvalidAccessView from "./components/InvalidAccessView.jsx";
import { getCustomerSession } from "../../lib/customerSession.js";
import useScrollToTopOnEnter from "../../lib/useScrollToTopOnEnter.js";
import {
  getCustomerCart, addCartItem,
  getCartTotal, getCartItemCount,
} from "../../lib/customerCart.js";
import { useMenuData } from "../../lib/useMenuData.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { usePrepTime } from "../../lib/usePrepTime.js";
import { useAcceptingOrders } from "../../lib/useAcceptingOrders.js";
import { fmtPrice } from "../../lib/format.js";
import { buildCartLine } from "../../lib/cartLine.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";
import { resolveZaatarEnabled } from "../../lib/zaatarAvailability.js";

/* Stable identity, so an unchanged "no recommendations" never re-renders
   the assistant. */
const NO_RECOMMENDATIONS = [];

/* ── Price formatter ─────────────────────────────────────────────────────── */

/* ═══════════════════════════════════════════════════════════════════════════
   CustomerMenuScreen — Phase 12

   Guards (unchanged since Phase 3):
     • QR token must be valid → else InvalidView
     • Customer session must exist → else redirect to onboarding

   Cart state (Phase 7, unchanged):
     • Real cart state, persisted in sessionStorage via src/lib/customerCart.js
     • "Add to cart" in ItemDetailsModal creates/merges a real cart line

   Cart page (Phase 8, unchanged):
     • Floating cart button (FAB) navigates to the real cart page

   What's new in Phase 12:
     • "My Orders" button is no longer disabled — it navigates to the real
       My Orders page (/r/:slug/table/:token/orders).

   NOT built yet: admin dashboard, kitchen board, backend,
   customer status-update controls, feedback/rating.
   ═══════════════════════════════════════════════════════════════════════ */

export default function CustomerMenuScreen({
  restaurantSlug,
  qrToken,
  onBackToAccess,
  onViewCart,
  onViewOrders,
}) {
  /* Phase 110.2 — the menu now opens at the top of the menu.
     Measured at 320x480 with the cart holding five lines: the cart sits at
     scrollY 1111, tapping "Add more items" mounted this screen and the
     document kept 1111, so the guest arrived in the middle of a category
     with no idea which one. The position carried over is the CART's, not a
     remembered menu position, so there is nothing to preserve by keeping
     it. Mount is the only trigger: opening an item, searching, choosing a
     category and switching language all keep this screen mounted, so none
     of them moves the guest. Same hook and same reasoning as the cart in
     Phase 97.3 — see useScrollToTopOnEnter for the measured cause. */
  useScrollToTopOnEnter();

  /* Phase 93.1 — the session is read FIRST and handed to the resolver, so an
     already-established guest is recognised before the URL's token is judged.
     resolveCustomerAccess falls back to resolveTableAccess for everyone
     else, so first entry, a bad token and an inactive table all behave
     exactly as before. */
  const session = getCustomerSession();
  const result  = resolveCustomerAccess(restaurantSlug, qrToken, session);
  const { t } = useLanguage();
  const { settings } = useSettingsData(restaurantSlug);

  /* Phase 93.1 — identity by tableId, not by token.
     The old comparison (session.qrToken === qrToken) made the entry
     credential the permanent key to the journey: regenerate the QR and the
     guest at the table stopped matching their own session. tableId is stable
     across regeneration and is exactly as strict — a session for one table
     still cannot satisfy another table's URL, because `result.table` is
     whichever table the URL actually resolved to.

     Sessions created before this phase may predate tableId; those fall back
     to the original token comparison rather than being locked out (§13). */
  const sessionMatchesTable = session
    ? session.tableId
      ? session.tableId === result.table?.id
      : session.qrToken === qrToken
    : false;

  const hasValidSession =
    result.ok &&
    session &&
    sessionMatchesTable &&
    session.restaurantSlug === restaurantSlug &&
    !!session.customerName;

  useEffect(() => {
    if (result.ok && !hasValidSession) onBackToAccess();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* Gate 1: invalid QR */
  if (!result.ok) {
    return (
      <>
        <Topbar
          left={<Logo variant="icon" size="nav" />}
          right={<span className="badge badge--canceled">{t("common.qrAccess", "QR access")}</span>}
        />
        <main className="container">
          <InvalidAccessView
            reason={result.reason}
            /* Phase 90 §3 — resolveCustomerAccess carries the restaurant on the
               token and inactive failures, so the recovery screen can name the
               venue instead of being anonymous. Five screens were dropping it
               on the floor. */
            restaurantName={result.restaurant?.name}
            restaurantSlug={restaurantSlug}
          />
        </main>
      </>
    );
  }

  /* Gate 2: redirect in progress */
  if (!hasValidSession) return null;

  const effectiveRestaurant = { ...result.restaurant, name: restaurantDisplayName(settings, result.restaurant.name) };

  return (
    <MenuShell
      restaurant={effectiveRestaurant}
      table={result.table}
      session={session}
      onBackToAccess={onBackToAccess}
      onViewCart={onViewCart}
      onViewOrders={onViewOrders}
    />
  );
}

/* ── Menu Shell ──────────────────────────────────────────────────────────── */
function MenuShell({ restaurant, table, session, onBackToAccess, onViewCart, onViewOrders }) {
  const [searchQuery,    setSearchQuery]    = useState("");
  /* Phase 97.7 — `language` is the CUSTOMER language, and it is what resolves
     merchant-authored text (category and product names). System copy keeps
     going through t(). */
  const { t, language } = useLanguage();
  const { categories: allCategories, items: allMenuItems, customLabels } = useMenuData(restaurant.slug);
  /* Phase 121.0 — one conversation per customer session, scoped to this
     restaurant and table. No model, no request, no key: see lib/aiChat.js. */
  const ai = useAiChat({
    restaurantSlug: restaurant.slug,
    tableId: table.id,
    sessionStartedAt: session.startedAt,
  });
  /* Phase 26 — live Busy Mode flag, so a guest already sitting on the menu
     sees the notice appear when staff flip it, without reloading. */
  const { busyModeEnabled } = usePrepTime(restaurant.slug);
  /* Phase 79 — whether the restaurant is taking NEW orders at all. Entirely
     independent of Busy Mode above: that one only ever changes the estimate,
     this one decides whether there is anything to estimate. The hook carries
     its own poll and clock tick, so an Admin flipping the mode in another tab
     and an auto-mode window simply closing both reach this screen without a
     reload. */
  /* Phase 90 §8/§9 — the REASON comes through now, not just the verdict, so
     the notice can tell a shut restaurant apart from a paused one. */
  const { accepting: acceptingOrders, reason: acceptingReason } =
    useAcceptingOrders(restaurant.slug);
  /* Phase 28 — the restaurant's own timezone drives schedule evaluation, not
     the guest's device clock (a tourist's phone on the wrong timezone must
     not see a different menu than the table next to them). */
  const { settings } = useSettingsData(restaurant.slug);
  /* Phase 130.0a — true only while the saved cover photo is actually shown
     behind the welcome area (see MenuCover). */
  const [coverVisible, setCoverVisible] = useState(false);

  /* Phase 84 §2 — the strip's language control offers only what the
     restaurant enables, using the same shared resolver every other customer
     surface uses. Phase 82.1's language rules are consumed here, not
     duplicated. */
  const enabledLanguages = resolveEnabledLanguages(settings.languagesEnabled);

  /* ONE shared clock for every scheduled category, not one timer per
     category. Schedules only have minute resolution, so a 30s tick is more
     than precise enough to retire a category within moments of its boundary
     while staying cheap. */
  const [visibilityTick, setVisibilityTick] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setVisibilityTick(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);

  /* Categories the guest is allowed to see right now. Everything downstream
     — chips, grouped sections, the flat grid, and search — derives from this
     one list (Phase 28), and the Special Category leads (Phase 113.0). The
     rule lives in MenuChrome so Settings' preview applies the same one. */
  const categories = useMemo(
    () => visibleMenuCategories(allCategories, settings.timeZone),
    // visibilityTick is an intentional dependency: it is what re-evaluates
    // schedules for a menu that is already open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [allCategories, settings.timeZone, visibilityTick]
  );
  /* Item details modal state */
  const [selectedItem,  setSelectedItem]  = useState(null);

  /* Cart state — loaded from sessionStorage on mount, kept in sync via customerCart.js */
  const [cart, setCart] = useState(() => getCustomerCart());

  /* Phase 73 §23/§24 — the "Added to cart" toast is gone and nothing replaces
     it. The Cart FAB is now the acknowledgement: it already shows the count
     and the running total, which is strictly more information than the toast
     carried, and it lives where the guest goes next.

     fabVisibleRef records whether the FAB was on screen at the moment of the
     add. §25 forbids stacking its entrance and its acknowledgement, so the
     first item of an empty cart plays the entrance ONLY, and every later add
     plays the acknowledgement ONLY. A ref rather than the `cart` state
     because handleAddToCart is memoised with no deps and would otherwise
     close over a stale count. */
  const [fabAck, setFabAck] = useState(false);
  const fabVisibleRef = useRef(false);

  const cartCount = getCartItemCount(cart);
  const cartTotal = getCartTotal(cart);
  const hasCartItems = cartCount > 0;

  /* Derived: filtered + sorted items, from the live categories/items
     (Phase 21) so Admin edits show up without a reload. Every list on this
     screen is gated by category visibility (Phase 28); search matches every
     language a field holds (Phase 97.7 §29). The strip is navigation, not a
     filter (Phase 99.0 §10). One rule, shared with the Settings preview. */
  const filteredItems = useMemo(
    () => filterMenuItems(allMenuItems, categories, searchQuery),
    [searchQuery, categories, allMenuItems]
  );

  const isSearching  = searchQuery.trim().length > 0;
  const showGrouped  = !isSearching;

  /* Phase 74 §44/§45 — is there anything at all to order right now?
     Counted BEFORE the category filter and the search query, so this is
     genuinely "this restaurant currently has no available products" and
     never "your search matched nothing" — those stay two separate states
     with two separate treatments (§45). */
  const hasAnyAvailableItem = useMemo(() => {
    const visibleCategoryIds = new Set(categories.map((c) => c.id));
    return allMenuItems.some((i) => visibleCategoryIds.has(i.categoryId));
  }, [categories, allMenuItems]);

  /* ── Phase 99.0 / 113.0 — category navigation and the collapsible header ──
     The measured sticky offsets, the active-category observer, the jump with
     its settle, the compact threshold, the caret hand-over and the home
     shortcut live in useMenuChrome (components/MenuChrome.jsx), unchanged in
     behaviour, so the Settings preview runs the same code against its own
     frame instead of a copy. */
  const chrome = useMenuChrome({
    categories,
    isSearching,
    contentKey: filteredItems.length,
  });

  /* ── Phase 130.2 — Zaatar availability ────────────────────────────────
     The restaurant's committed settings.zaatarEnabled, read through the
     one resolver (absent → shown). The chat hook stays mounted either way
     (no conditional hooks, no new storage writes, the same session's
     conversation kept): only the entries, the opener and the overlay are
     gated. Turned off while the chat is open, the overlay closes the normal
     way (its scroll lock releases with it) and focus moves to the menu's
     Home control, which is always present, instead of the vanished entry. */
  const zaatarOn = resolveZaatarEnabled(settings.zaatarEnabled);
  const zaatarOnRef = useRef(zaatarOn);
  zaatarOnRef.current = zaatarOn;
  const aiOpen = ai.open;
  const aiClose = ai.close;
  const openZaatar = useCallback(() => {
    if (zaatarOnRef.current) aiOpen();
  }, [aiOpen]);
  const zaatarGateClosedRef = useRef(false);
  useEffect(() => {
    if (zaatarOn || !ai.isOpen) return;
    zaatarGateClosedRef.current = true;
    aiClose();
  }, [zaatarOn, ai.isOpen, aiClose]);
  /* Runs in the commit where the panel reports closed, after the panel's own
     cleanup has tried (and, with its opener gone, failed) to return focus.
     The panel may still be animating out with focus inside it, so focus is
     moved now rather than waiting for a frame that a later render could
     cancel. Nothing is moved when focus already sits somewhere live. */
  useEffect(() => {
    if (ai.isOpen || !zaatarGateClosedRef.current) return;
    zaatarGateClosedRef.current = false;
    const el = document.activeElement;
    const lost = !el || el === document.body || !el.isConnected || !!el.closest?.('[role="dialog"]');
    if (lost) document.querySelector(".menu-home-btn")?.focus({ preventScroll: true });
  }, [ai.isOpen]);

  /* Phase 43 — both counted labels go through the shared formatters so each
     language picks its own shape. The category branch is untouched: the
     name is Admin-entered content, not UI copy. */
  const sectionTitle = isSearching
    ? formatResultCount(t, filteredItems.length, searchQuery.trim())
    : t("customer.menuWord", "Menu");
  const sectionCount = isSearching
    ? null
    : formatItemCount(t, filteredItems.length);

  /* Open the modal for any tapped item (available or not) */
  const handleOpenItem = useCallback((item) => setSelectedItem(item), []);
  const handleCloseModal = useCallback(() => setSelectedItem(null), []);

  /* ── Phase 121.2 §6 — the development-only recommendation preview ───
     Real dishes from THIS menu, handed over as IDs so they travel the same
     path a model answer would and are resolved against the live menu on the
     other side. It exists to put real cards in the AI layout while it is
     being designed; it is not a simulated recommendation and it says nothing
     to the guest.

     readFlag is a literal false in a production build, so devRecsOn folds to
     false, the array folds to the empty constant, and the carousel is never
     reachable — the preview is absent from the bundle rather than hidden in
     it. The toggle lives in the Developer Hub at /dev (Phase 125.0),
     which App.jsx registers behind the same guard. */
  const devRecsOn = useSyncExternalStore(
    subscribeFlags,
    () => readFlag(DEV_FLAG_AI_RECS),
    () => false,
  );
  const previewRecommendationIds = useMemo(
    () => (devRecsOn ? devPreviewIds(allMenuItems) : NO_RECOMMENDATIONS),
    [devRecsOn, allMenuItems],
  );

  /* Real add-to-cart: builds the structured cart item, merges/saves it,
     closes the modal, and shows a confirmation toast. */
  const handleAddToCart = useCallback((item, quantity, notes, selections) => {
    /* Phase 112.0 — the line is built by lib/cartLine.js, which Staff
       Ordering also calls. Same arithmetic, same snapshot fields, one
       implementation; this screen's behaviour is unchanged. */
    const nextCart = addCartItem(
      buildCartLine({ item, quantity, notes, selections, language })
    );

    setCart(nextCart);
    setSelectedItem(null);
    /* Acknowledge only when the FAB was already there to acknowledge with. */
    if (fabVisibleRef.current) setFabAck(true);
    /* Phase 97.7 — language is a real dependency now: the line snapshots
       RESOLVED text, so a callback frozen at the first render would store the
       name in whatever language the guest opened the menu in rather than the
       one they are reading when they press Add. */
  }, [language]);

  /* Clear the one-shot class so a later add can replay it. 340ms covers the
     320ms animation with a little slack; it never loops. */
  useEffect(() => {
    if (!fabAck) return;
    const id = setTimeout(() => setFabAck(false), 340);
    return () => clearTimeout(id);
  }, [fabAck]);

  /* Kept in sync every render, read only inside the add handler. */
  useEffect(() => { fabVisibleRef.current = hasCartItems; }, [hasCartItems]);

  /* FAB click — navigates to the real cart page (Phase 8) */
  const handleFabClick = useCallback(() => {
    onViewCart?.();
  }, [onViewCart]);

  /* Phase 33 — the "Clear cart (demo only)" / "Clear session (demo only)"
     buttons that used to live in the menu footer were removed: they were
     customer-reachable destructive actions, and both are already available
     (dev-only) from the Developer Hub's Danger zone, so nothing is lost for
     local testing. Their handlers went with them. */

  const selectedCategory = selectedItem
    ? categories.find((c) => c.id === selectedItem.categoryId)
    : null;

  /* Phase 121.4 — see the branch at the end of the JSX below. */
  const aiChatProps = {
    open: ai.isOpen && zaatarOn,
    onClose: ai.close,
    messages: ai.messages,
    phase: ai.phase,
    onSend: ai.send,
    /* Phase 121.3 §3 — "New chat", confirmed by the guest inside the
       panel. It clears the conversation and nothing else: the cart, the
       orders, the table session and the restaurant's own data are all
       owned elsewhere and are not touched by it. */
    onReset: ai.reset,
    restaurantName: restaurant.name,
    /* The menu’s own handler and the menu’s own labels: a tapped
       recommendation opens the real Product Details sheet, with the real
       customization rules and the real Add to cart. */
    onOpenItem: handleOpenItem,
    menuItems: allMenuItems,
    customLabels,
    recommendationIds: previewRecommendationIds,
    /* Phase 121.5 — the follow-ups belonging to the latest reply. Empty
       until the AI Brain returns any; the overlay falls back to the
       openers meanwhile. */
    followUps: ai.followUps,
    suspended: !!selectedItem,
  };
  return (
    <>
      {/* ── Topbar ──────────────────────────────────────────────────────────
          Phase 45 — the PRO·ORDER mark is gone from here. On this screen the
          restaurant's own identity sits immediately below in the header, so a
          platform logo in the topbar would be the louder of the two brands and
          would also repeat a mark the footer already carries. */}
      {/* Phase 73 §32/§36 — the topbar is already position:sticky, so putting
          Call Staff here is what makes it reachable at any scroll depth on a
          3,400px menu without inventing a second floating button (the Cart FAB
          owns that space).

          ── Phase 120.0 §2/§3/§4 ─────────────────────────────────────────
          Two changes, and the first pays for the second. The table pill has
          left this bar for the expanded header below, which frees the width
          that made the labels collapse: at 320px the five controls measured
          317px of 320, so Call Staff and My Orders were reduced to bare icons
          on exactly the phones that most needed the words. Four controls fit,
          so both labels now stay at every width.

          The table CONTEXT is untouched — session, QR token, order
          assignment, cart ownership and staff calls all still read
          table.id/table.tableNumber. Only the pill that displayed it here is
          gone. */}
      <MenuTopbar
        onHome={chrome.scrollHome}
        assistance={
          <AssistanceButton
            restaurantSlug={restaurant.slug}
            tableId={table.id}
            tableNumber={table.tableNumber}
            customerName={session.customerName}
            variant="compact"
          />
        }
        onOrders={onViewOrders}
        enabledLanguages={enabledLanguages}
      />

      {/* ── Phase 113.0–113.2 / 121.0 — the compact identity bar ──────────
          position:fixed, mounted for the whole session and shown by a class
          (see MenuIdBar). It writes the same searchQuery as the expanded
          field: one query, one set of results. */}
      <MenuIdBar
        chrome={chrome}
        logoUrl={settings.logoUrl}
        restaurantName={restaurant.name}
        query={searchQuery}
        onQueryChange={setSearchQuery}
        onAiOpen={openZaatar}
        zaatarEnabled={zaatarOn}
      />

      <main
        className={`container ${hasCartItems ? "container--with-fab" : ""} ${
          chrome.headerCompact ? "menu-shell--compact" : ""
        }`}
      >
        {/* ── Header ────────────────────────────────────────────────────
            Phase 83.1 .anim-identity-in, the cover (130.0a), the sr-only
            page title (110.3), identity + Zaatar (120.0/121.0), the table
            badge beside the greeting, Restaurant Info (81) — see MenuHeader. */}
        <MenuHeader
          settings={settings}
          restaurantName={restaurant.name}
          coverKey={restaurant.slug}
          coverVisible={coverVisible}
          onCoverVisibleChange={setCoverVisible}
          onAiOpen={openZaatar}
          zaatarEnabled={zaatarOn}
          tableNumber={table.tableNumber}
          guestName={session.customerName}
        />

        {/* ── Busy notice (Phase 26) ──────────────────────────────────────
            Informational only — it never disables the menu, the item modal,
            the cart, or checkout. Ordering stays fully open while busy.

            Phase 79 — withheld while the restaurant is not accepting orders,
            because "orders may take a little longer" directly contradicts
            "we're not accepting orders right now" and the guest would be
            reading both in one viewport. This is presentation only: Busy Mode
            itself is untouched, the prep estimate is untouched, and the Admin
            card still shows and controls it exactly as before. Nothing about
            the accepting-orders state writes to prep-time data, and nothing
            about Busy Mode is consulted when deciding whether to accept. */}
        {busyModeEnabled && acceptingOrders && (
          <div className="busy-notice anim-rise" role="status">
            <Clock size={14} strokeWidth={2.2} />
            <span>
              {t(
                "prep.customerBusyNotice",
                "We're currently busy. Orders may take a little longer."
              )}
            </span>
          </div>
        )}

        {/* Phase 74 §44/§45 — when the restaurant has nothing available, the
            page used to render a search box, a full row of category chips and
            a "Menu · 0 items" heading followed by the footer, which read as a
            broken page. Search over zero products and chips for empty
            categories cannot do useful work, so they are withheld and one
            calm fallback takes their place. Restaurant identity and the
            header above are untouched. */}
        {/* Phase 79 §18 — while the restaurant is not accepting orders the
            ordering area is replaced outright rather than left live-but-
            disabled. A grid of tappable cards over a blocked checkout would
            invite the guest to build a cart they cannot place; withholding
            search, chips and the grid states the situation once, at the top,
            where the food would have been.

            Checked BEFORE the empty-menu fallback because it is the more
            specific and more recoverable explanation: a closed restaurant
            still has a full menu, and telling the guest it is "temporarily
            unavailable" would be both wrong and less useful than telling them
            when to come back. Nothing about the menu data is touched — this is
            a render branch, and everything returns the moment the restaurant
            reopens (§18, §24). */}
        {!acceptingOrders ? (
          <RestaurantClosedNotice reason={acceptingReason} />
        ) : !hasAnyAvailableItem ? (
          <MenuUnavailable />
        ) : (
        <>
        {/* ── Search + the collapse sentinel (Phase 113.0 §20) ─────────── */}
        <MenuSearchBlock chrome={chrome} query={searchQuery} onQueryChange={setSearchQuery} />

        {/* ── Category navigation (Phase 99.0 §7 / 127.2) ───────────────
            Hidden while searching: the results list has replaced the
            sections it would navigate to. */}
        {!isSearching && categories.length > 0 && (
          <MenuCategoryNav chrome={chrome} categories={categories} />
        )}

        {/* ── Section bar ─────────────────────────────────────────────── */}
        <MenuSectionBar title={sectionTitle} count={sectionCount} />

        {/* ── Content ─────────────────────────────────────────────────── */}
        {showGrouped ? (
          <GroupedView items={filteredItems} categories={categories} onOpen={handleOpenItem} customLabels={customLabels} />
        ) : filteredItems.length === 0 ? (
          /* Still the Phase 73 search-no-results state, deliberately NOT
             merged with the zero-products fallback above (§45). */
          <SearchEmpty query={searchQuery} />
        ) : (
          <ItemGrid items={filteredItems} onOpen={handleOpenItem} customLabels={customLabels} />
        )}
        </>
        )}

        {/* Inside the container so the existing cart-FAB bottom padding keeps
            protecting it — the footer scrolls with the content and never sits
            under the floating cart button. */}
        {/* Phase 84 §28–§35 — the Menu is where PRO·ORDER attribution begins
            carrying contact channels. Cart, Confirmation, My Orders and
            Tracking keep the plain footer until their own units review it. */}
        <CustomerFooter showContact />
      </main>

      {/* ── Floating cart button ────────────────────────────────────────── */}
      {hasCartItems && (
        <button
          type="button"
          className={`cart-fab ${fabAck ? "cart-fab--ack" : ""}`}
          onClick={handleFabClick}
        >
          <span className="cart-fab__icon-wrap">
            <ShoppingCart size={18} strokeWidth={2.2} />
            <span className="cart-fab__count">{cartCount}</span>
          </span>
          <span className="cart-fab__label">{t("customer.viewCart", "View Cart")}</span>
          <span className="cart-fab__total">{fmtPrice(cartTotal)}</span>
        </button>
      )}

      {/* ── Item details modal ─────────────────────────────────────────── */}
      <ItemDetailsModal
        item={selectedItem}
        category={selectedCategory}
        open={!!selectedItem}
        onClose={handleCloseModal}
        onSubmit={handleAddToCart}
        customLabels={customLabels}
      />

      {/* Phase 121.0 — the AI waiter's room. Rendered from here so closing
          it returns the guest to exactly the menu they left, with their
          scroll, filters and conversation intact. */}
      <AiChatOverlay {...aiChatProps} />
    </>
  );
}

/* ── Product card, grid and grouped view ───────────────────────
   Phase 121.2 moved these to components/ProductCard.jsx so the AI waiter can
   render the guest's own card rather than a copy of it. They are re-exported
   unchanged: Staff Ordering imports GroupedView from here and the Admin menu
   screen imports productMonogram, and neither should have to care that the
   card now lives next door. */
export { GroupedView, ItemGrid, productMonogram } from "./components/ProductCard.jsx";

/* ── Invalid QR view ────────────────────────────────────────────────────── */
