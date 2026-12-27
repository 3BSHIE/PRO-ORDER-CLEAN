import { Banknote, CreditCard, Smartphone, Lock, TriangleAlert } from "lucide-react";
import { useLanguage } from "../../../i18n/useLanguage.js";
import { resolveEnabledLanguages } from "../../../i18n/language.js";
import { RECEIPT_LANGUAGES, resolveReceiptLanguage } from "../../../lib/receiptModel.js";
import { getSelectablePaymentMethods } from "../../../data/paymentMethods.js";
import { FIELD_IDS } from "../../../lib/settingsSave.js";
import { SettingsSwitch, SegmentedChoice } from "./SettingsControls.jsx";

/* ═══════════════════════════════════════════════════════════════════════════
   ExperienceControls — Phase 130.2. Languages and Payment Methods, two
   blocks of one card. Every control reports to the screen's one draft.

   Phase 130.2b — regrouped, not rewritten. Guest languages and the default
   guest language are one surface (LanguageControls); the receipt language
   moved beside the payment methods under "Payments & Receipts"
   (PaymentControls renders it as its last part, via children), because it
   is what bills print in, not a guest-facing language. Same draft fields,
   same handlers, same ids, one instance of each control.

   Languages, in the order a manager decides them:
     1. Guest languages — two switches. The last enabled language cannot be
        switched off here (the Save-side no_language rule stays the backstop
        for a stored record that already has neither).
     2. Default guest language — a two-option choice; a language that is off
        is shown unavailable rather than hidden. The value displayed is the
        coerced one (what Save would store), while draft.defaultLanguage is
        left alone, so turning the language back on restores the original.
     3. Receipt language — English / Arabic / Bilingual (en / ar /
        bilingual, receiptModel's own RECEIPT_LANGUAGES values),
        independent of the guest languages: it is what bills print in.

   Payment Methods — Cash and Card at the table are this restaurant's
   switches over the live rule (getSelectablePaymentMethods). Online payment
   is not a choice: no processing exists and the checkout excludes it
   whatever its flag says, so it is shown as "Coming soon" with no control,
   and its stored flag is never touched.
   ═══════════════════════════════════════════════════════════════════════ */

const LANG_NAMES = { en: "English", ar: "العربية" };
/* Display order only; the values are RECEIPT_LANGUAGES' own. */
const RECEIPT_ORDER = ["en", "ar", "bilingual"];

export function LanguageControls({ draft, effectiveDefault, onLanguage, onDefault, error }) {
  const { t } = useLanguage();
  const map = draft.languagesEnabled || {};
  const enabled = resolveEnabledLanguages(map);
  const onCount = ["en", "ar"].filter((c) => !!map[c]).length;

  return (
    <div className="ste__block" role="group" aria-labelledby="st-lang-title">
      <h3 className="ste__title" id="st-lang-title">{t("admin.guestLanguages", "Guest languages")}</h3>

      <div className="ste__field">
        <div className="ste__langs" role="group" aria-labelledby="st-lang-title" aria-describedby={error ? "st-lang-error" : "st-lang-last"}>
          {["en", "ar"].map((code) => {
            const on = !!map[code];
            const locked = on && onCount === 1;
            return (
              <div key={code} className={`ste__lang ${on ? "is-on" : ""}`.trim()}>
                <span className="ste__lang-name" lang={code} dir={code === "ar" ? "rtl" : "ltr"}>{LANG_NAMES[code]}</span>
                <SettingsSwitch
                  id={code === "en" ? FIELD_IDS.languages : `st-lang-${code}`}
                  checked={on}
                  disabled={locked}
                  label={LANG_NAMES[code]}
                  describedBy={locked ? "st-lang-last" : undefined}
                  onText={t("admin.switchOn", "On")}
                  offText={t("admin.switchOff", "Off")}
                  onChange={(next) => onLanguage(code, next)}
                />
              </div>
            );
          })}
        </div>
        {error
          ? <p className="field__error ste__error" id="st-lang-error" role="alert">{error}</p>
          : <p className="stb__hint" id="st-lang-last">{t("admin.languagesKeepOne", "At least one language stays on.")}</p>}
      </div>

      <div className="ste__field">
        <span className="field__label" id="st-lang-default">{t("admin.defaultGuestLanguage", "Default guest language")}</span>
        <SegmentedChoice
          id="st-default-language"
          labelledBy="st-lang-default"
          describedBy="st-lang-default-hint"
          value={effectiveDefault}
          onChange={onDefault}
          options={["en", "ar"].map((code) => ({
            value: code,
            label: LANG_NAMES[code],
            lang: code,
            disabled: !enabled.includes(code),
          }))}
        />
        <p className="stb__hint" id="st-lang-default-hint">
          {t("admin.defaultLanguageHintShort", "For first-time guests. Returning guests keep their own choice.")}
        </p>
      </div>
    </div>
  );
}

