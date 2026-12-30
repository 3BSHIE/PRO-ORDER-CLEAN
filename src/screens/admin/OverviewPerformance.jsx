import { useMemo, useState } from "react";
import { UtensilsCrossed, Timer, CircleCheck, CircleX, ChevronRight, AlarmClock, BellRing, Wallet, CheckCheck } from "lucide-react";
import { useLanguage } from "../../i18n/useLanguage.js";
import { fmtPrice } from "../../lib/format.js";
import { useImageAssetSrc } from "../../lib/imageAssets.js";
import { isSafeImageSrc } from "../../lib/safeImage.js";
import {
  summarizeProductPerformance, resolveProductName, formatShare,
  formatMinutes, formatRate, formatElapsed,
} from "../../lib/overviewMetrics.js";
import { SegmentedChoice } from "./settings/SettingsControls.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   Overview performance — Phase 131

   The three blocks under Revenue Analytics:

     ProductPerformance  the period's top five products, by quantity or by
                         line revenue, with each one's share of item revenue
     ServicePerformance  average preparation time, on-time orders and the
                         cancellation rate, each with its sample
     LiveActivityStrip   four live counts that open their Live Orders or
                         Staff Calls view

   The first two read the selected period (and the QA fixture when it is on);
   the strip reads the restaurant's own records now, always. Every number is
   computed in src/lib/overviewMetrics.js, which the Breakdown and the Report
   read too.
   ═══════════════════════════════════════════════════════════════════════ */

/** The localized "minutes / hours / days" words formatElapsed needs. */
export function elapsedUnits(t) {
  return {
    d: t("overview.unitDay", "d"),
    h: t("overview.unitHour", "h"),
    min: t("overview.unitMin", "min"),
  };
}

/**
 * The product name to print and, separately, the label for a product the
 * records no longer name. Used by the Overview, the Breakdown and the Report
 * so all three agree.
 */
export function productLabel(row, catalogById, language, t) {
  const name = resolveProductName(row, catalogById?.get(row.itemId) || null, language);
  return name || t("overview.unnamedItem", "Unavailable item");
}

function ProductThumb({ imageUrl }) {
  const resolved = useImageAssetSrc(imageUrl || null);
  const src = isSafeImageSrc(resolved) ? resolved : null;
  const [failed, setFailed] = useState(null);
  if (!src || failed === src) {
    return (
      <span className="ov-prod__thumb ov-prod__thumb--empty" aria-hidden="true">
        <UtensilsCrossed size={15} strokeWidth={1.8} />
      </span>
    );
  }
  return (
    <span className="ov-prod__thumb" aria-hidden="true">
      <img src={src} alt="" loading="lazy" decoding="async" onError={() => setFailed(src)} />
    </span>
  );
}

/**
 * Props
 *   orders      — the SELECTED period's orders (already scoped)
 *   catalog     — the restaurant's current menu items (read-only), for
 *                 thumbnails and safe localization only
 */
