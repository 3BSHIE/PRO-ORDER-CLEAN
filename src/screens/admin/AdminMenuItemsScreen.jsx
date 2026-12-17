import { useState, useMemo, useRef, useEffect, useLayoutEffect, useCallback, useId } from "react";
import { createPortal } from "react-dom";
import { Pencil, Trash2, Plus, X, Search, UtensilsCrossed, ChevronUp, ChevronDown, ChevronLeft, ChevronRight, Tag, Check } from "lucide-react";
import Card    from "../../components/ui/Card.jsx";
import Button  from "../../components/ui/Button.jsx";
import Badge   from "../../components/ui/Badge.jsx";
import Input   from "../../components/ui/Input.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { useMenuData } from "../../lib/useMenuData.js";
/* Phase 103.0 §25 — the project's existing URL guard, already used by
   RestaurantIdentity and CustomerLoadingScreen. Reused, not reimplemented. */
import { isSafeImageSrc } from "../../lib/safeImage.js";
import ImageAssetField from "../../components/admin/ImageAssetField.jsx";
import {
  IMAGE_ERROR,
  deleteImageAsset,
  useImageAssetSrc,
} from "../../lib/imageAssets.js";
import { productMonogram } from "../customer/CustomerMenuScreen.jsx";
import MenuSearchField from "../../components/menu/MenuSearchField.jsx";
import CategoryTab from "../../components/menu/CategoryTab.jsx";
import { PromoBadge, AttributeRow } from "../../components/ProductLabels.jsx";
import {
  PROMO_BADGES,
  PRODUCT_ATTRIBUTES,
  LEGACY_FEATURED,
  LABEL_KIND,
  resolvePromoBadge,
  resolveAttributes,
  initialPromoBadge,
  createCustomLabel,
  updateCustomLabel,
  deleteCustomLabel,
  countProductsUsingLabel,
  labelText,
} from "../../lib/productLabels.js";
import {
  createMenuItem,
  updateMenuItem,
  deleteMenuItem,
  setMenuItemAvailable,
  genChoiceGroupId,
  genChoiceOptionId,
  genAddOnId,
} from "../../lib/menuData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import LocalizedField, { findLocalizedInput } from "../../components/ui/LocalizedField.jsx";
import AutoGrowTextarea from "../../components/ui/AutoGrowTextarea.jsx";
import {
  ZAATAR_KNOWLEDGE_FIELD,
  ZAATAR_KNOWLEDGE_MAX_LENGTH,
  getZaatarKnowledge,
  normalizeZaatarKnowledge,
} from "../../lib/zaatarKnowledge.js";
/* Phase 126.1d — the picture beside the Zaatar knowledge label. Read through
   the character registry, which is the approved way to reach the mascot's
   artwork (the package's private asset modules are not imported). */
import { getCharacter } from "../customer/ai/characters.js";
import {
  getLocalizedText,
  localizedVariants,
  hasLocalizedText,
  trimLocalizedText,
  BASE_CONTENT_LANGUAGE,
} from "../../lib/localizedContent.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
/* Phase 66 — the price rules moved to src/lib/menuPricing.js so the storage
   boundary can enforce the identical rules. Behaviour here is unchanged. */
import { parseProductPrice, parseChoiceOptionPrice, parseAddOnPrice } from "../../lib/menuPricing.js";
import {
  validateGroupConfig,
  parseSelectionBound,
  buildCustomizationSections,
  describeGroupRule,
  /* Phase 114.0 — conditional visibility. The editor judges and offers; the
     RULES live in the shared module, so what Admin refuses to save and what
     the guest sheet, the cart and the order gate refuse to honour are the
     same definition rather than two that have to be kept in step. */
  getEligibleParentGroups,
  getDependentGroups,
  normalizeVisibilityCondition,
  CONDITION_ISSUE,
} from "../../lib/choiceRules.js";
import { registerNavigationGuard } from "../../lib/navigationGuard.js";
import { fmtPrice, SUPPORTED_CURRENCY } from "../../lib/format.js";
import { translations } from "../../i18n/translations.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminMenuItemsScreen — Phase 21

   Full product CRUD for Admin/Cashier: view, add, edit, delete every field
   the customer Item Details Modal reads — name, description, price,
   category, image URL, sort order, availability, featured, popular — plus
   the full customization configuration: removable ingredients, choice
   groups (name/required/max-selections/options with per-option price), and
   paid add-ons.

   All writes go through src/lib/menuData.js (localStorage + a
   "pro-order-menu-change" event), so the customer Menu screen and Item
   Details Modal reflect edits immediately — no reload needed. Deleting or
   editing an item never touches historical orders, which store their own
   frozen snapshot of name/price/customizations at purchase time.
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * Phase 47 — strict price parsing for the product editor.
 *
 * The form previously did `parseFloat(price) || 0`, which is permissive in
 * three separate ways, each of which published a bad product silently:
 *   ""      → 0        an empty field became a free item
 *   "abc"   → 0        so did anything unparseable
 *   "12.5o" → 12.5     parseFloat stops at the first bad character, so a
 *                      typo saved a *different* price than was typed
 *   "-5"    → -5       negatives passed straight through and subtract from
 *                      the cart total
 *
 * A regex is used rather than Number()/parseFloat because the requirement is
 * about the *string the manager typed*, not about what JavaScript is willing
 * to coerce. Number(" 12 ") is 12 and Number("1e3") is 1000; neither is a
 * price a person meant to enter. Only plain decimal notation is accepted, so
 * partial parsing cannot happen at all — a malformed string has no valid
 * prefix to salvage.
 *
 * Note the input is type="number", so most junk never reaches state (the DOM
 * reports "" for unparseable content). This does not rely on that: the same
 * value can arrive by paste, autofill, or a future change of input type, and
 * the rule should hold wherever it comes from.
 *
 * @param {unknown} raw — the field's current string value
 * @returns {number|null} a finite Number > 0, or null if the input is invalid
 */
/* Stable id so a failed validation can focus the field it belongs to. Only
   one product editor is ever mounted at a time, so a constant is safe. */
const PRICE_FIELD_ID = "mm-product-price";
/* Phase 126.1d */
const ZAATAR_FIELD_ID = "mm-product-zaatar";
const PRICE_UNIT_ID = "mm-product-price-unit";

/* Phase 126.1h — a bilingual pair's placeholders, each in the language its
   own box is typed in, whatever the interface language: "Option name" in
   the English box and "اسم الخيار" in the Arabic one. Read straight from the
   two tables because t() only answers in the interface language. */
function contentPlaceholders(key, fallbackEn) {
  const pick = (lang) =>
    key.split(".").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), translations[lang]);
  const en = pick("en");
  const ar = pick("ar");
  return { en: typeof en === "string" ? en : fallbackEn, ar: typeof ar === "string" ? ar : "" };
}

/* Focus the control a failed save is complaining about.
 *
 * Most of the ids below belong to a single input, so the plain lookup finds
 * them. A group NAME does not: it is a LocalizedField, which renders one box
 * per content language and suffixes the caller's id with the language code,
 * so `mm-group-name-<id>` matches nothing and a bare getElementById().focus()
 * is a silent no-op — the save is blocked, focus stays on Save, and the
 * manager is left looking at a form whose error may be far off-screen.
 * Asking LocalizedField which box exists is what keeps the two in step. */
function focusEditorField(fieldId) {
  const el = document.getElementById(fieldId) || findLocalizedInput(fieldId);
  el?.focus();
  return Boolean(el);
}

/* Phase 48 — per-group field ids, same purpose as PRICE_FIELD_ID above. */
const groupNameFieldId = (groupId) => `mm-group-name-${groupId}`;
const groupMaxFieldId  = (groupId) => `mm-group-max-${groupId}`;
const groupMinFieldId  = (groupId) => `mm-group-min-${groupId}`;
/* Phase 114.0 — the focus target when a save fails on a broken condition. */
const groupVisFieldId  = (groupId) => `mm-group-vis-${groupId}`;

/* ── Phase 115.0 — product image limits ──────────────────────────────────
   Deliberately different from the logo's 512px / 6 MB. A logo is a mark that
   is never painted large; a product photograph is the hero of the Item
   Details sheet and fills a card on a high-density phone, so 1024px on the
   longest edge is the point where keeping more pixels stops being visible.
   8 MB of source allows a photo straight off a phone camera, which is where
   these images actually come from, while still refusing a file that is
   plainly not a menu picture. */
const MAX_PRODUCT_IMAGE_EDGE = 1024;
const MAX_PRODUCT_IMAGE_BYTES = 8 * 1024 * 1024;

/* One sentence per failure, each naming what the manager can do about it.
   Keyed by the code processImageFile throws, with STORAGE as the fallback
   for anything unexpected — the honest reading of an error we did not
   anticipate is "it did not get stored". */
const IMAGE_ERROR_COPY = {
  [IMAGE_ERROR.TYPE]: ["admin.imageTypeError", "Choose a PNG, JPG or WebP image."],
  [IMAGE_ERROR.SIZE]: ["admin.imageSizeError", "That image is too large. Choose one under 8 MB."],
  [IMAGE_ERROR.DECODE]: ["admin.imageDecodeError", "That file could not be read as an image."],
  [IMAGE_ERROR.STORAGE]: ["admin.imageStorageError", "The image could not be stored on this device. The previous image is unchanged."],
};

/**
 * Phase 48 — strict parsing for a choice group's selection limit.
 *
 * The editor previously coerced this on every keystroke with
 * `parseInt(value, 10) || 1`, which destroyed the manager's input before it
 * could ever be judged:
 *   ""    -> 1     an emptied field silently became "choose one"
 *   "0"   -> 1     so did zero
 *   "abc" -> 1     and anything unparseable
 *   "1.5" -> 1     a decimal was truncated without a word
 *   "-1"  -> -1    negative survived, because parseInt("-1") is truthy
 *
 * Whole numbers only — a selection limit of 2.5 has no meaning — so the
 * regex rejects any decimal point rather than rounding one away.
 *
 * @param {unknown} raw
 * @returns {number|null} an integer >= 1, or null if invalid
 */
export function parseSelectionLimit(raw) {
  const text = String(raw ?? "").trim();
  /* Digits only: rejects "", "1.5", "-1", "+1", "abc", "1e2", " ". */
  if (!/^\d+$/.test(text)) return null;

  const value = Number(text);
  /* The >= 1 test is what rejects "0" and "00". */
  if (!Number.isInteger(value) || value < 1) return null;

  return value;
}

/**
 * Phase 48 — validate every choice group the save would actually persist.
 *
 * Judged against the FINAL options, not the visible rows: the save filters
 * out blank-named options, so a group showing three empty rows really has
 * zero options and is treated that way. That is the exact case Phase 46
 * found — a required group could be saved with nothing to choose from, and
 * the customer then met a required question with no answers and an item that
 * could never be added to the cart.
 *
 * Blank-NAMED groups are skipped, not flagged: the save already discards
 * them entirely, so an untouched leftover row is not the manager's problem.
 * A group that HAS a name is a stated intention, and an intention with no
 * options is incomplete rather than ignorable — see the empty-optional-group
 * note in handleSubmit.
 *
 * Returns error codes rather than sentences so this stays pure and testable;
 * the component maps them to translated copy.
 *
 * @param {Array<object>} choices — draft choice groups
 * @returns {{ok:boolean, errors:Record<string,{max?:string,options?:string}>,
 *            firstInvalidGroupId:string|null}}
 */
export function validateChoiceGroups(choices) {
  const errors = {};
  let firstInvalidGroupId = null;

  for (const group of choices || []) {
    if (!hasLocalizedText(group.name)) continue; // dropped on save anyway

    /* Phase 80 — the per-group rules moved to lib/choiceRules.js so the
       editor, the customer sheet, the cart and the order gate all judge a
       configuration by one definition. This function keeps its shape and its
       error-code contract; only the source of the codes changed.

       Phase 114.0 — the whole draft list goes with it. A visibility
       condition is the first rule here that cannot be judged from the group
       alone: whether the parent exists, is unconditional, owns the trigger
       and sits above this group are all questions about the PRODUCT. Passing
       the list is also what makes §9's "validate the final configuration
       before persistence" real, rather than trusting that the dropdowns
       never offered anything invalid. */
    const groupError = validateGroupConfig(group, choices || []);

    if (Object.keys(groupError).length > 0) {
      errors[group.id] = groupError;
      if (!firstInvalidGroupId) firstInvalidGroupId = group.id;
    }
  }

  return { ok: !firstInvalidGroupId, errors, firstInvalidGroupId };
}


/* Phase 56 — per-row field ids for the customization price inputs, so a
   failed save can focus the exact one that is wrong. Composite for options
   because an option id is only unique within its group. */
const optionPriceFieldId = (groupId, optionId) => `mm-option-price-${groupId}-${optionId}`;
const addOnPriceFieldId  = (addOnId) => `mm-addon-price-${addOnId}`;
const optionErrorKey     = (groupId, optionId) => `${groupId}:${optionId}`;


/**
 * Phase 56 — judge every customization price the save would actually persist.
 *
 * Scoped to what survives handleSubmit, exactly like Phase 48: groups with a
 * blank name are dropped, and so are options and add-ons with a blank name.
 * Judging them anyway would mean clicking "Add option" and then Save was
 * blocked by a row the save was about to discard.
 *
 * Every invalid row is collected in one pass so fixing the first does not
 * reveal the second one problem at a time.
 *
 * @param {Array<object>} choices
 * @param {Array<object>} paidAddOns
 * @returns {{ok:boolean, optionErrors:Record<string,true>,
 *            addOnErrors:Record<string,true>, firstInvalidFieldId:string|null}}
 */
export function validateCustomizationPrices(choices, paidAddOns) {
  const optionErrors = {};
  const addOnErrors  = {};
  let firstInvalidFieldId = null;

  for (const group of choices || []) {
    if (!hasLocalizedText(group.name)) continue; // dropped on save anyway
    for (const opt of group.options || []) {
      if (!hasLocalizedText(opt.name)) continue; // dropped on save anyway
      if (parseChoiceOptionPrice(opt.price) === null) {
        optionErrors[optionErrorKey(group.id, opt.id)] = true;
        if (!firstInvalidFieldId) firstInvalidFieldId = optionPriceFieldId(group.id, opt.id);
      }
    }
  }

  for (const addon of paidAddOns || []) {
    if (!hasLocalizedText(addon.name)) continue; // dropped on save anyway
    if (parseAddOnPrice(addon.price) === null) {
      addOnErrors[addon.id] = true;
      if (!firstInvalidFieldId) firstInvalidFieldId = addOnPriceFieldId(addon.id);
    }
  }

  return {
    ok: firstInvalidFieldId === null,
    optionErrors,
    addOnErrors,
    firstInvalidFieldId,
  };
}

