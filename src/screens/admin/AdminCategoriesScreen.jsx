import { useState } from "react";
import { ChevronUp, ChevronDown, Pencil, Trash2, Plus, Tags } from "lucide-react";
import Card    from "../../components/ui/Card.jsx";
import Button  from "../../components/ui/Button.jsx";
import Badge   from "../../components/ui/Badge.jsx";
import Input   from "../../components/ui/Input.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { useMenuData } from "../../lib/useMenuData.js";
import {
  createCategory,
  updateCategory,
  deleteCategory,
  checkCategoryDelete,
  moveCategory,
  setCategoryVisible,
} from "../../lib/menuData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import LocalizedField from "../../components/ui/LocalizedField.jsx";
import {
  getLocalizedText,
  hasLocalizedText,
  trimLocalizedText,
} from "../../lib/localizedContent.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import { getCategoryVisibilityState, formatSchedule } from "../../lib/categoryVisibility.js";
import { formatItemCount } from "../../i18n/counts.js";

/* Phase 28 — the live customer-facing verdict for one category, with the
   reason it is hidden. Purely informational; Admin management always lists
   every category, visible or not. */
function CategoryStateBadge({ category, timeZone }) {
  const { t } = useLanguage();
  const { visible, reason } = getCategoryVisibilityState(category, { timeZone });

  /* Phase 54 — ONE badge stating the current customer-facing outcome.

     Previously this rendered "Visible" / "Off schedule" / "Hidden" beside a
     second Active/Inactive badge. That pair was the confusion Phase 46
     found: "Active" and "Visible" read as synonyms, nothing said which one
     wins, and "Hidden" was shown for two genuinely different situations —
     a category taken off the menu entirely, and one merely switched off for
     this service. They are now separate words.

     Because the badge reports the EFFECTIVE state, precedence becomes
     visible for free: isActive === false always resolves to "Off Menu",
     whatever the operational switch says. The second badge is therefore
     redundant and was removed rather than reworded. */
  /* Phase 104.0 §9 — "Available" rather than "Available Now". This reuses
     admin.available, which already exists in both languages (the Menu page
     uses it), so no translation was added or edited. The other three states
     keep their wording: "Outside hours" and "Off Menu" are the distinctions
     Phase 54 introduced deliberately and nothing here flattens them. */
  if (visible) return <Badge tone="ready" dot>{t("admin.available", "Available")}</Badge>;
  if (reason === "schedule") {
    return <Badge tone="preparing" dot>{t("admin.stateOutsideHours", "Outside hours")}</Badge>;
  }
  if (reason === "inactive") {
    return <Badge tone="neutral">{t("admin.stateOffMenu", "Off Menu")}</Badge>;
  }
  return <Badge tone="canceled" dot>{t("admin.stateUnavailable", "Unavailable")}</Badge>;
}

/* ═══════════════════════════════════════════════════════════════════════════
   AdminCategoriesScreen — Phase 21

   Full category CRUD for Admin/Cashier: view, add, edit, delete, reorder
   (up/down, not drag-and-drop — simpler and more robust here), toggle
   active/inactive, and edit the emoji/image URL used as the customer menu's
   category header and card-placeholder fallback.

   Deleting a category is blocked while it still has menu items — the admin
   is asked to move or delete those items first, so the customer-facing
   menu never silently drops products with no visible explanation.

   All writes go through src/lib/menuData.js, which persists to localStorage
   and dispatches "pro-order-menu-change" — any customer screen currently
   open (Menu, Item Details Modal, Cart, Tracking) picks up the edit
   immediately via useMenuData(), no reload needed.
   ═══════════════════════════════════════════════════════════════════════ */

