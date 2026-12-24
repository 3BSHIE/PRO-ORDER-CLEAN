/**
 * menuData — localStorage-backed menu (categories + items) storage for the
 * demo, replacing direct edits to src/data/mockMenu.js with a real Admin
 * Menu Management interface (Phase 21).
 *
 * Why localStorage (not a static import)?
 *   mockMenu.js's CATEGORIES/MENU_ITEMS remain the *seed* data — on first
 *   load in a browser, this module copies them into localStorage once, and
 *   every read/write after that goes through here instead. This mirrors the
 *   exact same pattern already used for orders (customerOrders.js): mock
 *   storage today, a real backend API swap tomorrow, callers unaffected.
 *
 * Restaurant isolation (Phase 21 architecture review):
 *   Every function below takes a `restaurantSlug` as its first argument and
 *   reads/writes a key scoped to that restaurant alone
 *   (`pro_order_menu_categories:<slug>` / `pro_order_menu_items:<slug>`).
 *   This demo only ships one restaurant (Lumière), but the storage layer
 *   itself must never assume that — editing Lumière's menu must be
 *   physically incapable of touching any other restaurant's data, the same
 *   way two tenants in a real multi-restaurant backend would each get their
 *   own row/partition. There is no shared "global menu" key.
 *
 * Live updates across screens:
 *   Every write dispatches a "pro-order-menu-change" CustomEvent carrying
 *   { restaurantSlug } in its detail (same architecture as the language
 *   system's "pro-order-language-change"). src/lib/useMenuData.js
 *   subscribes to it and only refreshes when the event's restaurantSlug
 *   matches the one it was called with, so the customer Menu screen, Item
 *   Details Modal, Cart, and Tracking all pick up Admin's edits to *their*
 *   restaurant immediately, without a page reload — and are never disturbed
 *   by an edit happening on a different restaurant's menu.
 *
 * What is intentionally NOT touched:
 *   Orders already placed store their own frozen snapshot of item name,
 *   price, and customizations at the moment of purchase (see
 *   src/lib/customerOrders.js) — editing or deleting a menu item here never
 *   rewrites historical order data, exactly like changing a payment
 *   method's label never rewrites past receipts.
 */

import { CATEGORIES as SEED_CATEGORIES, MENU_ITEMS as SEED_ITEMS } from "../data/mockMenu.js";
import { validateItemPrices } from "./menuPricing.js";
import { parseSortOrder } from "./menuSortOrder.js";
import { normalizeChoiceGroups } from "./choiceRules.js";
import { normalizeZaatarKnowledge } from "./zaatarKnowledge.js";
import { can, PERMISSIONS } from "./permissions.js";
import {
  FALLBACK_TIME_ZONE,
  getUsableSchedule,
  planCategoryAvailabilityToggle,
  resolveTimeZone,
} from "./categoryVisibility.js";

const CATEGORIES_KEY_PREFIX = "pro_order_menu_categories";
const ITEMS_KEY_PREFIX = "pro_order_menu_items";

export const MENU_CHANGE_EVENT = "pro-order-menu-change";

function categoriesKey(restaurantSlug) {
  return `${CATEGORIES_KEY_PREFIX}:${restaurantSlug}`;
}
function itemsKey(restaurantSlug) {
  return `${ITEMS_KEY_PREFIX}:${restaurantSlug}`;
}

/* Generates a short, collision-safe id for anything created through this
   module (categories, items, choice groups, choice options, paid add-ons).
   Doesn't need to be pretty or sequential — it's never shown to a customer,
   only ever used as a lookup key. */
