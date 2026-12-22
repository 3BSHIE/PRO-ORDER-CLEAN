import { useState, useEffect, useRef, useMemo } from "react";
import { ArrowLeft, ShoppingCart, AlertTriangle, Pencil, StickyNote, Plus } from "lucide-react";
import Topbar  from "../../components/layout/Topbar.jsx";
import Logo    from "../../components/brand/Logo.jsx";
import Button  from "../../components/ui/Button.jsx";
import Card    from "../../components/ui/Card.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import QuantityStepper from "../../components/ui/QuantityStepper.jsx";
import PaymentMethodModal from "./components/PaymentMethodModal.jsx";
import RestaurantIdentity from "./components/RestaurantIdentity.jsx";
import AssistanceButton   from "./components/AssistanceButton.jsx";
import LanguageSwitcher   from "../../components/i18n/LanguageSwitcher.jsx";
import { resolveEnabledLanguages } from "../../i18n/language.js";
import { getLocalizedText } from "../../lib/localizedContent.js";
import useScrollToTopOnEnter from "../../lib/useScrollToTopOnEnter.js";
import CustomerFooter     from "./components/CustomerFooter.jsx";
import { resolveCustomerAccess } from "../../lib/tableData.js";
import InvalidAccessView from "./components/InvalidAccessView.jsx";
import { getCustomerSession } from "../../lib/customerSession.js";
import {
  getCustomerCart, updateCartItemQuantity, removeCartItem,
  clearCustomerCart, getCartTotal, applyCurrentPricing, updateCartItem,
} from "../../lib/customerCart.js";
import ItemDetailsModal from "./components/ItemDetailsModal.jsx";
import { validateItemSelections } from "../../lib/choiceRules.js";
import { getMenuItems, getCategories } from "../../lib/menuData.js";
import { validateCart, CART_ISSUE } from "../../lib/cartValidation.js";
import { useImageAssetSrc } from "../../lib/imageAssets.js";
import { productMonogram } from "./components/ProductCard.jsx";
import { prefersReducedMotion } from "../../lib/motion.js";
import { createCustomerOrder, getOrderById } from "../../lib/customerOrders.js";
import { getEstimatedPrepMinutes } from "../../lib/prepTimeData.js";
import { getSettings } from "../../lib/settingsData.js";
import { isPaymentMethodSelectable } from "../../data/paymentMethods.js";
import { getAcceptingOrdersMode } from "../../lib/acceptingOrdersData.js";
import { getAcceptingOrdersState } from "../../lib/acceptingOrders.js";
import { useAcceptingOrders } from "../../lib/useAcceptingOrders.js";
import { useMenuData } from "../../lib/useMenuData.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { fmtPrice } from "../../lib/format.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";

/* ═══════════════════════════════════════════════════════════════════════════
   CustomerCartScreen — Phase 10

   Guards (unchanged since Phase 8):
     • QR token must be valid → else InvalidView
     • Customer session must exist → else redirect to onboarding

   Reads/writes the SAME cart that CustomerMenuScreen and the FAB use
   (src/lib/customerCart.js, sessionStorage-backed), so quantity edits and
   removals here are reflected everywhere else immediately.

   What's new in Phase 10:
     • Selecting a payment method and tapping "Continue in next phase" now
       creates a REAL mock order via src/lib/customerOrders.js (localStorage-
       backed), clears the cart, and navigates to the order confirmation
       route — no more placeholder toast for this step.

   NOT built yet: order tracking timeline, My Orders page,
   admin dashboard, kitchen board, backend.
   ═══════════════════════════════════════════════════════════════════════ */

export default function CustomerCartScreen({
  restaurantSlug,
  qrToken,
  onBackToMenu,
  onBackToAccess,
  onOrderCreated,
}) {
  /* Phase 93.1 — the session is read FIRST and handed to the resolver, so an
     already-established guest is recognised before the URL's token is judged.
     resolveCustomerAccess falls back to resolveTableAccess for everyone
     else, so first entry, a bad token and an inactive table all behave
     exactly as before. */
  const session = getCustomerSession();
  const result  = resolveCustomerAccess(restaurantSlug, qrToken, session);
  const { t } = useLanguage();

  /* Phase 97.3 §1/§2 — arriving at the cart shows the cart, not its total.
     Called here rather than inside CartShell so it covers every entry to
     this route, including the gated ones below, and so it is the SCREEN
     that owns the policy. See the hook for the measured cause. */
  useScrollToTopOnEnter();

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

  return (
    <CartShell
      restaurant={result.restaurant}
      table={result.table}
      session={session}
      qrToken={qrToken}
      onBackToMenu={onBackToMenu}
      onOrderCreated={onOrderCreated}
    />
  );
}

