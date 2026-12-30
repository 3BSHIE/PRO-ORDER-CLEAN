import { useState, useEffect, useCallback } from "react";
import { Clock } from "lucide-react";
import Button from "../../components/ui/Button.jsx";
import Input  from "../../components/ui/Input.jsx";
import { usePrepTime } from "../../lib/usePrepTime.js";
import {
  setBusyMode,
  updatePrepTimeConfig,
  getPrepTimeSettings,
  isValidMinutes,
  MIN_PREP_MINUTES,
  MAX_PREP_MINUTES,
} from "../../lib/prepTimeData.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { SettingsSwitch } from "./settings/SettingsControls.jsx";

/**
 * Service speed — Phase 26's Busy Mode card, recomposed as a compact control
 * in Phase 131 for its two surfaces: Restaurant Settings → Operations and the
 * Overview's quick-control popover.
 *
 * TWO KINDS OF WRITE, KEPT APART (unchanged)
 *   Busy Mode is a surgical single-field write (setBusyMode), applied the
 *   moment the switch moves. The two minute values are a separate config
 *   save (updatePrepTimeConfig), applied only by this control's own Save —
 *   never by Restaurant Settings' Save, and never by closing a popover.
 *
 * THE DRAFT (usePrepDraft)
 *   The two fields are a local draft. An untouched field follows storage; a
 *   change made elsewhere (another tab, the other surface) replaces the
 *   draft, exactly as the card always behaved. The Overview holds the draft
 *   ABOVE its popover, so closing the popover neither saves nor discards an
 *   edit — reopening shows it again, with Save and Discard beside it.
 *
 * PERMISSIONS
 *   Rendered for busyMode.view; the switch and the fields need
 *   busyMode.change. Admin and Cashier hold both (Phase 95.1).
 */

/**
 * The prep-time field draft for one settings object.
 *
 * @param {{basePrepMinutes:number, busyExtraMinutes:number}} settings — stored values
 */
export function usePrepDraft(settings) {
  const [baseDraft, setBaseDraft] = useState(String(settings.basePrepMinutes));
  const [extraDraft, setExtraDraft] = useState(String(settings.busyExtraMinutes));
  const [error, setError] = useState(null);

  /* Storage moved underneath: the stored values win, as they always have. */
  useEffect(() => {
    setBaseDraft(String(settings.basePrepMinutes));
    setExtraDraft(String(settings.busyExtraMinutes));
    setError(null);
  }, [settings.basePrepMinutes, settings.busyExtraMinutes]);

  const isDirty =
    baseDraft !== String(settings.basePrepMinutes) ||
    extraDraft !== String(settings.busyExtraMinutes);

  const discard = useCallback(() => {
    setBaseDraft(String(settings.basePrepMinutes));
    setExtraDraft(String(settings.busyExtraMinutes));
    setError(null);
  }, [settings.basePrepMinutes, settings.busyExtraMinutes]);

  return {
    baseDraft, extraDraft, error, isDirty,
    setBase: (v) => { setBaseDraft(v); setError(null); },
    setExtra: (v) => { setExtraDraft(v); setError(null); },
    setError,
    discard,
    /** The values to save, or null after setting the validation message. */
    validated(message) {
      if (!isValidMinutes(baseDraft) || !isValidMinutes(extraDraft)) {
        setError(message);
        return null;
      }
      setError(null);
      return { basePrepMinutes: Number(baseDraft), busyExtraMinutes: Number(extraDraft) };
    },
  };
}

/**
 * The live control: reads usePrepTime and writes through prepTimeData.
 * `draft` lets a parent own the field draft (the Overview popover).
 */
