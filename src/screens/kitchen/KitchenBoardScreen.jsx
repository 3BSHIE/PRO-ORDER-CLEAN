import { useState, useEffect, useCallback, useMemo, useRef } from "react";
import { Lock, Clock, Timer, AlertTriangle, Ban, History, Check } from "lucide-react";
import Topbar  from "../../components/layout/Topbar.jsx";
import BrandMarkStatic from "../../components/brand/BrandMarkStatic.jsx";
import RestaurantIdentity from "../customer/components/RestaurantIdentity.jsx";
import Button  from "../../components/ui/Button.jsx";
import Card    from "../../components/ui/Card.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import LanguageSwitcher from "../../components/i18n/LanguageSwitcher.jsx";
import { getCustomerOrders, updateCustomerOrderStatus } from "../../lib/customerOrders.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { useKitchenAlertSettings } from "../../lib/useKitchenAlertSettings.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { useAlertRuntime } from "../../lib/useAlertRepetition.js";
import { ALERT_PURPOSE_IDS } from "../../lib/alertPurposes.js";
import { getRestaurantClockParts } from "../../lib/categoryVisibility.js";
import {
  getKitchenCancellations,
  recordKitchenCancellation,
  acknowledgeKitchenCancellation,
  markKitchenCancellationsNotified,
  KITCHEN_RELEVANT_STATUSES,
  KITCHEN_CANCELLATION_CHANGE_EVENT,
} from "../../lib/kitchenCancellations.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";

/* ── The board ───────────────────────────────────────────────────────────
   Exactly three operational states. Phase 96 §1 removed the fourth column:
   Canceled is not a place work sits, it is an event that interrupts work, and
   it is handled by the alert panel instead. Delivered never belonged here —
   it is the floor's job, not the kitchen's. */
export const BOARD_COLUMNS = [
  { status: "received",  label: "Received",  tone: "received"  },
  { status: "preparing", label: "Preparing", tone: "preparing" },
  { status: "ready",     label: "Ready",     tone: "ready"     },
];

const ACTIVE_STATUSES = BOARD_COLUMNS.map((c) => c.status);

/* Valid forward transitions. Anything not listed has no kitchen-initiated
   action at all — which is what makes Ready an end state here (§11).

   historyLabel is written verbatim into order.statusHistory and later shown
   on the CUSTOMER tracking screen, so it stays plain English data regardless
   of the kitchen UI's language, exactly like order.paymentMethod.label. Only
   the button/toast text is translated live. */
const TRANSITIONS = {
  received:  { next: "preparing", historyLabel: "Kitchen started preparing", toast: "Order moved to Preparing", buttonLabel: "Start Preparing" },
  preparing: { next: "ready",     historyLabel: "Order marked ready",        toast: "Order marked Ready",       buttonLabel: "Mark Ready" },
};

const BUTTON_LABEL_KEY = {
  received:  "kitchen.startPreparing",
  preparing: "kitchen.markReady",
};
const TOAST_KEY = {
  received:  "kitchen.orderMovedToPreparingToast",
  preparing: "kitchen.orderMarkedReadyToast",
};
const EMPTY_MSG_KEY = {
  received:  "kitchen.noReceivedOrders",
  preparing: "kitchen.noPreparingOrders",
  ready:     "kitchen.noReadyOrders",
};

/* ── How the board composes (Phase 97.9 §7/§9) ─────────────────────────────
   This answers exactly one question: is there enough usable width for three
   genuinely readable Kitchen columns? It does not ask what the device is, and
   it does not ask which way the device is turned. The rule it replaces asked
   about orientation, which stood in for width and got it wrong at both ends.

   920 is measured rather than picked. A ticket header is the identity — table
   number over order id, 65px at its natural width — beside the elapsed/ready
   cluster, 172px at its widest ("Ready for NNNN min"), with a 10px gap. That
   is 247px of content; 30px of card padding and border makes 277px, and three
   of those plus two 14px gutters and the container 20px each side needs
   899px. Measured on a board of deliberately long tickets, every header was
   intact from 910px up. 920 takes that with a margin for the font-rendering
   differences between platforms.

   Below it the identity is the first thing to go, which is the worst thing to
   lose on a kitchen ticket: at 880 the table number wraps to two lines, by
   780 the order id is clipped outright, and at 667 — a landscape phone, which
   the retired rule handed three columns purely for being landscape — the
   third column reads "T a b l e 8" one letter per line with the order id cut
   to nothing.

   So a narrow landscape phone now gets the tabbed board and a wide portrait
   tablet gets three columns when its width supports them. Neither outcome
   knows, or needs to know, what it is running on. */
const BOARD_MIN_WIDTH = 920;
const BOARD_QUERY = "(min-width: " + BOARD_MIN_WIDTH + "px)";

