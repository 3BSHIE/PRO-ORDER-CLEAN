import { useEffect, useMemo, useRef, useState } from "react";
import { ArrowUpRight, GripVertical, Pencil, Plus, Star, Tags, Trash2 } from "lucide-react";
import Button from "../../components/ui/Button.jsx";
import Modal from "../../components/ui/Modal.jsx";
import Toast from "../../components/ui/Toast.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { useMenuData } from "../../lib/useMenuData.js";
import {
  arrangeCategories,
  changeCategoryAvailability,
  checkCategoryDelete,
  createCategory,
  deleteCategory,
  reorderCategories,
  updateCategory,
} from "../../lib/menuData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { formatWallClock } from "../../i18n/dateFormat.js";
import { formatItemCount } from "../../i18n/counts.js";
import { getLocalizedText } from "../../lib/localizedContent.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import {
  FALLBACK_TIME_ZONE,
  getCategoryVisibilityState,
  getCurrentMinutesInTimeZone,
  getNextCategoryTransition,
  planCategoryAvailabilityToggle,
} from "../../lib/categoryVisibility.js";
import {
  arrangementForSpecialAssign,
  arrangementForSpecialRemoval,
  orderAfterOrdinaryMove,
  splitForGrid,
} from "../../lib/categoryArrangement.js";
import { isAssetRef, useImageAssetSrc } from "../../lib/imageAssets.js";
import { isSafeImageSrc } from "../../lib/safeImage.js";
import { productMonogram } from "../customer/components/ProductCard.jsx";
import CategoryEditorModal from "./categories/CategoryEditorModal.jsx";
import { useDialogFocus } from "./categories/dialogFocus.js";
import { useGridDrag } from "./categories/useGridDrag.js";
import { describeCategoryDelete } from "./categories/deletePresentation.js";

/* ═══════════════════════════════════════════════════════════════════════════
   AdminCategoriesScreen — Phase 21, redesigned in Phase 127.0

   A grid of wide category cards instead of a list of rows:

     • one availability control per card (Available Now / Unavailable),
       replacing the "On the Menu" + "Available Now" pair, with the Temporary
       Schedule Override for scheduled categories (categoryVisibility.js and
       menuData.changeCategoryAvailability own the rules; this screen asks
       and reports)
     • the next schedule change under it ("Closes at 12:00 PM"), only for a
       category a schedule actually governs
     • the product count, which opens Menu Management filtered to this
       category by its id
     • drag-and-drop ordering by a handle (useGridDrag), replacing the up and
       down arrows, with a keyboard path on the same handle
     • the Special Category in a fixed slot at the start of the grid, which a
       category can be dragged into and out of
     • a new editor (categories/CategoryEditorModal)

   No category emoji anywhere: the owner discontinued them. Stored emoji are
   left exactly where they are.

   What each session may do is unchanged (permissions.js is not touched):
   Cashier holds categories.view and categories.toggleAvailability, so it
   sees the cards and the availability control, and nothing that creates,
   edits, deletes, reorders or designates. Every write re-checks the session
   in menuData, so hiding a control is never the only thing in the way.

   Writes go through src/lib/menuData.js, which persists and dispatches
   "pro-order-menu-change"; useMenuData picks the change up here and on every
   other open screen of the same restaurant.
   ═══════════════════════════════════════════════════════════════════════ */

/* How often the cards re-read the clock. Availability is computed at render
   time from the restaurant clock, so a window opening or an override running
   out shows up within this interval, with no timer that the result depends
   on: a closed tab simply re-renders with the right answer when it reopens. */
const CLOCK_TICK_MS = 30_000;
/* A second press on the same card this soon after the first is a double
   click, not a decision. */
const PRESS_COOLDOWN_MS = 450;

