import { useMemo, useState } from "react";
import { ClipboardList, Timer, Wallet, BellRing, LogOut, Lock } from "lucide-react";
import Topbar from "../../../../components/layout/Topbar.jsx";
import Button from "../../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../../components/brand/BrandMarkStatic.jsx";
import LanguageSwitcher from "../../../../components/i18n/LanguageSwitcher.jsx";
import RestaurantIdentity from "../../../customer/components/RestaurantIdentity.jsx";
import { ADMIN_NAV_ITEMS, ROLE_LABEL, AdminSidebar, AdminTopbarIdentity } from "../../AdminLayout.jsx";
import { StaffOrderingNavView } from "../../StaffOrderingNav.jsx";
import { KpiCardView, StatCardView, RecentOrderCard } from "../../AdminDashboardScreen.jsx";
import NeedsAttentionSection from "../../NeedsAttentionSection.jsx";
import { LiveOrderCard, FILTER_TABS, FILTER_TAB_KEY } from "../../AdminLiveOrdersScreen.jsx";
import { BoardColumn, BOARD_COLUMNS } from "../../../kitchen/KitchenBoardScreen.jsx";
import { useLanguage } from "../../../../i18n/useLanguage.js";
import { buildRestaurantThemeVars } from "../../../../lib/theme.js";
import { canViewPage, can, PERMISSIONS } from "../../../../lib/permissions.js";
import {
  buildPreviewAttention,
  buildPreviewOrders,
  summarizePreviewOrders,
  PREVIEW_SESSIONS,
  PREVIEW_TABLES,
} from "../../../../lib/previewExperiences.js";

/**
 * Staff previews — Phase 130.1a.
 *
 * Admin Dashboard, Cashier Workspace and Kitchen Display as they look with
 * the current draft, drawn from the REAL presentational pieces of those
 * screens — the Admin topbar identity and sidebar, the Staff Ordering
 * section, the KPI/status/recent-order cards, Needs Attention, the Live
 * Orders card and filter tabs, and the Kitchen board column and ticket — fed
 * with the fictional, deterministic data in lib/previewExperiences.js.
 *
 * What is deliberately NOT mounted: AdminLayout, the screens themselves, the
 * route wrappers, auth, sessions, polling hooks, staff-call detection and its
 * sounds, the orders store, printing and AI. Every action is a no-op.
 *
 * Theme: staff surfaces take buildRestaurantThemeVars only — the colours and
 * the appearance — exactly as RestaurantTheme gives them in the live app.
 * The guest-only heading/body fonts are never applied here, and the cover
 * image is not shown because no staff screen shows it.
 */
const noop = () => {};
const DEMO_ACTION = { onClick: noop, props: {} };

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

