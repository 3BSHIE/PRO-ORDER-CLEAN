import { Fragment, useState, useEffect, useMemo, useRef } from "react";
import { flushSync } from "react-dom";
import { X, Check, AlertCircle } from "lucide-react";
import QuantityStepper from "../../../components/ui/QuantityStepper.jsx";
import { useLanguage } from "../../../i18n/useLanguage.js";
import {
  getLocalizedText,
  localizedVariants,
  BASE_CONTENT_LANGUAGE,
} from "../../../lib/localizedContent.js";
import { PromoBadge, AttributeList } from "../../../components/ProductLabels.jsx";
import { resolvePromoBadge, resolveAttributes } from "../../../lib/productLabels.js";

/* Phase 97.7 §13/§31 — a removable ingredient has no id of its own: the
   string IS the identity, in the selection Set, in the cart line and on the
   Kitchen ticket. Making the label bilingual therefore has to keep identity
   separate from display, or a guest switching language would deselect their
   own removals and the Kitchen would stop matching.

   The base-language value is that identity. It is stable across interface
   language, and for legacy data it is the original string unchanged, so
   every stored cart line and order keeps matching exactly as before. */
const ingredientKey = (entry) => getLocalizedText(entry, BASE_CONTENT_LANGUAGE);
import { useBodyScrollLock } from "../../../lib/useBodyScrollLock.js";
import { useImageAssetSrc } from "../../../lib/imageAssets.js";
import { productMonogram } from "./ProductCard.jsx";
import { fmtPrice } from "../../../lib/format.js";
import { CUSTOMER_ITEM_NOTES_MAX_LENGTH } from "../../../lib/customerCart.js";
import {
  validateGroupSelection,
  formatGroupRule,
  isGroupSatisfiable,
  getUnsatisfiableGroups,
  buildCustomizationSections,
  formatGroupError,
  CHOICE_ISSUE,
  /* Phase 114.0 — conditional visibility. Imported rather than reimplemented:
     this sheet is the customization UI for the guest menu, the cart editor
     AND Staff Ordering, so one evaluator here is already three surfaces that
     cannot disagree, and the cart validator and the order gate read the same
     module from the other side (§15/§29). */
  getVisibleChoiceGroups,
  pruneHiddenSelections,
  isConditionalGroup,
} from "../../../lib/choiceRules.js";

/**
 * ItemDetailsModal — Phase 7.
 *
 * Fully data-driven customization on top of the base modal:
 *   - Removable ingredients (multi-select pills, no price impact)
 *   - Choice groups (radio when maxSelections===1, checkbox otherwise;
 *     required groups are validated before the primary button proceeds)
 *   - Paid add-ons (multi-select rows, each adds its price per unit)
 *
 * Everything rendered here comes from item.removableIngredients / item.choices /
 * item.paidAddOns — no option label, price, or required/maxSelections rule is
 * hardcoded. This is what lets a future Admin Product Management screen edit
 * these fields and have the customer modal reflect changes automatically.
 *
 * The primary button ("Add to cart") now passes a fully-resolved selections
 * payload (names + prices captured at add-time) to the parent, which builds
 * the real cart item and saves it via src/lib/customerCart.js. This modal
 * itself still holds no cart state — it only resolves and hands off.
 *
 * Unavailable items are still read-only: no customization, no quantity, no
 * notes — just the Out of Stock note and a Close button (unchanged).
 *
 * Props:
 *   item              — menu item object (mockMenu.js shape) or null
 *   category          — the item's category object, or null (Phase 127.0:
 *                       no longer used for an emoji fallback; the picture
 *                       falls back to the product's monogram)
 *   open              — boolean, controls visibility
 *   onClose           — () => void
 *   onSubmit          — (item, quantity, notes, selections) => void — primary button.
 *                       Named for what it does in BOTH modes: it adds a new
 *                       line in create mode and updates an existing one in
 *                       edit mode. The caller decides which.
 *                       selections = { selectedRemovals, selectedChoices, selectedPaidAddOns }
 */
/**
 * Phase 80.1 — seed the editor from a cart line, judged against the CURRENT
 * product definition rather than the snapshot the line was built from.
 *
 * The line records what the guest chose; the product records what is on offer
 * now. Where they disagree the product wins, because the guest is about to
 * place this order under today's menu, not the one from ten minutes ago.
 *
 * Each rule below drops a selection rather than repairing it, and never
 * substitutes:
 *
 *   option sold out    dropped from the active selection (§8). It stays
 *                      VISIBLE in the list as Sold out — the guest sees what
 *                      happened instead of a silently shorter menu — and the
 *                      group simply falls incomplete if it was required.
 *   option deleted     dropped (§9). Not recreated, not invented.
 *   group deleted      its selections go with it.
 *   max lowered        (§11) trimmed to the current maximum, keeping the
 *                      FIRST N in the line's stored order. Deterministic, so
 *                      reopening the sheet twice always shows the same thing.
 *                      Nothing is written to the cart by this: the trim exists
 *                      only in the editor's state until Update is pressed.
 *   add-on removed     dropped (§13).
 *   removal retired    dropped silently (§14) — an ingredient that no longer
 *                      exists cannot be left out, and saying so would be noise.
 *
 * Reconciliation joins on stable ids throughout — group id, option id, add-on
 * id — never on display names (§6).
 */