export default function AdminCategoriesScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { categories, items, refresh } = useMenuData(restaurant.slug);
  const { t, language } = useLanguage();
  const { settings } = useSettingsData(restaurant.slug);
  const timeZone = settings?.timeZone || FALLBACK_TIME_ZONE;
  const rtl = language === "ar";

  const [now, setNow] = useState(() => new Date());
  const [editing, setEditing] = useState(null); // category, or {} for a new one
  const [pendingDelete, setPendingDelete] = useState(null);
  const [overrideAsk, setOverrideAsk] = useState(null); // {cat, plan}
  const [specialAsk, setSpecialAsk] = useState(null); // {next, current}
  const [toast, setToast] = useState({ visible: false, message: "" });
  const [announcement, setAnnouncement] = useState("");
  const lastPress = useRef(new Map());

  const canManage = can(session, PERMISSIONS.CATEGORIES_EDIT);
  const canCreate = can(session, PERMISSIONS.CATEGORIES_CREATE);
  const canDelete = can(session, PERMISSIONS.CATEGORIES_DELETE);
  const canReorder = can(session, PERMISSIONS.CATEGORIES_REORDER);
  const canToggle = can(session, PERMISSIONS.CATEGORIES_TOGGLE_AVAILABILITY);

  useEffect(() => {
    const tick = () => setNow(new Date());
    const id = setInterval(tick, CLOCK_TICK_MS);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  const { special, ordinary } = useMemo(() => splitForGrid(categories), [categories]);
  const itemCounts = useMemo(() => {
    const m = new Map();
    for (const i of items) m.set(i.categoryId, (m.get(i.categoryId) || 0) + 1);
    return m;
  }, [items]);

  const nameOf = (cat) => getLocalizedText(cat?.name, language) || "—";
  function notify(message) { setToast({ visible: true, message }); }

  /* ── drag-and-drop ──────────────────────────────────────────────────── */
  const dnd = useGridDrag({
    enabled: canReorder,
    specialEnabled: canManage,
    ordinaryIds: ordinary.map((c) => c.id),
    specialId: special?.id ?? null,
    rtl,
    onDrop: handleDrop,
    onAnnounce: handleAnnounce,
  });

  function handleDrop({ id, source, target }) {
    if (!target) return;
    const cat = categories.find((c) => c.id === id);
    if (!cat) return;

    if (source === "grid" && target.zone === "grid") {
      const from = ordinary.findIndex((c) => c.id === id);
      const order = orderAfterOrdinaryMove(categories, from, target.index);
      if (!order) return;
      const r = reorderCategories(restaurant.slug, order);
      if (!r.ok) { notify(t("admin.catOrderFailed", "The new order could not be saved. The previous order is unchanged.")); refresh(); }
      return;
    }

    if (source === "grid" && target.zone === "special") {
      const a = arrangementForSpecialAssign(categories, id);
      if (!a) return;
      if (a.replaces) { setSpecialAsk({ next: cat, current: a.replaces }); return; }
      commitSpecial({ specialId: id }, cat);
      return;
    }

    if (source === "special" && target.zone === "grid") {
      const a = arrangementForSpecialRemoval(categories, target.index);
      if (!a) return;
      commitSpecial(a, null);
    }
  }

  function commitSpecial(arrangement, newHolder) {
    const r = arrangeCategories(restaurant.slug, { ...arrangement, session });
    if (!r.ok) {
      notify(t("admin.catSpecialFailed", "The Special Category could not be changed. Nothing was changed."));
      refresh();
      return;
    }
    notify(
      newHolder
        ? t("admin.catSpecialAssigned", "{name} is now the Special Category").replace("{name}", nameOf(newHolder))
        : t("admin.catSpecialRemoved", "Special Category removed")
    );
  }

  function handleAnnounce({ type, id, source, target, total }) {
    const name = nameOf(categories.find((c) => c.id === id));
    if (type === "pick") {
      setAnnouncement(
        source === "special"
          ? t("admin.catDragPickedSpecial", "{name} picked up from the Special Category slot.").replace("{name}", name)
          : t("admin.catDragPicked", "{name} picked up. Position {pos} of {total}.")
              .replace("{name}", name).replace("{pos}", String(target.index + 1)).replace("{total}", String(total))
      );
    } else if (type === "move") {
      setAnnouncement(
        target.zone === "special"
          ? t("admin.catDragOverSpecial", "Over the Special Category slot.")
          : t("admin.catDragMoved", "Position {pos} of {total}.").replace("{pos}", String(target.index + 1)).replace("{total}", String(total))
      );
    } else if (type === "cancel") {
      setAnnouncement(t("admin.catDragCancelled", "Reordering cancelled."));
    } else if (type === "drop" && target?.zone === "grid") {
      setAnnouncement(t("admin.catDragDropped", "{name} moved to position {pos}.").replace("{name}", name).replace("{pos}", String(target.index + 1)));
    }
  }

  /* ── the one availability control ───────────────────────────────────── */
  function handleAvailability(cat) {
    if (overrideAsk) return;
    const at = Date.now();
    if (at - (lastPress.current.get(cat.id) || 0) < PRESS_COOLDOWN_MS) return;
    lastPress.current.set(cat.id, at);

    const clock = new Date();
    setNow(clock);
    const plan = planCategoryAvailabilityToggle(cat, { timeZone, now: clock, canReactivate: canManage });
    if (plan.kind === "blocked") {
      notify(plan.reason === "inactive"
        ? t("admin.catInactiveAdminOnly", "An Admin took this category off the menu. Only an Admin can bring it back.")
        : t("common.somethingWentWrong", "Something went wrong."));
      return;
    }
    if (plan.kind === "override") { setOverrideAsk({ cat, plan }); return; }
    commitAvailability(cat, { kind: plan.kind, target: plan.target });
  }

  function commitAvailability(cat, expect) {
    const clock = new Date();
    const r = changeCategoryAvailability(restaurant.slug, cat.id, { session, timeZone, now: clock, expect });
    setNow(clock);
    if (r.ok) {
      if (r.kind === "override") {
        notify(r.target === "available"
          ? t("admin.catTempAvailableToast", "Category temporarily available")
          : t("admin.catTempUnavailableToast", "Category temporarily unavailable"));
      } else if (r.kind === "cancelOverride") {
        notify(t("admin.catScheduleResumed", "Back on its normal schedule"));
      } else {
        notify(r.target === "available"
          ? t("admin.categoryMarkedAvailable", "Category marked available")
          : t("admin.categoryMarkedUnavailable", "Category marked unavailable"));
      }
      return;
    }
    if (r.reason === "stale") notify(t("admin.catAvailabilityStale", "This category's availability just changed. Check it and try again."));
    else if (r.reason === "not_found") notify(t("admin.catNotFound", "This category no longer exists."));
    else if (r.reason === "forbidden_inactive") notify(t("admin.catInactiveAdminOnly", "An Admin took this category off the menu. Only an Admin can bring it back."));
    else notify(t("common.somethingWentWrong", "Something went wrong."));
    /* Whatever refused it, show what storage really holds now. */
    refresh();
  }

  /* ── editor ─────────────────────────────────────────────────────────── */
  function commitSave(data) {
    const saved = editing?.id
      ? updateCategory(restaurant.slug, editing.id, data)
      : createCategory(restaurant.slug, data);
    /* Phase 126.2 — a refused write is never announced as saved; the editor
       stays open with the draft intact. */
    if (!saved) {
      notify(t("common.somethingWentWrong", "Something went wrong."));
      refresh();
      return null;
    }
    return saved;
  }

  /* ── delete ─────────────────────────────────────────────────────────── */
  function handleConfirmDelete() {
    const cat = pendingDelete;
    setPendingDelete(null);
    if (!cat) return;
    const r = deleteCategory(restaurant.slug, cat.id);
    if (r.ok) notify(t("admin.categoryDeleted", "Category deleted"));
    else if (r.reason === "has_items") notify(t("admin.deleteCategoryHasItemsMsg", "This category still has items. Move or delete them first."));
    else if (r.reason === "not_found") {
      /* Phase 127.0 — removed elsewhere (another tab or device: there is no
         cross-tab sync). Re-read so the stale card goes away. */
      notify(t("admin.catNotFound", "This category no longer exists."));
      refresh();
    } else {
      /* Refused or not stored (storage full or blocked): the card stays,
         and the grid shows what storage really holds. */
      notify(t("common.somethingWentWrong", "Something went wrong."));
      refresh();
    }
  }

  function openMenuFiltered(cat) {
    onNavigate("menu", { menuCategory: cat.id });
  }

  /* Layer 3 — redundant, defense-in-depth guard (App.jsx's AdminRoute
     already refuses without categories.view). Hooks above run regardless. */
  if (!can(session, PERMISSIONS.CATEGORIES_VIEW)) {
    return (
      <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="categories" onNavigate={onNavigate}>
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><Tags size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">{t("admin.accessRestricted", "Access restricted")}</h3>
          <p className="ad-empty__sub">{t("admin.accessRestrictedMsg", "This section is only available to Admin accounts.")}</p>
          <Button onClick={() => onNavigate("overview")} style={{ marginTop: 16 }}>
            {t("admin.backToOverview", "Back to Overview")}
          </Button>
        </div>
      </AdminLayout>
    );
  }

  /* Phase 127.1 — the dialog offers Delete only when deleting is possible
     right now (deletePresentation.js); deleteCategory() still re-checks at
     the moment it runs. */
  const deleteView = pendingDelete ? describeCategoryDelete(checkCategoryDelete(restaurant.slug, pendingDelete.id)) : null;
  const hintId = "cg-dnd-hint";
  const showSlot = canManage || Boolean(special);
  const dragging = dnd.drag;

  const cardProps = (cat, place) => ({
    cat,
    place,
    name: nameOf(cat),
    count: itemCounts.get(cat.id) || 0,
    now,
    timeZone,
    canToggle,
    canManage,
    canDelete,
    showOrder: canReorder,
    canDrag: canReorder && (place.kind === "grid" || canManage),
    dragging: dragging?.id === cat.id,
    keyboardDrag: dragging?.id === cat.id && dragging.keyboard,
    hintId,
    cardRef: dnd.cardRef(cat.id),
    handleProps: dnd.handleProps(cat.id, place.kind === "special" ? "special" : "grid"),
    onAvailability: () => handleAvailability(cat),
    onEdit: () => setEditing(cat),
    onDelete: () => setPendingDelete(cat),
    onCount: () => openMenuFiltered(cat),
  });

  return (
    <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="categories" onNavigate={onNavigate}>
      <header className="ad-header cg-head anim-rise">
        <div className="cg-head__text">
          <h1 className="ad-header__title">{t("admin.categories", "Categories")}</h1>
          <p className="ad-header__subtitle">
            {canManage
              ? t("admin.manageCategoriesSubtitle", "Add, edit, reorder, and manage your menu categories.")
              : t("admin.availabilityCategoriesSubtitle", "Mark categories available or unavailable for today's service.")}
          </p>
        </div>
        {canCreate && categories.length > 0 && (
          <Button icon={Plus} onClick={() => setEditing({})}>
            {t("admin.addCategory", "Add Category")}
          </Button>
        )}
      </header>

      {categories.length === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><Tags size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">{t("admin.noCategoriesYet", "No categories yet.")}</h3>
          <p className="ad-empty__sub">{t("admin.noCategoriesSub", "Categories group your menu items for guests.")}</p>
          {canCreate && (
            <div className="ad-empty__actions">
              <Button icon={Plus} onClick={() => setEditing({})}>{t("admin.addCategory", "Add Category")}</Button>
            </div>
          )}
        </div>
      ) : (
        <div className="cg-wrap anim-rise">
          {canReorder && <p id={hintId} className="sr-only">{t("admin.catDragHint", "Press Space or Enter to pick up. Use the arrow keys to move, then Space or Enter to drop, or Escape to cancel.")}</p>}
          <div ref={dnd.gridRef} className={`cg-grid ${dragging ? "cg-grid--dragging" : ""}`}>
            {showSlot && (
              <div
                ref={dnd.slotRef}
                className={`cg-slot ${special ? "cg-slot--filled" : "cg-slot--empty"}`}
                aria-label={special ? undefined : t("admin.specialCategory", "Special Category")}
                role={special ? undefined : "group"}
              >
                {special ? (
                  <CategoryCard {...cardProps(special, { kind: "special" })} />
                ) : (
                  <div className="cg-slot__empty">
                    <span className="cg-slot__medal" aria-hidden="true"><Star size={16} strokeWidth={1.9} /></span>
                    <span className="cg-slot__copy">
                      <span className="cg-slot__title">{t("admin.specialCategory", "Special Category")}</span>
                      <span className="cg-slot__sub">{t("admin.catSpecialSlotDrop", "Drag a category here")}</span>
                      <span className="sr-only">{t("admin.catSpecialSlotKeyboard", "Or open a category and turn on Special Category.")}</span>
                    </span>
                  </div>
                )}
              </div>
            )}
            {ordinary.map((cat, index) => (
              <CategoryCard key={cat.id} {...cardProps(cat, { kind: "grid", index })} />
            ))}
            <div ref={dnd.indicatorRef} className="cg-drop" aria-hidden="true" />
          </div>
          <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
        </div>
      )}

      {editing && (
        <CategoryEditorModal
          category={editing}
          currentSpecial={special}
          restaurantSlug={restaurant.slug}
          onCommit={commitSave}
          onSaved={() => { setEditing(null); notify(t("admin.categorySaved", "Category saved")); }}
          onClose={() => setEditing(null)}
        />
      )}

      {pendingDelete && deleteView && (
        <DeleteCategoryDialog
          view={deleteView}
          name={nameOf(pendingDelete)}
          onCancel={() => setPendingDelete(null)}
          onConfirm={handleConfirmDelete}
          fallbackFocus={() => document.querySelector(".cg-head .btn, .cg-card__handle, .cg-avail")}
        />
      )}

      {overrideAsk && (
        <OverrideDialog
          ask={overrideAsk}
          now={now}
          timeZone={timeZone}
          onCancel={() => setOverrideAsk(null)}
          onConfirm={() => {
            const { cat, plan } = overrideAsk;
            setOverrideAsk(null);
            commitAvailability(cat, { kind: plan.kind, target: plan.target });
          }}
        />
      )}

      {specialAsk && (
        <ConfirmDialog
          title={t("admin.replaceSpecialTitle", "Replace Special Category?")}
          message={t("admin.catReplaceSpecialDragMsg", "{current} is currently the Special Category. Make {next} the Special Category instead?")
            .replace("{current}", nameOf(specialAsk.current))
            .replace("{next}", nameOf(specialAsk.next))}
          confirmLabel={t("admin.replaceSpecialConfirm", "Replace")}
          onCancel={() => setSpecialAsk(null)}
          onConfirm={() => {
            const { next } = specialAsk;
            setSpecialAsk(null);
            commitSpecial({ specialId: next.id }, next);
          }}
        />
      )}

      <Toast visible={toast.visible} message={toast.message} onDone={() => setToast((s) => ({ ...s, visible: false }))} />
    </AdminLayout>
  );
}

