import { useCallback, useMemo, useState } from "react";
import { LifeBuoy } from "lucide-react";
import CustomerFooter from "../../customer/components/CustomerFooter.jsx";
import { GroupedView, ItemGrid } from "../../customer/components/ProductCard.jsx";
import {
  useMenuChrome, visibleMenuCategories, filterMenuItems,
  MenuTopbar, MenuIdBar, MenuHeader, MenuSearchBlock, MenuCategoryNav,
  MenuSectionBar, MenuUnavailable, SearchEmpty,
} from "../../customer/components/MenuChrome.jsx";
import { LanguageOverrideContext, useLanguage, useLanguageOverride } from "../../../i18n/useLanguage.js";
import { resolveEnabledLanguages } from "../../../i18n/language.js";
import { formatItemCount, formatResultCount } from "../../../i18n/counts.js";
import { buildCustomerThemeVars } from "../../../lib/theme.js";
import { peekMenu } from "../../../lib/menuData.js";
import { getCustomLabels } from "../../../lib/productLabels.js";
import { resolveZaatarEnabled } from "../../../lib/zaatarAvailability.js";

/**
 * GuestMenuPreview — Phase 130.1, rebuilt in 130.1c.
 *
 * The guest menu as the restaurant's guests will see it with the CURRENT
 * DRAFT, rendered by the live menu's OWN chrome (customer/components/
 * MenuChrome.jsx): the same topbar, compact identity bar, expanded header,
 * search + collapse sentinel, sticky category strip and section bar, driven
 * by the same useMenuChrome — measured sticky offsets, the compact threshold,
 * the active-category observer, the category jump and the home shortcut —
 * running against THIS frame's document and window (realm-aware), not the
 * Admin page around it. There is no second copy of the sticky markup here.
 * Colours, fonts and appearance come from buildCustomerThemeVars, the live
 * token builder; categories and search use the live rules
 * (visibleMenuCategories, filterMenuItems): one query drives both search
 * fields, exactly as on the menu.
 *
 * It is NOT the live route with a fake table. Nothing here reads or creates
 * a session, a table, a cart or an order, and nothing writes:
 *   · the menu comes from peekMenu (no first-use seeding) and getCustomLabels;
 *   · Call staff, My Orders, Ask Zaatar, Restaurant Info and product taps
 *     are inert (the workspace states this once; no ribbon repeats it), and
 *     no live hook is mounted — the Call Staff control is an inert twin of
 *     AssistanceButton's compact markup, without its sheet or staff calls;
 *   · the language switch moves only this preview's language, and it renders
 *     only when the draft enables both languages (the live rule);
 *   · the footer's contact channels are rendered without hrefs at source,
 *     and a capture guard swallows any link that might still appear — the
 *     guard checks the target against ITS OWN document's Element, because
 *     this tree is portalled into an iframe whose nodes are not instances of
 *     the Admin window's Element (Phase 130.1a cross-realm fix).
 *
 * Rendered inside PreviewFrame, whose own document supplies a clean token
 * baseline, the appearance and the reading direction.
 */
export default function GuestMenuPreview({
  settings,
  restaurantSlug,
  restaurantName,
  language,
  onLanguageChange,
}) {
  const override = useLanguageOverride(language, onLanguageChange);
  return (
    <LanguageOverrideContext.Provider value={override}>
      <PreviewBody
        settings={settings}
        restaurantSlug={restaurantSlug}
        restaurantName={restaurantName}
      />
    </LanguageOverrideContext.Provider>
  );
}