export default function AdminMenuItemsScreen({ restaurant, session, onSignOut, onNavigate, initialCategoryFilter = null }) {
  const { categories, items, customLabels } = useMenuData(restaurant.slug);
  const { t, language } = useLanguage();

  const [searchQuery, setSearchQuery] = useState("");
  /* Phase 127.0 — a Categories card's product count opens this screen with
     its category already chosen, by id (names can repeat and are
     translated). It is the same categoryFilter the chips drive, so nothing
     about filtering or editing is different; an id that no longer names a
     category falls back to All items. */
  const [categoryFilter, setCategoryFilter] = useState(() =>
    initialCategoryFilter && categories.some((c) => c.id === initialCategoryFilter) ? initialCategoryFilter : "all"
  );
  /* …and if the category disappears while it is selected (deleted in
     another tab, then picked up on focus), the screen does not sit on an
     empty filter with no chip to explain it. */
  useEffect(() => {
    if (categoryFilter !== "all" && !categories.some((c) => c.id === categoryFilter)) setCategoryFilter("all");
  }, [categories, categoryFilter]);
  /* The chip strip scrolls sideways; bring the pre-selected chip into view. */
  const catStripRef = useRef(null);
  useEffect(() => {
    if (!initialCategoryFilter) return;
    const chip = catStripRef.current?.querySelector(".cat-tab--active");
    chip?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [initialCategoryFilter]);

  /* Phase 127.2 — search and the category filter stay pinned under the
     topbar (.mm-nav) while the products scroll. When the list underneath
     changes while the bar is pinned — a new category chosen, the search
     narrowed — the page is put back at the top of the list, just under the
     bar, so the first result is what you see rather than wherever the old
     list's scroll position happens to land in the new one. Instant, not
     smooth: it is the content being replaced, not a journey. When the bar is
     not pinned (top of the page, or the short-viewport fallback where it
     does not stick) nothing moves. */
  const navRef = useRef(null);
  const navMarkRef = useRef(null);
  const resetToListTop = useRef(false);
  const navIsPinned = () => {
    const nav = navRef.current;
    const mark = navMarkRef.current;
    if (!nav || !mark) return false;
    const style = getComputedStyle(nav);
    if (style.position !== "sticky") return false;
    return mark.getBoundingClientRect().top < (parseFloat(style.top) || 0) - 1;
  };
  const chooseCategory = (id) => {
    if (id === categoryFilter) return;
    resetToListTop.current = navIsPinned();
    setCategoryFilter(id);
  };
  const changeSearch = (value) => {
    if (value !== searchQuery) resetToListTop.current = navIsPinned();
    setSearchQuery(value);
  };
  useLayoutEffect(() => {
    if (!resetToListTop.current) return;
    resetToListTop.current = false;
    const nav = navRef.current;
    const mark = navMarkRef.current;
    if (!nav || !mark) return;
    const top = parseFloat(getComputedStyle(nav).top) || 0;
    window.scrollTo({ top: window.scrollY + mark.getBoundingClientRect().top - top, behavior: "auto" });
  }, [categoryFilter, searchQuery]);
  const [editingItem, setEditingItem] = useState(null); // item object, or {} for "new"
  const [pendingDelete, setPendingDelete] = useState(null);
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");

  /* Phase 97.7 — resolved, never the raw value: a bilingual category name is
     an object, and React throws rather than printing it. */
  const categoryName = (categoryId) =>
    getLocalizedText(categories.find((c) => c.id === categoryId)?.name, language) || "—";

  /* Phase 126.0 — the search filter is lifted out of the pipeline on its own
     so the category strip can state how many products a search actually
     matched in each category. The category filter and the sort below are the
     previous ones unchanged: splitting the memo alters nothing about which
     products appear, or in what order.

     Admin search matches every language, so a manager can find a product by
     either name regardless of the interface language. */
  const searchedItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (i) =>
        localizedVariants(i.name).some((v) => v.toLowerCase().includes(q)) ||
        localizedVariants(i.description).some((v) => v.toLowerCase().includes(q))
    );
  }, [items, searchQuery]);

  /* What each category would show RIGHT NOW. With no search this is simply
     the category's size; with a search running it says which categories the
     matches are in — which is most of why a visible strip is worth more than
     the dropdown it replaces, because a dropdown cannot show it. */
  const categoryCounts = useMemo(() => {
    const counts = new Map();
    for (const i of searchedItems) {
      counts.set(i.categoryId, (counts.get(i.categoryId) || 0) + 1);
    }
    return counts;
  }, [searchedItems]);

  const filteredItems = useMemo(
    () =>
      searchedItems
        .filter((i) => categoryFilter === "all" || i.categoryId === categoryFilter)
        .sort((a, b) => {
          const cd = (categories.findIndex((c) => c.id === a.categoryId)) - (categories.findIndex((c) => c.id === b.categoryId));
          return cd !== 0 ? cd : (a.sortOrder || 0) - (b.sortOrder || 0);
        }),
    [searchedItems, categories, categoryFilter]
  );

  /* Phase 95.1 — what THIS session may do on this screen, resolved once.
     Read as a sentence: a manager may edit, create and delete; a cashier may
     only change what is being served right now. */
  const canCreateProducts = can(session, PERMISSIONS.PRODUCTS_CREATE);
  const canManageProducts = can(session, PERMISSIONS.PRODUCTS_EDIT);
  const canDeleteProducts = can(session, PERMISSIONS.PRODUCTS_DELETE);
  const canToggleProducts = can(session, PERMISSIONS.PRODUCTS_TOGGLE_AVAILABILITY);

  /* The availability-only write. Deliberately setMenuItemAvailable() and not
     updateMenuItem({isAvailable}): the narrow helper cannot carry any other
     field, so this path is incapable of changing a price even if a future
     caller passed one. */
  function handleToggleAvailability(item) {
    const next = !(item.isAvailable !== false);
    setMenuItemAvailable(restaurant.slug, item.id, next);
    setToastMessage(
      next
        ? t("admin.itemMarkedAvailable", "Item marked available")
        : t("admin.itemMarkedUnavailable", "Item marked unavailable")
    );
    setToastVisible(true);
  }

  /* Layer 3 — redundant, defense-in-depth guard. App.jsx's AdminRoute
     already refuses to render this component without menu.view; this second
     check protects any future code path that reaches it another way. All
     hooks above still run unconditionally (React's rules of hooks), only the
     returned UI differs.

     Phase 95.1 — the question is menu.view, not "is this an Admin". Cashier
     now holds menu.view and reaches this screen; what differs between the
     roles is the per-action permissions read below, not access to the page. */
  if (!can(session, PERMISSIONS.MENU_VIEW)) {
    return (
      <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="menu" onNavigate={onNavigate}>
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <UtensilsCrossed size={28} strokeWidth={1.7} />
          </span>
          <h3 className="ad-empty__title">{t("admin.accessRestricted", "Access restricted")}</h3>
          <p className="ad-empty__sub">{t("admin.accessRestrictedMsg", "This section is only available to Admin accounts.")}</p>
          <Button onClick={() => onNavigate("overview")} style={{ marginTop: 16 }}>
            {t("admin.backToOverview", "Back to Overview")}
          </Button>
        </div>
      </AdminLayout>
    );
  }

  /* Phase 66 — the data layer can now refuse a write, so the result is
     checked instead of assumed. In normal use this never fires: Phases 47,
     48 and 56 catch every bad value inline, with a message against the exact
     field, and that remains the primary experience. This is the case where
     something reached storage that the form did not anticipate — and the one
     outcome that must never happen is a cheerful "Item saved" over a write
     that did not occur. The editor stays open with the draft intact so the
     work is recoverable. */
  function handleSave(data) {
    const result = editingItem?.id
      ? updateMenuItem(restaurant.slug, editingItem.id, data)
      : createMenuItem(restaurant.slug, data);

    if (!result.ok) {
      setToastMessage(t("admin.productSaveFailed", "Couldn't save this item. Please check the prices and try again."));
      setToastVisible(true);
      return; // editor stays open, draft preserved
    }

    setToastMessage(t("admin.productSaved", "Item saved"));
    setToastVisible(true);
    setEditingItem(null);
  }

  function handleConfirmDelete() {
    const item = pendingDelete;
    setPendingDelete(null);
    if (!item) return;
    deleteMenuItem(restaurant.slug, item.id);
    /* Phase 92 §29 — the delete can now be started from inside the editor, so
       the editor has to come down with the product it was editing. Closing it
       here rather than in the editor keeps the draft mounted until the
       manager actually confirms: cancelling the dialog returns them to their
       work untouched. */
    setEditingItem(null);
    setToastMessage(t("admin.productDeleted", "Item deleted"));
    setToastVisible(true);
  }

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="menu"
      onNavigate={onNavigate}
    >
      <header className="ad-header anim-rise">
        <h1 className="ad-header__title">{t("customer.menu", "Menu")}</h1>
        {/* The subtitle states the job this session can actually do here.
            Promising "add, edit and manage" to someone who may only switch
            items on and off would describe a screen they are not looking at. */}
        <p className="ad-header__subtitle">
          {canManageProducts
            ? t("admin.manageMenuSubtitle", "Add, edit, and manage your menu items.")
            : t("admin.availabilityMenuSubtitle", "Mark items available or unavailable for today's service.")}
        </p>
      </header>

      {/* Phase 127.2 — search and the category filter are one pinned bar.
          The zero-height mark before it is where the bar sits in the flow;
          comparing the two is how the screen knows the bar is pinned. */}
      <div ref={navMarkRef} className="mm-nav__mark" aria-hidden="true" />
      <div ref={navRef} className="mm-nav">
      <div className="mm-toolbar mm-nav__bar anim-rise">
        {/* The Customer menu's search field — the shared MenuSearchField —
            searching what it always searched here (searchedItems below). */}
        <MenuSearchField
          className="mm-nav__search"
          value={searchQuery}
          onChange={changeSearch}
          placeholder={t("admin.searchProducts", "Search items…")}
          ariaLabel={t("admin.searchProducts", "Search items…")}
          clearLabel={t("admin.clearSearch", "Clear search")}
        />
        {canCreateProducts && (
          <Button
            icon={Plus}
            disabled={categories.length === 0}
            onClick={() => setEditingItem({ categoryId: categories[0]?.id })}
          >
            {/* Wrapped only so the narrowest phones can show the icon alone
                while the words stay the button's accessible name. */}
            <span className="mm-nav__add-label">{t("admin.addProduct", "Add Item")}</span>
          </Button>
        )}
      </div>

      {/* Phase 126.0 — the categories, visible. The dropdown above held the
          same state and showed one value at a time, so moving between two
          sections cost two interactions and the shape of the menu was never
          on screen. These are the same categories in the same order, driving
          the same categoryFilter, with the live count the dropdown could not
          carry.

          Plain <button>s with aria-pressed rather than a tablist: there is no
          tabpanel per category and no roving focus here, so tab semantics
          would promise a keyboard contract this strip does not implement.
          Buttons are reachable and operable with no key handling of our own.

          Overflow is a horizontal scroller, like the Admin nav strip above
          it — not a wrap, because a three-line block of chips pushes the
          products themselves off a phone screen.

          Phase 127.2 — the tabs are the Customer menu's own tiles (the shared
          CategoryTab), with the count this strip has always carried. Same
          buttons, same aria-pressed, same group, same order (the stored
          one), same filter. All items has no picture and is never Special. */}
      {categories.length > 0 && (
        <div
          ref={catStripRef}
          className="cat-tabs mm-nav__tabs anim-rise"
          role="group"
          aria-label={t("admin.filterByCategory", "Filter by category")}
        >
          <CategoryTab
            label={t("admin.allItems", "All items")}
            count={searchedItems.length}
            active={categoryFilter === "all"}
            selection="pressed"
            onClick={() => chooseCategory("all")}
          />
          {categories.map((c) => (
            <CategoryTab
              key={c.id}
              label={getLocalizedText(c.name, language)}
              imageUrl={c.imageUrl}
              count={categoryCounts.get(c.id) || 0}
              active={categoryFilter === c.id}
              special={Boolean(c.isSpecial)}
              selection="pressed"
              onClick={() => chooseCategory(c.id)}
            />
          ))}
        </div>
      )}
      </div>

      {filteredItems.length === 0 ? (
        /* Phase 92 §43 — "you have no items" and "your search matched
           nothing" are different facts, and showing the first when the second
           is true tells a manager their menu is empty while it is not. The
           distinction is the same one Phase 90 made mandatory on the Customer
           side; it was missing here.

           Only the genuinely-empty state offers Add Item. Offering it under a
           failed search would answer a question nobody asked — the fix there
           is to clear the search, which is what the action does. */
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            {items.length === 0 ? <UtensilsCrossed size={28} strokeWidth={1.7} /> : <Search size={28} strokeWidth={1.7} />}
          </span>
          <h3 className="ad-empty__title">
            {items.length === 0
              ? t("admin.noProductsYet", "No items yet.")
              : t("admin.noProductsMatch", "No items match your search.")}
          </h3>
          <p className="ad-empty__sub">
            {items.length === 0
              ? canCreateProducts
                ? t("admin.noProductsSub", "Add your first item to start building the menu.")
                : /* Offering "add your first item" to someone who cannot add
                     one would name an action they have no button for. */
                  t("admin.noProductsSubReadOnly", "Items will appear here once an Admin adds them.")
              : t("admin.noProductsMatchSub", "Try a different search term or category.")}
          </p>
          <div className="ad-empty__actions">
            {items.length === 0 ? (
              canCreateProducts && (
                <Button
                  icon={Plus}
                  disabled={categories.length === 0}
                  onClick={() => setEditingItem({ categoryId: categories[0]?.id })}
                >
                  {t("admin.addProduct", "Add Item")}
                </Button>
              )
            ) : (
              <Button
                variant="outline"
                onClick={() => { changeSearch(""); chooseCategory("all"); }}
              >
                {t("admin.clearFilters", "Clear search and filters")}
              </Button>
            )}
          </div>
        </div>
      ) : (
        /* Phase 126.0a — the wrapper exists so the grid can be asked how wide
           IT is. A container cannot query itself, and the viewport is the
           wrong number on this screen anyway: inside the desktop shell the
           content column is 294px narrower than the window. The column count
           hangs off this element; the per-card density hangs off each card. */
        <div className="mmg-grid-wrap">
        <div className="mmg-grid anim-rise">
          {filteredItems.map((item) => {
            /* ONE reading of availability for the whole card. The badge, the
               button's label, aria-pressed and the dimming all came from
               separate expressions before — `item.isAvailable` for the badge
               and `item.isAvailable !== false` for the pressed state — which
               on a legacy product with no stored flag made the card contradict
               itself in three places at once. `!== false` is the predicate
               setMenuItemAvailable() itself uses, so the card now says what
               storage would say. */
            const available = item.isAvailable !== false;
            /* Phase 119.0 §7 — ONE designation, resolved through the shared
               resolver, so a legacy product still reads exactly as it did. */
            const badge = resolvePromoBadge(item, customLabels);
            const name = getLocalizedText(item.name, language);

            return (
              <article
                key={item.id}
                /* §10 — an item that is off today stays fully listed and
                   fully legible; it recedes, so a long menu reads as "these
                   are off" at a glance without anything disappearing. */
                className={`mmg-card ${available ? "" : "mmg-card--off"}`}
              >
                <ProductThumb
                  item={item}
                  categories={categories}
                  language={language}
                />

                {/* Phase 126.0a — availability moves onto the photograph.
                    It was costing a 31px row inside the body on every card,
                    including the great majority that carry no promo label at
                    all, and it is the one fact on the card a manager scans a
                    whole grid for. Phase 124.1 §3 already put the guest
                    card's labels here; this is the same corner, and §6's
                    leading/trailing split is kept — a promo in the body is
                    the merchant's own copy, availability is status.

                    Phase 76 §3 is intact: the state is still stated in words
                    in both directions, so it never rests on colour. 126.0's
                    note said an overlay was unproven on an unknown
                    photograph — Phase 124.1 §5 settled that, and the ground
                    the CSS gives these chips is its dark, near-opaque one
                    rather than the two appearance-tinted fills. */}
                <div className="mmg-card__labels">
                  <span className={`mm-avail ${available ? "mm-avail--on" : "mm-avail--off"}`}>
                    {available
                      ? t("admin.available", "Available")
                      : t("admin.unavailable", "Unavailable")}
                  </span>
                </div>

                <div className="mmg-card__body">
                  <p className="mmg-card__name">{name}</p>
                  <p className="mmg-card__meta">
                    <span className="mmg-card__cat">{categoryName(item.categoryId)}</span>
                    <span className="mmg-card__price">{fmtPrice(item.price)}</span>
                  </p>
                  {/* Empty on most products, and the CSS collapses it when it
                      is — which is where the row the chips used to cost goes. */}
                  <div className="mmg-card__badges">
                    {badge && (
                      <span className="mm-flag mm-flag--popular">
                        {labelText(badge, t, language)}
                      </span>
                    )}
                  </div>
                </div>

                {/* Phase 126.0 — the controls, grouped at the foot.
                    Availability is the full-width row: it is the one action
                    BOTH roles hold, and the one taken repeatedly during
                    service. An Admin previously had to open the editor to
                    reach it, which is three interactions and a modal for a
                    single boolean a cashier could flip from the list.

                    No new capability: the button is gated on the existing
                    PRODUCTS_TOGGLE_AVAILABILITY, which both roles already
                    carry, and writes through the same narrow
                    setMenuItemAvailable() helper that cannot carry any other
                    field. Edit stays a labelled button because management is
                    this screen's other job; Delete stays an icon so a
                    destructive action is never a visual peer of either.
                    Nothing is rendered greyed — a control that cannot be
                    used is not shown. */}
                <div className="mmg-card__foot">
                  {canToggleProducts && (
                    <button
                      type="button"
                      className={`mm-avail-toggle mmg-card__avail ${available ? "mm-avail-toggle--on" : "mm-avail-toggle--off"}`}
                      aria-pressed={available}
                      onClick={() => handleToggleAvailability(item)}
                    >
                      {available
                        ? t("admin.markUnavailable", "Mark unavailable")
                        : t("admin.markAvailable", "Mark available")}
                    </button>
                  )}
                  {canManageProducts && (
                    <button
                      type="button"
                      className="mm-edit-btn"
                      onClick={() => setEditingItem(item)}
                    >
                      <Pencil size={14} strokeWidth={2.2} aria-hidden="true" />
                      <span>{t("common.edit", "Edit")}</span>
                    </button>
                  )}
                  {canDeleteProducts && (
                    <button
                      type="button"
                      className="mm-icon-btn mm-icon-btn--danger"
                      onClick={() => setPendingDelete(item)}
                      /* In a grid, thirty icon-only buttons all named
                         "Delete Item" are thirty identical targets to anyone
                         listening rather than looking. The product's own name
                         is what tells them apart. */
                      aria-label={`${t("admin.deleteProduct", "Delete Item")} · ${name}`}
                    >
                      <Trash2 size={15} strokeWidth={2.2} />
                    </button>
                  )}
                </div>
              </article>
            );
          })}
        </div>
        </div>
      )}

      {editingItem && (
        <MenuItemEditorModal
          item={editingItem}
          categories={categories}
          /* Phase 115.0 — recorded on every uploaded image, so a future
             cleanup can tell one restaurant's assets from another's on a
             device that serves more than one. */
          restaurant={restaurant}
          /* Phase 119.0 — the restaurant's own badges and attributes, read by
             useMenuData with the rest of the menu and refreshed by the same
             change event, so a label created inside the editor is on the
             chips before the modal has finished re-rendering. */
          customLabels={customLabels}
          onSave={handleSave}
          onClose={() => setEditingItem(null)}
          /* §29 — the editor raises the request; the confirmation dialog and
             the delete itself stay here, so there is exactly one delete path
             and one confirmation in this screen. */
          onRequestDelete={() => setPendingDelete(editingItem)}
        />
      )}

      {pendingDelete && (
        <Modal
          open
          layered
          onClose={() => setPendingDelete(null)}
          title={t("admin.deleteProduct", "Delete Item")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPendingDelete(null)}>
                {t("common.cancel", "Cancel")}
              </Button>
              <Button variant="danger" onClick={handleConfirmDelete}>
                {t("admin.deleteProduct", "Delete Item")}
              </Button>
            </>
          }
        >
          <p className="ad-cancel-modal__msg">
            {t(
              "admin.deleteProductConfirmMsg",
              "This will permanently remove it from the menu. Existing orders are not affected."
            )}
          </p>
        </Modal>
      )}

      <Toast visible={toastVisible} message={toastMessage} onDone={() => setToastVisible(false)} />
    </AdminLayout>
  );
}

