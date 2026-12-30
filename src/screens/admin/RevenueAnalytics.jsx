import { useMemo, useState } from "react";
import {
  Banknote, CreditCard, Wallet, TrendingUp, ArrowUp, ArrowDown, Minus, ChevronRight, FileText,
} from "lucide-react";
import { useLanguage } from "../../i18n/useLanguage.js";
import { fmtPrice, SUPPORTED_CURRENCY } from "../../lib/format.js";
import { niceScale, niceCountScale, formatTick } from "../../lib/chartScale.js";
import {
  summarizeRevenueByHour,
  summarizeRevenueByDayKey,
  averageOrderValue,
  revenueDistribution,
} from "../../lib/dashboardStats.js";
import { chartSeries } from "../../lib/overviewMetrics.js";
import { describeMetric } from "../../lib/revenueComparison.js";
import RollingValue from "../../components/ui/RollingValue.jsx";
import { listRangeKeys, formatDayKeyLabel, formatPeriodLabel } from "../../lib/revenuePeriods.js";
import { formatHourRange } from "../../i18n/dateFormat.js";
import { PeriodTypeStepper, PeriodNavigator } from "./RevenuePeriodControls.jsx";
import { SegmentedChoice } from "./settings/SettingsControls.jsx";
import { QaPreviewBadge, QaPreviewToggle } from "../../dev/QaPreviewBadge.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   RevenueAnalytics — Phase 100.1 → 111.x, recomposed in Phase 131

   The first substantial block on the Overview. One card, three layers:

     1. a compact toolbar — the existing Day / Week / Month stepper and the
        dated period navigator (with its calendar), then the two distinct
        actions: View breakdown (the detail overlay) and View report (the
        printable document), both on exactly this period;
     2. one integrated financial summary — Total Revenue is the single hero
        figure; Collected, Pending at table, Counted orders, Average order
        value and Paid orders sit beside it as small peers, each with its
        previous-period context;
     3. the chart (Revenue | Orders, about two thirds) beside Payment
        Distribution (about one third).

   ── WHAT A FIGURE MEANS (unchanged) ─────────────────────────────────────
   Everything is read off ONE scoped order list by the canonical helpers:
   Total Revenue is every non-canceled order's total (pending included),
   Collected the paid part, Pending at table the rest, AOV total ÷ counted
   orders. This is the cohort of orders PLACED in the period; it is not cash
   received in the period, and nothing here claims profit.

   ── COMPARISON (§5.2) ───────────────────────────────────────────────────
   One engine (buildComparison), handed in. For a COMPLETED period each peer
   shows its change against the previous period of the same kind, which is
   named. For the period still IN PROGRESS no change is shown: an unfinished
   day measured against a finished one is not like for like. Instead the
   previous period's full figure is printed as plain reference ("Prev. day"),
   in neutral. The Breakdown and the Report keep their established
   full-period comparison. Missing or partial history is said in words.
   ═══════════════════════════════════════════════════════════════════════ */

const METHOD_SHORT_KEY = {
  cash_at_table: "payment.cashShort",
  card_at_table: "payment.cardShort",
  pending_at_table: "payment.pendingAtTable",
};
const METHOD_LABEL_KEY = {
  cash_at_table: "payment.cashAtTable",
  card_at_table: "payment.cardAtTable",
  online_payment: "payment.onlinePayment",
};
const METHOD_ICON = { cash_at_table: Banknote, card_at_table: CreditCard };
const METHOD_TONE = { cash_at_table: "cash", card_at_table: "card", pending_at_table: "pending" };
const DELTA_ICON = { up: ArrowUp, down: ArrowDown, flat: Minus };

/* ── Ring geometry (unchanged from Phase 111.1) ─────────────────────────── */
const RING_SIZE = 132;
const RING_RADIUS = 52;
const RING_STROKE = 15;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_GAP = 2.5;

function hourLabel(hour) {
  return String(hour).padStart(2, "0");
}

/* A legacy method id resolves to its own id rather than an undefined key. */
function shortLabel(t, methodId) {
  const key = METHOD_SHORT_KEY[methodId] || METHOD_LABEL_KEY[methodId];
  if (key) return t(key, methodId);
  if (methodId === "unknown") return t("overview.methodUnknown", "Unknown method");
  return methodId;
}

/**
 * The period's money as a ring: collected by method plus what is still owed
 * at the table, shared against Total Revenue (the canonical distribution).
 * The ring is aria-hidden; the legend carries every value as text. The centre
 * states the COLLECTED share rather than repeating Total Revenue, which the
 * summary already shows once.
 */