export function ProductPerformance({ orders, catalog }) {
  const { t, language } = useLanguage();
  const [by, setBy] = useState("quantity");
  const perf = useMemo(() => summarizeProductPerformance(orders, { by, limit: 5 }), [orders, by]);
  const catalogById = useMemo(() => new Map((catalog || []).map((item) => [item.id, item])), [catalog]);

  return (
    <section className="ov-card ov-prod" aria-labelledby="ov-prod-title">
      <header className="ov-card__head">
        <h2 className="ov-card__title" id="ov-prod-title">{t("overview.productPerformance", "Product Performance")}</h2>
        <SegmentedChoice
          id="ov-prod-rank"
          labelledBy="ov-prod-title"
          options={[
            { value: "quantity", label: t("overview.byQuantity", "By quantity") },
            { value: "revenue", label: t("overview.byRevenue", "By revenue") },
          ]}
          value={by}
          onChange={setBy}
          className="ov-seg"
        />
      </header>

      {perf.rows.length === 0 ? (
        <p className="ov-card__empty">{t("admin.noSalesInPeriod", "No sales in this period yet.")}</p>
      ) : (
        <>
          <ol className="ov-prod__list">
            {perf.rows.map((row) => {
              const item = catalogById.get(row.itemId);
              const share = formatShare(row.share);
              const name = productLabel(row, catalogById, language, t);
              return (
                <li className="ov-prod__row" key={row.itemId}>
                  <span className="ov-prod__rank" aria-hidden="true">{row.rank}</span>
                  <ProductThumb imageUrl={item?.imageUrl} />
                  <span className="ov-prod__main">
                    <span className="ov-prod__name" title={name} dir="auto">{name}</span>
                    <span className="ov-prod__meta">
                      <span>{t("overview.qtySold", "{n} sold").replace("{n}", row.qty)}</span>
                      <span className="ov-prod__share" aria-label={share ? `${t("overview.shareOfItemRevenue", "Share of item revenue")} ${share}` : t("overview.shareUnavailable", "Share not available")}>
                        {share ?? t("overview.notAvailable", "N/A")}
                      </span>
                    </span>
                    <span className="ov-prod__bar" aria-hidden="true">
                      <span style={{ width: `${Math.max(0, Math.min(100, (row.share || 0) * 100))}%` }} />
                    </span>
                  </span>
                  <span className="ov-prod__rev" dir="ltr">{fmtPrice(row.revenue)}</span>
                </li>
              );
            })}
          </ol>
          <p className="ov-card__foot">
            {t("overview.productFoot", "Share of item revenue ({total}). Excludes canceled orders and service charge.")
              .replace("{total}", fmtPrice(perf.totalLineRevenue))}
          </p>
        </>
      )}
    </section>
  );
}

/**
 * Props
 *   service — summarizeServicePerformance() over the SELECTED period's orders
 */
export function ServicePerformance({ service }) {
  const { t } = useLanguage();
  const { prep, onTime, cancellation } = service;
  const minutes = formatMinutes(prep.averageMinutes);
  const onTimeRate = formatRate(onTime.percent);
  const cancelRate = formatRate(cancellation.percent);

  const rows = [
    {
      id: "prep",
      Icon: Timer,
      label: t("overview.avgPrepTime", "Average preparation time"),
      value: minutes === null ? null : t("overview.minutesShort", "{n} min").replace("{n}", minutes),
      sample: prep.samples > 0
        ? t("overview.prepSample", "{n} of {total} finished orders").replace("{n}", prep.samples).replace("{total}", prep.candidates)
        : prep.candidates > 0
          ? t("overview.prepNoTimeline", "{n} finished orders have no Ready time recorded").replace("{n}", prep.candidates)
          : t("overview.noFinishedOrders", "No finished orders yet"),
    },
    {
      id: "ontime",
      Icon: CircleCheck,
      label: t("overview.onTimeOrders", "On-time orders"),
      value: onTimeRate,
      sample: onTime.eligible > 0
        ? t("overview.onTimeSample", "{n} of {total} ready within their estimate").replace("{n}", onTime.onTime).replace("{total}", onTime.eligible)
        : t("overview.noEstimateSample", "No finished order with an estimate yet"),
    },
    {
      id: "cancel",
      Icon: CircleX,
      label: t("overview.cancellationRate", "Cancellation rate"),
      value: cancelRate,
      sample: cancellation.recognized > 0
        ? t("overview.cancelSample", "{n} of {total} orders canceled").replace("{n}", cancellation.canceled).replace("{total}", cancellation.recognized)
        : t("admin.noOrdersInPeriod", "No orders in this period yet."),
    },
  ];

  return (
    <section className="ov-card ov-svc" aria-labelledby="ov-svc-title">
      <header className="ov-card__head">
        <h2 className="ov-card__title" id="ov-svc-title">{t("overview.servicePerformance", "Service Performance")}</h2>
      </header>
      <dl className="ov-svc__list">
        {rows.map(({ id, Icon, label, value, sample }) => (
          <div className={`ov-svc__row ov-svc__row--${id}`} key={id}>
            <span className="ov-svc__icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span>
            <dt className="ov-svc__label">{label}</dt>
            <dd className="ov-svc__value" dir="ltr">{value ?? "—"}</dd>
            <dd className="ov-svc__sample">{sample}</dd>
          </div>
        ))}
      </dl>
      <p className="ov-card__foot">
        {t("overview.serviceFoot", "Preparation runs from placing the order to its first Ready. On time means ready within the estimate the guest was shown.")}
      </p>
    </section>
  );
}

