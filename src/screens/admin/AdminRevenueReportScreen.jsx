import { useMemo, useRef, useState } from "react";
import { ArrowLeft, Printer, FileDown, Share2, Check, Loader2, AlertTriangle } from "lucide-react";
import AdminLayout from "./AdminLayout.jsx";
import RevenueReportPage from "./RevenueReportPage.jsx";
import { useLanguage } from "../../i18n/useLanguage.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { buildRevenueReport, reportShareText } from "../../lib/revenueReport.js";
import { formatPeriodLabel } from "../../lib/revenuePeriods.js";
import { fmtPrice, SUPPORTED_CURRENCY } from "../../lib/format.js";
import { downloadReportPdf, buildReportFilename } from "../../lib/reportPdf.js";
import { translate } from "../../i18n/translate.js";
import { reportAccentColor } from "../../lib/reportBrand.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";
import { useRestaurantLogoSrc } from "../../lib/restaurantLogoAssets.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminRevenueReportScreen — Phase 111.1

   A page, not a modal (§8.5). It reaches the same admin shell every other
   operator screen uses and sits behind the same permission as Overview,
   because it shows Overview's figures and nothing more.

   ── THE SNAPSHOT IS THE WHOLE POINT ─────────────────────────────────────
   `report` arrives already frozen: the period, the filtered order list and
   the generation instant were all captured when View Report was pressed.
   Nothing on this screen re-filters or re-reads the store, so the poll
   running behind it cannot move a figure while someone is reading, printing
   or checking the Arabic page against the English one.

   Returning to the dashboard and pressing View Report again produces a new
   snapshot with a new timestamp, which is the only way to refresh it. There
   is no stored report history in this phase.

   ── WHY BOTH LANGUAGES, ALWAYS ──────────────────────────────────────────
   The document is bilingual by requirement, not by preference: page one
   English, page two Arabic, whichever language the operator is using. Only
   the toolbar above follows the interface.
   ═══════════════════════════════════════════════════════════════════════ */

