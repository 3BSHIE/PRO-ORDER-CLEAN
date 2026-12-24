import { useMemo, useState } from "react";
import { ClipboardList, Timer, Wallet, BellRing, LogOut, Lock, LineChart } from "lucide-react";
import Topbar from "../../../../components/layout/Topbar.jsx";
import Button from "../../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../../components/brand/BrandMarkStatic.jsx";
import LanguageSwitcher from "../../../../components/i18n/LanguageSwitcher.jsx";
import RestaurantIdentity from "../../../customer/components/RestaurantIdentity.jsx";
import { ADMIN_NAV_ITEMS, ROLE_LABEL, AdminSidebar, AdminTopbarIdentity } from "../../AdminLayout.jsx";
import { StaffOrderingNavView } from "../../StaffOrderingNav.jsx";
import { KpiCardView, StatCardView, RecentOrderCard } from "../../AdminDashboardScreen.jsx";
import RevenueAnalytics from "../../RevenueAnalytics.jsx";
import { AcceptingOrdersCardView } from "../../AcceptingOrdersCard.jsx";
import { BusyModeCardView } from "../../BusyModeCard.jsx";
import NeedsAttentionSection from "../../NeedsAttentionSection.jsx";
import {
  LiveOrderCard,
  CombineHintRow,
  FILTER_TABS,
  FILTER_TAB_KEY,
  FILTER_COUNT_TABS,
  FILTER_PREDICATE,
  liveOrdersSubtitle,
} from "../../AdminLiveOrdersScreen.jsx";
import { BoardColumn, BOARD_COLUMNS } from "../../../kitchen/KitchenBoardScreen.jsx";
import { useLanguage } from "../../../../i18n/useLanguage.js";
import { buildRestaurantThemeVars } from "../../../../lib/theme.js";
import { canViewPage, can, PERMISSIONS } from "../../../../lib/permissions.js";
import { buildAttentionItems } from "../../../../lib/operationalAttention.js";
import { getAcceptingOrdersState } from "../../../../lib/acceptingOrders.js";
import {
  filterToday,
  summarizeRevenue,
  summarizeOrderStatuses,
  summarizeTopItems,
  summarizePeakTimes,
} from "../../../../lib/dashboardStats.js";
import {
  currentAnchor,
  normalizeAnchor,
  shiftAnchor,
  getPeriodRange,
  isCurrentPeriod,
  filterOrdersToPeriod,
  formatPeriodLabel,
} from "../../../../lib/revenuePeriods.js";
import {
  buildPreviewHistory,
  buildPreviewOrders,
  PREVIEW_SESSIONS,
  PREVIEW_TABLES,
} from "../../../../lib/previewExperiences.js";

/**
 * Staff previews — Phase 130.1a, made faithful in 130.1b.
 *
 * Admin Dashboard, Cashier Workspace and Kitchen Display as they look with
 * the current draft, drawn from the REAL pieces of those screens and fed with
 * the fictional, deterministic data in lib/previewExperiences.js.
 *
 * Phase 130.1b — the Admin preview is the whole Overview, in the live
 * screen's order: the KPI row, Revenue Analytics, Operations (Accepting
 * Orders and Busy Mode), Needs Attention, Order status and Recent orders —
 * every figure computed by the same dashboardStats / revenuePeriods /
 * operationalAttention functions the live screen uses, over the demo orders.
 * The Cashier preview counts its tabs and offers to combine bills exactly as
 * Live Orders does. Controls answer like the real ones — the revenue lens
 * steps, the tabs filter, Busy Mode toggles, tickets advance — but every
 * answer is LOCAL state inside this preview: nothing is written, sent,
 * printed or navigated.
 *
 * What is deliberately NOT mounted: AdminLayout, the screens themselves, the
 * route wrappers, auth, sessions, polling hooks, staff-call detection and its
 * sounds, the orders/bills/prep-time stores, printing, the revenue report and
 * drill-down, and AI.
 *
 * Theme: staff surfaces take buildRestaurantThemeVars only — the colours and
 * the appearance — exactly as RestaurantTheme gives them in the live app.
 * The guest-only heading/body fonts are never applied here.
 */
