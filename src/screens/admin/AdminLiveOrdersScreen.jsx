import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { createPortal } from "react-dom";
import {
  ChevronDown, PackageSearch, CheckCircle2, XCircle, AlertTriangle, Layers, Link2, Printer,
} from "lucide-react";
import Card    from "../../components/ui/Card.jsx";
import Badge   from "../../components/ui/Badge.jsx";
import Button  from "../../components/ui/Button.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { getCustomerOrders, updateCustomerOrderStatus, updateCustomerOrderPaymentStatus } from "../../lib/customerOrders.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { formatDateTime } from "../../i18n/dateFormat.js";
/* Phase 97.8 §8 — both definitions moved to the shared lib so Overview and
   this screen can never disagree about whether a ticket is late. */
import { elapsedMinutes, isOrderDelayed as isDelayed, isOutstandingUnpaid } from "../../lib/operationalAttention.js";
import { fmtPrice } from "../../lib/format.js";
import { isSameDay, ACTIVE_STATUSES } from "../../lib/dashboardStats.js";
/* Phase 101.0 — the item count was hardcoded English ("1 item" / "3 items")
   and stayed English on an Arabic row. formatItemCount is the project's
   existing pluraliser, already used by the Customer menu, so this reuses a
   helper and two existing keys rather than adding anything (§32). */
import { formatItemCount } from "../../i18n/counts.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { isDirectOrder, isStaffOrder, formatTableNumber } from "../../lib/staffOrdering.js";
import { resolveMethodLabel } from "../../lib/paymentLabels.js";
import CombinedBillCard from "./CombinedBillCard.jsx";
import ReceiptDocument from "./ReceiptDocument.jsx";
import { usePrintReceipt } from "../../lib/usePrintReceipt.js";
import {
  buildOrderReceipt,
  buildGroupReceipt,
  resolveReceiptLanguage,
  RECEIPT_KIND,
} from "../../lib/receiptModel.js";
import { settleOrdersAsPaid } from "../../lib/customerOrders.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { PAYMENT_METHODS } from "../../data/paymentMethods.js";
import {
  BILL_STATUS,
  getBillingGroups,
  reconcileGroups,
  createBillingGroup,
  addOrdersToGroup,
  removeOrdersFromGroup,
  separateGroup,
  mergeGroups,
  settleGroup,
  groupTotal,
  groupOrders,
  groupTables,
  crossesTables,
  isEligibleForBilling,
} from "../../lib/billingGroups.js";

const STATUS_LABEL = {
  received: "Received", preparing: "Preparing", ready: "Ready",
  delivered: "Delivered", canceled: "Canceled",
};
const STATUS_BADGE_TONE = {
  received: "received", preparing: "preparing", ready: "ready",
  delivered: "gold", canceled: "canceled",
};

/* Filter tabs — "All", the three operational views the Overview KPI cards
   open (Phase 95.1), then one tab per real status in board order.

   Each tab is one MUTUALLY EXCLUSIVE view of the order list, not a set of
   combinable facets: picking "Today" then "Ready" replaces the view rather
   than intersecting, which is what the tab metaphor already promised. That
   keeps the smallest mechanism §5 asks for — a predicate per key — instead of
   a second filtering system layered on top of this one. */
export const FILTER_TABS = [
  { key: "all",       label: "All" },
  { key: "today",     label: "Today" },
  { key: "active",    label: "Active" },
  { key: "unpaid",    label: "Unpaid" },
  { key: "received",  label: "Received" },
  { key: "preparing", label: "Preparing" },
  { key: "ready",     label: "Ready" },
  { key: "delivered", label: "Delivered" },
  { key: "canceled",  label: "Canceled" },
];

/* §4 — the only tabs that carry a count. Kept beside FILTER_TABS so adding a
   tab and deciding whether it earns a count are one edit, not two. */
export const FILTER_COUNT_TABS = ["active", "unpaid"];

/* The one place a filter key becomes a question about an order. "all" is
   absent on purpose — it is the no-op default in the selector below. */
export const FILTER_PREDICATE = {
  /* Phase 110.2 — takes the restaurant timezone so this tab means the same
     "today" the Overview does. Every other predicate ignores the second
     argument, which is why they are left untouched. */
  today:  (o, timeZone) => isSameDay(o.createdAt, new Date(), timeZone),
  active: (o) => ACTIVE_STATUSES.includes(o.status),
  /* Money still owed. Canceled orders are excluded for the same reason
     summarizeRevenue excludes them: nobody is going to collect on them, so
     listing them under "Unpaid" would put dead orders in a work queue. */
  /* Phase 131 — the rule itself now lives in operationalAttention.js so the
     Overview's live Pending Payments count reads the very same predicate. */
  unpaid: isOutstandingUnpaid,
  received:  (o) => o.status === "received",
  preparing: (o) => o.status === "preparing",
  ready:     (o) => o.status === "ready",
  delivered: (o) => o.status === "delivered",
  canceled:  (o) => o.status === "canceled",
};
/* Translation keys for each filter tab's visible label, keyed by tab.key.
   Everything except "all" reuses the existing status.* keys since the
   English text is identical. */
export const FILTER_TAB_KEY = {
  all: "common.all",
  today: "admin.filterToday",
  active: "admin.filterActive",
  unpaid: "admin.filterUnpaid",
  received: "status.received",
  preparing: "status.preparing",
  ready: "status.ready",
  delivered: "status.delivered",
  canceled: "status.canceled",
};
/* Translation keys for the per-status empty-state message ("No X orders."). */
const EMPTY_STATUS_KEY = {
  today: "admin.noOrdersToday",
  active: "admin.noActiveOrders",
  unpaid: "admin.noUnpaidOrders",
  received: "admin.noReceivedOrders",
  preparing: "admin.noPreparingOrders",
  ready: "admin.noReadyOrders",
  delivered: "admin.noDeliveredOrders",
  canceled: "admin.noCanceledOrders",
};
/* order.paymentMethod.label is captured verbatim in English at order-creation
   time, so this screen re-resolves a live translation from the stable id
   instead, with that frozen label as the fallback — same pattern as every
   other screen that displays it. */
/* Phase 112.1 — moved to lib/paymentLabels.js so the Combined Bill card
   resolves a method exactly as this screen does. */

/* Phase 101.0 §30 — LEGACY SAFETY.

   A legacy or corrupted order can carry no `paymentMethod` object at all.
   Reading `.id` straight off it threw a TypeError that the error boundary
   caught at screen level, so one bad record blanked the entire page.

   Resolution order, which leaves every VALID order behaving exactly as
   before: the live translation for a known id, then the label frozen on the
   order at creation time, then the raw id, then a neutral dash. An id that
   is present but unknown to the catalogue now also resolves without passing
   an undefined key to t(), which used to log a warning on every paint.

   This is a read-path guard only. Nothing about the payment workflow, the
   stored shape or how new orders are created changes. */
/**
 * How a bill names the tables it covers.
 *
 * One table reads exactly as it always did; two or more are joined, because
 * a bill that spans Table 03 and Table 04 must not claim to be either of
 * them (Phase 112.1).
 */
function tableLabel(t, tables) {
  if (!tables || tables.length === 0) return t("customer.yourTable", "Table");
  const word = tables.length > 1
    ? t("bill.tablesWord", "Tables")
    : t("customer.yourTable", "Table");
  return `${word} ${tables.map((tb) => formatTableNumber(tb.number)).join(" + ")}`;
}



/* Valid admin/cashier-initiated transitions this phase allows:
   ready → delivered, and received/preparing/ready → canceled. Nothing else
   is reachable from these action buttons — delivered and canceled orders
   render no buttons at all, and there is no path from delivered to canceled
   or vice versa. */
const CANCELABLE_STATUSES = ["received", "preparing", "ready"];

/* ═══════════════════════════════════════════════════════════════════════════
   AdminLiveOrdersScreen — Phase 19 (regression fix: modal-based cancel confirm)

   Adds the only two admin/cashier-initiated status transitions this phase
   allows: marking a "ready" order "delivered", and canceling any active
   order (received/preparing/ready). Both admin and cashier roles can use
   both actions — no role split yet.

   Business-logic boundary preserved: kitchen owns received→preparing→ready
   (KitchenBoardScreen.jsx, untouched); admin/cashier owns ready→delivered
   and *→canceled. Customers remain fully read-only. Delivered/canceled
   orders show a calm/red note instead of any button — there is no path
   backward out of either terminal state from this screen.

   Cancel confirmation uses this app's own Modal component rather than
   window.confirm() — native confirm()/alert()/prompt() dialogs are commonly
   blocked or silently no-op inside sandboxed preview iframes (they need an
   "allow-modals" permission most embeds don't grant), which is what made
   Cancel Order appear to do nothing when clicked in that environment. The
   Modal-based flow works identically everywhere.

   Reuses the same updateCustomerOrderStatus() utility the kitchen board
   already uses (including its duplicate-status guard), so customer
   tracking/My Orders and the Overview dashboard — all of which already poll
   the same localStorage orders — pick up Delivered/Canceled automatically.

   NOT built yet: menu management, category management, tables/QR
   management, payment-paid workflow, backend, kitchen-initiated delivered.
   ═══════════════════════════════════════════════════════════════════════ */

