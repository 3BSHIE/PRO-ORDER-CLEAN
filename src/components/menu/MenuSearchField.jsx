import { Search, X } from "lucide-react";

/**
 * Phase 127.2 — the Menu search field, shared by the Customer menu (its
 * expanded and compact copies) and Menu Management (Admin and Cashier).
 *
 * Presentation only. It owns no query: the caller passes the value and the
 * change handler, so each surface keeps exactly the search it already had —
 * the Customer filter and the Admin filter search different fields with
 * different rules, and sharing this component changes neither.
 *
 * The look is the Customer menu's Minimal Underline Search (Phase 99.0):
 * a field on a quiet bottom rule, an icon at the start, a clear action at the
 * end. The class names are the ones that design was built with, so every
 * existing rule — the compact identity-bar variant, RTL, coarse-pointer font
 * sizing — applies unchanged wherever the field appears.
 *
 * Clearing writes "" through the same handler, which is what the browser's
 * own search-cancel control did on the Admin field before; that native
 * control is now hidden in CSS so a field never shows two clear buttons.
 */
export default function MenuSearchField({
  value,
  onChange,
  placeholder,
  ariaLabel,
  clearLabel,
  inputRef,
  tabIndex,
  className = "",
  style,
  iconSize = 16,
  clearIconSize = 15,
}) {
  return (
    <div className={`menu-search ${className}`.trim()} style={style}>
      <Search className="menu-search__icon" size={iconSize} strokeWidth={2} aria-hidden="true" />
      <input
        ref={inputRef}
        className="menu-search__input"
        type="search"
        tabIndex={tabIndex}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        autoComplete="off"
        aria-label={ariaLabel}
      />
      {value && (
        <button
          type="button"
          className="menu-search__clear"
          onClick={() => onChange("")}
          aria-label={clearLabel}
        >
          <X size={clearIconSize} strokeWidth={2.4} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