export default function AdminCategoriesScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { categories, items } = useMenuData(restaurant.slug);
  const { t, language } = useLanguage();
  /* Restaurant timezone drives the schedule verdict shown per row. */
  const { settings } = useSettingsData(restaurant.slug);

  const [editingCategory, setEditingCategory] = useState(null); // category object, or {} for "new"
  const [pendingDelete, setPendingDelete] = useState(null); // category awaiting delete confirmation
  /* Phase 113.0 — a save that would move the Special designation off another
     category waits here until the Admin confirms it. The WHOLE pending save
     is held, not a flag: nothing reaches storage until Confirm, so there is
     never an instant in which two categories are designated, and Cancel
     simply drops it and leaves both categories as they were. */
  const [pendingSpecial, setPendingSpecial] = useState(null); // { data, current }
  const [toastVisible, setToastVisible] = useState(false);
  const [toastMessage, setToastMessage] = useState("");

  /* Phase 95.1 — what THIS session may do here. Cashier holds
     categories.view and categories.toggleAvailability and nothing else, so it
     sees the list and the manual switch, never the editor, the reorder arrows
     or the schedule. */
  const canManageCategories = can(session, PERMISSIONS.CATEGORIES_EDIT);
  const canCreateCategories = can(session, PERMISSIONS.CATEGORIES_CREATE);
  const canDeleteCategories = can(session, PERMISSIONS.CATEGORIES_DELETE);
  const canReorderCategories = can(session, PERMISSIONS.CATEGORIES_REORDER);
  const canToggleCategories = can(session, PERMISSIONS.CATEGORIES_TOGGLE_AVAILABILITY);

  /* The availability-only write — setCategoryVisible, which by construction
     cannot touch the name, emoji, sort order, isActive or the schedule. */
  function handleToggleVisible(cat) {
    const next = !(cat.isVisible !== false);
    setCategoryVisible(restaurant.slug, cat.id, next);
    setToastMessage(
      next
        ? t("admin.categoryMarkedAvailable", "Category marked available")
        : t("admin.categoryMarkedUnavailable", "Category marked unavailable")
    );
    setToastVisible(true);
  }

  /* Layer 3 — redundant, defense-in-depth guard. App.jsx's AdminRoute already
     refuses to render this component without categories.view; this protects
     any future code path that reaches it another way. All hooks above still
     run unconditionally (React's rules of hooks). */
  if (!can(session, PERMISSIONS.CATEGORIES_VIEW)) {
    return (
      <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="categories" onNavigate={onNavigate}>
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <Tags size={28} strokeWidth={1.7} />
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

  function itemCountFor(categoryId) {
    return items.filter((i) => i.categoryId === categoryId).length;
  }

  /* Which category holds the Special designation right now — read from the
     same live list this screen already renders, so it cannot go stale. */
  const currentSpecial = categories.find((c) => c.isSpecial) || null;

  /* Phase 126.2a — the delete dialog's message comes from the data layer's
     own answer (the same checks deleteCategory runs), not from this screen's
     item count. When the stored categories or products cannot be read, the
     list on screen is the demo fallback, and its products prove nothing:
     the dialog must not claim products block a delete that storage blocks. */
  const deleteCheck = pendingDelete ? checkCategoryDelete(restaurant.slug, pendingDelete.id) : null;

  function commitSave(data) {
    const saved = editingCategory?.id
      ? updateCategory(restaurant.slug, editingCategory.id, data)
      : createCategory(restaurant.slug, data);
    /* Phase 126.2 — the data layer now refuses a write it cannot make safely
       (stored categories unreadable, or this category no longer exists)
       instead of saving the demo list over them. Never announce "Category
       saved" over a write that did not happen: say so, and keep the editor
       open with the draft intact, as the product editor does. */
    if (!saved) {
      setToastMessage(t("common.somethingWentWrong", "Something went wrong."));
      setToastVisible(true);
      setPendingSpecial(null);
      return;
    }
    setToastMessage(t("admin.categorySaved", "Category saved"));
    setToastVisible(true);
    setEditingCategory(null);
    setPendingSpecial(null);
  }

  /* Phase 113.0 — the one case where a save pauses to ask.

     A save that takes the Special designation while a DIFFERENT category
     holds it is parked for confirmation. Everything else saves immediately
     and exactly as before: an ordinary edit, turning the designation OFF, and
     a save on the category that already holds it (re-saving the current
     Special is not a replacement and must not interrogate the Admin). */
  function handleSave(data) {
    const takesSpecial = data.isSpecial === true;
    const heldByAnother = currentSpecial && currentSpecial.id !== (editingCategory?.id ?? null);
    if (takesSpecial && heldByAnother) {
      setPendingSpecial({ data, current: currentSpecial });
      return;
    }
    commitSave(data);
  }

  function handleConfirmDelete() {
    const category = pendingDelete;
    setPendingDelete(null);
    if (!category) return;
    const result = deleteCategory(restaurant.slug, category.id);
    if (result.ok) {
      setToastMessage(t("admin.categoryDeleted", "Category deleted"));
    } else if (result.reason === "has_items") {
      setToastMessage(
        t("admin.deleteCategoryHasItemsMsg", "This category still has items. Move or delete them first.")
      );
    } else {
      /* Phase 126.2 / 126.2a — refused for a reason that is not products:
         the stored categories or products could not be read, or the category
         was already removed elsewhere ("not_found", which used to fall
         through to the has-items wording). Nothing was deleted; say the
         action could not be completed rather than blame products. */
      setToastMessage(t("common.somethingWentWrong", "Something went wrong."));
    }
    setToastVisible(true);
  }

  return (
    <AdminLayout
      restaurant={restaurant}
      session={session}
      onSignOut={onSignOut}
      activeKey="categories"
      onNavigate={onNavigate}
    >
      <header className="ad-header anim-rise">
        <h1 className="ad-header__title">{t("admin.categories", "Categories")}</h1>
        <p className="ad-header__subtitle">
          {canManageCategories
            ? t("admin.manageCategoriesSubtitle", "Add, edit, reorder, and manage your menu categories.")
            : t("admin.availabilityCategoriesSubtitle", "Mark categories available or unavailable for today's service.")}
        </p>
      </header>

      {canCreateCategories && (
        <div className="mm-toolbar anim-rise">
          <Button icon={Plus} onClick={() => setEditingCategory({})}>
            {t("admin.addCategory", "Add Category")}
          </Button>
        </div>
      )}

      {categories.length === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon">
            <Tags size={28} strokeWidth={1.7} />
          </span>
          <h3 className="ad-empty__title">{t("admin.noCategoriesYet", "No categories yet.")}</h3>
          {/* Phase 92 §44 — a manager with no categories is mid-setup, not
              stuck: one line on what categories are for, and the action that
              resolves it. Deliberately brief — §44 rules out over-explaining. */}
          <p className="ad-empty__sub">
            {t("admin.noCategoriesSub", "Categories group your menu items for guests.")}
          </p>
          <div className="ad-empty__actions">
            <Button icon={Plus} onClick={() => setEditingCategory({})}>
              {t("admin.addCategory", "Add Category")}
            </Button>
          </div>
        </div>
      ) : (
        <div className="mm-cat-list anim-rise">
          {categories.map((cat, idx) => (
            <Card key={cat.id} className="mm-cat-row">
              {canReorderCategories && (
                <div className="mm-cat-row__reorder">
                  <button
                    type="button"
                    className="mm-reorder-btn"
                    disabled={idx === 0}
                    onClick={() => moveCategory(restaurant.slug, cat.id, -1)}
                    aria-label={t("admin.moveUp", "Move up")}
                  >
                    <ChevronUp size={15} strokeWidth={2.4} />
                  </button>
                  <button
                    type="button"
                    className="mm-reorder-btn"
                    disabled={idx === categories.length - 1}
                    onClick={() => moveCategory(restaurant.slug, cat.id, 1)}
                    aria-label={t("admin.moveDown", "Move down")}
                  >
                    <ChevronDown size={15} strokeWidth={2.4} />
                  </button>
                </div>
              )}

              <span className="mm-cat-row__emoji">{cat.emoji}</span>

              <div className="mm-cat-row__info">
                <p className="mm-cat-row__name">
                  {getLocalizedText(cat.name, language)}
                  {/* Phase 113.0 — the designation is restaurant-wide and
                      there is only ever one, so it is stated on the row
                      rather than only inside the editor. A quiet text chip,
                      not a second status badge: availability is what the
                      badge column is for. */}
                  {cat.isSpecial && (
                    <span className="mm-cat-row__special">
                      {t("admin.specialCategory", "Special")}
                    </span>
                  )}
                </p>
                <p className="mm-cat-row__meta">
                  {/* Phase 110.2 — this printed a bare number beside a bare
                      noun, which Arabic rendered as "3 العناصر" ("3 the-items")
                      and English as "1 Items" for a single item. The shared
                      helper already phrases this correctly in both languages
                      and is what the customer surfaces use. */}
                  {formatItemCount(t, itemCountFor(cat.id))}
                  {formatSchedule(cat) && (
                    <>
                      {" · "}
                      <span className="mm-cat-row__schedule">{formatSchedule(cat)}</span>
                    </>
                  )}
                </p>
              </div>

              {/* Live customer-facing verdict, so Admin sees what a guest
                  sees right now — including a category currently outside its
                  schedule window. Admin management itself always lists every
                  category regardless of visibility. */}
              <CategoryStateBadge category={cat} timeZone={settings.timeZone} />

              {/* §11 — the toggle writes MANUAL availability only, and the
                  badge above reports the EFFECTIVE outcome. Keeping them as
                  two separate statements is the point: a category whose
                  manual switch reads "Available" can still show "Outside
                  hours", which tells a cashier the schedule is what is
                  holding it back and that flipping the switch will not help.
                  Flattening them into one control would hide that. */}
              <div className="mm-cat-row__actions">
                {canToggleCategories && !canManageCategories && (
                  <button
                    type="button"
                    className={`mm-avail-toggle ${cat.isVisible !== false ? "mm-avail-toggle--on" : "mm-avail-toggle--off"}`}
                    aria-pressed={cat.isVisible !== false}
                    onClick={() => handleToggleVisible(cat)}
                  >
                    {cat.isVisible !== false
                      ? t("admin.markUnavailable", "Mark unavailable")
                      : t("admin.markAvailable", "Mark available")}
                  </button>
                )}
                {canManageCategories && (
                  <button
                    type="button"
                    className="mm-icon-btn"
                    onClick={() => setEditingCategory(cat)}
                    aria-label={t("admin.editCategory", "Edit Category")}
                  >
                    <Pencil size={15} strokeWidth={2.2} />
                  </button>
                )}
                {canDeleteCategories && (
                  <button
                    type="button"
                    className="mm-icon-btn mm-icon-btn--danger"
                    onClick={() => setPendingDelete(cat)}
                    aria-label={t("admin.deleteCategory", "Delete Category")}
                  >
                    <Trash2 size={15} strokeWidth={2.2} />
                  </button>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}

      {editingCategory && (
        <CategoryEditorModal
          category={editingCategory}
          onSave={handleSave}
          onClose={() => setEditingCategory(null)}
        />
      )}

      {pendingDelete && (
        <Modal
          open
          onClose={() => setPendingDelete(null)}
          title={t("admin.deleteCategory", "Delete Category")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPendingDelete(null)}>
                {t("common.cancel", "Cancel")}
              </Button>
              <Button variant="danger" onClick={handleConfirmDelete}>
                {t("admin.deleteCategory", "Delete Category")}
              </Button>
            </>
          }
        >
          <p className="ad-cancel-modal__msg">
            {deleteCheck?.ok
              ? t("admin.deleteCategoryConfirmMsg", "This category will be permanently removed.")
              : deleteCheck?.reason === "has_items"
                ? t(
                    "admin.deleteCategoryHasItemsMsg",
                    "This category still has items. Move or delete them first."
                  )
                : t("common.somethingWentWrong", "Something went wrong.")}
          </p>
        </Modal>
      )}

      {/* ── Phase 113.0 — replacing the Special Category ─────────────────
          Shown only when the save would move the designation off a different
          category. Confirming runs the SAME commitSave the ordinary path
          uses, so the designation transfers inside one write; cancelling
          drops the pending save and leaves the editor open behind it, with
          the Admin's unsaved draft intact. */}
      {pendingSpecial && (
        <Modal
          open
          onClose={() => setPendingSpecial(null)}
          title={t("admin.replaceSpecialTitle", "Replace Special Category?")}
          footer={
            <>
              <Button variant="ghost" onClick={() => setPendingSpecial(null)}>
                {t("common.cancel", "Cancel")}
              </Button>
              <Button onClick={() => commitSave(pendingSpecial.data)}>
                {t("admin.replaceSpecialConfirm", "Replace")}
              </Button>
            </>
          }
        >
          <p className="ad-cancel-modal__msg">
            {t(
              "admin.replaceSpecialMsg",
              "{current} is currently the Special Category. Making this one special will remove that designation."
            ).replace("{current}", getLocalizedText(pendingSpecial.current.name, language))}
          </p>
        </Modal>
      )}

      <Toast visible={toastVisible} message={toastMessage} onDone={() => setToastVisible(false)} />
    </AdminLayout>
  );
}

/* ── Add/Edit category form modal ────────────────────────────────────────── */
function CategoryEditorModal({ category, onSave, onClose }) {
  const { t } = useLanguage();
  const isNew = !category.id;
  /* Phase 97.7 §21 — the draft holds the value EXACTLY as stored, legacy
     string included. Opening a legacy category must not rewrite it; the
     bilingual object appears only when Save actually runs. */
  const [name, setName] = useState(category.name ?? "");
  const [emoji, setEmoji] = useState(category.emoji || "");
  const [imageUrl, setImageUrl] = useState(category.imageUrl || "");
  const [isActive, setIsActive] = useState(category.isActive !== false);
  /* Phase 28 — operational visibility + schedule. isVisible is the same flag
     Cashier can flip from Overview; it is shown here too so Admin has one
     complete view of a category, but it stays a distinct concept from
     isActive (catalog) above. */
  const [isVisible, setIsVisible] = useState(category.isVisible !== false);
  const [visibilityMode, setVisibilityMode] = useState(
    category.visibilityMode === "scheduled" ? "scheduled" : "always"
  );
  const [visibleFrom, setVisibleFrom] = useState(category.visibleFrom || "07:00");
  const [visibleUntil, setVisibleUntil] = useState(category.visibleUntil || "12:00");
  /* Phase 113.0 — the Special Category designation. A plain draft field like
     every other: it reaches storage only when Save runs, and the
     one-per-restaurant rule is enforced by the save itself. */
  const [isSpecial, setIsSpecial] = useState(category.isSpecial === true);
  const [error, setError] = useState(null);

  function handleSubmit() {
    if (!hasLocalizedText(name)) {
      setError(t("admin.nameRequiredAnyLanguage", "Enter a name in at least one language."));
      return;
    }
    if (visibilityMode === "scheduled" && (!visibleFrom || !visibleUntil)) {
      setError(t("admin.scheduleTimesRequired", "Please set both a start and an end time."));
      return;
    }
    onSave({
      name: trimLocalizedText(name),
      emoji: emoji.trim(),
      imageUrl: imageUrl.trim(),
      isActive,
      isVisible,
      visibilityMode,
      visibleFrom: visibilityMode === "scheduled" ? visibleFrom : "",
      visibleUntil: visibilityMode === "scheduled" ? visibleUntil : "",
      isSpecial,
    });
  }

  return (
    <Modal
      open
      onClose={onClose}
      title={isNew ? t("admin.addCategory", "Add Category") : t("admin.editCategory", "Edit Category")}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button onClick={handleSubmit}>{t("common.save", "Save")}</Button>
        </>
      }
    >
      <div style={{ marginBottom: 14 }}>
        <LocalizedField
          id="category-name"
          label={t("admin.categoryName", "Category name")}
          value={name}
          error={error}
          required
          onChange={(next) => { setName(next); if (error) setError(null); }}
        />
      </div>
      <Input
        label={t("admin.categoryEmoji", "Emoji")}
        value={emoji}
        onChange={(e) => setEmoji(e.target.value)}
        placeholder="🍽️"
        style={{ marginBottom: 14, maxWidth: 120 }}
      />
      <Input
        label={t("admin.categoryImageUrl", "Image URL")}
        value={imageUrl}
        onChange={(e) => setImageUrl(e.target.value)}
        placeholder="https://…"
        style={{ marginBottom: 14 }}
      />
      {/* Phase 54 — same isActive field, wording a manager can act on. */}
      <label className="mm-toggle-row">
        <input
          type="checkbox"
          checked={isActive}
          onChange={(e) => setIsActive(e.target.checked)}
        />
        <span>{t("admin.onMenu", "On the Menu")}</span>
      </label>
      <p className="mm-toggle-hint">{t("admin.onMenuHint", "Turn this off to remove the category from the customer menu entirely.")}</p>

      {/* ── Phase 113.0 — Special Category ──────────────────────────────
          One designation per restaurant. It changes where this category sits
          in the guest's category strip and how its chip is styled; it changes
          nothing else — not the name, the icon, the schedule, the products or
          any price. The same toggle serves creating and editing. */}
      <label className="mm-toggle-row">
        <input
          type="checkbox"
          checked={isSpecial}
          onChange={(e) => setIsSpecial(e.target.checked)}
        />
        <span>{t("admin.specialCategory", "Special Category")}</span>
      </label>
      <p className="mm-toggle-hint">
        {t(
          "admin.specialCategoryHint",
          "Shows this category first on the customer menu, with a highlighted chip. Only one category can be special."
        )}
      </p>

      {/* ── Phase 28: Category Visibility ──────────────────────────────── */}
      <div className="mm-divider" style={{ margin: "16px 0 12px" }} />
      <h4 className="mm-section-title">{t("admin.availableNow", "Available Now")}</h4>

      {/* Phase 54 — the operational switch always reads "Available Now", so
          the checkbox states what it CONTROLS rather than renaming itself
          between Visible/Hidden as it is toggled. */}
      <label className="mm-toggle-row">
        <input
          type="checkbox"
          checked={isVisible}
          onChange={(e) => setIsVisible(e.target.checked)}
        />
        <span>{t("admin.availableNow", "Available Now")}</span>
      </label>
      <p className="mm-toggle-hint">{t("admin.availableNowHint", "Temporarily show or hide this category during service.")}</p>
      <p className="mm-toggle-hint" style={{ marginBottom: 12 }}>
        {t("admin.scheduleExplainer", "Can automatically make it unavailable at certain times.")}
      </p>

      <label className="field mm-field" style={{ marginBottom: 12 }}>
        <span className="field__label">{t("admin.visibilityMode", "Availability")}</span>
        <select
          className="mm-select mm-select--full"
          value={visibilityMode}
          onChange={(e) => setVisibilityMode(e.target.value)}
        >
          <option value="always">{t("admin.alwaysAvailable", "Always available")}</option>
          <option value="scheduled">{t("admin.scheduled", "Scheduled")}</option>
        </select>
      </label>

      {visibilityMode === "scheduled" && (
        <>
          <div className="mm-row-2">
            <Input
              label={t("admin.startTime", "Start time")}
              type="time"
              value={visibleFrom}
              onChange={(e) => setVisibleFrom(e.target.value)}
            />
            <Input
              label={t("admin.endTime", "End time")}
              type="time"
              value={visibleUntil}
              onChange={(e) => setVisibleUntil(e.target.value)}
            />
          </div>
          <p className="ad-settings__hint" style={{ marginTop: 8 }}>
            {t(
              "admin.scheduleHint",
              "Uses the restaurant time zone from Settings. Overnight ranges are supported (e.g. 20:00 → 02:00)."
            )}
          </p>
        </>
      )}
    </Modal>
  );
}
