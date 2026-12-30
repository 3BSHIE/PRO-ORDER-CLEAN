import {
  summarizeRevenue,
  summarizeTopItems,
  summarizePeakTimes,
  summarizeStatusRevenue,
  summarizeRevenueByHour,
  summarizeRevenueByDayKey,
  averageOrderValue,
  revenueDistribution,
} from "./dashboardStats.js";
import { listRangeKeys } from "./revenuePeriods.js";
import { buildComparison } from "./revenueComparison.js";
import { summarizeProductPerformance, summarizeServicePerformance, chartSeries } from "./overviewMetrics.js";

/**
 * revenueReport — Phase 111.1
 *
 * One model, built once, read by both language pages.
 *
 * ── WHY THIS IS A MODULE AND NOT A COMPONENT ────────────────────────────
 * The report is printed in English and in Arabic, and §11.2 requires the two
 * pages to agree about every figure. The only way to guarantee that is for
 * there to be nothing to disagree about: both pages render THIS object, and
 * neither of them can compute a total of its own.
 *
 * ── THE SNAPSHOT ────────────────────────────────────────────────────────
 * The order array is captured when the reader presses View Report and is
 * never re-filtered here. The four-second poll on the dashboard keeps
 * producing new arrays; this one keeps pointing at the list that existed at
 * that moment, so a report cannot change its own totals while someone is
 * reading or printing it.
 *
 * ── THE SAME ARITHMETIC AS THE DASHBOARD ────────────────────────────────
 * Every figure comes from the summarize* helpers the Revenue Analytics
 * section already uses, over the list the section already filtered. There is
 * no second business-day interpretation in this file — it does not know what
 * a business day is, which is precisely what stops it inventing one.
 *
 * @param {object} snapshot
 * @param {Array<object>} snapshot.orders — already scoped to the period
 * @param {object} snapshot.range — from revenuePeriods.getPeriodRange
 * @param {Array<object>} [snapshot.previousOrders] — the preceding period's,
 *   frozen at the same instant (Phase 111.4)
 * @param {object} [snapshot.previousRange]
 * @param {string} [snapshot.previousCoverage] — "full" | "partial" | "none"
 * @param {string} snapshot.timeZone
 * @param {Date}   snapshot.generatedAt
 * @param {object} [snapshot.productNames] — Phase 131: { itemId: {en, ar} },
 *   resolved when View Report was pressed (buildProductNameMap)
 * @param {boolean} [snapshot.inProgress] — Phase 131: the period was still
 *   open when the report was made; the comparison keeps its full-period
 *   maths and the page says so
 * @returns {object} the complete report model
 */
export function buildRevenueReport({
  orders, range, previousOrders, previousRange, previousCoverage,
  timeZone, generatedAt, productNames, inProgress = false,
}) {
  const list = orders || [];
  const revenue = summarizeRevenue(list);
  const isDay = range?.type === "day";
  const dayKeys = isDay ? [] : listRangeKeys(range);

  const chart = isDay
    ? summarizeRevenueByHour(list, timeZone)
    : summarizeRevenueByDayKey(list, timeZone, dayKeys);

  const statusRows = summarizeStatusRevenue(list);
  const completed = statusRows.find((row) => row.status === "delivered")?.orders || 0;

  return {
    range,
    timeZone,
    generatedAt,
    inProgress: Boolean(inProgress),

    revenue,
    aov: averageOrderValue(revenue),
    distribution: revenueDistribution(revenue),

    statusRows,
    /* Stated separately because the report calls them out in prose: the
       orders revenue is built from, and the ones deliberately left out. */
    countedOrders: revenue.countedOrders,
    canceledOrders: revenue.canceledCount,
    completedOrders: completed,

    topItems: summarizeTopItems(list, 5),
    peakTimes: summarizePeakTimes(list, timeZone, 3),

    /* Phase 131 — the report's product table. The ranking is FIXED by
       quantity (the established Top Selling Items order) and printed as
       such, whatever the Overview card happens to be showing; each row
       carries its share of all item line revenue in the period. Names come
       from the map frozen with the snapshot. */
    products: summarizeProductPerformance(list, { by: "quantity", limit: 5 }),
    productRanking: "quantity",
    productNames: productNames || {},

    /* Phase 131 — Service Performance, over the same frozen list. */
    service: summarizeServicePerformance(list),

    chart,
    /* Phase 131 — the same buckets read as order counts, for the caption's
       busiest hour or day. */
    ordersPeak: chartSeries(chart, "orders"),
    chartKind: isDay ? "hour" : "day",
    dayKeys,

    /* Phase 111.4 — the same engine the Breakdown overlay reads, over the
       lists that were frozen together. The report does not decide what
       "previous" means any more than it decides what a business day is. */
    comparison: buildComparison({
      currentOrders: list,
      previousOrders: previousOrders || [],
      range,
      priorRange: previousRange || null,
      coverage: previousCoverage || "none",
    }),
  };
}

/**
 * A short plain-text summary of a report, for the Share action.
 *
 * Deliberately text and not a link: a PRO-ORDER admin route is private and
 * would be useless — or worse, confusing — to whoever receives it (§12.3).
 * This carries the figures themselves, which is what someone asking for
 * "the numbers for last week" actually wants in a message.
 */
export function reportShareText(model, { restaurantName, periodLabel, money, strings }) {
  const lines = [
    `${restaurantName} — ${strings.title}`,
    `${strings.period}: ${periodLabel}`,
    "",
    `${strings.total}: ${money(model.revenue.total)}`,
    `${strings.collected}: ${money(model.revenue.collected)}`,
    `${strings.pending}: ${money(model.revenue.pending)}`,
    `${strings.orders}: ${model.countedOrders}`,
    ...(strings.paid ? [`${strings.paid}: ${model.revenue.paidCount}`] : []),
    `${strings.aov}: ${model.aov === null ? "—" : money(model.aov)}`,
  ];
  return lines.join("\n");
}
