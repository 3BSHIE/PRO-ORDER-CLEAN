import { useCallback, useLayoutEffect, useRef } from "react";

/**
 * A textarea that is as tall as its contents, when asked to be.
 *
 * Phase 126.1d moved it out of LocalizedField, unchanged, so the editor's
 * single-language Zaatar knowledge box grows by the same measurement as the
 * description boxes beside it rather than by a second copy of it.
 *
 * Phase 126.1c. `grow={false}` renders a plain <textarea> with exactly the
 * props it was given — the same element, the same attributes, no observer and
 * no inline style — so every existing caller is unaffected.
 *
 * WHY MEASURE RATHER THAN `field-sizing: content`. The CSS property does this
 * natively and in one line, but its support is still partial across engines,
 * and the failure mode is the one this exists to prevent: a long description
 * trapped behind a two-row scrollbar. Measuring works the same everywhere.
 *
 * `height:auto` first, then scrollHeight, because scrollHeight can only grow
 * while an explicit height is standing — without the reset the box would
 * never shrink again after text is deleted. The border is added back because
 * these inputs are border-box, where `height` includes the border and
 * scrollHeight does not; offsetHeight - clientHeight is that difference,
 * measured rather than assumed.
 *
 * It re-measures when the value changes, and on resize: the two languages
 * wrap differently, the pane's width changes with the dialog, and a web font
 * landing after first layout rewraps every line.
 */
export default function AutoGrowTextarea({ grow = false, ...props }) {
  const ref = useRef(null);

  const fit = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${el.scrollHeight + (el.offsetHeight - el.clientHeight)}px`;
  }, []);

  useLayoutEffect(() => {
    if (!grow) return undefined;
    fit();
    const el = ref.current;
    if (!el || typeof ResizeObserver !== "function") return undefined;
    /* The OBSERVED element is the parent: observing the textarea itself would
       see the height this very effect just set and loop. The row's width is
       what actually changes the wrap. */
    const host = el.parentElement;
    if (!host) return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(host);
    return () => ro.disconnect();
  }, [grow, fit, props.value]);

  if (!grow) return <textarea {...props} />;
  return <textarea ref={ref} {...props} />;
}
