import { Star } from "lucide-react";
import { useLanguage } from "../../i18n/useLanguage.js";

const STARS = [1, 2, 3, 4, 5];

/**
 * StarRating — 1..5 star control, interactive or read-only.
 *
 * Built on native radio inputs rather than a custom widget or an external
 * rating library. That choice is what gives it, for free and correctly:
 *   • arrow-key navigation within the group
 *   • roving focus and a real focus ring
 *   • correct screen-reader semantics ("Food Quality: 4 out of 5, radio")
 *   • form-grade selected state, not a div pretending to be a control
 * The visible stars are just styling on top of that; the real control is a
 * radio group, so assistive tech and keyboards behave exactly as expected.
 *
 * Selection is never communicated by colour alone: a filled vs outlined star
 * shape differs, and a numeric "4/5" readout sits beside the stars.
 *
 * Props:
 *   name      — unique radio-group name (food vs service must differ)
 *   label     — accessible group label, e.g. "Food Quality"
 *   value     — current rating (0/null when unset)
 *   onChange  — (rating:number) => void; omit for read-only
 *   readOnly  — render as a static display
 *   size      — star px size (default 26 interactive, callers pass less for lists)
 *
 * Phase 128 — two OPT-IN props for read-only use, both off by default so
 * every existing caller renders exactly as before:
 *   fractional — draw the value proportionally (3.8 → three full stars and
 *                80% of the fourth) instead of whole stars only. A null,
 *                missing or non-numeric value means "no data": outlined stars,
 *                no "0 out of 5" anywhere.
 *   showValue  — with `fractional`, whether to print the "3.8/5" readout
 *                beside the stars (false when the caller shows the number
 *                itself). The readout is then decoration (aria-hidden): the
 *                one announcement is the screen-reader label below.
 */
export default function StarRating({
  name,
  label,
  value = 0,
  onChange,
  readOnly = false,
  size = 26,
  fractional = false,
  showValue = true,
}) {
  const { t } = useLanguage();
  const rating = Number(value) || 0;

  /* The accessible label is the ONLY thing a screen reader announces for
     these controls, so it has to be translated too — an Arabic page reading
     out "4 out of 5" in English defeats the point. {n} is interpolated so
     each language can order the number naturally. */
  const outOf = (n) => t("feedback.ratingOutOf", "{n} out of 5").replace("{n}", n);

  if (readOnly && fractional) {
    const raw = value === null || value === undefined || value === "" ? NaN : Number(value);
    const hasData = Number.isFinite(raw);
    /* Display only: the fill is clamped to 0..5; the number printed and
       announced is the caller's value as given. */
    const shown = hasData ? Math.min(5, Math.max(0, raw)) : 0;
    const spoken = hasData ? outOf(raw) : t("feedback.noRatings", "No ratings");
    return (
      <div className={`star-rating star-rating--readonly star-rating--fractional${hasData ? "" : " star-rating--nodata"}`}>
        <span className="star-rating__stars" aria-hidden="true">
          {STARS.map((star) => {
            const fill = Math.min(1, Math.max(0, shown - (star - 1)));
            return (
              <span key={star} className="star-rating__cell" style={{ width: size, height: size }}>
                <Star size={size} strokeWidth={1.8} className="star-rating__star" fill="none" />
                {fill > 0 && (
                  /* Clipped from the inline start, so the fill reads in the
                     page's own direction (right to left in Arabic). */
                  <span className="star-rating__fill" style={{ width: `${fill * 100}%` }}>
                    <Star size={size} strokeWidth={1.8} className="star-rating__star star-rating__star--on" fill="currentColor" />
                  </span>
                )}
              </span>
            );
          })}
        </span>
        {showValue && (
          <span className="star-rating__value" aria-hidden="true">
            {hasData ? `${raw}/5` : "—"}
          </span>
        )}
        <span className="sr-only">{label ? `${label}: ${spoken}` : spoken}</span>
      </div>
    );
  }

  /* Read-only: a plain, non-focusable display. Deliberately not disabled
     radios — a disabled control reads as "you can't use this yet" rather
     than "this is the answer you already gave". */
  if (readOnly) {
    return (
      <div className="star-rating star-rating--readonly">
        <span className="star-rating__stars" aria-hidden="true">
          {STARS.map((star) => (
            <Star
              key={star}
              size={size}
              strokeWidth={1.8}
              className={`star-rating__star ${star <= rating ? "star-rating__star--on" : ""}`}
              fill={star <= rating ? "currentColor" : "none"}
            />
          ))}
        </span>
        <span className="star-rating__value">
          {rating}/5
        </span>
        <span className="sr-only">{`${label}: ${outOf(rating)}`}</span>
      </div>
    );
  }

  return (
    <div className="star-rating" role="radiogroup" aria-label={label}>
      <span className="star-rating__stars">
        {STARS.map((star) => {
          const isOn = star <= rating;
          return (
            <label
              key={star}
              className={`star-rating__option ${isOn ? "star-rating__option--on" : ""}`}
            >
              <input
                className="star-rating__input"
                type="radio"
                name={name}
                value={star}
                checked={rating === star}
                onChange={() => onChange?.(star)}
              />
              <Star
                size={size}
                strokeWidth={1.8}
                className={`star-rating__star ${isOn ? "star-rating__star--on" : ""}`}
                fill={isOn ? "currentColor" : "none"}
                aria-hidden="true"
              />
              {/* The only text a screen reader announces for this option. */}
              <span className="sr-only">{`${label}: ${outOf(star)}`}</span>
            </label>
          );
        })}
      </span>

      {/* Non-colour, non-shape confirmation of the current value. */}
      <span className="star-rating__value" aria-hidden="true">
        {rating > 0 ? `${rating}/5` : "—"}
      </span>
    </div>
  );
}
