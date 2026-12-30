import { ALL_STATUSES } from "./dashboardStats.js";
import { elapsedMinutes, isOrderDelayed, isOutstandingUnpaid } from "./operationalAttention.js";
import { getLocalizedText, localizedVariants, CONTENT_LANGUAGES, BASE_CONTENT_LANGUAGE } from "./localizedContent.js";

/**
 * overviewMetrics — Phase 131.
 *
 * The four new readers the redesigned Overview needs, written to the same
 * rules as dashboardStats.js: pure functions over an ALREADY-SCOPED list, no
 * storage, no React, nothing invented. Revenue Analytics, Product and Service
 * Performance, the Breakdown and the printed report all read these, so no two
 * surfaces can describe the same period differently.
 *
 *   summarizeProductPerformance — the full product aggregation, ranked by
 *                                 quantity or by line revenue, with share
 *   summarizeServicePerformance — preparation time, on-time orders and the
 *                                 cancellation rate, with their sample counts
 *   summarizeLiveActivity       — the four live operational counts
 *   chartSeries                 — one chart summary read as revenue or orders
 */

const round3 = (value) => Math.round((Number(value) || 0) * 1000) / 1000;

/* ═══ Product performance ══════════════════════════════════════════════ */

export const PRODUCT_RANKINGS = ["quantity", "revenue"];

/**
 * Phase 131.1 — a product name worth showing, or null.
 *
 * Accepts both shapes merchant text is stored in (a plain string, or a
 * localized { en, ar } value) and keeps only entries that read as a name:
 * non-blank, and not the line's own stable product id. That exact id is
 * what old code (and the earlier QA fixture) wrote as a stand-in when it had
 * no string to hand, so it is treated as MISSING, never as a name. The check
 * is an exact, trimmed comparison with THIS product's id only: a merchant's
 * name that merely looks technical ("Item_7 Special", "R2-D2 Latte") is kept.
 * Anything else (numbers, arrays, nested objects) is rejected rather than
 * stringified, so "[object Object]" cannot reach the screen.
 *
 * @param {string|object|null|undefined} value
 * @param {string|null|undefined} itemId
 * @returns {string|Record<string,string>|null} the cleaned value, same shape
 */
export function cleanProductName(value, itemId) {
  const id = itemId === null || itemId === undefined ? null : String(itemId).trim();
  const keep = (text) => {
    if (typeof text !== "string") return null;
    const trimmed = text.trim();
    return trimmed !== "" && trimmed !== id ? trimmed : null;
  };
  if (typeof value === "string") return keep(value);
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const cleaned = {};
  for (const code of CONTENT_LANGUAGES) {
    const text = keep(value[code]);
    if (text) cleaned[code] = text;
  }
  return Object.keys(cleaned).length > 0 ? cleaned : null;
}

/** A cleaned name as text in one language (with the usual fallback), or null. */
function nameText(cleaned, language) {
  if (cleaned === null) return null;
  return getLocalizedText(cleaned, language) || null;
}

