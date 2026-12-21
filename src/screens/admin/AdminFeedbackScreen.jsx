import { useMemo, useState, useEffect, useRef, useId } from "react";
import { MessageSquareHeart, Star, ReceiptText, RotateCcw, SearchX, FileQuestion } from "lucide-react";
import Button from "../../components/ui/Button.jsx";
import Badge  from "../../components/ui/Badge.jsx";
import Modal  from "../../components/ui/Modal.jsx";
import StarRating from "../../components/ui/StarRating.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { useFeedback } from "../../lib/useFeedback.js";
import {
  DEFAULT_CRITERIA,
  RATING_VALUES,
  applyFeedbackCriteria,
  entryTime,
  hasComment,
  isDefaultCriteria,
  isFiltering,
  ratingValue,
  summarizeVisibleFeedback,
} from "../../lib/feedbackFilters.js";
import { findFeedbackOrder, toFeedbackOrderView } from "../../lib/feedbackOrder.js";
import { getCustomerOrders } from "../../lib/customerOrders.js";
import { fmtPrice } from "../../lib/format.js";
import { resolveMethodLabel } from "../../lib/paymentLabels.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { formatReviewCount } from "../../i18n/counts.js";
import { formatDateTime } from "../../i18n/dateFormat.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminFeedbackScreen — Phase 29, redesigned in Phase 128

   Read-only review of customer feedback. There is no edit, reply, delete, or
   moderation path here by design — the screen surfaces what guests
   submitted, lets a manager narrow and order it, and shows the historical
   order a review is about. Nothing on this screen writes anything.

   Admin-only, using the project's established three-layer pattern (same as
   Menu / Categories / Tables & QR / Settings):
     1. AdminLayout filters the nav item out for a Cashier session
     2. App.jsx's route guard refuses to render this screen for a Cashier,
        whatever adminPage happens to be set to
     3. the redundant role check below, in case a future code path reaches
        this component another way
   Kitchen has no route into /admin at all, so it can never see this.

   Navigation follows the existing in-page pattern (adminPage state, URL stays
   /admin/:restaurantSlug) rather than introducing a separate /admin/feedback
   route — every admin page since Phase 18 works this way. The filters live in
   component state only: no URL, no storage.
   ═══════════════════════════════════════════════════════════════════════ */

/* Same tones Live Orders gives each status. */
const STATUS_TONE = {
  received: "received", preparing: "preparing", ready: "ready",
  delivered: "gold", canceled: "canceled",
};
const STATUS_FALLBACK = {
  received: "Received", preparing: "Preparing", ready: "Ready",
  delivered: "Delivered", canceled: "Canceled",
};

