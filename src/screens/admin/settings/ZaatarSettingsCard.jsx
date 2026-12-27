import { useState } from "react";
import { Info } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { getCharacter, characterName, withName } from "../../customer/ai/characters.js";
import { resolveZaatarEnabled } from "../../../lib/zaatarAvailability.js";
import { SettingsSwitch } from "./SettingsControls.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   ZaatarSettingsCard — Phase 130.2. The assistant's own place in Customer
   Experience, and its one real setting: whether guests are offered the
   existing Zaatar interface ("Ask Zaatar" in the menu header and the
   compact bar, and the chat it opens).

   The character is the registry's own static header artwork — the same
   picture the guest's "Ask Zaatar" pill shows — held still in a contained
   stage: no second animated mascot, no new image, no recolouring. The
   status line says what is true at this baseline: the interface exists,
   AI responses are not connected. The switch edits the draft only.
   ═══════════════════════════════════════════════════════════════════════ */

export default function ZaatarSettingsCard({ value, onChange }) {
  const { t } = useLanguage();
  const character = getCharacter();
  const name = characterName(character, t);
  const [imageFailed, setImageFailed] = useState(false);
  const on = resolveZaatarEnabled(value);
  const ask = withName(t(character.ctaKey, "Ask {name}"), name);

  return (
    <div className={`stz ${on ? "" : "stz--off"}`.trim()}>
      <div className="stz__stage" aria-hidden="true">
        {!imageFailed && (
          <img
            className="stz__face"
            src={character.headerImage}
            alt=""
            draggable="false"
            onError={() => setImageFailed(true)}
          />
        )}
      </div>
      <div className="stz__body">
        {/* Phase 130.2b — the switch sits on the title line, beside the
            mascot and the words it controls, not across the page. */}
        <div className="stz__head">
          <h3 className="stz__title" id="st-zaatar-title">
            {withName(t("admin.zaatarTitle", "{name} AI Assistant"), name)}
          </h3>
          <SettingsSwitch
            id="st-zaatar-enabled"
            className="stz__switch"
            checked={on}
            label={withName(t("admin.zaatarToggle", "Show “{ask}” to guests").replace("{ask}", ask), name)}
            describedBy="st-zaatar-help st-zaatar-status"
            onText={t("admin.zaatarShown", "Shown")}
            offText={t("admin.zaatarHidden", "Hidden")}
            onChange={(next) => onChange(next)}
          />
        </div>
        <p className="stz__text" id="st-zaatar-help">
          {withName(t("admin.zaatarHelp", "Shows “{ask}” to guests in the menu header and the compact bar.").replace("{ask}", ask), name)}
        </p>
        <p className="stz__status" id="st-zaatar-status">
          <Info size={13} strokeWidth={2.2} aria-hidden="true" />
          <span>{t("admin.zaatarStatus", "The assistant interface is available; AI responses are not connected yet.")}</span>
        </p>
      </div>
    </div>
  );
}