/**
 * Every eligible product in the period, ranked, with its share of item
 * line revenue.
 *
 * ── WHAT COUNTS ─────────────────────────────────────────────────────────
 *   The rule summarizeTopItems has always used: canceled orders contribute
 *   nothing; a line contributes its recorded `quantity` and `lineTotal`
 *   (historical price with choices and add-ons, never today's menu price);
 *   lines are grouped by the stable itemId; a product with no quantity left
 *   is not listed.
 *
 * ── THE ORDER OF OPERATIONS ─────────────────────────────────────────────
 *   The WHOLE aggregation is built first, then sorted by the chosen measure,
 *   then cut to `limit`. Re-sorting an existing top five by revenue would
 *   miss a dish that sold few portions at a high price, which is exactly the
 *   dish the revenue view exists to find.
 *
 * ── TIES ────────────────────────────────────────────────────────────────
 *   quantity: qty ↓, revenue ↓, name, itemId — the established order, plus
 *             a final id so two identically named rows never swap
 *   revenue:  revenue ↓, qty ↓, name, itemId
 *
 * ── SHARE ───────────────────────────────────────────────────────────────
 *   Of ALL eligible product line revenue in the period — not of the five
 *   rows shown, and not of Total Revenue, which carries order-level service
 *   charge that belongs to no dish. With no line revenue the share is null
 *   ("not available"), never a division by zero.
 *
 * ── NAMES ───────────────────────────────────────────────────────────────
 *   `captured` is the first usable name recorded on a line (cleanProductName:
 *   blank values and the product's own id are not names); `name` is that as
 *   text. Both null when no line carried one. The caller decides how to
 *   present a missing name — this module never promotes an opaque id to a
 *   label.
 *
 * @param {Array<object>} orders — already scoped
 * @param {{by?:"quantity"|"revenue", limit?:number}} [options]
 */
export function summarizeProductPerformance(orders, { by = "quantity", limit = 5 } = {}) {
  const byItem = new Map();

  for (const order of orders || []) {
    if (!order || order.status === "canceled") continue;
    for (const line of order.items || []) {
      const itemId = line?.itemId || line?.id;
      if (!itemId) continue;
      const qty = Number(line.quantity) || 0;
      const revenue = Number(line.lineTotal) || 0;
      const existing = byItem.get(itemId);
      if (existing) {
        existing.qty += qty;
        existing.revenue += revenue;
        if (existing.captured === null) existing.captured = cleanProductName(line.name, itemId);
      } else {
        byItem.set(itemId, { itemId, captured: cleanProductName(line.name, itemId), qty, revenue });
      }
    }
  }

  /* `name` stays a plain string (or null) for every existing reader and for
     the tie order; `captured` keeps the cleaned value in its own shape so a
     legacy localized line can still be read in either language. */
  const eligible = [...byItem.values()]
    .map((row) => ({ ...row, name: nameText(row.captured, BASE_CONTENT_LANGUAGE), revenue: round3(row.revenue) }))
    .filter((row) => row.qty > 0);

  const totalLineRevenue = round3(eligible.reduce((sum, row) => sum + row.revenue, 0));
  const totalQty = eligible.reduce((sum, row) => sum + row.qty, 0);
  const label = (row) => row.name ?? row.itemId;
  const tail = (a, b) => label(a).localeCompare(label(b)) || String(a.itemId).localeCompare(String(b.itemId));
  const mode = by === "revenue" ? "revenue" : "quantity";
  const compare = mode === "revenue"
    ? (a, b) => b.revenue - a.revenue || b.qty - a.qty || tail(a, b)
    : (a, b) => b.qty - a.qty || b.revenue - a.revenue || tail(a, b);

  const rows = [...eligible].sort(compare).slice(0, limit).map((row, i) => ({
    ...row,
    rank: i + 1,
    share: totalLineRevenue > 0 ? row.revenue / totalLineRevenue : null,
  }));

  return { by: mode, rows, totalLineRevenue, totalQty, productCount: eligible.length };
}

/**
 * The name to show for a ranked product.
 *
 *   1. The name captured on the order lines is the record, and it wins —
 *      a product renamed since is shown as it was sold.
 *   2. The current catalogue item (same restaurant, same stable id) is used
 *      only where that is SAFE: to show the captured name in the reader's
 *      language when the captured text is one of the item's own language
 *      variants, or to supply a name when no line captured one.
 *   3. Otherwise null — the caller prints a localized "Unavailable item" and
 *      keeps the id for grouping and lookup, never the bare id as the label.
 *
 * Phase 131.1 — both sources pass through cleanProductName first, so a line
 * that recorded its own id (or nothing) counts as uncaptured and the menu
 * name is used, and a menu value equal to the id is no name either. A
 * captured legacy { en, ar } value is read in the reader's language.
 *
 * @param {{itemId?:string, captured?:string|object|null, name?:string|null}} row
 * @param {object|null} catalogItem
 * @param {string} language
 * @returns {string|null}
 */
