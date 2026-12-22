import Button from "../../../components/ui/Button.jsx";
import Modal  from "../../../components/ui/Modal.jsx";
import { useDialogFocus } from "../categories/dialogFocus.js";
import { useLanguage } from "../../../i18n/useLanguage.js";

/* Phase 129.3 — moved out of AdminTablesScreen unchanged, so the table and
   reservation dialogs share one layered confirmation and one discard
   prompt (Escape closes only the top layer; focus returns to the opener). */

/* ── Confirmations (layered, so Escape closes only the top one) ────────── */
export function ConfirmDialog({ title, cancelLabel, confirmLabel, confirmVariant, onCancel, onConfirm, fallbackFocus, children }) {
  useDialogFocus(true, { fallback: fallbackFocus });
  return (
    <Modal
      open
      layered
      onClose={onCancel}
      title={title}
      footer={
        <>
          <Button variant={confirmVariant === "danger" ? "ghost" : "outline"} onClick={onCancel} data-autofocus>{cancelLabel}</Button>
          <Button variant={confirmVariant} onClick={onConfirm}>{confirmLabel}</Button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

export function DiscardDialog({ onKeep, onDiscard }) {
  const { t } = useLanguage();
  useDialogFocus(true);
  return (
    <Modal
      open
      layered
      onClose={onKeep}
      title={t("admin.discardChangesTitle", "Discard changes?")}
      footer={
        <>
          <Button variant="ghost" onClick={onKeep} data-autofocus>{t("admin.keepEditing", "Keep Editing")}</Button>
          <Button variant="danger" onClick={onDiscard}>{t("admin.discardChanges", "Discard Changes")}</Button>
        </>
      }
    >
      <p className="ad-cancel-modal__msg">
        {t("admin.discardChangesMsg", "You have unsaved changes. If you leave now, your changes will be lost.")}
      </p>
    </Modal>
  );
}