export default function ServiceSpeedControl({ restaurant, session, onNotify, draft, idPrefix = "ops", note, layout, noteId }) {
  const { t } = useLanguage();
  const { settings, refresh } = usePrepTime(restaurant.slug);
  const own = usePrepDraft(settings);
  const fields = draft || own;

  if (!can(session, PERMISSIONS.BUSY_MODE_VIEW)) return null;
  const canChange = can(session, PERMISSIONS.BUSY_MODE_CHANGE);

  function handleToggle(next) {
    if (!canChange) return;
    setBusyMode(restaurant.slug, next);
    refresh();
    if (getPrepTimeSettings(restaurant.slug).busyModeEnabled !== !!next) {
      onNotify?.(t("overview.opsSaveFailed", "The change could not be saved. Please try again."));
      return;
    }
    onNotify?.(
      next
        ? t("prep.busyModeOnToast", "Busy Mode turned on")
        : t("prep.busyModeOffToast", "Busy Mode turned off")
    );
  }

  function handleSaveConfig(values) {
    if (!canChange) return;
    const result = updatePrepTimeConfig(restaurant.slug, values);
    refresh();
    const stored = getPrepTimeSettings(restaurant.slug);
    if (!result.ok) {
      fields.setError(t("prep.invalidMinutes", "Please enter a whole number of minutes (0–240)."));
      return;
    }
    if (stored.basePrepMinutes !== values.basePrepMinutes || stored.busyExtraMinutes !== values.busyExtraMinutes) {
      fields.setError(t("overview.opsSaveFailed", "The change could not be saved. Please try again."));
      return;
    }
    onNotify?.(t("prep.prepConfigSaved", "Preparation time settings saved"));
  }

  return (
    <ServiceSpeedControlView
      settings={settings}
      canChange={canChange}
      onToggle={handleToggle}
      onSaveConfig={handleSaveConfig}
      draft={fields}
      idPrefix={idPrefix}
      note={note}
      layout={layout}
      noteId={noteId}
    />
  );
}

/**
 * The control's markup, with no data source of its own. The Preview feeds it
 * local state, so the same control answers without writing anything.
 *
 *   settings     — { busyModeEnabled, basePrepMinutes, busyExtraMinutes }
 *   onToggle     — (next: boolean) => void
 *   onSaveConfig — ({ basePrepMinutes, busyExtraMinutes }) => void, called
 *                  only with values isValidMinutes accepts
 *   draft        — optional usePrepDraft() owned by the parent
 *   note         — optional line saying how this control saves
 */
/* Phase 131.1 — `layout="settings"` is a presentation variant for
   Restaurant Settings → Operations only: the same draft, validation, writes
   and permission gates, composed flatter so the live group sits within the
   natural height of the weekly hours beside it. Busy Mode moves into the
   heading row with the guest-facing estimate under the title; the minute
   fields use short labels (the heading already says what they time); Save
   preparation time shares the last row with `note`, the one line that says
   what applies at once and what waits for this Save. The Overview popover
   and the Preview never pass `layout`, so they render exactly as before. */
