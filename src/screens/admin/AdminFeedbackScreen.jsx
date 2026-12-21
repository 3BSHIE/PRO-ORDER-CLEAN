import { useMemo, useState, useEffect, useLayoutEffect, useRef, useId, useCallback, useDeferredValue } from "react";
import {
  MessageSquareHeart, Star, ReceiptText, RotateCcw, SearchX, FileQuestion,
  SlidersHorizontal, ChevronDown, ChevronRight, X,
} from "lucide-react";
import Button from "../../components/ui/Button.jsx";
import Badge  from "../../components/ui/Badge.jsx";
import Modal  from "../../components/ui/Modal.jsx";
import StarRating from "../../components/ui/StarRating.jsx";
import MenuSearchField from "../../components/menu/MenuSearchField.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { useFeedback } from "../../lib/useFeedback.js";
import {
  DEFAULT_CRITERIA,
  RATING_VALUES,
  activeFacetCount,
  applyFeedbackCriteria,
  entryTime,
  hasComment,
  isDefaultCriteria,
  isFiltering,
  periodWindow,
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
   AdminFeedbackScreen — Phase 29, redesigned in Phase 128, polished in 128.1

   Read-only review of customer feedback. There is no edit, reply, delete, or
   moderation path here by design — the screen surfaces what guests
   submitted, lets a manager search, narrow and order it, and shows the
   historical order a review is about. Nothing on this screen writes anything.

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
   route — every admin page since Phase 18 works this way. Search, filters
   and sort live in component state only: no URL, no storage, so a reload
   starts from the default view.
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

const PERIOD_FALLBACK = {
  all: "All time", today: "Today", yesterday: "Yesterday", "7d": "Last 7 days",
  "30d": "Last 30 days", month: "This month", custom: "Custom range",
};
const PERIOD_KEY = {
  all: "periodAll", today: "periodToday", yesterday: "periodYesterday", "7d": "period7",
  "30d": "period30", month: "periodMonth", custom: "periodCustom",
};
const SORT_FALLBACK = {
  newest: "Newest first", oldest: "Oldest first", highest: "Highest rated", lowest: "Lowest rated",
};
const SORT_KEY = { newest: "sortNewest", oldest: "sortOldest", highest: "sortHighest", lowest: "sortLowest" };

const periodText = (t, p) => t(`feedback.${PERIOD_KEY[p]}`, PERIOD_FALLBACK[p]);
const sortText = (t, s) => t(`feedback.${SORT_KEY[s]}`, SORT_FALLBACK[s]);
const starsText = (t, n) => t(`feedback.stars${n}`, Number(n) === 1 ? "1 star" : `${n} stars`);

export default function AdminFeedbackScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { t, language } = useLanguage();
  const { feedback } = useFeedback(restaurant.slug);
  const allowed = can(session, PERMISSIONS.FEEDBACK_VIEW);

  const [criteria, setCriteria] = useState(DEFAULT_CRITERIA);
  const setCriterion = useCallback((key, value) => setCriteria((c) => ({ ...c, [key]: value })), []);
  const resetAll = useCallback(() => setCriteria(DEFAULT_CRITERIA), []);

  /* "Today" and the rolling windows are calendar days, so the clock that
     defines them is re-read once a minute: a screen left open past midnight
     moves its windows with the date instead of keeping yesterday's. */
  const [clock, setClock] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setClock(Date.now()), 60000);
    return () => clearInterval(id);
  }, []);

  /* Every number on the page — the summary and the count — describes the
     whole matched set, never a visible batch. The filtering runs on a
     deferred copy of the criteria, so typing in the search field stays
     immediate even over a long history; the list follows a frame later. */
  const deferredCriteria = useDeferredValue(criteria);
  const result = useMemo(
    () => applyFeedbackCriteria(feedback, deferredCriteria, new Date(clock)),
    [feedback, deferredCriteria, clock]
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
  /* Sorting reorders; it never narrows. Only search and the filters turn the
     count into "x of y". */
  const filtering = isFiltering(deferredCriteria);
  const countText = filtering
    ? t("feedback.reviewCountFiltered", "{shown} of {total} reviews")
        .replace("{shown}", shown)
        .replace("{total}", total)
    : formatReviewCount(t, shown);
  const liveText = deferredCriteria.sort === DEFAULT_CRITERIA.sort
    ? countText
    : `${t("feedback.sortedBy", "Sorted: {sort}").replace("{sort}", sortText(t, deferredCriteria.sort))}. ${countText}`;
  const rangeError = deferredCriteria.period === "custom" ? result.window.error : null;
  const scopeText = scopeLabel(deferredCriteria, result.window, t, language);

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

      {/* The page is a size container: the top region, controls and card
          grid respond to the width this page actually has beside the
          sidebar, not to the viewport. */}
      <div className="fb-page">
        {/* ── Summary + controls: ONE region ─────────────────────────────
            On a wide page the summary sits at the start and the search,
            Period, Sort and Filters fill the space beside it, so the cards
            begin one band below the title instead of two. Narrower pages
            stack the same pieces. */}
        <div className={`fb-top anim-rise ${total === 0 ? "fb-top--empty" : ""}`}>
          <FeedbackSummary summary={summary} scopeText={scopeText} countText={countText} />
          {total > 0 && (
            <FeedbackControls
              criteria={criteria}
              setCriterion={setCriterion}
              setCriteria={setCriteria}
              rangeError={criteria.period === "custom" ? periodWindow(criteria, new Date(clock)).error : null}
              canReset={!isDefaultCriteria(criteria)}
              onReset={resetAll}
            />
          )}
        </div>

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
            {/* One polite announcement of the result as search, filters or
                sort change. */}
            <p className="sr-only" aria-live="polite">{liveText}</p>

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
                <Button variant="outline" icon={RotateCcw} onClick={resetAll} style={{ marginTop: 16 }}>
                  {t("feedback.resetFilters", "Reset filters")}
                </Button>
              </div>
            ) : (
              <ul className="fb-grid anim-rise" style={{ animationDelay: "100ms" }}>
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
    case "today": case "yesterday": case "7d": case "30d": case "month":
      return periodText(t, criteria.period);
    case "custom": {
      if (window.error) return periodText(t, "custom");
      const until = window.end ? new Date(window.end.getFullYear(), window.end.getMonth(), window.end.getDate() - 1) : null;
      if (window.start && until) return `${day(window.start)} – ${day(until)}`;
      if (window.start) return `${t("feedback.from", "From")} ${day(window.start)}`;
      if (until) return `${t("feedback.until", "Until")} ${day(until)}`;
      return periodText(t, "custom");
    }
    default: return "";
  }
}