function genId(prefix) {
  return `${prefix}_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

function notifyChange(restaurantSlug) {
  try {
    window.dispatchEvent(new CustomEvent(MENU_CHANGE_EVENT, { detail: { restaurantSlug } }));
  } catch {
    // no-op if window/CustomEvent unavailable (e.g. non-browser test runner)
  }
}

/** Seed this restaurant's localStorage slot from mockMenu.js exactly once,
    if nothing is stored yet for it. Each restaurant gets its own copy of
    the seed data — editing one never touches another's key. */
function seedIfEmpty(restaurantSlug) {
  try {
    if (localStorage.getItem(categoriesKey(restaurantSlug)) === null) {
      localStorage.setItem(categoriesKey(restaurantSlug), JSON.stringify(SEED_CATEGORIES));
    }
    if (localStorage.getItem(itemsKey(restaurantSlug)) === null) {
      localStorage.setItem(itemsKey(restaurantSlug), JSON.stringify(SEED_ITEMS));
    }
  } catch {
    // localStorage unavailable — getCategories/getMenuItems fall back to seed data directly
  }
}

/* Phase 28 — normalize the visibility fields on read instead of migrating
   stored records. Categories created before this phase have none of them,
   and this guarantees every consumer (customer menu, admin list, cashier
   card) sees one complete, predictable shape without a migration step and
   without changing how those older categories behave: absent isVisible
   reads as visible, absent visibilityMode reads as "always". */
function normalizeCategory(category) {
  return {
    ...category,
    /* Phase 113.0 — the Special Category designation. Normalized here for
       the same reason the visibility fields are: every category written
       before this phase has no such key, and reading it as `false` means
       those categories keep behaving exactly as they always have, with no
       migration and no rewrite of stored data.

       Strict `=== true`, not truthiness: only a category that has actually
       been designated is special. */
    isSpecial: category.isSpecial === true,
    isVisible: category.isVisible !== false,
    visibilityMode: category.visibilityMode === "scheduled" ? "scheduled" : "always",
    visibleFrom: typeof category.visibleFrom === "string" ? category.visibleFrom : "",
    visibleUntil: typeof category.visibleUntil === "string" ? category.visibleUntil : "",
  };
}

/** This restaurant's categories, sorted by sortOrder (never null — falls
    back to the seed list). Visibility fields are normalized (see above). */
export function getCategories(restaurantSlug) {
  seedIfEmpty(restaurantSlug);
  try {
    const raw = localStorage.getItem(categoriesKey(restaurantSlug));
    const list = raw ? JSON.parse(raw) : SEED_CATEGORIES;
    return [...list]
      .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
      .map(normalizeCategory);
  } catch {
    return SEED_CATEGORIES.map(normalizeCategory);
  }
}

/* Phase 80 — the same read-time normalization normalizeCategory does above,
   applied to choice groups. An item stored before this phase carries
   `required` and no minSelections, and its options carry no isAvailable;
   normalizing here means every consumer — the customer sheet, the Admin
   editor, the cart validator, the order gate — sees one complete shape
   without a migration step, and no older product changes behaviour.

   The legacy `required` key is dropped by the normalizer rather than kept
   beside minSelections, so the two can never disagree. It stays in storage
   until the next save rewrites that product, and nothing reads it. */
function normalizeItem(item) {
  return { ...item, choices: normalizeChoiceGroups(item?.choices) };
}

/** This restaurant's menu items (never null — falls back to the seed list).
    Choice-group rules and option availability are normalized (see above). */
export function getMenuItems(restaurantSlug) {
  seedIfEmpty(restaurantSlug);
  try {
    const raw = localStorage.getItem(itemsKey(restaurantSlug));
    const list = raw ? JSON.parse(raw) : SEED_ITEMS;
    return list.map(normalizeItem);
  } catch {
    return SEED_ITEMS.map(normalizeItem);
  }
}

/* ── Phase 130.1 — a strictly read-only view of the guest menu ──────────
   getCategories()/getMenuItems() seed an empty slot on first read, which is
   right for the live menu and wrong for a preview: opening Restaurant
   Settings' guest menu preview must not write anything. This reads the same
   keys with the same normalization and, when a slot is empty, answers with
   the same seed list the live menu would have written — in memory only.
   Nothing here calls setItem or dispatches an event. */
export function peekMenu(restaurantSlug) {
  const read = (key, seed) => {
    try {
      const raw = localStorage.getItem(key);
      const list = raw ? JSON.parse(raw) : seed;
      return Array.isArray(list) ? list : seed;
    } catch {
      return seed;
    }
  };
  const categories = [...read(categoriesKey(restaurantSlug), SEED_CATEGORIES)]
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
    .map(normalizeCategory);
  const items = read(itemsKey(restaurantSlug), SEED_ITEMS).map(normalizeItem);
  return { categories, items };
}

/* ── Phase 95.2 — the raw stored list, with NO read-time normalization ────
   getCategories()/getMenuItems() deliberately normalize what they return
   (Phase 28 and Phase 80) and getCategories() also sorts. That is right for
   every CONSUMER: one predictable shape, no migration step.

   It is wrong as the basis of a targeted write. A setter that reads through
   those functions and saves the result persists the normalization of every
   record in the list — so flipping one product's availability also rewrote
   the customization groups of seven others (`required: true` becoming
   `minSelections: 1`, `isAvailable` added to every option), and flipping one
   category's switch re-serialized the whole catalogue in sorted order.
   Semantically equivalent, but a routine availability toggle should not
   produce a diff across records nobody touched.

   So the two availability setters below read THIS instead: exactly what is
   in storage, unsorted and untransformed. They patch one field on one record
   and write the list back, leaving every other byte as it was found. Since
   Phase 126.1e the product create/update/delete writers start from it too,
   through readItemsForWrite just below, and since Phase 126.2 every category
   writer does, through readCategoriesForWrite.

   Returns null when nothing usable is stored, which the callers treat the
   same way they treat a missing id. */
function readStoredList(storageKey) {
  try {
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Phase 126.1e — the list a single-product write starts from.
 *
 * createMenuItem, updateMenuItem and deleteMenuItem used to read through
 * getMenuItems() and save what it returned: the trap described above, in the
 * three writers Phase 95.2 did not reach. Because the consumer view is
 * normalized, adding, editing or deleting ONE product wrote the read
 * normalization of every other product back to storage — legacy `required`
 * dropped, selection bounds and option `isAvailable` stamped in, choice-group
 * keys reordered, and a stored condition the normalizer cannot read deleted
 * outright. Starting from exactly what is stored means a record nobody
 * touched is written back byte for byte as it was found.
 *
 * Two storage states, kept apart on purpose:
 *
 *   · Nothing stored yet — a restaurant's first use. seedIfEmpty() writes the
 *     shipped seed menu first, exactly as before, and the write goes on top
 *     of it. (The seeded products now stay as shipped instead of being
 *     persisted in normalized form.)
 *   · Something stored that cannot be used — not JSON, not an array, empty,
 *     or storage that throws. Returns null and the writer refuses.
 *     getMenuItems() answers this state with the seed menu so consumers still
 *     render; a writer that trusted the same answer saved the demo menu plus
 *     its change over whatever was there, and over unavailable storage
 *     reported success for a write that never happened. Reads are unchanged;
 *     only the write stops.
 *
 * @param {string} restaurantSlug
 * @returns {object[]|null} the stored items, or null when none are usable
 */
function readItemsForWrite(restaurantSlug) {
  seedIfEmpty(restaurantSlug);
  return readStoredList(itemsKey(restaurantSlug));
}

/**
 * Phase 126.2 — the list a category write starts from. The category twin of
 * readItemsForWrite above, for the same defect.
 *
 * createCategory, updateCategory, deleteCategory and reorderCategories used
 * to read through getCategories() and save what it returned. That view is
 * normalized (isSpecial, isVisible, visibilityMode, visibleFrom and
 * visibleUntil stamped onto every record that predates them) and SORTED, so
 * adding, renaming, deleting or moving ONE category wrote that normalization
 * into every other category and re-serialized the whole list in display
 * order. Starting from exactly what is stored means a category nobody
 * touched is written back byte for byte, at the index it was found.
 *
 * The same two storage states as the product writers, kept apart the same way:
 *
 *   · Nothing stored yet — seedIfEmpty() writes the shipped seed first, as
 *     before, and the write goes on top of it.
 *   · Something stored that cannot be used — not JSON, not an array, empty,
 *     storage that throws, or a list holding an entry that is not a category
 *     record at all. Returns null and the writer refuses. getCategories()
 *     answers this state with the seed list so consumers still render; a
 *     writer that trusted the same answer saved the demo categories plus its
 *     change over whatever was there.
 *
 * @param {string} restaurantSlug
 * @returns {object[]|null} the stored categories, or null when none are usable
 */
function readCategoriesForWrite(restaurantSlug) {
  seedIfEmpty(restaurantSlug);
  const stored = readStoredList(categoriesKey(restaurantSlug));
  if (!stored) return null;
  return stored.every((c) => c !== null && typeof c === "object" && !Array.isArray(c)) ? stored : null;
}

/* Phase 126.2 — the stored list in the order consumers see it: the same
   comparator getCategories() sorts with, over the same stored order, so ties
   break the same way. Writers use it only to ANSWER ordering questions (who
   holds the Special designation first, what the current sequence is); what
   they save is built from the stored records themselves. */
function inDisplayOrder(stored) {
  return [...stored].sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0));
}

/* Phase 126.2 — which category consumers currently see as the Special one:
   the first designated record in display order, exactly what
   getSpecialCategory() reports. `=== true` matches normalizeCategory(). */
function specialHolderId(stored) {
  return inDisplayOrder(stored).find((c) => c.isSpecial === true)?.id ?? null;
}

/**
 * Phase 119.0 — rewrite the stored product list WITHOUT normalizing it.
 *
 * Deleting a shared custom label has to strip that label's id from every
 * product carrying it. Doing that through getMenuItems + saveMenuItems would
 * persist read-time normalization across the whole catalogue — the trap
 * readStoredList above exists to avoid — so a label deletion would produce a
 * diff on products nobody touched.
 *
 * This reads exactly what is stored, hands it to the caller's transform, and
 * writes the result back. The transform is expected to return untouched
 * records BY IDENTITY, which is what lets the equality check below skip the
 * write entirely when no product actually referenced the label.
 *
 * Nothing stored means the restaurant is still on the seeded demo menu, which
 * cannot reference a custom label, so there is nothing to clean and nothing
 * is written.
 *
 * @param {string} restaurantSlug
 * @param {(items:object[]) => object[]} transform
 * @returns {boolean} whether anything was written
 */
export function saveMenuItemsRaw(restaurantSlug, transform) {
  const stored = readStoredList(itemsKey(restaurantSlug));
  if (!stored) return false;
  const next = transform(stored);
  const changed =
    next.length !== stored.length || next.some((item, i) => item !== stored[i]);
  if (!changed) return false;
  saveMenuItems(restaurantSlug, next);
  return true;
}

/**
 * Phase 113.0 — AT MOST ONE Special Category per restaurant.
 *
 * The rule is enforced here, on the list about to be written, rather than by
 * the callers: a create and an update both go through this, so there is one
 * definition of the invariant and no path that can write two designations.
 * It is applied to the WHOLE list in a single pass, which is what makes the
 * replacement atomic — storage never holds two special categories, not even
 * for the instant between clearing the old one and setting the new one.
 *
 * Restaurant scope is structural: this list is already one restaurant's
 * categories, read from that restaurant's own key, so a designation here can
 * never reach another restaurant's menu.
 *
 * @param {object[]} list     the categories about to be saved
 * @param {string|null} keepId the id that should hold the designation, or
 *                             null to clear it everywhere
 * @returns {object[]} a new list in which at most one category is special
 */
function withSingleSpecial(list, keepId) {
  return list.map((c) => {
    const shouldBeSpecial = keepId != null && c.id === keepId;
    /* Written only when it actually changes, so a save that has nothing to do
       with the designation does not rewrite every category record. */
    if ((c.isSpecial === true) === shouldBeSpecial) return c;
    return { ...c, isSpecial: shouldBeSpecial };
  });
}

/**
 * Phase 113.0 — which category currently holds the designation, if any.
 * @param {string} restaurantSlug
 * @returns {object|null} the special category, or null
 */
export function getSpecialCategory(restaurantSlug) {
  return getCategories(restaurantSlug).find((c) => c.isSpecial) || null;
}

/**
 * Phase 127.0 — reports whether the write actually landed. It used to fail
 * silently, so a full or blocked storage still let every category write
 * report success while nothing changed. Callers that ignore the result behave
 * exactly as before; the change event is sent either way, so every open view
 * re-reads what storage really holds.
 * @returns {boolean} true when the list was stored
 */
function saveCategories(restaurantSlug, categories) {
  let stored = true;
  try {
    localStorage.setItem(categoriesKey(restaurantSlug), JSON.stringify(categories));
  } catch {
    // localStorage unavailable or full — matches customerOrders.js's pattern
    stored = false;
  }
  notifyChange(restaurantSlug);
  return stored;
}

function saveMenuItems(restaurantSlug, items) {
  try {
    localStorage.setItem(itemsKey(restaurantSlug), JSON.stringify(items));
  } catch {
    // localStorage unavailable — fail silently
  }
  notifyChange(restaurantSlug);
}

/**
 * Trim merchant-authored text without destroying its shape (Phase 98.0).
 *
 * Since Phase 97.7 a name or description is EITHER a legacy string or a
 * localized { en, ar } object. The create paths below used to call
 * (value || "").trim() unconditionally, which throws on the object shape —
 * so creating a product or a category with an Arabic name crashed.
 *
 * A string is still trimmed exactly as before. An object is passed through
 * untouched, which is both correct and consistent: the Admin editors already
 * run every localized value through trimLocalizedText before calling in, and
 * updateCategory/updateMenuItem spread their patch without trimming at all.
 * Create was the only path that stringified merchant content, and that is
 * precisely why it was the only one that broke.
 */
function trimAuthored(value) {
  if (typeof value === "string") return value.trim();
  return value ?? "";
}

/* ═══════════════════════════════════════════ Categories ═══════════════════ */

/**
 * @param {string} restaurantSlug
 * @param {object} data — { name, imageUrl, isActive, isVisible,
 *   visibilityMode, visibleFrom, visibleUntil, isSpecial } (and the legacy
 *   `emoji`, see below)
 * @returns {object|null} the created category, or null (nothing written) when
 *   the stored list cannot be used — Phase 126.2, see readCategoriesForWrite —
 *   and, since Phase 127.0, null when the write itself fails
 */
export function createCategory(
  restaurantSlug,
  {
    name,
    emoji,
    imageUrl,
    isActive = true,
    isVisible = true,
    visibilityMode = "always",
    visibleFrom = "",
    visibleUntil = "",
    /* Phase 113.0 — a category may be created already designated. */
    isSpecial = false,
  }
) {
  /* Phase 126.2 — the stored list, not the normalized view, because it is
     written back below. sortOrder is a field the read normalizer never
     touches, so the next position comes out exactly as before. */
  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return null;
  const maxSort = stored.reduce((max, c) => Math.max(max, c.sortOrder || 0), 0);
  /* Phase 127.0 — category emoji is discontinued. Nothing in the app shows
     or edits it any more, so a new category no longer has one invented for
     it (this used to default to "🍽️"). A caller that still passes one — an
     older integration — has it stored exactly as before; existing records
     keep theirs, untouched. */
  const legacyEmoji = typeof emoji === "string" ? emoji.trim() : "";
  const category = {
    id: genId("cat"),
    name: trimAuthored(name),
    ...(legacyEmoji ? { emoji: legacyEmoji } : {}),
    imageUrl: (imageUrl || "").trim() || null,
    sortOrder: maxSort + 1,
    isActive: !!isActive,
    /* Phase 28 visibility fields — see src/lib/categoryVisibility.js for how
       these three combine with isActive to decide customer visibility. */
    isVisible: isVisible !== false,
    visibilityMode: visibilityMode === "scheduled" ? "scheduled" : "always",
    visibleFrom: (visibleFrom || "").trim(),
    visibleUntil: (visibleUntil || "").trim(),
    isSpecial: isSpecial === true,
  };
  /* One write, invariant applied to the whole list: creating a special
     category clears any previous one in the same save. Appended after the
     stored records, which keep their positions; display order comes from
     sortOrder, and this one sorts last either way. */
  const next = withSingleSpecial(
    [...stored, category],
    isSpecial === true ? category.id : specialHolderId(stored)
  );
  if (!saveCategories(restaurantSlug, next)) return null;
  return next.find((c) => c.id === category.id) || category;
}

/**
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @param {object} patch — any subset of { name, emoji, imageUrl, isActive,
 *   isSpecial, visibilityMode, visibleFrom, visibleUntil }
 * @param {{now?: Date}} [options] — Phase 127.0: the clock used to decide
 *   whether a temporary override is still live (tests pass a fixed one)
 * @returns {object|null} the updated category (normalized, as getCategories()
 *   returns it), or null if not found — and, since Phase 126.2, null with
 *   nothing written when the stored list cannot be used; since Phase 127.0
 *   also null when the write itself fails
 */
export function updateCategory(restaurantSlug, categoryId, patch, { now = new Date() } = {}) {
  /* Phase 126.2 — patched onto the STORED record, inside the stored list.
     Every other category is written back exactly as found, at the index it
     was found; only this record takes the patch. Fields the patch does not
     mention stay exactly as stored — present or absent — rather than being
     filled in by the read normalizer. (The Admin editor always sends the
     full set of fields it shows, so what it saves is unchanged.) */
  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return null;
  const idx = stored.findIndex((c) => c.id === categoryId);
  if (idx === -1) return null;

  const updated = { ...stored[idx], ...patch };
  /* Phase 127.0 — a temporary override was computed from the schedule's
     boundaries. When this save changes that schedule materially (Always ↔
     Scheduled, or a different start or end), the override would describe a
     window that no longer exists, so it is ended here, in the same write,
     rather than left to run out against obsolete times. It is marked rather
     than deleted, so the record still says who set it and why it ended. The
     read-side check in categoryVisibility.getActiveOverride ignores it
     either way. A save that leaves the schedule alone — a rename, a new
     picture, the Special designation — never touches it. */
  if (scheduleChanged(stored[idx], updated) && overrideIsLive(stored[idx], now)) {
    updated.availabilityOverride = {
      ...stored[idx].availabilityOverride,
      canceledAt: now.toISOString(),
      cancelReason: "schedule_changed",
    };
  }
  const merged = stored.map((c, i) => (i === idx ? updated : c));

  /* Phase 113.0 — who should hold the designation after this save?

     A patch that mentions isSpecial is the authority: true moves it here and
     clears it everywhere else in the same write, false clears it from this
     category. A patch that does not mention it at all (a rename, an icon
     change, a schedule edit) leaves whoever had it holding it — so editing
     an unrelated category can never disturb the designation. */
  const mentionsSpecial = Object.prototype.hasOwnProperty.call(patch, "isSpecial");
  let keepId;
  if (!mentionsSpecial) {
    /* The patch leaves isSpecial as stored, so the holder is whoever held it
       before this save. */
    keepId = specialHolderId(stored);
  } else if (patch.isSpecial === true) {
    keepId = categoryId;
  } else {
    /* Turning THIS one off must not clear a designation another category
       legitimately holds. */
    keepId = specialHolderId(stored.filter((c) => c.id !== categoryId));
  }

  const next = withSingleSpecial(merged, keepId);
  if (!saveCategories(restaurantSlug, next)) return null;
  /* Normalized on the way out only, the shape callers have always received —
     the normalization never reaches storage. */
  return normalizeCategory(next[idx]);
}

/* Phase 127.0 — the schedule as it governs availability: the mode, and the
   two times only when the mode is Scheduled (an Always Available category's
   leftover times decide nothing). */
function scheduleKey(category) {
  if (category?.visibilityMode !== "scheduled") return "always";
  const from = typeof category.visibleFrom === "string" ? category.visibleFrom.trim() : "";
  const until = typeof category.visibleUntil === "string" ? category.visibleUntil.trim() : "";
  return `scheduled|${from}|${until}`;
}
function scheduleChanged(before, after) {
  return scheduleKey(before) !== scheduleKey(after);
}
/* An override record that has not been ended and has not yet run out. */
function overrideIsLive(category, now) {
  const o = category?.availabilityOverride;
  if (!o || typeof o !== "object" || Array.isArray(o) || o.canceledAt) return false;
  const expires = typeof o.expiresAt === "string" ? Date.parse(o.expiresAt) : NaN;
  return Number.isFinite(expires) && now.getTime() < expires;
}

/* Phase 127.0 — who did it, as a snapshot, in the shape staffCallData's
   resolvedBy already uses. A later rename or removal of the account must not
   rewrite history, and a session without a name records only what it has. */
function actorFromSession(session) {
  if (!session || typeof session !== "object") return null;
  return {
    id: session.username ? String(session.username) : null,
    name: session.name ? String(session.name).slice(0, 80) : null,
    role: session.role ? String(session.role) : null,
  };
}

/**
 * Phase 127.0 — the ONE availability control, for Admin and Cashier alike.
 *
 * Runs planCategoryAvailabilityToggle (categoryVisibility.js) against the
 * STORED record at the moment of writing and applies its answer to that one
 * record:
 *
 *   set            → isVisible (and, for an Admin returning a category an
 *                    Admin once took off the menu, isActive:true)
 *   override       → the same, plus `availabilityOverride` {state, createdAt,
 *                    expiresAt, schedule, timeZone, actor}; the schedule
 *                    itself is never edited
 *   cancelOverride → the override is marked ended (canceledAt, canceledBy);
 *                    the schedule resumes at once
 *
 * Guards, in order, each refusing with nothing written:
 *   forbidden            the session may not change availability at all
 *   storage_unavailable  the stored list cannot be used (Phase 126.2)
 *   not_found            no such category
 *   duplicate_stored_ids two stored records share the id — which one would
 *                        be meant cannot be known
 *   stale                `expect` ({kind, target}, what the screen asked the
 *                        user to confirm) no longer matches what the press
 *                        would do now — the window opened, or another screen
 *                        changed it, while the dialog was open
 *   forbidden_inactive   the category was taken off the menu by an Admin and
 *                        this session (a Cashier) may not return it
 *
 * Only this one category is written; every other record — and its position —
 * is written back exactly as found, products are never read for writing, and
 * a read never writes. The permission checks repeat the screen's on purpose:
 * this is exported, and the boundary should not depend on every caller
 * remembering it.
 *
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @param {{session: object, timeZone?: string, now?: Date, expect?: {kind: string, target: string}}} options
 * @returns {{ok: true, kind: string, target: string, category: object} | {ok: false, reason: string}}
 *   reasons include "write_failed" — storage refused the write; nothing changed
 */
export function changeCategoryAvailability(restaurantSlug, categoryId, { session, timeZone, now = new Date(), expect } = {}) {
  if (!can(session, PERMISSIONS.CATEGORIES_TOGGLE_AVAILABILITY)) return { ok: false, reason: "forbidden" };
  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return { ok: false, reason: "storage_unavailable" };
  const matches = stored.filter((c) => c.id === categoryId).length;
  if (matches === 0) return { ok: false, reason: "not_found" };
  if (matches > 1) return { ok: false, reason: "duplicate_stored_ids" };
  const idx = stored.findIndex((c) => c.id === categoryId);
  const current = stored[idx];

  const plan = planCategoryAvailabilityToggle(normalizeCategory(current), {
    timeZone,
    now,
    canReactivate: can(session, PERMISSIONS.CATEGORIES_EDIT),
  });
  if (expect && (expect.kind !== plan.kind || expect.target !== plan.target)) {
    return { ok: false, reason: "stale", kind: plan.kind, target: plan.target };
  }
  if (plan.kind === "blocked") {
    return { ok: false, reason: plan.reason === "inactive" ? "forbidden_inactive" : "blocked" };
  }

  const actor = actorFromSession(session);
  const at = now.toISOString();
  let updated;
  if (plan.kind === "set") {
    updated = { ...current, ...plan.patch };
  } else if (plan.kind === "override") {
    const win = getUsableSchedule(normalizeCategory(current));
    updated = {
      ...current,
      ...plan.patch,
      availabilityOverride: {
        state: plan.state,
        createdAt: at,
        expiresAt: plan.expiresAt.toISOString(),
        schedule: { from: win.fromText, until: win.untilText },
        timeZone: resolveTimeZone(timeZone || FALLBACK_TIME_ZONE),
        actor,
      },
    };
  } else {
    updated = {
      ...current,
      availabilityOverride: { ...current.availabilityOverride, canceledAt: at, canceledBy: actor },
    };
  }

  const list = stored.slice();
  list[idx] = updated;
  if (!saveCategories(restaurantSlug, list)) return { ok: false, reason: "write_failed" };
  return { ok: true, kind: plan.kind, target: plan.target, category: normalizeCategory(updated) };
}

/**
 * Phase 28 — flip ONLY the operational visibility flag.
 *
 * Deliberately separate from updateCategory(): this is the one category
 * write a Cashier is allowed to make, and it must be incapable of touching
 * name, emoji, image, sortOrder, isActive, or the schedule. A surgical patch
 * also means a Cashier toggling from Overview can never clobber an Admin
 * editing the same category in Category Management, and vice versa — the
 * same concurrency lesson as Busy Mode in Phase 26.
 *
 * Note it never modifies visibilityMode/visibleFrom/visibleUntil: manual
 * visibility and scheduled visibility stay independent concepts, so turning
 * a category back on does not wipe its schedule.
 *
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @param {boolean} isVisible
 * @returns {object|null} the updated category, or null if not found
 */
export function setCategoryVisible(restaurantSlug, categoryId, isVisible) {
  /* Phase 95.2 — raw, so the schedule fields, sortOrder, emoji, imageUrl and
     the stored ORDER of the list are all left exactly as found. Reading
     through getCategories() here used to normalize and re-sort every
     category on every toggle. Phase 126.2 — through the shared category
     write helper, which seeds first exactly as this did and also refuses a
     list holding an entry that is not a category record. */
  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return null;

  const idx = stored.findIndex((c) => c.id === categoryId);
  if (idx === -1) return null;

  const next = isVisible !== false;
  /* Strict compare: a legacy category with no isVisible key is not equal to
     `true`, so turning one explicitly on still writes the field it is being
     asked to write. Identical values write nothing at all. */
  if (stored[idx].isVisible === next) return normalizeCategory(stored[idx]);

  const updated = { ...stored[idx], isVisible: next };
  const list = stored.slice();
  list[idx] = updated;
  saveCategories(restaurantSlug, list);
  /* Normalized on the way out, because callers expect the same shape
     getCategories() hands them — the normalization just never reaches
     storage. */
  return normalizeCategory(updated);
}

/**
 * Phase 95.1 — flip ONLY a product's availability.
 *
 * The product-side twin of setCategoryVisible above, and for the same
 * reasons. This is the one menu-item write a Cashier is allowed to make, so
 * it must be structurally incapable of touching name, price, description,
 * image, flags, customization groups or add-ons: a Cashier who can 86 the
 * salmon must not be able to reprice it, and no UI mistake can widen that.
 *
 * Being surgical also settles concurrency the way Busy Mode did in Phase 26:
 * a Cashier marking an item unavailable mid-service cannot clobber an Admin
 * who is editing that same item in the product editor, and the Admin's save
 * cannot silently resurrect the item the Cashier just pulled.
 *
 * @param {string} restaurantSlug
 * @param {string} itemId
 * @param {boolean} isAvailable
 * @returns {object|null} the updated item, or null if not found
 */
export function setMenuItemAvailable(restaurantSlug, itemId, isAvailable) {
  seedIfEmpty(restaurantSlug);
  /* Phase 95.2 — raw, so the choice groups, options, add-ons, price, image,
     flags and sortOrder of THIS item and of every other item are left byte
     for byte as found. Reading through getMenuItems() here used to run the
     Phase 80 choice-group normalizer over the whole menu and persist it, so
     one availability toggle rewrote unrelated products' customization. */
  const stored = readStoredList(itemsKey(restaurantSlug));
  if (!stored) return null;

  const idx = stored.findIndex((i) => i.id === itemId);
  if (idx === -1) return null;

  const next = isAvailable !== false;
  if (stored[idx].isAvailable === next) return normalizeItem(stored[idx]);

  const updated = { ...stored[idx], isAvailable: next };
  const list = stored.slice();
  list[idx] = updated;
  saveMenuItems(restaurantSlug, list);
  /* Normalized on the way out only — storage keeps the original shape. */
  return normalizeItem(updated);
}

/* Phase 126.2a — why a category delete would be refused right now, or null
   when it would go ahead. The single source of truth for deleteCategory()
   and for checkCategoryDelete(), so the confirmation dialog and the delete
   itself can never disagree.

   Both facts the rule depends on are read from storage itself. The product
   count used to come from getMenuItems(), which answers unreadable product
   storage with the demo seed menu. Two wrong answers followed: a category
   whose id the seed also uses was refused as "has items" on the strength of
   demo products, and any other category was deleted although its real
   products could not be read — orphaning them. Unusable storage on either
   side is now "storage_unavailable". With readable storage every answer is
   the same as before (normalizeItem never touches categoryId). */
function categoryDeleteRefusal(restaurantSlug, categoryId, stored) {
  if (!stored) return { ok: false, reason: "storage_unavailable" };
  if (!stored.some((c) => c.id === categoryId)) {
    return { ok: false, reason: "not_found" };
  }
  const items = readItemsForWrite(restaurantSlug);
  if (!items) return { ok: false, reason: "storage_unavailable" };
  const itemCount = items.filter((i) => i?.categoryId === categoryId).length;
  if (itemCount > 0) {
    return { ok: false, reason: "has_items", itemCount };
  }
  return null;
}

/**
 * Phase 126.2a — what deleteCategory() would answer right now, without
 * deleting anything: the same checks, in the same order, on the same reads.
 * The Admin confirmation dialog uses it to choose its message, so it never
 * claims products block a delete that something else blocks. Writes nothing
 * beyond the first-use seed every menu read already performs.
 *
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @returns {{ok: boolean, reason?: "not_found"|"has_items"|"storage_unavailable", itemCount?: number}}
 */
export function checkCategoryDelete(restaurantSlug, categoryId) {
  return categoryDeleteRefusal(restaurantSlug, categoryId, readCategoriesForWrite(restaurantSlug)) ?? { ok: true };
}

/**
 * Deletes a category — but only if no menu item still references it, to
 * avoid silently orphaning products (they'd stop appearing in the grouped
 * customer menu with no obvious explanation). The caller (Admin UI) is
 * expected to move or delete those items first.
 *
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @returns {{ok: boolean, reason?: "not_found"|"has_items"|"storage_unavailable", itemCount?: number}}
 *   "storage_unavailable" (Phase 126.2) — the stored list cannot be used;
 *   nothing is written. See readCategoriesForWrite. Since Phase 126.2a also
 *   when the stored products cannot be read, so whether any still reference
 *   the category cannot be established. See categoryDeleteRefusal.
 */
export function deleteCategory(restaurantSlug, categoryId) {
  /* Phase 126.2 — filtered from the stored list, so the categories that
     remain are written back exactly as they were found, in the order they
     were found. The rules themselves are unchanged: a missing id and a
     category that still has products are both refused before any write. */
  const stored = readCategoriesForWrite(restaurantSlug);
  const refusal = categoryDeleteRefusal(restaurantSlug, categoryId, stored);
  if (refusal) return refusal;

  if (!saveCategories(restaurantSlug, stored.filter((c) => c.id !== categoryId))) return { ok: false, reason: "write_failed" };
  return { ok: true };
}

/**
 * Reorders categories by assigning sortOrder 1..N in the order of the given
 * id list. Any category id not present in the list keeps its old sortOrder
 * and is left where it was (defensive — should not normally happen).
 *
 * Phase 126.2 — the ordering model, the sequence the list is written in and
 * every resulting sortOrder are exactly as before. What changed is what gets
 * written: the stored records, not the normalized view, and a record whose
 * stored sortOrder already equals its new position is written back untouched.
 * So a move changes sortOrder on the records whose position actually changed
 * and nothing else on any record. When nothing would change at all, nothing
 * is written. A stored list that cannot be used is left alone.
 *
 * Phase 126.2a — the function is exported, so it guards the stored list
 * itself instead of trusting its caller. Refused before anything is written:
 * a request that is not an array (it used to throw); a request naming the
 * same id twice (that record was written twice) — both checked before
 * storage is even read; and a request naming an id that two stored records
 * share (one of them was dropped). Ids are matched exactly, through a Map,
 * so an id such as "toString" no longer matches a built-in object property
 * (which wrote an id-less record) and "7" no longer matches a stored 7 while
 * leaving it among the leftovers (which wrote it twice). Every request that
 * was valid before — a full order, a partial order, unknown ids, an empty
 * order — has exactly the result it had before.
 * @param {string} restaurantSlug
 * @param {string[]} orderedIds
 * @returns {{ok:true} | {ok:false, reason:"invalid_order"|"duplicate_ids"|"storage_unavailable"|"duplicate_stored_ids"|"write_failed"}}
 *   "write_failed" (Phase 127.0) — the order was valid but storage refused it
 */
export function reorderCategories(restaurantSlug, orderedIds) {
  /* Phase 127.0 — the body is now three shared steps, so arrangeCategories
     below applies exactly the same validation and the same ordering. Same
     checks, same order, same results as Phase 126.2a. */
  const refusal = orderRequestRefusal(orderedIds);
  if (refusal) return refusal;
  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return { ok: false, reason: "storage_unavailable" };
  if (namesSharedStoredId(stored, orderedIds)) return { ok: false, reason: "duplicate_stored_ids" };
  const list = sequenceStored(stored, orderedIds);
  if (sameRecords(list, stored)) return { ok: true };
  if (!saveCategories(restaurantSlug, list)) return { ok: false, reason: "write_failed" };
  return { ok: true };
}

/* ── Phase 127.0 — the ordering steps reorderCategories always took ──────── */

/** A request that cannot be an order: not an array, or one id named twice. */
function orderRequestRefusal(orderedIds) {
  if (!Array.isArray(orderedIds)) return { ok: false, reason: "invalid_order" };
  if (new Set(orderedIds).size !== orderedIds.length) return { ok: false, reason: "duplicate_ids" };
  return null;
}
/** Does the request name an id that two stored records share? */
function namesSharedStoredId(stored, ids) {
  const storedIdCount = new Map();
  for (const c of stored) storedIdCount.set(c.id, (storedIdCount.get(c.id) || 0) + 1);
  return ids.some((id) => storedIdCount.get(id) > 1);
}
/** sortOrder 1..N in the requested order, leftovers after, untouched records by identity. */
function sequenceStored(stored, orderedIds) {
  const categories = inDisplayOrder(stored);
  const byId = new Map(categories.map((c) => [c.id, c]));
  const next = orderedIds
    .filter((id) => byId.has(id))
    .map((id, i) => {
      const c = byId.get(id);
      return c.sortOrder === i + 1 ? c : { ...c, sortOrder: i + 1 };
    });
  // append any category ids missing from orderedIds (defensive), keeping their relative order
  const includedIds = new Set(orderedIds);
  const leftovers = categories.filter((c) => !includedIds.has(c.id));
  return [...next, ...leftovers];
}
function sameRecords(list, stored) {
  return list.length === stored.length && list.every((c, i) => c === stored[i]);
}

/**
 * Phase 127.0 — the Categories grid's Special slot: an order and the Special
 * designation, changed TOGETHER in one write, or not at all.
 *
 * Dragging the Special category out of its slot into the ordinary grid is two
 * changes — the designation goes, and the category takes the position it was
 * dropped on. Doing them as two writes would leave a moment (or, after a
 * failure, a permanent state) in which only one had happened. Here both are
 * computed from the same stored list and saved once.
 *
 *   orderedIds — optional; the full display order, exactly as
 *                reorderCategories takes it and validated the same way
 *   specialId  — optional; a category id to hold the designation, or null to
 *                clear it. Left out, whoever holds it keeps it.
 *   session    — required: changing the order needs categories.reorder and
 *                changing the designation needs categories.edit (Admin
 *                only — a Cashier holds neither)
 *
 * The one-Special invariant is the same withSingleSpecial every other path
 * uses, so a transfer writes the old holder and the new one and nothing else.
 * Records whose sortOrder and designation do not change are written back by
 * identity; when nothing changes at all, nothing is written.
 *
 * @returns {{ok: true} | {ok: false, reason: "forbidden"|"invalid_order"|"duplicate_ids"|"invalid_special"|"storage_unavailable"|"duplicate_stored_ids"|"not_found"|"write_failed"}}
 */
export function arrangeCategories(restaurantSlug, { orderedIds, specialId, session } = {}) {
  const reorder = orderedIds !== undefined;
  const designate = specialId !== undefined;
  if (reorder && !can(session, PERMISSIONS.CATEGORIES_REORDER)) return { ok: false, reason: "forbidden" };
  if (designate && !can(session, PERMISSIONS.CATEGORIES_EDIT)) return { ok: false, reason: "forbidden" };
  if (reorder) {
    const refusal = orderRequestRefusal(orderedIds);
    if (refusal) return refusal;
  }
  if (designate && specialId !== null && typeof specialId !== "string") return { ok: false, reason: "invalid_special" };
  if (!reorder && !designate) return { ok: true };

  const stored = readCategoriesForWrite(restaurantSlug);
  if (!stored) return { ok: false, reason: "storage_unavailable" };
  const named = [...(reorder ? orderedIds : []), ...(designate && specialId !== null ? [specialId] : [])];
  if (namesSharedStoredId(stored, named)) return { ok: false, reason: "duplicate_stored_ids" };
  if (designate && specialId !== null && !stored.some((c) => c.id === specialId)) return { ok: false, reason: "not_found" };

  let list = reorder ? sequenceStored(stored, orderedIds) : stored;
  if (designate) list = withSingleSpecial(list, specialId);
  if (sameRecords(list, stored)) return { ok: true };
  if (!saveCategories(restaurantSlug, list)) return { ok: false, reason: "write_failed" };
  return { ok: true };
}

/**
 * Swaps a category with its immediate neighbor (up = -1, down = +1) in
 * sortOrder — the simple, reliable reorder control the Admin UI uses
 * (up/down arrow buttons) instead of drag-and-drop.
 * @param {string} restaurantSlug
 * @param {string} categoryId
 * @param {-1|1} direction
 */
export function moveCategory(restaurantSlug, categoryId, direction) {
  const categories = getCategories(restaurantSlug); // already sorted by sortOrder
  const idx = categories.findIndex((c) => c.id === categoryId);
  if (idx === -1) return;
  const targetIdx = idx + direction;
  if (targetIdx < 0 || targetIdx >= categories.length) return; // already at an edge

  const reordered = [...categories];
  [reordered[idx], reordered[targetIdx]] = [reordered[targetIdx], reordered[idx]];
  reorderCategories(restaurantSlug, reordered.map((c) => c.id));
}

/* ═══════════════════════════════════════════ Menu items ═══════════════════ */

/**
 * @param {string} restaurantSlug
 * @param {object} data — full item shape minus id (see mockMenu.js for the
 *   canonical shape): { categoryId, name, description, price, imageUrl,
 *   isAvailable, isFeatured, isPopular, sortOrder, removableIngredients,
 *   choices, paidAddOns, promoBadge, attributes, zaatarKnowledge }
 *   zaatarKnowledge (Phase 126.1d) — optional restaurant-authored product
 *   facts for the future AI waiter; Admin-only, never rendered to guests.
 *   See src/lib/zaatarKnowledge.js.
 * @returns {{ok:true, item:object} | {ok:false, reason:string, field?:string}}
 *   Phase 66 — a write can now FAIL. Invalid money is rejected rather than
 *   coerced to 0, so callers must check .ok instead of assuming success.
 *   Phase 126.1e — also {ok:false, reason:"storage_unavailable"} (no field)
 *   when the stored list cannot be used; nothing is written. See
 *   readItemsForWrite.
 */
export function createMenuItem(restaurantSlug, data) {
  /* Phase 66 — money is validated BEFORE anything is built or written. A
     price is required on create: an item with no price is not a draft, it is
     a free item waiting to happen. Nothing is persisted unless every
     monetary field passes, so a rejected create leaves the menu untouched
     and no half-item behind. */
  const priced = validateItemPrices({
    price: data.price,
    choices: Array.isArray(data.choices) ? data.choices : [],
    paidAddOns: Array.isArray(data.paidAddOns) ? data.paidAddOns : [],
  }, { requirePrice: true });
  if (!priced.ok) return { ok: false, reason: priced.reason, field: priced.field };

  /* Phase 126.1e — the stored list, not the normalized view, because it is
     written back below. sortOrder is a top-level field the read normalizer
     never touches, so the next position comes out exactly as before. */
  const items = readItemsForWrite(restaurantSlug);
  if (!items) return { ok: false, reason: "storage_unavailable" };
  const sameCat = items.filter((i) => i?.categoryId === data.categoryId);
  const maxSort = sameCat.reduce((max, i) => Math.max(max, i.sortOrder || 0), 0);

  /* Phase 67 — an omitted sort order still means "put it last", which is how
     a new product gets a position without anyone typing one. Only a value
     that was actually supplied is judged, and an invalid one fails the whole
     create rather than being coerced to 0.

     The old test was "data.sortOrder != null", which let NaN through: NaN is
     not null, so Number(NaN) was stored and JSON later wrote it out as null.
     Requiring a usable number closes that. */
  let resolvedSortOrder = maxSort + 1;
  if (data.sortOrder !== undefined && data.sortOrder !== null && data.sortOrder !== "") {
    resolvedSortOrder = parseSortOrder(data.sortOrder);
    if (resolvedSortOrder === null) {
      return { ok: false, reason: "invalid_sort_order", field: "sortOrder" };
    }
  }

  const item = {
    id: genId("item"),
    categoryId: data.categoryId,
    name: trimAuthored(data.name),
    description: trimAuthored(data.description),
    /* Already a validated finite Number — no coercion left in this module. */
    price: priced.price,
    imageUrl: (data.imageUrl || "").trim() || null,
    isAvailable: data.isAvailable !== false,
    isFeatured: !!data.isFeatured,
    isPopular: !!data.isPopular,
    /* Phase 119.0 — createMenuItem builds its item explicitly rather than
       spreading its input, so a field that is not named here simply does not
       reach storage. Both label fields are named, and both are written in
       their resolved shape: null for "no badge chosen", [] for "no attributes
       chosen". A brand-new product is therefore never a legacy record, and
       resolvePromoBadge reads its explicit null instead of falling back to
       the old flags. */
    promoBadge: data.promoBadge ?? null,
    attributes: Array.isArray(data.attributes) ? data.attributes : [],
    /* Phase 126.1d — named here for the same reason the two label fields
       are: this builder drops whatever it does not list. Written only when
       the restaurant actually wrote something, so a product created without
       it has exactly the shape a pre-126.1d product has, and every reader
       treats an absent field as "". */
    ...(normalizeZaatarKnowledge(data.zaatarKnowledge)
      ? { zaatarKnowledge: normalizeZaatarKnowledge(data.zaatarKnowledge) }
      : {}),
    sortOrder: resolvedSortOrder,
    removableIngredients: Array.isArray(data.removableIngredients) ? data.removableIngredients : [],
    /* Phase 92 §16 — where the removals and add-ons blocks sit in the guest's
       Item Details sheet. createMenuItem builds its item explicitly rather
       than spreading its input, which is the safe default but silently drops any
       field not listed here — so these two had to be named or a brand-new
       product could never carry a configured customization order.

       Omitted stays omitted: buildCustomizationSections falls back to the
       shipped defaults when the field is absent, and writing a position
       nobody chose would make every new product look configured. */
    ...(data.removalsSortOrder != null ? { removalsSortOrder: data.removalsSortOrder } : {}),
    ...(data.addOnsSortOrder != null ? { addOnsSortOrder: data.addOnsSortOrder } : {}),
    /* The validated copies: same objects, same ids, prices normalised to
       Numbers. */
    choices: priced.choices,
    paidAddOns: priced.paidAddOns,
  };
  saveMenuItems(restaurantSlug, [...items, item]);
  return { ok: true, item };
}

/**
 * @param {string} restaurantSlug
 * @param {string} itemId
 * @param {object} patch — any subset of the item fields (see createMenuItem)
 * @returns {{ok:true, item:object} | {ok:false, reason:string, field?:string}}
 *   Phase 66 — "not_found" replaces the old null return, and invalid money
 *   is rejected atomically: on failure the stored item is unchanged.
 *   Phase 126.1e — also "storage_unavailable" when the stored list cannot be
 *   used (see readItemsForWrite). Only the target record is rewritten; the
 *   rest of the list is written back exactly as stored.
 */
export function updateMenuItem(restaurantSlug, itemId, patch) {
  const items = readItemsForWrite(restaurantSlug);
  if (!items) return { ok: false, reason: "storage_unavailable" };
  const idx = items.findIndex((i) => i?.id === itemId);
  if (idx === -1) return { ok: false, reason: "not_found" };

  /* Phase 66 — validate every monetary field the patch carries before
     touching storage. Only fields actually present are judged, so a patch
     that never mentions price (a rename, a visibility toggle) is unaffected.

     ATOMIC: the check runs to completion first and one bad nested price
     fails the entire write. Partially applying a patch — new base price
     saved, one malformed add-on dropped — would leave a product nobody
     asked for, so the stored item is left byte-for-byte unchanged instead. */
  const priced = validateItemPrices(patch);
  if (!priced.ok) return { ok: false, reason: priced.reason, field: priced.field };

  const updated = { ...items[idx], ...patch };
  if (patch.price !== undefined) updated.price = priced.price;
  /* Phase 126.1d — normalized only when the patch carries it, so a patch
     that never mentions it (every caller but the editor) leaves the stored
     text, or its absence, exactly as it was. */
  if (patch.zaatarKnowledge !== undefined) {
    updated.zaatarKnowledge = normalizeZaatarKnowledge(patch.zaatarKnowledge);
  }
  if (patch.choices !== undefined) updated.choices = priced.choices;
  if (patch.paidAddOns !== undefined) updated.paidAddOns = priced.paidAddOns;
  /* Phase 67 — validated, never coerced. Two behaviours worth naming:

     An omitted or blank sort order means "leave the position alone", not
     "move it to 0". The spread above copies patch.sortOrder even when it is
     undefined, which silently wrote undefined into storage whenever the
     editor was saved with the field cleared — so the stored value is
     restored explicitly here rather than trusting the spread. */
  if (patch.sortOrder === undefined || patch.sortOrder === null || patch.sortOrder === "") {
    updated.sortOrder = items[idx].sortOrder;
  } else {
    const nextSortOrder = parseSortOrder(patch.sortOrder);
    if (nextSortOrder === null) {
      return { ok: false, reason: "invalid_sort_order", field: "sortOrder" };
    }
    updated.sortOrder = nextSortOrder;
  }

  const next = items.map((i, idx2) => (idx2 === idx ? updated : i));
  saveMenuItems(restaurantSlug, next);
  /* Phase 126.1e — storage keeps the stored shape; the caller still gets the
     shape this function has always returned: the read-normalized product,
     except that choices supplied in the patch come back as validated. */
  return {
    ok: true,
    item: Object.prototype.hasOwnProperty.call(patch, "choices") ? updated : normalizeItem(updated),
  };
}

/**
 * Deletes a menu item. Never touches historical orders — their line items
 * are a frozen snapshot captured at purchase time (name/price/customizations
 * already copied in full), completely independent of the live catalog.
 * @param {string} restaurantSlug
 * @param {string} itemId
 * @returns {boolean} true if an item was removed (false, writing nothing,
 *   when the id is absent or the stored list cannot be used — Phase 126.1e)
 */
export function deleteMenuItem(restaurantSlug, itemId) {
  /* Phase 126.1e — filtered from the stored list, so the products that
     remain are written back exactly as they were found. */
  const items = readItemsForWrite(restaurantSlug);
  if (!items) return false;
  const next = items.filter((i) => i?.id !== itemId);
  if (next.length === items.length) return false;
  saveMenuItems(restaurantSlug, next);
  return true;
}

/* ═══════════════════════════════════════ Nested-structure id helpers ══════ */
/* Small helpers for the Admin item-editor form to generate ids for new
   choice groups / choice options / paid add-ons as the admin adds rows —
   these are plain functions (no storage side effects, no restaurant scoping
   needed) since the editor keeps a draft item in local component state
   until "Save" is clicked. */

export function genChoiceGroupId() {
  return genId("choice");
}
export function genChoiceOptionId() {
  return genId("opt");
}
export function genAddOnId() {
  return genId("ao");
}

/**
 * Demo-only helper: wipe one restaurant's menu customizations and re-seed
 * from mockMenu.js. Not wired into any customer-facing UI. Only clears the
 * given restaurant's keys — never touches any other restaurant's data.
 * @param {string} restaurantSlug
 */
export function resetMenuData(restaurantSlug) {
  try {
    localStorage.removeItem(categoriesKey(restaurantSlug));
    localStorage.removeItem(itemsKey(restaurantSlug));
  } catch {
    // ignore
  }
  notifyChange(restaurantSlug);
}