export function ServiceSpeedControlView({ settings, canChange, onToggle, onSaveConfig, draft, idPrefix = "ops", note, layout, noteId }) {
  const { t } = useLanguage();
  const own = usePrepDraft(settings);
  const fields = draft || own;
  const busyOn = settings.busyModeEnabled;
  const titleId = `${idPrefix}-speed-title`;
  /* The formula getEstimatedPrepMinutes() applies, shown so staff see the
     effect of the switch before a guest does. */
  const currentEstimate = settings.basePrepMinutes + (busyOn ? settings.busyExtraMinutes : 0);

  function handleSave() {
    const values = fields.validated(t("prep.invalidMinutes", "Please enter a whole number of minutes (0–240)."));
    if (values) onSaveConfig(values);
  }

  if (layout === "settings") {
    return (
      <div className={`ops-ctl ops-speed ops-speed--settings ${busyOn ? "is-busy" : ""}`} role="group" aria-labelledby={titleId}>
        <div className="ops-ctl__head">
          <div className="ops-speed__titles">
            <h3 className="ops-ctl__title" id={titleId}>{t("prep.serviceSpeed", "Service speed")}</h3>
            <p className="ops-speed__estimate">
              <Clock size={13} strokeWidth={2.2} aria-hidden="true" />
              <span>
                {t("prep.newOrdersEstimate", "New orders will show")}{" "}
                <strong>{t("prep.aboutXMinutes", "About {n} minutes").replace("{n}", currentEstimate)}</strong>
              </span>
            </p>
          </div>
          <div className="ops-speed__busy">
            <span className="ops-speed__busy-label" id={`${idPrefix}-busy-label`}>{t("prep.busyMode", "Busy Mode")}</span>
            <SettingsSwitch
              id={`${idPrefix}-busy`}
              checked={busyOn}
              onChange={onToggle}
              label={t("prep.busyMode", "Busy Mode")}
              onText={t("overview.on", "On")}
              offText={t("overview.off", "Off")}
              disabled={!canChange}
            />
          </div>
        </div>

        {canChange && (
          <div className="ops-speed__config">
            {/* Base, extra and Save share one row where the control is wide
                enough (a container query); otherwise Save drops below. */}
            <div className={`ops-speed__fields ops-speed__fields--save${fields.isDirty ? " is-dirty" : ""}`}>
              <Input
                id={`${idPrefix}-base-minutes`}
                label={t("overview.basePrepShort", "Base time (min)")}
                type="number"
                inputMode="numeric"
                min={MIN_PREP_MINUTES}
                max={MAX_PREP_MINUTES}
                value={fields.baseDraft}
                onChange={(e) => fields.setBase(e.target.value)}
              />
              <Input
                id={`${idPrefix}-extra-minutes`}
                label={t("overview.busyExtraShort", "Extra if busy (min)")}
                type="number"
                inputMode="numeric"
                min={MIN_PREP_MINUTES}
                max={MAX_PREP_MINUTES}
                value={fields.extraDraft}
                onChange={(e) => fields.setExtra(e.target.value)}
              />
              <div className="ops-speed__actions">
                {fields.isDirty && (
                  <Button size="sm" variant="ghost" onClick={fields.discard}>
                    {t("overview.discard", "Discard")}
                  </Button>
                )}
                <Button size="sm" onClick={handleSave} disabled={!fields.isDirty}>
                  {t("overview.savePrepTime", "Save preparation time")}
                </Button>
              </div>
            </div>
            {fields.error && <p className="ops-ctl__error" role="alert">{fields.error}</p>}
            {fields.isDirty && (
              <p className="ops-speed__unsaved" role="status">{t("overview.prepUnsaved", "Unsaved preparation time")}</p>
            )}
            {note && <p className="ops-ctl__note ops-speed__note" id={noteId}>{note}</p>}
          </div>
        )}
        {!canChange && note && <p className="ops-ctl__note" id={noteId}>{note}</p>}
      </div>
    );
  }

  return (
    <div className={`ops-ctl ops-speed ${busyOn ? "is-busy" : ""}`} role="group" aria-labelledby={titleId}>
      <div className="ops-ctl__head">
        <h3 className="ops-ctl__title" id={titleId}>{t("prep.serviceSpeed", "Service speed")}</h3>
        <p className="ops-speed__estimate">
          <Clock size={13} strokeWidth={2.2} aria-hidden="true" />
          <span>
            {t("prep.newOrdersEstimate", "New orders will show")}{" "}
            <strong>{t("prep.aboutXMinutes", "About {n} minutes").replace("{n}", currentEstimate)}</strong>
          </span>
        </p>
      </div>

      <div className="ops-speed__busy">
        <span className="ops-speed__busy-label" id={`${idPrefix}-busy-label`}>{t("prep.busyMode", "Busy Mode")}</span>
        <SettingsSwitch
          id={`${idPrefix}-busy`}
          checked={busyOn}
          onChange={onToggle}
          label={t("prep.busyMode", "Busy Mode")}
          onText={t("overview.on", "On")}
          offText={t("overview.off", "Off")}
          disabled={!canChange}
        />
      </div>

      {canChange && (
        <div className="ops-speed__config">
          <div className="ops-speed__fields">
            <Input
              id={`${idPrefix}-base-minutes`}
              label={t("prep.basePrepMinutes", "Base preparation time (minutes)")}
              type="number"
              inputMode="numeric"
              min={MIN_PREP_MINUTES}
              max={MAX_PREP_MINUTES}
              value={fields.baseDraft}
              onChange={(e) => fields.setBase(e.target.value)}
            />
            <Input
              id={`${idPrefix}-extra-minutes`}
              label={t("prep.busyExtraMinutes", "Extra time when busy (minutes)")}
              type="number"
              inputMode="numeric"
              min={MIN_PREP_MINUTES}
              max={MAX_PREP_MINUTES}
              value={fields.extraDraft}
              onChange={(e) => fields.setExtra(e.target.value)}
            />
          </div>
          {fields.error && <p className="ops-ctl__error" role="alert">{fields.error}</p>}
          <div className="ops-speed__actions">
            {fields.isDirty && (
              <span className="ops-speed__unsaved">{t("overview.prepUnsaved", "Unsaved preparation time")}</span>
            )}
            {fields.isDirty && (
              <Button size="sm" variant="ghost" onClick={fields.discard}>
                {t("overview.discard", "Discard")}
              </Button>
            )}
            <Button size="sm" onClick={handleSave} disabled={!fields.isDirty}>
              {t("overview.savePrepTime", "Save preparation time")}
            </Button>
          </div>
        </div>
      )}
      {note && <p className="ops-ctl__note">{note}</p>}
    </div>
  );
}