const noop = () => {};
const RECENT_ORDERS_LIMIT = 8;

/* The live dashboard's label keys, per card. */
const STAT_LABEL = {
  ordersToday: ["admin.ordersToday", "Orders Today"],
  activeOrders: ["admin.activeOrders", "Active Orders"],
  pendingPayments: ["admin.pendingPayments", "Pending Payments"],
  staffCalls: ["staff.staffCalls", "Staff Calls"],
  waitingPrep: ["admin.waitingPrep", "Waiting Prep"],
  preparing: ["status.preparing", "Preparing"],
  readyToServe: ["admin.readyToServe", "Ready to Serve"],
  completed: ["admin.completed", "Completed"],
  canceled: ["status.canceled", "Canceled"],
};

/* A card that is a destination in the live app is a real button here too; it
   simply goes nowhere. */
const DEMO_ACTION = { onClick: noop, props: {} };

/* One open, fictional staff call (table 12), two minutes old at `now`. */
function previewCalls(now) {
  return [{ id: "preview-call-1", tableNumber: 12, status: "open", createdAt: new Date(now - 2 * 60000).toISOString(), services: [] }];
}

function StaffTheme({ settings, scope, children }) {
  return (
    <div className={`restaurant-theme restaurant-theme--${scope} stp-staff`} style={buildRestaurantThemeVars(settings)}>
      {children}
    </div>
  );
}

function AdminShellPreview({ settings, restaurantName, role, activeKey, children }) {
  const { t } = useLanguage();
  const session = PREVIEW_SESSIONS[role];
  const items = ADMIN_NAV_ITEMS.filter((item) => canViewPage(session, item.key));
  const [roleKey, roleFallback] = ROLE_LABEL[session.role] || ROLE_LABEL.admin;
  return (
    <>
      <Topbar
        className="topbar--admin"
        left={<AdminTopbarIdentity roleLabel={t(roleKey, roleFallback)} />}
        right={
          <div className="ad-topbar-right">
            <LanguageSwitcher variant="compact" className="ad-topbar-lang-switcher" />
            <Button variant="outline" size="sm" icon={LogOut} onClick={noop}>
              {t("common.signOut", "Sign out")}
            </Button>
          </div>
        }
      />
      <div className="ad-shell">
        <AdminSidebar
          name={restaurantName}
          logoUrl={settings.logoUrl}
          items={items}
          activeKey={activeKey}
          openCallCount={1}
          onItem={noop}
          navLabel={t("admin.overview", "Overview")}
          t={t}
        >
          {can(session, PERMISSIONS.STAFF_ORDERS_CREATE) && (
            <StaffOrderingNavView tables={PREVIEW_TABLES} activeContext={null} onSelect={noop} />
          )}
        </AdminSidebar>
        <main className="container container--admin ad-shell__main">{children}</main>
      </div>
    </>
  );
}

