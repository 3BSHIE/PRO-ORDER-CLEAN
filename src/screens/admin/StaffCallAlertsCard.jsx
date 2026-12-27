import Card from "../../components/ui/Card.jsx";
import {
  ALERT_PURPOSE_IDS,
  alertSoundFieldId,
  alertPurposeLabel,
} from "../../lib/alertPurposes.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { SettingsSwitch } from "./settings/SettingsControls.jsx";
import { SoundSelectField, VolumeControl } from "./settings/AlertSoundControls.jsx";

/**
 * StaffCallAlertsCard — Phase 59, Admin-only configuration of the sound
 * played when a guest rings for a waiter. The twin of KitchenAlertsCard:
 * same controls, same 0–100 slider over a 0..1 stored volume — but a
 * separate storage key, so Kitchen and Staff Calls are tuned independently.
 *
 * Rendered inside AdminSettingsScreen, which is already permission-guarded to
 * Admin, so a Cashier can never reach these controls — while still hearing
 * whatever the Admin chose.
 *
 * ── Phase 96.2 — FULLY CONTROLLED, NOTHING SAVES ITSELF ───────────────────
 * The parent holds the draft; values reach storage only through the page's
 * Save. Playing a sound touches no staff call data: it cannot create, resolve
 * or modify a call, and it persists nothing.
 *
 * ── Phase 130.3 ───────────────────────────────────────────────────────────
 * Same control language as Kitchen Alerts: master switch on the title line
 * (audio only — the on-screen staff-call alert still appears), the shared
 * SoundSelectField, the shared VolumeControl. Selecting a sound now plays it
 * once, exactly as the kitchen fields do, instead of only this card doing so.
 *
 * Props: value, conflict, onChange(patch, touchedPurposeId?), audition,
 *        assignments, bounds — see KitchenAlertsCard.
 */
export default function StaffCallAlertsCard({ value, conflict, onChange, audition, assignments, bounds }) {
  const { t } = useLanguage();
  const purposeId = ALERT_PURPOSE_IDS.STAFF_CALL;
  const fieldId = alertSoundFieldId(purposeId);
  const masterId = "alert-master-staffCall";
  const offHintId = "alert-master-staffCall-hint";
  const hasError = conflict?.id === purposeId;

  let error = null;
  if (hasError) {
    error = t(
      "kitchen.soundAlreadyUsed",
      "This sound is already used for {purpose}. Choose a different sound."
    ).replace("{purpose}", alertPurposeLabel(conflict.conflictsWith, t));
    if (!value.soundEnabled) error = `${error} ${t("kitchen.conflictTurnOn", "Turn this card's sound on to change it.")}`;
  }

  return (
    <Card className="ad-settings__section sal">
      <div className="sal__head">
        <div className="sal__titles">
          <h3 className="mm-section-title sal__title" id="alert-title-staffCall">
            {t("staff.staffCallAlerts", "Staff Call Alerts")}
          </h3>
          <p className="sal__dest">{t("staff.alertsDestination", "Admin and Cashier screens")}</p>
        </div>
        <SettingsSwitch
          id={masterId}
          checked={value.soundEnabled}
          onChange={(on) => {
            onChange({ soundEnabled: on });
            if (!on) audition.stop("staffCall:");
          }}
          label={t("staff.alertSoundEnabled", "Play a sound for new staff calls")}
          onText={t("admin.switchOn", "On")}
          offText={t("admin.switchOff", "Off")}
          describedBy={[
            value.soundEnabled ? null : offHintId,
            !value.soundEnabled && hasError ? `${fieldId}-error` : null,
          ].filter(Boolean).join(" ") || undefined}
        />
      </div>

      {!value.soundEnabled && (
        <p className="sal__off" id={offHintId}>
          {t("staff.alertsOffHint", "Sound is off. Staff calls still appear on Admin and Cashier screens.")}
        </p>
      )}

      <SoundSelectField
        id={fieldId}
        group="staffCall"
        purposeId={purposeId}
        label={t("staff.staffCallSound", "Staff Call Sound")}
        value={value.soundType}
        onSelect={(sound) => onChange({ soundType: sound }, purposeId)}
        disabled={!value.soundEnabled}
        error={error}
        volume={value.volume}
        assignments={assignments}
        audition={audition}
        bounds={bounds}
        fallbackFocusId={masterId}
      />

      {/* 0 is allowed and is genuinely silent (Phase 27). The switch above is
          the intended way to turn alerts off; 0 simply behaves as it reads. */}
      <VolumeControl
        id="alert-volume-staffCall"
        value={value.volume}
        disabled={!value.soundEnabled}
        onChange={(volume) => onChange({ volume })}
      />
    </Card>
  );
}
