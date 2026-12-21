/**
 * feedbackOrder — Phase 128. The historical order behind one review, for the
 * Admin Feedback screen's read-only "view order" dialog.
 *
 * getOrderById() in customerOrders.js matches on orderId alone, across every
 * restaurant in the store. That is not enough here: an id like "ORD-0107" can
 * exist for two restaurants, and Feedback must never show another
 * restaurant's order. So this matches BOTH the exact orderId AND the current
 * restaurantSlug, and treats anything other than exactly one match as
 * unavailable — a second same-scope match means the store cannot say which
 * order the review was about, and guessing would be worse than saying so.
 *
 * Read-only by construction: it takes the orders array (read once by the
 * caller through the existing getCustomerOrders()), never writes, and returns
 * a NEW plain object holding only what an Admin reviewing feedback needs.
 * QR tokens, identity keys, session details and every other technical field
 * are simply never copied across.
 */

/**
 * @param {unknown} orders   — whatever the order store returned
 * @param {string} restaurantSlug
 * @param {string} orderId
 * @returns {{ status: "found", order: object }
 *          |{ status: "missing"|"ambiguous"|"unreadable"|"invalid" }}
 */
export function findFeedbackOrder(orders, restaurantSlug, orderId) {
  if (typeof restaurantSlug !== "string" || !restaurantSlug) return { status: "invalid" };
  if (typeof orderId !== "string" || !orderId) return { status: "invalid" };
  if (!Array.isArray(orders)) return { status: "unreadable" };
  const matches = orders.filter(
    (o) => o && typeof o === "object" && o.orderId === orderId && o.restaurantSlug === restaurantSlug
  );
  if (matches.length === 0) return { status: "missing" };
  if (matches.length > 1) return { status: "ambiguous" };
  return { status: "found", order: matches[0] };
}

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

/**
 * Phase 128.1 — the order's own timestamp, or null when it has none.
 *
 * The dialog formats this with formatDateTime, and `new Date(null)` is the
 * Unix epoch, so a legacy order with no createdAt used to show "Ordered
 * Jan 1, 1970". Only a real date passes: a parseable non-empty string, a
 * valid Date, or a positive finite millisecond count. Missing, null, empty,
 * boolean, zero and unparseable values all become null, and the dialog then
 * leaves the "Ordered" row out. Nothing is invented — never the review's
 * time in its place.
 *
 * @returns {string|null} an ISO string, or null
 */
export function orderTimestamp(value) {
  let ms = NaN;
  if (typeof value === "string" && value.trim()) ms = new Date(value.trim()).getTime();
  else if (value instanceof Date) ms = value.getTime();
  else if (typeof value === "number" && value > 0) ms = new Date(value).getTime();
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}
const str = (v) => (typeof v === "string" ? v : "");
const strList = (v) => (Array.isArray(v) ? v.filter((x) => typeof x === "string" && x.trim()) : []);

/**
 * The order as the dialog shows it: the stored snapshot only. Prices come
 * from the order's own recorded amounts — never from the current menu — and
 * a field the order does not carry stays null rather than being invented.
 */
export function toFeedbackOrderView(order) {
  if (!order || typeof order !== "object") return null;
  const items = (Array.isArray(order.items) ? order.items : [])
    .filter((l) => l && typeof l === "object")
    .map((l, i) => {
      /* Choices grouped under their group name, in stored order. */
      const groups = [];
      const byName = new Map();
      for (const c of Array.isArray(l.selectedChoices) ? l.selectedChoices : []) {
        if (!c || typeof c !== "object") continue;
        const option = str(c.optionName).trim();
        if (!option) continue;
        const group = str(c.groupName).trim();
        if (!byName.has(group)) {
          const entry = { group, options: [] };
          byName.set(group, entry);
          groups.push(entry);
        }
        byName.get(group).options.push(option);
      }
      return {
        key: str(l.cartItemId) || `line-${i}`,
        name: str(l.name).trim(),
        quantity: num(l.quantity),
        unitPrice: num(l.unitPrice),
        lineTotal: num(l.lineTotal),
        removals: strList(l.selectedRemovals),
        choices: groups,
        addOns: (Array.isArray(l.selectedPaidAddOns) ? l.selectedPaidAddOns : [])
          .map((a) => (a && typeof a === "object" ? str(a.name).trim() : ""))
          .filter(Boolean),
        notes: str(l.notes).trim(),
      };
    });

  const tableNumber =
    order.tableNumber === null || order.tableNumber === undefined || order.tableNumber === ""
      ? null
      : order.tableNumber;

  return {
    orderId: str(order.orderId),
    customerName: str(order.customerName).trim(),
    tableNumber,
    hasTable: Boolean(order.tableId) || tableNumber !== null,
    createdAt: orderTimestamp(order.createdAt),
    status: str(order.status),
    paymentStatus: str(order.paymentStatus),
    paymentMethod:
      order.paymentMethod && typeof order.paymentMethod === "object"
        ? { id: str(order.paymentMethod.id), label: str(order.paymentMethod.label) }
        : null,
    items,
    subtotal: num(order.subtotal),
    serviceChargePercent: num(order.serviceChargePercent),
    serviceCharge: num(order.serviceCharge),
    total: num(order.total),
  };
}