function PreviewBody({ settings, restaurantSlug, restaurantName }) {
  const { t } = useLanguage();
  const [query, setQuery] = useState("");
  const [coverVisible, setCoverVisible] = useState(false);

  /* Read once per mount. The preview is opened on demand and closed again;
     it does not follow live menu edits made in another tab. */
  const [{ categories: allCategories, items: allItems }] = useState(() => peekMenu(restaurantSlug));
  const [customLabels] = useState(() => getCustomLabels(restaurantSlug));

  const categories = useMemo(
    () => visibleMenuCategories(allCategories, settings.timeZone),
    [allCategories, settings.timeZone]
  );
  const items = useMemo(
    () => filterMenuItems(allItems, categories, query),
    [allItems, categories, query]
  );
  const searching = query.trim() !== "";
  const hasAnyItem = useMemo(() => {
    const ids = new Set(categories.map((c) => c.id));
    return allItems.some((i) => ids.has(i.categoryId));
  }, [allItems, categories]);

  const chrome = useMenuChrome({ categories, isSearching: searching, contentKey: items.length });
  const enabled = resolveEnabledLanguages(settings.languagesEnabled);
  /* Phase 130.2 — the DRAFT's Zaatar availability, through the same resolver
     and the same MenuChrome conditional as the live menu. Nothing opens:
     the entries stay inert and no chat hook is mounted here. */
  const zaatarOn = resolveZaatarEnabled(settings.zaatarEnabled);

  /* Real actions are off in the preview: every guest action lands here. */
  const inert = useCallback(() => {}, []);

  /* The frame must never navigate or submit. e.target belongs to the
     iframe's realm, so it is tested against that realm's Element. */
  const swallow = (e) => {
    const el = e.target;
    const RealmElement = el?.ownerDocument?.defaultView?.Element;
    const a = RealmElement && el instanceof RealmElement ? el.closest("a[href]") : null;
    if (a) e.preventDefault();
  };

  const needHelp = t("assist.needHelp", "Need Help?");

  return (
    <div
      className="restaurant-theme restaurant-theme--customer customer-theme stp-guest stp-guest--full"
      style={buildCustomerThemeVars(settings)}
      onClickCapture={swallow}
      onSubmitCapture={(e) => e.preventDefault()}
    >
      <div className="app">
        <MenuTopbar
          onHome={chrome.scrollHome}
          assistance={
            <button type="button" className="help-btn help-btn--compact" onClick={inert} aria-label={needHelp}>
              <LifeBuoy size={14} strokeWidth={2.2} aria-hidden="true" />
              <span className="help-btn__label">{needHelp}</span>
            </button>
          }
          onOrders={inert}
          enabledLanguages={enabled}
        />
        <MenuIdBar
          chrome={chrome}
          logoUrl={settings.logoUrl}
          restaurantName={restaurantName}
          query={query}
          onQueryChange={setQuery}
          onAiOpen={inert}
          zaatarEnabled={zaatarOn}
        />
        <main className={`container ${chrome.headerCompact ? "menu-shell--compact" : ""}`}>
          <MenuHeader
            settings={settings}
            restaurantName={restaurantName}
            coverKey={settings.coverImageUrl || "none"}
            coverVisible={coverVisible}
            onCoverVisibleChange={setCoverVisible}
            onAiOpen={inert}
            zaatarEnabled={zaatarOn}
            tableNumber="12"
            guestName={t("admin.previewGuestName", "Guest")}
            infoPreview
          />

          {!hasAnyItem ? (
            <MenuUnavailable />
          ) : (
            <>
              <MenuSearchBlock chrome={chrome} query={query} onQueryChange={setQuery} />
              {!searching && categories.length > 0 && (
                <MenuCategoryNav chrome={chrome} categories={categories} />
              )}
              <MenuSectionBar
                title={searching ? formatResultCount(t, items.length, query.trim()) : t("customer.menuWord", "Menu")}
                count={searching ? null : formatItemCount(t, items.length)}
              />
              {!searching ? (
                <GroupedView items={items} categories={categories} onOpen={inert} customLabels={customLabels} />
              ) : items.length === 0 ? (
                <SearchEmpty query={query} />
              ) : (
                <ItemGrid items={items} onOpen={inert} customLabels={customLabels} />
              )}
            </>
          )}

          <CustomerFooter showContact inertLinks />
        </main>
      </div>
    </div>
  );
}
