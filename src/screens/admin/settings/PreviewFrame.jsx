import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ensureFontsLoaded } from "../../../lib/fontLoader.js";

/**
 * PreviewFrame — Phase 130.1.
 *
 * A same-origin iframe whose document the guest menu preview renders into
 * through a React portal. The iframe is what makes the preview honest and
 * side-effect free at the same time:
 *
 *   · Media queries answer to the IFRAME's width, so "Mobile" is the real
 *     360–390px guest layout (the menu's 640/400/360px rules fire), not a
 *     desktop page scaled down.
 *   · The preview's own <html> carries its data-appearance, dir and lang, so
 *     a Light or Arabic preview never touches the Admin's <html> — no
 *     appearance claim, no language switch, nothing to restore.
 *   · Fonts are requested into the iframe's document only (ensureFontsLoaded
 *     with `doc`), so the preview loads exactly the draft pairing.
 *
 * Styles are cloned from the app's <head> (the app stylesheet, including its
 * base @import of the four built-in families) and re-cloned when the head
 * changes, which keeps Vite's hot updates working in development. The app's
 * on-demand font links are NOT cloned: the preview asks for its own.
 *
 * @param {object}   props
 * @param {"dark"|"light"} props.appearance
 * @param {"en"|"ar"} props.language
 * @param {string[]} props.fontFamilies  webfont families the preview needs
 * @param {string}   props.title         accessible name of the frame
 * @param {boolean}  [props.scrolling]   false = a fixed, non-scrolling view
 * @param {boolean}  [props.inert]       a picture, not a page: nothing inside
 *                                       takes focus, clicks or the reading
 *                                       cursor (the full workspace is the
 *                                       interactive preview)
 * @param {boolean}  [props.overlayScrollbar] a phone: the page scrolls with no
 *                                       desktop scrollbar taking layout width
 *                                       (Phase 130.1a), as on a real phone
 * @param {boolean}  [props.autoHeight]  the frame takes its content's height
 *                                       (Phase 130.1a inline preview): no
 *                                       inner scroll and no clipped card
 */
export default function PreviewFrame({
  appearance,
  language,
  fontFamilies = [],
  title,
  scrolling = true,
  inert = false,
  autoHeight = false,
  overlayScrollbar = false,
  className = "",
  frameRef,
  children,
}) {
  const ref = useRef(null);
  const [doc, setDoc] = useState(null);

  const setRefs = useCallback((node) => {
    ref.current = node;
    if (typeof frameRef === "function") frameRef(node);
    else if (frameRef) frameRef.current = node;
  }, [frameRef]);

  const handleLoad = useCallback(() => {
    const d = ref.current?.contentDocument;
    if (!d) return;
    syncStyles(d);
    setDoc(d);
  }, []);

  /* Some engines finish loading an about:srcdoc frame before React attaches
     onLoad; pick that case up once. */
  useEffect(() => {
    const d = ref.current?.contentDocument;
    if (d && d.readyState === "complete" && d.body && !doc) handleLoad();
  }, [doc, handleLoad]);

  /* Keep the cloned styles in step with the app's (Vite HMR, lazy CSS). */
  useEffect(() => {
    if (!doc || typeof MutationObserver === "undefined") return undefined;
    let frame = 0;
    const mo = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => syncStyles(doc));
    });
    mo.observe(document.head, { childList: true, subtree: true, characterData: true });
    return () => { cancelAnimationFrame(frame); mo.disconnect(); };
  }, [doc]);

  useEffect(() => {
    if (!doc) return;
    const html = doc.documentElement;
    if (appearance === "light") html.setAttribute("data-appearance", "light");
    else html.removeAttribute("data-appearance");
    html.dir = language === "ar" ? "rtl" : "ltr";
    html.lang = language === "ar" ? "ar" : "en";
    html.style.overflow = scrolling ? "" : "hidden";
    doc.body.style.overflow = scrolling ? "" : "hidden";
    doc.body.inert = inert;
    html.style.scrollbarWidth = overlayScrollbar ? "none" : "";
  }, [doc, appearance, language, scrolling, inert, overlayScrollbar]);

  /* Phase 130.1a — follow the rendered content's height. Measured on the
     portal's root element, so the frame's own viewport never feeds back into
     what is measured. */
  useEffect(() => {
    if (!doc || !autoHeight || typeof ResizeObserver === "undefined") return undefined;
    const frame = ref.current;
    let raf = 0;
    /* The portal's root is usually a display:contents theme wrapper with no
       box of its own; measure the first descendant that has one. */
    const boxed = () => {
      let el = doc.body.firstElementChild;
      while (el && el.getBoundingClientRect().height === 0 && el.firstElementChild) el = el.firstElementChild;
      return el;
    };
    const measure = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const el = boxed();
        if (!el || !frame) return;
        const h = Math.ceil(el.getBoundingClientRect().height);
        if (h > 0 && frame.style.height !== `${h}px`) frame.style.height = `${h}px`;
      });
    };
    const ro = new ResizeObserver(measure);
    ro.observe(doc.body);
    const watch = () => { const el = boxed(); if (el) ro.observe(el); measure(); };
    const mo = new MutationObserver(watch);
    mo.observe(doc.body, { childList: true });
    watch();
    return () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  }, [doc, autoHeight]);

  const fontKey = fontFamilies.join(",");
  useEffect(() => {
    if (doc) ensureFontsLoaded(fontFamilies, { doc });
  }, [doc, fontKey]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <iframe
        ref={setRefs}
        className={`stp-frame ${className}`.trim()}
        title={title}
        srcDoc={'<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head><body></body></html>'}
        onLoad={handleLoad}
        scrolling={scrolling ? "auto" : "no"}
        tabIndex={inert ? -1 : undefined}
      />
      {doc && createPortal(children, doc.body)}
    </>
  );
}

const CLONED = "data-pro-order-preview-style";

function syncStyles(doc) {
  if (!doc?.head) return;
  for (const old of doc.head.querySelectorAll(`[${CLONED}]`)) old.remove();
  const nodes = document.head.querySelectorAll('style, link[rel="stylesheet"]');
  for (const node of nodes) {
    if (node.dataset && node.dataset.proOrderFonts !== undefined) continue;
    const copy = node.cloneNode(true);
    copy.setAttribute(CLONED, "");
    doc.head.appendChild(copy);
  }
}