/* ── One category card ──────────────────────────────────────────────────
   Phase 127.2 — one composition, no footer band. The 127.1 card spent a
   full-width bottom band on the availability control alone; now that
   control sits in the card's action column, beside the identity:

     Admin    handle │ picture │ name, count          │ availability
              + no.  │         │                      │ edit · delete
                     │         │ next schedule change (only when there is one)

     Cashier  picture │ name, count │ availability      (the card's main action)
                      │ next schedule change

   Cashier's card is not the Admin card minus buttons: with nothing to
   reorder, edit or delete, the availability control is the action, set
   larger and centred against the identity so the row reads "this category,
   this state". The schedule line spans the width beside the picture, so a
   long localized state wraps instead of being cut off.

   DOM order is reading order: handle, count, availability, edit, delete. */
function CategoryCard({
  cat, place, name, count, now, timeZone,
  canToggle, canManage, canDelete, showOrder, canDrag, dragging, keyboardDrag, hintId,
  cardRef, handleProps, onAvailability, onEdit, onDelete, onCount,
}) {
  const { t, language } = useLanguage();
  const isSpecial = place.kind === "special";
  const state = getCategoryVisibilityState(cat, { timeZone, now });
  const transition = getNextCategoryTransition(cat, { timeZone, now });

  const stateText = state.visible ? t("admin.availableNow", "Available Now") : t("admin.unavailable", "Unavailable");
  let when = "";
  if (transition) {
    /* 127.2 — the schedule line may now wrap; a time never splits from its
       AM/PM (or ص/م) across the break. */
    const time = formatWallClock(transition.minutes, language).replace(/ /g, "\u00A0");
    const key = transition.kind === "opens"
      ? (transition.dayOffset ? ["admin.catOpensTomorrowAt", "Opens tomorrow at {time}"] : ["admin.catOpensAt", "Opens at {time}"])
      : (transition.dayOffset ? ["admin.catClosesTomorrowAt", "Closes tomorrow at {time}"] : ["admin.catClosesAt", "Closes at {time}"]);
    when = t(key[0], key[1]).replace("{time}", time);
  }
  let temp = "";
  if (state.reason === "override") {
    temp = state.visible ? t("admin.catTempAvailable", "Temporarily available") : t("admin.catTempUnavailable", "Temporarily unavailable");
  } else if (state.reason === "inactive") {
    temp = t("admin.stateOffMenu", "Off Menu");
  }
  const detail = [temp, when].filter(Boolean).join(" · ");

  const hasTools = canManage || canDelete;
  const classes = [
    "cg-card",
    showOrder ? "cg-card--order" : "cg-card--view",
    hasTools ? "cg-card--tools" : "",
    isSpecial ? "cg-card--special" : "",
    state.visible ? "" : "cg-card--off",
    dragging ? "is-dragging" : "",
    keyboardDrag ? "is-kbdrag" : "",
  ].filter(Boolean).join(" ");

  return (
    <article ref={cardRef} className={classes}>
      <div className="cg-card__main">
        {/* Phase 127.1 — the order column exists only for a session that
            can reorder; Cashier's card starts at its picture. */}
        {showOrder && (
          <div className="cg-card__order">
            {canDrag ? (
              <button
                type="button"
                className="cg-card__handle"
                aria-label={t("admin.catReorderHandle", "Reorder {name}").replace("{name}", name)}
                aria-describedby={hintId}
                aria-pressed={keyboardDrag || undefined}
                data-focus-key={`handle:${cat.id}`}
                {...handleProps}
              >
                <GripVertical size={17} strokeWidth={2} aria-hidden="true" />
              </button>
            ) : (
              <span className="cg-card__handle-space" aria-hidden="true" />
            )}
            {!isSpecial && (
              <span className="cg-card__num" title={t("admin.catPosition", "Position {n}").replace("{n}", String(place.index + 1))}>
                {place.index + 1}
              </span>
            )}
          </div>
        )}

        <CategoryThumb imageUrl={cat.imageUrl} name={name} />

        {/* Its own row above the name and the availability control, so the
            label never has to share the name's width. */}
        {isSpecial && (
          <span className="cg-card__eyebrow">
            <Star size={11} strokeWidth={2.2} aria-hidden="true" />
            {t("admin.specialCategory", "Special Category")}
          </span>
        )}

        <div className="cg-card__text">
          <h3 className="cg-card__name" dir="auto">{name}</h3>
          <button
            type="button"
            className="cg-card__count"
            onClick={onCount}
            aria-label={t("admin.catViewInMenu", "{count} — view in Menu").replace("{count}", formatItemCount(t, count))}
          >
            <span>{formatItemCount(t, count)}</span>
            <ArrowUpRight size={14} strokeWidth={2.2} aria-hidden="true" className="cg-card__count-icon" />
          </button>
        </div>

        {canToggle ? (
          <button
            type="button"
            className={`cg-avail ${state.visible ? "cg-avail--on" : "cg-avail--off"}`}
            data-focus-key={`avail:${cat.id}`}
            onClick={onAvailability}
            aria-label={t("admin.catAvailabilityAria", "Availability: {state}. Press to change.").replace("{state}", stateText)}
          >
            <span className="cg-avail__dot" aria-hidden="true" />
            <span>{stateText}</span>
          </button>
        ) : (
          <span className={`cg-avail cg-avail--static ${state.visible ? "cg-avail--on" : "cg-avail--off"}`}>
            <span className="cg-avail__dot" aria-hidden="true" />
            <span>{stateText}</span>
          </span>
        )}

        {hasTools && (
          <div className="cg-card__tools">
            {canManage && (
              <button type="button" className="mm-icon-btn cg-card__tool" onClick={onEdit} aria-label={t("admin.editCategory", "Edit Category")} title={t("admin.editCategory", "Edit Category")}>
                <Pencil size={14} strokeWidth={2.2} />
              </button>
            )}
            {canDelete && (
              <button type="button" className="mm-icon-btn mm-icon-btn--danger cg-card__tool" onClick={onDelete} aria-label={t("admin.deleteCategory", "Delete Category")} title={t("admin.deleteCategory", "Delete Category")}>
                <Trash2 size={14} strokeWidth={2.2} />
              </button>
            )}
          </div>
        )}

        {detail && <p className={`cg-card__when ${temp ? "cg-card__when--temp" : ""}`}>{detail}</p>}
      </div>
    </article>
  );
}

