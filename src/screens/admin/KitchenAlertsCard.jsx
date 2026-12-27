import Card from "../../components/ui/Card.jsx";
import { SOUND_PURPOSES } from "../../lib/kitchenAlertData.js";
import {
  ALERT_PURPOSE_IDS,
  alertSoundFieldId,
  alertPurposeLabel,
} from "../../lib/alertPurposes.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { SettingsSwitch } from "./settings/SettingsControls.jsx";
import { SoundSelectField, VolumeControl } from "./settings/AlertSoundControls.jsx";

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
 * ── Phase 130.3 — one control language with Staff Call Alerts ─────────────
 * The master switch sits on the title line and silences AUDIO only: orders
 * still appear on the Kitchen display. Off keeps every drafted value and
 * disables the controls; on brings them back untouched. Each purpose uses
 * the shared SoundSelectField and the two share one volume. Playing a sound
 * is the one immediate action, and it plays the DRAFT and persists nothing.
 *
 * Props:
 *   value       — the alert draft { soundEnabled, soundType, canceledSoundType, volume }
 *   conflict    — {id, conflictsWith} | null, from the page's GLOBAL alert-sound
 *                 validation (Phase 96.3) — the clashing purpose may be Staff Calls
 *   onChange    — (patch, touchedPurposeId?) => void
 *   audition    — the screen's one useSoundAudition()
 *   assignments — every purpose's current draft sound (collectAlertSounds)
 *   bounds      — the visible band between the sticky header and save bar
 */
export default function KitchenAlertsCard({ value, conflict, onChange, audition, assignments, bounds }) {
  const { t } = useLanguage();
  const masterId = "alert-master-kitchen";
  const offHintId = "alert-master-kitchen-hint";

  const PURPOSE_ID_FOR_FIELD = {
    soundType: ALERT_PURPOSE_IDS.NEW_ORDER,
    canceledSoundType: ALERT_PURPOSE_IDS.CANCELED_ORDER,
  };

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
    <Card className="ad-settings__section sal">
      <div className="sal__head">
        <div className="sal__titles">
          <h3 className="mm-section-title sal__title" id="alert-title-kitchen">
            {t("kitchen.kitchenAlerts", "Kitchen Alerts")}
          </h3>
          <p className="sal__dest">{t("kitchen.alertsDestination", "Kitchen display")}</p>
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
        <p className="sal__off" id={offHintId}>
          {t("kitchen.alertsOffHint", "Sound is off. New and canceled orders still appear on the Kitchen display.")}
        </p>
      )}

      {/* One field per purpose. Each must own a distinct sound, so a cook can
          tell "an order arrived" from "stop cooking that" without looking up
          from the pass. */}
      {SOUND_PURPOSES.map((purpose) => {
        const purposeId = PURPOSE_ID_FOR_FIELD[purpose.key];
        return (
          <SoundSelectField
            key={purpose.key}
            id={alertSoundFieldId(purposeId)}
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
        );
      })}

      <VolumeControl
        id="alert-volume-kitchen"
        value={value.volume}
        disabled={!value.soundEnabled}
        onChange={(volume) => onChange({ volume })}
      />
    </Card>
  );
}