/* ── Product thumbnail ───────────────────────────────────────────────────

   Phase 103.0 §25 — a product whose imageUrl is non-empty but unreachable
   (deleted file, dead host, a URL that was never valid) rendered the
   BROWSER'S broken-image glyph: the row showed a torn-page icon rather than
   the fallback, which §25 says must never happen. An absent image was
   already handled; a broken one was not.

   This is the same guard RestaurantIdentity and CustomerLoadingScreen
   already use — a safe-source check plus a failed-url latch — so no new
   technique is introduced. The fallback was the category emoji until Phase
   127.0 discontinued category emoji; it is now the product's own monogram,
   the fallback the guest menu already uses for a product with no picture.

   The latch stores the URL rather than a boolean so that editing an item to
   a new image retries instead of staying stuck on the fallback. Nothing
   about upload or image storage changes; this is render-time only. */
function ProductThumb({ item, language }) {
  const [failedUrl, setFailedUrl] = useState(null);
  /* Phase 115.0 — the stored field may now be an "asset:<id>" reference to
     an uploaded image rather than a hosted URL. Resolving it here, through
     the shared hook, is what makes an upload appear in this list without
     this component knowing anything about IndexedDB. A plain URL comes back
     unchanged, so rows that always worked still work.

     isSafeImageSrc rather than isSafeImageUrl: the resolved value of an
     uploaded image is a data URL this application produced itself, which
     the URL-only guard deliberately refuses. The distinction between "a URL
     the restaurant typed" and "a source we resolved" is the one safeImage.js
     already draws. */
  const url = useImageAssetSrc(item.imageUrl);
  const showImage = isSafeImageSrc(url) && failedUrl !== url;

  /* Phase 126.0 — the same component, the same guards, a bigger frame. The
     48px square became a 4:3 panel across the top of the card, which is the
     guest card's own ratio (its image wrapper is 75cqw tall, i.e. 4:3): a
     manager judging a photograph should be judging the crop the guest will
     actually see, so the frame is not re-invented here. object-fit:cover and
     the fixed ratio mean every card in a row crops identically whatever the
     uploaded file's own proportions are.

     Phase 127.0 — the fallback is the product's monogram (productMonogram,
     as on the guest menu) instead of the discontinued category emoji,
     hidden from assistive technology: it is decoration beside the product
     name two lines below, not a description of the dish. */
  return (
    <div className="mmg-card__media">
      {showImage ? (
        <img
          className="mmg-card__img"
          src={url}
          alt={getLocalizedText(item.name, language)}
          loading="lazy"
          onError={() => setFailedUrl(url)}
        />
      ) : (
        <span className="mmg-card__mono" aria-hidden="true">
          {productMonogram(getLocalizedText(item.name, language))}
        </span>
      )}
    </div>
  );
}

/* ── Phase 126.1f — the preview card, fitted to the rail's height ────────

   The card is sized in the rail by one formula (global.css, "The rail, fitted
   to the card"): the widest card whose full height still leaves room for the
   heading, a small gap and Available. That needs one number the stylesheet
   cannot know — how much card HEIGHT each pixel of card WIDTH costs — because
   the answer depends on what the manager has typed: a two-line name or a
   one-line description changes it.

   It is constant for a given text, though, because every part of the card
   body is set in the card's own width unit (--mm-pv, Phase 126.1c): text,
   padding and the add button all grow in proportion, so a name that takes
   two lines takes two lines at every width. The photograph is 75% of the
   content width plus a fixed 22px. So

     cardH = 2 (borders) + 0.75w + 22 + body,   body = k·w,   w = width - 2

   and --mm-preview-grow is 0.75 + k, measured from the card as rendered.
   The stylesheet inverts it. One measurement is therefore enough; a new one
   is taken only when the card changes size, which is exactly when its text,
   its labels or the rail change.

   Applied in the next frame rather than inside the observer, because it
   resizes the element being observed and the browser rejects that as a
   loop. A wrap that flipped between two line counts at the boundary width
   would make the value oscillate, so a burst of changes (four inside 300ms,
   which no typing produces) only accepts the larger value: it settles on a
   slightly smaller card that always fits, and the next real edit measures
   afresh. */
function usePreviewFit(railRef) {
  useLayoutEffect(() => {
    const top = railRef.current;
    const card = top?.querySelector(".mm-mini .item-card");
    if (!top || !card) return undefined;

    let applied = null;
    let recent = [];
    let frame = 0;

    const measure = () => {
      const img = card.querySelector(".item-card__img-wrap");
      if (!img) return;
      const box = card.getBoundingClientRect();
      const w = box.width - 2;
      if (w < 40) return;
      const body = box.height - 2 - img.getBoundingClientRect().height;
      const grow = 0.75 + body / w;
      if (!Number.isFinite(grow) || grow <= 0.75) return;
      if (applied !== null && Math.abs(grow - applied) < 0.004) return;
      const now = performance.now();
      recent = recent.filter((t) => now - t < 300);
      if (applied !== null && grow < applied && recent.length >= 4) return;
      recent.push(now);
      applied = grow;
      top.style.setProperty("--mm-preview-grow", grow.toFixed(4));
    };

    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measure);
    });
    ro.observe(card);
    return () => {
      ro.disconnect();
      cancelAnimationFrame(frame);
      top.style.removeProperty("--mm-preview-grow");
    };
  }, [railRef]);
}

/* ── The miniature customer card (Phase 119.0 §15) ───────────────────────

   Phase 108.0 put a live preview at the top of the editor and it answered
   the right question, but it answered it in the wrong shape: a wide
   horizontal strip — thumbnail, then name, then category, then price — which
   is not how a guest sees a product at all. A manager could not use it to
   judge composition, because the composition was invented for the strip.

   This renders the REAL card. Not a lookalike: the same <article
   className="item-card"> with the same children in the same order, the same
   image wrapper and monogram fallback, the same badge corner, the same
   attribute row, the same foot. The only thing .mm-mini overrides is the
   handful of CSS custom properties the card exposes for its own scale, so
   the hierarchy and the spacing rhythm cannot drift from the guest menu —
   there is nothing here for them to drift from, because it is the same
   markup and the same stylesheet.

   §15 — the description is tiny on purpose. The objective is "how does this
   compose", not "can I read it", and the owner accepted that explicitly.

   §27 — inert. The "+" is a <span>, not a button: unfocusable, untabbable,
   no handler, nothing to disable, and .mm-mini turns off pointer events for
   the whole card so even hover does nothing. */
function ProductMiniPreview({
  name, description, price, imageUrl, isAvailable,
  promoBadge, attributes, customLabels, isNew,
}) {
  const { t, language } = useLanguage();
  /* Phase 115.0 — the latch stores WHICH source failed, not merely that one
     did. A plain boolean stayed true after the admin replaced a dead image
     with a working upload, so the strip kept showing the monogram for an
     image that loads perfectly well. */
  const [failedUrl, setFailedUrl] = useState(null);

  const url = useImageAssetSrc(imageUrl.trim());
  const showImg = isSafeImageSrc(url) && failedUrl !== url;
  const displayName =
    getLocalizedText(name, language).trim() ||
    (isNew ? t("admin.newProduct", "New item") : t("admin.untitledProduct", "Untitled item"));
  const displayDesc = getLocalizedText(description, language);
  const parsed = parseProductPrice(price);

  /* The same resolver the card and the sheet use. The draft is passed as a
     product-shaped object with the legacy flags deliberately absent, because
     the editor's badge state is already authoritative — deriving from
     isPopular here would make the preview disagree with what will be saved. */
  const promo = resolvePromoBadge({ promoBadge }, customLabels);
  const attrs = resolveAttributes({ attributes }, customLabels);

  return (
    <div className="mm-mini">
      <span className="mm-mini__label">
        {t("admin.livePreview", "Customer preview")}
      </span>

      <article className={`item-card ${isAvailable ? "item-card--available" : "item-card--unavailable"}`}>
        <div className="item-card__img-wrap">
          {showImg ? (
            /* alt="" — the name is in the form behind this, in real text. */
            <img className="item-card__img" src={url} alt="" loading="lazy" onError={() => setFailedUrl(url)} />
          ) : (
            <div className="item-card__mono-wrap" aria-hidden="true">
              <span className="item-card__mono">{productMonogram(displayName)}</span>
            </div>
          )}
        </div>

        {/* Phase 124.1 — the same one-row label overlay the guest card uses,
            in the same order, with the same limit. The preview has to show
            the manager where their labels will actually land, and after this
            phase that is over the photograph: status in the leading corner,
            attributes in the trailing one. */}
        <div className="item-card__labels">
          {isAvailable
            ? <PromoBadge label={promo} className="item-card__promo" />
            : <span className="item-card__oos-badge">{t("common.outOfStock", "Out of Stock")}</span>}
          <AttributeRow labels={attrs} limit={2} className="item-card__attrs" />
        </div>

        <div className="item-card__body">
          <p className="item-card__name">{displayName}</p>
          <p className="item-card__desc">{displayDesc}</p>
          <div className="item-card__foot">
            <span className="item-card__price">
              {parsed !== null ? fmtPrice(parsed) : "—"}
            </span>
            <span className="item-card__add" aria-hidden="true">+</span>
          </div>
        </div>
      </article>
    </div>
  );
}

/* ── One row of selectable label chips (Phase 119.0 §16) ─────────────────

   Promotional badges are single-select with an explicit "None"; attributes
   are multi-select. Both are plain buttons with aria-pressed, so the control
   states what it is to assistive tech instead of relying on the gold fill.

   The lists are shown in full rather than behind a dropdown: ten short chips
   wrap into three lines and a manager choosing between "Limited" and
   "Seasonal" has to see both. Management of the restaurant's OWN labels is
   the one thing that opens a modal, because a create/rename/delete form in a
   sticky header is exactly the bloat §15 forbids. */
function LabelChips({ kind, options, customOptions, selected, onToggle, onManage, legacyLabel }) {
  const { t, language } = useLanguage();
  const multi = kind === LABEL_KIND.ATTRIBUTE;
  const isOn = (id) => (multi ? selected.includes(id) : selected === id);

  return (
    <div className="mm-labels__group">
      <div className="mm-labels__head">
        <span className="mm-labels__title">
          {multi ? t("labels.attributes", "Attributes") : t("labels.promoBadge", "Promotional badge")}
        </span>
        <span className="mm-labels__hint">
          {multi ? t("labels.attrHint", "Choose every one that applies.")
                 : t("labels.promoHint", "One per product.")}
        </span>
        <button type="button" className="mm-labels__manage" onClick={onManage}>
          <Tag size={11} strokeWidth={2.2} aria-hidden="true" />
          {t("labels.manage", "Manage")}
        </button>
      </div>

      <div className="mm-chips">
        {!multi && (
          <button
            type="button"
            className={`mm-chip${selected ? "" : " mm-chip--on"}`}
            aria-pressed={!selected}
            onClick={() => onToggle(null)}
          >
            <span>{t("labels.none", "None")}</span>
          </button>
        )}

        {options.map((o) => (
          <button
            key={o.id}
            type="button"
            className={`mm-chip${isOn(o.id) ? " mm-chip--on" : ""}`}
            aria-pressed={isOn(o.id)}
            onClick={() => onToggle(o.id)}
          >
            <span>{t(o.key, o.fallback)}</span>
          </button>
        ))}

        {/* §7 — the legacy designation appears ONLY while this product still
            carries it. It is not an eleventh choice: it cannot be selected
            from nothing, it disappears the moment another badge is picked,
            and it is marked so nobody mistakes it for a current option. What
            it prevents is a manager opening an old product, saving an
            unrelated typo, and silently losing the designation it had. */}
        {legacyLabel && (
          <button
            type="button"
            className="mm-chip mm-chip--on mm-chip--legacy"
            aria-pressed="true"
            onClick={() => onToggle(null)}
          >
            <span>{t(legacyLabel.key, legacyLabel.fallback)}</span>
            <span className="mm-chip__tag">{t("labels.legacy", "Legacy")}</span>
          </button>
        )}

        {customOptions.map((l) => (
          <button
            key={l.id}
            type="button"
            className={`mm-chip${isOn(l.id) ? " mm-chip--on" : ""}`}
            aria-pressed={isOn(l.id)}
            onClick={() => onToggle(l.id)}
          >
            <span>{getLocalizedText(l.name, language)}</span>
          </button>
        ))}
      </div>

      {legacyLabel && (
        <p className="mm-labels__legacy-hint">
          {t("labels.legacyHint", "A designation from an earlier version. Choose a badge above to replace it.")}
        </p>
      )}
    </div>
  );
}

/* ── Create / rename / delete the restaurant's own labels (§6) ───────────

   ── WHY THESE WRITES ARE IMMEDIATE ──────────────────────────────────────
   A custom label is a RESTAURANT entity, not part of the product draft that
   surrounds it. Creating "House Special" while editing a burger creates it
   for the whole menu, and §23 requires precisely that cancelling that burger
   must not delete it again. So label writes persist as they are made and are
   never rolled back by the product's Cancel — which is also what makes them
   "explicit and understandable": the label list is the same before and after
   whatever happens to the product.

   The product draft is the other half of that contract. Deleting a label
   strips its id from every STORED product, and the draft open on screen is
   not stored yet, so it is cleaned in the same breath — otherwise saving
   this product afterwards would write back a reference to a label that no
   longer exists, which is the orphan §28 forbids. */
function CustomLabelManager({ kind, restaurantSlug, labels, onChanged, onClose }) {
  const { t, language } = useLanguage();
  const [draftName, setDraftName] = useState("");
  const [editingId, setEditingId] = useState(null);
  const [error, setError] = useState(null);
  const [confirming, setConfirming] = useState(null);

  const list = labels[kind] || [];
  const title = kind === LABEL_KIND.PROMO
    ? t("labels.promoBadge", "Promotional badge")
    : t("labels.attributes", "Attributes");

  function handleSubmit() {
    const result = editingId
      ? updateCustomLabel(restaurantSlug, kind, editingId, draftName)
      : createCustomLabel(restaurantSlug, kind, draftName);
    if (!result.ok) {
      setError(t("labels.emptyName", "Give the label a name in at least one language."));
      return;
    }
    setDraftName("");
    setEditingId(null);
    setError(null);
    onChanged();
  }

  function handleDelete(label) {
    const result = deleteCustomLabel(restaurantSlug, kind, label.id);
    setConfirming(null);
    if (result.ok) onChanged(label.id);
  }

  return (
    <>
      {/* Phase 126.1i — no footer. The bottom Close button repeated the
          header's X; the X, Escape and the backdrop still close the manager,
          and with no footer passed the shell renders none, so no empty bar,
          rule or fade is left behind. `layered` makes Escape close this
          manager alone, never the product editor under it. */}
      <Modal
        open
        layered
        onClose={onClose}
        title={`${t("labels.manageTitle", "Custom labels")} — ${title}`}
      >
        <div className="mm-lblmgr">
          <div className="mm-lblmgr__list">
            {list.length === 0 && (
              <p className="mm-lblmgr__empty">{t("labels.noCustomYet", "No custom labels yet.")}</p>
            )}
            {list.map((l) => (
              <div className="mm-lblmgr__row" key={l.id}>
                <span className="mm-lblmgr__names">
                  {/* Both languages, as stored — not the resolved value, so a
                      label written only in Arabic reads as exactly that
                      rather than appearing to have an English name (§5). */}
                  <span className="mm-lblmgr__en">{getOwnName(l.name, "en") || "—"}</span>
                  <span className="mm-lblmgr__ar" dir="rtl">{getOwnName(l.name, "ar") || "—"}</span>
                </span>
                <button
                  type="button"
                  className="mm-lblmgr__act"
                  aria-label={t("labels.editLabel", "Rename label")}
                  onClick={() => { setEditingId(l.id); setDraftName(l.name); setError(null); }}
                >
                  <Pencil size={13} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="mm-lblmgr__act mm-lblmgr__act--danger"
                  aria-label={t("labels.deleteLabel", "Delete label")}
                  onClick={() => setConfirming({
                    label: l,
                    count: countProductsUsingLabel(restaurantSlug, kind, l.id),
                  })}
                >
                  <Trash2 size={13} strokeWidth={2.2} aria-hidden="true" />
                </button>
              </div>
            ))}
          </div>

          <div className="mm-lblmgr__form">
            <LocalizedField
              id="custom-label-name"
              label={t("labels.nameLabel", "Label name")}
              value={draftName}
              error={error}
              compact
              onChange={(next) => { setDraftName(next); if (error) setError(null); }}
            />
            <div className="mm-lblmgr__actions">
              <Button type="button" size="sm" icon={editingId ? Check : Plus} onClick={handleSubmit}>
                {editingId ? t("labels.save", "Save label") : t("labels.create", "Create")}
              </Button>
              {editingId && (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => { setEditingId(null); setDraftName(""); setError(null); }}
                >
                  {t("common.cancel", "Cancel")}
                </Button>
              )}
            </div>
          </div>
        </div>
      </Modal>

      {/* §6 — the blast radius, in words, before anything happens: the
          label's own name and how many products carry it right now. */}
      {confirming && (
        <Modal
          open
          layered
          onClose={() => setConfirming(null)}
          title={t("labels.deleteTitle", "Delete this label?")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setConfirming(null)}>
                {t("common.cancel", "Cancel")}
              </Button>
              <Button variant="danger" onClick={() => handleDelete(confirming.label)}>
                {t("labels.deleteConfirm", "Delete label")}
              </Button>
            </>
          }
        >
          <p className="ad-cancel-modal__msg">
            {(confirming.count > 0
              ? t("labels.deleteUsed", "{name} is on {n} products. Deleting it removes the label from them.")
              : t("labels.deleteUnused", "{name} is not used by any product.")
            )
              .replace("{name}", getLocalizedText(confirming.label.name, language))
              .replace("{n}", String(confirming.count))}
          </p>
          <p className="ad-cancel-modal__msg">
            {t("labels.deleteKeepsProducts", "The products themselves, their prices and their order history are not affected.")}
          </p>
        </Modal>
      )}
    </>
  );
}