/* The category's picture, or a quiet monogram — never an emoji, never a
   broken-image glyph. An uploaded picture is resolved from IndexedDB; a URL
   is shown only when it passes the same safety rule as everywhere else. */
function CategoryThumb({ imageUrl, name }) {
  const asset = isAssetRef(imageUrl);
  const resolved = useImageAssetSrc(asset ? imageUrl : null);
  const src = asset ? resolved : (isSafeImageSrc(imageUrl) ? imageUrl.trim() : null);
  const [failedSrc, setFailedSrc] = useState(null);
  const showImage = src && failedSrc !== src;
  return (
    <span className={`cg-thumb ${showImage ? "" : "cg-thumb--empty"}`} aria-hidden="true">
      {showImage ? (
        <img className="cg-thumb__img" src={src} alt="" loading="lazy" decoding="async" onError={() => setFailedSrc(src)} />
      ) : (
        <span className="cg-thumb__mono">{productMonogram(name === "—" ? "" : name)}</span>
      )}
    </span>
  );
}

/* Scenario A / B — the Temporary Schedule Override, asked once. */
function OverrideDialog({ ask, now, timeZone, onCancel, onConfirm }) {
  const { t, language } = useLanguage();
  const enable = ask.plan.confirm === "enable";
  let resumes = "";
  const expiry = ask.plan.expiresAt;
  if (expiry instanceof Date && !Number.isNaN(expiry.getTime())) {
    const minutes = getCurrentMinutesInTimeZone(timeZone, expiry);
    const ahead = Math.round((expiry.getTime() - now.getTime()) / 60000);
    const tomorrow = getCurrentMinutesInTimeZone(timeZone, now) + ahead >= 1440;
    resumes = (tomorrow
      ? t("admin.catOverrideResumesTomorrowAt", "The normal schedule resumes tomorrow at {time}.")
      : t("admin.catOverrideResumesAt", "The normal schedule resumes at {time}.")
    ).replace("{time}", formatWallClock(minutes, language));
  }
  return (
    <ConfirmDialog
      title={enable ? t("admin.catOverrideEnableTitle", "Make it available now?") : t("admin.catOverrideDisableTitle", "Make it unavailable now?")}
      message={enable
        ? t("admin.catOverrideEnableMsg", "This category is currently outside its scheduled availability. Make it temporarily available?")
        : t("admin.catOverrideDisableMsg", "This category is currently within its scheduled availability. Make it temporarily unavailable?")}
      detail={resumes}
      confirmLabel={enable ? t("admin.catOverrideEnableConfirm", "Enable Temporarily") : t("admin.catOverrideDisableConfirm", "Disable Temporarily")}
      onCancel={onCancel}
      onConfirm={onConfirm}
    />
  );
}