function reconcileLineToItem(item, line) {
  const choiceSelections = {};
  for (const group of item.choices || []) {
    const chosen = (line.selectedChoices || [])
      .filter((c) => c.groupId === group.id)
      .map((c) => c.optionId)
      .filter((id) => {
        const option = (group.options || []).find((o) => o.id === id);
        return !!option && option.isAvailable !== false;
      });
    choiceSelections[group.id] = chosen.slice(0, group.maxSelections);
  }

  /* Phase 114.0 §25 — the order the rules above run in is what makes this
     correct, and it is the order the specification asks for: every stored
     selection is reconciled against the live product FIRST, so the parent
     groups hold whatever the guest actually still has; only then is
     visibility evaluated from that settled state, and dependent selections
     survive exactly when their trigger survived with them.

     A line whose trigger was dropped a moment ago — sold out, deleted, or
     simply no longer what the product offers — therefore arrives with its
     dependent picks already gone rather than restored into groups the sheet
     is not going to show. Nothing is written to the cart by this: the
     editor's state is cleaned, and the line itself changes only if the guest
     presses Update. */
  const reconciledChoices = pruneHiddenSelections(item.choices || [], choiceSelections);

  const addOnIds = new Set(
    (line.selectedPaidAddOns || [])
      .filter((a) => (item.paidAddOns || []).some((p) => p.id === a.id))
      .map((a) => a.id)
  );

  /* Phase 97.7 — a line saved while the guest was reading Arabic stored the
     Arabic label, so re-opening it in English has to recognise that too.
     Matching against every variant maps the stored label back to the
     ingredient it came from; the Set itself still holds identities. */
  const removedIds = new Set(
    (item.removableIngredients || [])
      .filter((entry) => {
        const variants = localizedVariants(entry);
        return (line.selectedRemovals || []).some(
          (r) => r === ingredientKey(entry) || variants.includes(r)
        );
      })
      .map(ingredientKey)
  );

  return {
    choiceSelections: reconciledChoices,
    addOnIds,
    removedIds,
    quantity: Number.isInteger(line.quantity) && line.quantity > 0 ? line.quantity : 1,
    notes: typeof line.notes === "string" ? line.notes : "",
  };
}