function useIsCompactBoard() {
  /* Asked positively — "is there board width?" — and negated once, here, so
     the single media query in this file states the rule the way it is meant
     to be read. The catch still resolves to columns, unchanged: a browser
     that cannot answer is far more likely to be a desktop than a phone. */
  const read = () => {
    try {
      return !window.matchMedia(BOARD_QUERY).matches;
    } catch {
      return false;
    }
  };
  /* The value is READ FRESH on every render rather than mirrored into state.
     Events are still subscribed below so a rotation repaints instantly, but
     they are an optimisation, not the source of truth: some embedded and
     emulated browsers resize the viewport without emitting resize or
     matchMedia change at all, and a board left in the wrong composition is a
     bad failure — it either hides two thirds of the work behind tabs on a
     wide screen, or squeezes three columns into a width that cannot hold
     them. The board already re-renders on its 1s clock, so even with no
     event whatsoever the layout self-corrects within a second. */
  const [, forceRender] = useState(0);

  useEffect(() => {
    /* Re-read rather than trusting the event payload, and listen on three
       signals rather than one. These are CHANGE NOTIFICATIONS, not inputs to
       the decision above — orientationchange stays subscribed because some
       browsers fire it and nothing else when a tablet is turned, and turning
       a tablet changes its width, which is the thing that actually decides.
       Some embedded/emulated browsers deliver only a subset, and a board
       stuck in the wrong composition is a bad failure — it either hides two
       thirds of the work or squeezes three columns into too little width. */
    const sync = () => forceRender((n) => n + 1);

    let mq;
    try {
      mq = window.matchMedia(BOARD_QUERY);
      mq.addEventListener("change", sync);
    } catch {
      mq = null;
    }
    window.addEventListener("resize", sync);
    window.addEventListener("orientationchange", sync);
    return () => {
      if (mq) mq.removeEventListener("change", sync);
      window.removeEventListener("resize", sync);
      window.removeEventListener("orientationchange", sync);
    };
  }, []);

  return read();
}

/* ═══════════════════════════════════════════════════════════════════════════
   KitchenBoardScreen — Phase 96 (Unit 14)

   A live preparation board and nothing else: no money, no payment state, no
   customer contact, no management links. Everything on a ticket is something
   a cook acts on.

   The board is derived entirely from the shared order records. It stores no
   status of its own — the single exception is the cancellation ledger, which
   exists because a cancelled order stops being visible anywhere in Kitchen
   the moment it is cancelled, and somebody still has to be told.
   ═══════════════════════════════════════════════════════════════════════ */

