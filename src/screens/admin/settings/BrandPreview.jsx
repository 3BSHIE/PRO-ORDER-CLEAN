import { Plus } from "lucide-react";
import Button from "../../../components/ui/Button.jsx";
import BrandMarkStatic from "../../../components/brand/BrandMarkStatic.jsx";
import CategoryTab from "../../../components/menu/CategoryTab.jsx";
import RestaurantIdentity from "../../customer/components/RestaurantIdentity.jsx";
import { LanguageOverrideContext, useLanguage, useLanguageOverride } from "../../../i18n/useLanguage.js";
import { buildCustomerThemeVars } from "../../../lib/theme.js";
import { fmtPrice } from "../../../lib/format.js";

/**
 * BrandPreview — Phase 130.1b.
 *
 * The Branding card's inline live preview: the identity itself, in a short
 * specimen that sits level with the controls beside it, instead of a long
 * slice of the guest menu that outgrew them. Everything is a real piece of
 * the guest UI, styled by the same token builder the menu uses
 * (buildCustomerThemeVars), so it answers every control at once:
 *
 *   · the PRO·ORDER mark and the restaurant's own logo and name;
 *   · a heading in the Heading Font and a line in the Body Font;
 *   · a selected category tile, a neutral badge (Secondary) and a price;
 *   · a primary and a secondary (outline) button;
 *   · the appearance, through the frame's own document.
 *
 * Inert: rendered in an inert PreviewFrame, every control is presentational.
 * The full menu and the staff screens are what Preview Experience is for.
 *
 * Phase 130.1c — shorter, so it sits level with the controls instead of
 * leaving blank space under them: the "Guest menu" strip and the identity
 * are ONE header row (restaurant logo/name, then the PRO·ORDER mark and a
 * small "Live preview" label at the end), with tighter spacing. No type or
 * control was shrunk to get there.
 */
export default function BrandPreview({ settings, restaurantName, language }) {
  const override = useLanguageOverride(language, () => {});
  return (
    <LanguageOverrideContext.Provider value={override}>
      <Specimen settings={settings} restaurantName={restaurantName} />
    </LanguageOverrideContext.Provider>
  );
}

function Specimen({ settings, restaurantName }) {
  const { t } = useLanguage();
  const noop = () => {};
  return (
    <div
      className="restaurant-theme restaurant-theme--customer customer-theme stp-brand"
      style={buildCustomerThemeVars(settings)}
    >
      <div className="stp-brand__head">
        <div className="stp-brand__id">
          <RestaurantIdentity name={restaurantName} logoUrl={settings.logoUrl} variant="hero" />
        </div>
        <div className="stp-brand__meta">
          <BrandMarkStatic size={20} />
          <span className="stp-brand__tag">{t("admin.livePreview", "Live preview")}</span>
        </div>
      </div>

      <div className="stp-brand__type">
        <h3 className="stp-brand__heading">{t("admin.brandSampleHeading", "Today's specials")}</h3>
        <p className="stp-brand__body">
          {t("admin.brandSampleBody", "Fresh ingredients, prepared to order.")}
        </p>
      </div>

      <div className="stp-brand__row">
        <div className="stp-brand__tab">
          <CategoryTab label={t("admin.brandSampleCategory", "Starters")} active selection="current" onClick={noop} />
        </div>
        <span className="badge badge--neutral stp-brand__badge">{t("admin.brandSampleBadge", "Popular")}</span>
        <span className="stp-brand__price">{fmtPrice(8.5)}</span>
      </div>

      <div className="stp-brand__actions">
        <Button variant="primary" size="sm" icon={Plus} onClick={noop}>
          {t("admin.brandSamplePrimary", "Add to order")}
        </Button>
        <Button variant="outline" size="sm" onClick={noop}>
          {t("admin.brandSampleSecondary", "View details")}
        </Button>
      </div>
    </div>
  );
}
