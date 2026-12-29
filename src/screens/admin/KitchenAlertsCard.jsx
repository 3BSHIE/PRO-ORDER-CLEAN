import { SOUND_PURPOSES } from "../../lib/kitchenAlertData.js";
import {
  ALERT_PURPOSE_IDS,
  alertSoundFieldId,
  alertPurposeLabel,
} from "../../lib/alertPurposes.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { SettingsSwitch } from "./settings/SettingsControls.jsx";
import { SoundSelectField, RepeatSelectField, VolumeControl } from "./settings/AlertSoundControls.jsx";

/**
 * KitchenAlertsCard — Admin-only configuration of the Kitchen alert sounds.
 * Rendered inside AdminSettingsScreen, which is already permission-guarded, so
 * Cashier can never reach it and Kitchen only ever consumes the result.
 *
 * ── Phase 96.1 §4 — FULLY CONTROLLED, NOTHING SAVES ITSELF ────────────────
 * The parent holds the draft, this renders it and reports changes upward,
 * and the values reach storage only through the page's Save — dirty state,
 * the unsaved-changes guard, Discard and validation all apply.
 *
 * ── Phase 130.3a — one group of the single Alerts card ────────────────────
 * No longer a card of its own: the screen renders ONE Alerts card and this
 * is its Kitchen group, a labelled <section> taking two of the card's three
 * columns — New Order and Canceled Order — with the master switch on the
 * title line and one shared volume across both. Each purpose has its sound
 * and, under it, its own Repeat choice. The master switch silences AUDIO
 * only and keeps every drafted value; the Staff Call group is untouched by
 * it. Playing a sound is the one immediate action; it plays the DRAFT and
 * persists nothing. Changing Repeat plays nothing.
 *
 * Layout classes (sal2__*) place each child on the card's shared rows so the
 * header, sound, repeat and volume rows line up with the Staff Call group.
 *
 * Props:
 *   value       — the alert draft { soundEnabled, soundType, canceledSoundType,
 *                 volume, repeatMode, canceledRepeatMode }
 *   conflict    — {id, conflictsWith} | null, from the page's GLOBAL alert-sound
 *                 validation (Phase 96.3) — the clashing purpose may be Staff Calls
 *   onChange    — (patch, touchedPurposeId?) => void
 *   audition    — the screen's one useSoundAudition()
 *   assignments — every purpose's current draft sound (collectAlertSounds)
 *   bounds      — the visible band between the sticky header and save bar
 */
const PURPOSE_ID_FOR_FIELD = {
  soundType: ALERT_PURPOSE_IDS.NEW_ORDER,
  canceledSoundType: ALERT_PURPOSE_IDS.CANCELED_ORDER,
};
const REPEAT_FIELD_FOR_SOUND = {
  soundType: "repeatMode",
  canceledSoundType: "canceledRepeatMode",
};
const SHORT_LABEL = {
  [ALERT_PURPOSE_IDS.NEW_ORDER]: ["kitchen.usedForNewOrder", "New order"],
  [ALERT_PURPOSE_IDS.CANCELED_ORDER]: ["kitchen.usedForCanceled", "Canceled order"],
};

export default function KitchenAlertsCard({ value, conflict, onChange, audition, assignments, bounds }) {
  const { t } = useLanguage();
  const masterId = "alert-master-kitchen";
  const offHintId = "alert-master-kitchen-hint";

  const conflictHere = conflict && Object.values(PURPOSE_ID_FOR_FIELD).includes(conflict.id);
  const errorFor = (purposeId) => {
    if (conflict?.id !== purposeId) return null;
    const base = t(
      "kitchen.soundAlreadyUsed",
      "This sound is already used for {purpose}. Choose a different sound."
    ).replace("{purpose}", alertPurposeLabel(conflict.conflictsWith, t));
    return value.soundEnabled
      ? base
      : `${base} ${t("kitchen.conflictTurnOn", "Turn this card's sound on to change it.")}`;
  };

  return (
    <section className="sal2__group sal2__group--kitchen" aria-labelledby="alert-title-kitchen">
      <div className="sal2__head">
        <div className="sal2__headrow">
        <div className="sal2__titles">
          <h3 className="mm-section-title sal2__title" id="alert-title-kitchen">
            {t("kitchen.kitchenAlerts", "Kitchen Alerts")}
          </h3>
          <p className="sal2__dest">{t("kitchen.alertsDestination", "Kitchen display")}</p>
        </div>
        <SettingsSwitch
          id={masterId}
          checked={value.soundEnabled}
          onChange={(on) => {
            onChange({ soundEnabled: on });
            if (!on) audition.stop("kitchen:");
          }}
          label={t("kitchen.alertSoundEnabled", "Play kitchen alert sounds")}
          onText={t("admin.switchOn", "On")}
          offText={t("admin.switchOff", "Off")}
          describedBy={[
            value.soundEnabled ? null : offHintId,
            !value.soundEnabled && conflictHere ? `${alertSoundFieldId(conflict.id)}-error` : null,
          ].filter(Boolean).join(" ") || undefined}
        />
        </div>
        {!value.soundEnabled && (
          <p className="sal2__off" id={offHintId}>
            {t("kitchen.alertsOffHint", "Sound is off. New and canceled orders still appear on the Kitchen display.")}
          </p>
        )}
      </div>

      {/* One column per purpose: its sound, then its Repeat. Each must own a
          distinct sound, so a cook can tell "an order arrived" from "stop
          cooking that" without looking up from the pass. */}
      {SOUND_PURPOSES.map((purpose, i) => {
        const purposeId = PURPOSE_ID_FOR_FIELD[purpose.key];
        const repeatField = REPEAT_FIELD_FOR_SOUND[purpose.key];
        const col = `sal2__c${i + 1}`;
        return (
          <div key={purpose.key} className="sal2__purpose">
            <SoundSelectField
              id={alertSoundFieldId(purposeId)}
              className={`sal2__sound ${col}`}
              group="kitchen"
              purposeId={purposeId}
              label={t(purpose.labelKey, purpose.fallback)}
              value={value[purpose.key]}
              onSelect={(sound) => onChange({ [purpose.key]: sound }, purposeId)}
              disabled={!value.soundEnabled}
              error={errorFor(purposeId)}
              volume={value.volume}
              assignments={assignments}
              audition={audition}
              bounds={bounds}
              fallbackFocusId={masterId}
            />
            <RepeatSelectField
              id={`alert-repeat-${purposeId}`}
              className={`sal2__repeat ${col}`}
              purposeId={purposeId}
              purposeLabel={t(SHORT_LABEL[purposeId][0], SHORT_LABEL[purposeId][1])}
              value={value[repeatField]}
              onChange={(mode) => onChange({ [repeatField]: mode })}
              disabled={!value.soundEnabled}
              bounds={bounds}
            />
          </div>
        );
      })}

      <VolumeControl
        id="alert-volume-kitchen"
        className="sal2__volume"
        value={value.volume}
        disabled={!value.soundEnabled}
        onChange={(volume) => onChange({ volume })}
      />
    </section>
  );
}