export default function KitchenBoardScreen({ restaurant, session, onSignOut }) {
  const [allOrders, setAllOrders] = useState(() => getCustomerOrders());
  /* ONE board-level clock driving every card's timer. A per-card interval
     would mean N timers fighting for the main thread on a busy board; this is
     a single 1s tick that cards read as a plain prop. */
  const [now, setNow] = useState(() => Date.now());
  const [updatingOrderId, setUpdatingOrderId] = useState(null);
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const { t } = useLanguage();
  const { settings: alertSettings } = useKitchenAlertSettings(restaurant.slug);
  const { settings: restaurantSettings } = useSettingsData(restaurant.slug);
  const isCompactBoard = useIsCompactBoard();
  const [activeTab, setActiveTab] = useState("received");

  const timeZone = restaurantSettings.timeZone;

  const refresh = useCallback(() => {
    setAllOrders(getCustomerOrders());
  }, []);

  useEffect(() => {
    refresh();
    window.addEventListener("focus", refresh);
    const refreshInterval = setInterval(refresh, 4000);
    /* Separate, faster tick so timers advance every second between full data
       refreshes, without hitting localStorage that often. `now` is
       deliberately NOT a dependency of the grouping useMemo below, so a tick
       re-renders cards but never re-filters or re-sorts the board. */
    const tickInterval = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      window.removeEventListener("focus", refresh);
      clearInterval(refreshInterval);
      clearInterval(tickInterval);
    };
  }, [refresh]);

  const restaurantOrders = useMemo(
    () => allOrders.filter((o) => o.restaurantSlug === restaurant.slug),
    [allOrders, restaurant.slug]
  );

  /* ── Cancellation ledger ───────────────────────────────────────────────
     Kept in component state and refreshed from its own change event, so an
     acknowledgment updates the panel immediately rather than on the next
     4s poll. */
  const [cancellations, setCancellations] = useState(() =>
    getKitchenCancellations(restaurant.slug, timeZone)
  );
  const reloadCancellations = useCallback(() => {
    setCancellations(getKitchenCancellations(restaurant.slug, timeZone));
  }, [restaurant.slug, timeZone]);

  useEffect(() => {
    reloadCancellations();
    window.addEventListener(KITCHEN_CANCELLATION_CHANGE_EVENT, reloadCancellations);
    return () => window.removeEventListener(KITCHEN_CANCELLATION_CHANGE_EVENT, reloadCancellations);
  }, [reloadCancellations]);

  const pendingCancellations = useMemo(
    () => cancellations.filter((c) => !c.acknowledgedAt),
    [cancellations]
  );
  const acknowledgedCancellations = useMemo(
    () => cancellations.filter((c) => c.acknowledgedAt),
    [cancellations]
  );

  /* Group + sort once per render rather than once per column.
     FIFO everywhere (§2): the oldest ticket in a state is the one that has
     been waiting longest, and that is the only ordering a kitchen should
     have to reason about. Delay styling shouts; it never reorders. */
  const ordersByStatus = useMemo(() => {
    const groups = {};
    for (const col of BOARD_COLUMNS) {
      groups[col.status] = restaurantOrders
        .filter((o) => o.status === col.status)
        .sort((a, b) => statusSortTime(a, col.status) - statusSortTime(b, col.status));
    }
    return groups;
  }, [restaurantOrders]);

  const activeCount = ACTIVE_STATUSES.reduce(
    (sum, status) => sum + (ordersByStatus[status]?.length || 0),
    0
  );

  /* ── Audio ─────────────────────────────────────────────────────────────
     Phase 130.3a — the board no longer plays sounds itself. It keeps
     deciding WHICH events are new and which still need attention, exactly
     as before, and hands that to the one repeat scheduler for this
     restaurant's kitchen (src/lib/alertRepeat.js), which decides WHEN to
     play: once, three times, or until handled, one sound at a time, with a
     3-second gap after each, cancellations first when both are new.

     It receives the SAVED settings only (useKitchenAlertSettings reads
     storage, never the Settings draft). A change of setting never plays a
     sound by itself; master off or volume 0 stops any repeat at once. */
  const alertRuntime = useAlertRuntime("kitchen", restaurant.slug, [
    ALERT_PURPOSE_IDS.CANCELED_ORDER,
    ALERT_PURPOSE_IDS.NEW_ORDER,
  ]);
  useEffect(() => {
    const rt = alertRuntime.current;
    if (!rt) return;
    const s = alertSettings;
    rt.configure(ALERT_PURPOSE_IDS.NEW_ORDER, {
      enabled: s.soundEnabled, volume: s.volume, soundType: s.soundType, mode: s.repeatMode,
    });
    rt.configure(ALERT_PURPOSE_IDS.CANCELED_ORDER, {
      enabled: s.soundEnabled, volume: s.volume, soundType: s.canceledSoundType, mode: s.canceledRepeatMode,
    });
  }, [alertRuntime, restaurant.slug, alertSettings.soundEnabled, alertSettings.volume, alertSettings.soundType,
      alertSettings.canceledSoundType, alertSettings.repeatMode, alertSettings.canceledRepeatMode]);

  /* ── New-order alert (§13) ─────────────────────────────────────────────
     "Alert once, only for an order that genuinely arrived while this board
     was already open."

       seenReceivedRef  every order id ever observed in "received". An id in
                        here can never alert again, so a 4s poll, a refocus,
                        a language switch or a re-render replays nothing.
       hasSeededRef     the FIRST pass after mount only records what was
                        already waiting and returns silently — which is what
                        stops a burst of alerts when a kitchen opens to a
                        backlog.
       status filter    only "received" is considered, so preparing→ready and
                        any admin-side transition is structurally incapable
                        of making a sound. */
  /* Phase 130.3a — the same rule, now kept by the runtime so it survives a
     remount: the first pass seeds what is already waiting silently (only a
     cycle this tab already admitted, and that is still Received, resumes);
     later passes admit ids never seen before. Every pass also tells the
     scheduler which orders are still Received — Start Preparing, a cancel
     or any other exit ends that order's repeats immediately. Arrivals in
     one detection cycle share one sound. */
  useEffect(() => {
    const receivedIds = restaurantOrders
      .filter((o) => o.status === "received")
      .map((o) => o.orderId);
    alertRuntime.current?.observe(ALERT_PURPOSE_IDS.NEW_ORDER, receivedIds);
  }, [restaurantOrders, alertRuntime, restaurant.slug]);

  /* ── External cancellation detection (§15/§16/§44) ─────────────────────
     Derived from each order's OWN history rather than from transitions this
     board happened to witness. That is the whole point: a cancellation that
     arrives while the screen is locked, or while nobody is looking, must
     still produce an alert. recordKitchenCancellation is idempotent by
     orderId, so re-scanning every poll creates each record exactly once.

     Sound is suppressed on the first pass after mount, for the same reason
     the new-order alert seeds silently: a refresh must not replay a backlog
     (§16). The alert itself is still created, so nothing is lost — it is the
     noise that is skipped, never the information. */
  useEffect(() => {
    const canceled = restaurantOrders.filter((o) => o.status === "canceled");
    let created = 0;

    for (const order of canceled) {
      const priorStatus = priorKitchenStatus(order);
      /* Phase 96.1 §2 — skip ONLY when the prior state is known AND was past
         kitchen work (already Ready, or delivered). A null prior status means
         the order carries no usable history, and Phase 96 dropped those
         silently. That was wrong: a cancellation matters operationally even
         when its metadata is incomplete, so it is recorded with priorStatus
         null and the alert says plainly that the prior state is unknown
         rather than guessing one. */
      if (priorStatus && !KITCHEN_RELEVANT_STATUSES.includes(priorStatus)) continue;
      if (recordKitchenCancellation(restaurant.slug, order, priorStatus, timeZone)) created += 1;
    }

    if (created > 0) reloadCancellations();
  }, [restaurantOrders, restaurant.slug, timeZone, reloadCancellations]);

  /* ── The cancellation chime (§1) ───────────────────────────────────────
     Phase 96 suppressed this on the first pass after mount so a refresh could
     not replay a backlog. That also silenced every cancellation that arrived
     while the kitchen screen was LOCKED — which is precisely the situation
     the alert exists for. A cook returning to the pass found a red panel that
     had never made a sound.

     Idempotency now lives on the record instead of on the session: each
     cancellation remembers whether its own sound has been emitted, so it can
     be played late (on the next open) and still never twice. A refresh,
     re-render, language switch or theme change finds every record already
     marked and stays silent.

     Several unheard cancellations produce ONE notification, not a queue of
     chimes — the panel above already carries the count, and an alarm that
     fires five times is an alarm people learn to ignore. */
  /* Phase 130.3a — the scheduler is told which cancellations are still
     unacknowledged on every change, so Acknowledge ends that one's repeats
     at once and never anyone else's. A cancellation is ADMITTED only at its
     first notification (soundNotifiedAt still empty) — an already-notified
     record is never re-admitted because a setting changed; it continues
     only if this tab's ledger says its cycle was still running. */
  useEffect(() => {
    const rt = alertRuntime.current;
    rt?.sync(
      ALERT_PURPOSE_IDS.CANCELED_ORDER,
      cancellations.filter((c) => !c.acknowledgedAt).map((c) => c.orderId)
    );
    const unheard = cancellations.filter((c) => !c.acknowledgedAt && !c.soundNotifiedAt);
    if (unheard.length === 0) return;

    /* Persisted BEFORE playing, so a throw mid-playback can never leave a
       record unmarked and replaying on the next mount. */
    markKitchenCancellationsNotified(
      restaurant.slug,
      unheard.map((c) => c.orderId)
    );
    reloadCancellations();
    rt?.admit(ALERT_PURPOSE_IDS.CANCELED_ORDER, unheard.map((c) => c.orderId));
  }, [cancellations, restaurant.slug, reloadCancellations, alertRuntime]);

  /* ── One-shot entrance bookkeeping (§13/§43) ───────────────────────────
     Mirrors the audio seeding rule and for the same reason: a board that
     already has ten tickets must not animate all ten when the kitchen opens,
     refreshes or regains focus. After the first pass a ticket is either
     genuinely NEW (an id never seen) or MOVED (its status changed). Both
     mount into their column, which is where the entrance plays; nothing
     travels across the board. Marks clear on a timer so a later poll cannot
     replay them. */
  const prevStatusRef = useRef(new Map());
  const boardSeededRef = useRef(false);
  const [enterKinds, setEnterKinds] = useState({});

  useEffect(() => {
    const prev = prevStatusRef.current;
    const next = new Map();
    const kinds = {};

    for (const order of restaurantOrders) {
      next.set(order.orderId, order.status);
      if (!boardSeededRef.current) continue;
      const before = prev.get(order.orderId);
      if (before === undefined) kinds[order.orderId] = "new";
      else if (before !== order.status) kinds[order.orderId] = "moved";
    }

    prevStatusRef.current = next;
    boardSeededRef.current = true;

    if (Object.keys(kinds).length === 0) return undefined;
    setEnterKinds(kinds);
    const clear = setTimeout(() => setEnterKinds({}), 900);
    return () => clearTimeout(clear);
  }, [restaurantOrders]);

  /* ── Advance one ticket (§11/§12) ──────────────────────────────────────
     Double-activation is refused two ways: the button is disabled for this
     order the instant it is pressed, and updateCustomerOrderStatus is itself
     idempotent (moving an order to the status it already holds appends no
     duplicate history). No confirmation, no undo, no spinner — the write is
     synchronous, and a fake loading state for localStorage would be theatre.

     The shape is already what a backend needs: identify the order, attempt
     the transition, and act on the RESULT rather than assuming success. When
     this becomes a request, the failure branch is where a retry goes. */
  function handleAdvance(order) {
    const transition = TRANSITIONS[order.status];
    if (!transition || updatingOrderId === order.orderId) return;

    setUpdatingOrderId(order.orderId);
    const updated = updateCustomerOrderStatus(order.orderId, transition.next, transition.historyLabel);

    if (updated) {
      /* Optimistic local update so the card moves columns immediately rather
         than waiting for the next 4s poll. */
      setAllOrders((prev) => prev.map((o) => (o.orderId === order.orderId ? updated : o)));
      setToastMessage(t(TOAST_KEY[order.status], transition.toast));
      setToastVisible(true);
    }

    setUpdatingOrderId(null);
  }

  function handleAcknowledge(orderId) {
    if (acknowledgeKitchenCancellation(restaurant.slug, orderId)) reloadCancellations();
  }

  const restaurantName = restaurantDisplayName(restaurantSettings, restaurant.name);

  return (
    <>
      <Topbar
        className="topbar--kitchen"
        left={
          <div className="kb-identity">
            <BrandMarkStatic size={20} className="kb-identity__mark" />
            <span className="kb-identity__divider" aria-hidden="true" />
            {/* §27 — the shared component, so a missing or broken logo URL
                degrades to name-only instead of a broken-image glyph. */}
            <RestaurantIdentity
              name={restaurantName}
              logoUrl={restaurantSettings.logoUrl}
              variant="compact"
            />
          </div>
        }
        center={<span className="kb-topbar-title">{t("kitchen.kitchenBoard", "Kitchen board")}</span>}
        right={
          <div className="kb-topbar-right">
            <LanguageSwitcher variant="compact" className="kb-lang-switcher" />
            {/* §26 — no staff name and no role. This is a shared device; the
                person at the pass is not "signed in" in any personal sense. */}
            <Button variant="outline" size="sm" icon={Lock} onClick={onSignOut}>
              {t("kitchen.lockKitchen", "Lock Kitchen")}
            </Button>
          </div>
        }
      />

      <main className="container container--kb">
        <header className="kb-header anim-rise">
          <div className="kb-header__counts">
            <span className="kb-header__active">
              {activeCount}{" "}
              {t(
                activeCount !== 1 ? "kitchen.activeOrders" : "kitchen.activeOrder",
                activeCount !== 1 ? "active orders" : "active order"
              )}
            </span>
          </div>
          {/* §19 — quiet by design once everything is acknowledged. A standing
              red badge over settled history would train staff to ignore red. */}
          {acknowledgedCancellations.length > 0 && (
            <button
              type="button"
              className="kb-history-btn"
              onClick={() => setHistoryOpen(true)}
            >
              <History size={14} strokeWidth={2.2} aria-hidden="true" />
              {t("kitchen.recentlyCanceled", "Recently Canceled")} ({acknowledgedCancellations.length})
            </button>
          )}
        </header>

        {/* §17 — above the board, never over it. The board stays usable while
            this is on screen; a modal would stop service to deliver news. */}
        {pendingCancellations.length > 0 && (
          <CancellationAlerts
            records={pendingCancellations}
            timeZone={timeZone}
            onAcknowledge={handleAcknowledge}
          />
        )}

        {/* Phase 96.1 §6 — the board is NEVER replaced by a centred empty
            state. An empty kitchen still shows Received | Preparing | Ready
            (or the status tabs), so the room keeps its spatial familiarity,
            the layout does not transform the moment the last ticket clears,
            and a new order has a stable place to appear in. Each column
            carries its own light hint instead. */}
        {isCompactBoard ? (
          <TabbedBoard
            ordersByStatus={ordersByStatus}
            activeTab={activeTab}
            onTabChange={setActiveTab}
            now={now}
            updatingOrderId={updatingOrderId}
            enterKinds={enterKinds}
            onAdvance={handleAdvance}
          />
        ) : (
          <div className="kb-columns">
            {BOARD_COLUMNS.map((col) => (
              <BoardColumn
                key={col.status}
                column={col}
                orders={ordersByStatus[col.status] || []}
                now={now}
                updatingOrderId={updatingOrderId}
                enterKinds={enterKinds}
                onAdvance={handleAdvance}
              />
            ))}
          </div>
        )}
      </main>

      {historyOpen && (
        <RecentlyCanceledModal
          records={acknowledgedCancellations}
          timeZone={timeZone}
          onClose={() => setHistoryOpen(false)}
        />
      )}

      <Toast visible={toastVisible} message={toastMessage} onDone={() => setToastVisible(false)} />
    </>
  );
}