/** The text stored for ONE language — never the resolved fallback (§5). */
function getOwnName(value, code) {
  if (typeof value === "string") return code === BASE_CONTENT_LANGUAGE ? value : "";
  return (value && typeof value === "object" ? value[code] : "") || "";
}

/* ── Phase 126.1d — what Zaatar should know about this product ──────────

   One optional box of plain text, in whatever mix of Arabic and English the
   restaurant writes, line breaks kept. It is product FACTS for the future AI
   waiter — ingredients, which cheeses, how it is made, allergens, caveats —
   and the data contract, including what it is not, lives in
   src/lib/zaatarKnowledge.js.

   What this component promises the manager is only what is true: the text is
   internal and is not shown on the guest menu or product details, and it is
   saved now and used once the AI waiter is connected. It does not say Zaatar
   reads it, because nothing does yet.

   dir="auto" because the restaurant's own text has no direction of its own
   until it is typed (bilingual skill: merchant text of unknown direction).
   The box grows by the same measurement as the description beside it, so
   there is never a scrollbar inside it, and maxLength is the module's cap so
   the browser and the data layer agree on the limit. The character count
   appears only near that limit — before then it is noise.

   Phase 126.1g — he stands beside the box he is reading, not on its label.
   The same single static <img> of the character registry's header image
   (the approved idle pose from the mascot package), whole and unframed, now
   as tall as the label line and the box's opening height together, so he
   is recognisably himself and adds no height to the row. Phase 126.1h —
   he stands at the field's inline start: left of the box in English, right
   of it in Arabic beside the right-aligned title, so the field mirrors with
   the form. The drawing itself is never mirrored or flipped.
   Hidden from assistive technology, because the label already says
   "Zaatar" and the picture says nothing the words do not. */
function ZaatarKnowledgeField({ value, onChange }) {
  const { t } = useLanguage();
  const portrait = getCharacter()?.headerImage;
  const hintId = `${ZAATAR_FIELD_ID}-hint`;
  const countId = `${ZAATAR_FIELD_ID}-count`;
  const nearCap = value.length >= Math.floor(ZAATAR_KNOWLEDGE_MAX_LENGTH * 0.85);

  return (
    <div className={`field mm-grid__zk mm-zk${portrait ? " mm-zk--figure" : ""}`}>
      <label className="field__label mm-zk__label" htmlFor={ZAATAR_FIELD_ID}>
        <span className="mm-zk__title">{t("admin.zaatarKnowledge", "Zaatar knowledge")}</span>
      </label>
      {portrait && (
        <img
          className="mm-zk__figure"
          src={portrait}
          alt=""
          aria-hidden="true"
          decoding="async"
          draggable="false"
        />
      )}
      <AutoGrowTextarea
        grow
        id={ZAATAR_FIELD_ID}
        className="input mm-zk__input"
        dir="auto"
        rows={2}
        maxLength={ZAATAR_KNOWLEDGE_MAX_LENGTH}
        placeholder={t("admin.zaatarKnowledgePlaceholder", "Ingredients, cheeses, preparation, allergens, caveats…")}
        value={value}
        aria-describedby={nearCap ? `${hintId} ${countId}` : hintId}
        onChange={(e) => onChange(e.target.value)}
      />
      <span id={hintId} className="field__hint mm-zk__hint">
        {t(
          "admin.zaatarKnowledgeHint",
          "For Zaatar only — not shown on the guest menu or product details. Used once the AI waiter is connected."
        )}
      </span>
      {nearCap && (
        <span id={countId} className="field__hint mm-zk__count">
          {t("admin.zaatarKnowledgeCount", "{count} / {max} characters")
            .replace("{count}", String(value.length))
            .replace("{max}", String(ZAATAR_KNOWLEDGE_MAX_LENGTH))}
        </span>
      )}
    </div>
  );
}

/* ── Phase 126.1g — the category stepper ─────────────────────────────────

   The product's category as one control: previous, the category itself,
   next. It edits the same categoryId the select did, through the same
   setter, so the draft signature, the discard guard and Save see exactly
   what they saw before; nothing here writes anything. The order is the
   `categories` prop as given — getCategories() sorts it by the
   restaurant's own category order, the one the guest menu uses — and the
   list is the same full list the select offered.

   The ends do not wrap: previous is unavailable on the first category and
   next on the last (a provisional choice, for the owner's review). They are
   aria-disabled rather than disabled, so a keyboard user stepping to the
   end keeps focus on the arrow instead of losing it to the page.

   A product whose category no longer exists says so — "Choose a category" —
   instead of quietly showing the first one, as the select did; next moves
   to the first category, and nothing is assigned until someone chooses.

   The name is the strongest thing in it. Pressing it opens the full list,
   because stepping through thirty categories one at a time is not a way to
   pick one. Direction is logical: the arrows sit at the start and end of
   the reading line and their chevrons are mirrored in Arabic, where "next"
   points left.

   The only motion: the new name slides a few pixels in from the side it
   came from and fades up from a light start, 190ms. It is the entering
   name alone — keyed on the category, so a new click replaces it
   outright instead of queueing behind the last one — and the arrows and
   the box never move. Reduced motion shows the name at once. */
const CATEGORY_LABEL_ID = "mm-product-category-label";
const CATEGORY_LIST_MAX = 300;

function CategoryStepper({ categories, value, onChange }) {
  const { t, language } = useLanguage();
  const listId = useId();
  const valueId = useId();
  const groupRef = useRef(null);
  const triggerRef = useRef(null);
  const [open, setOpen] = useState(false);
  const [motion, setMotion] = useState("none");

  const count = categories.length;
  const index = categories.findIndex((c) => c.id === value);
  const current = index >= 0 ? categories[index] : null;
  const canPrev = index > 0;
  const canNext = count > 0 && index < count - 1;
  const name = current
    ? getLocalizedText(current.name, language)
    : count === 0
      ? t("admin.categoryNone", "No categories yet")
      : t("admin.categoryChoose", "Choose a category");

  /* Steps are taken from the latest choice, not from the last render: two
     presses that land before React has re-rendered must still be two steps,
     never the same step twice. */
  const latest = useRef(value);
  latest.current = value;

  function choose(nextId) {
    const from = categories.findIndex((c) => c.id === latest.current);
    if (!nextId || nextId === latest.current) return;
    const nextIndex = categories.findIndex((c) => c.id === nextId);
    latest.current = nextId;
    setMotion(nextIndex > from ? "next" : "prev");
    onChange(nextId);
  }

  function step(delta) {
    const at = categories.findIndex((c) => c.id === latest.current);
    if (delta < 0 ? at <= 0 : count === 0 || at >= count - 1) return;
    choose(categories[at < 0 ? 0 : at + delta]?.id);
  }

  const close = useCallback((refocus) => {
    setOpen(false);
    if (refocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  function onTriggerKeyDown(e) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (count) setOpen(true);
    } else if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
      step((e.key === "ArrowRight") !== rtl ? 1 : -1);
    }
  }

  const prevLabel = t("admin.categoryPrevious", "Previous category");
  const nextLabel = t("admin.categoryNext", "Next category");

  return (
    <div
      ref={groupRef}
      className={`mm-catnav${open ? " mm-catnav--open" : ""}${current ? "" : " mm-catnav--unset"}`}
      role="group"
      aria-labelledby={CATEGORY_LABEL_ID}
    >
      <button
        type="button"
        className="mm-catnav__step mm-catnav__step--prev"
        aria-label={prevLabel}
        title={prevLabel}
        aria-disabled={canPrev ? undefined : "true"}
        onClick={() => step(-1)}
      >
        <ChevronLeft size={17} strokeWidth={2} aria-hidden="true" />
      </button>

      <button
        ref={triggerRef}
        type="button"
        className="mm-catnav__current"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-labelledby={`${CATEGORY_LABEL_ID} ${valueId}`}
        aria-disabled={count ? undefined : "true"}
        onClick={() => { if (count) setOpen((o) => !o); }}
        onKeyDown={onTriggerKeyDown}
      >
        <span key={value || "none"} id={valueId} className="mm-catnav__value" data-motion={motion}>
          <bdi className="mm-catnav__name">{name}</bdi>
        </span>
        {count > 0 && <ChevronDown className="mm-catnav__caret" size={13} strokeWidth={2} aria-hidden="true" />}
      </button>

      <button
        type="button"
        className="mm-catnav__step mm-catnav__step--next"
        aria-label={nextLabel}
        title={nextLabel}
        aria-disabled={canNext ? undefined : "true"}
        onClick={() => step(1)}
      >
        <ChevronRight size={17} strokeWidth={2} aria-hidden="true" />
      </button>

      {open && (
        <CategoryListPopover
          id={listId}
          categories={categories}
          value={value}
          anchorRef={groupRef}
          triggerRef={triggerRef}
          onPick={(id) => { choose(id); close(true); }}
          onClose={close}
        />
      )}
    </div>
  );
}

/* The list, as a popover anchored under the stepper. The same placement
   method as the product image's URL popover (Phase 126.1f): rendered into
   the dialog, its containing block's origin read back and the offset to the
   anchor applied, so a transformed dialog and a scrolling bottom sheet are
   handled alike. Below the stepper when the list fits, above it when it
   fits there instead, otherwise on the roomier side with the list itself
   shortened to scroll — never past the dialog or the window.

   Focus moves into the list; arrows, Home/End, Page Up/Down and typing a
   letter move the highlight, Enter or Space chooses, and Escape closes it
   with focus back on the name. Tab and Shift+Tab close it without choosing
   and carry on to the next or previous control, as they would from the
   name: there is no focus trap and nothing is skipped (Phase 126.1h). A
   press outside closes it; a press on the dialog's backdrop closes only the
   list, never the editor. */
function CategoryListPopover({ id, categories, value, anchorRef, triggerRef, onPick, onClose }) {
  const { language } = useLanguage();
  const popRef = useRef(null);
  const listRef = useRef(null);
  const [host, setHost] = useState(null);
  const selectedIndex = Math.max(0, categories.findIndex((c) => c.id === value));
  const [active, setActive] = useState(selectedIndex);
  const typed = useRef({ text: "", at: 0 });

  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    setHost(anchor?.closest('[role="dialog"]') || anchor?.closest(".restaurant-theme") || document.body);
  }, [anchorRef]);

  const place = useCallback(() => {
    const pop = popRef.current;
    const list = listRef.current;
    const anchor = anchorRef.current;
    if (!pop || !list || !anchor || !host) return;
    const a = anchor.getBoundingClientRect();
    const hb = host === document.body ? null : host.getBoundingClientRect();
    const edge = 8;
    const gap = 6;
    const minX = Math.max(0, hb ? hb.left : 0) + edge;
    const maxX = Math.min(window.innerWidth, hb ? hb.right : window.innerWidth) - edge;
    const minY = Math.max(0, hb ? hb.top : 0) + edge;
    const maxY = Math.min(window.innerHeight, hb ? hb.bottom : window.innerHeight) - edge;

    const width = Math.min(Math.max(a.width, 220), maxX - minX);
    pop.style.width = `${width}px`;
    pop.style.left = "0px";
    pop.style.top = "0px";
    /* Measured from content, not by trying heights: re-setting max-height
       to find the natural size would clamp the list's scroll position. */
    const chrome = pop.offsetHeight - list.offsetHeight;
    const natural = Math.min(CATEGORY_LIST_MAX, list.scrollHeight) + chrome;
    const below = maxY - (a.bottom + gap);
    const above = a.top - gap - minY;
    let side = "bottom";
    let listMax = CATEGORY_LIST_MAX;
    if (natural > below) {
      if (natural <= above) side = "top";
      else {
        side = below >= above ? "bottom" : "top";
        listMax = Math.max(88, Math.max(below, above) - chrome);
      }
    }
    list.style.maxHeight = `${listMax}px`;
    const height = Math.min(natural, listMax + chrome);
    const origin = pop.getBoundingClientRect();
    const rtl = getComputedStyle(anchor).direction === "rtl";
    let x = rtl ? a.right - width : a.left;
    x = Math.max(minX, Math.min(x, maxX - width));
    let y = side === "bottom" ? a.bottom + gap : a.top - gap - height;
    y = Math.max(minY, Math.min(y, maxY - height));
    pop.dataset.side = side;
    pop.style.left = `${x - origin.left}px`;
    pop.style.top = `${y - origin.top}px`;
  }, [anchorRef, host]);

  useLayoutEffect(() => { place(); }, [place, categories, language]);

  const reveal = useCallback((i) => {
    const list = listRef.current;
    const el = list?.children[i];
    if (!list || !el) return;
    const top = el.offsetTop;
    const bottom = top + el.offsetHeight;
    if (top < list.scrollTop) list.scrollTop = top;
    else if (bottom > list.scrollTop + list.clientHeight) list.scrollTop = bottom - list.clientHeight;
  }, []);

  /* Focus moves in once it is placed, without scrolling anything else. */
  useEffect(() => {
    if (!host) return;
    listRef.current?.focus({ preventScroll: true });
    reveal(selectedIndex);
  }, [host]); // once, on arrival — not again as the highlight moves

  useEffect(() => { reveal(active); }, [active, reveal]);

  useEffect(() => {
    if (!host) return undefined;
    let frame = 0;
    const follow = (e) => {
      if (e?.target instanceof Node && popRef.current?.contains(e.target)) return;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(place);
    };
    const inside = (node) =>
      popRef.current?.contains(node) || triggerRef.current?.contains(node);
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      e.preventDefault();
      onClose(true);
    };
    const onDown = (e) => {
      if (inside(e.target)) return;
      if (e.target instanceof Element && e.target.classList.contains("modal__overlay")) {
        e.stopPropagation();
      }
      onClose(false);
      setTimeout(() => {
        if (!document.activeElement || document.activeElement === document.body) {
          triggerRef.current?.focus({ preventScroll: true });
        }
      }, 0);
    };
    const onFocus = (e) => { if (!inside(e.target)) onClose(false); };

    window.addEventListener("scroll", follow, true);
    window.addEventListener("resize", follow);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("focusin", onFocus, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", follow, true);
      window.removeEventListener("resize", follow);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("mousedown", onDown, true);
      window.removeEventListener("focusin", onFocus, true);
    };
  }, [host, place, onClose, triggerRef]);

  const last = categories.length - 1;
  function onKeyDown(e) {
    const move = (to) => { e.preventDefault(); setActive(Math.max(0, Math.min(last, to))); };
    switch (e.key) {
      case "ArrowDown": move(active + 1); return;
      case "ArrowUp": move(active - 1); return;
      case "Home": move(0); return;
      case "End": move(last); return;
      case "PageDown": move(active + 5); return;
      case "PageUp": move(active - 5); return;
      case "Enter":
        e.preventDefault();
        onPick(categories[active]?.id);
        return;
      case "Tab":
        /* Phase 126.1h — no preventDefault. Closing with refocus puts focus
           back on the name synchronously, inside this keydown, so the
           browser's own Tab (or Shift+Tab) then moves on from the name: to
           the Next arrow or the Previous arrow, or past a disabled one to
           whatever follows. The list sits in a portal at the end of the
           dialog, so letting Tab leave it directly would jump out of the
           form's order. The highlighted row is not chosen. */
        onClose(true);
        return;
      default:
        break;
    }
    if (e.key === " " && !typed.current.text) {
      e.preventDefault();
      onPick(categories[active]?.id);
      return;
    }
    /* Typing a letter goes to the next category whose name starts with
       what has been typed in the last moment. */
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const now = Date.now();
      const text = (now - typed.current.at < 700 ? typed.current.text : "") + e.key.toLocaleLowerCase();
      typed.current = { text, at: now };
      const names = categories.map((c) => getLocalizedText(c.name, language).toLocaleLowerCase());
      for (let k = 0; k <= last; k += 1) {
        const i = (active + (text.length > 1 ? 0 : 1) + k) % categories.length;
        if (names[i].startsWith(text)) { e.preventDefault(); setActive(i); return; }
      }
    }
  }

  if (!host) return null;

  return createPortal(
    <div ref={popRef} className="mm-catpop">
      <ul
        ref={listRef}
        id={id}
        className="mm-catpop__list"
        role="listbox"
        tabIndex={-1}
        aria-labelledby={CATEGORY_LABEL_ID}
        aria-activedescendant={categories[active] ? `${id}-o${active}` : undefined}
        onKeyDown={onKeyDown}
      >
        {categories.map((c, i) => {
          const selected = c.id === value;
          return (
            <li
              key={c.id}
              id={`${id}-o${i}`}
              role="option"
              aria-selected={selected}
              data-active={i === active ? "true" : undefined}
              className="mm-catpop__opt"
              onMouseDown={(e) => e.preventDefault()}
              onMouseMove={() => { if (i !== active) setActive(i); }}
              onClick={() => onPick(c.id)}
            >
              <bdi className="mm-catpop__name">{getLocalizedText(c.name, language)}</bdi>
              {selected && <Check className="mm-catpop__check" size={15} strokeWidth={2.2} aria-hidden="true" />}
            </li>
          );
        })}
      </ul>
    </div>,
    host
  );
}