export function resolveProductName(row, catalogItem, language) {
  const id = row?.itemId ?? null;
  /* Rows from summarizeProductPerformance carry `captured`; any other row
     shape (an older summary, a test) is read from its `name`. */
  const captured = cleanProductName(row && "captured" in row ? row.captured : row?.name, id);
  const current = catalogItem ? cleanProductName(catalogItem.name, id) : null;
  const currentText = nameText(current, language);

  if (captured === null) return currentText;
  if (typeof captured === "string") {
    if (current && currentText && localizedVariants(current).includes(captured)) return currentText;
    return captured;
  }
  return nameText(captured, language);
}

/**
 * The display names for every product in a list, in both report languages,
 * resolved ONCE so a report snapshot can carry them frozen: an edit to the
 * menu after View Report is pressed cannot rename a line in an open report.
 *
 * @param {Array<object>} orders — already scoped
 * @param {Array<object>} catalogItems — the current menu items (read-only)
 * @returns {Record<string, {en:string|null, ar:string|null}>}
 */
export function buildProductNameMap(orders, catalogItems) {
  const byId = new Map((catalogItems || []).map((item) => [item.id, item]));
  const { rows } = summarizeProductPerformance(orders, { limit: Infinity });
  const map = {};
  for (const row of rows) {
    const item = byId.get(row.itemId) || null;
    map[row.itemId] = {
      en: resolveProductName(row, item, "en"),
      ar: resolveProductName(row, item, "ar"),
    };
  }
  return map;
}

/** "12.5%" — one decimal under 10%, whole above; null stays null. */
export function formatShare(share) {
  if (share === null || share === undefined || !Number.isFinite(share)) return null;
  const pct = share * 100;
  const rounded = pct < 10 ? Math.round(pct * 10) / 10 : Math.round(pct);
  return `${rounded}%`;
}

/* ═══ Service performance ══════════════════════════════════════════════ */

/* Statuses that say preparation has finished. */
const FINISHED_STATUSES = ["ready", "delivered"];

/* Phase 131.1 — an invalid Date is read as "no time" instead of throwing
   (toISOString() raises RangeError on one, which took the whole dashboard
   and the print path down with it). Strings parse as before. */
function timeOf(value) {
  if (value instanceof Date) {
    const t = value.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof value !== "string") return null;
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : null;
}

/**
 * One order's preparation sample: placement to its FIRST recorded Ready.
 *
 * The start is `createdAt` — the instant the guest was given the frozen
 * estimate. The end is the first genuine "ready" entry in statusHistory.
 * Nothing else stands in for either: no updatedAt, no current time, no
 * delivered time, no default estimate.
 *
 * @returns {{candidate:boolean, ok:boolean, reason?:string,
 *            elapsedMs?:number, estimate?:number|null}}
 *   candidate — a non-canceled order whose preparation has finished (it is
 *               Ready or Delivered, or its history records a Ready)
 *   ok        — a valid sample; `reason` says why not otherwise
 */
