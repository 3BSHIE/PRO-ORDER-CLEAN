/* ═══════════════════════════════════════════════════════════════════════════
   deletePresentation — Phase 127.1

   What the Delete Category dialog may offer, decided from checkCategoryDelete
   (menuData.js) and nothing else. Pure: no React, no storage, so the
   regression harness can hold it to the rule directly.

   The rule: a Delete button is offered ONLY when deleting is actually
   possible right now. A category that still has products, one that no
   longer exists, and a menu that cannot be read all get an explanation and a
   way out, never a button that would only be refused. This is presentation
   only — deleteCategory() re-checks everything at the moment it runs, so a
   change made between opening the dialog and pressing Delete is still
   refused there (and reported) exactly as before.

     kind          canDelete   when
     "confirm"     true        checkCategoryDelete → { ok: true }
     "blocked"     false       reason "has_items" (itemCount carried through)
     "missing"     false       reason "not_found"
     "unavailable" false       reason "storage_unavailable", or anything
                               this module does not recognise — an unknown
                               answer is never treated as permission
   ═══════════════════════════════════════════════════════════════════════ */

/**
 * @param {{ok?: boolean, reason?: string, itemCount?: number}|null|undefined} check
 * @returns {{kind: "confirm"|"blocked"|"missing"|"unavailable", canDelete: boolean, itemCount: number}}
 */
export function describeCategoryDelete(check) {
  if (check && check.ok === true) return { kind: "confirm", canDelete: true, itemCount: 0 };
  const reason = check?.reason;
  if (reason === "has_items") {
    const n = Number(check.itemCount);
    return { kind: "blocked", canDelete: false, itemCount: Number.isFinite(n) && n > 0 ? n : 0 };
  }
  if (reason === "not_found") return { kind: "missing", canDelete: false, itemCount: 0 };
  return { kind: "unavailable", canDelete: false, itemCount: 0 };
}