/* ── Too narrow for three columns: one status at a time, chosen by tab (§24)
   ──────────────────────────────────────────────────────────────────────── */
function TabbedBoard({ ordersByStatus, activeTab, onTabChange, now, updatingOrderId, enterKinds, onAdvance }) {
  const { t } = useLanguage();
  const column = BOARD_COLUMNS.find((c) => c.status === activeTab) || BOARD_COLUMNS[0];
  const orders = ordersByStatus[column.status] || [];

  return (
    <>
      {/* The tab strip follows the document direction, so Arabic reads
          Received → Preparing → Ready right-to-left without any reversed
          array: the order of the journey is the order of the language (§25). */}
      <div className="kb-tabs anim-rise" role="tablist">
        {BOARD_COLUMNS.map((col) => {
          const count = ordersByStatus[col.status]?.length || 0;
          const isActive = col.status === activeTab;
          return (
            <button
              key={col.status}
              type="button"
              role="tab"
              aria-selected={isActive}
              className={`kb-tab ${isActive ? "kb-tab--active" : ""}`}
              onClick={() => onTabChange(col.status)}
            >
              <span className={`kb-column__dot kb-column__dot--${col.tone}`} aria-hidden="true" />
              <span className="kb-tab__label">{t(`status.${col.status}`, col.label)}</span>
              <span className="kb-tab__count">{count}</span>
            </button>
          );
        })}
      </div>

      <div className="kb-column__body">
        {orders.length === 0 ? (
          <p className="kb-column__empty">{t(EMPTY_MSG_KEY[column.status], "No orders here")}</p>
        ) : (
          orders.map((order) => (
            <KitchenOrderCard
              key={order.orderId}
              order={order}
              now={now}
              isUpdating={updatingOrderId === order.orderId}
              enterKind={enterKinds[order.orderId]}
              onAdvance={() => onAdvance(order)}
            />
          ))
        )}
      </div>
    </>
  );
}