export function preparationSample(order) {
  if (!order || order.status === "canceled") return { candidate: false, ok: false, reason: "canceled" };
  const history = Array.isArray(order.statusHistory) ? order.statusHistory : [];
  const readyEntry = history.find((h) => h && h.status === "ready");
  const finished = FINISHED_STATUSES.includes(order.status) || !!readyEntry;
  if (!finished) return { candidate: false, ok: false, reason: "in_progress" };

  const created = timeOf(order.createdAt);
  if (created === null) return { candidate: true, ok: false, reason: "invalid_created" };
  if (!readyEntry) return { candidate: true, ok: false, reason: "no_ready" };
  const readyAt = timeOf(readyEntry.at);
  if (readyAt === null) return { candidate: true, ok: false, reason: "invalid_ready" };
  const elapsedMs = readyAt - created;
  if (elapsedMs < 0) return { candidate: true, ok: false, reason: "negative" };

  /* Chronology, through the first Ready and including it: every stamp must
     parse, sit inside the placement → ready window, AND never step back from
     the one before it (equal stamps are fine). Being in range is not enough:
     Preparing 09:08 then Preparing 09:05 is a corrupt timeline even though
     both fall between placement and Ready (Phase 131.1). Nothing is sorted
     into apparent order, and a later Ready never stands in for a first one
     on a corrupt prefix. Entries AFTER the first Ready are not read, so a
     sound measurement is not voided by an unrelated later event. */
  const readyIndex = history.indexOf(readyEntry);
  let previous = created;
  for (let i = 0; i <= readyIndex; i += 1) {
    const at = timeOf(history[i]?.at);
    if (at === null || at < created || at > readyAt || at < previous) {
      return { candidate: true, ok: false, reason: "out_of_order" };
    }
    previous = at;
  }

  /* The frozen estimate the guest was shown; never today's setting. */
  const estimate = Number.isInteger(order.estimatedPrepMinutes) && order.estimatedPrepMinutes > 0
    ? order.estimatedPrepMinutes
    : null;
  return { candidate: true, ok: true, elapsedMs, estimate };
}

/**
 * The three approved Service Performance metrics for one cohort.
 *
 *   Average preparation time — mean of every valid sample, unrounded, in
 *     minutes. Null when there is no sample.
 *   On-time orders — of the samples whose order carries a valid frozen
 *     estimate, those ready AT OR WITHIN it, compared on exact elapsed time.
 *     Null when no sample has an estimate.
 *   Cancellation rate — canceled ÷ every recognized order in the cohort
 *     (canceled included). An order whose status the product does not
 *     define is excluded and counted as unrecognized. Null with no
 *     recognized order.
 *
 * Today's base/extra prep settings are never read: an order is judged
 * against what its guest was told, frozen at creation.
 *
 * @param {Array<object>} orders — already scoped
 */
export function summarizeServicePerformance(orders) {
  let candidates = 0;
  let samples = 0;
  let sumMs = 0;
  let withEstimate = 0;
  let onTime = 0;
  const excluded = {};
  let recognized = 0;
  let canceled = 0;
  let unrecognized = 0;

  for (const order of orders || []) {
    if (!order || !ALL_STATUSES.includes(order.status)) {
      unrecognized += 1;
      continue;
    }
    recognized += 1;
    if (order.status === "canceled") canceled += 1;

    const sample = preparationSample(order);
    if (!sample.candidate) continue;
    candidates += 1;
    if (!sample.ok) {
      excluded[sample.reason] = (excluded[sample.reason] || 0) + 1;
      continue;
    }
    samples += 1;
    sumMs += sample.elapsedMs;
    if (sample.estimate !== null) {
      withEstimate += 1;
      if (sample.elapsedMs <= sample.estimate * 60000) onTime += 1;
    }
  }

  return {
    prep: {
      averageMinutes: samples > 0 ? sumMs / samples / 60000 : null,
      samples,
      candidates,
      excluded,
      partial: samples > 0 && samples < candidates,
    },
    onTime: {
      onTime,
      eligible: withEstimate,
      percent: withEstimate > 0 ? (onTime / withEstimate) * 100 : null,
      withoutEstimate: samples - withEstimate,
    },
    cancellation: {
      canceled,
      recognized,
      unrecognized,
      percent: recognized > 0 ? (canceled / recognized) * 100 : null,
    },
  };
}

