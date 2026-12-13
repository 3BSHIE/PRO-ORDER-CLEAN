/**
 * categoryArrangement — Phase 127.0. Pure functions that turn a gesture on
 * the Categories grid into the request the data layer takes.
 *
 * The grid shows the Special Category in a fixed slot at its start and every
 * other category after it, in display order. Storage knows nothing about a
 * slot: the Special category is an ordinary record with a sortOrder like any
 * other, and the customer menu lifts it to the front at read time. So a
 * gesture on the grid has to be translated back into the one full display
 * order reorderCategories / arrangeCategories expect — and that translation
 * is where duplicated or missing ids could creep in. It lives here, in one
 * place, with no DOM and no storage, so the regression suite can check it
 * directly.
 *
 * Every function returns ids only, always the complete set it was given,
 * each exactly once.
 */

/**
 * The grid's two regions, from the display-ordered list getCategories()
 * returns. The slot holds the FIRST designated category — the same one
 * getSpecialCategory() reports and the customer menu puts first.
 *
 * @param {object[]} categories display order
 * @returns {{special: object|null, ordinary: object[]}}
 */
export function splitForGrid(categories) {
  const list = Array.isArray(categories) ? categories : [];
  const special = list.find((c) => c?.isSpecial === true) || null;
  return { special, ordinary: special ? list.filter((c) => c !== special) : list.slice() };
}

function ids(list) {
  return list.map((c) => c.id);
}

function clampIndex(i, length) {
  if (!Number.isInteger(i)) return 0;
  return Math.max(0, Math.min(i, length));
}

/**
 * An ordinary card moved from one grid position to another.
 *
 * The Special category's own place in the underlying order is not visible on
 * the grid, so it is kept exactly where it was — at the same index of the
 * full order — rather than being pushed to an end. "The visual Special slot
 * must not unintentionally destroy a category's normal ordering position."
 *
 * @param {object[]} categories display order
 * @param {number} from ordinary index
 * @param {number} to   ordinary index (where the card lands)
 * @returns {string[]|null} the full order, or null when nothing moves
 */
export function orderAfterOrdinaryMove(categories, from, to) {
  const { special, ordinary } = splitForGrid(categories);
  if (!Number.isInteger(from) || from < 0 || from >= ordinary.length) return null;
  const target = clampIndex(to, ordinary.length - 1);
  if (target === from) return null;
  const moved = ordinary.slice();
  const [card] = moved.splice(from, 1);
  moved.splice(target, 0, card);
  const full = ids(moved);
  if (special) full.splice(clampIndex(categories.indexOf(special), full.length), 0, special.id);
  return full;
}

/**
 * The Special category dragged out of its slot onto an ordinary position:
 * it takes that position in the order, and the designation is cleared — both
 * in the same arrangeCategories call.
 *
 * @param {object[]} categories display order
 * @param {number} to ordinary index it lands on (0 = first ordinary card)
 * @returns {{orderedIds: string[], specialId: null}|null}
 */
export function arrangementForSpecialRemoval(categories, to) {
  const { special, ordinary } = splitForGrid(categories);
  if (!special) return null;
  const full = ids(ordinary);
  full.splice(clampIndex(to, full.length), 0, special.id);
  return { orderedIds: full, specialId: null };
}

/**
 * An ordinary card dropped on the Special slot. Only the designation moves:
 * the new holder keeps its place in the underlying order, and a previous
 * holder returns to the grid at the place it always had.
 *
 * @param {object[]} categories display order
 * @param {string} id
 * @returns {{specialId: string, replaces: object|null}|null}
 */
export function arrangementForSpecialAssign(categories, id) {
  const { special, ordinary } = splitForGrid(categories);
  if (!ordinary.some((c) => c.id === id)) return null;
  return { specialId: id, replaces: special };
}

/** Is `order` exactly the ids of `categories`, each once? */
export function isCompleteOrder(categories, order) {
  if (!Array.isArray(order)) return false;
  const want = new Set(ids(categories));
  return order.length === want.size && new Set(order).size === order.length && order.every((id) => want.has(id));
}