/* ── One board column, on a viewport wide enough for three ───────────────── */
/* Phase 130.1a — exported for the Settings preview, which renders the real
   column and ticket components from demo orders with a fixed `now`. */
export function BoardColumn({ column, orders, now, updatingOrderId, enterKinds, onAdvance }) {
  const { t } = useLanguage();
  return (
    <section className="kb-column">
      <div className="kb-column__header">
        <span className={`kb-column__dot kb-column__dot--${column.tone}`} aria-hidden="true" />
        <h2 className="kb-column__title">{t(`status.${column.status}`, column.label)}</h2>
        <span className="kb-column__count">{orders.length}</span>
      </div>

      {/* No overflow and no max-height: the column grows and the PAGE scrolls,
          so staff are never trapped in three separate scroll positions (§21). */}
      <div className="kb-column__body">
        {orders.length === 0 ? (
          <p className="kb-column__empty">{t(EMPTY_MSG_KEY[column.status], "No orders here")}</p>
        ) : (
          orders.map((order) => (
            <KitchenOrderCard
              key={order.orderId}
              order={order}
              now={now}
              isUpdating={updatingOrderId === order.orderId}
              enterKind={enterKinds[order.orderId]}
              onAdvance={() => onAdvance(order)}
            />
          ))
        )}
      </div>
    </section>
  );
}

