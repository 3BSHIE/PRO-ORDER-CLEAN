import { useCallback, useMemo, useState } from "react";
import { LifeBuoy, ShoppingBag } from "lucide-react";
import Topbar from "../../../components/layout/Topbar.jsx";
import Button from "../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../components/brand/BrandMarkStatic.jsx";
import LanguageSwitcher from "../../../components/i18n/LanguageSwitcher.jsx";
import MenuSearchField from "../../../components/menu/MenuSearchField.jsx";
import CategoryTab from "../../../components/menu/CategoryTab.jsx";
import RestaurantIdentity from "../../customer/components/RestaurantIdentity.jsx";
import TableBadge from "../../customer/components/TableBadge.jsx";
import MenuCover from "../../customer/components/MenuCover.jsx";
import CustomerFooter from "../../customer/components/CustomerFooter.jsx";
import RestaurantInfo from "../../customer/components/RestaurantInfo.jsx";
import { GroupedView, ItemGrid } from "../../customer/components/ProductCard.jsx";
import ZaatarEntry from "../../customer/ai/ZaatarEntry.jsx";
import { LanguageOverrideContext, useLanguage, useLanguageOverride } from "../../../i18n/useLanguage.js";
import { resolveEnabledLanguages } from "../../../i18n/language.js";
import { formatItemCount, formatResultCount } from "../../../i18n/counts.js";
import { getLocalizedText, localizedVariants } from "../../../lib/localizedContent.js";
import { buildCustomerThemeVars } from "../../../lib/theme.js";
import { peekMenu } from "../../../lib/menuData.js";
import { getCustomLabels } from "../../../lib/productLabels.js";
import { isCategoryVisibleNow } from "../../../lib/categoryVisibility.js";

/**
 * GuestMenuPreview — Phase 130.1.
 *
 * The guest menu as the restaurant's guests will see it with the CURRENT
 * DRAFT: identity, cover, colours, fonts and appearance, built from the same
 * token builder (buildCustomerThemeVars) and the same presentational
 * components the live menu uses — TopBar, the PRO·ORDER mark, MenuCover,
 * RestaurantIdentity, ZaatarEntry, TableBadge, MenuSearchField, CategoryTab
 * and the product cards.
 *
 * It is NOT the live route with a fake table. Nothing here reads or creates
 * a session, a table, a cart or an order, and nothing writes:
 *   · the menu comes from peekMenu (no first-use seeding) and getCustomLabels;
 *   · Call staff, My Orders, Ask Zaatar, Restaurant Info and product taps
 *     are inert (the workspace states this once; no ribbon repeats it);
 *   · the language switch moves only this preview's language;
 *   · the footer's contact channels are rendered without hrefs at source,
 *     and a capture guard swallows any link that might still appear — the
 *     guard checks the target against ITS OWN document's Element, because
 *     this tree is portalled into an iframe whose nodes are not instances of
 *     the Admin window's Element (Phase 130.1a cross-realm fix).
 *
 * Phase 130.1a — `density="inline"` is the Branding card's compact live
 * preview: the real header, cover, identity, categories and the first two
 * real product cards of the first category (or an honest empty state),
 * sized to its content so nothing is clipped and nothing scrolls.
 *
 * Rendered inside PreviewFrame, whose own document supplies a clean token
 * baseline, the appearance and the reading direction — so resetting the
 * draft to the default palette really shows the default, rather than the
 * saved colours of the Admin page around it.
 */
export default function GuestMenuPreview({
  settings,
  restaurantSlug,
  restaurantName,
  language,
  onLanguageChange,
  density = "full",
}) {
  const override = useLanguageOverride(language, onLanguageChange);
  return (
    <LanguageOverrideContext.Provider value={override}>
      <PreviewBody
        settings={settings}
        restaurantSlug={restaurantSlug}
        restaurantName={restaurantName}
        density={density}
      />
    </LanguageOverrideContext.Provider>
  );
}