/** Receipt language — English / Arabic / Bilingual, independent of the
    guest languages. Rendered inside Payments & Receipts. */
export function ReceiptLanguageControl({ draft, onReceipt }) {
  const { t } = useLanguage();
  const receipt = resolveReceiptLanguage(draft.receiptLanguage);

  return (
    <div className="ste__field ste__receipt">
      <span className="field__label" id="st-lang-receipt">{t("admin.receiptLanguage", "Receipt Language")}</span>
      <SegmentedChoice
        id="st-receipt-language"
        labelledBy="st-lang-receipt"
        describedBy="st-lang-receipt-hint"
        value={receipt}
        onChange={onReceipt}
        options={RECEIPT_ORDER.filter((code) => RECEIPT_LANGUAGES.includes(code)).map((code) => ({
          value: code,
          label: code === "bilingual" ? t("admin.receiptLanguageBoth", "Bilingual") : LANG_NAMES[code],
          lang: code === "bilingual" ? undefined : code,
        }))}
      />
      <p className="stb__hint" id="st-lang-receipt-hint">
        {t("admin.receiptLanguageHint", "Used for printed bills and payment receipts.")}
      </p>
    </div>
  );
}

const METHODS = [
  { id: "cash_at_table", icon: Banknote, key: "payment.cashAtTable", fallback: "Cash at the table" },
  { id: "card_at_table", icon: CreditCard, key: "payment.cardAtTable", fallback: "Card / Visa at the table" },
];

export function PaymentControls({ draft, onMethod, children = null }) {
  const { t } = useLanguage();
  const flags = draft.paymentMethodsEnabled || {};
  const none = getSelectablePaymentMethods(draft).length === 0;

  return (
    <div className="ste__block" role="group" aria-labelledby="st-pay-title">
      <h3 className="ste__title" id="st-pay-title">{t("admin.paymentsReceipts", "Payments & Receipts")}</h3>
      <ul className="ste__pay" aria-label={t("admin.paymentMethodsSection", "Payment Methods")}>
        {METHODS.map(({ id, icon: Icon, key, fallback }) => {
          const on = flags[id] !== false;
          const label = t(key, fallback);
          return (
            <li key={id} className={`ste__pay-row ${on ? "is-on" : ""}`.trim()}>
              <span className="ste__pay-icon" aria-hidden="true"><Icon size={16} strokeWidth={2} /></span>
              <span className="ste__pay-name">{label}</span>
              <SettingsSwitch
                id={`st-pay-${id}`}
                checked={on}
                label={label}
                onText={t("admin.switchOn", "On")}
                offText={t("admin.switchOff", "Off")}
                onChange={(next) => onMethod(id, next)}
              />
            </li>
          );
        })}
        <li className="ste__pay-row ste__pay-row--soon">
          <span className="ste__pay-icon" aria-hidden="true"><Smartphone size={16} strokeWidth={2} /></span>
          <span className="ste__pay-name">{t("payment.onlinePayment", "Online payment")}</span>
          <span className="ste__soon">
            <Lock size={12} strokeWidth={2.4} aria-hidden="true" />
            {t("common.comingSoon", "Coming soon")}
          </span>
        </li>
      </ul>
      {none && (
        <p className="st-hint--warn ste__warn" role="status">
          <TriangleAlert size={14} strokeWidth={2.2} aria-hidden="true" />
          <span>{t("admin.paymentNoneWarning", "With both methods off, guests can't complete checkout.")}</span>
        </p>
      )}
      {children}
    </div>
  );
}