/** "18.4" minutes → "18.4"; whole minutes print without a decimal. */
export function formatMinutes(minutes) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return null;
  const rounded = Math.round(minutes * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

/** A percentage for a rate: one decimal under 10, whole above. */
export function formatRate(percent) {
  if (percent === null || percent === undefined || !Number.isFinite(percent)) return null;
  const rounded = percent < 10 && percent > 0 ? Math.round(percent * 10) / 10 : Math.round(percent);
  return `${rounded}%`;
}

/* ═══ Live activity ════════════════════════════════════════════════════ */

/**
 * The four live counts, always over the restaurant's OWN current records —
 * never a selected period and never the QA fixture. Each uses the predicate
 * the destination screen already uses, so a count and the list it opens
 * cannot disagree.
 *
 *   delayed         isOrderDelayed against the order's frozen estimate
 *   ready           status "ready" (Live Orders' Ready filter)
 *   pendingPayments every outstanding unpaid, non-canceled order, whatever
 *                   its age (Live Orders' Unpaid filter)
 *   staffCalls      open calls (the list the nav badge reads)
 */
export function summarizeLiveActivity({ orders = [], staffCalls = [], now = Date.now() } = {}) {
  let delayed = 0;
  let longestDelayMinutes = null;
  let ready = 0;
  let pendingPayments = 0;

  for (const order of orders) {
    if (!order) continue;
    const mins = elapsedMinutes(order.createdAt, now);
    if (isOrderDelayed(order, mins)) {
      delayed += 1;
      if (longestDelayMinutes === null || mins > longestDelayMinutes) longestDelayMinutes = mins;
    }
    if (order.status === "ready") ready += 1;
    if (isOutstandingUnpaid(order)) pendingPayments += 1;
  }

  return {
    delayed,
    longestDelayMinutes,
    ready,
    pendingPayments,
    staffCalls: staffCalls.filter((c) => c && c.status === "open").length,
  };
}

/**
 * Whole minutes as a human duration: "41 min", "2 h 5 min", "74 d 3 h",
 * "74 d".
 * The unit words come from the caller, already translated.
 */
export function formatElapsed(minutes, units = { d: "d", h: "h", min: "min" }) {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes)) return null;
  const m = Math.max(0, Math.floor(minutes));
  if (m < 60) return `${m} ${units.min}`;
  const days = Math.floor(m / 1440);
  const hours = Math.floor((m % 1440) / 60);
  if (days > 0) return hours > 0 ? `${days} ${units.d} ${hours} ${units.h}` : `${days} ${units.d}`;
  const rest = m % 60;
  return rest > 0 ? `${hours} ${units.h} ${rest} ${units.min}` : `${hours} ${units.h}`;
}

/* ═══ Chart series ═════════════════════════════════════════════════════ */

/**
 * One chart summary (summarizeRevenueByHour or summarizeRevenueByDayKey)
 * read in the chosen measure. Both measures come from the same buckets, so
 * the Orders chart counts exactly the orders the Revenue chart sums.
 *
 * The peak is the FIRST bucket holding the maximum (earliest hour or day),
 * the same strict-greater rule the revenue chart has always used, so ties
 * resolve the same way in both modes.
 *
 * @param {object} chart
 * @param {"revenue"|"orders"} mode
 * @returns {{values:Array<{id:string|number,value:number}>, peak:number,
 *            peakId:string|number|null, unplaced:number, total:number}}
 */
export function chartSeries(chart, mode) {
  const orders = mode === "orders";
  const values = (chart?.buckets || []).map((b) => ({
    id: b.hour !== undefined ? b.hour : b.key,
    value: orders ? b.orders || 0 : b.total || 0,
  }));
  let peak = 0;
  let peakId = null;
  for (const v of values) {
    if (v.value > peak) { peak = v.value; peakId = v.id; }
  }
  const placed = values.reduce((sum, v) => sum + v.value, 0);
  const unplaced = orders ? chart?.unplacedOrders || 0 : chart?.unplaced || 0;
  return {
    values,
    peak,
    peakId,
    unplaced,
    total: orders ? placed + unplaced : chart?.total || 0,
  };
}