/* ── Cart shell ──────────────────────────────────────────────────────────── */
function CartShell({ restaurant, table, session, qrToken, onBackToMenu, onOrderCreated }) {
  const [cart, setCart] = useState(() => getCustomerCart());
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [paymentModalOpen, setPaymentModalOpen] = useState(false);
  /* Phase 80.1 — which cart line is being edited, by its stable cartItemId.
     Never an array index: the cart can hold several lines of the same product
     and lines are removed while the screen is open. */
  const [editingLineId, setEditingLineId] = useState(null);
  const { t, language } = useLanguage();
  const { settings } = useSettingsData(restaurant.slug);
  /* Phase 97.2 §2 — the same source the menu reads, so a language the
     restaurant has switched off is absent here too. LanguageSwitcher
     renders nothing at all when fewer than two remain. */
  const enabledLanguages = resolveEnabledLanguages(settings.languagesEnabled);

  /* Phase 34 — synchronous lock around order creation. Held for the life of
     this screen instance once an order succeeds, so taps landing during the
     navigation frame cannot re-enter. Released only on failure, so a guest is
     never locked out of retrying. */
  const createLock = useRef(false);

  /* Phase 37 — the cart is reconciled against the live menu. useMenuData
     already re-reads on the menu-change event and on window focus, so an
     Admin edit reaches an open cart with no extra machinery. The tick below
     only exists for category SCHEDULES, which change with the clock rather
     than with any event — same 30s cadence the menu screen uses. */
  const { items: liveItems, categories: liveCategories, customLabels } = useMenuData(restaurant.slug);
  const [scheduleTick, setScheduleTick] = useState(() => Date.now());
  useEffect(() => {
    const interval = setInterval(() => setScheduleTick(Date.now()), 30000);
    return () => clearInterval(interval);
  }, []);

  const validation = useMemo(
    () =>
      validateCart(cart, {
        items: liveItems,
        categories: liveCategories,
        timeZone: settings.timeZone,
        now: new Date(scheduleTick),
      }),
    // scheduleTick is an intentional dependency — it is what re-evaluates a
    // scheduled category whose window closes while the cart sits open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cart, liveItems, liveCategories, settings.timeZone, scheduleTick]
  );

  /* Phase 79 — the live accepting-orders verdict, for rendering only. The
     authoritative check runs inside handlePaymentContinue against a fresh
     read, exactly like the Phase 37 revalidation. */
  const { accepting: acceptingOrders } = useAcceptingOrders(restaurant.slug);

  /* Phase 80.1 — resolved from the live menu, not from the line's snapshot,
     so the sheet always offers the current options. Both are null when the
     product has since been deleted, which is what keeps the sheet closed. */
  const editingLine = cart.find((l) => l.cartItemId === editingLineId) || null;
  const editingItem = editingLine
    ? liveItems.find((i) => i.id === editingLine.itemId) || null
    : null;

  const isEmpty = cart.length === 0;

  /* Phase 97.3 — reserve exactly as much room as the sticky bar takes.

     The bar is position:fixed, so it occupies no layout space and the page
     has to reserve it by hand; .container--with-cart-bar did that with a
     flat 120px, tuned when the bar was one row of total + button.

     It is not one row any more. The two actions sit side by side on a
     390px phone (bar 120px) and stack on a 320px one (measured: 179.5px),
     and the bar grows again whenever a blocking notice appears above them.
     At 320px the flat reservation left the attribution footer behind the
     bar. No constant is right for all of those, and a generous one would
     leave dead space below the footer on every wider screen.

     So the real element is measured and publishes its height. This also
     covers the cases a breakpoint would miss: an Arabic label that wraps
     at a different width, and a notice appearing while the guest is on the
     screen. Cleared on unmount so no other screen inherits the value. */
  const bottomBarRef = useRef(null);
  useEffect(() => {
    const el = bottomBarRef.current;
    const root = document.documentElement;
    if (!el) {
      root.style.removeProperty("--cart-bar-h");
      return undefined;
    }
    const apply = () => root.style.setProperty("--cart-bar-h", el.offsetHeight + "px");
    apply();
    const observer =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(apply) : null;
    if (observer) observer.observe(el);
    return () => {
      if (observer) observer.disconnect();
      root.style.removeProperty("--cart-bar-h");
    };
  }, [isEmpty]);

  const subtotal = getCartTotal(cart);
  /* Phase 23 — a restaurant can override its service charge % in Settings;
     null/unset means "use the platform default" (restaurant.serviceChargePercent). */
  const serviceChargePercent = settings.serviceChargePercent ?? restaurant.serviceChargePercent ?? 0;
  const serviceCharge = parseFloat((subtotal * serviceChargePercent / 100).toFixed(3));
  const total = parseFloat((subtotal + serviceCharge).toFixed(3));

  function handleQuantityChange(cartItemId, nextQty) {
    const updated = updateCartItemQuantity(cartItemId, nextQty);
    setCart(updated);
  }

  /* ── Phase 86 §18 — removal is a one-shot fade + collapse, no toast ─────
     The line is marked leaving, the card plays a ~200ms fade and height
     collapse, and only then does it leave the cart. Doing it in that order is
     what makes the surrounding lines close the gap smoothly instead of
     snapping upward the instant the array changes.

     The toast is gone: §18 rules it out, and it was redundant anyway — the
     card visibly disappearing IS the feedback, exactly as the Cart FAB is the
     feedback for adding. No confirmation dialog either (§18), and no undo,
     which is deliberately out of scope for this phase.

     Under reduced motion the removal is immediate: the animation will not run,
     so waiting for it would just be a stall. */
  const REMOVE_MS = 200;
  const [leavingIds, setLeavingIds] = useState(() => new Set());

  function commitRemove(cartItemId) {
    setLeavingIds((prev) => {
      const next = new Set(prev);
      next.delete(cartItemId);
      return next;
    });
    setCart(removeCartItem(cartItemId));
  }

  function handleRemove(cartItemId) {
    if (prefersReducedMotion()) { commitRemove(cartItemId); return; }
    setLeavingIds((prev) => new Set(prev).add(cartItemId));
    setTimeout(() => commitRemove(cartItemId), REMOVE_MS);
  }

  /* ── Phase 80.1: edit an existing cart line ─────────────────────────────
     Opens the SAME Item Details sheet the menu uses, in edit mode. The line
     supplies the starting selections; the live product supplies what may be
     chosen. Nothing is written until Update item. */
  function handleEditLine(cartItemId) {
    setEditingLineId(cartItemId);
  }

  /**
   * The update itself. Mirrors the cart screen's order-creation gate rather
   * than the menu's add path, because an edit that lands on the cart has to
   * be as trustworthy as one that lands on an order.
   *
   * FRESH DATA (§30/§31). The product is re-read from storage here, not taken
   * from the sheet's props: the exact race this closes is the guest choosing
   * Large, an Admin selling Large out, and the guest pressing Update before
   * any event reaches this tab. On refusal the line is left EXACTLY as it
   * was — a rejected edit must never be a partial edit.
   */
  function handleUpdateLine(item, quantity, notes, selections) {
    const line = cart.find((l) => l.cartItemId === editingLineId);
    if (!line) return;

    const fresh = getMenuItems(restaurant.slug).find((i) => i.id === item.id);

    /* Product deleted or pulled while the sheet was open. Editing must never
       be a way to make an unorderable product orderable (§26/§51). */
    if (!fresh || fresh.isAvailable === false) {
      setEditingLineId(null);
      setScheduleTick(Date.now());
      setToastMessage(t("cart.reviewChanges", "Please review the changes in your cart before continuing."));
      setToastVisible(true);
      return;
    }

    /* Rebuild the selections against the FRESH product, so names and prices
       written to the line are today's, not the sheet's snapshot (§17). */
    const selectedChoices = [];
    for (const chosen of selections.selectedChoices) {
      const group = (fresh.choices || []).find((g) => g.id === chosen.groupId);
      const option = group?.options?.find((o) => o.id === chosen.optionId);
      if (!group || !option || option.isAvailable === false) {
        setScheduleTick(Date.now());
        setToastMessage(t("cart.reviewChanges", "Please review the changes in your cart before continuing."));
        setToastVisible(true);
        return; // sheet stays open so the guest can fix it
      }
      selectedChoices.push({
        groupId: group.id, groupName: group.name,
        optionId: option.id, optionName: option.name,
        price: Number(option.price) || 0,
      });
    }

    /* The same rule engine the sheet and the cart validator use — no weakened
       edit-mode validator (§29). */
    if (!validateItemSelections(fresh, selectedChoices).ok) {
      setScheduleTick(Date.now());
      setToastMessage(t("cart.reviewChanges", "Please review the changes in your cart before continuing."));
      setToastVisible(true);
      return;
    }

    const selectedPaidAddOns = [];
    for (const chosen of selections.selectedPaidAddOns) {
      const addOn = (fresh.paidAddOns || []).find((a) => a.id === chosen.id);
      if (!addOn) continue; // silently dropped — it no longer exists to charge for
      selectedPaidAddOns.push({
        id: addOn.id,
        name: getLocalizedText(addOn.name, language),
        price: Number(addOn.price) || 0,
      });
    }

    const basePrice = Number(fresh.price) || 0;
    const extras =
      selectedChoices.reduce((s, c) => s + c.price, 0) +
      selectedPaidAddOns.reduce((s, a) => s + a.price, 0);
    const unitPrice = parseFloat((basePrice + extras).toFixed(3));

    const updated = updateCartItem(editingLineId, {
      /* Phase 97.7 §23 — same snapshot rule as the add path. */
      name: getLocalizedText(fresh.name, language),
      description: getLocalizedText(fresh.description, language),
      imageUrl: fresh.imageUrl,
      categoryId: fresh.categoryId,
      basePrice,
      unitPrice,
      quantity,
      lineTotal: parseFloat((unitPrice * quantity).toFixed(3)),
      selectedRemovals: selections.selectedRemovals,
      selectedChoices,
      selectedPaidAddOns,
      notes,
    });

    setCart(updated);
    setEditingLineId(null);
    /* §21/§22 — no toast, no FAB acknowledgement, no sound. The sheet closes
       and the updated line is right there; that is the confirmation. */
    setScheduleTick(Date.now()); // re-reconcile so a fixed line clears its issue
  }

  /* Phase 33 — the "Clear cart (demo only)" footer button was removed from
     this screen (customer-reachable destructive action). clearCustomerCart
     is still imported and used below by the real checkout flow, which empties
     the cart once an order has actually been created. */

  /* Phase 37 — the ONLY path that reprices a line, and it runs solely from
     the guest tapping "Update Price". Nothing reprices silently. */
  function handleAcceptPrice(cartItemId) {
    const result = validation.byLine[cartItemId];
    if (!result || result.currentUnitPrice === null) return;

    setCart(
      applyCurrentPricing(cartItemId, {
        basePrice: result.currentBasePrice,
        unitPrice: result.currentUnitPrice,
        selectedChoices: result.currentChoices,
        selectedPaidAddOns: result.currentAddOns,
      })
    );
    setToastMessage(t("cart.priceUpdated", "Price updated"));
    setToastVisible(true);
  }

  function handlePayClick() {
    /* Phase 79 — the same cheap-guard role as the validation check below it:
       stop the payment sheet opening over a restaurant that is closed. The
       authoritative refusal is at the mutation. */
    if (!acceptingOrders) {
      setToastMessage(t("accepting.cartBlockedToast", "New orders are paused right now."));
      setToastVisible(true);
      return;
    }
    /* Cheap guard so the sheet cannot even be opened over a stale cart; the
       authoritative check still runs at the mutation itself. */
    if (!validation.canCheckout) {
      setToastMessage(t("cart.reviewChanges", "Please review the changes in your cart before continuing."));
      setToastVisible(true);
      return;
    }
    setPaymentModalOpen(true);
  }

  /* Called when the customer picks a method and taps Place order. Creates the
     order from the current cart + totals + payment method, clears the cart,
     and navigates to the confirmation screen.

     Phase 34 — this is the REAL final mutation point, so the authoritative
     lock lives here rather than only on the button that happens to call it.
     `cart.length === 0` was never sufficient: `cart` comes from the render
     closure, so two clicks in the same tick both read the same non-empty
     array and both passed. The ref below flips synchronously inside the first
     call, so the second returns before reaching createCustomerOrder.

     Returns {ok:boolean} so the payment sheet knows whether to release its
     own lock and let the guest retry. */
  function handlePaymentContinue(paymentPayload) {
    if (createLock.current) return { ok: false };
    if (cart.length === 0) return { ok: false };

    createLock.current = true;

    /* ── Phase 79: authoritative accepting-orders gate ───────────────────
       An ADDITIONAL gate, layered on top of everything already here — it
       replaces nothing. Phase 34's lock above still owns duplicate
       submission, Phase 37's revalidation below still owns menu/price
       agreement, and both run exactly as before.

       Placed first because it is the outermost question: if the venue is not
       taking orders, whether line 3 was repriced is beside the point, and
       "new orders are paused" is a more useful thing to tell the guest than
       "review your cart".

       Reads storage directly rather than using the hook's state, for the same
       reason the revalidation below re-reads the menu. This is precisely the
       window that matters: the guest opens the payment sheet, the manager
       flips the restaurant to Closed, the guest taps Place order. A verdict
       computed up to four seconds ago is not good enough to create an order
       on.

       Nothing is cleared on refusal — not the cart, not the session. The
       guest keeps everything they chose and can place it the moment the
       restaurant reopens (§19). */
    const acceptingNow = getAcceptingOrdersState(
      getAcceptingOrdersMode(restaurant.slug),
      getSettings(restaurant.slug),
      { now: new Date() }
    );

    if (!acceptingNow.accepting) {
      createLock.current = false;
      setPaymentModalOpen(false);
      setToastMessage(t("accepting.cartBlockedToast", "New orders are paused right now."));
      setToastVisible(true);
      /* handled:true tells the payment sheet this was dealt with here, so it
         does not also raise its own generic error. */
      return { ok: false, handled: true };
    }

    /* ── Phase 37: authoritative pre-order revalidation ──────────────────
       Deliberately re-reads the menu from storage rather than trusting the
       hook's state or the memo above. Both could be seconds stale, and this
       is exactly the window that matters: the guest opens the payment sheet,
       an admin reprices or 86s the dish, the guest taps Place order. Reading
       fresh here means even a tab that has sat open for an hour cannot push a
       stale order through.

       On failure nothing is created and NOTHING is cleared — the lock is
       released, the sheet is closed, and the cart is left exactly as it was
       so the guest can resolve the issue and retry. */
    const freshValidation = validateCart(cart, {
      items: getMenuItems(restaurant.slug),
      categories: getCategories(restaurant.slug),
      timeZone: settings.timeZone,
      now: new Date(),
    });

    if (!freshValidation.canCheckout) {
      createLock.current = false;
      setPaymentModalOpen(false);
      setScheduleTick(Date.now()); // force the on-screen cart to re-reconcile
      setToastMessage(t("cart.reviewChanges", "Please review the changes in your cart before continuing."));
      setToastVisible(true);
      /* handled:true tells the payment sheet this was dealt with here, so it
         does not also raise its own generic error. */
      return { ok: false, handled: true };
    }

    /* ── Phase 87 §19/§23: payment-method validity, as a BACKSTOP ────────
       The payment sheet already re-read settings and refused an unavailable
       method a moment ago, and it owns that conversation with the guest
       (§21). This is the same belt-and-braces the accepting-orders gate
       above is: the last check standing between a payload and a written
       order, so a method withdrawn inside that one remaining tick still
       cannot be recorded on an order.

       Reported back as reason:"payment" rather than as a bare failure, so
       the sheet shows "choose another method" instead of inviting a retry
       that would fail in exactly the same way (§23). Nothing is cleared —
       not the cart, not the session, not a single customization (§21). */
    if (!isPaymentMethodSelectable(paymentPayload?.paymentMethodId, getSettings(restaurant.slug))) {
      createLock.current = false;
      return { ok: false, reason: "payment" };
    }

    let order;
    try {
      order = createCustomerOrder({
        restaurant: { ...restaurant, serviceChargePercent },
        table,
        /* Phase 93.2 §38 — attribute the order to the credential this SESSION
           was established with, not to whatever token happens to be in the
           URL right now.

           (Written when NFC was a second credential; Phase 129 retired NFC.
           The rule still matters: the session's token is the one the guest
           was admitted with, which stays authoritative across a QR rotation.)
           Ownership is decided by orderBelongsToSession, which compares
           order.qrToken against session.qrToken — so taking the token from the
           URL would stamp the order with the OTHER credential and make it
           invisible in that guest's own My Orders. Measured before fixing.

           Falls back to the URL token only if a session somehow carries none,
           which the access gate above already makes unreachable. */
        qrToken: session.qrToken || qrToken,
        customerName: session.customerName,
        cartItems: cart,
        subtotal,
        serviceCharge,
        total,
        paymentMethod: paymentPayload,
        /* Phase 26 — read the estimate exactly once, here, at the instant the
           order is created, so it can be frozen onto the order. Deliberately
           NOT read from a hook/state higher up: that could hold a value from
           seconds earlier, and this number is a promise made to the guest. */
        estimatedPrepMinutes: getEstimatedPrepMinutes(restaurant.slug),
      });
    } catch {
      order = null;
    }

    /* Confirm the order is genuinely retrievable before touching the cart.
       saveCustomerOrders() swallows storage errors by design, so a full or
       unavailable localStorage would otherwise hand back a perfectly-formed
       order object that was never persisted — and we would clear the cart for
       an order that does not exist, stranding the guest on a "not found"
       confirmation with nothing to re-submit. Reading it back is the only
       honest test of "actually created". */
    const persisted = order?.orderId ? getOrderById(order.orderId) : null;

    /* Nothing was created — release the lock, leave the cart completely
       untouched, and let the guest try again. */
    if (!persisted) {
      createLock.current = false;
      return { ok: false };
    }

    /* Only now, once an order provably exists, is it safe to empty the cart. */
    clearCustomerCart();
    setCart([]);
    setPaymentModalOpen(false);
    onOrderCreated?.(order.orderId);
    return { ok: true };
  }

  return (
    <>
      {/* Phase 45 — the topbar's PRO·ORDER mark is replaced by the restaurant's
          own compact identity, so the venue stays present on a deeper screen
          without a second full header competing with "Your order". The page's
          separate restaurant eyebrow went with it: the name now lives in the
          topbar, and printing it twice on one viewport was the exact
          repetition this phase set out to remove. */}
      <Topbar
        className="topbar--customer-deep"
        left={
          <button type="button" className="cart-back-btn" onClick={onBackToMenu}>
            <ArrowLeft size={16} strokeWidth={2.2} /> {t("customer.menuWord", "Menu")}
          </button>
        }
        /* Phase 97.2 §2 — Language and Call Staff join the identity on this
           side. Until now both were reachable only from the menu: a guest
           who arrived at the cart in the wrong language had to leave the
           screen to change it, and one who needed a waiter while reviewing
           the order had the same problem, on the screen where hesitation is
           most likely. Call Staff is the SAME component the menu uses and
           opens the same Need Help sheet the menu does, so this adds a
           PLACE to ask, not a second mechanism. The identity stays last so
           the venue keeps the corner it has always held. */
        right={
          <div className="cust-topbar-right">
            <AssistanceButton
              restaurantSlug={restaurant.slug}
              tableId={table.id}
              tableNumber={table.tableNumber}
              customerName={session.customerName}
              variant="compact"
            />
            <LanguageSwitcher variant="compact" enabled={enabledLanguages} />
            <RestaurantIdentity
              name={restaurantDisplayName(settings, restaurant.name)}
              logoUrl={settings.logoUrl}
              variant="compact"
            />
          </div>
        }
      />

      <main className={`container ${!isEmpty ? "container--with-cart-bar" : ""}`}>
        <header className="cart-header anim-rise">
          <h1 className="cart-header__title">{t("cart.yourCart", "Your cart")}</h1>
          <p className="cart-header__meta">
            {t("customer.yourTable", "Table")} #{table.tableNumber} &middot; {session.customerName}
          </p>
        </header>

        {isEmpty ? (
          <EmptyCartView onBackToMenu={onBackToMenu} />
        ) : (
          <>
            {/* ── Line items ─────────────────────────────────────────── */}
            <div className="cart-lines anim-rise" style={{ animationDelay: "80ms" }}>
              {cart.map((line) => (
                <CartLineCard
                  key={line.cartItemId}
                  line={line}
                  restaurantSlug={restaurant.slug}
                  validation={validation.byLine[line.cartItemId]}
                  onQuantityChange={(q) => handleQuantityChange(line.cartItemId, q)}
                  onRemove={() => handleRemove(line.cartItemId)}
                  leaving={leavingIds.has(line.cartItemId)}
                  onAcceptPrice={() => handleAcceptPrice(line.cartItemId)}
                  /* §51 — a line whose product no longer exists cannot be
                     edited, so the action is withheld rather than opening a
                     broken sheet. Remove stays available. */
                  onEdit={
                    liveItems.some((i) => i.id === line.itemId)
                      ? () => handleEditLine(line.cartItemId)
                      : null
                  }
                />
              ))}
            </div>

            {/* ── Order summary ──────────────────────────────────────── */}
            <Card className="cart-summary anim-rise" style={{ animationDelay: "140ms" }}>
              <h3 className="cart-summary__title">{t("orders.orderSummary", "Order summary")}</h3>
              <div className="cart-summary__row">
                <span>{t("common.subtotal", "Subtotal")}</span>
                <span>{fmtPrice(subtotal)}</span>
              </div>
              {/* §26 — a restaurant charging 0% would otherwise show
                   "Service charge (0%)  JOD 0.000", which is a row that tells
                   the guest nothing. The financial logic is untouched: the
                   charge is still calculated and still added to the total,
                   this only decides whether the row is worth printing. */}
              {serviceCharge > 0 && (
                <div className="cart-summary__row">
                  <span>{t("common.serviceCharge", "Service charge")} ({serviceChargePercent}%)</span>
                  <span>{fmtPrice(serviceCharge)}</span>
                </div>
              )}
              {/* Phase 86 §24/§27 — the Total returns to the summary, below a
                  divider, as the strongest figure in it.

                  Phase 73 had removed it because it appeared here AND in the
                  sticky bar at the same time and neither read as
                  authoritative. Unit 4 reverses that deliberately: an order
                  REVIEW that stops at "service charge" makes the guest do the
                  final addition themselves, or scroll their eye to a floating
                  bar to find it. §31 anticipates the overlap and permits the
                  compact total beside the CTA precisely because the summary
                  carries the full one — what it rules out is a second full
                  breakdown, which this is not. The calculation is unchanged. */}
              <div className="cart-summary__divider" />
              <div className="cart-summary__row cart-summary__row--total">
                <span>{t("common.total", "Total")}</span>
                <span>{fmtPrice(total)}</span>
              </div>
            </Card>

          </>
        )}

        {/* Inside the container, which already reserves bottom padding for the
            sticky payment bar — so the attribution never sits under it. */}
        <CustomerFooter />
      </main>

      {/* ── Sticky bottom payment bar ─────────────────────────────────── */}
      {!isEmpty && (
        <div className="cart-bottom-bar" ref={bottomBarRef}>
          <div className="cart-bottom-bar__inner">
            {/* Phase 79 §19/§20 — the cart is kept intact and only checkout
                is stopped, so the bar states why rather than presenting a
                dead button. Shown ahead of the Phase 37 notice and instead of
                it: a closed restaurant is the reason the guest cannot
                continue, and reviewing their lines would not change that.
                The lines themselves, their quantities and the total all stay
                on screen and editable. */}
            {!acceptingOrders ? (
              <p className="cart-bottom-bar__notice" role="status">
                <AlertTriangle size={13} strokeWidth={2.3} aria-hidden="true" />
                {t(
                  "accepting.cartBlockedNotice",
                  "The restaurant isn't accepting new orders right now. Your items are saved."
                )}
              </p>
            ) : (
              /* Phase 37 — checkout is blocked while any line disagrees with
                 the live menu, and the reason is stated rather than leaving a
                 disabled button with no explanation. */
              validation.needsReview && (
                <p className="cart-bottom-bar__notice" role="status">
                  <AlertTriangle size={13} strokeWidth={2.3} aria-hidden="true" />
                  {t("cart.reviewChanges", "Please review the changes in your cart before continuing.")}
                </p>
              )
            )}
            <div className="cart-bottom-bar__total">
              <span className="cart-bottom-bar__total-label">{t("common.total", "Total")}</span>
              <span className="cart-bottom-bar__total-value">{fmtPrice(total)}</span>
            </div>
            {/* Phase 97.3 §4/§5/§6 — the two cart exits, in one action area.

                Add More Items is the SECONDARY of the pair and is drawn as
                one: outline against the primary's filled gradient, and a
                smaller flex share when the two sit side by side. It is a
                real button with a full label and the same 48px target, not
                a text link (§5).

                It reuses onBackToMenu — the identical navigation the topbar
                back control already performs — so nothing is written, reset
                or recreated on the way out: the cart lives in sessionStorage
                and is simply left where it is, with its quantities, notes and
                customizations intact (§4).

                Secondary first so the primary ends the row, which is also
                what puts the primary on the lower line when the row wraps on
                a narrow phone — nearest the thumb. */}
            <div className="cart-bottom-bar__actions">
              <Button variant="outline" size="lg" icon={Plus} onClick={onBackToMenu}>
                {t("cart.addMoreItems", "Add More Items")}
              </Button>
              <Button
                size="lg"
                onClick={handlePayClick}
                disabled={!validation.canCheckout || !acceptingOrders}
              >
                {/* §28/§30 — "Continue to Checkout", not Place Order. This
                     button only opens the existing Payment Method flow; Unit 5
                     still owns payment selection and order submission. */}
                {t("cart.continueToCheckout", "Continue to checkout")}
              </Button>
            </div>
          </div>
        </div>
      )}

      {/* Phase 80.1 — the SAME sheet the menu opens, in edit mode. Not a
          second editor: every rule, price, translation and piece of visual
          polish is the one the create flow already uses (§2/§39). The item is
          taken from the LIVE menu, so the guest edits against today's product
          rather than the snapshot their line was built from (§7). */}
      {editingLine && editingItem && (
        <ItemDetailsModal
          mode="edit"
          line={editingLine}
          item={editingItem}
          customLabels={customLabels}
          category={liveCategories.find((c) => c.id === editingItem.categoryId) || null}
          open
          /* §33 — closing without Update leaves the line exactly as it was;
             nothing is written as the guest clicks around. */
          onClose={() => setEditingLineId(null)}
          onSubmit={handleUpdateLine}
        />
      )}

      <PaymentMethodModal
        open={paymentModalOpen}
        total={total}
        restaurantSlug={restaurant.slug}
        /* Phase 87 §28/§29 — only used by the zero-payment-method state, so the
           existing Call Staff control can ring for THIS table instead of a
           second staff-call implementation being written inside the sheet. */
        table={table}
        customerName={session.customerName}
        onClose={() => setPaymentModalOpen(false)}
        onContinue={handlePaymentContinue}
      />

      <Toast
        visible={toastVisible}
        message={toastMessage}
        onDone={() => setToastVisible(false)}
      />
    </>
  );
}