export default function AdminFeedbackScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { t, language } = useLanguage();
  const { feedback } = useFeedback(restaurant.slug);
  const allowed = can(session, PERMISSIONS.FEEDBACK_VIEW);

  const [criteria, setCriteria] = useState(DEFAULT_CRITERIA);
  const setCriterion = (key, value) => setCriteria((c) => ({ ...c, [key]: value }));

  /* "Today" and the rolling windows are calendar days, so the clock that
     defines them is re-read once a minute: a screen left open past midnight
     moves its windows with the date instead of keeping yesterday's. */
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  /* Every number on the page — the summary and the count — describes the
     whole filtered set, never a visible batch. */
  const result = useMemo(
    () => applyFeedbackCriteria(feedback, criteria, new Date(clock)),
    [feedback, criteria, clock]
  );
  const summary = useMemo(() => summarizeVisibleFeedback(result.items), [result.items]);

  /* The order dialog. Remembers the control that opened it so focus goes
     back there on close, and is dropped outright if the restaurant or the
     signed-in session changes underneath it. */
  const [openOrderId, setOpenOrderId] = useState(null);
  const triggerRef = useRef(null);
  const openOrder = (orderId, trigger) => {
    if (!allowed) return;
    triggerRef.current = trigger || null;
    setOpenOrderId(orderId);
  };
  const closeOrder = () => setOpenOrderId(null);
  useEffect(() => {
    setOpenOrderId(null);
  }, [restaurant.slug, session?.role, session?.username, session?.restaurantSlug]);
  useEffect(() => {
    if (openOrderId !== null) return;
    const trigger = triggerRef.current;
    triggerRef.current = null;
    if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true });
  }, [openOrderId]);

  /* Layer 3 — redundant, defense-in-depth guard. Hooks above still run
     unconditionally (rules of hooks); only the returned UI differs. */
  if (!allowed) {
    return (
      <AdminLayout
        restaurant={restaurant}
        session={session}
        onSignOut={onSignOut}
        activeKey="feedback"
        onNavigate={onNavigate}
      >
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <MessageSquareHeart size={28} strokeWidth={1.7} />
          </span>
          <h3 className="ad-empty__title">{t("admin.accessRestricted", "Access restricted")}</h3>
          <p className="ad-empty__sub">
            {t("admin.accessRestrictedMsg", "This section is only available to Admin accounts.")}
          </p>
          <Button onClick={() => onNavigate("overview")} style={{ marginTop: 16 }}>
            {t("admin.backToOverview", "Back to Overview")}
          </Button>
        </div>
      </AdminLayout>
    );
  }

  const total = feedback.length;
  const shown = result.items.length;
  const filtering = isFiltering(criteria);
  const countText = filtering
    ? t("feedback.reviewCountFiltered", "{shown} of {total} reviews")
        .replace("{shown}", shown)
        .replace("{total}", total)
    : formatReviewCount(t, shown);
  const rangeError = criteria.period === "custom" ? result.window.error : null;
  const scopeText = scopeLabel(criteria, result.window, t, language);

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="feedback"
      onNavigate={onNavigate}
    >
      <header className="ad-header anim-rise" style={{ animationDelay: "40ms" }}>
        <h1 className="ad-header__title">{t("feedback.feedback", "Feedback")}</h1>
        <p className="ad-header__subtitle">
          {t("feedback.adminSubtitle", "What guests said about their delivered orders.")}
        </p>
      </header>

      {/* ── Summary ─────────────────────────────────────────────────────
          The same three figures as before — overall, food, service — and
          the same formula (summarizeFeedback; overall = mean of the two,
          one decimal), now taken over whatever the filters leave. Each
          figure appears once with its /5; the stars beside it are drawn
          proportionally and carry the one spoken value. An empty set shows
          an em dash, never 0/5. */}
      {/* The page is a size container: the summary, toolbar and card grid
          respond to the width this page actually has beside the sidebar,
          not to the viewport. */}
      <div className="fb-page">
      <section className="fb-summary anim-rise" aria-label={t("feedback.averageRating", "Average rating")}>
        <div className="fb-summary__lead">
          <span className="fb-summary__label">{t("feedback.averageRating", "Average rating")}</span>
          <span className="fb-summary__headline">
            <Score value={summary.overall} className="fb-summary__value" ofClassName="fb-summary__of" />
            <StarRating readOnly fractional showValue={false} size={17} name="fb-summary-overall" value={summary.overall} />
          </span>
          <span className="fb-summary__count">
            {scopeText && <span className="fb-summary__scope">{scopeText}</span>}
            {countText}
          </span>
        </div>
        <div className="fb-summary__split">
          <SummaryMetric label={t("feedback.foodQuality", "Food Quality")} value={summary.averageFood} name="fb-summary-food" />
          <SummaryMetric label={t("feedback.service", "Service")} value={summary.averageService} name="fb-summary-service" />
        </div>
      </section>

      {total === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <Star size={28} strokeWidth={1.7} />
          </span>
          <h3 className="ad-empty__title">{t("feedback.noFeedbackYet", "No feedback yet")}</h3>
          <p className="ad-empty__sub">
            {t("feedback.noFeedbackSub", "Ratings appear here once guests review a delivered order.")}
          </p>
        </div>
      ) : (
        <>
          <FeedbackToolbar
            criteria={criteria}
            setCriterion={setCriterion}
            rangeError={rangeError}
            canReset={!isDefaultCriteria(criteria)}
            onReset={() => setCriteria(DEFAULT_CRITERIA)}
          />
          {/* One polite announcement of the result count as filters change. */}
          <p className="sr-only" aria-live="polite">{countText}</p>

          {shown === 0 ? (
            <div className="ad-empty fb-nomatch">
              <span className="ad-empty__icon">
                <SearchX size={28} strokeWidth={1.7} />
              </span>
              <h3 className="ad-empty__title">{t("feedback.noMatches", "No matching feedback")}</h3>
              <p className="ad-empty__sub">
                {rangeError === "reversed"
                  ? t("feedback.rangeReversed", "The From date is after the Until date.")
                  : rangeError === "invalid"
                    ? t("feedback.rangeInvalid", "Enter a valid date.")
                    : t("feedback.noMatchesSub", "No review matches these filters. Try another period or rating, or reset the filters.")}
              </p>
              <Button variant="outline" icon={RotateCcw} onClick={() => setCriteria(DEFAULT_CRITERIA)} style={{ marginTop: 16 }}>
                {t("feedback.resetFilters", "Reset filters")}
              </Button>
            </div>
          ) : (
            <ul className="fb-grid anim-rise" style={{ animationDelay: "120ms" }}>
              {result.items.map((entry) => (
                <li key={entry.id || entry.orderId} className="fb-grid__cell">
                  <FeedbackCard entry={entry} onOpenOrder={openOrder} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      </div>

      <FeedbackOrderDialog
        open={openOrderId !== null}
        orderId={openOrderId}
        restaurantSlug={restaurant.slug}
        session={session}
        onClose={closeOrder}
        language={language}
      />
    </AdminLayout>
  );
}

/* Which reviews the summary describes, named beside the count, so a filtered
   average is never read as the all-time one. Empty for "All time". */
function scopeLabel(criteria, window, t, language) {
  const day = (d) => formatDateTime(d, language, { day: "numeric", month: "short", year: "numeric" });
  switch (criteria.period) {
    case "today": return t("feedback.periodToday", "Today");
    case "7d": return t("feedback.period7", "Last 7 days");
    case "30d": return t("feedback.period30", "Last 30 days");
    case "custom": {
      if (window.error) return t("feedback.periodCustom", "Custom range");
      const until = window.end ? new Date(window.end.getFullYear(), window.end.getMonth(), window.end.getDate() - 1) : null;
      if (window.start && until) return `${day(window.start)} – ${day(until)}`;
      if (window.start) return `${t("feedback.from", "From")} ${day(window.start)}`;
      if (until) return `${t("feedback.until", "Until")} ${day(until)}`;
      return t("feedback.periodCustom", "Custom range");
    }
    default: return "";
  }
}

/* "3.8/5" — or an em dash when there is nothing to average. Decorative for
   assistive tech: the StarRating beside it speaks the value once. */
function Score({ value, className, ofClassName }) {
  return (
    <span className={className} aria-hidden="true">
      {value === null ? "—" : value}
      {value !== null && <span className={ofClassName}>/5</span>}
    </span>
  );
}

function SummaryMetric({ label, value, name }) {
  return (
    <div className="fb-summary__metric">
      <span className="fb-summary__metric-label">{label}</span>
      <span className="fb-summary__metric-row">
        <Score value={value} className="fb-summary__metric-value" ofClassName="fb-summary__metric-of" />
        <StarRating readOnly fractional showValue={false} size={13} name={name} value={value} />
      </span>
    </div>
  );
}

/* ── Filters and sort ──────────────────────────────────────────────────── */
function FeedbackToolbar({ criteria, setCriterion, rangeError, canReset, onReset }) {
  const { t } = useLanguage();
  const uid = useId();
  const msgId = `${uid}-range`;
  const starsLabel = (n) => t(`feedback.stars${n}`, n === 1 ? "1 star" : `${n} stars`);
  const rangeMessage =
    rangeError === "reversed" ? t("feedback.rangeReversed", "The From date is after the Until date.")
      : rangeError === "invalid" ? t("feedback.rangeInvalid", "Enter a valid date.")
        : rangeError === "empty" ? t("feedback.rangeEmpty", "Choose a From or Until date to narrow the range.")
          : "";
  const badRange = rangeError === "reversed" || rangeError === "invalid";

  const select = (key, label, options) => (
    <label className="fb-filter">
      <span className="fb-filter__label">{label}</span>
      <select
        className="mm-select fb-filter__control"
        value={String(criteria[key])}
        onChange={(e) => setCriterion(key, e.target.value)}
      >
        {options.map(([value, text]) => (
          <option key={value} value={value}>{text}</option>
        ))}
      </select>
    </label>
  );
  const ratingOptions = [["all", t("feedback.ratingAll", "All")], ...RATING_VALUES.map((n) => [String(n), starsLabel(n)])];

  return (
    <div className="fb-tools anim-rise" style={{ animationDelay: "80ms" }}>
      <div className="fb-toolbar" role="group" aria-label={t("feedback.filtersLabel", "Filter reviews")}>
        {select("period", t("feedback.period", "Period"), [
          ["all", t("feedback.periodAll", "All time")],
          ["today", t("feedback.periodToday", "Today")],
          ["7d", t("feedback.period7", "Last 7 days")],
          ["30d", t("feedback.period30", "Last 30 days")],
          ["custom", t("feedback.periodCustom", "Custom range")],
        ])}
        {criteria.period === "custom" && (
          <>
            <label className="fb-filter fb-filter--date">
              <span className="fb-filter__label">{t("feedback.from", "From")}</span>
              <input
                type="date"
                className="mm-select fb-filter__control"
                value={criteria.from}
                max={criteria.until || undefined}
                aria-invalid={badRange || undefined}
                aria-describedby={rangeMessage ? msgId : undefined}
                onChange={(e) => setCriterion("from", e.target.value)}
              />
            </label>
            <label className="fb-filter fb-filter--date">
              <span className="fb-filter__label">{t("feedback.until", "Until")}</span>
              <input
                type="date"
                className="mm-select fb-filter__control"
                value={criteria.until}
                min={criteria.from || undefined}
                aria-invalid={badRange || undefined}
                aria-describedby={rangeMessage ? msgId : undefined}
                onChange={(e) => setCriterion("until", e.target.value)}
              />
            </label>
          </>
        )}
        {select("food", t("feedback.foodQuality", "Food Quality"), ratingOptions)}
        {select("service", t("feedback.service", "Service"), ratingOptions)}
        {select("comments", t("feedback.comments", "Comments"), [
          ["all", t("feedback.commentsAll", "All")],
          ["with", t("feedback.commentsWith", "With comment")],
        ])}
        {select("sort", t("feedback.sort", "Sort"), [
          ["newest", t("feedback.sortNewest", "Newest first")],
          ["lowest", t("feedback.sortLowest", "Lowest rating first")],
        ])}
        {canReset && (
          <button type="button" className="fb-reset" onClick={onReset}>
            <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
            {t("feedback.resetFilters", "Reset filters")}
          </button>
        )}
      </div>
      {rangeMessage && (
        <p id={msgId} className={`fb-tools__msg ${badRange ? "fb-tools__msg--error" : ""}`} role={badRange ? "alert" : undefined}>
          {rangeMessage}
        </p>
      )}
    </div>
  );
}

/* ── Dates ─────────────────────────────────────────────────────────────── */
/* The full local date and time on every card; the year only when it is not
   this year, which is when it starts to matter. */
function reviewDate(entry, language) {
  const ms = entryTime(entry);
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const opts = { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" };
  if (date.getFullYear() !== new Date().getFullYear()) opts.year = "numeric";
  return { iso: date.toISOString(), text: formatDateTime(date, language, opts) };
}

/* ── One review ────────────────────────────────────────────────────────── */
function FeedbackCard({ entry, onOpenOrder }) {
  const { t, language } = useLanguage();
  /* Trimmed once so a name of "" or "   " takes the no-name path. */
  const customerName = typeof entry.customerName === "string" ? entry.customerName.trim() : "";
  const hasTable = entry.tableNumber !== null && entry.tableNumber !== undefined && entry.tableNumber !== "";
  const comment = hasComment(entry) ? entry.comment.trim() : "";
  const date = reviewDate(entry, language);

  /* Phase 76 §35 / Phase 94 §8 — "Show more" appears ONLY when the comment
     is genuinely clamped, measured from the live element, and stays mounted
     while expanded so it is a toggle rather than a one-way door. A
     ResizeObserver re-measures on any reflow (resize, rotation, the grid
     changing column count, a language switch). */
  const commentRef = useRef(null);
  const [clamped, setClamped] = useState(false);
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    const el = commentRef.current;
    if (!el) return undefined;
    const measure = () => setClamped(el.scrollHeight > el.clientHeight + 1);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [comment, language]);

  const meta = [];
  if (hasTable) {
    meta.push(
      <span key="table">
        {t("customer.yourTable", "Table")} <bdi className="fb-review__num" dir="ltr">#{entry.tableNumber}</bdi>
      </span>
    );
  }
  if (customerName) meta.push(<bdi key="name" className="fb-review__name">{customerName}</bdi>);

  const orderId = typeof entry.orderId === "string" ? entry.orderId : "";

  return (
    <article className="fb-review">
      <header className="fb-review__head">
        {orderId ? (
          <button
            type="button"
            className="fb-review__order"
            onClick={(e) => onOpenOrder(orderId, e.currentTarget)}
            aria-label={t("feedback.viewOrderLabel", "Order {id}, view details").replace("{id}", orderId)}
            aria-haspopup="dialog"
          >
            <ReceiptText size={14} strokeWidth={2} aria-hidden="true" />
            <bdi dir="ltr">{orderId}</bdi>
          </button>
        ) : (
          <span />
        )}
        {date ? (
          <time className="fb-review__date" dateTime={date.iso}>{date.text}</time>
        ) : (
          <span className="fb-review__date">{t("feedback.dateUnavailable", "Date unavailable")}</span>
        )}
      </header>

      {/* Table and guest, told apart by weight and spacing rather than a
          middot, which was left dangling at the start of a line whenever a
          long name wrapped. */}
      {meta.length > 0 && (
        <p className="fb-review__meta">
          {meta.map((part, i) => (
            <span key={i} className="fb-review__meta-part">{part}</span>
          ))}
        </p>
      )}

      <dl className="fb-review__ratings">
        <div className="fb-review__rating">
          <dt>{t("feedback.foodQuality", "Food Quality")}</dt>
          <dd>
            <StarRating readOnly fractional size={14} name={`admin-food-${entry.id}`} value={ratingValue(entry.foodRating)} />
          </dd>
        </div>
        <div className="fb-review__rating">
          <dt>{t("feedback.service", "Service")}</dt>
          <dd>
            <StarRating readOnly fractional size={14} name={`admin-service-${entry.id}`} value={ratingValue(entry.serviceRating)} />
          </dd>
        </div>
      </dl>

      {comment && (
        <div className="fb-review__comment">
          {/* Rendered as text, never HTML; dir="auto" so an Arabic comment on
              an English page (or the reverse) reads in its own direction.
              No curly quotes: they do not mirror, so they came out backwards
              around an Arabic comment. The rule at the inline start marks
              the quotation instead. */}
          <p
            ref={commentRef}
            dir="auto"
            className={`fb-review__quote ${expanded ? "fb-review__quote--open" : ""}`}
          >
            {comment}
          </p>
          {(clamped || expanded) && (
            <button
              type="button"
              className="fb-review__more"
              aria-expanded={expanded}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? t("common.showLess", "Show less") : t("common.showMore", "Show more")}
            </button>
          )}
        </div>
      )}
    </article>
  );
}

/* ── The order a review is about (read-only) ───────────────────────────── */
function FeedbackOrderDialog({ open, orderId, restaurantSlug, session, onClose, language }) {
  const { t } = useLanguage();
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t("orders.orderDetails", "Order details")}
      className="fb-order-modal"
    >
      {open && (
        <FeedbackOrderBody
          orderId={orderId}
          restaurantSlug={restaurantSlug}
          session={session}
          language={language}
        />
      )}
    </Modal>
  );
}

function FeedbackOrderBody({ orderId, restaurantSlug, session, language }) {
  const { t } = useLanguage();
  const bodyRef = useRef(null);

  /* Focus starts on the dialog's own close button, so keyboard users land
     inside the dialog; the screen puts it back on the order control after. */
  useEffect(() => {
    const x = bodyRef.current?.closest(".modal")?.querySelector(".modal__x");
    x?.focus({ preventScroll: true });
  }, []);

  /* Authorised and scoped on EVERY render: the permission, then exactly one
     stored order with this id for THIS restaurant. Read through the existing
     order reader; nothing is written. */
  const lookup = can(session, PERMISSIONS.FEEDBACK_VIEW)
    ? findFeedbackOrder(getCustomerOrders(), restaurantSlug, orderId)
    : { status: "invalid" };
  const view = lookup.status === "found" ? toFeedbackOrderView(lookup.order) : null;

  if (!view) {
    return (
      <div ref={bodyRef} className="fb-order fb-order--missing">
        <span className="ad-empty__icon"><FileQuestion size={26} strokeWidth={1.7} /></span>
        <p className="fb-order__missing-title">{t("feedback.orderUnavailable", "Order details unavailable")}</p>
        <p className="fb-order__missing-sub">
          <bdi dir="ltr" className="fb-order__ref">{orderId}</bdi>
        </p>
        <p className="fb-order__missing-sub">
          {t("feedback.orderUnavailableSub", "This order's record isn't available for this restaurant. The review itself is unaffected.")}
        </p>
      </div>
    );
  }

  const placed = formatDateTime(view.createdAt, language, {
    year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const paymentText =
    view.paymentStatus === "paid" ? t("payment.paid", "Paid")
      : view.paymentStatus === "pending_at_table" ? t("payment.pendingAtTable", "Pending at table")
        : "";
  const facts = [
    [t("orders.orderNumber", "Order number"), <bdi dir="ltr" className="fb-order__ref">{view.orderId}</bdi>],
    placed && [t("feedback.orderPlacedAt", "Ordered"), placed],
    view.tableNumber !== null && [t("customer.yourTable", "Table"), <bdi dir="ltr">#{view.tableNumber}</bdi>],
    view.customerName && [t("feedback.guest", "Guest"), <bdi>{view.customerName}</bdi>],
    view.status && [
      t("feedback.orderStatus", "Order status"),
      <Badge tone={STATUS_TONE[view.status] || "neutral"}>
        {t(`status.${view.status}`, STATUS_FALLBACK[view.status] || view.status)}
      </Badge>,
    ],
    paymentText && [t("payment.paymentStatus", "Payment status"), paymentText],
    view.paymentMethod && (view.paymentMethod.id || view.paymentMethod.label) && [
      t("payment.paymentMethod", "Payment method"),
      resolveMethodLabel(t, view.paymentMethod),
    ],
  ].filter(Boolean);

  return (
    <div ref={bodyRef} className="fb-order">
      <dl className="fb-order__facts">
        {facts.map(([label, value]) => (
          <div key={label} className="fb-order__fact">
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>

      <section className="fb-order__block">
        <h4 className="fb-order__title">{t("admin.orderItems", "Order items")}</h4>
        {view.items.length === 0 ? (
          <p className="fb-order__empty">{t("feedback.noItemsRecorded", "No items were recorded on this order.")}</p>
        ) : (
          <ul className="fb-order__items">
            {view.items.map((line) => (
              <li key={line.key} className="fb-order__item">
                <div className="fb-order__item-head">
                  {line.quantity !== null && <span className="fb-order__qty">{line.quantity}×</span>}
                  <bdi className="fb-order__name">{line.name || "—"}</bdi>
                  {line.lineTotal !== null && <span className="fb-order__amount">{fmtPrice(line.lineTotal)}</span>}
                </div>
                {line.unitPrice !== null && line.quantity !== null && line.quantity > 1 && (
                  <p className="fb-order__unit">{fmtPrice(line.unitPrice)} {t("common.each", "each")}</p>
                )}
                {(line.removals.length > 0 || line.choices.length > 0 || line.addOns.length > 0 || line.notes) && (
                  <div className="fb-order__custom">
                    {line.removals.length > 0 && (
                      <p><span className="fb-order__custom-label">{t("customer.noPrefix", "No")}:</span> {line.removals.join(", ")}</p>
                    )}
                    {line.choices.map((c) => (
                      <p key={c.group || "_"}>
                        {c.group && <span className="fb-order__custom-label">{c.group}:</span>} {c.options.join(", ")}
                      </p>
                    ))}
                    {line.addOns.length > 0 && (
                      <p><span className="fb-order__custom-label">{t("common.extrasLabel", "Extras")}:</span> {line.addOns.join(", ")}</p>
                    )}
                    {line.notes && (
                      <p dir="auto"><span className="fb-order__custom-label">{t("common.noteLabel", "Note")}:</span> {line.notes}</p>
                    )}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {(view.subtotal !== null || view.serviceCharge !== null || view.total !== null) && (
        <section className="fb-order__block">
          <h4 className="fb-order__title">{t("admin.summary", "Summary")}</h4>
          <dl className="fb-order__totals">
            {view.subtotal !== null && (
              <div><dt>{t("common.subtotal", "Subtotal")}</dt><dd>{fmtPrice(view.subtotal)}</dd></div>
            )}
            {view.serviceCharge !== null && (
              <div>
                <dt>
                  {t("common.serviceCharge", "Service charge")}
                  {view.serviceChargePercent !== null && ` (${view.serviceChargePercent}%)`}
                </dt>
                <dd>{fmtPrice(view.serviceCharge)}</dd>
              </div>
            )}
            {view.total !== null && (
              <div className="fb-order__total"><dt>{t("common.total", "Total")}</dt><dd>{fmtPrice(view.total)}</dd></div>
            )}
          </dl>
        </section>
      )}
    </div>
  );
}
