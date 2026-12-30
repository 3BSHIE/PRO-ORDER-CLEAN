import { useMemo, useState } from "react";
import { LogOut, Lock } from "lucide-react";
import Topbar from "../../../../components/layout/Topbar.jsx";
import Button from "../../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../../components/brand/BrandMarkStatic.jsx";
import LanguageSwitcher from "../../../../components/i18n/LanguageSwitcher.jsx";
import RestaurantIdentity from "../../../customer/components/RestaurantIdentity.jsx";
import { ADMIN_NAV_ITEMS, ROLE_LABEL, AdminSidebar, AdminTopbarIdentity } from "../../AdminLayout.jsx";
import { StaffOrderingNavView } from "../../StaffOrderingNav.jsx";
import RevenueAnalytics from "../../RevenueAnalytics.jsx";
import { QuickControlPreview } from "../../OverviewQuickControl.jsx";
import { ProductPerformance, ServicePerformance, LiveActivityStrip } from "../../OverviewPerformance.jsx";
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
import { summarizeLiveActivity, summarizeServicePerformance } from "../../../../lib/overviewMetrics.js";
import {
  buildComparison,
  previousRange as previousRangeOf,
  historyStartKey,
  rangeCoverage,
} from "../../../../lib/revenueComparison.js";
import { getAcceptingOrdersState } from "../../../../lib/acceptingOrders.js";
import { summarizeRevenue } from "../../../../lib/dashboardStats.js";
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
 * screen's order. Phase 131: the heading with its Operations quick control,
 * Revenue Analytics, Product and Service Performance and Live activity —
 * every figure computed by the same dashboardStats / revenuePeriods /
 * overviewMetrics functions the live screen uses, over the demo orders.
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
/* Phase 131 — the recomposed Overview, from the same components the live
   screen mounts: the heading with the quick control, Revenue Analytics,
   Product and Service Performance and the Live activity strip, every figure
   computed by the same functions over the demo orders. The quick control
   opens inline and answers from local state; nothing is written. */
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
  const live = useMemo(
    () => summarizeLiveActivity({ orders, staffCalls: calls, now }),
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
  const priorRange = useMemo(() => previousRangeOf(periodRange), [periodRange]);
  const priorOrders = useMemo(() => filterOrdersToPeriod(orders, timeZone, priorRange), [orders, timeZone, priorRange]);
  const coverage = useMemo(
    () => rangeCoverage(priorRange, historyStartKey(orders, timeZone)),
    [priorRange, orders, timeZone]
  );
  const comparison = useMemo(
    () => buildComparison({ currentOrders: periodOrders, previousOrders: priorOrders, range: periodRange, priorRange, coverage }),
    [periodOrders, priorOrders, periodRange, priorRange, coverage]
  );
  const periodRevenue = useMemo(() => summarizeRevenue(periodOrders), [periodOrders]);
  const periodService = useMemo(() => summarizeServicePerformance(periodOrders), [periodOrders]);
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

  return (
    <StaffTheme settings={settings} scope="admin">
      <AdminShellPreview settings={settings} restaurantName={restaurantName} role="admin" activeKey="overview">
        <header className="ov-header">
          <h1 className="ov-header__title">{t("overview.title", "Overview")}</h1>
          <QuickControlPreview
            session={session}
            mode={mode}
            accepting={accepting}
            prep={prep}
            onMode={setMode}
            onPrep={(patch) => setPrep((p) => ({ ...p, ...patch }))}
          />
        </header>

        <RevenueAnalytics
          revenue={periodRevenue}
          orders={periodOrders}
          comparison={comparison}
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

        <div className="ov-perf">
          <ProductPerformance orders={periodOrders} catalog={[]} />
          <ServicePerformance service={periodService} />
        </div>

        <LiveActivityStrip live={live} onNavigate={noop} canStaffCalls={can(session, PERMISSIONS.STAFF_CALLS_VIEW)} />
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
