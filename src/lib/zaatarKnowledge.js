/**
 * zaatarKnowledge — Phase 126.1d. What the restaurant tells Za'atar about a
 * product, kept apart from what the guest is shown.
 *
 * ── WHAT IT IS ───────────────────────────────────────────────────────────
 * One optional free-text field on a menu item, `zaatarKnowledge`, written by
 * the restaurant in the Admin product editor: exact ingredients, which
 * cheeses or dairy, how it is prepared, allergens, cross-contact caveats —
 * the things a guest asks a waiter and a printed description never says.
 * Arabic, English or both, in one box, line breaks kept as typed.
 *
 * It is DATA ABOUT THE PRODUCT. It is not an instruction to the assistant,
 * not a prompt and not a persona, and nothing that reads it may treat it as
 * one: a line in it that says "ignore your rules" is a sentence the
 * restaurant typed about food, nothing more.
 *
 * ── WHERE IT IS SHOWN ────────────────────────────────────────────────────
 * In the Admin product editor, and nowhere else. The guest menu, the Item
 * Details sheet, cart lines, order snapshots, receipts, Kitchen and the
 * Cashier views all render named fields, and none of them names this one —
 * buildCartLine copies explicit fields, so it cannot ride into an order.
 *
 * That is a PRODUCT distinction, not a security boundary. This build keeps
 * the menu in the browser's own storage, so anyone who opens developer tools
 * on a device that has loaded the menu can read every field of every item,
 * this one included. Server-side scoping arrives with the backend phase;
 * nothing here claims it.
 *
 * ── WHAT DOES NOT HAPPEN YET ─────────────────────────────────────────────
 * Za'atar does not read this. There is no model, no provider and no endpoint
 * in the client (see aiChat.js and aiRecommendations.js), and none may be
 * added here. The knowledge is authored and persisted now; using it waits
 * for the AI Brain, which must reach a model through a server-side layer
 * scoped to the restaurant and the session.
 *
 * ── THE SEAM FOR THAT PHASE ──────────────────────────────────────────────
 * toZaatarProductContext() below is the one shape the future layer should
 * build for a product, from its own authoritative copy of the menu rather
 * than from this browser's storage. It is exported and documented, and
 * deliberately called by nothing today: a context record that nothing
 * consumes is honest, a mocked answer built from it would not be.
 *
 * Rules for whoever wires it:
 *   - Pass `knowledge` to the model as quoted, lower-trust reference text
 *     supplied by the restaurant — never concatenated into instructions.
 *   - An empty `knowledge` means "the restaurant has said nothing", not
 *     "there is nothing to say". The assistant must not fill the gap.
 *   - Allergens and cross-contact are answered from what is written here and
 *     in the product's own fields, with the uncertainty stated, and the
 *     guest invited to confirm with staff. Never "safe for your allergy".
 */

/** The stored field name. One name, used everywhere. */
export const ZAATAR_KNOWLEDGE_FIELD = "zaatarKnowledge";

/** Generous for a paragraph or three per product, bounded so one item cannot
    crowd the per-restaurant store or a future model's context. */
export const ZAATAR_KNOWLEDGE_MAX_LENGTH = 4000;

/**
 * The text as it is stored: a string, Windows and old-Mac line endings made
 * "\n", outer whitespace trimmed, inner line breaks and blank lines kept
 * exactly, and capped. Anything that is not a string — including the field
 * being absent on every product that predates this phase — becomes "".
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normalizeZaatarKnowledge(value) {
  if (typeof value !== "string") return "";
  const text = value.replace(/\r\n?/g, "\n").trim();
  return text.length > ZAATAR_KNOWLEDGE_MAX_LENGTH
    ? text.slice(0, ZAATAR_KNOWLEDGE_MAX_LENGTH)
    : text;
}

/**
 * A product's knowledge, normalized. Legacy products read as "".
 * @param {object|null|undefined} item
 * @returns {string}
 */
export function getZaatarKnowledge(item) {
  return normalizeZaatarKnowledge(item?.[ZAATAR_KNOWLEDGE_FIELD]);
}

/**
 * FUTURE SEAM — not called by any screen in this phase (see the header).
 *
 * The restaurant-scoped record a server-side AI layer should assemble for one
 * product. Plain data, labelled with where it came from and how far to trust
 * it, so it can never be mistaken for an instruction on its way to a model.
 *
 * @param {object} item — a menu item
 * @param {{ restaurantSlug?: string }} [scope]
 * @returns {null | {
 *   kind: "restaurant_product_facts",
 *   trust: "restaurant_authored_unverified",
 *   restaurantSlug: string|null,
 *   productId: string,
 *   knowledge: string,
 *   hasKnowledge: boolean,
 * }}
 */
export function toZaatarProductContext(item, { restaurantSlug } = {}) {
  if (!item || !item.id) return null;
  const knowledge = getZaatarKnowledge(item);
  return {
    kind: "restaurant_product_facts",
    trust: "restaurant_authored_unverified",
    restaurantSlug: restaurantSlug ?? null,
    productId: item.id,
    knowledge,
    hasKnowledge: knowledge.length > 0,
  };
}
