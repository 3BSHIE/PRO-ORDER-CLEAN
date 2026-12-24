import { useState, useEffect, useCallback, createContext, useContext, useMemo } from "react";
import {
  getLanguage,
  setLanguage as setLanguageRaw,
  toggleLanguage as toggleLanguageRaw,
  t as translate,
  LANGUAGE_CHANGE_EVENT,
} from "./language.js";
import { translate as translateIn } from "./translate.js";

/* Phase 130.1 — a scoped, READ-ONLY language for one subtree.

   The guest menu preview in Restaurant Settings shows the menu in English or
   Arabic while the Admin stays in whichever language the Admin chose. Every
   customer component reads useLanguage(), so the preview provides this
   context instead of switching the app: inside it, useLanguage() answers
   with the preview's language, and setLanguage / toggleLanguage do nothing,
   so no control inside the preview can change the app locale, the stored
   preference or <html dir/lang>. Outside a provider nothing changes. */
export const LanguageOverrideContext = createContext(null);

/** Build the value a LanguageOverrideContext.Provider takes. `onChange`, if
    given, is told what a control inside the subtree asked for — the preview
    uses it to switch ITS language; the app's language is never touched. */
export function useLanguageOverride(language, onChange) {
  return useMemo(() => {
    const lang = language === "ar" ? "ar" : "en";
    const ask = (next) => { if (next === "en" || next === "ar") onChange?.(next); };
    return {
      language: lang,
      setLanguage: ask,
      toggleLanguage: () => ask(lang === "ar" ? "en" : "ar"),
      t: (key, fallback) => {
        const out = translateIn(lang, key, typeof fallback === "string" ? fallback : "");
        return out === "" && typeof fallback !== "string" ? String(key) : out;
      },
    };
  }, [language, onChange]);
}

/**
 * useLanguage — React hook wrapper around the plain-function language
 * system. Since setLanguage() dispatches a window CustomEvent rather than
 * living in React state/context, any component that needs to re-render on
 * language change should use this hook instead of calling getLanguage()
 * directly in render (which would go stale after a switch elsewhere on the
 * page, e.g. AdminLayout's switcher vs. the page content below it).
 *
 * @returns {{ language: "en"|"ar", setLanguage: (l:string)=>void,
 *             toggleLanguage: ()=>void, t: (key:string, fallback?:string)=>string }}
 */
export function useLanguage() {
  const [language, setLanguageState] = useState(() => getLanguage());

  useEffect(() => {
    function handleChange(event) {
      setLanguageState(event.detail?.language ?? getLanguage());
    }
    window.addEventListener(LANGUAGE_CHANGE_EVENT, handleChange);
    return () => window.removeEventListener(LANGUAGE_CHANGE_EVENT, handleChange);
  }, []);

  const setLanguage = useCallback((next) => setLanguageRaw(next), []);
  const toggleLanguage = useCallback(() => toggleLanguageRaw(), []);
  const t = useCallback((key, fallback) => translate(key, fallback), [language]);

  const override = useContext(LanguageOverrideContext);
  if (override) return override;
  return { language, setLanguage, toggleLanguage, t };
}