function PaymentRing({ slices, collectedPercent, t }) {
  const visible = slices.filter((slice) => slice.amount > 0);
  const gap = visible.length > 1 ? RING_GAP : 0;
  let cursor = 0;
  const segments = visible.map((method) => {
    const length = method.share * RING_CIRCUMFERENCE;
    const segment = {
      id: method.id,
      tone: METHOD_TONE[method.id] || "other",
      dash: Math.max(1, length - gap),
      offset: cursor,
    };
    cursor += length;
    return segment;
  });

  return (
    <div className="ad-ring-wrap ov-ring">
      <svg className="ad-ring" viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`} aria-hidden="true" focusable="false">
        <g transform={`rotate(-90 ${RING_SIZE / 2} ${RING_SIZE / 2})`}>
          <circle className="ad-ring__track" cx={RING_SIZE / 2} cy={RING_SIZE / 2} r={RING_RADIUS} fill="none" strokeWidth={RING_STROKE} />
          {segments.map((segment) => (
            <circle
              key={segment.id}
              className={`ad-ring__seg ad-ring__seg--${segment.tone}`}
              cx={RING_SIZE / 2}
              cy={RING_SIZE / 2}
              r={RING_RADIUS}
              fill="none"
              strokeWidth={RING_STROKE}
              strokeDasharray={`${segment.dash} ${RING_CIRCUMFERENCE - segment.dash}`}
              strokeDashoffset={-segment.offset}
            />
          ))}
        </g>
      </svg>
      <div className="ad-ring__center" aria-hidden="true">
        <span className="ad-ring__center-label">{t("admin.collected", "Collected")}</span>
        <RollingValue className="ad-ring__center-value" value={collectedPercent === null ? "—" : `${collectedPercent}%`} />
      </div>
    </div>
  );
}

/**
 * One bar chart for hours or days, in money or in orders.
 *
 * The drawing is Phase 111.5's: bars measured against the rounded top the
 * gridlines are labelled with, CSS heights in a flex row, LTR so the clock
 * reads forwards in both languages. Phase 131 only lets the caller choose
 * the measure — the scale ladder (money, or whole counts), the unit named at
 * the foot of the axis, and the per-bar title.
 */
export function OverviewBarChart({ columns, peak, ticks, label, unit, count = false, summary }) {
  const scale = count ? niceCountScale(peak || 0) : niceScale(peak || 0);
  return (
    <div className="ad-chart-wrap">
      <div className="ad-chart-scale" aria-hidden="true">
        <span className="ad-chart-scale__sizer">
          {scale.ticks.reduce((widest, tick) => {
            const text = formatTick(tick, scale.decimals);
            return text.length > widest.length ? text : widest;
          }, "")}
        </span>
        {scale.ticks.map((tick, i) => (
          <span
            className="ad-chart-scale__tick"
            key={tick}
            style={{ bottom: `calc(var(--ad-chart-axis) + ${(i / Math.max(1, scale.ticks.length - 1))} * (100% - var(--ad-chart-axis)))` }}
          >
            {formatTick(tick, scale.decimals)}
          </span>
        ))}
        <span className="ad-chart-scale__unit">{unit}</span>
      </div>

      <div className="ad-chart" role="img" aria-label={summary ? `${label}. ${summary}` : label}>
        <div className="ad-chart__grid" aria-hidden="true">
          {scale.ticks.map((tick) => <span key={tick} />)}
        </div>
        <div className="ad-chart__bars" aria-hidden="true">
          {columns.map((column) => {
            const ratio = scale.top > 0 ? column.value / scale.top : 0;
            const height = column.value > 0 ? `${Math.max(3, ratio * 100)}%` : "0%";
            return (
              <span key={column.id} className="ad-chart__col" title={column.title}>
                <span
                  className="ad-chart__bar"
                  style={{ height }}
                  data-empty={column.value > 0 ? undefined : "true"}
                  data-peak={column.peak ? "true" : undefined}
                />
              </span>
            );
          })}
        </div>
        <div className="ad-chart__axis" aria-hidden="true">
          {ticks.map((tick, i) => <span key={`${tick}-${i}`}>{tick}</span>)}
        </div>
      </div>
    </div>
  );
}

/** Five ticks for a month (1st, three evenly spaced dates, last); every day otherwise. */
function monthTicks(dayKeys, type, language) {
  if (dayKeys.length <= 8) return dayKeys.map((key) => formatDayKeyLabel(key, type, language));
  const last = dayKeys.length - 1;
  const picks = [0, Math.round(last * 0.25), Math.round(last * 0.5), Math.round(last * 0.75), last];
  return [...new Set(picks)].map((i) => formatDayKeyLabel(dayKeys[i], type, language));
}

/**
 * A peer metric's previous-period line.
 *
 *   completed period → the change, as the shared engine describes it
 *   in-progress      → the previous period's full figure, neutral, no arrow
 *   no history       → nothing (the summary's note says why once)
 */
function MetricContext({ metric, kind, inProgress, prevLabel, t }) {
  if (!metric) return null;
  const format = kind === "money" ? fmtPrice : (n) => String(Math.round(n));
  if (inProgress) {
    if (metric.previous === null || metric.previous === undefined) return null;
    return (
      <span className="ov-ctx ov-ctx--ref">
        <span className="ov-ctx__lead">{prevLabel}</span>{" "}
        <span dir="ltr">{format(metric.previous)}</span>
      </span>
    );
  }
  /* A completed period whose own side is undefined (no orders, so no
     average) has nothing to compare; saying "No baseline" would blame the
     wrong period. */
  if (metric.state === "unavailable") return null;
  const described = describeMetric(metric, {
    kind,
    money: fmtPrice,
    labels: {
      new: t("admin.comparisonNew", "New"),
      unchanged: t("admin.comparisonUnchanged", "Unchanged"),
      noBaseline: t("admin.comparisonNoBaseline", "No baseline"),
    },
  });
  if (!described) return null;
  const Icon = DELTA_ICON[described.direction] || Minus;
  return (
    <span className={`ov-ctx ov-ctx--${described.tone}`}>
      <Icon size={11} strokeWidth={2.6} aria-hidden="true" />
      <span dir="ltr">{described.main}</span>
      {described.absolute && <span className="ov-ctx__abs" dir="ltr">{described.absolute}</span>}
    </span>
  );
}

/**
 * Props
 *   revenue      — summarizeRevenue() over the SELECTED period's orders
 *   orders       — that same scoped list, for the chart buckets
 *   comparison   — buildComparison() against the previous period
 *   timeZone     — the restaurant's IANA zone
 *   period       — { type, range, label, atCurrent, anchor, todayKey }
 *   onPeriodType / onPeriodStep / onPickDate — the lens, as before
 *   onOpenDetail — opens Revenue Details on this period
 *   onOpenReport — opens the Revenue Report on this period
 *   qaPreview    — DEV ONLY: { available, active, setActive }
 */
export default function RevenueAnalytics({
  revenue, orders, comparison, timeZone,
  period, onPeriodType, onPeriodStep, onPickDate, onOpenDetail, onOpenReport,
  qaPreview,
}) {
  const { t, language } = useLanguage();
  const [mode, setMode] = useState("revenue");
  const isDay = period.type === "day";
  const ordersMode = mode === "orders";

  const dayKeys = useMemo(() => (isDay ? [] : listRangeKeys(period.range)), [isDay, period.range]);
  const chart = useMemo(
    () => (isDay
      ? summarizeRevenueByHour(orders || [], timeZone)
      : summarizeRevenueByDayKey(orders || [], timeZone, dayKeys)),
    [isDay, orders, timeZone, dayKeys]
  );
  const series = useMemo(() => chartSeries(chart, mode), [chart, mode]);

  const aov = averageOrderValue(revenue);
  const slices = revenueDistribution(revenue);
  const hasRevenue = revenue.total > 0;
  const collectedPercent = hasRevenue
    ? slices.filter((s) => s.kind === "collected").reduce((sum, s) => sum + s.percent, 0)
    : null;

  const bucketName = (id) => (isDay
    ? `${hourLabel(id)}:00`
    : formatDayKeyLabel(id, period.type, language));
  const ordersWord = (n) => (n === 1 ? t("overview.orderOne", "1 order") : t("overview.ordersN", "{n} orders").replace("{n}", n));
  const valueText = (v) => (ordersMode ? ordersWord(v) : fmtPrice(v));

  const columns = series.values.map((v) => ({
    id: v.id,
    value: v.value,
    peak: v.value > 0 && v.id === series.peakId,
    title: `${bucketName(v.id)} — ${valueText(v.value)}`,
  }));
  const ticks = isDay ? ["00", "06", "12", "18", "23"] : monthTicks(dayKeys, period.type, language);

  const chartTitle = ordersMode
    ? (isDay ? t("overview.ordersByHour", "Orders by hour") : t("overview.ordersByDay", "Orders by day"))
    : (isDay ? t("admin.revenueByHour", "Revenue by hour") : t("admin.revenueByDay", "Revenue by day"));

  const peakWhen = series.peakId === null
    ? null
    : isDay ? formatHourRange(series.peakId, language) : formatDayKeyLabel(series.peakId, period.type, language);
  const peakLead = ordersMode
    ? (isDay ? t("overview.busiestHour", "Busiest hour") : t("overview.busiestDay", "Busiest day"))
    : (isDay ? t("overview.peakRevenueHour", "Peak revenue") : t("overview.peakRevenueDay", "Peak day"));

  const hasData = ordersMode ? series.total > 0 : hasRevenue;
  const summaryText = peakWhen ? `${peakLead} ${peakWhen}, ${valueText(series.peak)}.` : "";

  /* The previous period, named exactly. */
  const prior = comparison?.priorRange ? formatPeriodLabel(comparison.priorRange, language) : null;
  const coverage = comparison?.coverage || "none";
  const inProgress = period.atCurrent;
  const prevLabel = t(
    period.type === "day" ? "overview.prevDay" : period.type === "week" ? "overview.prevWeek" : "overview.prevMonth",
    period.type === "day" ? "Prev. day" : period.type === "week" ? "Prev. week" : "Prev. month"
  );
  const metrics = comparison?.metrics || {};
  const ctx = (id, kind) => (coverage === "none" ? null : (
    <MetricContext metric={metrics[id]} kind={kind} inProgress={inProgress} prevLabel={prevLabel} t={t} />
  ));

  const peers = [
    { id: "collected", kind: "money", label: t("admin.collected", "Collected"), value: fmtPrice(revenue.collected), tone: "collected" },
    { id: "pending", kind: "money", label: t("payment.pendingAtTable", "Pending at table"), value: fmtPrice(revenue.pending), tone: "pending" },
    { id: "countedOrders", kind: "count", label: t("admin.countedOrders", "Counted orders"), value: String(revenue.countedOrders), hint: t("overview.countedHint", "Excludes canceled") },
    { id: "aov", kind: "money", label: t("overview.aovShort", "Avg. order value"), title: t("admin.averageOrderValue", "Average order value"), value: aov === null ? "—" : fmtPrice(aov) },
    { id: "paidCount", kind: "count", label: t("admin.paidOrdersCount", "Paid orders"), value: String(revenue.paidCount) },
  ];

  return (
    <section className="ov-rev anim-rise" aria-labelledby="ov-rev-title">
      <header className="ov-rev__head">
        <div className="ov-rev__titles">
          <h2 className="ov-rev__title" id="ov-rev-title">{t("admin.revenueAnalytics", "Revenue Analytics")}</h2>
          {import.meta.env.DEV && qaPreview?.active && <QaPreviewBadge />}
        </div>
        <div className="ov-rev__tools">
          <div className="ov-rev__periods">
            <PeriodTypeStepper type={period.type} onChange={onPeriodType} />
            <PeriodNavigator
              label={period.label}
              atCurrent={period.atCurrent}
              onStep={onPeriodStep}
              type={period.type}
              anchor={period.anchor}
              todayKey={period.todayKey}
              onPickDate={onPickDate}
            />
          </div>
          <div className="ov-rev__actions">
            {import.meta.env.DEV && qaPreview?.available && (
              <QaPreviewToggle active={qaPreview.active} onChange={qaPreview.setActive} />
            )}
            <button type="button" className="ov-btn" onClick={onOpenDetail} aria-haspopup="dialog">
              {t("admin.viewBreakdown", "View breakdown")}
              <ChevronRight size={14} strokeWidth={2.2} aria-hidden="true" />
            </button>
            <button type="button" className="ov-btn ov-btn--accent" onClick={onOpenReport}>
              <FileText size={14} strokeWidth={2} aria-hidden="true" />
              {t("admin.viewReport", "View Report")}
            </button>
          </div>
        </div>
      </header>

      {/* ── The financial summary ─────────────────────────────────────── */}
      <div className="ov-sum">
        <div className="ov-sum__hero">
          <span className="ov-sum__label">{t("admin.totalRevenue", "Total Revenue")}</span>
          <RollingValue className="ov-sum__total" value={fmtPrice(revenue.total)} />
          <span className="ov-sum__hint">{t("overview.totalHint", "Paid and pending; canceled excluded")}</span>
          {ctx("total", "money")}
        </div>
        <dl className="ov-sum__peers">
          {peers.map((peer) => (
            <div className={`ov-peer ${peer.tone ? `ov-peer--${peer.tone}` : ""}`} key={peer.id}>
              <dt className="ov-peer__label" title={peer.title}>{peer.label}</dt>
              <dd className="ov-peer__value"><RollingValue value={peer.value} /></dd>
              {peer.hint && <dd className="ov-peer__hint">{peer.hint}</dd>}
              <dd className="ov-peer__ctx">{ctx(peer.id, peer.kind)}</dd>
            </div>
          ))}
        </dl>
      </div>
      <p className="ov-sum__vs">
        {coverage === "none" ? (
          t("admin.comparisonUnavailable", "No recorded orders before this period, so there is nothing to compare against.")
        ) : inProgress ? (
          <>
            {t("overview.inProgressNote", "This period is still in progress, so no change is shown.")}{" "}
            {prior && <span>{t("overview.referenceNote", "For reference: {period}, in full.").replace("{period}", prior)}</span>}
          </>
        ) : (
          <>
            {t("overview.comparedWith", "Compared with {period}.").replace("{period}", prior || "—")}
          </>
        )}
        {coverage === "partial" && (
          <span className="ov-sum__partial">
            {" "}{t("admin.comparisonPartial", "Records begin inside the previous period, so that comparison is based on partial history.")}
          </span>
        )}
      </p>

      {/* ── Chart + Payment Distribution ──────────────────────────────── */}
      <div className="ov-rev__grid">
        <div className="ov-panel ov-chartp">
          <div className="ov-panel__head">
            <span className="ov-panel__title" id="ov-chart-title">{chartTitle}</span>
            <SegmentedChoice
              id="ov-chart-mode"
              labelledBy="ov-chart-title"
              options={[
                { value: "revenue", label: t("overview.modeRevenue", "Revenue") },
                { value: "orders", label: t("overview.modeOrders", "Orders") },
              ]}
              value={mode}
              onChange={setMode}
              className="ov-seg"
            />
          </div>
          {hasData && peakWhen && (
            <p className="ov-peak">
              <TrendingUp size={12} strokeWidth={2} aria-hidden="true" />
              <span>{peakLead}</span>
              <span className="ov-peak__when">{peakWhen}</span>
              <strong dir="ltr">{valueText(series.peak)}</strong>
            </p>
          )}
          {hasData ? (
            <OverviewBarChart
              columns={columns}
              peak={series.peak}
              ticks={ticks}
              label={chartTitle}
              unit={ordersMode ? t("overview.ordersUnit", "ORD") : SUPPORTED_CURRENCY}
              count={ordersMode}
              summary={summaryText}
            />
          ) : (
            <p className="ad-rev__empty">
              {ordersMode
                ? t("admin.noOrdersInPeriod", "No orders in this period yet.")
                : t("admin.noRevenueInPeriod", "No revenue recorded in this period yet.")}
            </p>
          )}
          {series.unplaced > 0 && (
            <p className="ad-rev__note">
              {t("admin.revenueUnplaced", "Not shown on the chart:")}{" "}
              {ordersMode ? ordersWord(series.unplaced) : fmtPrice(series.unplaced)}
            </p>
          )}
        </div>

        <div className="ov-panel ov-payp">
          <div className="ov-panel__head">
            <span className="ov-panel__title">{t("admin.paymentDistribution", "Payment Distribution")}</span>
          </div>
          {hasRevenue ? (
            <div className="ov-pay">
              <PaymentRing slices={slices} collectedPercent={collectedPercent} t={t} />
              <ul className="ov-legend">
                {slices.map((slice) => {
                  const Icon = METHOD_ICON[slice.id] || Wallet;
                  const tone = METHOD_TONE[slice.id] || "other";
                  return (
                    <li className={`ov-legend__row ${slice.kind === "pending" ? "ov-legend__row--pending" : ""}`} key={slice.id}>
                      <span className={`ad-rev__dot ad-rev__dot--${tone}`} aria-hidden="true" />
                      <Icon size={13} strokeWidth={1.9} aria-hidden="true" />
                      <span className="ov-legend__label">{shortLabel(t, slice.id)}</span>
                      <span className="ov-legend__share"><RollingValue value={`${slice.percent}%`} /></span>
                      <RollingValue className="ov-legend__value" value={fmtPrice(slice.amount)} />
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="ad-rev__empty">{t("overview.noPaymentsInPeriod", "No revenue in this period, so there is nothing to distribute.")}</p>
          )}
        </div>
      </div>
    </section>
  );
}