export default function AdminLiveOrdersScreen({ restaurant, session, onSignOut, onNavigate, initialFilter }) {
  /* Phase 110.2 — only for the restaurant timezone the "Today" tab needs,
     so its day matches the Overview's. Nothing else here reads settings. */
  const { settings } = useSettingsData(restaurant.slug);
  const [allOrders, setAllOrders] = useState(() => getCustomerOrders());
  /* Phase 53 — a Dashboard status card can open this screen already filtered.
     Only an initial value: the tabs stay fully in charge afterwards, and the
     screen remounts on every admin-page change, so this applies exactly once
     per visit. Anything unrecognised falls back to "all". */
  const [activeFilter, setActiveFilter] = useState(
    () => (FILTER_TABS.some((tab) => tab.key === initialFilter) ? initialFilter : "all")
  );
  const [expandedId, setExpandedId] = useState(null);

  const [updatingOrderId, setUpdatingOrderId] = useState(null);
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const { t } = useLanguage();
  /* The order awaiting cancel confirmation, or null. Using our own Modal
     instead of window.confirm() — browser-native confirm()/alert()/prompt()
     dialogs are frequently blocked or silently no-op inside sandboxed
     preview iframes (they require an "allow-modals" permission most embeds
     don't grant), which made Cancel Order appear completely inert. A modal
     built from this app's own components has no such restriction and works
     identically in the real deployed app and in any preview environment. */
  const [pendingCancelOrder, setPendingCancelOrder] = useState(null);
  /* Phase 49 — the order awaiting Mark-as-Paid confirmation, or null. Same
     shape and same reasoning as pendingCancelOrder above. */
  const [pendingPaidOrder, setPendingPaidOrder] = useState(null);
  /* Phase 112.1 — a staff order arrives with no method, because taking an
     order is not collecting for it. Whoever settles it says how. An order
     that already carries the guest's choice keeps the confirm-only dialog it
     has had since Phase 49. */
  const [singleMethodId, setSingleMethodId] = useState("cash_at_table");

  /* ── Phase 112.0 — combined bills ───────────────────────────────────
     Billing groups are read beside the orders and reconciled against them on
     every refresh, which is what keeps a canceled or separately-settled
     order from lingering inside a bill. */
  const canBill = can(session, PERMISSIONS.BILLS_MANAGE);
  /* ── Phase 118.0 — printing ───────────────────────────────────────────
     The hook owns the transport only; what the document SAYS was decided by
     receiptModel from data this screen already has. Nothing below writes to
     an order, a group or a payment: printing is an output, and a reprint an
     hour later must produce the same document as the first one (§20). */
  const { document: printDoc, containerRef: printRef, printDocument, error: printError, clearError: clearPrintError } =
    usePrintReceipt();
  const receiptLanguage = resolveReceiptLanguage(settings?.receiptLanguage);

  const handlePrintOrder = useCallback((order) => {
    printDocument(
      buildOrderReceipt({
        order,
        settings,
        restaurant,
        /* The document follows the money, not the button: an order that has
           been settled prints a receipt, one that has not prints a bill. */
        kind: order.paymentStatus === "paid" ? RECEIPT_KIND.RECEIPT : RECEIPT_KIND.BILL,
      })
    );
  }, [printDocument, settings, restaurant]);

  const handlePrintGroup = useCallback((group, groupOrdersList) => {
    printDocument(
      buildGroupReceipt({
        group,
        orders: groupOrdersList,
        settings,
        restaurant,
        kind: group.status === BILL_STATUS.SETTLED ? RECEIPT_KIND.RECEIPT : RECEIPT_KIND.BILL,
      })
    );
  }, [printDocument, settings, restaurant]);

  const [groups, setGroups] = useState(() => getBillingGroups(restaurant.slug));
  /* Phase 112.1 — combining is no longer a MODE. The order being combined
     from (its picker is open), the drag in flight, and the confirmation a
     cross-table operation is waiting on. */
  const [combineFor, setCombineFor] = useState(null);
  const [dragOrderId, setDragOrderId] = useState(null);
  const [dropTarget, setDropTarget] = useState(null);
  const [pendingCross, setPendingCross] = useState(null);
  const [expandedBillId, setExpandedBillId] = useState(null);
  const [billBusy, setBillBusy] = useState(false);
  const [pendingSettle, setPendingSettle] = useState(null); // { group, amount }
  const [settleMethodId, setSettleMethodId] = useState("cash_at_table");

  const refresh = useCallback(() => {
    const orders = getCustomerOrders();
    setAllOrders(orders);
    reconcileGroups(restaurant.slug, orders);
    setGroups(getBillingGroups(restaurant.slug));
  }, [restaurant.slug]);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    const interval = setInterval(refresh, 4000);
    return () => {
      window.removeEventListener("focus", refresh);
      clearInterval(interval);
    };
  }, [refresh]);

  const restaurantOrders = useMemo(
    () => allOrders.filter((o) => o.restaurantSlug === restaurant.slug),
    [allOrders, restaurant.slug]
  );

  /* Phase 75 §19/§20 — a one-shot entrance for an order this screen has
     genuinely never shown before.

     The first render only SEEDS the known-id set, so opening Live Orders on
     an existing backlog animates nothing, and neither does a refresh, a poll
     returning the same list, or switching filter tabs (a tab change re-runs
     this effect against the same allOrders, so no id is new). Only an order
     that actually arrives while the screen is mounted is marked.

     Deliberately keyed on the unfiltered restaurant order list rather than
     the filtered view: filtering is not arrival. And nothing animates on
     REORDER — §20 — because the class is only ever added to brand-new ids,
     never to a card that merely moved position. */
  const seenOrderIdsRef = useRef(null);
  const [newOrderIds, setNewOrderIds] = useState(() => new Set());

  useEffect(() => {
    const ids = restaurantOrders.map((o) => o.orderId);

    if (seenOrderIdsRef.current === null) {
      seenOrderIdsRef.current = new Set(ids);
      return;
    }

    const fresh = ids.filter((id) => !seenOrderIdsRef.current.has(id));
    ids.forEach((id) => seenOrderIdsRef.current.add(id));
    if (fresh.length === 0) return;

    setNewOrderIds(new Set(fresh));
    /* Cleared so the class cannot persist into a later render and replay. */
    const timer = setTimeout(() => setNewOrderIds(new Set()), 400);
    return () => clearTimeout(timer);
  }, [restaurantOrders]);


  /* §4 — the only two tabs that get a count. Active is "how much work is on
     the floor" and Unpaid is "how much money is still out"; the status tabs
     are already answered by the rows underneath them, and All/Today would
     just restate the list length. Derived from FILTER_PREDICATE, so these
     are the same questions the tabs ask. */
  const filterCounts = useMemo(
    () => ({
      active: restaurantOrders.filter(FILTER_PREDICATE.active).length,
      unpaid: restaurantOrders.filter(FILTER_PREDICATE.unpaid).length,
    }),
    [restaurantOrders]
  );

  /* §6 — on a narrow screen the row scrolls, and a tab selected from the
     Overview KPI cards can land off-screen with nothing to say the view
     changed. Bring it into view on the inline axis only: `block: "nearest"`
     stops this from scrolling the PAGE as well, which would yank the order
     list out from under the operator. */
  const filtersRef = useRef(null);
  useEffect(() => {
    const row = filtersRef.current;
    if (!row) return;
    const tab = row.querySelector(`[data-filter="${activeFilter}"]`);
    if (!tab || typeof tab.scrollIntoView !== "function") return;
    try {
      tab.scrollIntoView({ inline: "nearest", block: "nearest", behavior: "smooth" });
    } catch {
      tab.scrollIntoView();
    }
  }, [activeFilter]);

  const filteredOrders = useMemo(
    () =>
      restaurantOrders
        .filter((o) => {
          const predicate = FILTER_PREDICATE[activeFilter];
          return predicate ? predicate(o, settings.timeZone) : true; // "all" and any unknown key
        })
        .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)), // newest first
    [restaurantOrders, activeFilter, settings.timeZone]
  );

  /* Orders that belong to a bill are shown INSIDE that bill's card, so the
     flat list does not list them a second time. The bill card carries their
     ids on its face, so nothing becomes harder to find. */
  const groupedOrderIds = useMemo(() => {
    const ids = new Set();
    for (const group of groups) for (const id of group.orderIds) ids.add(id);
    return ids;
  }, [groups]);

  const ungroupedOrders = useMemo(
    () => filteredOrders.filter((o) => !groupedOrderIds.has(o.orderId)),
    [filteredOrders, groupedOrderIds]
  );

  /* A bill is shown when any of its members passes the current filter, so
     the status tabs keep meaning something for grouped orders too. */
  const visibleGroups = useMemo(() => {
    const predicate = FILTER_PREDICATE[activeFilter];
    const byId = new Map(restaurantOrders.map((o) => [o.orderId, o]));
    return groups
      .filter((group) => {
        if (!predicate) return true;
        return group.orderIds.some((id) => {
          const order = byId.get(id);
          return order ? predicate(order, settings.timeZone) : false;
        });
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }, [groups, restaurantOrders, activeFilter, settings.timeZone]);

  /* An unpaid order at a real table, not already in a bill. The same rule
     the data layer enforces — asked here only to decide what to offer. */
  const selectableOrders = useMemo(
    () => restaurantOrders.filter((o) => isEligibleForBilling(o, restaurant.slug)),
    [restaurantOrders, restaurant.slug, groups]
  );
  const selectableIds = useMemo(
    () => new Set(selectableOrders.map((o) => o.orderId)),
    [selectableOrders]
  );

  /* A table with two or more unpaid, ungrouped orders is an offer worth
     making. Nothing is combined until someone says so — this only tells the
     operator that the opportunity exists, where they are already looking. */
  const combineHints = useMemo(() => {
    const byTable = new Map();
    for (const order of selectableOrders) {
      const list = byTable.get(order.tableId) || [];
      list.push(order);
      byTable.set(order.tableId, list);
    }
    return [...byTable.entries()]
      .filter(([, list]) => list.length >= 2)
      .map(([tableId, list]) => ({
        tableId,
        tableNumber: list[0].tableNumber,
        orders: list,
        total: parseFloat(list.reduce((sum, o) => sum + (Number(o.total) || 0), 0).toFixed(3)),
      }))
      .sort((a, b) => (a.tableNumber || 0) - (b.tableNumber || 0));
  }, [selectableOrders]);

  /* Everything one order could be joined to: the open bills, and the other
     eligible orders. Built per picker, so it is always current. */
  const combineTargetsFor = useCallback(
    (order) => ({
      bills: groups.filter((g) => g.status === BILL_STATUS.OPEN),
      orders: selectableOrders.filter((o) => o.orderId !== order.orderId),
    }),
    [groups, selectableOrders]
  );

  const activeFilterTab = FILTER_TABS.find((tab) => tab.key === activeFilter);
  const activeFilterLabel = t(FILTER_TAB_KEY[activeFilter], activeFilterTab?.label || "orders");

  /* Mark a "ready" order "delivered". Guards against double-clicks with the
     same updatingOrderId pattern the kitchen board uses; updateCustomerOrderStatus
     itself is also idempotent (a no-op if already in that status).

     NOTE: the "Order delivered"/"Order canceled" strings passed below are
     written verbatim into order.statusHistory (shown later on the customer's
     tracking screen) — they stay plain English data, same as
     order.paymentMethod.label, regardless of the admin UI's current
     language. Only the toast text visible here is translated. */
  function handleMarkDelivered(order) {
    if (order.status !== "ready" || updatingOrderId === order.orderId) return;
    setUpdatingOrderId(order.orderId);
    const updated = updateCustomerOrderStatus(order.orderId, "delivered", "Order delivered");
    if (updated) {
      setAllOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? updated : o)));
      setToastMessage(t("admin.orderMarkedDeliveredToast", "Order marked as Delivered"));
      setToastVisible(true);
    }
    setUpdatingOrderId(null);
  }

  /* Marks a pending payment "paid" — completely independent of order.status,
     which is left untouched (a "ready" order stays "ready", just with
     paymentStatus now "paid"). Same guard pattern as the status actions:
     only valid for non-canceled orders whose payment is still pending, and
     updateCustomerOrderPaymentStatus itself is idempotent (a no-op if the
     order is already marked "paid"). */
  /* Phase 49 — Step 1: ask, do not act. Marking a bill paid is the one staff
     action with no way back in the UI: the action disappears once it lands,
     and the app has no un-mark and no refund. A mistap on the wrong table
     therefore records an unpaid bill as settled, permanently. The same
     business guards as before run here, so an ineligible order cannot even
     open the dialog. Nothing is written at this point. */
  function handleRequestMarkAsPaid(order) {
    if (order.paymentStatus !== "pending_at_table" || order.status === "canceled" || updatingOrderId === order.orderId) return;
    setSingleMethodId(order.paymentMethod?.id || "cash_at_table");
    setPendingPaidOrder(order);
  }

  /* Step 2a: confirmed — perform the write. Clearing pendingPaidOrder FIRST
     is the duplicate guard: a second Confirm tap in the same burst finds it
     already null and returns before touching anything. This mirrors
     handleConfirmCancel, and sits on top of the existing updatingOrderId
     guard and the idempotent data-layer write. */
  function handleConfirmMarkAsPaid() {
    const order = pendingPaidOrder;
    setPendingPaidOrder(null);
    if (!order) return;

    /* Re-check rather than trust the snapshot the dialog was opened with —
       another tab could have cancelled or settled this order while the
       dialog sat open. */
    if (order.paymentStatus !== "pending_at_table" || order.status === "canceled") return;

    setUpdatingOrderId(order.orderId);
    /* The method is written only when the order did not already carry one,
       so a guest's own choice is never overwritten by this dialog. */
    const chosen = order.paymentMethod
      ? null
      : PAYMENT_METHODS.find((m) => m.id === singleMethodId) || PAYMENT_METHODS[0];
    const updated = updateCustomerOrderPaymentStatus(
      order.orderId,
      "paid",
      chosen ? { id: chosen.id, label: chosen.label, type: chosen.id } : undefined
    );
    if (updated) {
      setAllOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? updated : o)));
      setToastMessage(t("payment.paymentMarkedPaidToast", "Payment marked as paid"));
      setToastVisible(true);
    }
    setUpdatingOrderId(null);
  }

  /* Step 2b: dismissed by Cancel, X, overlay or Escape — nothing changes. */
  function handleDismissMarkAsPaid() {
    setPendingPaidOrder(null);
  }

  /* Step 1: open the confirmation modal for a cancelable order. The actual
     cancel only happens after the user confirms inside the modal
     (handleConfirmCancel below) — nothing changes yet at this point. */
  function handleRequestCancel(order) {
    if (!CANCELABLE_STATUSES.includes(order.status) || updatingOrderId === order.orderId) return;
    setPendingCancelOrder(order);
  }

  /* Step 2a: user confirmed in the modal — actually cancel the order. */
  function handleConfirmCancel() {
    const order = pendingCancelOrder;
    setPendingCancelOrder(null);
    if (!order) return;

    setUpdatingOrderId(order.orderId);
    const updated = updateCustomerOrderStatus(order.orderId, "canceled", "Order canceled");
    if (updated) {
      setAllOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? updated : o)));
      setToastMessage(t("admin.orderCanceledNote", "Order canceled"));
      setToastVisible(true);
      /* Phase 112.1 — a canceled order may have been sitting in an open
         bill, and reconcileGroups is what takes it back out (and dissolves a
         group left with one member). refresh() is the existing pass that
         does it; calling it here means the card updates with the
         cancellation rather than up to four seconds later. Settled bills are
         never touched by it. */
      refresh();
    }
    setUpdatingOrderId(null);
  }

  /* Phase 112.1 — the SAME rule the flat list applies, asked on behalf of a
     member row inside a bill card: a cancelable stage, the session's own
     cancel permission, and nothing already canceled. Paid or unpaid makes no
     difference here — the existing dialog is what warns about a paid order,
     and it is the same dialog. */
  const canCancelOrder = useCallback(
    (order) =>
      !!order &&
      can(session, PERMISSIONS.ORDERS_CANCEL) &&
      CANCELABLE_STATUSES.includes(order.status),
    [session]
  );

  /* Step 2b: user dismissed the modal — nothing changes. */
  function handleDismissCancel() {
    setPendingCancelOrder(null);
  }

  /* ── Phase 112.0 — the billing actions ──────────────────────────────
     Each one writes through the billingGroups module and then re-reads, so
     the screen never holds a group state the store does not. billBusy is the
     same single-flight guard the order actions use. */
  function applyBillResult(result, okMessage) {
    setBillBusy(false);
    setGroups(getBillingGroups(restaurant.slug));
    if (result?.ok) {
      setToastMessage(
        result.dissolved
          ? t("bill.dissolved", "Only one order remained, so the bill was dissolved.")
          : okMessage
      );
    } else {
      setToastMessage(
        result?.reason === "ineligible"
          ? t("bill.ineligible", "One of those orders can no longer be combined.")
          : result?.reason === "needsTwo"
            ? t("bill.needsTwo", "A combined bill needs at least two orders.")
            : t("bill.failed", "That change could not be applied. The orders may have changed.")
      );
    }
    setToastVisible(true);
  }

  /* Every combining operation goes through here, which is what makes the
     cross-table question impossible to bypass — the picker, the table hint
     and a dropped card all land on this one function.

     The question is about the OPERATION: bringing a table into a bill that
     did not have it. Adding another Table 04 order to a bill that already
     spans 03 and 04 introduces nothing new and asks nothing. */
  function runCombining({ current, incoming, label, perform }) {
    if (billBusy) return;
    const { crosses, tables } = crossesTables(current, incoming);
    const execute = () => {
      setBillBusy(true);
      applyBillResult(perform(), label);
    };
    if (!crosses) { execute(); return; }
    setPendingCross({
      tables,
      orders: [...current, ...incoming],
      total: parseFloat(
        [...current, ...incoming].reduce((sum, o) => sum + (Number(o.total) || 0), 0).toFixed(3)
      ),
      run: execute,
    });
  }

  /* Two standalone orders become a bill. */
  function combineOrders(orderIds) {
    const members = orderIds
      .map((id) => restaurantOrders.find((o) => o.orderId === id))
      .filter(Boolean);
    if (members.length < 2) return;
    setCombineFor(null);
    runCombining({
      current: [members[0]],
      incoming: members.slice(1),
      label: t("bill.created", "Combined bill created"),
      perform: () => {
        const result = createBillingGroup(restaurant.slug, orderIds, session);
        if (result?.ok) setExpandedBillId(result.group.id);
        return result;
      },
    });
  }

  /* One standalone order joins an existing open bill. */
  function handleAddToBill(groupId, orderId) {
    const group = groups.find((g) => g.id === groupId);
    const order = restaurantOrders.find((o) => o.orderId === orderId);
    if (!group || !order) return;
    setCombineFor(null);
    runCombining({
      current: groupOrders(group, restaurantOrders),
      incoming: [order],
      label: t("bill.updated", "Combined bill updated"),
      perform: () => addOrdersToGroup(restaurant.slug, groupId, [orderId]),
    });
  }

  function handleRemoveFromBill(groupId, orderId) {
    if (billBusy) return;
    setBillBusy(true);
    applyBillResult(
      removeOrdersFromGroup(restaurant.slug, groupId, [orderId]),
      t("bill.updated", "Combined bill updated")
    );
  }

  function handleSeparateBill(groupId) {
    if (billBusy) return;
    setBillBusy(true);
    applyBillResult(
      separateGroup(restaurant.slug, groupId),
      t("bill.separated", "Combined bill separated")
    );
  }

  function handleMergeBills(targetId, sourceId) {
    const target = groups.find((g) => g.id === targetId);
    const source = groups.find((g) => g.id === sourceId);
    if (!target || !source) return;
    runCombining({
      current: groupOrders(target, restaurantOrders),
      incoming: groupOrders(source, restaurantOrders),
      label: t("bill.merged", "Combined bills merged"),
      perform: () => mergeGroups(restaurant.slug, targetId, sourceId),
    });
  }

  /* ── Drag and drop (pointer devices) ─────────────────────────────────
     An enhancement, never the only way: every drop has an identical button
     behind it in the "Combine with…" picker, and the picker is what a touch
     screen and a keyboard use. Only eligible unpaid order cards are
     draggable, and only eligible orders and open bills accept a drop, so a
     card can never be dragged onto something that would refuse it. */
  function handleDropOnOrder(targetOrderId) {
    const sourceId = dragOrderId;
    setDragOrderId(null);
    setDropTarget(null);
    if (!sourceId || sourceId === targetOrderId) return;
    combineOrders([targetOrderId, sourceId]);
  }

  function handleDropOnBill(groupId) {
    const sourceId = dragOrderId;
    setDragOrderId(null);
    setDropTarget(null);
    if (!sourceId) return;
    handleAddToBill(groupId, sourceId);
  }

  /* Settlement is two steps for the same reason marking one order paid is:
     there is no un-pay in this product. Step one asks and names the amount;
     step two writes the orders first and records the settlement only if that
     succeeded, so a refused payment leaves the bill open and unchanged. */
  function handleRequestSettle(group) {
    if (billBusy) return;
    setSettleMethodId("cash_at_table");
    setPendingSettle({ group, amount: groupTotal(group, restaurantOrders) });
  }

  function handleConfirmSettle() {
    const pending = pendingSettle;
    setPendingSettle(null);
    if (!pending || billBusy) return;
    setBillBusy(true);

    const method = PAYMENT_METHODS.find((m) => m.id === settleMethodId) || PAYMENT_METHODS[0];
    const paid = settleOrdersAsPaid(pending.group.orderIds, {
      id: method.id,
      label: method.label,
      type: method.id,
    });

    if (!paid.ok) {
      setBillBusy(false);
      refresh();
      setToastMessage(t("bill.failed", "That change could not be applied. The orders may have changed."));
      setToastVisible(true);
      return;
    }

    const result = settleGroup(restaurant.slug, pending.group.id, {
      method: { id: method.id, label: method.label },
      amount: pending.amount,
      session,
      orders: restaurantOrders,
    });
    setAllOrders(getCustomerOrders());
    applyBillResult(result, t("bill.settled", "Combined bill settled"));
  }

  function handleConfirmCross() {
    const pending = pendingCross;
    setPendingCross(null);
    if (!pending) return;
    pending.run();
  }

  /* Phase 50 - is the order awaiting cancel confirmation already paid?
     Read from the order snapshot, so the dialog always reflects the real
     payment state rather than anything assumed at click time. */
  const cancelTargetIsPaid = pendingCancelOrder?.paymentStatus === "paid";

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="liveOrders"
      onNavigate={onNavigate}
    >
      <header className="ad-header anim-rise" style={{ animationDelay: "40ms" }}>
        <h1 className="ad-header__title">{t("admin.liveOrders", "Live orders")}</h1>
        <p className="ad-header__subtitle">
          {liveOrdersSubtitle(t, restaurantOrders.length, restaurant.name)}
        </p>
      </header>

      {/* ── Phase 101.0 §3 — MINIMAL STATUS TABS ──────────────────────────
          The pill row becomes a tab row: no capsule per filter, quiet text
          when inactive, Primary text plus an underline when active. The
          underline belongs to the active tab itself — there is no gliding
          indicator travelling across the row (§3).

          role="tablist" is deliberate: these were always mutually exclusive
          views of one list, which is what a tab is, and saying so gives a
          screen reader the selected state the underline gives everyone else.
          Filter keys, predicates and behaviour are untouched. */}
      <div
        className="ad-filters anim-rise"
        style={{ animationDelay: "80ms" }}
        role="tablist"
        aria-label={t("admin.liveOrders", "Live Orders")}
        ref={filtersRef}
      >
        {FILTER_TABS.map((tab) => {
          const isActive = activeFilter === tab.key;
          const count = FILTER_COUNT_TABS.includes(tab.key)
            ? filterCounts[tab.key]
            : null;
          return (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={isActive}
              data-filter={tab.key}
              className={`ad-filter ${isActive ? "ad-filter--active" : ""}`}
              onClick={() => setActiveFilter(tab.key)}
            >
              {t(FILTER_TAB_KEY[tab.key], tab.label)}
              {/* §4 — a count only where it answers an operational question,
                  and only when there is something to answer. Counting every
                  tab, or printing a row of zeros, is the noise §4 warns
                  against. Both figures come from the SAME predicates the
                  filters themselves use, so a tab and its count can never
                  disagree. */}
              {count > 0 && <span className="ad-filter__count">{count}</span>}
            </button>
          );
        })}
      </div>

      {/* Phase 112.1 — no mode, no checkboxes, no submit. A table that has
          more than one unpaid order says so, once, where the operator is
          already looking, and one press combines them. */}
      {canBill && combineHints.length > 0 && (
        <CombineHintRow
          hints={combineHints}
          disabled={billBusy}
          onCombine={(hint) => combineOrders(hint.orders.map((o) => o.orderId))}
        />
      )}

      {visibleGroups.length > 0 && (
        <div className="ad-bills anim-rise" style={{ animationDelay: "100ms" }}>
          {visibleGroups.map((group) => {
            const open = group.status === BILL_STATUS.OPEN;
            return (
              <CombinedBillCard
                key={group.id}
                group={group}
                orders={restaurantOrders}
                expanded={expandedBillId === group.id}
                onToggle={() =>
                  setExpandedBillId((prev) => (prev === group.id ? null : group.id))
                }
                busy={billBusy}
                /* Phase 112.1 — every eligible unpaid order, not just this
                   bill's table. Crossing tables is allowed; the confirmation
                   is what guards it, not a filter that hides the option. */
                addableOrders={open ? selectableOrders : []}
                mergeTargets={
                  open
                    ? groups.filter(
                        (other) => other.id !== group.id && other.status === BILL_STATUS.OPEN
                      )
                    : []
                }
                tables={groupTables(group, restaurantOrders)}
                dropActive={dropTarget === `bill:${group.id}`}
                onDragOverCard={open && canBill && dragOrderId
                  ? () => setDropTarget(`bill:${group.id}`)
                  : undefined}
                onDragLeaveCard={() => setDropTarget((prev) => (prev === `bill:${group.id}` ? null : prev))}
                onDropCard={open && canBill ? () => handleDropOnBill(group.id) : undefined}
                /* Cancelling a constituent is an ORDER action, not a billing
                   one, so it is offered on both open and settled bills and
                   routes into the screen's existing confirmation. A settled
                   bill stays read-only about its own settlement. */
                canCancelOrder={canCancelOrder}
                onCancelOrder={(order) => handleRequestCancel(order)}
                onAddOrder={open && canBill ? (orderId) => handleAddToBill(group.id, orderId) : undefined}
                onRemoveOrder={open && canBill ? (orderId) => handleRemoveFromBill(group.id, orderId) : undefined}
                onSeparate={open && canBill ? () => handleSeparateBill(group.id) : undefined}
                onMerge={open && canBill ? (sourceId) => handleMergeBills(group.id, sourceId) : undefined}
                onSettle={open && canBill ? () => handleRequestSettle(group) : undefined}
                /* §16 — printing a grouped bill happens HERE and only here.
                   A member order is never rendered as its own card while it
                   is in a group (the list below is ungroupedOrders), so
                   there is no competing per-order bill action to suppress.
                   Offered on settled bills too: that is the reprint. */
                onPrint={() => handlePrintGroup(group, restaurantOrders)}
              />
            );
          })}
        </div>
      )}

      {ungroupedOrders.length === 0 && visibleGroups.length === 0 ? (
        <EmptyOrdersView filterKey={activeFilter} filterLabel={activeFilterLabel} isAll={activeFilter === "all"} />
      ) : (
        <div className="ad-live-orders anim-rise" style={{ animationDelay: "120ms" }}>
          {ungroupedOrders.map((order) => (
            <LiveOrderCard
              key={order.orderId}
              order={order}
              isNew={newOrderIds.has(order.orderId)}
              expanded={expandedId === order.orderId}
              onToggle={() =>
                setExpandedId((prev) => (prev === order.orderId ? null : order.orderId))
              }
              isUpdating={updatingOrderId === order.orderId}
              onMarkDelivered={() => handleMarkDelivered(order)}
              onCancelOrder={() => handleRequestCancel(order)}
              onMarkAsPaid={() => handleRequestMarkAsPaid(order)}
              onPrint={() => handlePrintOrder(order)}
              combinable={canBill && selectableIds.has(order.orderId)}
              onCombineWith={() => setCombineFor(order)}
              dragging={dragOrderId === order.orderId}
              dropActive={dropTarget === `order:${order.orderId}`}
              onDragStartCard={() => setDragOrderId(order.orderId)}
              onDragEndCard={() => { setDragOrderId(null); setDropTarget(null); }}
              onDragOverCard={
                dragOrderId && dragOrderId !== order.orderId && selectableIds.has(order.orderId)
                  ? () => setDropTarget(`order:${order.orderId}`)
                  : undefined
              }
              onDragLeaveCard={() =>
                setDropTarget((prev) => (prev === `order:${order.orderId}` ? null : prev))
              }
              onDropCard={() => handleDropOnOrder(order.orderId)}
            />
          ))}
        </div>
      )}

      {/* "Combine with…" — the click/tap path, and the one a keyboard uses.
          It lists what this order can actually join: the open bills first,
          then the other unpaid orders, each named with its own table. */}
      <Modal
        open={!!combineFor}
        onClose={() => setCombineFor(null)}
        title={t("bill.combineWith", "Combine with…")}
      >
        {combineFor && (
          <div className="ad-picker">
            <p className="ad-picker__lead">
              {t("bill.combineWithLead", "Choose what to add this order to.")}
            </p>
            <p className="ad-picker__source">
              <span className="ad-picker__id">{combineFor.orderId}</span>
              <span className="ad-picker__where">
                {t("customer.yourTable", "Table")} {formatTableNumber(combineFor.tableNumber)}
              </span>
              <span className="ad-picker__amount">{fmtPrice(combineFor.total)}</span>
            </p>

            {(() => {
              const targets = combineTargetsFor(combineFor);
              if (targets.bills.length === 0 && targets.orders.length === 0) {
                return (
                  <p className="ad-picker__empty">
                    {t("bill.nothingToCombine", "There is nothing else unpaid to combine this with yet.")}
                  </p>
                );
              }
              return (
                <>
                  {targets.bills.length > 0 && (
                    <>
                      <h4 className="ad-picker__head">{t("bill.openBills", "Open bills")}</h4>
                      {targets.bills.map((group) => (
                        <button
                          type="button"
                          key={group.id}
                          className="ad-picker__row"
                          disabled={billBusy}
                          onClick={() => handleAddToBill(group.id, combineFor.orderId)}
                        >
                          <Layers size={14} strokeWidth={2} aria-hidden="true" />
                          <span className="ad-picker__where">
                            {tableLabel(t, groupTables(group, restaurantOrders))}
                          </span>
                          <span className="ad-picker__id">{group.orderIds.join(" · ")}</span>
                          <span className="ad-picker__amount">
                            {fmtPrice(groupTotal(group, restaurantOrders))}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                  {targets.orders.length > 0 && (
                    <>
                      <h4 className="ad-picker__head">{t("bill.otherOrders", "Other unpaid orders")}</h4>
                      {targets.orders.map((other) => (
                        <button
                          type="button"
                          key={other.orderId}
                          className="ad-picker__row"
                          disabled={billBusy}
                          onClick={() => combineOrders([other.orderId, combineFor.orderId])}
                        >
                          <Link2 size={14} strokeWidth={2} aria-hidden="true" />
                          <span className="ad-picker__where">
                            {t("customer.yourTable", "Table")} {formatTableNumber(other.tableNumber)}
                          </span>
                          <span className="ad-picker__id">{other.orderId}</span>
                          <span className="ad-picker__amount">{fmtPrice(other.total)}</span>
                        </button>
                      ))}
                    </>
                  )}
                </>
              );
            })()}
          </div>
        )}
      </Modal>

      {/* Crossing tables is legitimate — two parties who came together and
          sat apart — and it is also how a mistap becomes someone else's
          bill. So it is allowed, and it is asked about, every time a new
          table enters a bill and never when one does not. */}
      <Modal
        open={!!pendingCross}
        onClose={() => setPendingCross(null)}
        title={t("bill.crossTitle", "Combine orders from different tables?")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setPendingCross(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button onClick={handleConfirmCross} disabled={billBusy}>
              {t("bill.crossConfirm", "Combine them")}
            </Button>
          </>
        }
      >
        {pendingCross && (
          <>
            <p className="ad-cancel-modal__msg">
              {t("bill.crossMsg", "This bill will include orders from more than one table.")}
            </p>
            <div className="ad-paid-modal__details">
              <div className="ad-paid-modal__row">
                <span>{t("bill.tablesWord", "Tables")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">
                  {pendingCross.tables.map((tb) => formatTableNumber(tb.number)).join(" + ")}
                </span>
              </div>
              <div className="ad-paid-modal__row">
                <span>{t("bill.orders", "Orders")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">
                  {pendingCross.orders.map((o) => o.orderId).join(" · ")}
                </span>
              </div>
              <div className="ad-paid-modal__row">
                <span>{t("common.total", "Total")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">
                  {fmtPrice(pendingCross.total)}
                </span>
              </div>
            </div>
          </>
        )}
      </Modal>

      {/* The settlement dialog. Full payment only — there is no amount field
          and no way to pay part of a bill, by design. */}
      <Modal
        open={!!pendingSettle}
        onClose={() => setPendingSettle(null)}
        title={t("bill.confirmPaidTitle", "Mark this combined bill as paid?")}
        footer={
          <>
            <Button variant="outline" onClick={() => setPendingSettle(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button variant="primary" onClick={handleConfirmSettle} disabled={billBusy}>
              {t("bill.markPaid", "Mark bill as paid")}
            </Button>
          </>
        }
      >
        <p className="ad-paid-modal__msg">
          {t("bill.confirmPaidMsg", "Every order in this bill will be recorded as paid, with the method you choose.")}
        </p>
        {pendingSettle && (
          <>
            <div className="ad-paid-modal__row">
              <span className="ad-paid-modal__label">{t("bill.orders", "Orders")}</span>
              <span className="ad-paid-modal__value">{pendingSettle.group.orderIds.join(" · ")}</span>
            </div>
            <div className="ad-paid-modal__row">
              <span className="ad-paid-modal__label">{t("common.total", "Total")}</span>
              <span className="ad-paid-modal__value ad-paid-modal__value--num">
                {fmtPrice(pendingSettle.amount)}
              </span>
            </div>
            <fieldset className="so-methods">
              <legend className="so-methods__legend">
                {t("payment.paymentMethod", "Payment method")}
              </legend>
              {PAYMENT_METHODS.filter((m) => m.enabled).map((method) => (
                <label className="so-method" key={method.id}>
                  <input
                    type="radio"
                    name="bill-method"
                    value={method.id}
                    checked={settleMethodId === method.id}
                    onChange={() => setSettleMethodId(method.id)}
                  />
                  <span>{resolveMethodLabel(t, { id: method.id, label: method.label })}</span>
                </label>
              ))}
            </fieldset>
          </>
        )}
      </Modal>

      {/* Phase 50 - the cancel confirmation is now payment-aware.

          An unpaid order keeps exactly the dialog it always had: no money is
          involved, so a financial warning would only be noise.

          A PAID order is the case this phase exists for. The app has no
          refund operation at all, so cancelling one silently leaves a
          customer who has already settled a bill for an order that no longer
          exists, and staff were never told. The warning states plainly that
          no refund happens automatically, and the details are shown so the
          employee can see exactly which paid order they are cancelling.
          Nothing here claims a refund was made, matching the customer-side
          wording Phase 36 settled on. */}
      <Modal
        open={!!pendingCancelOrder}
        onClose={handleDismissCancel}
        title={t("admin.cancelThisOrder", "Cancel this order?")}
        footer={
          <>
            <Button variant="ghost" onClick={handleDismissCancel}>
              {t("common.keepOrder", "Keep order")}
            </Button>
            <Button variant="danger" onClick={handleConfirmCancel}>
              {cancelTargetIsPaid
                ? t("admin.cancelPaidOrderBtn", "Cancel Paid Order")
                : t("admin.cancelOrderModalBtn", "Cancel order")}
            </Button>
          </>
        }
      >
        <p className="ad-cancel-modal__msg">
          {t("admin.cancelNotifyMsg", "This will notify the customer that the order was canceled.")}
        </p>

        {pendingCancelOrder && !cancelTargetIsPaid && (
          <p className="ad-cancel-modal__order">{pendingCancelOrder.orderId}</p>
        )}

        {pendingCancelOrder && cancelTargetIsPaid && (
          <>
            <div className="ad-paid-warn" role="alert">
              <AlertTriangle size={15} strokeWidth={2.2} aria-hidden="true" />
              <div>
                <p className="ad-paid-warn__title">
                  {t("admin.paidCancelWarnTitle", "Payment already recorded")}
                </p>
                <p className="ad-paid-warn__msg">
                  {t(
                    "admin.paidCancelWarnMsg",
                    "This order is marked as paid. Canceling it will not refund the customer automatically - please handle any refund separately."
                  )}
                </p>
              </div>
            </div>

            {/* Same detail rows as the Phase 49 payment dialog, so the two
                money-related confirmations read identically. */}
            <div className="ad-paid-modal__details">
              <div className="ad-paid-modal__row">
                <span>{t("orders.orderBadge", "Order")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">{pendingCancelOrder.orderId}</span>
              </div>
              <div className="ad-paid-modal__row">
                <span>{t("customer.yourTable", "Table")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">
                  {isDirectOrder(pendingCancelOrder)
                    ? t("staffOrder.directOrder", "Direct Order")
                    : `#${formatTableNumber(pendingCancelOrder.tableNumber)}`}
                </span>
              </div>
              {pendingCancelOrder.customerName && (
                <div className="ad-paid-modal__row">
                  <span>{t("common.forCustomer", "For")}</span>
                  <span className="ad-paid-modal__value">{pendingCancelOrder.customerName}</span>
                </div>
              )}
              <div className="ad-paid-modal__row">
                <span>{t("payment.paymentMethod", "Payment method")}</span>
                <span className="ad-paid-modal__value">
                  {resolveMethodLabel(t, pendingCancelOrder.paymentMethod)}
                </span>
              </div>
              <div className="ad-paid-modal__row">
                <span>{t("payment.paymentStatus", "Payment status")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--paid">
                  {t("payment.paid", "Paid")}
                </span>
              </div>
              <div className="ad-paid-modal__row ad-paid-modal__row--total">
                <span>{t("common.total", "Total")}</span>
                <span className="ad-paid-modal__value ad-paid-modal__value--num">{fmtPrice(pendingCancelOrder.total)}</span>
              </div>
            </div>
          </>
        )}
      </Modal>

      {/* ── Phase 118.0 — the printable document ─────────────────────────
          Hidden on screen and revealed only by @media print, which is how
          the receipt reaches the printer without a popup, a new route, or
          anything that would cost the cashier their place on this page. It
          is mounted only while a print is in flight and removed as soon as
          the dialog closes, so there is no stale receipt in the DOM.

          ── Phase 118.1 — and portalled to <body> ────────────────────────
          Rendered in place, this host sat five levels inside #root — and
          the print rule that hides the application hides #root, which took
          the receipt down with it and is why every sheet came out blank. A
          portal makes the host a real sibling of the application instead of
          a descendant, so "hide everything except the receipt" becomes
          expressible at all, and the hidden siblings then contribute no
          layout that could come out as trailing blank pages.

          A portal moves only the DOM node: the component stays in THIS
          tree for state, context and effects, so the print lifecycle, the
          ref and the language all behave exactly as before. The receipt's
          own styling is already absolute black-on-white and inherits
          nothing from the theme wrapper it has left. */}
      {createPortal(
        <div className="rcpt-host" ref={printRef} aria-hidden="true">
          {printDoc && <ReceiptDocument doc={printDoc} lang={receiptLanguage} />}
        </div>,
        document.body
      )}

      {/* Only shown if the browser refused to open a dialog at all. It never
          claims anything was printed — the web platform cannot tell us
          whether paper came out (§46). */}
      <Toast
        visible={printError}
        message={t("print.printFailed", "Couldn't open the print dialog. Check your browser's settings and try again.")}
        onDone={clearPrintError}
      />

      {/* Phase 49 — Mark as Paid confirmation.

          Every field is read from the order snapshot, never hardcoded, and
          shows exactly what the collapsed card and expanded detail already
          show for the same order — so the dialog cannot disagree with the
          bill the staff member is looking at. The point is to make choosing
          the wrong table obvious BEFORE the irreversible write, which is why
          table and customer are here alongside the amount. */}
      <Modal
        open={!!pendingPaidOrder}
        onClose={handleDismissMarkAsPaid}
        title={t("payment.markPaidConfirmTitle", "Mark order as paid?")}
        footer={
          <>
            <Button variant="ghost" onClick={handleDismissMarkAsPaid}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button onClick={handleConfirmMarkAsPaid}>
              {t("payment.confirmPayment", "Confirm Payment")}
            </Button>
          </>
        }
      >
        <p className="ad-cancel-modal__msg">
          {t("payment.markPaidConfirmMsg", "Confirm that payment has been received for this order.")}
        </p>
        {pendingPaidOrder && (
          <div className="ad-paid-modal__details">
            <div className="ad-paid-modal__row">
              <span>{t("orders.orderBadge", "Order")}</span>
              <span className="ad-paid-modal__value ad-paid-modal__value--num">{pendingPaidOrder.orderId}</span>
            </div>
            <div className="ad-paid-modal__row">
              <span>{t("customer.yourTable", "Table")}</span>
              <span className="ad-paid-modal__value ad-paid-modal__value--num">
                {isDirectOrder(pendingPaidOrder)
                  ? t("staffOrder.directOrder", "Direct Order")
                  : `#${formatTableNumber(pendingPaidOrder.tableNumber)}`}
              </span>
            </div>
            {pendingPaidOrder.customerName && (
              <div className="ad-paid-modal__row">
                <span>{t("common.forCustomer", "For")}</span>
                <span className="ad-paid-modal__value">{pendingPaidOrder.customerName}</span>
              </div>
            )}
            {pendingPaidOrder.paymentMethod ? (
              <div className="ad-paid-modal__row">
                <span>{t("payment.paymentMethod", "Payment method")}</span>
                <span className="ad-paid-modal__value">
                  {resolveMethodLabel(t, pendingPaidOrder.paymentMethod)}
                </span>
              </div>
            ) : (
              /* No method on the order: this is a staff-created order, and
                 this dialog is where the collected method is recorded. */
              <fieldset className="so-methods">
                <legend className="so-methods__legend">
                  {t("payment.paymentMethod", "Payment method")}
                </legend>
                {PAYMENT_METHODS.filter((m) => m.enabled).map((method) => (
                  <label className="so-method" key={method.id}>
                    <input
                      type="radio"
                      name="single-method"
                      value={method.id}
                      checked={singleMethodId === method.id}
                      onChange={() => setSingleMethodId(method.id)}
                    />
                    <span>{resolveMethodLabel(t, { id: method.id, label: method.label })}</span>
                  </label>
                ))}
              </fieldset>
            )}
            <div className="ad-paid-modal__row ad-paid-modal__row--total">
              <span>{t("common.total", "Total")}</span>
              <span className="ad-paid-modal__value ad-paid-modal__value--num">{fmtPrice(pendingPaidOrder.total)}</span>
            </div>
          </div>
        )}
      </Modal>

      <Toast
        visible={toastVisible}
        message={toastMessage}
        onDone={() => setToastVisible(false)}
      />
    </AdminLayout>
  );
}

/* ── One live order card (collapsed summary + expandable details) ───────── */
/* Phase 130.1a — exported for the Settings preview (demo orders, no-op
   actions). Pure: everything it does goes through the callbacks it is given. */
/* Phase 130.1b — the "combine bills" offers, as one piece the Preview
   Experience can draw with demo data. Markup and classes are unchanged. */
export function CombineHintRow({ hints, disabled, onCombine }) {
  const { t } = useLanguage();
  return (
    <div className="ad-hints anim-rise" style={{ animationDelay: "80ms" }}>
      {hints.map((hint) => (
        <button
          type="button"
          key={hint.tableId}
          className="ad-hint"
          disabled={disabled}
          onClick={() => onCombine(hint)}
        >
          <Layers size={14} strokeWidth={2} aria-hidden="true" />
          <span className="ad-hint__table">
            {t("customer.yourTable", "Table")} {formatTableNumber(hint.tableNumber)}
          </span>
          <span className="ad-hint__count">
            {t("bill.unpaidOrders", "{n} unpaid orders").replace("{n}", String(hint.orders.length))}
          </span>
          <span className="ad-hint__total">{fmtPrice(hint.total)}</span>
          <span className="ad-hint__cta">{t("bill.combine", "Combine bills")}</span>
        </button>
      ))}
    </div>
  );
}

/* Phase 130.1b — the subtitle was hard-coded English, so an Arabic Live
   Orders screen said "6 orders total for …". The count follows the same
   shape as i18n/counts: an English singular/plural, and an Arabic plural
   that puts the number after a fixed phrase so it is grammatical for any n.
   The restaurant name is substituted, never translated. */
export function liveOrdersSubtitle(t, n, name) {
  return (n === 1
    ? t("admin.liveOrdersTotalOne", "1 order total for {name}.")
    : t("admin.liveOrdersTotalOther", "{n} orders total for {name}.")
  ).replace("{n}", String(n)).replace("{name}", name);
}

export function LiveOrderCard({
  order, expanded, onToggle, isUpdating, onMarkDelivered, onCancelOrder, onMarkAsPaid, onPrint, isNew,
  /* Phase 112.1 — combining, without a mode. The card is draggable and
     droppable only while it is genuinely eligible, and the same operation
     is always one press away in "Combine with…". */
  combinable = false, onCombineWith,
  dragging = false, dropActive = false,
  onDragStartCard, onDragEndCard, onDragOverCard, onDragLeaveCard, onDropCard,
}) {
  const { t, language } = useLanguage();
  const isPaid = order.paymentStatus === "paid";
  const paymentLabel = isPaid
    ? t("payment.paid", "Paid")
    : t("payment.pendingAtTable", "Pending at table");
  const paymentMethodLabel = resolveMethodLabel(t, order.paymentMethod);
  const itemCount = order.items.reduce((sum, line) => sum + (line.quantity || 0), 0);
  /* Trimmed once here so an order whose name is "" or "   " takes the
     no-name path rather than rendering a separator against blank space. */
  const customerName = order.customerName?.trim();

  const canDeliver = order.status === "ready";
  const canCancel  = CANCELABLE_STATUSES.includes(order.status);
  const isDelivered = order.status === "delivered";
  const isCanceled  = order.status === "canceled";
  /* Payment is a separate axis from order.status (Phase 20) — available any
     time payment is still pending on a non-canceled order, independent of
     whether the order itself can still be delivered/canceled. A "delivered"
     order with pending payment still shows this action. */
  const canMarkAsPaid = order.paymentStatus === "pending_at_table" && !isCanceled;

  /* §10/§11 — recomputed on every render, which the screen's existing 4s
     refresh already drives. */
  const mins = elapsedMinutes(order.createdAt);
  const elapsedLabel = formatElapsed(t, mins);
  const delayed = isDelayed(order, mins);

  return (
    <Card
      className={`ad-live-card ${isNew ? "ad-live-card--new" : ""} ${
        delayed ? "ad-live-card--delayed" : ""
      } ${dragging ? "ad-live-card--dragging" : ""} ${
        dropActive ? "ad-live-card--drop" : ""
      }`}
      /* Only an eligible card is draggable, so a drag can never start on
         something that has nowhere to go. Scrolling is untouched: a drag
         begins from the card's own drag affordance, not from a long press
         on the page. */
      draggable={combinable || undefined}
      onDragStart={combinable ? (e) => {
        e.dataTransfer.effectAllowed = "link";
        try { e.dataTransfer.setData("text/plain", order.orderId); } catch { /* older engines */ }
        onDragStartCard?.();
      } : undefined}
      onDragEnd={combinable ? () => onDragEndCard?.() : undefined}
      onDragOver={onDragOverCard ? (e) => { e.preventDefault(); e.dataTransfer.dropEffect = "link"; onDragOverCard(); } : undefined}
      onDragLeave={onDragLeaveCard ? () => onDragLeaveCard() : undefined}
      onDrop={onDragOverCard ? (e) => { e.preventDefault(); onDropCard?.(); } : undefined}
    >
      <button
        type="button"
        className="ad-live-card__summary"
        onClick={onToggle}
        aria-expanded={expanded}
      >
        {/* §8 — the hierarchy inverts. An operator works the floor by TABLE,
            not by internal order number, so the table is now the strongest
            thing on the row and ORD-0003 drops to a quiet reference beside
            the guest name.

            The separator is rendered conditionally rather than interpolated,
            so an order with no customer name shows the id alone instead of a
            dangling "ORD-0003 ·". The human reference is never removed and no
            internal id is exposed. */}
        <div className="ad-live-card__summary-left">
          {/* Phase 112.0 — a direct order has no table, and says so rather
              than printing the word Table above an empty space. */}
          <p className="ad-live-card__table">
            {isDirectOrder(order) ? (
              <span className="ad-live-card__table-word">
                {t("staffOrder.directOrder", "Direct Order")}
              </span>
            ) : (
              <>
                <span className="ad-live-card__table-word">
                  {t("customer.yourTable", "Table")}
                </span>
                <span className="ad-live-card__table-num">{order.tableNumber}</span>
              </>
            )}
          </p>
          <p className="ad-live-card__ref">
            <span className="ad-live-card__ref-id">{order.orderId}</span>
            {customerName && (
              <>
                <span className="ad-live-card__ref-sep" aria-hidden="true"> · </span>
                <span className="ad-live-card__ref-name">{customerName}</span>
              </>
            )}
            {/* Who placed it. No name is invented for a staff order; the
                channel is the attribution. */}
            {isStaffOrder(order) && (
              <>
                <span className="ad-live-card__ref-sep" aria-hidden="true"> · </span>
                <span className="ad-src">{t("staffOrder.staffBadge", "Staff")}</span>
              </>
            )}
          </p>
        </div>

        <div className="ad-live-card__summary-mid">
          <div className="ad-live-card__badges">
            <Badge tone={STATUS_BADGE_TONE[order.status] || "neutral"} dot>
              {t(`status.${order.status}`, STATUS_LABEL[order.status] || order.status)}
            </Badge>

            {/* Phase 52 — payment state on the collapsed card.

                Until now a cashier scanning the list could not tell which
                bills were still owed without opening every card in turn;
                three delivered orders looked identical whether or not anyone
                had paid. Payment is a separate axis from order.status, so it
                gets its own indicator rather than being inferred - a
                delivered order is NOT assumed paid.

                Deliberately a lighter pill than the status Badge beside it:
                the lifecycle status stays the primary signal and this reads
                as the secondary one. The state is always spelled out in
                words, so it never depends on colour alone. */}
            <span
              className={`ad-pay-pill ${isPaid ? "ad-pay-pill--paid" : "ad-pay-pill--pending"}`}
            >
              {isPaid
                ? t("payment.paid", "Paid")
                : t("payment.pendingShort", "Pending")}
            </span>
          </div>
          {/* §10 — elapsed leads, because that is the operational question.
              §11 — when the estimate has been passed the figure takes the
              amber treatment and gains an explicit "Delayed" word, so the
              state never rests on colour alone (§28). */}
          {/* §9/§11 — elapsed leads and the absolute stamp sits beside it
              rather than beneath: both answer "when", and stacking them made
              the metadata cluster three rows deep for no gain. Every field
              the row carried before is still here. */}
          <span className="ad-live-card__when">
          <span className={`ad-live-card__elapsed ${delayed ? "ad-live-card__elapsed--delayed" : ""}`}>
            {elapsedLabel && (
              <span className="ad-live-card__elapsed-value">{elapsedLabel}</span>
            )}
            {delayed && (
              <span className="ad-live-card__delayed-tag">
                {t("kitchen.delayed", "Delayed")}
              </span>
            )}
          </span>
          <span className="ad-live-card__time">{formatDateTime(order.createdAt, language)}</span>
          </span>
        </div>

        <div className="ad-live-card__summary-right">
          <span className="ad-live-card__items">{formatItemCount(t, itemCount)}</span>
          <span className="ad-live-card__total">{fmtPrice(order.total)}</span>
          <ChevronDown
            size={16}
            strokeWidth={2.2}
            className={`ad-live-card__chevron ${expanded ? "ad-live-card__chevron--open" : ""}`}
          />
        </div>
      </button>

      {expanded && (
        <div className="ad-live-card__details">
          {/* Phase 75 §15 — the expanded card was one flat run of rows at
              equal weight: payment, then items, then totals, separated only
              by hairlines. It now reads as three labelled blocks in the
              approved order — what was ordered, how it is being paid, what it
              comes to — followed by a visually separated action row. Same
              content and same data; only the grouping and order changed. */}

          {/* 1 — Order items */}
          <div className="ad-live-block">
            <h4 className="ad-live-block__title">{t("admin.orderItems", "Order items")}</h4>
            <div className="ad-live-card__items-list">
              {order.items.map((line) => (
                <LiveOrderLineItem key={line.cartItemId} line={line} />
              ))}
            </div>
          </div>

          {/* 2 + 3 — Payment and Summary (§18).
              Same blocks, same data, same order; they simply sit side by side
              once there is genuinely room, and stack again when there is not.
              The wrapper adds no surface of its own. */}
          <div className="ad-live-split">
          {/* 2 — Payment */}
          <div className="ad-live-block">
            <h4 className="ad-live-block__title">{t("payment.paymentTitle", "Payment")}</h4>
            <div className="ad-live-card__payment-row">
              <span>{t("payment.paymentMethod", "Payment method")}</span>
              <span className="ad-live-card__payment-value">{paymentMethodLabel}</span>
            </div>
            <div className="ad-live-card__payment-row">
              <span>{t("payment.paymentStatus", "Payment status")}</span>
              {isPaid ? (
                <Badge tone="gold" dot>{t("payment.paid", "Paid")}</Badge>
              ) : (
                <span className="ad-live-card__payment-value">{paymentLabel}</span>
              )}
            </div>
          </div>

          {/* 3 — Summary */}
          <div className="ad-live-block">
            <h4 className="ad-live-block__title">{t("admin.summary", "Summary")}</h4>
            <div className="ad-live-card__totals">
              <div className="ad-live-card__totals-row">
                <span>{t("common.subtotal", "Subtotal")}</span>
                <span>{fmtPrice(order.subtotal)}</span>
              </div>
              <div className="ad-live-card__totals-row">
                <span>{t("common.serviceCharge", "Service charge")} ({order.serviceChargePercent}%)</span>
                <span>{fmtPrice(order.serviceCharge)}</span>
              </div>
              <div className="ad-live-card__totals-row ad-live-card__totals-row--total">
                <span>{t("common.total", "Total")}</span>
                <span>{fmtPrice(order.total)}</span>
              </div>
            </div>
          </div>
          </div>

          {/* ── 4 — Action row (Phase 75 §12/§17) ────────────────────────
              The hierarchy here was inverted before this phase: Cancel Order
              was a FILLED red button while Mark as Paid was a quiet outline
              below its own divider, so the most destructive action was the
              loudest thing on the card and the one a cashier actually needs
              was the faintest.

              Now there is one action row, and exactly one primary in it:

                unpaid  Mark as Paid is primary gold — it is the job
                paid    the Paid state is shown, and Mark as Delivered
                        becomes primary since it is the remaining step

              Cancel is always a restrained outline-destructive: red enough to
              read as danger, never heavy enough to look like the main action.

              None of the handlers changed. Mark as Paid still routes through
              the Phase 49 confirmation and Cancel still routes through the
              Phase 50 paid warning — this is presentation only. */}
          {(canDeliver || canCancel || canMarkAsPaid || combinable || onPrint) && (
            <div className="ad-live-card__actions ad-live-card__actions--row">
              {/* Phase 118.0 — Bill before payment, Receipt after. One
                  button whose label follows the order's own payment state,
                  so a cashier never has to decide which document this is.
                  Always available, including on a canceled order, because
                  reprinting what was already settled is a normal request. */}
              {onPrint && (
                <Button
                  type="button"
                  variant="outline"
                  size="md"
                  disabled={isUpdating}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPrint();
                  }}
                >
                  <Printer size={13} strokeWidth={2.2} aria-hidden="true" />
                  {isPaid
                    ? t("print.printReceipt", "Print Receipt")
                    : t("print.printBill", "Print Bill")}
                </Button>
              )}
              {combinable && (
                <button
                  type="button"
                  className="ad-combine-btn"
                  disabled={isUpdating}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCombineWith?.();
                  }}
                >
                  <Link2 size={13} strokeWidth={2.2} aria-hidden="true" />
                  {t("bill.combineWith", "Combine with…")}
                </button>
              )}
              {canMarkAsPaid && (
                <Button
                  type="button"
                  size="md"
                  disabled={isUpdating}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMarkAsPaid();
                  }}
                >
                  {t("payment.markAsPaid", "Mark as Paid")}
                </Button>
              )}
              {canDeliver && (
                <Button
                  type="button"
                  variant={canMarkAsPaid ? "outline" : "primary"}
                  size="md"
                  disabled={isUpdating}
                  onClick={(event) => {
                    event.stopPropagation();
                    onMarkDelivered();
                  }}
                >
                  {t("admin.markAsDelivered", "Mark as Delivered")}
                </Button>
              )}
              {canCancel && (
                <Button
                  type="button"
                  variant="danger-outline"
                  size="md"
                  disabled={isUpdating}
                  onClick={(event) => {
                    event.stopPropagation();
                    onCancelOrder();
                  }}
                >
                  {t("admin.cancelOrder", "Cancel Order")}
                </Button>
              )}
            </div>
          )}

          {isDelivered && (
            <div className="ad-live-card__completed-note">
              <CheckCircle2 size={14} strokeWidth={2} />
              <span>{t("admin.orderCompleted", "Order completed")}</span>
            </div>
          )}

          {isCanceled && (
            <div className="ad-live-card__canceled-note">
              <XCircle size={14} strokeWidth={2} />
              <span>{t("admin.orderCanceledNote", "Order canceled")}</span>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/* ── One item line within an expanded order ──────────────────────────────── */
function LiveOrderLineItem({ line }) {
  const hasRemovals = line.selectedRemovals?.length > 0;
  const hasChoices  = line.selectedChoices?.length > 0;
  const hasAddOns   = line.selectedPaidAddOns?.length > 0;
  const hasNotes    = !!line.notes?.trim();
  const { t } = useLanguage();

  const choicesByGroup = {};
  if (hasChoices) {
    for (const c of line.selectedChoices) {
      if (!choicesByGroup[c.groupName]) choicesByGroup[c.groupName] = [];
      choicesByGroup[c.groupName].push(c.optionName);
    }
  }

  return (
    <div className="ad-live-item">
      <div className="ad-live-item__head">
        <span className="ad-live-item__qty">{line.quantity}×</span>
        <span className="ad-live-item__name">{line.name}</span>
        <span className="ad-live-item__unit">{fmtPrice(line.unitPrice)} {t("common.each", "each")}</span>
        <span className="ad-live-item__total">{fmtPrice(line.lineTotal)}</span>
      </div>
      {(hasRemovals || hasChoices || hasAddOns || hasNotes) && (
        <div className="ad-live-item__custom">
          {hasRemovals && (
            <p className="ad-live-item__custom-row">
              <span className="ad-live-item__custom-label">{t("customer.noPrefix", "No")}:</span>{" "}
              {line.selectedRemovals.join(", ")}
            </p>
          )}
          {Object.entries(choicesByGroup).map(([groupName, options]) => (
            <p className="ad-live-item__custom-row" key={groupName}>
              <span className="ad-live-item__custom-label">{groupName}:</span>{" "}
              {options.join(", ")}
            </p>
          ))}
          {hasAddOns && (
            <p className="ad-live-item__custom-row">
              <span className="ad-live-item__custom-label">{t("common.extrasLabel", "Extras")}:</span>{" "}
              {line.selectedPaidAddOns.map((a) => a.name).join(", ")}
            </p>
          )}
          {hasNotes && (
            <p className="ad-live-item__custom-row ad-live-item__custom-row--note">
              <span className="ad-live-item__custom-label">{t("common.noteLabel", "Note")}:</span> {line.notes}
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Empty state (message adapts to the active filter) ───────────────────── */
function EmptyOrdersView({ filterKey, filterLabel, isAll }) {
  const { t } = useLanguage();
  const emptyTitle = isAll
    ? t("admin.noOrdersFound", "No orders found.")
    : t(EMPTY_STATUS_KEY[filterKey], `No ${filterLabel.toLowerCase()} orders.`);

  return (
    <div className="ad-empty anim-rise">
      <span className="ad-empty__icon">
        <PackageSearch size={28} strokeWidth={1.7} />
      </span>
      <h3 className="ad-empty__title">{emptyTitle}</h3>
      <p className="ad-empty__sub">
        {isAll
          ? t("admin.ordersWillAppear", "Customer orders will appear here once placed.")
          : t("admin.tryDifferentFilter", "Try a different filter to see other orders.")}
      </p>
    </div>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

/* Phase 91 §10 — how long ago the order was placed.
   The card previously showed only an absolute wall-clock stamp ("Sep 11,
   10:09 PM"). On an operational board that is the wrong unit: nobody is asked
   "when was this placed", they are asked "how long has this table been
   waiting". Both are shown now — elapsed leads, the clock time stays as the
   quieter secondary reference.

   No new timer architecture (§10): the screen already re-reads orders every
   4 seconds, which re-renders this at a granularity far finer than the
   minutes it displays. */
/* Phase 97.8 §8 — elapsedMinutes and isDelayed moved to
   lib/operationalAttention.js, unchanged, and are imported at the top. The
   Overview needs the same verdicts and a second copy would drift. */

/* Under an hour reads as plain minutes; past that, hours and minutes, so a
   forgotten ticket does not render as "184 min". */
function formatElapsed(t, mins) {
  if (mins === null) return null;
  if (mins < 60) return t("admin.elapsedMinutes", "{n} min").replace("{n}", mins);
  return t("admin.elapsedHours", "{h}h {m}m")
    .replace("{h}", Math.floor(mins / 60))
    .replace("{m}", mins % 60);
}

/* Phase 91 §11 — is this order running late?
   Deliberately the SAME question the customer's timer asks: has the estimate
   frozen on the order at checkout been passed while the kitchen still has it.
   Reusing that definition means the guest's "Taking a little longer" and the
   operator's "Delayed" can never disagree about the same ticket.

   Only an order still in the kitchen can be late — a ready, delivered or
   canceled one has stopped waiting — and an order with no estimate (placed
   before Phase 26) is never labelled, because there is nothing to be late
   against and inventing a threshold would be fabricating a promise.

   The Kitchen board keeps its own three-tier model (normal / delayed /
   critical, Phase 71) untouched: §11 asks for that logic to stay separate,
   and Admin only needs the one restrained amber step. */
/* The rule itself now lives in lib/operationalAttention.js. */