/* Delete Category — Phase 127.1. Delete is offered only when deleting is
   possible (see deletePresentation.js). Otherwise the dialog explains why
   and offers only a way out: no button that would be refused. */
function DeleteCategoryDialog({ view, name, onCancel, onConfirm, fallbackFocus }) {
  const { t } = useLanguage();
  if (view.canDelete) {
    return (
      <ConfirmDialog
        title={t("admin.deleteCategory", "Delete Category")}
        message={t("admin.deleteCategoryConfirmMsg", "This category will be permanently removed.")}
        confirmLabel={t("admin.deleteCategory", "Delete Category")}
        confirmVariant="danger"
        autofocusCancel
        onCancel={onCancel}
        onConfirm={onConfirm}
        fallbackFocus={fallbackFocus}
      />
    );
  }
  let title = t("admin.catDeleteUnavailableTitle", "Can't delete right now");
  let message = t("admin.catDeleteUnavailableMsg", "The menu could not be read on this device, so nothing was deleted. Reload the page and try again.");
  if (view.kind === "blocked") {
    title = t("admin.catDeleteBlockedTitle", "This category can't be deleted");
    /* The name is isolated (FSI … PDI) so a Latin name inside an Arabic
       sentence, or the reverse, cannot reorder the words around it. */
    message = t("admin.catDeleteBlockedMsg", "{name} still has {count}. Move them to another category or delete them first.")
      .replace("{name}", `\u2068${name}\u2069`)
      .replace("{count}", formatItemCount(t, view.itemCount))
      .replace("{n}", String(view.itemCount));
  } else if (view.kind === "missing") {
    title = t("admin.deleteCategory", "Delete Category");
    message = t("admin.catNotFound", "This category no longer exists.");
  }
  return (
    <ConfirmDialog
      title={title}
      message={message}
      dismissLabel={t("common.close", "Close")}
      onCancel={onCancel}
      fallbackFocus={fallbackFocus}
    />
  );
}