function PreviewBody({ settings, restaurantSlug, restaurantName, density }) {
  const { t, language } = useLanguage();
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState(null);
  const [coverVisible, setCoverVisible] = useState(false);

  /* Read once per mount. The preview is opened on demand and closed again;
     it does not follow live menu edits made in another tab. */
  const [{ categories: allCategories, items: allItems }] = useState(() => peekMenu(restaurantSlug));
  const [customLabels] = useState(() => getCustomLabels(restaurantSlug));

  const categories = useMemo(() => {
    const visible = allCategories.filter((c) => isCategoryVisibleNow(c, { timeZone: settings.timeZone }));
    const at = visible.findIndex((c) => c.isSpecial);
    if (at <= 0) return visible;
    return [visible[at], ...visible.slice(0, at), ...visible.slice(at + 1)];
  }, [allCategories, settings.timeZone]);

  const items = useMemo(() => {
    const ids = new Set(categories.map((c) => c.id));
    const order = Object.fromEntries(categories.map((c, i) => [c.id, i]));
    let list = allItems.filter((i) => ids.has(i.categoryId));
    const q = query.trim().toLowerCase();
    if (q) {
      const matches = (v) => localizedVariants(v).some((text) => text.toLowerCase().includes(q));
      list = list.filter((i) => matches(i.name) || matches(i.description));
    }
    return list.sort((a, b) => (order[a.categoryId] - order[b.categoryId]) || ((a.sortOrder || 0) - (b.sortOrder || 0)));
  }, [allItems, categories, query]);

  const current = activeCategory ?? categories[0]?.id ?? null;
  const searching = query.trim() !== "";
  const enabled = resolveEnabledLanguages(settings.languagesEnabled);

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

  const inline = density === "inline";
  const firstCat = categories.find((c) => items.some((i) => i.categoryId === c.id)) || null;
  const inlineItems = firstCat ? items.filter((i) => i.categoryId === firstCat.id).slice(0, 2) : [];

  const jump = (catId, el) => {
    setActiveCategory(catId);
    const doc = el?.ownerDocument;
    const target = doc?.getElementById(`menu-cat-${catId}`);
    if (target && density === "full") target.scrollIntoView({ block: "start", behavior: "auto" });
  };

  return (
    <div
      className={`restaurant-theme restaurant-theme--customer customer-theme stp-guest stp-guest--${density}`}
      style={buildCustomerThemeVars(settings)}
      onClickCapture={swallow}
      onSubmitCapture={(e) => e.preventDefault()}
    >
      <div className="app">
        <Topbar
          left={
            <div className="menu-topbar-left">
              <button type="button" className="menu-home-btn" onClick={inert}
                aria-label={t("common.backToMenu", "Back to menu")}>
                <BrandMarkStatic size={22} />
              </button>
            </div>
          }
          right={
            <div className="menu-topbar-right">
              <button type="button" className="help-btn help-btn--compact" onClick={inert}
                aria-label={t("assist.needHelp", "Need Help?")}>
                <LifeBuoy size={14} strokeWidth={2.2} aria-hidden="true" />
                <span className="help-btn__label">{t("assist.needHelp", "Need Help?")}</span>
              </button>
              <Button variant="ghost" size="sm" icon={ShoppingBag} onClick={inert}
                aria-label={t("customer.myOrders", "My Orders")} style={{ fontSize: 13 }}>
                <span className="menu-orders-label">{t("customer.myOrders", "My Orders")}</span>
              </Button>
              <LanguageSwitcher variant="compact" enabled={enabled} />
            </div>
          }
        />
        <main className="container">
          <header className={`menu-header${coverVisible ? " menu-header--cover" : ""}`}>
            <MenuCover key={settings.coverImageUrl || "none"} value={settings.coverImageUrl} onVisibleChange={setCoverVisible} />
            <div className="menu-header__idrow">
              <RestaurantIdentity name={restaurantName} logoUrl={settings.logoUrl} variant="hero" />
              <div className="menu-header__ai">
                <ZaatarEntry variant="hero" onOpen={inert} />
              </div>
            </div>
            <div className="menu-header__context">
              <TableBadge variant="mini" number="12" />
              <div className="menu-header__lines">
                <p className="menu-header__meta">
                  {t("customer.greeting", "Hi,")} <i>{t("admin.previewGuestName", "Guest")}</i>
                </p>
                <p className="menu-header__prompt">
                  {t("customer.orderPrompt", "What would you like to order today?")}
                </p>
              </div>
            </div>
            <RestaurantInfo
              settings={settings}
              restaurantName={restaurantName}
              className="menu-header__info-btn"
              preview
            />
          </header>

          {!inline && <MenuSearchField
            value={query}
            onChange={setQuery}
            placeholder={t("customer.searchMenuPlaceholder", "Search menu…")}
            ariaLabel={t("customer.searchMenuPlaceholder", "Search menu…")}
            clearLabel={t("customer.clearSearch", "Clear search")}
          />}

          {!searching && categories.length > 0 && (
            <nav className="menu-cats" aria-label={t("customer.menuWord", "Menu")}>
              <div className="cat-tabs">
                {categories.map((cat) => (
                  <CategoryTab
                    key={cat.id}
                    label={getLocalizedText(cat.name, language)}
                    imageUrl={cat.imageUrl}
                    active={current === cat.id}
                    special={Boolean(cat.isSpecial)}
                    selection="current"
                    onClick={(e) => jump(cat.id, e.currentTarget)}
                  />
                ))}
              </div>
            </nav>
          )}

          {inline ? (
            <>
              <div className="menu-section-bar">
                <h2 className="menu-section-title">
                  {firstCat ? getLocalizedText(firstCat.name, language) : t("customer.menuWord", "Menu")}
                </h2>
                {firstCat && <span className="menu-section-count">{formatItemCount(t, items.filter((i) => i.categoryId === firstCat.id).length)}</span>}
              </div>
              {inlineItems.length === 0 ? (
                <p className="stp-guest__empty">{t("admin.previewNoProducts", "Your menu has no products yet. Products appear here as you add them.")}</p>
              ) : (
                <ItemGrid items={inlineItems} onOpen={inert} customLabels={customLabels} />
              )}
            </>
          ) : (
          <>
          <div className="menu-section-bar">
            <h2 className="menu-section-title">
              {searching ? formatResultCount(t, items.length, query.trim()) : t("customer.menuWord", "Menu")}
            </h2>
            {!searching && <span className="menu-section-count">{formatItemCount(t, items.length)}</span>}
          </div>

          {searching ? (
            items.length === 0 ? (
              <p className="stp-guest__empty">{t("customer.noItemsFound", "No items found")}</p>
            ) : (
              <ItemGrid items={items} onOpen={inert} customLabels={customLabels} />
            )
          ) : (
            <GroupedView items={items} categories={categories} onOpen={inert} customLabels={customLabels} />
          )}

          <CustomerFooter showContact inertLinks />
          </>
          )}
        </main>
      </div>
    </div>
  );
}