/* ── Cart line card ──────────────────────────────────────────────────────── */
/* Phase 37 — inline state for a line the live menu no longer agrees with.
   Blocking issues offer Remove; a price change offers Update Price with the
   old and new figures shown side by side, so the guest always sees exactly
   what they are accepting. */
function CartLineIssue({ result, onRemove, onAcceptPrice, onEdit }) {
  const { t } = useLanguage();
  if (!result || result.issues.length === 0) return null;

  const has = (code) => result.issues.includes(code);

  if (result.blocking) {
    /* Phase 80.1 — the three customization failures are FIXABLE by editing,
       so they now say so. Their old copy told the guest to remove and re-add,
       which was honest before an editor existed and is simply wrong advice
       now. The category and product-level failures keep their copy, because
       no amount of editing repairs them (§23). */
    const fixableByEditing =
      has(CART_ISSUE.OPTION_UNAVAILABLE) ||
      has(CART_ISSUE.CHOICE_RULE_UNMET) ||
      has(CART_ISSUE.OPTION_MISSING);

    const message = has(CART_ISSUE.CATEGORY_SCHEDULED)
      ? t("cart.notAvailableAtThisTime", "Not available at this time")
      : has(CART_ISSUE.OPTION_UNAVAILABLE)
      ? t("cart.optionSoldOutEdit", "One of your choices is sold out. Edit this item to choose another.")
      : has(CART_ISSUE.CHOICE_RULE_UNMET)
      ? t("cart.choicesNeedUpdatingEdit", "The choices for this item have changed. Edit this item to update them.")
      : has(CART_ISSUE.OPTION_MISSING)
      ? t("cart.optionsUnavailableEdit", "Some of your choices are no longer offered. Edit this item to choose again.")
      : t("cart.currentlyUnavailable", "Currently unavailable");

    return (
      <div className="cart-issue cart-issue--blocking" role="status">
        <span className="cart-issue__msg">
          <AlertTriangle size={14} strokeWidth={2.3} aria-hidden="true" />
          {message}
        </span>
        {/* §24 — Edit leads where editing can actually help, and Remove is
            demoted beside it rather than removed. A guest who would rather
            drop the item entirely still can. */}
        <span className="cart-issue__actions">
          {fixableByEditing && onEdit && (
            <Button size="sm" icon={Pencil} onClick={onEdit}>
              {t("common.edit", "Edit")}
            </Button>
          )}
          <Button
            variant={fixableByEditing && onEdit ? "ghost" : "danger"}
            size="sm"
            onClick={onRemove}
          >
            {t("common.remove", "Remove")}
          </Button>
        </span>
      </div>
    );
  }

  /* Price-only change — resolvable in place. */
  return (
    <div className="cart-issue cart-issue--price" role="status">
      <span className="cart-issue__msg">
        <AlertTriangle size={14} strokeWidth={2.3} aria-hidden="true" />
        {t("cart.priceChanged", "Price changed")}
      </span>
      <span className="cart-issue__prices">
        <span className="cart-issue__old">
          {t("cart.previousPrice", "Previous")}: {fmtPrice(result.previousUnitPrice)}
        </span>
        <span className="cart-issue__new">
          {t("cart.currentPrice", "Now")}: {fmtPrice(result.currentUnitPrice)}
        </span>
      </span>
      <Button size="sm" onClick={onAcceptPrice}>
        {t("cart.updatePrice", "Update Price")}
      </Button>
    </div>
  );
}