/* ── Summary ───────────────────────────────────────────────────────────────
   Overall, then Food and Service as two aligned rows beside it. Each figure
   appears once with its /5; the stars beside it are drawn proportionally and
   carry the one spoken value. A dimension with no valid score shows an em
   dash, never 0/5. When a dimension's average rests on fewer scores than
   there are reviews (legacy records with a missing score), it says how many. */
function FeedbackSummary({ summary, scopeText, countText }) {
  const { t } = useLanguage();
  return (
    <section className="fb-summary" aria-label={t("feedback.averageRating", "Average rating")}>
      <div className="fb-summary__lead">
        <span className="fb-summary__label">{t("feedback.averageRating", "Average rating")}</span>
        <span className="fb-summary__headline">
          <Score value={summary.overall} className="fb-summary__value" ofClassName="fb-summary__of" />
          <StarRating readOnly fractional showValue={false} size={18} name="fb-summary-overall" value={summary.overall} />
        </span>
        <span className="fb-summary__count">
          {scopeText && <span className="fb-summary__scope">{scopeText}</span>}
          <span>{countText}</span>
        </span>
      </div>
      <dl className="fb-summary__split">
        <SummaryMetric label={t("feedback.foodQuality", "Food Quality")} value={summary.averageFood}
          rated={summary.foodRated} count={summary.count} name="fb-summary-food" />
        <SummaryMetric label={t("feedback.service", "Service")} value={summary.averageService}
          rated={summary.serviceRated} count={summary.count} name="fb-summary-service" />
      </dl>
    </section>
  );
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

function SummaryMetric({ label, value, rated, count, name }) {
  const { t } = useLanguage();
  return (
    <div className="fb-summary__metric">
      <dt className="fb-summary__metric-label">
        {label}
        {rated > 0 && rated < count && (
          <span className="fb-summary__rated">{t("feedback.ratedCount", "{n} rated").replace("{n}", rated)}</span>
        )}
      </dt>
      <dd className="fb-summary__metric-row">
        <Score value={value} className="fb-summary__metric-value" ofClassName="fb-summary__metric-of" />
        <StarRating readOnly fractional showValue={false} size={15} name={name} value={value} />
      </dd>
    </div>
  );
}

/* ── Search, Period, Sort, Filters ─────────────────────────────────────── */
function FeedbackControls({ criteria, setCriterion, setCriteria, rangeError, canReset, onReset }) {
  const { t } = useLanguage();
  const uid = useId();
  const msgId = `${uid}-range`;
  const rangeMessage =
    rangeError === "reversed" ? t("feedback.rangeReversed", "The From date is after the Until date.")
      : rangeError === "invalid" ? t("feedback.rangeInvalid", "Enter a valid date.")
        : rangeError === "empty" ? t("feedback.rangeEmpty", "Choose a From or Until date to narrow the range.")
          : "";
  const badRange = rangeError === "reversed" || rangeError === "invalid";

  const periods = ["all", "today", "yesterday", "7d", "30d", "month", "custom"];
  const sorts = ["newest", "oldest", "highest", "lowest"];

  /* The popover's three facets, shown once applied as removable chips so
     what is filtering the list is always visible without opening anything. */
  const applied = [];
  if (criteria.food !== "all") {
    applied.push({ key: "food", label: t("feedback.foodQuality", "Food Quality"), stars: criteria.food });
  }
  if (criteria.service !== "all") {
    applied.push({ key: "service", label: t("feedback.service", "Service"), stars: criteria.service });
  }
  if (criteria.comments !== "all") {
    applied.push({ key: "comments", label: t("feedback.commentsWith", "With comment") });
  }

  return (
    <div className="fb-controls">
      <div className="fb-controls__bar">
        <MenuSearchField
          className="fb-search"
          value={criteria.query}
          onChange={(v) => setCriterion("query", v)}
          placeholder={t("feedback.searchPlaceholder", "Search order, guest or comment")}
          ariaLabel={t("feedback.searchLabel", "Search feedback")}
          clearLabel={t("feedback.searchClear", "Clear search")}
        />
        <div className="fb-controls__row" role="group" aria-label={t("feedback.filtersLabel", "Filter reviews")}>
          <Pick
            label={t("feedback.period", "Period")}
            value={criteria.period}
            isSet={criteria.period !== DEFAULT_CRITERIA.period}
            onChange={(v) => setCriterion("period", v)}
            options={periods.map((p) => [p, periodText(t, p)])}
          />
          <Pick
            label={t("feedback.sort", "Sort")}
            value={criteria.sort}
            isSet={criteria.sort !== DEFAULT_CRITERIA.sort}
            onChange={(v) => setCriterion("sort", v)}
            options={sorts.map((s) => [s, sortText(t, s)])}
          />
          <FilterMenu criteria={criteria} setCriteria={setCriteria} />
          {canReset && (
            <button type="button" className="fb-reset" onClick={onReset}>
              <RotateCcw size={14} strokeWidth={2} aria-hidden="true" />
              {t("feedback.resetFilters", "Reset filters")}
            </button>
          )}
        </div>
      </div>

      {criteria.period === "custom" && (
        <div className="fb-dates">
          {["from", "until"].map((key) => (
            <label key={key} className="fb-date">
              <span className="fb-date__label">{t(`feedback.${key}`, key === "from" ? "From" : "Until")}</span>
              <input
                type="date"
                className="fb-date__input"
                value={criteria[key]}
                min={key === "until" ? criteria.from || undefined : undefined}
                max={key === "from" ? criteria.until || undefined : undefined}
                aria-invalid={badRange || undefined}
                aria-describedby={rangeMessage ? msgId : undefined}
                onChange={(e) => setCriterion(key, e.target.value)}
              />
            </label>
          ))}
          {rangeMessage && (
            <p id={msgId} className={`fb-dates__msg ${badRange ? "fb-dates__msg--error" : ""}`} role={badRange ? "alert" : undefined}>
              {rangeMessage}
            </p>
          )}
        </div>
      )}

      {applied.length > 0 && (
        <ul className="fb-applied" aria-label={t("feedback.appliedFilters", "Applied filters")}>
          {applied.map((f) => {
            const value = f.stars ? `${f.label}: ${t("feedback.exactly", "Exactly {stars}").replace("{stars}", starsText(t, f.stars))}` : f.label;
            return (
              <li key={f.key}>
                <button
                  type="button"
                  className="fb-chip"
                  onClick={() => setCriterion(f.key, "all")}
                  aria-label={t("feedback.removeFilter", "Remove filter: {name}").replace("{name}", value)}
                >
                  <span className="fb-chip__text">{f.label}</span>
                  {f.stars && (
                    <span className="fb-chip__stars">
                      <bdi dir="ltr">{f.stars}</bdi>
                      <Star size={11} strokeWidth={0} fill="currentColor" aria-hidden="true" />
                    </span>
                  )}
                  <X className="fb-chip__x" size={13} strokeWidth={2.4} aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/* A labelled pill over a native <select>: the label and current value are
   always on screen, the whole pill is the hit area, and the select itself —
   keyboard, screen reader and the phone's own picker — does the choosing. */
function Pick({ label, value, options, onChange, isSet }) {
  const current = options.find(([v]) => v === value)?.[1] ?? "";
  return (
    <label className={`fb-pick ${isSet ? "is-set" : ""}`}>
      <span className="fb-pick__label">{label}</span>
      <span className="fb-pick__value" aria-hidden="true">{current}</span>
      <ChevronDown className="fb-pick__chev" size={14} strokeWidth={2.2} aria-hidden="true" />
      <select className="fb-pick__select" value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map(([v, text]) => (
          <option key={v} value={v}>{text}</option>
        ))}
      </select>
    </label>
  );
}

/* ── Filters popover: Food, Service, Comments ──────────────────────────────
   A non-modal dialog anchored to its button. Escape or a press outside
   closes only the popover (Escape returns focus to the button); moving focus
   out of it closes it too. Placement is clamped to the viewport and mirrors
   in Arabic. Same dismissal contract as the Image URL popover. */
function FilterMenu({ criteria, setCriteria }) {
  const { t } = useLanguage();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const popRef = useRef(null);
  const uid = useId();
  const popId = `${uid}-pop`;
  const count = activeFacetCount(criteria);
  const setFacet = (key, value) => setCriteria((c) => ({ ...c, [key]: value }));

  const close = useCallback((giveBack) => {
    setOpen(false);
    if (giveBack) btnRef.current?.focus({ preventScroll: true });
  }, []);

  const place = useCallback(() => {
    const pop = popRef.current;
    const wrap = wrapRef.current;
    if (!pop || !wrap) return;
    pop.style.left = "0px";
    const w = wrap.getBoundingClientRect();
    const p = pop.getBoundingClientRect();
    const rtl = getComputedStyle(wrap).direction === "rtl";
    const gap = 8;
    const maxX = document.documentElement.clientWidth - gap;
    let x = rtl ? w.right - p.width : w.left;
    x = Math.max(gap, Math.min(x, maxX - p.width));
    pop.style.left = `${Math.round(x - w.left)}px`;
  }, []);

  useLayoutEffect(() => {
    if (open) place();
  });

  useEffect(() => {
    if (!open) return undefined;
    const first = popRef.current?.querySelector('[role="radio"][tabindex="0"]');
    first?.focus({ preventScroll: true });
    const inside = (node) => wrapRef.current?.contains(node);
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      close(true);
    };
    const onDown = (e) => {
      if (inside(e.target)) return;
      close(false);
    };
    const onFocus = (e) => { if (!inside(e.target)) close(false); };
    let frame = 0;
    const follow = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(place); };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("focusin", onFocus, true);
    window.addEventListener("resize", follow);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("focusin", onFocus, true);
      window.removeEventListener("resize", follow);
    };
  }, [open, close, place]);

  const foodId = `${uid}-food`;
  const serviceId = `${uid}-service`;
  const exact = (v) => (v === "all" ? "" : t("feedback.exactly", "Exactly {stars}").replace("{stars}", starsText(t, v)));

  return (
    <div className="fb-filters" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`fb-filters__btn ${count > 0 ? "is-set" : ""}`}
        aria-expanded={open}
        aria-controls={open ? popId : undefined}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
      >
        <SlidersHorizontal size={15} strokeWidth={2} aria-hidden="true" />
        <span>{t("feedback.filters", "Filters")}</span>
        {count > 0 && (
          <>
            <span className="fb-filters__count" aria-hidden="true">{count}</span>
            <span className="sr-only">{t("feedback.filtersActive", "{n} active").replace("{n}", count)}</span>
          </>
        )}
      </button>

      {open && (
        <div ref={popRef} id={popId} className="fb-pop" role="dialog" aria-label={t("feedback.filtersTitle", "Rating and comment filters")}>
          <div className="fb-pop__group">
            <span id={foodId} className="fb-pop__label">{t("feedback.foodQuality", "Food Quality")}</span>
            <StarChoice value={criteria.food} onChange={(v) => setFacet("food", v)} labelledBy={foodId} />
            {criteria.food !== "all" && <span className="fb-pop__hint" aria-hidden="true">{exact(criteria.food)}</span>}
          </div>
          <div className="fb-pop__group">
            <span id={serviceId} className="fb-pop__label">{t("feedback.service", "Service")}</span>
            <StarChoice value={criteria.service} onChange={(v) => setFacet("service", v)} labelledBy={serviceId} />
            {criteria.service !== "all" && <span className="fb-pop__hint" aria-hidden="true">{exact(criteria.service)}</span>}
          </div>
          <div className="fb-pop__group fb-pop__group--switch">
            <span className="fb-pop__label">{t("feedback.comments", "Comments")}</span>
            <button
              type="button"
              role="switch"
              aria-checked={criteria.comments === "with"}
              className="fb-switch"
              onClick={() => setFacet("comments", criteria.comments === "with" ? "all" : "with")}
            >
              <span className="fb-switch__text">{t("feedback.commentsOnly", "With comment only")}</span>
              <span className="fb-switch__track" aria-hidden="true"><span className="fb-switch__thumb" /></span>
            </button>
          </div>
          <div className="fb-pop__foot">
            {count > 0 && (
              <button
                type="button"
                className="fb-pop__clear"
                onClick={() => setCriteria((c) => ({ ...c, food: "all", service: "all", comments: "all" }))}
              >
                {t("feedback.filtersClear", "Clear")}
              </button>
            )}
            <button type="button" className="fb-pop__done" onClick={() => close(true)}>
              {t("feedback.filtersDone", "Done")}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

/* All, then exactly 1–5: a radio group of compact buttons with a roving tab
   stop. Arrow keys move AND select (the radio contract); Left/Right follow
   the visual order, so they mirror in Arabic; Home/End jump to the ends. */
function StarChoice({ value, onChange, labelledBy }) {
  const { t } = useLanguage();
  const opts = ["all", ...RATING_VALUES.map(String)];
  const refs = useRef([]);
  const current = Math.max(0, opts.indexOf(String(value)));
  const onKey = (e, i) => {
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let next;
    switch (e.key) {
      case "ArrowRight": next = i + (rtl ? -1 : 1); break;
      case "ArrowLeft": next = i + (rtl ? 1 : -1); break;
      case "ArrowDown": next = i + 1; break;
      case "ArrowUp": next = i - 1; break;
      case "Home": next = 0; break;
      case "End": next = opts.length - 1; break;
      default: return;
    }
    e.preventDefault();
    next = (next + opts.length) % opts.length;
    onChange(opts[next]);
    refs.current[next]?.focus();
  };
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} className="fb-stars">
      {opts.map((o, i) => {
        const checked = i === current;
        return (
          <button
            key={o}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className={`fb-stars__opt ${o === "all" ? "fb-stars__opt--all" : ""}`}
            aria-label={o === "all" ? t("feedback.ratingAll", "All") : starsText(t, o)}
            onClick={() => onChange(o)}
            onKeyDown={(e) => onKey(e, i)}
          >
            {o === "all" ? (
              t("feedback.ratingAll", "All")
            ) : (
              <>
                <span className="fb-stars__n">{o}</span>
                <Star size={12} strokeWidth={0} fill="currentColor" aria-hidden="true" />
              </>
            )}
          </button>
        );
      })}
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
  if (customerName) meta.push(<bdi key="name" className="fb-review__name" title={customerName}>{customerName}</bdi>);
  /* Phase 128.1 — the context line is always present, so the two rating
     rows start at the same height in every card of a row. A review with
     neither a table nor a name says so in words rather than leaving a gap. */
  if (meta.length === 0) meta.push(<span key="guest" className="fb-review__anon">{t("feedback.guest", "Guest")}</span>);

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
            <ChevronRight className="fb-review__go" size={14} strokeWidth={2.4} aria-hidden="true" />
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
      <p className="fb-review__meta">
        {meta.map((part, i) => (
          <span key={i} className="fb-review__meta-part">{part}</span>
        ))}
      </p>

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

  /* Phase 128.1 — view.createdAt is null unless the order carries a real
     timestamp (toFeedbackOrderView validates it), and then the "Ordered"
     row is left out. Formatting null would have printed the Unix epoch. */
  const placed = view.createdAt
    ? formatDateTime(view.createdAt, language, {
        year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
      })
    : "";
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