export default function AdminRevenueReportScreen({
  restaurant, session, onSignOut, onNavigate, report,
}) {
  const { t, language } = useLanguage();
  const { settings } = useSettingsData(restaurant.slug);
  const [shareState, setShareState] = useState("idle");
  /* "idle" | "working" | "error". The ref is how the exporter reaches the
     very elements on screen rather than re-rendering a second copy of the
     report — same DOM, same snapshot, same Arabic. */
  const [pdfState, setPdfState] = useState("idle");
  const docRef = useRef(null);

  /* Built once per snapshot. `report` is a new object only when the reader
     opens the screen again, so this memo is what makes the page stable. */
  const model = useMemo(
    () => (report ? buildRevenueReport(report) : null),
    [report]
  );

  const restaurantName = restaurantDisplayName(settings, restaurant.name);

  /* Phase 111.4 — the restaurant's configured primary, moved only as far as
     it must be to stay readable on white paper. Resolved here, once, and
     handed to both pages as a value: the report is printed, so it cannot
     inherit a theme variable that only exists on a lit screen. */
  const accent = useMemo(
    () => reportAccentColor(settings.primaryColor),
    [settings.primaryColor]
  );

  /* Phase 112.2 — an uploaded logo is an asset reference, and html2canvas
     cannot fetch one. Resolved here, once, so both pages and the PDF carry
     the same image; a typed http(s) URL passes through exactly as before. */
  const logoSrc = useRestaurantLogoSrc(settings.logoUrl);

  /* Frozen into the snapshot when View Report was pressed, so a report built
     from the fixture stays marked as one for as long as it is open — and the
     marker is inside the document, which is what prints and what the PDF
     rasterises. Can only ever be true in a development build. */
  const qaPreview = import.meta.env.DEV && report?.qaPreview === true;

  /* A snapshot is required: reaching this screen without one means the page
     was restored or linked to directly, and an empty report would be worse
     than an honest way back. */
  if (!model) {
    return (
      <AdminLayout
        restaurant={restaurant}
        session={session}
        onSignOut={onSignOut}
        activeKey="overview"
        onNavigate={onNavigate}
      >
        <div className="rep-shell">
          <p className="rep-missing">
            {t("admin.reportUnavailable", "Open this report from Revenue Analytics to choose a period.")}
          </p>
          <button type="button" className="rep-action" onClick={() => onNavigate("overview")}>
            <ArrowLeft size={14} strokeWidth={2.2} aria-hidden="true" />
            {t("admin.backToOverview", "Back to Overview")}
          </button>
        </div>
      </AdminLayout>
    );
  }

  /* Print is untouched by Phase 111.2: the browser's own dialog, producing
     the two-page output that was reviewed and accepted. */
  const handlePrint = () => window.print();

  /* Save as PDF no longer borrows that dialog. It paints the two pages that
     are on screen and hands the reader a file.

     Guarded on `working` rather than disabled-only, so a double click or an
     impatient second press cannot start a second render and download the
     report twice. Nothing about the page moves while it runs — no overlay,
     no scroll jump — because the export reads the DOM it is already
     sitting in. */
  const handleSavePdf = async () => {
    if (pdfState === "working") return;
    const pages = docRef.current
      ? [...docRef.current.querySelectorAll(".rep-page")]
      : [];
    if (pages.length === 0) { setPdfState("error"); return; }

    setPdfState("working");
    try {
      await downloadReportPdf(pages, buildReportFilename(restaurantName, model.range));
      setPdfState("idle");
    } catch {
      /* No silent fall back to the print dialog, and no claim that a file
         arrived: the message stays until the reader tries again. */
      setPdfState("error");
    }
  };

  const handleShare = async () => {
    const strings = {
      title: translate(language, "admin.revenueReport", "Revenue Report"),
      period: translate(language, "admin.reportPeriod", "Period"),
      total: translate(language, "admin.totalRevenue", "Total Revenue"),
      collected: translate(language, "admin.collected", "Collected"),
      pending: translate(language, "payment.pendingAtTable", "Pending at table"),
      orders: translate(language, "admin.countedOrders", "Counted orders"),
      paid: translate(language, "admin.paidOrdersCount", "Paid orders"),
      aov: translate(language, "admin.averageOrderValue", "Average order value"),
    };
    const text = reportShareText(model, {
      restaurantName,
      periodLabel: formatPeriodLabel(model.range, language),
      money: fmtPrice,
      strings,
    });

    try {
      if (navigator.share) {
        await navigator.share({ title: `${restaurantName} — ${strings.title}`, text });
        setShareState("idle");
        return;
      }
      await navigator.clipboard.writeText(text);
      setShareState("copied");
      setTimeout(() => setShareState("idle"), 2200);
    } catch {
      /* A cancelled share and a blocked clipboard both land here; neither is
         an error worth interrupting the reader for. */
      setShareState("idle");
    }
  };

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="overview"
      onNavigate={onNavigate}
    >
      <div className="rep-shell">
        {/* Screen only — the print stylesheet removes this along with the
            rest of the admin chrome. */}
        <div className="rep-toolbar">
          <button type="button" className="rep-action" onClick={() => onNavigate("overview")}>
            <ArrowLeft size={14} strokeWidth={2.2} aria-hidden="true" />
            {t("admin.backToOverview", "Back to Overview")}
          </button>

          <div className="rep-toolbar__right">
            <button type="button" className="rep-action" onClick={handlePrint}>
              <Printer size={14} strokeWidth={2.2} aria-hidden="true" />
              {t("admin.printReport", "Print")}
            </button>
            <button
              type="button"
              className="rep-action"
              onClick={handleSavePdf}
              disabled={pdfState === "working"}
              aria-busy={pdfState === "working"}
            >
              {pdfState === "working"
                ? <Loader2 className="rep-action__spin" size={14} strokeWidth={2.2} aria-hidden="true" />
                : <FileDown size={14} strokeWidth={2.2} aria-hidden="true" />}
              {pdfState === "working"
                ? t("admin.savingPdf", "Preparing PDF…")
                : t("admin.savePdf", "Save as PDF")}
            </button>
            <button type="button" className="rep-action" onClick={handleShare}>
              {shareState === "copied"
                ? <Check size={14} strokeWidth={2.4} aria-hidden="true" />
                : <Share2 size={14} strokeWidth={2.2} aria-hidden="true" />}
              {shareState === "copied"
                ? t("admin.shareCopied", "Summary copied")
                : t("admin.shareReport", "Share")}
            </button>
          </div>
        </div>

        <p className="rep-hint">
          {t("admin.reportBilingualHint", "This report prints as two A4 pages: English, then Arabic.")}
        </p>

        {pdfState === "error" && (
          <p className="rep-error" role="alert">
            <AlertTriangle size={14} strokeWidth={2.2} aria-hidden="true" />
            {t("admin.savePdfFailed", "The PDF could not be created. Please try again.")}
          </p>
        )}

        <div className="rep-doc" ref={docRef}>
          <RevenueReportPage
            language="en"
            model={model}
            restaurantName={restaurantName}
            logoUrl={logoSrc}
            currency={SUPPORTED_CURRENCY}
            qaPreview={qaPreview}
            accent={accent}
          />
          <RevenueReportPage
            language="ar"
            model={model}
            restaurantName={restaurantName}
            logoUrl={logoSrc}
            currency={SUPPORTED_CURRENCY}
            qaPreview={qaPreview}
            accent={accent}
          />
        </div>
      </div>
    </AdminLayout>
  );
}