/* ── Admin Dashboard ─────────────────────────────────────────────────────── */
export function AdminDashboardPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  const orders = useMemo(() => buildPreviewOrders(now, language), [now, language]);
  const sum = summarizePreviewOrders(orders);
  const attention = useMemo(() => buildPreviewAttention(orders), [orders]);
  const kpis = [
    { key: "ordersToday", label: "Orders Today", value: sum.ordersToday, icon: ClipboardList },
    { key: "activeOrders", label: "Active Orders", value: sum.activeOrders, icon: Timer },
    { key: "pendingPayments", label: "Pending Payments", value: sum.pendingPayments, icon: Wallet },
    { key: "staffCalls", label: "Staff Calls", value: sum.staffCalls, icon: BellRing },
  ];
  const kpiLabel = {
    ordersToday: ["admin.ordersToday", "Orders Today"],
    activeOrders: ["admin.activeOrders", "Active Orders"],
    pendingPayments: ["admin.pendingPayments", "Pending Payments"],
    staffCalls: ["staff.staffCalls", "Staff Calls"],
  };
  const statuses = [
    { key: "waitingPrep", value: sum.waitingPrep, tone: "received", l: ["admin.waitingPrep", "Waiting Prep"] },
    { key: "preparing", value: sum.preparing, tone: "preparing", l: ["status.preparing", "Preparing"] },
    { key: "readyToServe", value: sum.readyToServe, tone: "ready", l: ["admin.readyToServe", "Ready to Serve"] },
    { key: "completed", value: sum.completed, tone: "neutral", l: ["admin.completed", "Completed"] },
    { key: "canceled", value: sum.canceled, tone: "canceled", l: ["status.canceled", "Canceled"] },
  ];
  return (
    <StaffTheme settings={settings} scope="admin">
      <AdminShellPreview settings={settings} restaurantName={restaurantName} role="admin" activeKey="overview">
        <header className="ad-header">
          <h1 className="ad-header__title">{t("admin.dashboardOverview", "Dashboard overview")}</h1>
          <p className="ad-header__subtitle">{t("admin.monitorActivity", "Monitor today's restaurant activity.")}</p>
        </header>
        <div className="ad-kpis">
          {kpis.map((stat) => (
            <KpiCardView key={stat.key} stat={stat} label={t(kpiLabel[stat.key][0], kpiLabel[stat.key][1])} action={DEMO_ACTION} />
          ))}
        </div>
        <NeedsAttentionSection items={attention} onNavigate={noop} />
        <div className="ad-section-bar">
          <h2 className="ad-section-title">{t("admin.orderStatus", "Order status")}</h2>
        </div>
        <div className="ad-status-row ad-stats--secondary">
          {statuses.map((s) => (
            <StatCardView key={s.key} stat={s} label={t(s.l[0], s.l[1])} action={s.key === "activeOrders" ? null : DEMO_ACTION} />
          ))}
        </div>
        <div className="ad-section-bar">
          <h2 className="ad-section-title">{t("admin.recentOrders", "Recent orders")}</h2>
        </div>
        <div className="ad-orders">
          {orders.map((order) => (
            <RecentOrderCard key={order.orderId} order={order} t={t} language={language} />
          ))}
        </div>
      </AdminShellPreview>
    </StaffTheme>
  );
}

/* ── Cashier Workspace: the cashier's own nav, on Live Orders ───────────── */
export function CashierPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  const orders = useMemo(() => buildPreviewOrders(now, language), [now, language]);
  const [expanded, setExpanded] = useState(null);
  return (
    <StaffTheme settings={settings} scope="admin">
      <AdminShellPreview settings={settings} restaurantName={restaurantName} role="cashier" activeKey="liveOrders">
        <header className="ad-header">
          <h1 className="ad-header__title">{t("admin.liveOrders", "Live orders")}</h1>
          <p className="ad-header__subtitle">
            {orders.length} order{orders.length !== 1 ? "s" : ""} total for {restaurantName}.
          </p>
        </header>
        <div className="ad-filters" role="tablist" aria-label={t("admin.liveOrders", "Live Orders")}>
          {FILTER_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={tab.key === "all"}
              className={`ad-filter ${tab.key === "all" ? "ad-filter--active" : ""}`}
              onClick={noop}
            >
              {t(FILTER_TAB_KEY[tab.key], tab.label)}
            </button>
          ))}
        </div>
        <div className="ad-live-orders">
          {orders.map((order) => (
            <LiveOrderCard
              key={order.orderId}
              order={order}
              expanded={expanded === order.orderId}
              onToggle={() => setExpanded((prev) => (prev === order.orderId ? null : order.orderId))}
              isUpdating={false}
              onMarkDelivered={noop}
              onCancelOrder={noop}
              onMarkAsPaid={noop}
            />
          ))}
        </div>
      </AdminShellPreview>
    </StaffTheme>
  );
}

/* ── Kitchen Display: the real board, frozen at `now` ───────────────────── */
export function KitchenPreview({ settings, restaurantName, now }) {
  const { t, language } = useLanguage();
  const orders = useMemo(
    () => buildPreviewOrders(now, language).filter((o) => BOARD_COLUMNS.some((c) => c.status === o.status)),
    [now, language]
  );
  const byStatus = useMemo(() => {
    const out = {};
    for (const col of BOARD_COLUMNS) out[col.status] = orders.filter((o) => o.status === col.status);
    return out;
  }, [orders]);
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
              onAdvance={noop}
            />
          ))}
        </div>
      </main>
    </StaffTheme>
  );
}