/* ── Admin Dashboard: the whole Overview ─────────────────────────────────── */
export function AdminDashboardPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  const session = PREVIEW_SESSIONS.admin;
  const timeZone = settings.timeZone;
  const at = useMemo(() => new Date(now), [now]);

  const orders = useMemo(
    () => [...buildPreviewOrders(now, language), ...buildPreviewHistory(now, language)],
    [now, language]
  );
  const calls = useMemo(() => previewCalls(now), [now]);

  const ordersToday = useMemo(() => filterToday(orders, at, timeZone), [orders, at, timeZone]);
  const todayRevenue = useMemo(() => summarizeRevenue(ordersToday), [ordersToday]);
  const todayStatuses = useMemo(() => summarizeOrderStatuses(ordersToday), [ordersToday]);
  const allTimeStatuses = useMemo(() => summarizeOrderStatuses(orders), [orders]);
  const attention = useMemo(
    () => buildAttentionItems({ orders, staffCalls: calls, now }),
    [orders, calls, now]
  );

  /* Revenue Analytics — the live screen's lens arithmetic, over the demo. */
  const [periodType, setPeriodType] = useState("day");
  const [periodAnchor, setPeriodAnchor] = useState(null);
  const effectiveAnchor = periodAnchor ?? currentAnchor(timeZone, periodType, at);
  const periodRange = useMemo(() => getPeriodRange(effectiveAnchor, periodType), [effectiveAnchor, periodType]);
  const periodOrders = useMemo(
    () => filterOrdersToPeriod(orders, timeZone, periodRange),
    [orders, timeZone, periodRange]
  );
  const periodRevenue = useMemo(() => summarizeRevenue(periodOrders), [periodOrders]);
  const periodTopItems = useMemo(() => summarizeTopItems(periodOrders), [periodOrders]);
  const periodPeakTimes = useMemo(() => summarizePeakTimes(periodOrders, timeZone), [periodOrders, timeZone]);
  const period = {
    type: periodType,
    range: periodRange,
    label: formatPeriodLabel(periodRange, language),
    atCurrent: isCurrentPeriod(effectiveAnchor, periodType, timeZone, at),
    anchor: effectiveAnchor,
    todayKey: currentAnchor(timeZone, "day", at),
  };
  const follow = (next, type) => setPeriodAnchor(isCurrentPeriod(next, type, timeZone, at) ? null : next);

  /* Operations — the draft's own working hours decide "Auto"; the choice and
     Busy Mode live here only. */
  const [mode, setMode] = useState("auto");
  const accepting = getAcceptingOrdersState(mode, settings, { now: at });
  const [prep, setPrep] = useState({ busyModeEnabled: false, basePrepMinutes: 15, busyExtraMinutes: 10 });

  const kpis = [
    { key: "ordersToday", value: todayStatuses.total, icon: ClipboardList },
    { key: "activeOrders", value: allTimeStatuses.active, icon: Timer },
    { key: "pendingPayments", value: todayRevenue.pendingCount, icon: Wallet },
    { key: "staffCalls", value: calls.length, icon: BellRing },
  ];
  const statuses = [
    { key: "waitingPrep", value: allTimeStatuses.received, tone: "received" },
    { key: "preparing", value: allTimeStatuses.preparing, tone: "preparing" },
    { key: "readyToServe", value: allTimeStatuses.ready, tone: "ready" },
    { key: "completed", value: allTimeStatuses.delivered, tone: "neutral" },
    { key: "canceled", value: allTimeStatuses.canceled, tone: "canceled" },
  ];
  const label = (key) => t(STAT_LABEL[key][0], STAT_LABEL[key][1]);
  const recent = useMemo(
    () => [...orders].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, RECENT_ORDERS_LIMIT),
    [orders]
  );

  return (
    <StaffTheme settings={settings} scope="admin">
      <AdminShellPreview settings={settings} restaurantName={restaurantName} role="admin" activeKey="overview">
        <header className="ad-header">
          <h1 className="ad-header__title">{t("admin.dashboardOverview", "Dashboard overview")}</h1>
          <p className="ad-header__subtitle">{t("admin.monitorActivity", "Monitor today's restaurant activity.")}</p>
        </header>

        <div className="ad-kpis">
          {kpis.map((stat) => (
            <KpiCardView key={stat.key} stat={stat} label={label(stat.key)} action={DEMO_ACTION} />
          ))}
        </div>

        <RevenueAnalytics
          revenue={periodRevenue}
          orders={periodOrders}
          topItems={periodTopItems}
          peakTimes={periodPeakTimes}
          timeZone={timeZone}
          period={period}
          onPeriodType={(nextType) => {
            setPeriodType(nextType);
            setPeriodAnchor((current) => (current === null ? null : normalizeAnchor(current, nextType)));
          }}
          onPeriodStep={(delta) => follow(shiftAnchor(effectiveAnchor, periodType, delta), periodType)}
          onPickDate={(dayKey) => follow(normalizeAnchor(dayKey, periodType), periodType)}
          onOpenReport={noop}
          onOpenDetail={noop}
        />

        <div className="ad-section-bar">
          <h2 className="ad-section-title">{t("admin.operations", "Operations")}</h2>
        </div>
        <div className="ad-ops">
          {can(session, PERMISSIONS.ACCEPTING_ORDERS_VIEW) && (
            <AcceptingOrdersCardView
              mode={mode}
              accepting={accepting.accepting}
              reason={accepting.reason}
              workingHours={accepting.workingHours}
              radioName="preview-accepting-orders"
              onSelect={setMode}
            />
          )}
          <BusyModeCardView
            settings={prep}
            canChange={can(session, PERMISSIONS.BUSY_MODE_CHANGE)}
            onToggle={(next) => setPrep((p) => ({ ...p, busyModeEnabled: next }))}
            onSaveConfig={(values) => setPrep((p) => ({ ...p, ...values }))}
          />
        </div>

        <NeedsAttentionSection items={attention} onNavigate={noop} />

        <div className="ad-section-bar">
          <h2 className="ad-section-title">{t("admin.orderStatus", "Order status")}</h2>
        </div>
        <div className="ad-status-row ad-stats--secondary">
          {statuses.map((s) => (
            <StatCardView key={s.key} stat={s} label={label(s.key)} action={DEMO_ACTION} />
          ))}
        </div>

        <div className="ad-section-bar">
          <h2 className="ad-section-title">{t("admin.recentOrders", "Recent orders")}</h2>
          <span className="ad-section-count">
            {t("admin.showing", "Showing")} {recent.length} {t("common.of", "of")} {orders.length}
          </span>
        </div>
        {recent.length === 0 ? (
          <div className="ad-empty">
            <span className="ad-empty__icon"><LineChart size={28} strokeWidth={1.7} /></span>
            <h3 className="ad-empty__title">{t("admin.noOrdersYetPeriod", "No orders yet.")}</h3>
          </div>
        ) : (
          <div className="ad-orders">
            {recent.map((order) => (
              <RecentOrderCard key={order.orderId} order={order} t={t} language={language} />
            ))}
          </div>
        )}
      </AdminShellPreview>
    </StaffTheme>
  );
}

