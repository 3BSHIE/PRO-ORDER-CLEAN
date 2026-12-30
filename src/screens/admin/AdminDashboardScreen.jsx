import { useState, useEffect, useCallback, useMemo } from "react";
import Toast   from "../../components/ui/Toast.jsx";
import AdminLayout from "./AdminLayout.jsx";
import DashboardDrillDown from "./DashboardDrillDown.jsx";
import RevenueAnalytics from "./RevenueAnalytics.jsx";
import OverviewQuickControl from "./OverviewQuickControl.jsx";
import { ProductPerformance, ServicePerformance, LiveActivityStrip } from "./OverviewPerformance.jsx";
import { getCustomerOrders } from "../../lib/customerOrders.js";
import { peekMenu } from "../../lib/menuData.js";
import { useStaffCalls } from "../../lib/useStaffCalls.js";
/* Phase 100.1 — read ONLY for the restaurant timezone the hourly revenue
   buckets are resolved against. Same hook the shell already uses, so this
   adds no new data path and no new storage key. */
import { useSettingsData } from "../../lib/useSettingsData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import {
  summarizeRevenue,
  summarizePeakTimes,
  summarizeStatusRevenue,
} from "../../lib/dashboardStats.js";
import {
  summarizeServicePerformance,
  summarizeLiveActivity,
  summarizeProductPerformance,
  buildProductNameMap,
} from "../../lib/overviewMetrics.js";
import {
  currentAnchor,
  normalizeAnchor,
  shiftAnchor,
  getPeriodRange,
  isCurrentPeriod,
  filterOrdersToPeriod,
  formatPeriodLabel,
} from "../../lib/revenuePeriods.js";
import {
  buildComparison,
  previousRange as previousRangeOf,
  historyStartKey,
  rangeCoverage,
} from "../../lib/revenueComparison.js";
import { useQaRevenuePreview } from "../../dev/useQaRevenuePreview.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminDashboardScreen — Phase 18, recomposed in Phase 131

   The Overview is a restaurant performance dashboard, shared by Admin and
   Cashier (Phase 95.1: one screen, capability-gated controls). Top to bottom:

     heading row     "Overview" and, in its trailing space, the Operations
                     quick control (Accepting Orders + service speed)
     Revenue Analytics  period toolbar, financial summary, chart and
                     Payment Distribution
     performance     Product Performance beside Service Performance, both
                     over the selected period
     Live activity   four live counts that open their lists

   What left this page in Phase 131, and where it lives now:
     the four KPI cards and the all-time status row → Live Orders' filter
       tabs and counts, and the Live activity strip;
     Needs Attention → Live activity (Delayed, Ready, Pending, Staff calls)
       and Live Orders' own delayed marking;
     Recent orders → Live Orders;
     the Operations cards → the quick control here and Restaurant Settings →
       Operations;
     the standalone Peak Times panel → the chart's peak chip, and the top
       three busiest hours in the Breakdown and the Report.

   Refreshes on mount, on window focus and on the light 4s interval, as
   before. Nothing on this page writes order data.
   ═══════════════════════════════════════════════════════════════════════ */