/* The prior-state sentence, resolved in one place so the alert panel and the
   history list can never word it differently.

   Phase 96.1 §2 — a null prior status is reported as unavailable rather than
   guessed. "Had not been started" would be a specific operational claim, and
   making it up about an order whose history is missing could send a cook to
   check a pan that was never on. */
function usePriorStatusLabel() {
  const { t } = useLanguage();
  return (priorStatus) => {
    if (priorStatus === "preparing") return t("kitchen.wasAlreadyPreparing", "Was already being prepared");
    if (priorStatus === "received") return t("kitchen.wasWaitingToStart", "Had not been started");
    return t("kitchen.priorStatusUnavailable", "Previous status unavailable");
  };
}

/* ── Persistent cancellation alerts (§17/§18) ────────────────────────────── */
function CancellationAlerts({ records, timeZone, onAcknowledge }) {
  const { t } = useLanguage();
  const priorLabel = usePriorStatusLabel();
  return (
    <section className="kb-cancels anim-rise" role="alert" aria-live="polite">
      <div className="kb-cancels__head">
        <Ban size={15} strokeWidth={2.4} aria-hidden="true" />
        <span className="kb-cancels__count">
          {records.length === 1
            ? t("kitchen.oneCancellationNeedsAttention", "1 cancellation needs attention")
            : t("kitchen.cancellationsNeedAttention", "{n} cancellations need attention").replace(
                "{n}",
                records.length
              )}
        </span>
      </div>

      <div className="kb-cancels__list">
        {records.map((record) => (
          <div className="kb-cancel" key={record.orderId}>
            <div className="kb-cancel__main">
              <p className="kb-cancel__title">
                {/* The word CANCELED carries the meaning, so the red is
                    reinforcement rather than the message itself (§37). */}
                <span className="kb-cancel__flag">{t("status.canceled", "Canceled")}</span>
                <span className="kb-cancel__table">
                  {record.tableNumber === null || record.tableNumber === undefined
                    ? t("staffOrder.directOrder", "Direct Order")
                    : `${t("customer.yourTable", "Table")} ${record.tableNumber}`}
                </span>
              </p>
              <p className="kb-cancel__meta">
                {record.orderId} · {formatClock(record.canceledAt, timeZone)}
              </p>

              {/* §17 — being told it was ALREADY COOKING is the difference
                  between "never mind" and "stop the pan now". */}
              <p
                className={`kb-cancel__state ${
                  record.priorStatus === "preparing" ? "kb-cancel__state--preparing" : ""
                } ${!record.priorStatus ? "kb-cancel__state--unknown" : ""}`}
              >
                {priorLabel(record.priorStatus)}
              </p>

              {record.items?.length > 0 && (
                <ul className="kb-cancel__items">
                  {record.items.map((line, i) => (
                    <li key={`${record.orderId}-${i}`}>
                      <span className="kb-cancel__qty">{line.quantity}×</span> {line.name}
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <Button
              variant="outline"
              size="md"
              icon={Check}
              onClick={() => onAcknowledge(record.orderId)}
            >
              {t("kitchen.acknowledge", "Acknowledge")}
            </Button>
          </div>
        ))}
      </div>
    </section>
  );
}

/* ── Recently Canceled — read-only history for this business day (§19) ───── */
function RecentlyCanceledModal({ records, timeZone, onClose }) {
  const { t } = useLanguage();
  const priorLabel = usePriorStatusLabel();
  return (
    <Modal
      open
      onClose={onClose}
      title={t("kitchen.recentlyCanceled", "Recently Canceled")}
      footer={
        <Button variant="ghost" onClick={onClose}>
          {t("common.close", "Close")}
        </Button>
      }
    >
      <p className="dd-scope">{t("kitchen.todayOnly", "This business day only")}</p>
      <div className="kb-history">
        {records.map((record) => (
          <div className="kb-history__row" key={record.orderId}>
            <div className="kb-history__head">
              <span className="kb-history__table">
                {record.tableNumber === null || record.tableNumber === undefined
                  ? t("staffOrder.directOrder", "Direct Order")
                  : `${t("customer.yourTable", "Table")} ${record.tableNumber}`}
              </span>
              <span className="kb-history__time">{formatClock(record.canceledAt, timeZone)}</span>
            </div>
            <p className="kb-history__meta">
              {record.orderId} · {priorLabel(record.priorStatus)}
            </p>
            {record.items?.length > 0 && (
              <p className="kb-history__items">
                {record.items.map((l) => `${l.quantity}× ${l.name}`).join(" · ")}
              </p>
            )}
          </div>
        ))}
      </div>
    </Modal>
  );
}

/* ── One kitchen ticket ──────────────────────────────────────────────────── */
function KitchenOrderCard({ order, now, isUpdating, onAdvance, enterKind }) {
  const transition = TRANSITIONS[order.status];
  const isReady = order.status === "ready";
  const { t } = useLanguage();

  const timer = resolveTimer(order, now);
  const urgency = resolveTimerUrgency(order, timer);
  const isDelayed = urgency !== "normal";

  return (
    /* enterKind drives a ONE-SHOT entrance. A card changing status unmounts
       from one column and mounts in the other, so the destination mount is the
       natural hook: no card travels across the board and staff never lose a
       ticket they were reading. */
    <Card
      className={`kb-card ${isDelayed ? "kb-card--delayed" : ""} ${
        enterKind ? `kb-card--enter kb-card--enter-${enterKind}` : ""
      }`}
    >
      <div className="kb-card__top">
        <div className="kb-card__ident">
          {/* §3 — the table is the headline. A cook reads this from the pass,
              several feet away, and everything else on the ticket is detail
              they only need once they have found the right ticket. */}
          {/* Phase 112.0 — the headline a cook reads from the pass. An order
              with no table is named by what it is, never "Table" followed by
              nothing. */}
          <p className="kb-card__table">
            {order.tableId
              ? `${t("customer.yourTable", "Table")} ${order.tableNumber}`
              : t("staffOrder.directOrder", "Direct Order")}
          </p>
          <p className="kb-card__id">{order.orderId}</p>
        </div>

        {timer && (
          <div className="kb-card__timer-wrap">
            {isReady ? (
              /* §10 — a Ready ticket is no longer late, it is waiting. The
                 preparation clock stops and a different one starts, so amber
                 and red cannot follow a ticket the kitchen has finished. */
              <span className="kb-timer kb-timer--ready">
                <Clock size={12} strokeWidth={2.3} aria-hidden="true" />
                {t("kitchen.readyForMinutes", "Ready for {n} min").replace(
                  "{n}",
                  Math.floor(timer.elapsedMs / 60000)
                )}
              </span>
            ) : (
              <>
                <span className={`kb-timer kb-timer--${urgency}`}>
                  <Timer size={12} strokeWidth={2.3} aria-hidden="true" />
                  {formatTimer(timer.elapsedMs)}
                </span>
                {isDelayed && (
                  <span className={`kb-delayed ${urgency === "critical" ? "kb-delayed--critical" : ""}`}>
                    <AlertTriangle size={11} strokeWidth={2.4} aria-hidden="true" />
                    {t("kitchen.delayed", "Delayed")}
                  </span>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div className="kb-card__items">
        {order.items.map((line) => (
          <KitchenLineItem key={line.cartItemId} line={line} />
        ))}
      </div>

      {transition && (
        <div className="kb-card__action">
          <Button
            full
            size="md"
            variant={order.status === "received" ? "primary" : "ready"}
            disabled={isUpdating}
            onClick={onAdvance}
          >
            {t(BUTTON_LABEL_KEY[order.status], transition.buttonLabel)}
          </Button>
        </div>
      )}

      {isReady && (
        <div className="kb-card__waiting">
          <Clock size={14} strokeWidth={2} aria-hidden="true" />
          <span>{t("kitchen.waitingForPickup", "Waiting for pickup / service")}</span>
        </div>
      )}
    </Card>
  );
}

/* ── One item line ───────────────────────────────────────────────────────── */
function KitchenLineItem({ line }) {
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
    /* §8 — each menu item is its own GROUP, not a paragraph in a run of text.
       Phase 96 separated items by spacing alone, and a first item carrying
       several choices, a removal and a long note ran straight into the second
       product: the note looked like it belonged to whatever followed it.

       The group now carries its own surface and a rule above it, and every
       detail line is indented INSIDE that surface, so a modifier or note is
       visibly attached to its own item. */
    <div className="kb-item kb-item--group">
      <p className="kb-item__head">
        <span className="kb-item__qty">{line.quantity}×</span>
        <span className="kb-item__name">{line.name}</span>
      </p>

      {(hasRemovals || hasChoices || hasAddOns || hasNotes) && (
        <div className="kb-item__custom">
          {/* §5 — a removal is an instruction NOT to do something, and it
              reads the same as an add-on if it is styled the same. It gets a
              struck-through marker and the word "NO" spelled out, so the
              meaning survives a greyscale screen and a colour-blind cook. */}
          {hasRemovals && (
            <p className="kb-item__custom-row kb-removal">
              <span className="kb-removal__label">
                <Ban size={11} strokeWidth={2.6} aria-hidden="true" />
                {t("kitchen.removeLabel", "NO")}
              </span>
              <span className="kb-removal__value">{line.selectedRemovals.join(", ")}</span>
            </p>
          )}

          {Object.entries(choicesByGroup).map(([groupName, options]) => (
            <p className="kb-item__custom-row" key={groupName}>
              <span className="kb-item__custom-label">{groupName}:</span> {options.join(", ")}
            </p>
          ))}

          {hasAddOns && (
            <p className="kb-item__custom-row">
              <span className="kb-item__custom-label">{t("common.extrasLabel", "Extras")}:</span>{" "}
              {line.selectedPaidAddOns.map((a) => a.name).join(", ")}
            </p>
          )}

          {/* §6 — notes are preparation-critical, so they are never clamped,
              collapsed or hidden behind "show more". They get their own
              surface and a label, which is what separates them from ordinary
              modifier text without shouting over the item name. */}
          {hasNotes && (
            <p className="kb-note">
              <span className="kb-note__label">{t("common.noteLabel", "Note")}</span>
              <span className="kb-note__text">{line.notes}</span>
            </p>
          )}
        </div>
      )}
    </div>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────────────── */

/* When did this order reach the given status? Read from the statusHistory the
   order already carries — nothing is written to order data to support timers.
   Falls back to updatedAt for any order whose history predates a status. */
function statusReachedAt(order, status) {
  const entry = order.statusHistory?.find((e) => e.status === status);
  return entry?.at || order.updatedAt || null;
}

/* FIFO key for a column: the moment the ticket ENTERED that state. For
   Received that is the order's creation; for Preparing and Ready it is when
   the kitchen moved it, so "oldest in this state first" is literally true
   rather than an approximation via creation time (§2). */
function statusSortTime(order, status) {
  const at = status === "received" ? order.createdAt : statusReachedAt(order, status);
  const ms = new Date(at || order.createdAt).getTime();
  return Number.isNaN(ms) ? 0 : ms;
}

/* The state a cancelled order was in immediately before it was cancelled —
   the last history entry that is not itself the cancellation. This is what
   tells a cook whether food is currently on the heat (§17/§45). */
export function priorKitchenStatus(order) {
  const history = order?.statusHistory;
  if (!Array.isArray(history) || history.length === 0) return null;

  for (let i = history.length - 1; i >= 0; i -= 1) {
    if (history[i].status !== "canceled") return history[i].status;
  }
  return null;
}

/**
 * How long this ticket has been running, and whether that number is still
 * moving. Derived purely from timestamps + the board clock — no stored timer
 * state anywhere.
 *
 *   received / preparing → elapsed since the order was RECEIVED, still
 *                          running. Starting preparation does not reset it
 *                          (§8): the guest has been waiting since they
 *                          ordered, not since the kitchen got to it.
 *   ready                → time since it was marked ready, still running,
 *                          because "Ready for 12 min" is the useful number
 *                          for a plate sitting under the pass (§10).
 *
 * @returns {{running: boolean, elapsedMs: number}|null}
 */
function resolveTimer(order, now) {
  if (order.status === "ready") {
    const readyAt = statusReachedAt(order, "ready");
    const readyMs = readyAt ? new Date(readyAt).getTime() : NaN;
    if (Number.isNaN(readyMs)) return null;
    return { running: true, elapsedMs: Math.max(0, now - readyMs) };
  }

  const startMs = new Date(order.createdAt).getTime();
  if (Number.isNaN(startMs)) return null;
  return { running: true, elapsedMs: Math.max(0, now - startMs) };
}

/**
 * How late is this ticket, in three steps.
 *
 * Built on the frozen order.estimatedPrepMinutes the guest was quoted at
 * checkout, so kitchen and customer are judged against one number.
 *
 *   normal    elapsed <= estimate         calm
 *   delayed   estimate < elapsed < 150%   amber
 *   critical  elapsed >= 150% of estimate red
 *
 * §9 — an order with no estimate, a zero, a negative or a non-integer gets
 * "normal" and therefore no delay styling at all. Inventing a fallback of
 * "about fifteen minutes" would manufacture lateness that nobody promised,
 * and a red ticket that means nothing is worse than no colour.
 *
 * Ready tickets are excluded before this is called (§10).
 */
function resolveTimerUrgency(order, timer) {
  if (!timer || order.status === "ready") return "normal";
  const estimate = order.estimatedPrepMinutes;
  if (!Number.isInteger(estimate) || estimate <= 0) return "normal";

  const estimateMs = estimate * 60000;
  if (timer.elapsedMs >= estimateMs * 1.5) return "critical";
  if (timer.elapsedMs > estimateMs) return "delayed";
  return "normal";
}

/** mm:ss, widening to h:mm:ss only once an hour has passed. */
function formatTimer(ms) {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(seconds)}` : `${pad(minutes)}:${pad(seconds)}`;
}

/* Wall-clock time of a cancellation, in the RESTAURANT's timezone (§3).

   Phase 96 used the device clock, which meant a tablet left on another
   timezone — or a manager checking in from abroad — read a cancellation time
   that never happened in that kitchen. The fallback chain is the shared
   helper's: configured zone → Asia/Amman.

   24h and locale-free on purpose: a kitchen reads a clock, not a date. */
function formatClock(iso, timeZone) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";

  const parts = getRestaurantClockParts(timeZone, date, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  if (!parts) return "";

  const get = (type) => parts.find((part) => part.type === type)?.value;
  const hour = Number(get("hour"));
  const minute = get("minute");
  if (!Number.isFinite(hour) || minute === undefined) return "";
  /* Some engines render midnight as "24" under hour12:false. */
  return `${String(hour % 24).padStart(2, "0")}:${minute}`;
}
