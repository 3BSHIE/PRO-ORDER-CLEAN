/**
 * counts — Phase 43.
 *
 * Two helpers for the only counted phrases in the customer UI. Deliberately
 * tiny: this is not a pluralization framework and must not grow into one.
 *
 * The problem: English needs "1 item" vs "3 items", and Arabic needs far more
 * than that — singular, dual, a 3–10 plural and an 11+ form, each with its own
 * noun ending. Reproducing that faithfully means four or five variants per
 * phrase and a rule table, for two short labels.
 *
 * So the Arabic copy sidesteps the grammar instead of encoding it. Rather than
 * "{n} صنف", which is wrong for most values of n, the plural key puts the
 * number after a fixed noun phrase — "الأصناف: 15" — which reads naturally and
 * is grammatical for every number. Only the genuine singular gets its own
 * wording. English keeps the ordinary singular/plural it always had.
 *
 * Each language therefore chooses its own shape through the normal
 * translations file; nothing here assumes the two languages phrase a count the
 * same way.
 */

/**
 * "1 item" / "15 items"  ·  "صنف واحد" / "الأصناف: 15"
 *
 * @param {(key:string, fallback?:string)=>string} t — from useLanguage()
 * @param {number} n
 */
export function formatItemCount(t, n) {
  return n === 1
    ? t("customer.itemCountOne", "1 item")
    : t("customer.itemCountOther", "{n} items").replace("{n}", n);
}

/**
 * '1 result for "x"' / '3 results for "x"'
 * 'نتيجة واحدة للبحث عن "x"' / 'نتائج البحث عن "x": 3'
 *
 * The query is substituted, never translated — it is what the guest typed.
 *
 * @param {(key:string, fallback?:string)=>string} t
 * @param {number} n
 * @param {string} query
 */
export function formatResultCount(t, n, query) {
  const template =
    n === 1
      ? t("customer.resultCountOne", '1 result for "{q}"')
      : t("customer.resultCountOther", '{n} results for "{q}"');
  return template.replace("{n}", n).replace("{q}", query);
}
/**
 * "1 review" / "12 reviews"  ·  "تقييم واحد" / "التقييمات: 12"
 *
 * Phase 110.2. The Feedback summary used a single "{n} reviews" string with a
 * plain substitution, so one review read "1 reviews" in English. Arabic had
 * the mirror problem: "{n} تقييم" is only correct for some values of n.
 *
 * Same sidestep as the three helpers above — English takes an ordinary
 * singular/plural pair, Arabic puts the number after a fixed noun phrase so
 * one string is grammatical for every n. Zero takes the plural form in both,
 * which is correct for each ("0 reviews" / "التقييمات: 0").
 *
 * @param {(key:string, fallback?:string)=>string} t
 * @param {number} n
 */
export function formatReviewCount(t, n) {
  return n === 1
    ? t("feedback.reviewCountOne", "1 review")
    : t("feedback.reviewCountOther", "{n} reviews").replace("{n}", n);
}

/**
 * "24 tables" / "1 table"  ·  "الطاولات: 24" / "طاولة واحدة"
 * filtered: "3 of 24 tables"  ·  "3 من أصل 24 طاولة"
 *
 * Phase 58. Same sidestep as the two helpers above — the Arabic plural puts
 * the number after a fixed noun phrase instead of inflecting the noun, so one
 * string is grammatical for every value of n.
 *
 * When `shown` is less than `total` the phrase names both numbers: that
 * difference is the signal that a search or filter is currently narrowing
 * the list, which is the whole reason the count is on screen.
 *
 * @param {(key:string, fallback?:string)=>string} t
 * @param {number} shown  — rows after search + filter
 * @param {number} total  — rows before either
 */
export function formatTableCount(t, shown, total) {
  if (shown !== total) {
    return t("admin.tableCountFiltered", "{n} of {total} tables")
      .replace("{n}", shown)
      .replace("{total}", total);
  }
  return shown === 1
    ? t("admin.tableCountOne", "1 table")
    : t("admin.tableCountOther", "{n} tables").replace("{n}", shown);
}

/**
 * Phase 129.3 — a counted phrase with Arabic number agreement. Looks up
 * `${base}One` (1), `${base}Two` (2), `${base}Few` (3–10, also 103–110…) and
 * `${base}Other`, then fills {n} and any extra placeholders. English keeps
 * Two/Few identical to Other; Arabic needs all four (حجز واحد، حجزان،
 * 3 حجوزات، 11 حجزًا).
 *
 * @param {Function} t
 * @param {string} base — e.g. "reservations.guests"
 * @param {number} n
 * @param {Record<string,string>} [extra]
 */
export function formatCounted(t, base, n, extra = {}) {
  const mod = n % 100;
  const form = n === 1 ? "One" : n === 2 ? "Two" : mod >= 3 && mod <= 10 ? "Few" : "Other";
  let text = t(`${base}${form}`, t(`${base}Other`, "{n}")).replace("{n}", String(n));
  for (const [k, v] of Object.entries(extra)) text = text.replace(`{${k}}`, v);
  return text;
}