export default function ItemDetailsModal({
  item,
  category,
  open,
  onClose,
  onSubmit,
  /* Phase 80.1 — an EXPLICIT mode, never inferred from whether `line` happens
     to be set. Inferring it would make the CTA copy and the update target
     depend on a prop's truthiness, which is exactly the kind of fragile
     condition that produces "Add to cart" on an edit after a refactor. */
  mode = "create",
  line = null,
  /* Phase 119.0 — the restaurant's own custom labels. Optional and defaulted,
     because the three screens that open this sheet all read them from
     useMenuData, but a caller that has not been given them should still
     render the ten predefined labels rather than crash. */
  customLabels = null,
}) {
  const [quantity,   setQuantity]   = useState(1);
  const [notes,      setNotes]      = useState("");
  const [imgErr,     setImgErr]     = useState(false);

  /* removedIds: Set of removableIngredients strings the guest wants left out */
  const [removedIds, setRemovedIds] = useState(() => new Set());
  /* choiceSelections: { [choiceGroupId]: string[] of selected option ids } */
  const [choiceSelections, setChoiceSelections] = useState({});
  /* addOnIds: Set of selected paidAddOns ids */
  const [addOnIds,   setAddOnIds]   = useState(() => new Set());
  /* choiceErrors: { [choiceGroupId]: true } for required groups missing a selection */
  const [choiceErrors, setChoiceErrors] = useState({});
  /* Phase 97.7 — `language` resolves merchant-authored labels; t() stays for
     system copy. */
  const { t, language } = useLanguage();
  /* Optional chaining is load-bearing: this component stays mounted with a
     null item while the sheet is closed, and the  guard
     is further down because the hooks above it must not be skipped. */
  const itemName = getLocalizedText(item?.name, language);
  const itemDescription = getLocalizedText(item?.description, language);
  /* Phase 119.0 — same resolution the card uses, including the legacy
     isPopular/isFeatured fallback, so the sheet and the card can never
     disagree about what a product is labelled. */
  const promoBadge = resolvePromoBadge(item, customLabels);
  const attributes = resolveAttributes(item, customLabels);

  /* Phase 35 — the modal element itself is the scroll container
     (.item-modal has overflow-y:auto), and each required group registers its
     section here so a failed validation can bring the right one into view. */
  const modalRef = useRef(null);
  const groupRefs = useRef({});
  /* Phase 42 — the sticky footer overlays the bottom of the scroll container,
     so Phase 35 has to treat that strip as not-visible when deciding whether
     a required group needs scrolling into view. */
  const footRef = useRef(null);
  const notesRef = useRef(null);

  /* Reset all local state whenever a different item is opened.
     Phase 80.1 — in edit mode the reset seeds from the cart line instead of
     from nothing, reconciled against the CURRENT product (§7). */
  useEffect(() => {
    if (!open) return;
    setImgErr(false);
    setChoiceErrors({});

    if (mode === "edit" && line && item) {
      const seed = reconcileLineToItem(item, line);
      setQuantity(seed.quantity);
      setNotes(seed.notes);
      setRemovedIds(seed.removedIds);
      setChoiceSelections(seed.choiceSelections);
      setAddOnIds(seed.addOnIds);
    } else {
      setQuantity(1);
      setNotes("");
      setRemovedIds(new Set());
      setChoiceSelections({});
      setAddOnIds(new Set());
    }
    // `line` is intentionally keyed by its id: re-running on every object
    // identity change would wipe the guest's in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, item?.id, mode, line?.cartItemId]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  /* Phase 80 §17/§34 — the sheet can sit open while an Admin marks one of its
     options sold out. `item` arrives from useMenuData, which already re-reads
     on the menu-change event and on focus, so the new availability reaches
     this component on its own; what it cannot do is un-pick an option the
     guest chose while it was still in stock.

     Dropping just that selection is the honest middle ground: it does not
     silently substitute another option (§17), and it does not throw away the
     rest of a long customization. The group falls back to incomplete, and the
     existing required-group validation asks for it again in the normal way. */
  useEffect(() => {
    if (!open || !item) return;
    setChoiceSelections((prev) => {
      let changed = false;
      const next = {};
      for (const [groupId, ids] of Object.entries(prev)) {
        const group = (item.choices || []).find((g) => g.id === groupId);
        const kept = ids.filter((id) => {
          const option = group?.options?.find((o) => o.id === id);
          return option && option.isAvailable !== false;
        });
        if (kept.length !== ids.length) changed = true;
        next[groupId] = kept;
      }
      /* Phase 114.0 §21 — the option that just went out of stock may have
         been a TRIGGER, and dropping it has to take the groups it was
         revealing with it. Pruning inside the same updater is what keeps
         that from being a second render in which the dependent group is
         gone from view but its paid option is still in the total. */
      const settled = pruneHiddenSelections(item.choices || [], changed ? next : prev);
      return settled === prev ? prev : settled;
    });
  }, [open, item]);

  /* Phase 41 — freeze the menu behind this sheet and put the guest back on
     the same pixel when it closes. The condition mirrors the early return
     below exactly, so the lock is held for precisely as long as something is
     actually on screen. Must sit above that return, like every other hook
     here. */
  useBodyScrollLock(open && !!item);

  /* ── Price math (must run before any early return — hooks rule) ──────── */
  const choices    = item?.choices || [];
  const paidAddOns = item?.paidAddOns || [];

  /* ── Phase 114.0 — which groups is this item asking right now? ─────────
     DERIVED during render rather than tracked in state. That is what makes
     §23's "do not show a conditional group briefly before initial visibility
     evaluation completes" true by construction instead of by timing: a
     hidden group is never rendered at all, not for one frame and not on the
     first paint of an edited cart line.

     It is also what makes §44 hold. Pricing, validation, the rendered
     sections and the Add-to-cart payload all read THIS set, so there is no
     arrangement of state in which a group is hidden while its paid option is
     still in the total — the two are the same computation. */
  const visibleGroupIds = useMemo(
    () => new Set(getVisibleChoiceGroups(choices, choiceSelections).map((g) => g.id)),
    [choices, choiceSelections]
  );

  /* Phase 115.0 — an uploaded product image resolved to something an <img>
     can take. Must sit ABOVE the early return below, like every other hook
     here: one that runs on some renders and not others is the "rendered
     more hooks than during the previous render" crash. */
  const imageSrc = useImageAssetSrc(item?.imageUrl);

  /* Phase 86.1 §5 — the notes field grows with what is typed.
     At 500 characters a fixed three-row box means the guest writes most of
     their instruction into a scrolling slot they cannot read back. It now
     grows a few lines and then scrolls internally, capped in CSS by
     max-height so a long note can never push the sticky footer out of reach.

     Runs on every notes change, and on open, so an edited line arrives with
     its saved note already sized. Reading scrollHeight after resetting height
     is the standard measure-then-set; it costs one layout read per keystroke
     on a single element, which is nothing next to the re-render around it. */
  useEffect(() => {
    const el = notesRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight}px`;
  }, [notes, open]);

  /* Phase 85 §9–§12 — the product's configured section order.
     MUST live above the `if (!open || !item) return null` below: a hook after
     an early return runs on some renders and not others, which is exactly the
     "rendered more hooks than during the previous render" crash. It is safe
     here because buildCustomizationSections tolerates a null item. */
  const sections = useMemo(
    () => buildCustomizationSections(item, paidAddOns),
    [item, paidAddOns]
  );

  /* §16 — the configured order is unchanged; a hidden group simply is not in
     the sequence. Filtering here rather than inside the renderer means a
     dependent group reappears in its own configured position, not at the end
     and not in a nested block of its own. */
  const visibleSections = useMemo(
    () => sections.filter((s) => s.kind !== "choice" || visibleGroupIds.has(s.group.id)),
    [sections, visibleGroupIds]
  );

  const addOnsTotal = useMemo(() => {
    return paidAddOns
      .filter((a) => addOnIds.has(a.id))
      .reduce((sum, a) => sum + (a.price || 0), 0);
  }, [paidAddOns, addOnIds]);

  const choicesTotal = useMemo(() => {
    let sum = 0;
    for (const group of choices) {
      /* §20 — a hidden group contributes nothing to the price, full stop.
         The selection state is pruned on every path that can hide a group,
         so this filter should never be the thing that saves us; it is here
         because "never charge for what is not on screen" is too important
         to rest on the completeness of the pruning alone. */
      if (!visibleGroupIds.has(group.id)) continue;
      const selected = choiceSelections[group.id] || [];
      for (const optId of selected) {
        const opt = group.options.find((o) => o.id === optId);
        if (opt?.price) sum += opt.price;
      }
    }
    return sum;
  }, [choices, choiceSelections, visibleGroupIds]);

  const unitPrice  = (item?.price || 0) + addOnsTotal + choicesTotal;
  const total      = unitPrice * quantity;

  if (!open || !item) return null;

  const available = item.isAvailable;
  /* §25 — any group whose available options cannot reach its minimum. Checked
     here rather than trusted from Admin, because stale or hand-edited data
     reaches the guest too. */
  /* Phase 114.0 — scoped to the groups actually being asked. A conditional
     group whose options are all sold out is not a reason to refuse the whole
     product while it is hidden; the moment its trigger is selected it
     becomes visible, the problem becomes real, and this blocks exactly as it
     has since Phase 80. */
  const hasUnsatisfiableGroup = getUnsatisfiableGroups(item, choiceSelections).length > 0;
  const useImg    = !!imageSrc && !imgErr;

  /* ── Handlers ──────────────────────────────────────────────────────────── */
  function toggleRemoved(ingredient) {
    setRemovedIds((prev) => {
      const next = new Set(prev);
      next.has(ingredient) ? next.delete(ingredient) : next.add(ingredient);
      return next;
    });
  }

  /**
   * Phase 114.0 §18/§44 — every change to a choice goes through here, and
   * the clearing of newly-hidden groups happens IN THE SAME TRANSITION.
   *
   * This is the financial-integrity rule expressed as structure. Hiding a
   * group in one update and clearing its selections in a follow-up effect
   * would leave one committed render in which "Choose your fries" is gone
   * from the sheet and its +0.500 is still in the total — briefly, but
   * really, and the guest could tap Add to cart inside that window. Pruning
   * before either setState runs makes that state unreachable rather than
   * merely short-lived.
   *
   * §18 also forbids the opposite mistake: selections are genuinely dropped,
   * not parked somewhere for restoration, so re-selecting the trigger brings
   * the group back EMPTY and the guest chooses again.
   *
   * Reading the current selections from the render closure rather than
   * through the functional updater is deliberate and safe — this runs from a
   * click, where the closed-over state is current, and one shared snapshot
   * is what lets both setStates below be derived from the same computation
   * instead of racing to agree.
   */
  function commitChoice(groupId, nextIds) {
    const merged = { ...choiceSelections, [groupId]: nextIds };
    const pruned = pruneHiddenSelections(choices, merged);
    const visible = new Set(getVisibleChoiceGroups(choices, pruned).map((g) => g.id));

    setChoiceSelections(pruned);
    setChoiceErrors((prev) => {
      const next = { ...prev, [groupId]: false };
      /* A group that has just been hidden must not keep a validation error
         waiting for it: the guest would meet a complaint they never caused
         the next time the trigger brought the group back. */
      for (const id of Object.keys(next)) {
        if (!visible.has(id)) delete next[id];
      }
      return next;
    });
  }

  function selectSingle(groupId, optionId) {
    commitChoice(groupId, [optionId]);
  }

  function toggleMulti(groupId, optionId, maxSelections) {
    const current = choiceSelections[groupId] || [];
    if (current.includes(optionId)) {
      commitChoice(groupId, current.filter((id) => id !== optionId));
      return;
    }
    if (current.length >= maxSelections) return; // cap reached
    commitChoice(groupId, [...current, optionId]);
  }

  function toggleAddOn(id) {
    setAddOnIds((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  }

  /* Validates every group against its min/max rule (so all invalid ones get
     marked), but also reports the FIRST one in display order — that is the
     only one the guest is sent to. `choices` is already in menu order, so
     "first" means the one highest up the modal.

     Phase 80 — this used to ask only "is a required group empty?". It now
     asks the full question through the shared rule module, so a group needing
     two sides with one chosen fails here exactly as it will at the cart and
     at order creation. The error value is the issue code rather than `true`,
     so the message can say which way the count is wrong. */
  function validateSelections() {
    const errors = {};
    let firstInvalidId = null;
    for (const group of choices) {
      /* §19 — a hidden group's Required setting is preserved, not disabled;
         it simply is not being asked yet. Validating it would block the
         guest on a question that is not on screen and that they have no way
         to answer, which is the one outcome a visibility feature must never
         produce. Selecting the trigger makes it visible and required in the
         same moment. */
      if (!visibleGroupIds.has(group.id)) continue;
      const result = validateGroupSelection(group, choiceSelections[group.id] || []);
      if (!result.ok) {
        errors[group.id] = result.issue;
        if (!firstInvalidId) firstInvalidId = group.id;
      }
    }
    setChoiceErrors(errors);
    return { ok: !firstInvalidId, firstInvalidId };
  }

  /* Distance kept between the top of the scroll area and the group being
     revealed, so it never sits flush against the edge (or under the close
     button when we happen to land near the top of the sheet). */
  const SCROLL_MARGIN = 64;

  /**
   * Phase 35 — bring a failed required group into view and move focus to it.
   *
   * Scrolls the MODAL's own scroll container by adjusting its scrollTop
   * directly, rather than calling element.scrollIntoView(): scrollIntoView
   * walks up and scrolls every scrollable ancestor, which would also move the
   * page behind the sheet. This touches nothing but the sheet.
   *
   * Runs synchronously, immediately after flushSync has committed the error
   * to the DOM (see handleAddClick). Measuring settled layout directly is
   * more dependable than deferring with requestAnimationFrame: rAF does not
   * fire at all while a tab is hidden, which would leave a returning customer
   * looking at an unscrolled sheet. Showing the error also shifts layout
   * above the viewport, and .item-modal sets overflow-anchor:none so the
   * browser's scroll-anchoring correction cannot fight the scroll we issue.
   *
   * focus() uses preventScroll so the browser does not add its own scroll on
   * top of ours.
   */
  function revealInvalidGroup(groupId) {
    const el = groupRefs.current[groupId];
    if (!el) return;

    const scroller = modalRef.current;
    if (scroller) {
      const scrollerRect = scroller.getBoundingClientRect();
      const elRect = el.getBoundingClientRect();

      /* Phase 42 — the sticky footer sits over the bottom of the scrollport,
         so the genuinely visible area ends where the footer starts. Without
         this, a group tucked behind the footer would satisfy the old
         "fully visible" test and the sheet would refuse to scroll, leaving
         the guest staring at an error they cannot see. Measured live rather
         than hardcoded, because the footer's height changes with font size
         and the safe-area inset. */
      const footHeight = footRef.current?.getBoundingClientRect().height || 0;
      const visibleBottom = scrollerRect.bottom - footHeight;

      const fullyVisible =
        elRect.top >= scrollerRect.top + SCROLL_MARGIN &&
        elRect.bottom <= visibleBottom;

      /* Only scroll when it is actually out of view — jumping the sheet when
         the group is already on screen would be disorienting. */
      if (!fullyVisible) {
        const target =
          scroller.scrollTop + (elRect.top - scrollerRect.top) - SCROLL_MARGIN;
        const top = Math.max(0, target);

        /* Smooth only when it will actually run and is wanted. A smooth
           scroll is driven by the rendering loop, so it does nothing while
           the document is hidden — and it is unwelcome under reduced-motion.
           In either case scroll instantly, because the guest seeing the
           problem matters more than the animation. */
        const prefersReducedMotion =
          typeof window.matchMedia === "function" &&
          window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const canAnimate = document.visibilityState === "visible" && !prefersReducedMotion;

        scroller.scrollTo({ top, behavior: canAnimate ? "smooth" : "auto" });
      }
    }

    el.focus({ preventScroll: true });
  }

  function handleAddClick() {
    /* flushSync forces the error state to commit before the next line runs,
       so revealInvalidGroup measures a DOM that already contains the error
       paragraph. Without it React would batch the update and we would measure
       stale layout, scrolling to slightly the wrong place. */
    let result;
    flushSync(() => {
      result = validateSelections();
    });

    if (!result.ok) {
      revealInvalidGroup(result.firstInvalidId);
      return;
    }

    /* Resolve full structured payload — this is what makes the cart item
       reusable later as the order-item payload for kitchen/admin/tracking.
       Names and prices are captured now so future menu edits never change
       what a customer already ordered. */
    /* Phase 97.7 §23/§24 — the cart line, and through it the order, keeps
       carrying PLAIN STRINGS. Kitchen, Admin Live Orders, Cashier, Tracking
       and My Orders all read these fields as text, so a localized object here
       would print as [object Object] on an operational screen. The snapshot is
       resolved in the guest's current language at the moment they add the
       item, which is exactly what the architecture did before this phase —
       only the source is now bilingual. */
    const removalLabel = (key) => {
      const entry = (item.removableIngredients || []).find((e) => ingredientKey(e) === key);
      return entry === undefined ? key : getLocalizedText(entry, language);
    };
    const selectedRemovals = Array.from(removedIds).map(removalLabel);

    const selectedChoices = [];
    for (const group of choices) {
      /* §24 — the cart line is built from what is ACTIVE. A hidden group
         contributes no option, no label, no price and no summary row, so a
         phantom pick cannot reach the cart, the order snapshot or the
         kitchen ticket through this door. */
      if (!visibleGroupIds.has(group.id)) continue;
      const selected = choiceSelections[group.id] || [];
      for (const optId of selected) {
        const opt = group.options.find((o) => o.id === optId);
        if (!opt) continue;
        selectedChoices.push({
          groupId: group.id,
          groupName: getLocalizedText(group.name, language),
          optionId: opt.id,
          optionName: getLocalizedText(opt.name, language),
          price: opt.price || 0,
        });
      }
    }

    const selectedPaidAddOns = paidAddOns
      .filter((a) => addOnIds.has(a.id))
      .map((a) => ({ id: a.id, name: getLocalizedText(a.name, language), price: a.price || 0 }));

    onSubmit?.(item, quantity, notes, {
      selectedRemovals,
      selectedChoices,
      selectedPaidAddOns,
    });
  }

  /* ── Phase 85 §9–§12 — the sheet renders in CONFIGURED order ─────────────
     Each customization block moved into its own renderer so the three kinds
     can be emitted from one ordered list instead of a hardcoded sequence.
     The JSX inside each is unchanged; only who decides when it appears moved. */
  function renderRemovalsSection() {
    return (
<>
                  <div className="divider" />
                  <div className="cust-section">
                    <h3 className="cust-section__title">{t("customer.removeIngredients", "Remove ingredients")}</h3>
                    <p className="cust-section__hint">
                      {t("customer.removeIngredientsHint", "Tell the kitchen what to leave out.")}
                    </p>
                    <div className="cust-pills">
                      {item.removableIngredients.map((ing) => {
                        const key = ingredientKey(ing);
                        const active = removedIds.has(key);
                        return (
                          <button
                            key={key}
                            type="button"
                            className={`cust-pill ${active ? "cust-pill--active" : ""}`}
                            onClick={() => toggleRemoved(key)}
                          >
                            {active && <Check size={12} strokeWidth={3} />}
                            {t("customer.noPrefix", "No")} {getLocalizedText(ing, language)}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
    );
  }

  function renderChoiceSection(group) {
/* Phase 80 — the control type follows maxSelections alone.
                   A group that permits two answers is a checkbox group even
                   when both are required; forcing it into radios would make
                   the rule unfulfillable. */
                const isSingle  = group.maxSelections === 1;
                const selected  = choiceSelections[group.id] || [];
                const issue     = choiceErrors[group.id] || null;
                const hasError  = !!issue;
                const titleId   = `cust-${group.id}-title`;
                const errorId   = `cust-${group.id}-error`;
                const ruleText  = formatGroupRule(group, t);
                const ruleId    = `cust-${group.id}-rule`;
                const showRule  = !!ruleText && !(group.minSelections === 0 && group.maxSelections === 1);
                /* Phase 85 §16/§51 — whether a group takes one answer or
                   several is currently visible (radio vs check styling) but
                   was not announced: both kinds expose the same
                   aria-pressed toggle buttons, so a screen-reader user heard
                   an identical control either way.

                   Describing the group with its own rule text fixes that at
                   the group level — entering "Doneness" now announces
                   "Choose 1", and a two-of-four group announces "Choose
                   exactly 2". Deliberately NOT converted to role=radio /
                   radiogroup: that contract also owes arrow-key roving focus,
                   and half-implementing it would take working keyboard
                   behaviour away in exchange for a better label. */
                const required  = group.minSelections >= 1;
                /* §27/§28 — once the maximum is reached, further options stop
                   being selectable rather than being accepted and rejected at
                   submit. Single-select is exempt: picking another simply
                   replaces the current answer, which is what a radio does. */
                const atCap     = !isSingle && selected.length >= group.maxSelections;

                /* Phase 85 §34 — the message is now the RULE ("Choose exactly 2
                   options") rather than a generic "complete your selection",
                   and it comes from the same module that defines the rule so
                   the two cannot drift. */
                const errorText = formatGroupError(group, issue, t);
                return (
                  <div key={group.id}>
                    <div className="divider" />
                    {/* Phase 35 — the focus/scroll target for a failed
                        required group. role="group" + aria-labelledby means a
                        screen reader announces the group's name when focus
                        lands here, and aria-describedby adds the reason. */}
                    <div
                      className={`cust-section ${hasError ? "cust-section--invalid" : ""} ${
                        isConditionalGroup(group) ? "cust-section--revealed" : ""
                      }`}
                      ref={(el) => { groupRefs.current[group.id] = el; }}
                      tabIndex={-1}
                      role="group"
                      aria-labelledby={titleId}
                      aria-invalid={hasError || undefined}
                      aria-describedby={
                        [showRule ? ruleId : null, hasError ? errorId : null]
                          .filter(Boolean).join(" ") || undefined
                      }
                    >
                      <div className="cust-section__head">
                        <h3 className="cust-section__title" id={titleId}>{getLocalizedText(group.name, language)}</h3>
                        {/* Phase 80 — Required/Optional is DERIVED from
                            minSelections, never read from a stored flag. */}
                        {required ? (
                          <span className="badge badge--gold cust-req-badge">{t("common.required", "Required")}</span>
                        ) : (
                          <span className="cust-section__optional">{t("common.optional", "Optional")}</span>
                        )}
                      </div>
                      {/* §14 — the rule in words. "Choose up to 3" was the only
                          sentence this could previously say; it now describes
                          exact-N and ranged groups truthfully, and never leaks
                          the field names to a diner. Suppressed for the plain
                          optional-single case, where the badge already says it
                          and a second line would only repeat. */}
                      {showRule && (
                        <p className="cust-section__hint" id={ruleId}>{ruleText}</p>
                      )}
                      <div className="cust-options">
                        {group.options.map((opt) => {
                          const isChecked = selected.includes(opt.id);
                          /* §16 — a sold-out option stays visible and keeps its
                              place in the list, so the guest can see the menu
                              is intact and only this one pick is gone. */
                          const soldOut = opt.isAvailable === false;
                          const capped = atCap && !isChecked;
                          return (
                            <button
                              key={opt.id}
                              type="button"
                              disabled={soldOut || capped}
                              /* Selection state announced, not conveyed by the
                                 visual mark alone. */
                              aria-pressed={isChecked}
                              className={`cust-option ${isChecked ? "cust-option--active" : ""} ${
                                isSingle ? "cust-option--radio" : "cust-option--checkbox"
                              } ${soldOut ? "cust-option--soldout" : ""}`}
                              onClick={() =>
                                isSingle
                                  ? selectSingle(group.id, opt.id)
                                  : toggleMulti(group.id, opt.id, group.maxSelections)
                              }
                            >
                              <span className="cust-option__mark" aria-hidden="true" />
                              <span className="cust-option__name">{getLocalizedText(opt.name, language)}</span>
                              {soldOut ? (
                                /* Calm and muted, not an error treatment — the
                                   guest has done nothing wrong (§16). */
                                <span className="cust-option__soldout">
                                  {t("choice.soldOut", "Sold out")}
                                </span>
                              ) : (
                                opt.price > 0 && (
                                  <span className="cust-option__price">
                                    +{fmtPrice(opt.price)}
                                  </span>
                                )
                              )}
                            </button>
                          );
                        })}
                      </div>
                      {hasError && (
                        <p className="cust-section__error" id={errorId} role="alert">
                          <AlertCircle size={13} strokeWidth={2.4} aria-hidden="true" />
                          {errorText}
                        </p>
                      )}
                    </div>
                  </div>
                );
  }

  function renderAddOnsSection() {
    return (
<>
                  <div className="divider" />
                  <div className="cust-section">
                    <h3 className="cust-section__title">{t("customer.addExtras", "Add extras")}</h3>
                    <div className="cust-addons">
                      {paidAddOns.map((addOn) => {
                        const isChecked = addOnIds.has(addOn.id);
                        return (
                          <button
                            key={addOn.id}
                            type="button"
                            className={`cust-addon ${isChecked ? "cust-addon--active" : ""}`}
                            onClick={() => toggleAddOn(addOn.id)}
                          >
                            <span className="cust-addon__mark" aria-hidden="true" />
                            <span className="cust-addon__name">{getLocalizedText(addOn.name, language)}</span>
                            <span className="cust-addon__price">
                              +{fmtPrice(addOn.price)}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </>
    );
  }

  return (
    <div
      className="item-modal__overlay"
      onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}
    >
      <div className="item-modal" role="dialog" aria-modal="true" aria-label={itemName} ref={modalRef}>
        <div className="item-modal__handle" />

        <button
          type="button"
          className="item-modal__x"
          onClick={onClose}
          aria-label={t("common.close", "Close")}
        >
          <X size={16} strokeWidth={2.4} />
        </button>

        {/* ── Image ─────────────────────────────────────────────────────── */}
        <div className="item-modal__img-wrap">
          {useImg ? (
            <img
              className="item-modal__img"
              src={imageSrc}
              alt={itemName}
              onError={() => setImgErr(true)}
            />
          ) : (
            /* Phase 127.0 — category emoji is discontinued; the product's
               own monogram, as on the menu card it was opened from. */
            <div className="item-card__mono-wrap item-modal__mono-wrap" aria-hidden="true">
              <span className="item-card__mono item-modal__mono">{productMonogram(itemName)}</span>
            </div>
          )}
          {!available && (
            <span className="item-modal__oos-badge">{t("common.outOfStock", "Out of Stock")}</span>
          )}
        </div>

        {/* ── Body ──────────────────────────────────────────────────────── */}
        <div className="item-modal__body">
          {/* Phase 85 §8 — ONE badge, same priority as the product card:
              Out of Stock > Popular > Featured.

              Phase 73 deliberately scoped the one-badge rule to the card and
              let the sheet show both, on the reasoning that the detail view is
              where fuller information belongs. Unit 3 reverses that for this
              surface: two brand badges stacked above the product name compete
              with each other and with the name itself, and "Popular" and
              "Featured" say nearly the same thing to a guest. The flags on the
              product are untouched — this is only which one the sheet shows.

              Out of Stock is not handled here because an unavailable item
              renders its own dedicated notice instead of this body. */}
          {/* Phase 119.0 §13 — the badge and EVERY attribute, in the same
              design language as the card and in the same hierarchy: the
              promotional badge first and alone, the attributes under it,
              wrapping rather than truncating. The card hides what will not
              fit; this is the surface where nothing is hidden. */}
          {(promoBadge || attributes.length > 0) && (
            <div className="item-modal__labels">
              {promoBadge && <PromoBadge label={promoBadge} />}
              <AttributeList labels={attributes} />
            </div>
          )}

          <h2 className="item-modal__name">{itemName}</h2>
          <p className="item-modal__desc">{itemDescription}</p>
          <div className="item-modal__price">{fmtPrice(item.price)}</div>

          {!available ? (
            <div className="item-modal__oos-note">
              {t("customer.itemUnavailableMsg", "This item is currently unavailable. Check back later or ask your server for today's options.")}
            </div>
          ) : (
            <>
              {/* Phase 85 §9–§12 — emitted in the product's CONFIGURED order.
                  Validation is unaffected by position (§11). */}
              {visibleSections.map((section) => (
                <Fragment key={section.key}>
                  {section.kind === "removals" && renderRemovalsSection()}
                  {section.kind === "choice" && renderChoiceSection(section.group)}
                  {section.kind === "addOns" && renderAddOnsSection()}
                </Fragment>
              ))}

              <div className="divider" />

              {/* Phase 85 §24 — Notes now sit BEFORE Quantity. The approved
                  order is: customization groups, then Notes, then Quantity,
                  then the sticky footer. Quantity is the last decision before
                  the CTA, so it belongs closest to it; notes belong with the
                  configuration they qualify. Only the order changed — both
                  controls, their behaviour and the 200-character limit are
                  untouched. */}
              {/* Special instructions */}
              <label className="field item-modal__notes">
                <span className="field__label">{t("customer.specialNotes", "Special notes")}</span>
                <textarea
                  className="item-modal__textarea"
                  /* Phase 85 §22 — was a hardcoded English string, so Arabic
                     guests saw English placeholder text inside an otherwise
                     translated sheet. */
                  placeholder={t("customer.notesPlaceholder", "Anything we should know?")}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  rows={3}
                  ref={notesRef}
                  maxLength={CUSTOMER_ITEM_NOTES_MAX_LENGTH}
                />
                {/* Phase 86.1 §4 — a quiet count, matching the pattern the
                    feedback comment box already uses. Deliberately no warning
                    state as the limit approaches: running out of room is not
                    an error, and colouring it would make a normal moment feel
                    like one. Not aria-live — announcing a new number on every
                    keystroke would bury the text being typed (§13). */}
                <span className="item-modal__notes-counter">
                  {notes.length}/{CUSTOMER_ITEM_NOTES_MAX_LENGTH}
                </span>
              </label>

              {/* Quantity — the single quantity control in the sheet (§26).
                  Deliberately here and not in the sticky footer: the footer is
                  the closing action area and carries the live total plus one
                  CTA, and duplicating quantity there would give the guest two
                  places to change the same number. */}
              <div className="item-modal__row">
                <span className="item-modal__row-label">{t("common.quantity", "Quantity")}</span>
                <QuantityStepper value={quantity} onChange={setQuantity} min={1} max={20} />
              </div>

              {/* Phase 73 §20 — the inline price breakdown that used to sit
                  here was removed. It restated the base price, the extras and
                  the quantity directly above a sticky footer already showing
                  the live total, so the guest read the same arithmetic twice
                  within one screen. Per-option prices remain on their own
                  rows, where they actually inform a choice; the footer is now
                  the single closing summary. */}
            </>
          )}

          {/* Phase 73 §21 — the orphaned full-width "Cancel" that used to
              close the sheet from here is gone. It was a second, weaker exit
              competing with the X in the header while the real primary action
              lived in the sticky footer below it. Dismissal is unchanged: the
              X, the overlay and Escape all still close the sheet. */}
        </div>

        {/* ── Sticky footer (Phase 42) ──────────────────────────────────────
            A sibling of the body and the last child in flow, so it is sticky
            rather than fixed: while the guest is mid-scroll it pins to the
            bottom of the sheet, and once they reach the end it simply sits in
            its natural place. That is what keeps it from ever permanently
            covering the last field.

            `total` is the same value the body's breakdown is derived from and
            the same one handleAddClick writes to the cart — read straight from
            the existing calculation, not recomputed here. */}
        <div className="item-modal__foot" ref={footRef}>
          {available && !hasUnsatisfiableGroup ? (
            <>
              <div className="item-modal__foot-total">
                <span className="item-modal__total-label">{t("common.total", "Total")}</span>
                <span className="item-modal__total-value">{fmtPrice(total)}</span>
              </div>
              <button
                type="button"
                className="btn btn--primary btn--lg btn--full"
                onClick={handleAddClick}
              >
                {mode === "edit"
                  ? t("customer.updateItem", "Update item")
                  : t("customer.addToCart", "Add to cart")}
              </button>
            </>
          ) : available && hasUnsatisfiableGroup ? (
            /* §25 — a group asking for more options than are in stock cannot
               be answered, so this item is not orderable as configured. Admin
               validation blocks new configurations like this, but legacy or
               externally-edited data can still reach a guest, and the failure
               has to be calm and safe rather than a dead button or a crash.
               Deliberately NOT the product-level Out of Stock treatment: the
               reason is specific and worth saying (§24). */
            <>
              <p className="item-modal__blocked" role="status">
                <AlertCircle size={13} strokeWidth={2.4} aria-hidden="true" />
                {t(
                  "choice.itemNotOrderable",
                  "This item is temporarily unavailable because one of its required choices cannot be completed."
                )}
              </p>
              <button type="button" className="btn btn--outline btn--lg btn--full" onClick={onClose}>
                {t("common.close", "Close")}
              </button>
            </>
          ) : (
            /* Unavailable is unchanged: no total, no way to add, just a way
               out — the same single Close button as before. */
            <button type="button" className="btn btn--outline btn--lg btn--full" onClick={onClose}>
              {t("common.close", "Close")}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