/* Every Categories confirmation: layered (Escape reaches only the top
   dialog), focus moved in on open and returned on close. Without onConfirm
   it is an explanation with a single way out (dismissLabel). */
function ConfirmDialog({ title, message, detail, confirmLabel, confirmVariant = "primary", autofocusCancel = false, dismissLabel, onCancel, onConfirm, fallbackFocus }) {
  const { t } = useLanguage();
  useDialogFocus(true, { fallback: fallbackFocus });
  const busy = useRef(false);
  const informational = typeof onConfirm !== "function";
  return (
    <Modal
      open
      layered
      onClose={onCancel}
      title={title}
      className="modal--cat-dialog"
      footer={informational ? (
        <Button variant="outline" onClick={onCancel} data-autofocus="">
          {dismissLabel || t("common.close", "Close")}
        </Button>
      ) : (
        <>
          <Button variant="ghost" onClick={onCancel} data-autofocus={autofocusCancel ? "" : undefined}>
            {t("common.cancel", "Cancel")}
          </Button>
          <Button
            variant={confirmVariant}
            data-autofocus={autofocusCancel ? undefined : ""}
            onClick={() => { if (busy.current) return; busy.current = true; onConfirm(); }}
          >
            {confirmLabel}
          </Button>
        </>
      )}
    >
      <p className="ad-cancel-modal__msg">{message}</p>
      {detail && <p className="cg-dialog__detail">{detail}</p>}
    </Modal>
  );
}