export default function AdminDashboardScreen({ restaurant, session, onSignOut, onNavigate }) {
  const [allOrders, setAllOrders] = useState(() => getCustomerOrders());
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");
  /* Which drill-down is open, by card key; null = none. */
  const [openDetail, setOpenDetail] = useState(null);
  const { t, language } = useLanguage();
  /* The instant the live counts are measured against, advanced by the same
     refresh that re-reads the orders, so a delay appears on the poll. */
  const [now, setNow] = useState(() => Date.now());

  const refresh = useCallback(() => {
    setAllOrders(getCustomerOrders());
    setNow(Date.now());
  }, []);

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


  /* The same live call list the nav badge already reads — one source, so the
     KPI and the badge can never disagree. */
  const { calls: staffCalls } = useStaffCalls(restaurant.slug);
  const { settings } = useSettingsData(restaurant.slug);

  /* Phase 131 — the restaurant's current menu, read without seeding or
     writing (peekMenu), for product thumbnails and safe localization only.
     Re-read with the orders so a menu edit shows on the next poll. */
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const catalog = useMemo(() => peekMenu(restaurant.slug).items, [restaurant.slug, allOrders]);

  /* Phase 131 — Live activity. Always the restaurant's OWN records and open
     calls, now: never the selected period and never the QA fixture. */
  const live = useMemo(
    () => summarizeLiveActivity({ orders: restaurantOrders, staffCalls, now }),
    [restaurantOrders, staffCalls, now]
  );

  /* ── Phase 111.0 — the Revenue Analytics lens ───────────────────────
     Held here rather than inside the section because the Revenue Details
     overlay must show the SAME period the section is showing (§25), and
     two components reading one piece of state is the only arrangement
     where they cannot disagree.

     `periodAnchor` is null until the manager navigates, and null means
     "follow the restaurant's current period". That is what keeps the
     section live on today across midnight and the 04:00 rollover without
     a timer, and it is why stepping forward onto the current period puts
     it back to null rather than pinning a date that is about to age. */
  /* ── Phase 111.3 — the QA preview switch (development builds only) ──
     Revenue Analytics, the Breakdown and the Report can be pointed at a
     deterministic fixture so they can be reviewed with real shape in them.
     The hook folds away entirely in a production build.

     The substitution happens at exactly ONE place, below, and only for the
     period list the analytics read (Revenue Analytics, Product and Service
     Performance, the Breakdown and the Report). Live activity keeps reading
     restaurantOrders, which is the restaurant's own data. No provider is
     swapped and nothing is written. */
  const qaPreview = useQaRevenuePreview({
    restaurantSlug: restaurant.slug,
    restaurantName: restaurant.name,
    timeZone: settings.timeZone,
    serviceChargePercent: restaurant.serviceChargePercent,
  });
  const analyticsOrders =
    qaPreview.active && qaPreview.orders.length > 0
      ? qaPreview.orders
      : restaurantOrders;

  const [periodType, setPeriodType] = useState("day");
  const [periodAnchor, setPeriodAnchor] = useState(null);

  const effectiveAnchor =
    periodAnchor ?? currentAnchor(settings.timeZone, periodType);
  const periodRange = useMemo(
    () => getPeriodRange(effectiveAnchor, periodType),
    [effectiveAnchor, periodType]
  );

  /* ONE filtered list, and everything the section and the overlay show is
     read off it (§37). Nothing downstream re-filters, so no two figures
     can end up describing different ranges. */
  const periodOrders = useMemo(
    () => filterOrdersToPeriod(analyticsOrders, settings.timeZone, periodRange),
    [analyticsOrders, settings.timeZone, periodRange]
  );
  /* ── The period before this one (Phase 111.4) ────────────────────────
     Derived from the same anchor arithmetic the arrows use, so "previous"
     means the previous business day, the preceding Sunday–Saturday week or
     the preceding calendar month — never a rolling window — and filtered
     from the same list, so both sides of every delta come from one dataset.

     History has an edge: the earliest order this browser holds. A previous
     period that ends before it is reported as unavailable rather than as a
     quiet period, because those are different facts. */
  const priorRange = useMemo(() => previousRangeOf(periodRange), [periodRange]);
  const priorOrders = useMemo(
    () => filterOrdersToPeriod(analyticsOrders, settings.timeZone, priorRange),
    [analyticsOrders, settings.timeZone, priorRange]
  );
  const historyStart = useMemo(
    () => historyStartKey(analyticsOrders, settings.timeZone),
    [analyticsOrders, settings.timeZone]
  );
  const priorCoverage = useMemo(
    () => rangeCoverage(priorRange, historyStart),
    [priorRange, historyStart]
  );
  const comparison = useMemo(
    () => buildComparison({
      currentOrders: periodOrders,
      previousOrders: priorOrders,
      range: periodRange,
      priorRange,
      coverage: priorCoverage,
    }),
    [periodOrders, priorOrders, periodRange, priorRange, priorCoverage]
  );

  const periodRevenue = useMemo(() => summarizeRevenue(periodOrders), [periodOrders]);
  /* Phase 131 — the Breakdown's product list: the same ranking as the
     Report (by quantity), with each product's share of item revenue. */
  const periodProducts = useMemo(
    () => summarizeProductPerformance(periodOrders, { by: "quantity", limit: 5 }),
    [periodOrders]
  );
  const periodService = useMemo(() => summarizeServicePerformance(periodOrders), [periodOrders]);
  const periodPeakTimes = useMemo(
    () => summarizePeakTimes(periodOrders, settings.timeZone),
    [periodOrders, settings.timeZone]
  );
  const periodStatusRows = useMemo(
    () => summarizeStatusRevenue(periodOrders),
    [periodOrders]
  );

  /* The restaurant's current trading date, which the calendar needs to know
     where "today" is and which cells are in the future. Recomputed with the
     orders so it follows the 04:00 rollover without a timer of its own. */
  const todayKey = useMemo(
    () => currentAnchor(settings.timeZone, "day"),
    [settings.timeZone, restaurantOrders]
  );

  const period = useMemo(
    () => ({
      type: periodType,
      range: periodRange,
      label: formatPeriodLabel(periodRange, language),
      atCurrent: isCurrentPeriod(effectiveAnchor, periodType, settings.timeZone),
      anchor: effectiveAnchor,
      todayKey,
    }),
    [periodType, periodRange, language, effectiveAnchor, settings.timeZone, todayKey]
  );

  /* Changing lens keeps the window the manager is looking at: a past day
     widens into the week that contains it rather than jumping back to
     now, which is what makes the two steppers feel like one card being
     re-read. Following-current stays following-current. */
  const handlePeriodType = useCallback((nextType) => {
    setPeriodType(nextType);
    setPeriodAnchor((current) =>
      current === null ? null : normalizeAnchor(current, nextType)
    );
  }, []);

  /* The calendar hands back a DAY key whichever lens is on; normalising it
     is what turns "some Tuesday" into the week or month that contains it
     (§14.4). Landing on the current period resumes live-follow, exactly as
     stepping onto it does. */
  const handlePickDate = useCallback(
    (dayKey) => {
      const next = normalizeAnchor(dayKey, periodType);
      setPeriodAnchor(
        isCurrentPeriod(next, periodType, settings.timeZone) ? null : next
      );
    },
    [periodType, settings.timeZone]
  );

  /* Phase 111.1 — the report snapshot is taken HERE, at the press, and
     never recomputed: the period, the already-filtered order list and the
     generation instant are frozen together so the report cannot drift
     while it is being read or printed. */
  const handleOpenReport = useCallback(() => {
    onNavigate("revenueReport", {
      report: {
        orders: periodOrders,
        range: periodRange,
        /* Phase 111.4 — the comparison's source records are frozen in the
           same breath as the current period's. Freezing only one side would
           leave the poll free to move the baseline under a report that is
           already open, and the two pages would stop agreeing. */
        previousOrders: priorOrders,
        previousRange: priorRange,
        previousCoverage: priorCoverage,
        timeZone: settings.timeZone,
        generatedAt: new Date(),
        /* Travels with the snapshot so both printed pages can carry the
           sample notice; a synthetic financial PDF must never be able to
           pass as a real one. */
        qaPreview: qaPreview.active,
        /* Phase 131 — product names, resolved in both languages from the
           captured line names and the menu as it is NOW, frozen with the
           orders. The report's product ranking is fixed by quantity. */
        productNames: buildProductNameMap(periodOrders, catalog),
        productRanking: "quantity",
        /* Phase 131 — whether the period was still open at the press. The
           comparison keeps its full-period maths; the pages say so. */
        inProgress: Boolean(period.atCurrent),
      },
    });
  }, [
    onNavigate, periodOrders, periodRange, priorOrders, priorRange,
    priorCoverage, settings.timeZone, qaPreview.active, catalog, period.atCurrent,
  ]);

  const handlePeriodStep = useCallback(
    (delta) => {
      const from = periodAnchor ?? currentAnchor(settings.timeZone, periodType);
      const next = shiftAnchor(from, periodType, delta);
      /* Landing back on the current period resumes live-follow instead of
         pinning a date that stops being "today" in a few hours. */
      setPeriodAnchor(
        isCurrentPeriod(next, periodType, settings.timeZone) ? null : next
      );
    },
    [periodAnchor, periodType, settings.timeZone]
  );

  const notify = useCallback((message) => {
    setToastMessage(message);
    setToastVisible(true);
  }, []);

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="overview"
      onNavigate={onNavigate}
    >
      {/* The heading row. The quick control sits in its trailing space (the
          right in English, the left in Arabic) and wraps under the heading
          when the row is too narrow for both. */}
      <header className="ov-header anim-rise" style={{ animationDelay: "40ms" }}>
        <h1 className="ov-header__title">{t("overview.title", "Overview")}</h1>
        <OverviewQuickControl restaurant={restaurant} session={session} onNotify={notify} />
      </header>

      <RevenueAnalytics
        revenue={periodRevenue}
        orders={periodOrders}
        comparison={comparison}
        timeZone={settings.timeZone}
        period={period}
        onPeriodType={handlePeriodType}
        onPeriodStep={handlePeriodStep}
        onPickDate={handlePickDate}
        onOpenReport={handleOpenReport}
        qaPreview={qaPreview}
        onOpenDetail={() => setOpenDetail("revenueToday")}
      />

      {/* Phase 131.1 — Product Performance on the start side; Service
          Performance with Live activity under it on the end side, each at
          its natural height (no stretched card, no extra full-width row).
          Where the end column would be too narrow for the four live tiles
          the strip spans below both cards; on a phone all three stack in
          this DOM order. The strip still reads only live records. */}
      <div className="ov-lower anim-rise">
        <div className="ov-perf">
          <ProductPerformance orders={periodOrders} catalog={catalog} />
          <div className="ov-perf__side">
            <ServicePerformance service={periodService} />
            <LiveActivityStrip
              live={live}
              onNavigate={onNavigate}
              canStaffCalls={can(session, PERMISSIONS.STAFF_CALLS_VIEW)}
              qaPreview={qaPreview.active}
            />
          </div>
        </div>
      </div>

      {/* Detail views read the live summaries above, so an open modal keeps
          updating as the 4s poll picks up new orders and payment changes. */}
      <DashboardDrillDown
        detailKey={openDetail}
        revenue={periodRevenue}
        products={periodProducts}
        catalog={catalog}
        service={periodService}
        peakTimes={periodPeakTimes}
        statusRows={periodStatusRows}
        periodLabel={period.label}
        comparison={comparison}
        inProgress={Boolean(period.atCurrent)}
        qaPreview={qaPreview.active}
        onClose={() => setOpenDetail(null)}
        onNavigate={onNavigate}
      />

      <Toast
        visible={toastVisible}
        message={toastMessage}
        onDone={() => setToastVisible(false)}
      />
    </AdminLayout>
  );
}