/* ── Cashier Workspace: the cashier's own nav, on Live Orders ───────────── */
export function CashierPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  const session = PREVIEW_SESSIONS.cashier;
  const canBill = can(session, PERMISSIONS.BILLS_MANAGE);
  const orders = useMemo(() => buildPreviewOrders(now, language), [now, language]);
  const [expanded, setExpanded] = useState(null);
  const [filter, setFilter] = useState("all");

  /* The live screen's own predicates and counting rule. */
  const counts = useMemo(() => ({
    active: orders.filter(FILTER_PREDICATE.active).length,
    unpaid: orders.filter(FILTER_PREDICATE.unpaid).length,
  }), [orders]);
  const visible = useMemo(() => {
    const predicate = FILTER_PREDICATE[filter];
    return orders
      .filter((o) => (predicate ? predicate(o, settings.timeZone) : true))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
  }, [orders, filter, settings.timeZone]);

  /* isEligibleForBilling's rule, minus the bills store (the demo has none):
     an unpaid, uncanceled order at a real table. */
  const selectable = useMemo(
    () => orders.filter((o) => o.tableId && o.status !== "canceled" && o.paymentStatus !== "paid"),
    [orders]
  );
  const selectableIds = useMemo(() => new Set(selectable.map((o) => o.orderId)), [selectable]);
  const hints = useMemo(() => {
    const byTable = new Map();
    for (const o of selectable) byTable.set(o.tableId, [...(byTable.get(o.tableId) || []), o]);
    return [...byTable.entries()]
      .filter(([, list]) => list.length >= 2)
      .map(([tableId, list]) => ({
        tableId,
        tableNumber: list[0].tableNumber,
        orders: list,
        total: parseFloat(list.reduce((sum, o) => sum + (Number(o.total) || 0), 0).toFixed(3)),
      }))
      .sort((a, b) => (a.tableNumber || 0) - (b.tableNumber || 0));
  }, [selectable]);

  return (
    <StaffTheme settings={settings} scope="admin">
      <AdminShellPreview settings={settings} restaurantName={restaurantName} role="cashier" activeKey="liveOrders">
        <header className="ad-header">
          <h1 className="ad-header__title">{t("admin.liveOrders", "Live orders")}</h1>
          <p className="ad-header__subtitle">{liveOrdersSubtitle(t, orders.length, restaurantName)}</p>
        </header>
        <div className="ad-filters" role="tablist" aria-label={t("admin.liveOrders", "Live Orders")}>
          {FILTER_TABS.map((tab) => {
            const active = tab.key === filter;
            const count = FILTER_COUNT_TABS.includes(tab.key) ? counts[tab.key] : null;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`ad-filter ${active ? "ad-filter--active" : ""}`}
                onClick={() => setFilter(tab.key)}
              >
                {t(FILTER_TAB_KEY[tab.key], tab.label)}
                {count > 0 && <span className="ad-filter__count">{count}</span>}
              </button>
            );
          })}
        </div>
        {canBill && hints.length > 0 && <CombineHintRow hints={hints} disabled={false} onCombine={noop} />}
        <div className="ad-live-orders">
          {visible.map((order) => (
            <LiveOrderCard
              key={order.orderId}
              order={order}
              expanded={expanded === order.orderId}
              onToggle={() => setExpanded((prev) => (prev === order.orderId ? null : order.orderId))}
              isUpdating={false}
              onMarkDelivered={noop}
              onCancelOrder={noop}
              onMarkAsPaid={noop}
              onPrint={noop}
              combinable={canBill && selectableIds.has(order.orderId)}
              onCombineWith={noop}
            />
          ))}
        </div>
      </AdminShellPreview>
    </StaffTheme>
  );
}