/**
 * Props
 *   live       — summarizeLiveActivity() over the restaurant's own records
 *   onNavigate — the admin navigator
 *   canStaffCalls — whether this session may open Staff Calls
 */
/* Phase 131.1 — `qaPreview` only changes the sub-line, so while sample data
   fills Revenue Analytics the strip says in words that its counts are the
   real ones. The counts themselves never read the preview. */
export function LiveActivityStrip({ live, onNavigate, canStaffCalls = true, qaPreview = false }) {
  const { t } = useLanguage();
  const longest = formatElapsed(live.longestDelayMinutes, elapsedUnits(t));
  const items = [
    {
      id: "delayed",
      Icon: AlarmClock,
      tone: live.delayed > 0 ? "alert" : "calm",
      label: t("overview.liveDelayed", "Delayed"),
      count: live.delayed,
      detail: live.delayed > 0 && longest ? t("overview.longestWait", "Longest {time}").replace("{time}", longest) : null,
      /* There is no "delayed" filter in Live Orders; Active is the list the
         delayed orders sit in, and the hint says so. */
      hint: t("overview.delayedHint", "Opens active orders; delayed ones are marked there."),
      go: () => onNavigate?.("liveOrders", { ordersFilter: "active" }),
    },
    {
      id: "ready",
      Icon: CheckCheck,
      tone: live.ready > 0 ? "ready" : "calm",
      label: t("overview.liveReady", "Ready to serve"),
      count: live.ready,
      go: () => onNavigate?.("liveOrders", { ordersFilter: "ready" }),
    },
    {
      id: "pending",
      Icon: Wallet,
      tone: live.pendingPayments > 0 ? "warn" : "calm",
      label: t("overview.livePending", "Pending payments"),
      count: live.pendingPayments,
      go: () => onNavigate?.("liveOrders", { ordersFilter: "unpaid" }),
    },
    {
      id: "calls",
      Icon: BellRing,
      tone: live.staffCalls > 0 ? "alert" : "calm",
      label: t("overview.liveStaffCalls", "Staff calls"),
      count: live.staffCalls,
      go: canStaffCalls ? () => onNavigate?.("staffCalls") : null,
    },
  ];

  return (
    <section className="ov-live" aria-labelledby="ov-live-title">
      <h2 className="ov-live__title" id="ov-live-title">
        <span className="ov-live__pulse" aria-hidden="true" />
        {t("overview.liveActivity", "Live activity")}
        <span className="ov-live__sub">
          {qaPreview
            ? t("overview.liveNowQa", "Right now · real activity, not the period or QA sample")
            : t("overview.liveNow", "Right now · not affected by the period")}
        </span>
      </h2>
      <ul className="ov-live__list">
        {items.map(({ id, Icon, tone, label, count, detail, hint, go }) => {
          const body = (
            <>
              <span className={`ov-live__icon ov-live__icon--${tone}`} aria-hidden="true"><Icon size={16} strokeWidth={2} /></span>
              <span className="ov-live__text">
                <span className="ov-live__label">{label}</span>
                {detail && <span className="ov-live__detail">{detail}</span>}
              </span>
              <span className={`ov-live__count ov-live__count--${tone}`}>{count}</span>
              {go && <ChevronRight className="ov-live__chev" size={15} strokeWidth={2} aria-hidden="true" />}
            </>
          );
          return (
            <li key={id} className="ov-live__item">
              {go ? (
                <button
                  type="button"
                  className="ov-live__btn"
                  onClick={go}
                  aria-describedby={hint ? `ov-live-hint-${id}` : undefined}
                >
                  {body}
                </button>
              ) : (
                <div className="ov-live__btn ov-live__btn--static">{body}</div>
              )}
              {hint && <span className="sr-only" id={`ov-live-hint-${id}`}>{hint}</span>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