/* ── Add/Edit item form modal — the big one ──────────────────────────────── */
function MenuItemEditorModal({ item, categories, restaurant, customLabels, onSave, onClose, onRequestDelete }) {
  const { t, language } = useLanguage();
  const isNew = !item.id;

  /* Phase 97.7 §21 — the draft carries each value in whatever shape it is
     stored in, legacy string included. Merely opening a product must not
     rewrite it; the bilingual object is produced by Save and nowhere else.
     Both take part in draftSignature below exactly as before, so dirty state,
     the discard guard and the double-save lock all keep working untouched. */
  const [name, setName] = useState(item.name ?? "");
  const [description, setDescription] = useState(item.description ?? "");
  const [price, setPrice] = useState(item.price != null ? String(item.price) : "");
  const [categoryId, setCategoryId] = useState(item.categoryId || categories[0]?.id || "");
  const [imageUrl, setImageUrl] = useState(item.imageUrl || "");
  /* Phase 126.1f — no sortOrder state. The editor no longer offers the
     position, so it neither reads nor sends it: the payload below omits the
     key, which menuData already treats as "keep the stored value" on edit
     and "next free position in the category" on create. */
  const [isAvailable, setIsAvailable] = useState(item.isAvailable !== false);
  /* Phase 119.0 §7 — ONE authoritative field. isPopular and isFeatured were
     two independent checkboxes that could both be on, which made "what badge
     does this product show" a question only the card could answer. They are
     still WRITTEN on save, derived from this, so nothing downstream that
     reads them breaks — but they are no longer separately editable, so a
     contradictory state can no longer be created.

     Seeded through the shared compatibility rule, so opening a product that
     predates this phase shows the designation it already had. */
  const [promoBadge, setPromoBadge] = useState(() => initialPromoBadge(item));
  const [attributes, setAttributes] = useState(() =>
    Array.isArray(item.attributes) ? item.attributes : []
  );
  /* Which kind of custom label the management modal is open for, or null. */
  const [managingKind, setManagingKind] = useState(null);
  /* Phase 126.1i — the Manage button that opened it, so that closing the
     manager by its X, Escape or the backdrop hands focus back to that button
     rather than dropping it on the page body. */
  const labelManagerOpenerRef = useRef(null);
  function openLabelManager(kind, opener) {
    labelManagerOpenerRef.current = opener || null;
    setManagingKind(kind);
  }
  function closeLabelManager() {
    const opener = labelManagerOpenerRef.current;
    labelManagerOpenerRef.current = null;
    setManagingKind(null);
    if (!opener) return;
    const restore = () => { if (opener.isConnected) opener.focus({ preventScroll: true }); };
    restore();
    /* A press on the backdrop moves focus to the page body after this
       handler has run; put it back once that has happened. */
    setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) restore();
    }, 0);
  }
  const [removableIngredients, setRemovableIngredients] = useState(item.removableIngredients || []);
  const [newIngredient, setNewIngredient] = useState("");
  const [choices, setChoices] = useState(item.choices || []);
  const [paidAddOns, setPaidAddOns] = useState(item.paidAddOns || []);
  /* Phase 126.1d — restaurant-authored product facts for the future AI
     waiter. Seeded through the module's own reader, so a product that
     predates the field opens as "" rather than undefined. */
  const [zaatarKnowledge, setZaatarKnowledge] = useState(() => getZaatarKnowledge(item));
  /* Phase 92 §16 — where the removals and add-ons blocks sit in the guest's
     Item Details sheet. Choice groups carry their own sortOrder on the group
     object; these two kinds have nowhere to put it, so the position lives on
     the product. null means "never configured", which is what lets
     buildCustomizationSections fall back to the shipped defaults and keeps
     an untouched product rendering exactly as it does today. */
  const [removalsSortOrder, setRemovalsSortOrder] = useState(
    item.removalsSortOrder != null ? item.removalsSortOrder : null
  );
  const [addOnsSortOrder, setAddOnsSortOrder] = useState(
    item.addOnsSortOrder != null ? item.addOnsSortOrder : null
  );
  const [error, setError] = useState(null);
  /* Phase 47 — kept separate from `error` so the message can render against
     the price field itself rather than under the item name, which is where
     the shared `error` state is displayed. */
  const [priceError, setPriceError] = useState(null);
  /* Phase 48 — { [groupId]: { max?: code, options?: code } }. Keyed by group
     so every invalid group keeps its own error rather than one shared banner
     losing all but the last problem. */
  const [groupErrors, setGroupErrors] = useState({});
  /* Phase 56 — one entry per invalid customization price, so every bad row
     keeps its own message instead of a single banner showing only the last
     one. Options are keyed by group id + option id, because an option id
     is only unique inside its own group; add-ons are keyed by their own id. */
  const [optionPriceErrors, setOptionPriceErrors] = useState({});
  const [addOnPriceErrors,  setAddOnPriceErrors]  = useState({});

  /* ── Ingredients ──────────────────────────────────────────────────────── */
  function handleAddIngredient() {
    const value = newIngredient.trim();
    /* Compared against each entry's base-language text, so adding "onions"
       twice is still refused once the first one has an Arabic translation. */
    const exists = removableIngredients.some(
      (entry) => getLocalizedText(entry, BASE_CONTENT_LANGUAGE).trim() === value
    );
    if (!value || exists) { setNewIngredient(""); return; }
    setRemovableIngredients([...removableIngredients, value]);
    setNewIngredient("");
  }
  function handleRemoveIngredient(idx) {
    setRemovableIngredients(removableIngredients.filter((_, i) => i !== idx));
  }

  /* ── Choice groups ────────────────────────────────────────────────────── */
  function handleAddChoiceGroup() {
    setChoices([
      ...choices,
      /* Phase 80 — a new group starts optional-single (0..1), the least
         committal rule and the one an existing group with required:false
         normalises to.  is not seeded at all: minSelections is the
         source of truth now. */
      { id: genChoiceGroupId(), name: "", minSelections: 0, maxSelections: 1, options: [] },
    ]);
  }
  /* Phase 114.0 §10 — the names of the groups that would break, ready to be
     dropped into a sentence. An unnamed group still has to be nameable in
     the message, hence the fallback the section bar already uses. */
  function dependentGroupNames(parentGroupId, triggerOptionId) {
    return getDependentGroups(choices, parentGroupId, triggerOptionId).map(
      (g) =>
        getLocalizedText(g.name, language).trim() ||
        t("admin.untitledGroup", "Untitled group")
    );
  }

  function handleRemoveChoiceGroup(groupId) {
    /* §10 — prevented and explained, never silently repaired. Converting the
       dependants to Always Show instead would quietly expose groups the
       manager had deliberately hidden, and a required one among them would
       start blocking checkout for every guest — a far worse outcome than
       being asked to update one setting first. */
    const dependents = dependentGroupNames(groupId);
    if (dependents.length > 0) {
      setBlockedEdit(
        t(
          "admin.visibilityGroupInUse",
          "This group controls when {groups} appears. Update that group's condition before deleting this one."
        ).replace("{groups}", dependents.join(", "))
      );
      return;
    }
    setChoices(choices.filter((g) => g.id !== groupId));
  }
  function handleUpdateChoiceGroup(groupId, patch) {
    setChoices(choices.map((g) => (g.id === groupId ? { ...g, ...patch } : g)));
  }
  function handleAddOption(groupId) {
    setChoices(
      choices.map((g) =>
        g.id === groupId
          ? { ...g, options: [...g.options, { id: genChoiceOptionId(), name: "", price: 0, isAvailable: true }] }
          : g
      )
    );
  }
  function handleRemoveOption(groupId, optionId) {
    /* §10 — the triggering option is the other half of the reference, and
       deleting it breaks a condition exactly as deleting the group would. */
    const dependents = dependentGroupNames(groupId, optionId);
    if (dependents.length > 0) {
      setBlockedEdit(
        t(
          "admin.visibilityOptionInUse",
          "This option controls when {groups} appears. Update that group's condition before deleting this option."
        ).replace("{groups}", dependents.join(", "))
      );
      return;
    }
    setChoices(
      choices.map((g) =>
        g.id === groupId ? { ...g, options: g.options.filter((o) => o.id !== optionId) } : g
      )
    );
  }

  /**
   * Phase 114.0 §11 — switch one group between Always Show and a condition.
   *
   * Passing null returns it to an ordinary group: options, prices, bounds
   * and every other attribute are untouched, and only the reference is
   * dropped, so no stale condition is left behind to be revived by a later
   * edit. Passing the empty pair starts a condition the manager has yet to
   * fill in — a state storage never holds, and one Save refuses, which is
   * what stops an incomplete condition being persisted.
   */
  function setGroupVisibility(group, nextCondition) {
    /* §9B/§10 — a group that already controls another cannot itself become
       conditional: that is the second dependency level this phase does not
       support, and allowing it would leave the dependant's own condition
       evaluating against a parent that may not be on screen. */
    if (nextCondition !== null) {
      const dependents = dependentGroupNames(group.id);
      if (dependents.length > 0) {
        setBlockedEdit(
          t(
            "admin.visibilityParentInUse",
            "This group controls when {groups} appears, so it cannot itself be shown conditionally. Update that group's condition first."
          ).replace("{groups}", dependents.join(", "))
        );
        return;
      }
    }
    /* undefined, not null, for "Always Show" — the draft has to serialise
       the same way the UNTOUCHED product does, or returning a group to
       Always Show and changing nothing else would leave the editor
       permanently flagged as having unsaved changes. JSON.stringify drops an
       undefined value, and a normalized group with no condition has no key
       at all, so the two agree. */
    const value = nextCondition === null ? undefined : nextCondition;
    handleUpdateChoiceGroup(group.id, { visibilityCondition: value });
    revalidateGroupInDraft({ ...group, visibilityCondition: value });
  }

  /* Re-judge ONE group against the whole draft and update only its own
     entry. Lifted out of the group card in Phase 114.0 because the
     visibility controls need it too, and because a condition can only be
     judged with the sibling groups in hand — the single-group list the card
     used to pass would have reported every parent as missing. */
  function revalidateGroupInDraft(patchedGroup) {
    const draftGroups = choices.map((g) => (g.id === patchedGroup.id ? patchedGroup : g));
    const { errors } = validateChoiceGroups(draftGroups);
    setGroupErrors((prev) => {
      const next = { ...prev };
      if (errors[patchedGroup.id]) next[patchedGroup.id] = errors[patchedGroup.id];
      else delete next[patchedGroup.id];
      return next;
    });
  }
  function handleUpdateOption(groupId, optionId, patch) {
    setChoices(
      choices.map((g) =>
        g.id === groupId
          ? { ...g, options: g.options.map((o) => (o.id === optionId ? { ...o, ...patch } : o)) }
          : g
      )
    );
  }

  /* ── Paid add-ons ─────────────────────────────────────────────────────── */
  function handleAddAddOn() {
    setPaidAddOns([...paidAddOns, { id: genAddOnId(), name: "", price: 0 }]);
  }
  function handleRemoveAddOn(addOnId) {
    setPaidAddOns(paidAddOns.filter((a) => a.id !== addOnId));
  }
  function handleUpdateAddOn(addOnId, patch) {
    setPaidAddOns(paidAddOns.map((a) => (a.id === addOnId ? { ...a, ...patch } : a)));
  }

  /* ── Phase 56 — clearing a customization price error ──────────────────
     Deliberately one-directional: a keystroke can CLEAR a price error but
     never raise one. Errors are introduced only by a Save attempt, so a
     manager halfway through typing "1." — momentarily invalid — is not
     interrupted, while a corrected field stops complaining the instant it
     becomes valid. Each row clears only its own key, so fixing one price
     leaves the other invalid rows flagged. */
  function clearOptionPriceError(groupId, optionId, nextValue) {
    if (parseChoiceOptionPrice(nextValue) === null) return;
    const key = optionErrorKey(groupId, optionId);
    setOptionPriceErrors((prev) => {
      if (!prev[key]) return prev;
      const next = { ...prev };
      delete next[key];
      return next;
    });
  }
  function clearAddOnPriceError(addOnId, nextValue) {
    if (parseAddOnPrice(nextValue) === null) return;
    setAddOnPriceErrors((prev) => {
      if (!prev[addOnId]) return prev;
      const next = { ...prev };
      delete next[addOnId];
      return next;
    });
  }

  /* ── Phase 55 — unsaved-changes guard ──────────────────────────────────
     This editor can hold dozens of fields across nested choice groups and
     add-ons, and every dismissal path used to close it instantly, so a
     mis-aimed click on the backdrop threw the lot away without a word.

     Dirtiness is decided by serialising the whole draft and comparing it
     with the FIRST serialisation of this mount. Capturing the baseline from
     the state itself, rather than rebuilding it from `item`, is what keeps
     it honest: on the first render the state IS the initial values, so the
     two can never drift apart as fields are added, and the normalisation
     the form applies (stored numbers becoming input strings) is already
     baked into both sides. Opening a product and touching nothing therefore
     cannot register as dirty.

     Covers everything editable, nested structures included — a renamed
     choice option or a flipped Required toggle counts exactly like a
     changed product name. */
  const draftSignature = JSON.stringify({
    name, description, price, categoryId, imageUrl,
    isAvailable, promoBadge, attributes,
    removableIngredients, choices, paidAddOns,
    /* §28 — reordering customization sections is a real edit, so it has to
       arm the unsaved-changes guard like any other. */
    removalsSortOrder, addOnsSortOrder,
    /* Phase 126.1d — and so is writing what Zaatar should know. */
    zaatarKnowledge,
  });
  const initialSignature = useRef(null);
  if (initialSignature.current === null) initialSignature.current = draftSignature;
  const isDirty = draftSignature !== initialSignature.current;

  const [showDiscard, setShowDiscard] = useState(false);
  /* Phase 114.0 §10 — the explanation shown when an edit is REFUSED because
     another group depends on what it would remove or move. Holds the
     sentence, not a flag, because every refusal names the group that has to
     be updated first — a bare "you can't do that" would leave the manager
     hunting for which of their groups objected. */
  const [blockedEdit, setBlockedEdit] = useState(null);

  /* ── Phase 92 §23 — one save per press ────────────────────────────────
     The write is synchronous today, so two clicks landing in the same tick
     both reached onSave: on an existing product that was a harmless double
     write, but on a NEW one it called createMenuItem twice and produced two
     products from one press. Nothing prevented it.

     The ref is the actual guard — state updates are batched and a second
     click in the same tick would still read the old isSaving. The state
     exists only so the button can show it is busy, which matters the moment
     this stops being synchronous. */
  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  const mountedRef = useRef(true);
  useEffect(() => () => { mountedRef.current = false; }, []);

  /* ── Phase 115.0 §14 — images uploaded during THIS editing session ──────
     An upload has to be written to IndexedDB at the moment it is chosen,
     because the draft needs a reference to point at. That means a manager
     who uploads three images before settling on the third has left two
     behind, and abandoning the editor entirely leaves all three.

     Only refs created here are ever released. An image that was already
     saved against this product is never touched, even when it is replaced:
     nothing in this editor can prove that no OTHER product points at the
     same asset, and deleting a picture that is still in use somewhere is not
     recoverable, while leaving a replaced one behind costs some bytes. */
  const createdImageRefs = useRef([]);
  /* Phase 126.1f — the rail, for the preview fit above. */
  const railRef = useRef(null);
  usePreviewFit(railRef);
  function releaseUnusedImages(keepRef) {
    const orphans = createdImageRefs.current.filter((ref) => ref !== keepRef);
    /* Emptied, NOT re-seeded with keepRef. Putting the surviving reference
       back would make an image that is now SAVED eligible for deletion by a
       later release in the same session — the one case this must never do,
       because by then another product may point at it too. The list means
       "uploaded here and not yet committed", and once something is
       committed it leaves the list for good. */
    createdImageRefs.current = [];
    /* Fire and forget: a leftover image is not worth blocking a save or a
       close on, and a failed cleanup costs storage rather than correctness. */
    for (const ref of orphans) deleteImageAsset(ref);
  }

  /* Every dismissal path — X, overlay, Escape and Cancel — comes through
     here, because this component owns both the Modal and its footer. A clean
     form closes straight away; only unsaved work is worth interrupting for.

     The showDiscard check is what keeps Escape sane while the confirmation
     is open: both modals listen on window, so one keypress reaches both.
     Returning early lets the confirmation close on its own without this
     handler immediately reopening it. */
  function handleRequestClose() {
    if (showDiscard) return;
    if (isDirty) { setShowDiscard(true); return; }
    onClose();
  }

  /* ── Phase 59 — protect this draft from navigation started elsewhere ────
     The Phase 55 guard covers this modal's own four dismissal paths, but it
     cannot see a click on the staff-call alert's "View Call" up in
     AdminLayout: that sets adminPage, which unmounts this whole screen and
     takes the draft with it silently.

     Registering here closes that hole without the alert needing to know
     anything about products. A clean draft declines the guard and navigation
     proceeds untouched; a dirty one opens the very same "Discard changes?"
     dialog, with the pending navigation parked until the Admin answers —
     Discard Changes goes, Keep Editing stays and the draft survives.

     Registered only while the editor is mounted, and only meaningful while
     it is dirty. */
  const pendingNavRef = useRef(null);

  useEffect(() => {
    return registerNavigationGuard((proceed) => {
      if (!isDirty) return false; // nothing to lose — let it through

      /* Phase 60 — first intent wins. If a destination is already parked,
         a second click while the dialog is open is ignored rather than
         silently retargeting the answer the Admin is in the middle of
         giving: they read "Discard changes?" having asked for Overview, so
         Discard must go to Overview. Choosing Keep Editing clears the park,
         after which a different destination is accepted normally. Read from
         a ref, not state, so it is never a render behind. */
      if (pendingNavRef.current) return true;

      pendingNavRef.current = proceed;
      setShowDiscard(true);
      return true; // this dialog owns the decision now
    },
    /* Phase 79.3 — hand the editor's existing draft-signature dirtiness to
       the shared layer, which uses it (and only it) to arm the browser-exit
       warning. The signature comparison above is unchanged. */
    isDirty);
  }, [isDirty]);

  /* Both discard-dialog outcomes funnel through here so a parked navigation
     can never be left dangling: discarding runs it, keeping clears it. */
  function resolveDiscard(discard) {
    setShowDiscard(false);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;

    if (!discard) return; // Keep Editing — draft, errors and editor all stay

    /* §13/§14 — discarding means the product keeps the image it was saved
       with, so every image uploaded during this session is now unreachable
       and is released. The SAVED image is not in this list and is therefore
       untouched, which is exactly what "the original image remains" means. */
    releaseUnusedImages(null);

    /* Phase 60 — close first, then navigate, in that order and once only.
       Closing unmounts this modal and unregisters the guard, so the parked
       proceed cannot be re-intercepted on its way out. It also covers the
       case where the destination is the page already showing (clicking
       "Menu" from Menu): nothing would unmount, and without this the editor
       would sit there still holding the draft the Admin just discarded. */
    onClose();
    if (pending) pending();
  }


  async function handleSubmit() {
    /* Before validation, so a double press cannot even re-run the checks. */
    if (savingRef.current) return;
    if (!hasLocalizedText(name)) { setError(t("admin.nameRequiredAnyLanguage", "Enter a name in at least one language.")); return; }
    if (!categoryId) { setError(t("admin.productCategoryRequired", "Please choose a category.")); return; }

    /* Phase 47 — the save is abandoned before onSave, so nothing is written
       and every other field the manager filled in stays exactly as typed;
       the editor simply stays open with the price flagged. */
    const parsedPrice = parseProductPrice(price);
    if (parsedPrice === null) {
      setPriceError(t("admin.productPriceInvalid", "Enter a valid price greater than 0."));
      /* Bring the field into view — the editor is a tall scrolling modal and
         the price row can easily be off-screen when Save is pressed. */
      focusEditorField(PRICE_FIELD_ID);
      return;
    }

    /* Phase 48 — every named group must be orderable before anything is
       written. All invalid groups are marked at once so fixing one does not
       hide the next; focus goes to the first, in display order. */
    const groupCheck = validateChoiceGroups(choices);
    if (!groupCheck.ok) {
      setGroupErrors(groupCheck.errors);
      const bad = groupCheck.errors[groupCheck.firstInvalidGroupId];
      /* Focus the field that is actually wrong. focus() makes the browser
         reveal it inside the modal's own scroll container, which is why this
         does not need scrollIntoView (that would also move the page behind
         the editor). */
      /* Phase 80 — min is checked before max so a group failing both lands on
         the field a manager reads first. The options error still falls
         through to the group name, which is where its message renders. */
      const targetId = bad.min
        ? groupMinFieldId(groupCheck.firstInvalidGroupId)
        : bad.max
        ? groupMaxFieldId(groupCheck.firstInvalidGroupId)
        /* Phase 114.0 — the condition's own control, so a save blocked on a
           broken dependency lands on the setting that is wrong rather than
           on the group name, where its message does not appear. */
        : bad.visibility
        ? groupVisFieldId(groupCheck.firstInvalidGroupId)
        : groupNameFieldId(groupCheck.firstInvalidGroupId);
      focusEditorField(targetId);
      return;
    }

    /* Phase 56 — last of the three price/structure checks, so Phase 47 and
       Phase 48 keep judging first and their behaviour is untouched. Every
       invalid customization price is marked in one pass; focus goes to the
       first in document order (options before add-ons, as displayed). */
    const priceCheck = validateCustomizationPrices(choices, paidAddOns);
    if (!priceCheck.ok) {
      setOptionPriceErrors(priceCheck.optionErrors);
      setAddOnPriceErrors(priceCheck.addOnErrors);
      focusEditorField(priceCheck.firstInvalidFieldId);
      return;
    }

    /* Every validation gate above returns early, so reaching here means the
       draft is good and a write is genuinely about to happen — which is the
       only point at which blocking further presses is correct. Flagging on
       entry instead would leave the editor stuck after a failed validation.

       await + finally so this still behaves when onSave becomes a request:
       an awaited promise keeps the lock for the whole round trip, and a
       rejection releases it instead of freezing the button forever. */
    savingRef.current = true;
    setIsSaving(true);
    try {
      await onSave({
      name: trimLocalizedText(name),
      description: trimLocalizedText(description),
      /* Already a validated finite Number > 0 — storage shape is unchanged. */
      price: parsedPrice,
      categoryId,
      imageUrl: imageUrl.trim(),
      isAvailable,
      /* Phase 119.0 §7 — the authoritative field, plus the legacy pair kept
         coherent with it rather than left to drift. A product badged
         "Best Seller" has neither flag set, which is correct: it is not
         Popular and it is not Featured, and any consumer still reading the
         old booleans gets a true answer instead of a stale one. */
      promoBadge,
      attributes,
      isPopular: promoBadge === "popular",
      isFeatured: promoBadge === LEGACY_FEATURED.id,
      removableIngredients,
      /* §12 — one effective source. imageUrl carries either a hosted URL or
         an "asset:<id>" reference, never both and never a merged value. */
      /* §16 — undefined rather than null when never configured, so the data
         layer leaves the stored value alone instead of writing a position
         nobody chose. */
      removalsSortOrder: removalsSortOrder == null ? undefined : removalsSortOrder,
      addOnsSortOrder: addOnsSortOrder == null ? undefined : addOnsSortOrder,
      /* Phase 126.1d — written when there is text, or when the product
         already carried the field (so clearing it is saved as ""). A product
         that never had it and still has nothing to say is saved without it:
         undefined is dropped by the data layer's JSON write, so its stored
         shape is exactly the one it had before this phase. */
      zaatarKnowledge:
        normalizeZaatarKnowledge(zaatarKnowledge) ||
        (Object.prototype.hasOwnProperty.call(item, ZAATAR_KNOWLEDGE_FIELD) ? "" : undefined),
      // Drop any choice group left with an empty name, or an option left with
      // an empty name — a half-filled row shouldn't silently save as blank.
      //
      // Phase 48: maxSelections is normalised back to a Number here. The
      // field now holds the raw string while editing (so invalid input can be
      // judged instead of silently coerced), but storage keeps the numeric
      // shape the customer modal and Phase 37 already expect. Spreading `g`
      // and the untouched option objects preserves every existing group and
      // option id, which Phase 37's cart matching depends on.
      choices: choices
        .filter((g) => hasLocalizedText(g.name))
        .map((g) => ({
          ...g,
          name: trimLocalizedText(g.name),
          /* Phase 80 — both bounds become Numbers here, and the legacy
             `required` flag is dropped rather than written back, so a saved
             product carries exactly one description of its rule. */
          required: undefined,
          minSelections: parseSelectionBound(g.minSelections, { min: 0 }) ?? 0,
          maxSelections: parseSelectionLimit(g.maxSelections),
          /* Phase 114.0 §11/§13 — resolved on the way out. A sound condition
             is written as two stable ids and nothing else; Always Show is
             written as undefined, which JSON drops, so the saved product
             carries no empty condition object and a group that never had one
             is byte-identical to how it saved before this phase (§14).

             Reaching here means validateChoiceGroups already approved the
             condition, so this normalises rather than decides. */
          visibilityCondition: normalizeVisibilityCondition(g.visibilityCondition) ?? undefined,
          /* Phase 56: prices become Numbers here for the same reason
             maxSelections does — the row holds the raw string while editing
             so invalid input can be judged, and storage keeps the numeric
             shape the customer modal and Phase 37 expect. Spreading the
             existing option object preserves its id. */
          options: g.options
            .filter((o) => hasLocalizedText(o.name))
            .map((o) => ({
              ...o,
              name: trimLocalizedText(o.name),
              price: parseChoiceOptionPrice(o.price),
              /* Persisted with the option it belongs to (§10) — there is no
                 separate availability store to fall out of step with. */
              isAvailable: o.isAvailable !== false,
            })),
        })),
      paidAddOns: paidAddOns
        .filter((a) => hasLocalizedText(a.name))
        .map((a) => ({ ...a, name: trimLocalizedText(a.name), price: parseAddOnPrice(a.price) })),
      });
      /* §14 — the write succeeded, so the draft's image is now the product's
         image and every OTHER image uploaded in this session is unreachable.
         Released only here, against what was actually persisted, so a failed
         save never costs the manager the picture they just chose. */
      releaseUnusedImages(imageUrl.trim());
    } finally {
      savingRef.current = false;
      /* A successful save unmounts this editor, so only touch state if the
         component is still mounted. */
      if (mountedRef.current) setIsSaving(false);
    }
  }

  /* ── Phase 92 §16/§18 — configurable customization order ──────────────
     The guest's Item Details sheet has rendered customization sections from
     data since Phase 85: buildCustomizationSections reads item.removalsSortOrder,
     each group's own sortOrder and item.addOnsSortOrder, and sorts all three
     kinds into ONE sequence so they can interleave. Nothing in Admin ever
     wrote those numbers, so the capability existed and was unreachable — the
     order a guest saw was whatever the defaults produced.

     This calls the very same function the guest's sheet calls, rather than
     re-deriving the order here. That is the whole point: if these two ever
     disagreed, the Admin would be arranging one order and the guest reading
     another, which is exactly what §18 forbids.

     The placeholder arrays force the removals and add-ons sections to be
     present even when empty — buildCustomizationSections drops empty ones
     because a guest should not see an empty heading, but a manager still has
     to be able to position a block before filling it. The bodies rendered
     below are the real (possibly empty) ones. */
  /* ── Phase 108.1 §2/§3 — two customization concepts, not three ──────────

     Paid add-ons and choice groups were two ways to author the same thing:
     an extra the guest picks and pays for. A choice group already expresses
     everything a paid add-on could (bilingual names, a price delta per
     option, availability) AND adds the rules add-ons never had, so the
     standalone add-ons editor was a second, weaker authoring path.

     Passing an EMPTY add-ons array is the whole removal: buildCustomization-
     Sections only emits an add-ons section when there are add-ons to show, so
     the section simply stops being produced. Nothing is deleted.

     §37/§38 — WHAT HAPPENS TO EXISTING DATA. paidAddOns is NOT an editor-only
     concept: menuPricing.js prices it, cartValidation.js validates cart lines
     against it, choiceRules.js reads it and ten seeded products carry real
     add-ons. So the data is left exactly where it is. `paidAddOns` stays in
     this component's state, stays in draftSignature, and is written back
     unchanged by Save — a legacy product edited today keeps every add-on it
     had, and the guest sheet keeps rendering and pricing them as before.

     What is removed is only the ADMIN authoring surface, which is what §3
     asks for. No conversion is attempted: rewriting add-ons into a choice
     group would change which code path prices them for products that are
     live, and §37 rules out irreversible assumptions. A manager who still
     has legacy add-ons sees them named in a read-only notice below (§40), so
     nothing is hidden, and new products author extras as choice groups. */
  const editorSections = useMemo(
    () =>
      buildCustomizationSections(
        {
          removableIngredients: ["__section_placeholder__"],
          removalsSortOrder,
          choices,
          addOnsSortOrder,
        },
        []
      ),
    [removalsSortOrder, choices, addOnsSortOrder]
  );

  /* Swap one section with its neighbour, then renumber EVERY section from the
     resulting arrangement. Renumbering all of them, rather than editing the
     two that moved, is what stops a product accumulating a half-configured
     mix of stored numbers and defaults — after any move the stored order is
     complete and describes exactly what is on screen.

     Spacing of 10 leaves room for a future drag-to-position to land between
     two sections without renumbering, and keeps these values clear of the
     100/200/300 defaults so a configured product is recognisable as such. */
  function moveCustomizationSection(index, direction) {
    const target = index + direction;
    if (target < 0 || target >= editorSections.length) return;
    const arranged = [...editorSections];
    [arranged[index], arranged[target]] = [arranged[target], arranged[index]];

    /* Phase 114.0 §8/§10 — a controlling group must stay ABOVE the groups it
       reveals. The move is judged on the arrangement it WOULD produce and
       refused before any state is written, so a blocked reorder leaves the
       product exactly as it was rather than saving a position and then
       complaining about it. Only choice sections can carry a condition;
       removals and add-ons move freely. */
    const positionOf = {};
    arranged.forEach((sec, i) => {
      if (sec.kind === "choice") positionOf[sec.group.id] = i;
    });
    for (const sec of arranged) {
      if (sec.kind !== "choice") continue;
      const condition = normalizeVisibilityCondition(sec.group.visibilityCondition);
      if (!condition) continue;
      const parentAt = positionOf[condition.parentGroupId];
      if (parentAt === undefined || parentAt <= positionOf[sec.group.id]) continue;
      const parent = choices.find((g) => g.id === condition.parentGroupId);
      setBlockedEdit(
        t(
          "admin.visibilityOrderBlocked",
          "{group} appears only when an option in {parent} is selected, so {parent} must stay above it."
        )
          .replace(/\{group\}/g, sectionLabel(sec))
          .replace(
            /\{parent\}/g,
            (parent && getLocalizedText(parent.name, language).trim()) ||
              t("admin.untitledGroup", "Untitled group")
          )
      );
      return;
    }

    let nextRemovals = removalsSortOrder;
    let nextAddOns = addOnsSortOrder;
    const groupOrder = {};
    arranged.forEach((sec, i) => {
      const position = (i + 1) * 10;
      if (sec.kind === "removals") nextRemovals = position;
      else if (sec.kind === "addOns") nextAddOns = position;
      else groupOrder[sec.group.id] = position;
    });
    setRemovalsSortOrder(nextRemovals);
    setAddOnsSortOrder(nextAddOns);
    setChoices((prev) =>
      prev.map((g) => (groupOrder[g.id] != null ? { ...g, sortOrder: groupOrder[g.id] } : g))
    );
  }

  const sectionLabel = (sec) =>
    sec.kind === "removals"
      ? t("admin.removableIngredientsLabel", "Removable ingredients")
      : sec.kind === "addOns"
      ? t("admin.paidAddOns", "Paid add-ons")
      : getLocalizedText(sec.group.name, language).trim() || t("admin.untitledGroup", "Untitled group");

  /* Phase 92 §16/§17 — the choice-group card, lifted out of the JSX so the
     editor can emit each group wherever the configured customization order
     puts it rather than always in array order. The body is unchanged from
     Phase 80; only its wrapper moved. */
  const renderChoiceGroupCard = (group) => {
          /* Phase 48 — this group's outstanding problems, if any. */
          const gErr = groupErrors[group.id] || {};
          const maxErrorText =
            gErr.max === "invalid"
              ? t("admin.maxSelectionsInvalid", "Enter a valid selection limit.")
              : gErr.max === "tooHigh"
              ? t("admin.maxSelectionsTooHigh", "Selection limit cannot exceed the number of options.")
              : gErr.max === "minAboveMax"
              ? t("admin.minAboveMax", "Maximum cannot be lower than the minimum.")
              : null;
          const optionsErrorText =
            gErr.options === "requiredNeedsOption"
              ? t("admin.requiredGroupNeedsOption", "Required groups must have at least one option.")
              : gErr.options === "needsOption"
              ? t("admin.groupNeedsOption", "Add at least one option, or remove this group.")
              : gErr.options === "notEnoughAvailable"
              ? t(
                  "admin.notEnoughAvailableOptions",
                  "Not enough available options to meet the minimum. Mark more options available or lower the minimum."
                )
              : null;
          /* Phase 80 — min has its own message, and the min>max case is
             reported against max so it sits beside the field most likely to
             be wrong. */
          const minErrorText =
            gErr.min === "invalid"
              ? t("admin.minSelectionsInvalid", "Enter a valid minimum (0 or more).")
              : null;

          /* ── Phase 114.0 §4/§6/§9 — conditional visibility ──────────────
             The RAW field is what the radio reads, not the normalized one:
             an object that is present but still half-filled is "the manager
             chose Show Conditionally and has not finished", which must keep
             the second state selected and its two dropdowns on screen.
             Normalizing here would snap the control back to Always Show the
             moment it was touched. */
          const rawCondition = group.visibilityCondition;
          const isConditional = rawCondition != null;
          const conditionParentId = rawCondition?.parentGroupId || "";
          const conditionOptionId = rawCondition?.triggerOptionId || "";

          const eligibleParents = getEligibleParentGroups(choices, group.id);
          /* A stored condition may point at a group that is no longer
             offered — it was renamed to nothing, or it became conditional
             through some path this editor does not take. Keeping it in the
             list means the manager SEES what the group currently depends on
             instead of an empty select, and the validation below says what
             is wrong with it. */
          const storedParent = choices.find((g) => g.id === conditionParentId);
          const parentChoices =
            storedParent && !eligibleParents.some((g) => g.id === storedParent.id)
              ? [storedParent, ...eligibleParents]
              : eligibleParents;
          /* §6 — only the chosen parent's own options, so an option from an
             unrelated group is not selectable in the first place. */
          const triggerChoices = (storedParent?.options || []).filter((o) =>
            hasLocalizedText(o.name)
          );

          const visibilityErrorText =
            gErr.visibility === CONDITION_ISSUE.INCOMPLETE
              ? t(
                  "admin.visibilityIncomplete",
                  "Choose both a group and an option, or set this group to Always Show."
                )
              : gErr.visibility === CONDITION_ISSUE.PARENT_MISSING
              ? t(
                  "admin.visibilityParentMissing",
                  "The group this depends on is no longer available. Choose another, or set this group to Always Show."
                )
              : gErr.visibility === CONDITION_ISSUE.PARENT_CONDITIONAL
              ? t(
                  "admin.visibilityParentConditional",
                  "A group that already appears conditionally cannot control another group."
                )
              : gErr.visibility === CONDITION_ISSUE.OPTION_MISSING
              ? t(
                  "admin.visibilityOptionMissing",
                  "The option this depends on no longer exists in that group. Choose another option."
                )
              : gErr.visibility === CONDITION_ISSUE.SELF
              ? t("admin.visibilitySelf", "A group cannot depend on itself.")
              : gErr.visibility === CONDITION_ISSUE.PARENT_AFTER
              ? t(
                  "admin.visibilityParentAfter",
                  "The controlling group must appear before this one."
                )
              : null;

          /* §8 — derived, never stored, so it always describes the two fields
             as they currently stand. */
          const normalizedRule = {
            minSelections: parseSelectionBound(group.minSelections, { min: 0 }) ?? 0,
            maxSelections: parseSelectionBound(group.maxSelections, { min: 1 }) ?? 1,
          };
          const groupRequired = normalizedRule.minSelections >= 1;
          const groupRuleDesc = describeGroupRule(normalizedRule);
          const groupRuleText =
            groupRuleDesc.kind === "optional"
              ? t("admin.ruleOptionalSingle", "Guests may choose one, or none.")
              : groupRuleDesc.kind === "single"
              ? t("admin.ruleExactlyOne", "Guests must choose exactly one.")
              : groupRuleDesc.kind === "upTo"
              ? t("admin.ruleUpTo", "Guests may choose up to {n}.").replace("{n}", groupRuleDesc.max)
              : groupRuleDesc.kind === "exactly"
              ? t("admin.ruleExactly", "Guests must choose exactly {n}.").replace("{n}", groupRuleDesc.min)
              : t("admin.ruleRange", "Guests must choose between {min} and {max}.")
                  .replace("{min}", groupRuleDesc.min)
                  .replace("{max}", groupRuleDesc.max);

          /* Re-run validation for THIS group after any edit to it, so a fixed
             group clears immediately and a still-broken one keeps its message
             — without touching the other groups' errors. */
          /* Phase 114.0 — now judged against the whole draft rather than
             against a one-element list, because a condition is a statement
             about the product. Still writes only THIS group's entry, so a
             fixed group clears immediately and the other groups' messages
             are left exactly where they were. */
          const revalidateGroup = revalidateGroupInDraft;

          return (
          <Card key={group.id} className={`mm-group-card ${gErr.max || gErr.options || gErr.visibility ? "mm-group-card--invalid" : ""}`}>
            {/* §7/§12 — the group name is the group's identity, so it gets a
                row of its own with both languages side by side and a divider
                beneath it separating identity from options. */}
            <div className="mm-bi-row mm-bi-row--group">
              <LocalizedField
                id={groupNameFieldId(group.id)}
                label={t("admin.groupName", "Group name")}
                value={group.name}
                error={optionsErrorText}
                compact
                inline
                stablePair
                onChange={(next) => {
                  handleUpdateChoiceGroup(group.id, { name: next });
                  revalidateGroup({ ...group, name: next });
                }}
              />
            </div>

            {/* Phase 80 — the rule, as two numbers. The Required checkbox is
                gone: it and a minimum are the same statement, and keeping both
                editable is how a product ends up flagged required with a
                minimum of zero. Required is now shown, not set — see the
                summary line below. */}
            <div className="mm-row-2">
              <Input
                id={groupMinFieldId(group.id)}
                label={t("admin.minSelections", "Min selections")}
                type="number"
                min="0"
                step="1"
                value={group.minSelections}
                error={minErrorText}
                aria-invalid={minErrorText ? "true" : undefined}
                onChange={(e) => {
                  handleUpdateChoiceGroup(group.id, { minSelections: e.target.value });
                  revalidateGroup({ ...group, minSelections: e.target.value });
                }}
              />
              <Input
                id={groupMaxFieldId(group.id)}
                label={t("admin.maxSelections", "Max selections")}
                type="number"
                min="1"
                step="1"
                /* Phase 48 — the raw string is kept in state now. Coercing
                   here with `parseInt(v) || 1` was what made "", "0", "abc"
                   and "1.5" all silently become 1 before anything could
                   check them. */
                value={group.maxSelections}
                error={maxErrorText}
                aria-invalid={maxErrorText ? "true" : undefined}
                onChange={(e) => {
                  handleUpdateChoiceGroup(group.id, { maxSelections: e.target.value });
                  revalidateGroup({ ...group, maxSelections: e.target.value });
                }}
              />
            </div>

            {/* §8 — a read-only reading of what those two numbers mean, in the
                same words the guest will see. Not a second setting: there is
                nothing here to edit, so it cannot diverge from the fields
                above it. */}
            <p className="mm-group-rule">
              <span className="mm-group-rule__badge">
                {groupRequired
                  ? t("common.required", "Required")
                  : t("common.optional", "Optional")}
              </span>
              <span className="mm-group-rule__text">{groupRuleText}</span>
            </p>

            {/* ── Phase 114.0 §4/§7 — ONE extra property, not a rule builder.
                Native radios in a fieldset, the same construction the
                Accepting Orders control uses: the group role, arrow-key
                navigation and the announced selected state all come from the
                platform, and the choice is never conveyed by colour alone
                (§32) because each mode says its own name.

                The vocabulary is deliberately plain — "when should this
                group appear", "show this group when" — with no dependency,
                predicate or reference language anywhere in it (§7). */}
            <fieldset className="mm-vis">
              <legend className="mm-vis__legend">
                {t("admin.visibilityLabel", "When should this group appear?")}
              </legend>
              <div className="mm-vis__modes">
                <label className={`mm-vis__mode ${!isConditional ? "mm-vis__mode--active" : ""}`}>
                  <input
                    type="radio"
                    className="mm-vis__input"
                    name={`mm-vis-${group.id}`}
                    checked={!isConditional}
                    onChange={() => setGroupVisibility(group, null)}
                  />
                  <span className="mm-vis__mode-label">
                    {t("admin.visibilityAlways", "Always Show")}
                  </span>
                </label>
                <label
                  className={`mm-vis__mode ${isConditional ? "mm-vis__mode--active" : ""} ${
                    !isConditional && parentChoices.length === 0 ? "mm-vis__mode--disabled" : ""
                  }`}
                >
                  <input
                    id={groupVisFieldId(group.id)}
                    type="radio"
                    className="mm-vis__input"
                    name={`mm-vis-${group.id}`}
                    checked={isConditional}
                    /* §8 — with nothing above it to depend on, the second
                       mode is unreachable rather than reachable-and-broken,
                       and the line below says why. The editor is never left
                       in a state it cannot be saved from. */
                    disabled={!isConditional && parentChoices.length === 0}
                    onChange={() =>
                      setGroupVisibility(group, { parentGroupId: "", triggerOptionId: "" })
                    }
                  />
                  <span className="mm-vis__mode-label">
                    {t("admin.visibilityConditional", "Show Conditionally")}
                  </span>
                </label>
              </div>

              {!isConditional && parentChoices.length === 0 && (
                <p className="mm-vis__hint">
                  {t(
                    "admin.visibilityNoParent",
                    "Add a choice group above this one to make this group appear conditionally."
                  )}
                </p>
              )}

              {isConditional && (
                <>
                  <p className="mm-vis__hint">
                    {t(
                      "admin.visibilityHint",
                      "Show this group only when a specific option is selected in another group."
                    )}
                  </p>
                  <div className="mm-row-2 mm-vis__fields">
                    <label className="field">
                      <span className="field__label">
                        {t("admin.visibilityParentGroup", "Choice group")}
                      </span>
                      <select
                        className="mm-select mm-select--full"
                        value={conditionParentId}
                        aria-invalid={visibilityErrorText ? "true" : undefined}
                        onChange={(e) => {
                          /* Changing the parent clears the trigger: an
                             option from the previous group is not an answer
                             to this one, and carrying it over is exactly
                             §9C. The manager picks again from the new list. */
                          const next = {
                            parentGroupId: e.target.value,
                            triggerOptionId: "",
                          };
                          handleUpdateChoiceGroup(group.id, { visibilityCondition: next });
                          revalidateGroup({ ...group, visibilityCondition: next });
                        }}
                      >
                        <option value="">
                          {t("admin.visibilitySelectGroup", "Choose a group")}
                        </option>
                        {parentChoices.map((g) => (
                          <option key={g.id} value={g.id}>
                            {getLocalizedText(g.name, language).trim() ||
                              t("admin.untitledGroup", "Untitled group")}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="field">
                      <span className="field__label">
                        {t("admin.visibilityTriggerOption", "Selected option")}
                      </span>
                      <select
                        className="mm-select mm-select--full"
                        value={conditionOptionId}
                        disabled={!conditionParentId}
                        aria-invalid={visibilityErrorText ? "true" : undefined}
                        onChange={(e) => {
                          const next = {
                            parentGroupId: conditionParentId,
                            triggerOptionId: e.target.value,
                          };
                          handleUpdateChoiceGroup(group.id, { visibilityCondition: next });
                          revalidateGroup({ ...group, visibilityCondition: next });
                        }}
                      >
                        <option value="">
                          {t("admin.visibilitySelectOption", "Choose an option")}
                        </option>
                        {triggerChoices.map((o) => (
                          <option key={o.id} value={o.id}>
                            {getLocalizedText(o.name, language).trim() ||
                              t("admin.optionName", "Option name")}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  {visibilityErrorText && (
                    <p className="field__hint field__hint--error" role="alert">
                      {visibilityErrorText}
                    </p>
                  )}
                </>
              )}
            </fieldset>

            <div className="mm-options-list">
              {group.options.map((opt) => {
                const optPriceError = !!optionPriceErrors[optionErrorKey(group.id, opt.id)];
                return (
                <div className="mm-option-row" key={opt.id}>
                  {/* Phase 126.1h — the names and the price are one track
                      with dir="ltr", so English stays on the physical left
                      and Arabic on the right in both interface languages:
                      [EN][English] [price] [Arabic][ع]. Only this track is
                      fixed; the row around it, its error and its delete
                      button keep the interface's direction and mirror.
                      §8/§9 — the field is inline, so its two language rows
                      are grid items of the track and the price is ordered
                      BETWEEN them; DOM order (EN, AR, price) is unchanged. */}
                  <div className="mm-option-row__names" dir="ltr">
                    <LocalizedField
                      value={opt.name}
                      placeholder={contentPlaceholders("admin.optionName", "Option name")}
                      compact
                      inline
                      onChange={(next) => {
                        handleUpdateOption(group.id, opt.id, { name: next });
                        /* Naming a blank option is what turns an empty group
                           valid, so this is the edit that most often clears
                           the error. */
                        revalidateGroup({
                          ...group,
                          options: group.options.map((o) =>
                            o.id === opt.id ? { ...o, name: next } : o
                          ),
                        });
                      }}
                    />
                    <input
                      id={optionPriceFieldId(group.id, opt.id)}
                      className={`input mm-option-row__price ${optPriceError ? "input--error" : ""}`}
                      type="number"
                      step="0.01"
                      min="0"
                      /* The field has no visible label — it sits in a bare
                         three-column row — so the error below it would other-
                         wise announce against nothing. */
                      aria-label={t("admin.optionExtraPrice", "Extra price")}
                      aria-invalid={optPriceError ? "true" : undefined}
                      /* Phase 56 — the raw string is kept in state now. Coercing
                         here with `parseFloat(v) || 0` is what turned "", "abc"
                         and "-1" into a price before anything could check it,
                         and silently saved "12.5o" as 12.5. */
                      value={opt.price}
                      onChange={(e) => {
                        handleUpdateOption(group.id, opt.id, { price: e.target.value });
                        clearOptionPriceError(group.id, opt.id, e.target.value);
                      }}
                    />
                  </div>
                  {optPriceError && (
                    <p className="field__hint field__hint--error mm-option-row__error" role="alert">
                      {t("admin.optionPriceInvalid", "Enter a valid extra price of 0 or more.")}
                    </p>
                  )}
                  {/* Phase 108.2 §2 — the per-option availability control is
                      gone from the editor. It was the eye toggle Phase 108.1
                      kept; the row is now name, price, name, delete and
                      nothing else.

                      §3 — the DATA is untouched. `isAvailable` is still read
                      from each option, still carried through the draft, still
                      written back by Save, and still honoured by the guest
                      sheet, by cart validation and by this group's own "not
                      enough available options" rule. An option stored sold
                      out stays sold out — there is simply no Admin control
                      for it any more, and nothing replaces it. */}
                  <button
                    type="button"
                    className="mm-icon-btn mm-icon-btn--danger"
                    onClick={() => {
                      handleRemoveOption(group.id, opt.id);
                      /* Removing the last option can invalidate the group. */
                      revalidateGroup({
                        ...group,
                        options: group.options.filter((o) => o.id !== opt.id),
                      });
                    }}
                    aria-label={t("common.remove", "Remove")}
                  >
                    <X size={14} strokeWidth={2.4} />
                  </button>
                </div>
                );
              })}
            </div>
            <div className="mm-group-card__actions">
              <Button type="button" variant="outline" size="sm" onClick={() => handleAddOption(group.id)}>
                {t("admin.addOption", "Add option")}
              </Button>
              <Button
                type="button"
                variant="danger"
                size="sm"
                onClick={() => {
                  handleRemoveChoiceGroup(group.id);
                  /* Drop the removed group's error with it, so a deleted
                     group cannot keep blocking Save from the shadows. */
                  setGroupErrors((prev) => {
                    const next = { ...prev };
                    delete next[group.id];
                    return next;
                  });
                }}
              >
                {t("admin.removeGroup", "Remove group")}
              </Button>
            </div>
          </Card>
          );
  };

  /* Phase 92 §16 — the removals and add-ons editors, lifted out of the JSX
     so they can be emitted at whatever position the configured order gives
     them. Both bodies are unchanged; only their wrapper moved. Their own
     <h4> headings are gone because the section bar above each one now
     carries the label, and two headings for one block read as two blocks. */
  const removalsBody = (
    <>
        {/* Phase 97.7 §16 — an ingredient is merchant-authored text like any
            other, so it needs its second language. A static tag cannot hold
            two editable values, so each entry becomes one compact pair with
            the same remove control it always had. The add row below is
            untouched and still adds in the base language. */}
        <div className="mm-localized-rows">
          {removableIngredients.map((ing, idx) => (
            /* Phase 108.2 §6/§7 — one compact row with both languages side by
               side, matching the density of a choice-group option row.
               `inline` dissolves the field wrapper; Phase 126.1h's
               `stablePair` keeps its two language rows in one dir="ltr" pair
               (English left, Arabic right in both interface languages), and
               the remove button trails the pair in the interface's own
               direction. No price, no availability, no required/min/max — an
               ingredient is just a name the guest may take off. */
            <div className="mm-localized-row" key={`ingredient-${idx}`}>
              <LocalizedField
                value={ing}
                placeholder={contentPlaceholders("admin.ingredientPlaceholder", "e.g. onions")}
                compact
                inline
                stablePair
                onChange={(next) =>
                  setRemovableIngredients(
                    removableIngredients.map((entry, i) => (i === idx ? next : entry))
                  )
                }
              />
              <button
                type="button"
                className="mm-localized-row__remove"
                onClick={() => handleRemoveIngredient(idx)}
                aria-label={t("common.remove", "Remove")}
              >
                <X size={13} strokeWidth={2.4} />
              </button>
            </div>
          ))}
        </div>
        <div className="mm-inline-add">
          <input
            className="input"
            value={newIngredient}
            onChange={(e) => setNewIngredient(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); handleAddIngredient(); } }}
            placeholder={t("admin.ingredientPlaceholder", "e.g. onions")}
          />
          <Button type="button" variant="outline" size="sm" onClick={handleAddIngredient}>
            {t("admin.addIngredient", "Add ingredient")}
          </Button>
        </div>
    </>
  );

  const addOnsBody = (
    <>
        <div className="mm-options-list">
          {paidAddOns.map((addon) => {
            const addOnPriceError = !!addOnPriceErrors[addon.id];
            return (
            <div className="mm-option-row" key={addon.id}>
              <LocalizedField
                value={addon.name}
                placeholder={t("admin.addOnName", "Add-on name")}
                compact
                onChange={(next) => handleUpdateAddOn(addon.id, { name: next })}
              />
              <input
                id={addOnPriceFieldId(addon.id)}
                className={`input mm-option-row__price ${addOnPriceError ? "input--error" : ""}`}
                type="number"
                step="0.01"
                min="0"
                aria-label={t("admin.productPrice", "Price")}
                aria-invalid={addOnPriceError ? "true" : undefined}
                /* Phase 56 — raw string until Save, as above. */
                value={addon.price}
                onChange={(e) => {
                  handleUpdateAddOn(addon.id, { price: e.target.value });
                  clearAddOnPriceError(addon.id, e.target.value);
                }}
              />
              <button
                type="button"
                className="mm-icon-btn mm-icon-btn--danger"
                onClick={() => handleRemoveAddOn(addon.id)}
                aria-label={t("common.remove", "Remove")}
              >
                <X size={14} strokeWidth={2.4} />
              </button>
              {addOnPriceError && (
                <p className="field__hint field__hint--error mm-option-row__error" role="alert">
                  {t("admin.addOnPriceInvalid", "Enter a valid price greater than 0.")}
                </p>
              )}
            </div>
            );
          })}
        </div>
        <Button type="button" variant="outline" size="sm" icon={Plus} onClick={handleAddAddOn}>
          {t("admin.addAddOn", "Add add-on")}
        </Button>
    </>
  );

  return (
    <>
    <Modal
      open
      /* Phase 126.1i — one layer of the editor's dialog family: Escape
         reaches the editor only when nothing it raised is open on top. */
      layered
      onClose={handleRequestClose}
      title={isNew ? t("admin.addProduct", "Add Item") : t("admin.editProduct", "Edit Item")}
      className="modal--editor"
      /* Phase 108.0 §4/§12 — "which product am I in, and how will it look"
         stays answerable from anywhere in a 1859px form. Phase 119.0 §15/§16
         added the controls that change what the preview shows, beside it.

         Phase 126.1 — the same content, moved from the sticky HEADER to the
         shell's `aside` region. On a desktop the dialog is a workspace now:
         the title band spans the top, this becomes a rail down one side, and
         the form is the pane that scrolls. The rail therefore does not need
         to be sticky to stay visible — it is simply not in the thing that
         moves. Below 1024px the shell leaves the two stacked and the rail
         goes back to being sticky, which is the approved 119.0 behaviour
         unchanged.

         Still fixed in character: it does not shrink, collapse or animate on
         scroll, because a region that resizes while you scroll past it is a
         region you cannot aim at.

         Phase 126.1a — the rail is the preview and Availability, and
         nothing else. 126.1 left the badge and attribute pickers up here, so
         the rail still had more content than its height and still had to
         scroll; the card was made sticky inside it to survive that scroll,
         and a sticky card with an opaque background is a card that paints
         over whatever passes beneath it. Measured at 1280x600: the Available
         row and eleven chips were underneath it, plus a 16px band of bare
         surface below the card that read as a stray rectangle. Taking the
         two pickers out of the rail removes the reason the rail scrolled,
         which removes the reason the card was sticky, which removes the
         artifact — rather than painting over it. The pickers are now a
         Product Labels section in the form, where they describe the product
         alongside everything else that does. */
      aside={
        <div className="mm-top" ref={railRef}>
          <ProductMiniPreview
            name={name}
            description={description}
            price={price}
            imageUrl={imageUrl}
            isAvailable={isAvailable}
            promoBadge={promoBadge}
            attributes={attributes}
            customLabels={customLabels}
            isNew={isNew}
          />
          {/* §16 — the same control, the same wording and the same
              semantics it had two sections down; only its position changed.
              Nothing about availability was redefined here.

              Phase 119.2 — back at the top of this column after 119.1 moved
              it beside the dialog title. The owner reviewed both and chose
              this one.

              Phase 126.1a — now the ONLY control in the rail. Availability
              is the one property the preview visibly answers: the card
              beside it greys out and shows its unavailable badge the moment
              this is unticked, so the two belong together and nothing else
              does. It is rendered here once and nowhere else. */}
          <label className="mm-toggle-row mm-toggle-row--primary">
            <input
              type="checkbox"
              checked={isAvailable}
              onChange={(e) => setIsAvailable(e.target.checked)}
            />
            <span>{t("admin.available", "Available")}</span>
          </label>
        </div>
      }
      /* Phase 119.1 §4/§5/§6 — Save alone, and no bar behind it.
         Cancel is gone from HERE only. It was never the only way out: the X,
         Escape and a click on the overlay all call the same
         handleRequestClose, so every dismissal path still runs the
         unsaved-changes guard and nothing is autosaved. Removing the second
         button is what lets the remaining one stand on its own without a
         full-width strip to hold the pair.

         Still disabled while a save is in flight, exactly as before. */
      footer={
        <Button disabled={isSaving} onClick={handleSubmit}>
          {isSaving ? t("common.saving", "Saving…") : t("common.save", "Save")}
        </Button>
      }
    >
      <div className="mm-editor">
        {/* Phase 108.0 §14 — ONE Product Details section, in the order the
            brief approves: what it is called, what it costs and where it
            lives, what it says, then what it looks like. The old summary
            strip that used to open this body is gone — it is the sticky
            customer preview above now (§4), which does the same job without
            scrolling away and without reading as another form card (§6). */}
        <h4 className="mm-section-title mm-sec">{t("admin.productDetails", "Product Details")}</h4>

        {/* ── Phase 126.1c §C — Product Details, regrouped ─────────────────

            WHAT CHANGED AND WHY. Phase 119.0 rendered both bilingual fields
            INLINE, which made LocalizedField display:contents and put its
            English row beside its Arabic one. It saved a line, and it cost
            the thing the pairing is for: with the two boxes side by side,
            which one is which is carried entirely by a 26px chip, and the
            Arabic box sits where an English reader's eye goes next. The Edit
            Category dialog has stacked them from the start — English above
            Arabic, one box under the other, the same chips, the same
            semantics — and that is the composition the owner asked this form
            to match. The two LocalizedFields are therefore plain fields
            again; `inline` is simply not passed, so the component renders its
            own stacked default and nothing about it had to change.

            Phase 126.1d regrouped it again, from the owner's wireframe, into
            two rows whose GROUPS are the brief and whose pixels are not:

            Phase 126.1f made Row A three groups instead of four:

            ROW A — what it is, and the facts that place it:
              A the name stack, English above Arabic;
              B the picture: its frame, and its three actions as one strip
                of icon buttons beneath it (Change, URL, Remove);
              C Category with Price directly beneath it — one vertical group
                by proximity, two labels, two values, two handlers.
            ROW B — what is said about it:
              the description stack, English above Arabic, growing;
              what Zaatar should know about it — Admin-only.

            Sort order is no longer offered here. The position is still
            stored and still used: an edit leaves it exactly as it was and a
            new product takes the next free position in its category, both
            decided by menuData because the payload simply omits the key.

            The markup is written in reading order, so every narrower layout
            is the same sequence wrapped: three across on a roomy pane, two
            across at the 1024 window, one column on a phone. */}
        <div className="mm-grid mm-grid--d">
          <div className="mm-grid__row mm-grid__row--a">
            <div className="mm-grid__name">
              <LocalizedField
                id="product-name"
                label={t("admin.productName", "Item name")}
                value={name}
                error={error}
                required
                onChange={(next) => { setName(next); if (error) setError(null); }}
              />
            </div>

            {/* Phase 115.0's upload control, in the icon layout this editor
                opts into. Everything it does is unchanged — the same upload
                pipeline, the same safe-URL rule, the same draft-only remove
                and the same staged-asset cleanup through onAssetCreated. */}
            <div className="mm-grid__img">
              <ImageAssetField
                label={t("admin.productImage", "Product image")}
                value={imageUrl}
                onChange={setImageUrl}
                onAssetCreated={(ref) => createdImageRefs.current.push(ref)}
                restaurantSlug={restaurant.slug}
                maxEdge={MAX_PRODUCT_IMAGE_EDGE}
                maxBytes={MAX_PRODUCT_IMAGE_BYTES}
                idPrefix="img"
                errorCopy={IMAGE_ERROR_COPY}
                urlLabel={t("admin.productImageUrl", "Image URL")}
                previewAlt=""
                actionsLayout="icons"
              />
            </div>

            {/* Group C. Two separate controls, two separate values, two
                separate handlers — grouped by proximity and a tighter gap than
                the row carries, which is all the association they need. No
                box: this form already learned in Phase 108.3 that a filled
                frame around fields inside a dialog is a box inside a box. */}
            <div className="mm-grid__placing">
              {/* Phase 126.1g — the stepper in place of the select: the
                  same categoryId, the same setter, the same list. */}
              <div className="field mm-field mm-grid__cat">
                <span id={CATEGORY_LABEL_ID} className="field__label">
                  {t("admin.productCategory", "Category")}
                </span>
                <CategoryStepper
                  categories={categories}
                  value={categoryId}
                  onChange={setCategoryId}
                />
              </div>

              {/* The one number on this form that is money. Same id, same
                  parser, same validation, same stored Number. The unit is
                  SUPPORTED_CURRENCY — the constant fmtPrice formats with — so
                  it cannot drift from what the guest is shown, and it is
                  neither a picker nor a stored value. Phase 126.1f gives it a
                  segment of its own beside the amount rather than a suffix
                  printed inside the box: one control group, two parts, and
                  only the amount is editable. The input names the unit
                  through aria-describedby, so a screen reader hears what the
                  eye sees.

                  Phase 126.1h — the amount is dir="ltr" because it is a
                  number in both languages, and the unit shows a translated
                  DISPLAY label ("JOD" / "د.أ.") isolated in a <bdi>. The
                  stored code, fmtPrice and every customer-facing price still
                  use SUPPORTED_CURRENCY, which is also the label's fallback. */}
              <div className="field mm-grid__price">
                <label className="field__label" htmlFor={PRICE_FIELD_ID}>
                  {t("admin.productPrice", "Price")}
                </label>
                <div className={`mm-price ${priceError ? "mm-price--error" : ""}`}>
                  <input
                    id={PRICE_FIELD_ID}
                    className={`input mm-price__input ${priceError ? "input--error" : ""}`}
                    type="number"
                    dir="ltr"
                    step="0.01"
                    /* Phase 47 — min is 0.01 rather than 0 so the browser's own
                       spinner and native hints agree with the rule actually
                       enforced on save. It is a hint, not the guard:
                       parseProductPrice is what decides, since min is trivially
                       bypassed by typing. */
                    min="0.01"
                    inputMode="decimal"
                    value={price}
                    aria-invalid={priceError ? "true" : undefined}
                    aria-describedby={PRICE_UNIT_ID}
                    onChange={(e) => {
                      setPrice(e.target.value);
                      /* Phase 47 — clear as soon as the value becomes valid, so a
                         corrected price re-enables Save without pressing it first. */
                      if (priceError && parseProductPrice(e.target.value) !== null) setPriceError(null);
                    }}
                  />
                  <span id={PRICE_UNIT_ID} className="mm-price__unit">
                    <bdi>{t("admin.priceCurrencyUnit", SUPPORTED_CURRENCY)}</bdi>
                  </span>
                </div>
                {priceError && (
                  <span className="field__hint field__hint--error">{priceError}</span>
                )}
              </div>
            </div>
          </div>

          <div className="mm-grid__row mm-grid__row--b">
            {/* rows={1} with autoGrow: the box opens at one readable line and
                becomes exactly as tall as what is in it, so a two-word
                description does not reserve a blank panel and a long one is
                never behind its own scrollbar. */}
            <div className="mm-grid__desc">
              <LocalizedField
                id="product-description"
                label={t("admin.productDescription", "Description")}
                value={description}
                multiline
                rows={1}
                autoGrow
                onChange={(next) => setDescription(next)}
              />
            </div>

            <ZaatarKnowledgeField
              value={zaatarKnowledge}
              onChange={setZaatarKnowledge}
            />
          </div>
        </div>

        {/* ── Phase 126.1a — Product Labels ───────────────────────────────

            Between what the product IS and what a guest may choose about it,
            because that is what a badge and an attribute are: statements
            about the product, made by the restaurant, that the guest reads
            and cannot change. Putting them after Customization would file
            them with the guest's choices; leaving them in the rail filed
            them with the preview, which is a picture of the product rather
            than a part of it.

            Both pickers are the LabelChips they have always been — same
            props, same handlers, same single-select badge and multi-select
            attributes, same Manage dialogs, same legacy-designation rule.
            Only the element they render inside changed.

            Phase 119.0 §16's point still holds and is not reopened:
            availability is NOT here. It is in the rail, once, beside the
            preview that shows its effect. */}
        <h4 className="mm-section-title mm-sec">{t("labels.sectionTitle", "Product Labels")}</h4>

        <div className="mm-labels mm-labels--form">
          <LabelChips
            kind={LABEL_KIND.PROMO}
            options={PROMO_BADGES}
            customOptions={customLabels.promo}
            selected={promoBadge}
            onToggle={(id) => setPromoBadge((cur) => (cur === id ? null : id))}
            onManage={(e) => openLabelManager(LABEL_KIND.PROMO, e.currentTarget)}
            legacyLabel={promoBadge === LEGACY_FEATURED.id ? LEGACY_FEATURED : null}
          />

          <LabelChips
            kind={LABEL_KIND.ATTRIBUTE}
            options={PRODUCT_ATTRIBUTES}
            customOptions={customLabels.attribute}
            selected={attributes}
            onToggle={(id) => setAttributes((cur) =>
              cur.includes(id) ? cur.filter((a) => a !== id) : [...cur, id]
            )}
            onManage={(e) => openLabelManager(LABEL_KIND.ATTRIBUTE, e.currentTarget)}
          />
        </div>

        {/* ── Phase 92 §16/§17 — Customization, in the order guests see it ──
            One sequence, not three fixed blocks. Each choice group is its own
            movable section, so a product can put removals between two groups
            or add-ons first — the arrangement the guest sheet already
            supports and nothing could previously express. */}
        {/* Phase 126.1a — the standalone .mm-divider that used to sit here
            is gone. Every other section boundary in this form is the hairline
            .mm-sec already draws above a heading; this one was a second
            mechanism for the same job, and on a desktop it was carrying 22px
            of margin on each side of its own rule. Giving the heading block
            the same class other sections use makes one boundary language for
            the whole form and returns 45px of scroll. */}
        <div className="mm-cz-head mm-sec">
          <h4 className="mm-section-title">{t("admin.customization", "Customization")}</h4>
          <p className="mm-cz-head__hint">
            {t("admin.customizationOrderHint", "Guests see these sections in this order.")}
          </p>
        </div>

        {/* Phase 108.2 §9/§10 — the legacy paid add-ons note is gone. Old
            seeded products may still carry paidAddOns; that data is left
            silently intact for backward compatibility and is still written
            back unchanged by Save, but it is implementation history the
            manager has no action to take on, so the editor no longer
            mentions it. No migration, no conversion, no deletion. */}
        <div className="mm-cz-list">
          {editorSections.map((sec, index) => (
            <section className="mm-cz" key={sec.key}>
              <div className="mm-cz__bar">
                <span className="mm-cz__pos" aria-hidden="true">{index + 1}</span>
                <span className="mm-cz__label">{sectionLabel(sec)}</span>
                {/* §19 — quiet controls, and §50/§49: each one names the
                    section it moves, so a screen reader user is never left
                    with a column of identical "Move up" buttons. */}
                <div className="mm-cz__move">
                  <button
                    type="button"
                    className="mm-reorder-btn"
                    disabled={index === 0}
                    onClick={() => moveCustomizationSection(index, -1)}
                    aria-label={`${t("admin.moveUp", "Move up")} — ${sectionLabel(sec)}`}
                  >
                    <ChevronUp size={15} strokeWidth={2.4} />
                  </button>
                  <button
                    type="button"
                    className="mm-reorder-btn"
                    disabled={index === editorSections.length - 1}
                    onClick={() => moveCustomizationSection(index, 1)}
                    aria-label={`${t("admin.moveDown", "Move down")} — ${sectionLabel(sec)}`}
                  >
                    <ChevronDown size={15} strokeWidth={2.4} />
                  </button>
                </div>
              </div>

              <div className="mm-cz__body">
                {sec.kind === "removals" && removalsBody}
                {sec.kind === "addOns" && addOnsBody}
                {sec.kind === "choice" && renderChoiceGroupCard(sec.group)}
              </div>
            </section>
          ))}
        </div>

        <Button type="button" variant="outline" size="sm" icon={Plus} onClick={handleAddChoiceGroup}>
          {t("admin.addChoiceGroup", "Add choice group")}
        </Button>

        {/* Phase 92 §29 — Delete lives at the far end of the sheet, in its own
            framed area, and never beside Save. An existing product only: there
            is nothing to delete before the first save.

            It opens the same confirmation the list uses (§52) rather than a
            second dialog of its own, so there is one delete path in this
            screen and one place where the wording can be got right. */}
        {!isNew && onRequestDelete && (
          <div className="mm-danger-zone">
            <p className="mm-danger-zone__title">{t("admin.dangerZone", "Delete this item")}</p>
            <p className="mm-danger-zone__text">
              {t(
                "admin.deleteProductConfirmMsg",
                "This will permanently remove it from the menu. Existing orders are not affected."
              )}
            </p>
            <Button type="button" variant="danger" size="sm" icon={Trash2} onClick={onRequestDelete}>
              {t("admin.deleteProduct", "Delete Item")}
            </Button>
          </div>
        )}
      </div>
    </Modal>

    {/* Phase 55 — discard confirmation, rendered ABOVE the editor rather than
        replacing it, so the draft stays mounted and every field, validation
        error and scroll position is exactly where it was if the manager
        decides to carry on.

        Dismissing THIS dialog (its own X, overlay or Escape) only closes the
        dialog — discarding is reachable solely through the explicit button,
        so a stray backdrop click can never destroy the draft it is warning
        about. */}
    {/* Phase 114.0 §10 — a refusal, not a confirmation: there is one way
        out and it changes nothing. The destructive edit was never applied,
        so there is no "do it anyway" to offer — the manager updates the
        dependent group's condition first, which the message names. */}
    {blockedEdit && (
      <Modal
        open
        layered
        onClose={() => setBlockedEdit(null)}
        title={t("admin.visibilityBlockedTitle", "Update the dependent group first")}
        footer={
          <Button variant="outline" onClick={() => setBlockedEdit(null)}>
            {t("common.close", "Close")}
          </Button>
        }
      >
        <p className="ad-cancel-modal__msg">{blockedEdit}</p>
      </Modal>
    )}

    {/* Phase 119.0 §6/§23 — custom label management. It lives in its own
        modal rather than in the sticky region, because a create/rename/delete
        form up there would be the bloated header §15 forbids.

        Its writes are immediate and restaurant-scoped: creating a label
        creates it for the whole menu, and cancelling THIS product afterwards
        must not take it away again. The one thing that has to be reconciled
        is a deletion, which strips the label from every stored product while
        this draft is not stored yet — so the draft is cleaned here too,
        otherwise Save would write back a reference to a label that no longer
        exists. */}
    {managingKind && (
      <CustomLabelManager
        kind={managingKind}
        restaurantSlug={restaurant.slug}
        labels={customLabels}
        onChanged={(deletedId) => {
          if (!deletedId) return;
          setPromoBadge((cur) => (cur === deletedId ? null : cur));
          setAttributes((cur) => cur.filter((a) => a !== deletedId));
        }}
        onClose={closeLabelManager}
      />
    )}

    {showDiscard && (
      <Modal
        open
        layered
        onClose={() => resolveDiscard(false)}
        title={t("admin.discardChangesTitle", "Discard changes?")}
        footer={
          <>
            <Button variant="ghost" onClick={() => resolveDiscard(false)}>
              {t("admin.keepEditing", "Keep Editing")}
            </Button>
            <Button
              variant="danger"
              onClick={() => resolveDiscard(true)}
            >
              {t("admin.discardChanges", "Discard Changes")}
            </Button>
          </>
        }
      >
        <p className="ad-cancel-modal__msg">
          {t(
            "admin.discardChangesMsg",
            "You have unsaved changes. If you leave now, your changes will be lost."
          )}
        </p>
      </Modal>
    )}
    </>
  );
}