/* ── Kitchen Display: the real board, frozen at `now` ───────────────────── */
const NEXT_STATUS = { received: "preparing", preparing: "ready" };

export function KitchenPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  /* Start Preparing / Mark Ready move a ticket across THIS board only. */
  const [moved, setMoved] = useState({});
  const orders = useMemo(
    () => buildPreviewOrders(now, language)
      .map((o) => (moved[o.orderId]
        ? { ...o, status: moved[o.orderId], statusHistory: [...o.statusHistory, { status: moved[o.orderId], at: new Date(now).toISOString() }] }
        : o))
      .filter((o) => BOARD_COLUMNS.some((c) => c.status === o.status)),
    [now, language, moved]
  );
  const byStatus = useMemo(() => {
    const out = {};
    for (const col of BOARD_COLUMNS) out[col.status] = orders.filter((o) => o.status === col.status);
    return out;
  }, [orders]);
  const advance = (order) => {
    const next = NEXT_STATUS[order.status];
    if (next) setMoved((prev) => ({ ...prev, [order.orderId]: next }));
  };
  const active = orders.length;
  return (
    <StaffTheme settings={settings} scope="kitchen">
      <Topbar
        className="topbar--kitchen"
        left={
          <div className="kb-identity">
            <BrandMarkStatic size={20} className="kb-identity__mark" />
            <span className="kb-identity__divider" aria-hidden="true" />
            <RestaurantIdentity name={restaurantName} logoUrl={settings.logoUrl} variant="compact" />
          </div>
        }
        center={<span className="kb-topbar-title">{t("kitchen.kitchenBoard", "Kitchen board")}</span>}
        right={
          <div className="kb-topbar-right">
            <LanguageSwitcher variant="compact" className="kb-lang-switcher" />
            <Button variant="outline" size="sm" icon={Lock} onClick={noop}>
              {t("kitchen.lockKitchen", "Lock Kitchen")}
            </Button>
          </div>
        }
      />
      <main className="container container--kb">
        <header className="kb-header">
          <div className="kb-header__counts">
            <span className="kb-header__active">
              {active}{" "}
              {t(active !== 1 ? "kitchen.activeOrders" : "kitchen.activeOrder", active !== 1 ? "active orders" : "active order")}
            </span>
          </div>
        </header>
        <div className="kb-columns">
          {BOARD_COLUMNS.map((col) => (
            <BoardColumn
              key={col.status}
              column={col}
              orders={byStatus[col.status] || []}
              now={now}
              updatingOrderId={null}
              enterKinds={{}}
              onAdvance={advance}
            />
          ))}
        </div>
      </main>
    </StaffTheme>
  );
}
