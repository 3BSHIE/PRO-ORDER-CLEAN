import { useRef } from "react";

/* ═══════════════════════════════════════════════════════════════════════════
   SettingsControls — Phase 130.2. The two small controls Operations and
   Customer Experience share. Presentation only: each reports a choice to
   the screen, which owns the one draft.

   SettingsSwitch — one native <button role="switch">, the whole pill the
   hit area: track, thumb and the visible state word ("Open" / "Closed",
   "On" / "Off") inside it, so the state is never carried by colour alone.
   Built on the approved Tables & Access status switch (.tb-status) — same
   track, thumb and selected treatment — with its own class so neither can
   move the other. Space and Enter toggle (native button behaviour).

   SegmentedChoice — a radiogroup of native buttons with a roving tab stop:
   one Tab stop on the selected option, arrows move AND select (the native
   radio pattern), mirrored in right-to-left layouts, Home / End jump.
   Disabled options are skipped and say so. No dropdown for two or three
   choices.
   ═══════════════════════════════════════════════════════════════════════ */

export function SettingsSwitch({
  id, checked, onChange, label, onText, offText, disabled = false, describedBy, className = "",
}) {
  return (
    <button
      type="button"
      id={id}
      role="switch"
      aria-checked={!!checked}
      aria-label={label}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      className={`st-sw ${checked ? "st-sw--on" : ""} ${disabled ? "is-disabled" : ""} ${className}`.trim()}
      onClick={() => { if (!disabled) onChange(!checked); }}
    >
      <span className="st-sw__track" aria-hidden="true"><span className="st-sw__thumb" /></span>
      {(onText || offText) && <span className="st-sw__text" aria-hidden="true">{checked ? onText : offText}</span>}
    </button>
  );
}

export function SegmentedChoice({
  id, labelledBy, describedBy, options, value, onChange, className = "", disabled = false,
}) {
  /* Phase 130.3b — `disabled` turns the whole group off at once (an alert
     group whose master switch is off) while still SHOWING the stored
     choice. Off by default: every existing caller renders exactly as
     before. Per-option `disabled` is unchanged. */
  const groupRef = useRef(null);
  const enabled = options.filter((o) => !o.disabled);
  const current = enabled.some((o) => o.value === value) ? value : null;
  /* With no valid selection the first enabled option holds the tab stop. */
  const tabValue = current ?? enabled[0]?.value;

  function move(e) {
    if (disabled) return;
    const keys = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End"];
    if (!keys.includes(e.key) || !enabled.length) return;
    e.preventDefault();
    const rtl = getComputedStyle(groupRef.current).direction === "rtl";
    const at = Math.max(0, enabled.findIndex((o) => o.value === tabValue));
    let next = at;
    if (e.key === "Home") next = 0;
    else if (e.key === "End") next = enabled.length - 1;
    else {
      const forward = e.key === "ArrowDown" || (e.key === "ArrowRight" && !rtl) || (e.key === "ArrowLeft" && rtl);
      next = (at + (forward ? 1 : -1) + enabled.length) % enabled.length;
    }
    const choice = enabled[next];
    if (choice.value !== value) onChange(choice.value);
    groupRef.current.querySelector(`[data-value="${CSS.escape(String(choice.value))}"]`)?.focus();
  }

  return (
    <div
      ref={groupRef}
      id={id}
      role="radiogroup"
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-disabled={disabled || undefined}
      className={`st-seg ${disabled ? "is-disabled" : ""} ${className}`.trim().replace(/\s+/g, " ")}
      style={{ "--st-seg-n": options.length }}
      onKeyDown={move}
    >
      {options.map((o) => {
        const on = o.value === current;
        return (
          <button
            key={o.value}
            type="button"
            role="radio"
            data-value={o.value}
            aria-checked={on}
            aria-disabled={o.disabled || undefined}
            aria-describedby={o.describedBy}
            tabIndex={o.value === tabValue && !o.disabled && !disabled ? 0 : -1}
            disabled={disabled || undefined}
            className={`st-seg__opt ${on ? "is-on" : ""} ${o.disabled ? "is-disabled" : ""}`.trim()}
            onClick={() => { if (!disabled && !o.disabled && !on) onChange(o.value); }}
            lang={o.lang}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}