function CartLineCard({ line, restaurantSlug, validation, onQuantityChange, onRemove, onAcceptPrice, onEdit, leaving = false }) {
  const [imgErr, setImgErr] = useState(false);
  /* Phase 115.0 — see ItemImage: a hosted URL passes through, an uploaded
     reference is read from this device, and anything that cannot be
     resolved falls through to a placeholder. Phase 127.0 — that placeholder
     is the product's monogram (the menu card's own fallback); it was the
     category emoji, which is discontinued. The category lookup that only
     fed the emoji went with it. */
  const imageSrc = useImageAssetSrc(line.imageUrl);
  const useImg = !!imageSrc && !imgErr;
  const { t } = useLanguage();

  const hasRemovals = line.selectedRemovals?.length > 0;
  const hasChoices  = line.selectedChoices?.length > 0;
  const hasAddOns   = line.selectedPaidAddOns?.length > 0;
  const hasNotes    = !!line.notes?.trim();

  /* Group choices by groupName for a clean "Group: Option, Option" summary */
  const choicesByGroup = {};
  if (hasChoices) {
    for (const c of line.selectedChoices) {
      if (!choicesByGroup[c.groupName]) choicesByGroup[c.groupName] = [];
      choicesByGroup[c.groupName].push(c.optionName);
    }
  }

  const hasIssue = !!validation && validation.issues.length > 0;

  return (
    <Card className={`cart-line ${hasIssue ? "cart-line--flagged" : ""} ${leaving ? "cart-line--leaving" : ""}`}>
      <div className="cart-line__top">
        <div className="cart-line__img-wrap">
          {useImg ? (
            <img
              className="cart-line__img"
              src={imageSrc}
              alt={line.name}
              onError={() => setImgErr(true)}
            />
          ) : (
            <div className="item-card__mono-wrap cart-line__mono-wrap" aria-hidden="true">
              <span className="item-card__mono cart-line__mono">{productMonogram(line.name)}</span>
            </div>
          )}
        </div>

        <div className="cart-line__info">
          {/* Phase 86 §6/§16 — the X removal button is gone. Removal now
              happens by pressing minus at quantity 1 (see the stepper below),
              which is the approved single interaction. Keeping both would have
              given the guest two ways to delete a line, one of them sitting
              directly beside the product name where a mis-tap is expensive. */}
          <div className="cart-line__head">
            <p className="cart-line__name">{line.name}</p>
          </div>

          {(hasRemovals || hasChoices || hasAddOns || hasNotes) && (
            <div className="cart-line__custom">
              {hasRemovals && (
                <p className="cart-line__custom-row">
                  <span className="cart-line__custom-label">{t("customer.noPrefix", "No")}:</span>{" "}
                  {line.selectedRemovals.join(", ")}
                </p>
              )}
              {Object.entries(choicesByGroup).map(([groupName, options]) => (
                <p className="cart-line__custom-row" key={groupName}>
                  <span className="cart-line__custom-label">{groupName}:</span>{" "}
                  {options.join(", ")}
                </p>
              ))}
              {hasAddOns && (
                <p className="cart-line__custom-row">
                  <span className="cart-line__custom-label">{t("common.extrasLabel", "Extras")}:</span>{" "}
                  {line.selectedPaidAddOns.map((a) => a.name).join(", ")}
                </p>
              )}
              {/* Phase 86 §10 — the guest's own words are the one piece of
                   this block a kitchen cannot infer from the product, so they
                   stop being just another grey row. A small Primary icon, a
                   Primary label and a Primary start-border lift them out of
                   the customization list without turning the note into a
                   coloured card. Omitted entirely when absent (§11). */}
              {hasNotes && (
                <p className="cart-line__note">
                  <StickyNote size={12} strokeWidth={2.2} aria-hidden="true" />
                  <span className="cart-line__note-label">{t("common.noteLabel", "Note")}:</span>{" "}
                  <span className="cart-line__note-text">{line.notes}</span>
                </p>
              )}
            </div>
          )}

          {/* Phase 97.3 §7 — the unit price earns its place only when it
              differs from the line total. At quantity 1 "JOD 8.500 each"
              sat beside "JOD 8.500" and restated it in weaker type; above
              1 it is the arithmetic behind the total and worth printing.
              The hierarchy itself is untouched (§9): same two slots, same
              sizes, same colours — one of them is now conditional. */}
          <div className="cart-line__price-row">
            {line.quantity > 1 && (
              <span className="cart-line__unit-price">{fmtPrice(line.unitPrice)} {t("common.each", "each")}</span>
            )}
            <span className="cart-line__line-total">{fmtPrice(line.lineTotal)}</span>
          </div>
        </div>
      </div>

      <div className="cart-line__bottom">
        {/* §4/§25 — available on every line, not only broken ones: changing
            your mind from Medium to Large is the common case. Deliberately a
            small ghost action, so it never competes with the total or the
            checkout button. Note no className is passed to Button — it
            spreads ...rest after its own, which would strip the variant —
            hence a plain button.

            Rendered BEFORE the stepper on purpose: the row is justified to
            the end, so an auto margin on this first child absorbs the free
            space and leaves the quantity stepper flush right, exactly where
            it sat before this phase (§37). */}
        {onEdit && (
          <button
            type="button"
            className="cart-line__edit"
            onClick={onEdit}
            aria-label={`${t("common.edit", "Edit")} ${line.name}`}
          >
            <Pencil size={13} strokeWidth={2.2} aria-hidden="true" />
            <span>{t("common.edit", "Edit")}</span>
          </button>
        )}
        {/* §17/§52 — at quantity 1 minus REMOVES the line, and says so to
            assistive tech. Limits are unchanged (1–20, §20). */}
        <QuantityStepper
          value={line.quantity}
          onChange={onQuantityChange}
          min={1}
          max={20}
          minAction={onRemove}
          minActionLabel={t("cart.removeFromCart", "Remove {name} from cart").replace("{name}", line.name)}
          decreaseLabel={t("cart.decreaseFor", "Decrease quantity for {name}").replace("{name}", line.name)}
          increaseLabel={t("cart.increaseFor", "Increase quantity for {name}").replace("{name}", line.name)}
        />
      </div>

      <CartLineIssue
        result={validation}
        onRemove={onRemove}
        onAcceptPrice={onAcceptPrice}
        onEdit={onEdit}
      />
    </Card>
  );
}

/* ── Empty cart state ────────────────────────────────────────────────────── */
function EmptyCartView({ onBackToMenu }) {
  const { t } = useLanguage();
  return (
    <div className="cart-empty anim-rise">
      <span className="cart-empty__icon">
        <ShoppingCart size={30} strokeWidth={1.7} />
      </span>
      <h2 className="cart-empty__title">{t("customer.yourCartEmpty", "Your cart is empty.")}</h2>
      <p className="cart-empty__sub">
        {t("customer.browseMenuMsg", "Browse the menu and add a few things you'd like to order.")}
      </p>
      <Button size="lg" icon={ArrowLeft} onClick={onBackToMenu}>
        {t("common.backToMenu", "Back to menu")}
      </Button>
    </div>
  );
}

/* ── Invalid QR view ─────────────────────────────────────────────────────── */
