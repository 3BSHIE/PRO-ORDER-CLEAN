import { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  Plus,
  Pencil,
  Trash2,
  ChevronLeft,
  ChevronRight,
  GripVertical,
  ConciergeBell,
  MessageSquareText,
  Wifi,
  UtensilsCrossed,
  Layers,
  Sparkles,
  MessageCircle,
  HandHelping,
  Lock,
  Check,
} from "lucide-react";
import Card from "../../components/ui/Card.jsx";
import Button from "../../components/ui/Button.jsx";
import Input from "../../components/ui/Input.jsx";
import Modal from "../../components/ui/Modal.jsx";
import LocalizedField, { findLocalizedInput } from "../../components/ui/LocalizedField.jsx";
import { useLanguage } from "../../i18n/useLanguage.js";
import { SettingsSwitch } from "./settings/SettingsControls.jsx";
import {
  SERVICE_TYPE,
  NAME_MAX,
  ANSWER_MAX,
  WIFI_FIELD_MAX,
  otherService,
  serviceName,
  isInstantConfigured,
  validateAssistanceService,
  assistanceStorageState,
  saveAssistanceServiceChecked,
  setAssistanceEnabledChecked,
  deleteAssistanceServiceChecked,
  reorderAssistanceServiceChecked,
} from "../../lib/assistanceData.js";

/**
 * AssistanceServicesCard — Phase 123.0, redesigned in Phase 130.3. The Admin
 * side of "Need Help?".
 *
 * ── ONE LIST, TWO KINDS ───────────────────────────────────────────────────
 * Instant Answers and Staff Requests share one ordered list, because that
 * order IS the order the guest sees. Phase 130.3 lays it out as a grid of
 * compact cards — row-major in reading direction, DOM order = saved order,
 * so a reflow from three columns to one never changes what is saved.
 *
 * ── WHY THIS CARD SAVES IMMEDIATELY ───────────────────────────────────────
 * Every other card on this screen feeds the page's draft and commits through
 * one Save. This one is CRUD — add, edit, delete, show/hide, reorder — and
 * each deliberate action commits on its own, outside that draft: Save and
 * Discard never touch it and it never marks the page dirty. Since 130.3 each
 * action goes through a checked write (assistanceData: read, change by id,
 * write once, read back), and "saved" is announced only when that is true.
 *
 * ── REORDER ───────────────────────────────────────────────────────────────
 * Drag a card by its handle (mouse, pen or touch; a tap never moves it and
 * the page scrolls normally everywhere else), or use the handle's arrow
 * keys, or the Move earlier / Move later buttons. Whatever the input, one
 * finished move is ONE write, made against the order the move started
 * from — if another tab changed the list meanwhile the move is refused and
 * the list refreshed. Escape or a cancelled pointer restores the order and
 * writes nothing.
 *
 * ── THE PERMANENT CARD ────────────────────────────────────────────────────
 * "Other Request" is always the last card and has no controls: a guest must
 * always have a way to ask for something nobody thought of. It is not
 * stored, so nothing here can move, hide, copy or delete it.
 *
 * Props:
 *   restaurantSlug — which restaurant's services to manage
 *   services       — the live list from useAssistanceServices
 *   onToast        — (message) => void
 *   onRefresh      — re-read the live list (after a refused or stale write)
 *   bounds         — the visible band between the sticky header and save bar
 */

/* The icon follows the service's stable id and its CURRENT type, never its
   (merchant-editable) name. A default converted to the other type falls
   back to that type's generic icon rather than promising what it no longer
   does. */
const DEFAULT_REQUEST_ICONS = {
  svc_cutlery: UtensilsCrossed,
  svc_napkins: Layers,
  svc_clean_table: Sparkles,
  svc_speak_staff: MessageCircle,
};
function serviceIcon(service) {
  if (service.kind === "wifi") return Wifi;
  if (service.type === SERVICE_TYPE.INSTANT) return MessageSquareText;
  return DEFAULT_REQUEST_ICONS[service.id] || ConciergeBell;
}

const FAILURE_COPY = {
  stale: ["assist.errorStale", "The services changed in another tab. The list has been refreshed — please try again."],
  missing: ["assist.errorMissing", "That service no longer exists. The list has been refreshed."],
  corrupt: ["assist.errorCorrupt", "Saved services couldn't be read, so changes are paused to avoid overwriting them."],
  unavailable: ["assist.errorUnavailable", "This browser isn't allowing changes to be saved right now."],
  write_failed: ["assist.errorWrite", "That change couldn't be saved. Nothing was changed — please try again."],
  not_kept: ["assist.errorWrite", "That change couldn't be saved. Nothing was changed — please try again."],
};

export default function AssistanceServicesCard({ restaurantSlug, services, onToast, onRefresh, bounds }) {
  const { t, language } = useLanguage();

  /* `draft === null` means the dialog is closed; an id of null means Add. */
  const [draft, setDraft] = useState(null);
  const [errors, setErrors] = useState({});
  const [dialogError, setDialogError] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  const [failure, setFailure] = useState(null);
  const [announce, setAnnounce] = useState("");
  const [drag, setDrag] = useState(null);
  const [focusAfter, setFocusAfter] = useState(null);
  const gridRef = useRef(null);
  const pending = useRef(null);
  const dragRef = useRef(null);
  const detach = useRef(null);
  /* The drag lives in a ref as well as in state, updated at once, so two
     pointer events inside one frame never act on a stale copy. */
  const updateDrag = (next) => { dragRef.current = next; setDrag(next); };

  const other = otherService();
  const storage = assistanceStorageState(restaurantSlug);
  const nameOf = (s) => serviceName(s, language);
  const rtl = () => (gridRef.current ? getComputedStyle(gridRef.current).direction === "rtl" : false);

  function report(result, { refresh = false } = {}) {
    if (result.ok) { setFailure(null); return true; }
    const copy = FAILURE_COPY[result.reason] || FAILURE_COPY.write_failed;
    setFailure(t(copy[0], copy[1]));
    if (refresh || ["stale", "missing"].includes(result.reason)) onRefresh?.();
    return false;
  }

  /* ── Add / Edit ─────────────────────────────────────────────────────── */
  function openAdd() {
    setErrors({});
    setDialogError(null);
    setDraft({ id: null, type: SERVICE_TYPE.REQUEST, enabled: true, name: {}, answer: {} });
  }

  function openEdit(service) {
    setErrors({});
    setDialogError(null);
    setDraft({
      id: service.id,
      kind: service.kind,
      type: service.type,
      enabled: service.enabled,
      name: service.name || {},
      answer: service.answer || {},
      wifiNetwork: service.wifiNetwork || "",
      wifiPassword: service.wifiPassword || "",
    });
  }

  function save() {
    const valid = validateAssistanceService(draft);
    if (!valid.ok) {
      setErrors(valid.errors);
      /* Land on the first field that is wrong, inside the dialog's own
         scrolling body. */
      setTimeout(() => {
        const el = findLocalizedInput(valid.errors.name ? "asv-name" : "asv-answer");
        el?.focus();
        el?.scrollIntoView?.({ block: "nearest" });
      }, 0);
      return;
    }
    const result = saveAssistanceServiceChecked(restaurantSlug, draft);
    if (!result.ok) {
      /* The dialog stays open with everything typed, and says why. */
      const copy = FAILURE_COPY[result.reason] || FAILURE_COPY.write_failed;
      setDialogError(t(copy[0], copy[1]));
      if (["stale", "missing"].includes(result.reason)) onRefresh?.();
      return;
    }
    setFailure(null);
    setDraft(null);
    setErrors({});
    onToast?.(t("assist.savedToast", "Assistance updated"));
  }

  function remove(service) {
    const result = deleteAssistanceServiceChecked(restaurantSlug, service.id);
    setConfirmDelete(null);
    if (report(result)) onToast?.(t("assist.deletedToast", "Service deleted"));
  }

  function toggle(service, on) {
    const result = setAssistanceEnabledChecked(restaurantSlug, service.id, on);
    if (report(result) && !result.noop) {
      setAnnounce(
        (on ? t("assist.nowShown", "{name} is now shown to guests.") : t("assist.nowHidden", "{name} is now hidden from guests."))
          .replace("{name}", nameOf(service))
      );
    }
  }

  /* ── Reorder ────────────────────────────────────────────────────────── */
  function move(service, toIndex, focusTarget) {
    const ids = services.map((s) => s.id);
    if (toIndex < 0 || toIndex >= ids.length) return;
    const result = reorderAssistanceServiceChecked(restaurantSlug, service.id, toIndex, ids);
    if (!report(result) || result.noop) return;
    setFocusAfter({ id: service.id, target: focusTarget });
    setAnnounce(
      t("assist.movedTo", "{name} moved to position {n} of {total}.")
        .replace("{name}", nameOf(service))
        .replace("{n}", String(toIndex + 1))
        .replace("{total}", String(ids.length))
    );
  }

  /* After a move React has re-ordered the cards; put focus back on the same
     control of the moved card (or its handle, if that control is now off). */
  useLayoutEffect(() => {
    if (!focusAfter || !gridRef.current) return;
    const card = gridRef.current.querySelector(`[data-asv-id="${CSS.escape(focusAfter.id)}"]`);
    if (!card) return;
    let el = card.querySelector(`[data-focus="${focusAfter.target}"]`);
    if (!el || el.disabled) el = card.querySelector('[data-focus="handle"]');
    el?.focus({ preventScroll: true });
    setFocusAfter(null);
  }, [services, focusAfter]);

  function onHandleKey(e, service, index) {
    const back = rtl() ? "ArrowRight" : "ArrowLeft";
    const fwd = rtl() ? "ArrowLeft" : "ArrowRight";
    let to = null;
    if (e.key === "ArrowUp" || e.key === back) to = index - 1;
    else if (e.key === "ArrowDown" || e.key === fwd) to = index + 1;
    else if (e.key === "Home") to = 0;
    else if (e.key === "End") to = services.length - 1;
    if (to === null) return;
    e.preventDefault();
    if (to !== index) move(service, to, "handle");
  }

  /* Pointer drag on the handle. Nothing moves until the pointer has
     travelled a few pixels, so a tap is just a tap. The follow-up events are
     heard on the window rather than through element capture, because React
     re-orders the cards while the drag runs and a moved element can lose
     its capture mid-gesture. */
  function onHandleDown(e, service) {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    if (storage === "corrupt" || pending.current) return;
    pending.current = { id: service.id, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    const onMove = (ev) => onHandleMove(ev);
    const onUp = (ev) => { if (ev.pointerId === pending.current?.pointerId) endDrag(true); };
    const onCancel = (ev) => { if (ev.pointerId === pending.current?.pointerId) endDrag(false); };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onCancel);
    detach.current = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onCancel);
    };
  }
  useEffect(() => () => detach.current?.(), []);

  function targetIndex(x, y, order) {
    /* Other is never a drop target: over it (or past it) means "last". */
    const lockedCard = gridRef.current.querySelector(".asv-card--locked");
    const lr = lockedCard?.getBoundingClientRect();
    if (lr && ((x >= lr.left && x <= lr.right && y >= lr.top && y <= lr.bottom) || y > lr.bottom)) {
      return order.length - 1;
    }
    const cards = [...gridRef.current.querySelectorAll("[data-asv-id]")];
    let best = null;
    for (const card of cards) {
      const r = card.getBoundingClientRect();
      const inside = x >= r.left && x <= r.right && y >= r.top && y <= r.bottom;
      const d = inside ? -1 : Math.hypot(x - (r.left + r.right) / 2, y - (r.top + r.bottom) / 2);
      if (!best || d < best.d) best = { d, id: card.dataset.asvId };
    }
    return best ? order.indexOf(best.id) : -1;
  }

  function onHandleMove(e) {
    const p = pending.current;
    if (!p || p.pointerId !== e.pointerId) return;
    const cur = dragRef.current;
    if (!cur) {
      if (Math.hypot(e.clientX - p.x, e.clientY - p.y) < 6) return;
      const ids = services.map((s) => s.id);
      const service = services.find((s) => s.id === p.id);
      if (!service) return;
      updateDrag({ id: p.id, startIds: ids, order: ids, x: e.clientX, y: e.clientY, name: nameOf(service), service });
      return;
    }
    const to = targetIndex(e.clientX, e.clientY, cur.order);
    let order = cur.order;
    const from = order.indexOf(cur.id);
    if (to !== -1 && to !== from) {
      order = [...order];
      order.splice(from, 1);
      order.splice(to, 0, cur.id);
    }
    updateDrag({ ...cur, order, x: e.clientX, y: e.clientY });
  }

  function endDrag(commit) {
    const cur = dragRef.current;
    pending.current = null;
    detach.current?.();
    detach.current = null;
    if (cur) updateDrag(null);
    if (!cur || !commit) return;
    const to = cur.order.indexOf(cur.id);
    if (to === cur.startIds.indexOf(cur.id)) return;
    const result = reorderAssistanceServiceChecked(restaurantSlug, cur.id, to, cur.startIds);
    if (!report(result) || result.noop) return;
    setFocusAfter({ id: cur.id, target: "handle" });
    setAnnounce(
      t("assist.movedTo", "{name} moved to position {n} of {total}.")
        .replace("{name}", cur.name)
        .replace("{n}", String(to + 1))
        .replace("{total}", String(cur.startIds.length))
    );
  }

  /* While dragging: Escape cancels, and the page scrolls when the pointer
     nears the top or bottom of the visible band. */
  useEffect(() => {
    if (!drag) return undefined;
    const onKey = (e) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      endDrag(false);
    };
    let frame = 0;
    const tick = () => {
      const cur = dragRef.current;
      if (!cur) return;
      const band = (bounds && bounds()) || { top: 0, bottom: window.innerHeight };
      const edge = 56;
      if (cur.y < band.top + edge) window.scrollBy(0, -Math.ceil((band.top + edge - cur.y) / 4));
      else if (cur.y > band.bottom - edge) window.scrollBy(0, Math.ceil((cur.y - (band.bottom - edge)) / 4));
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    window.addEventListener("keydown", onKey, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [!!drag]); // eslint-disable-line react-hooks/exhaustive-deps

  /* A list that changes under a drag (another tab) ends it without a write. */
  useEffect(() => {
    const cur = dragRef.current;
    if (cur && services.map((s) => s.id).join("|") !== cur.startIds.join("|")) endDrag(false);
  }, [services]); // eslint-disable-line react-hooks/exhaustive-deps

  const byId = Object.fromEntries(services.map((s) => [s.id, s]));
  const shown = drag ? drag.order.map((id) => byId[id]).filter(Boolean) : services;
  const isWifi = draft?.kind === "wifi";
  const isInstant = draft?.type === SERVICE_TYPE.INSTANT;
  const locked = storage === "corrupt";
  const GhostIcon = drag ? serviceIcon(drag.service) : null;

  return (
    <Card className="ad-settings__section asv">
      <div className="asv-head">
        <p className="ad-settings__hint asv-head__hint">
          {t("assist.adminHintShort", "Changes save immediately. Drag or use the arrows to set the order guests see.")}
        </p>
        <Button icon={Plus} onClick={openAdd} disabled={locked}>
          {t("assist.addService", "Add Service")}
        </Button>
      </div>

      {locked && (
        <p className="asv-alert" role="alert">{t(FAILURE_COPY.corrupt[0], FAILURE_COPY.corrupt[1])}</p>
      )}
      {failure && !locked && <p className="asv-alert" role="alert">{failure}</p>}
      <p className="sr-only" aria-live="polite">{announce}</p>

      {services.length === 0 && !locked && (
        <p className="asv-empty">
          {t("assist.emptyList", "No assistance services yet. Guests can still send an Other Request.")}
        </p>
      )}

      <ol ref={gridRef} className={`asv-grid ${drag ? "is-dragging" : ""}`}>
        {shown.map((service, index) => {
          const instant = service.type === SERVICE_TYPE.INSTANT;
          const needsSetup = instant && !isInstantConfigured(service);
          const Icon = serviceIcon(service);
          const name = nameOf(service);
          const dragged = drag?.id === service.id;
          return (
            <li
              key={service.id}
              data-asv-id={service.id}
              className={`asv-card ${service.enabled ? "" : "asv-card--off"} ${dragged ? "asv-card--placeholder" : ""}`}
            >
              <div className="asv-card__top">
                <button
                  type="button"
                  className="asv-handle"
                  data-focus="handle"
                  aria-label={t("assist.reorderHandle", "Reorder {name}. Use arrow keys to move it.").replace("{name}", name)}
                  title={t("assist.dragToReorder", "Drag to reorder")}
                  disabled={locked}
                  onPointerDown={(e) => onHandleDown(e, service)}
                  onKeyDown={(e) => onHandleKey(e, service, index)}
                >
                  <GripVertical size={17} strokeWidth={2.2} aria-hidden="true" />
                </button>
                <span className={`asv-card__icon asv-card__icon--${instant ? "instant" : "request"}`} aria-hidden="true">
                  <Icon size={18} strokeWidth={2} />
                </span>
                <div className="asv-card__text">
                  <span className="asv-card__name" title={name}>{name}</span>
                  <span className="asv-card__meta">
                    {instant ? t("assist.typeInstant", "Instant Answer") : t("assist.typeRequest", "Staff Request")}
                    {needsSetup && (
                      <em className="asv-flag asv-flag--warn">{t("assist.needsSetupBadge", "Needs setup")}</em>
                    )}
                  </span>
                </div>
              </div>
              <div className="asv-card__bar">
                <SettingsSwitch
                  id={`asv-on-${service.id}`}
                  checked={service.enabled}
                  onChange={(on) => toggle(service, on)}
                  label={`${t("assist.enabledLabel", "Available to guests")} — ${name}`}
                  onText={t("admin.zaatarShown", "Shown")}
                  offText={t("assist.disabledBadge", "Hidden")}
                  disabled={locked}
                />
                <div className="asv-card__acts">
                  <button
                    type="button"
                    className="asv-iconbtn asv-iconbtn--step"
                    data-focus="earlier"
                    onClick={() => move(service, index - 1, "earlier")}
                    disabled={locked || index === 0}
                    aria-label={`${t("assist.moveEarlier", "Move earlier")} — ${name}`}
                    title={t("assist.moveEarlier", "Move earlier")}
                  >
                    <ChevronLeft size={16} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="asv-iconbtn asv-iconbtn--step"
                    data-focus="later"
                    onClick={() => move(service, index + 1, "later")}
                    disabled={locked || index === shown.length - 1}
                    aria-label={`${t("assist.moveLater", "Move later")} — ${name}`}
                    title={t("assist.moveLater", "Move later")}
                  >
                    <ChevronRight size={16} strokeWidth={2.2} aria-hidden="true" />
                  </button>
                  <span className="asv-card__sep" aria-hidden="true" />
                  <button
                    type="button"
                    className="asv-iconbtn"
                    data-focus="edit"
                    onClick={() => openEdit(service)}
                    disabled={locked}
                    aria-label={`${t("assist.editService", "Edit Service")} — ${name}`}
                    title={t("assist.editService", "Edit Service")}
                  >
                    <Pencil size={15} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="asv-iconbtn asv-iconbtn--danger"
                    data-focus="delete"
                    onClick={() => setConfirmDelete(service)}
                    disabled={locked}
                    aria-label={`${t("assist.deleteConfirm", "Delete service")} — ${name}`}
                    title={t("assist.deleteConfirm", "Delete service")}
                  >
                    <Trash2 size={15} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </li>
          );
        })}

        {/* The permanent card: always last, never a drop target, no controls. */}
        <li className="asv-card asv-card--locked">
          <div className="asv-card__top">
            <span className="asv-card__lock" aria-hidden="true"><Lock size={15} strokeWidth={2.2} /></span>
            <span className="asv-card__icon asv-card__icon--request" aria-hidden="true">
              <HandHelping size={18} strokeWidth={2} />
            </span>
            <div className="asv-card__text">
              <span className="asv-card__name">{nameOf(other)}</span>
              <span className="asv-card__meta">
                {t("assist.typeRequest", "Staff Request")}
                <em className="asv-flag asv-flag--on">{t("assist.permanentBadge", "Always on")}</em>
              </span>
            </div>
          </div>
          <p className="asv-card__why">
            {t("assist.permanentHint", "Always offered to guests, always last. It cannot be renamed, disabled or removed.")}
          </p>
        </li>
      </ol>

      {drag && (
        <div className="asv-ghost" aria-hidden="true" style={{ left: drag.x, top: drag.y }}>
          <GripVertical size={15} strokeWidth={2.2} />
          {GhostIcon && <GhostIcon size={16} strokeWidth={2} />}
          <span>{drag.name}</span>
        </div>
      )}

      {/* ── Add / Edit ──────────────────────────────────────────────────── */}
      <Modal
        open={draft !== null}
        onClose={() => setDraft(null)}
        className="modal--asv"
        title={draft?.id ? t("assist.editService", "Edit Service") : t("assist.newService", "New Service")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDraft(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button onClick={save}>{t("common.save", "Save")}</Button>
          </>
        }
      >
        {draft && (
          <div className="asv-form">
            <LocalizedField
              id="asv-name"
              label={t("assist.serviceName", "Service name")}
              value={draft.name}
              onChange={(name) => setDraft({ ...draft, name })}
              error={errors.name ? t("assist.nameRequired", "Add a name in at least one language.") : null}
              required
              stablePair
              maxLength={NAME_MAX}
            />

            {/* The Wi-Fi default is a fixed kind: it answers from two named
                fields, so its response type is not a choice. */}
            {!isWifi && (
              <fieldset className="field mm-field ap-fieldset asv-typeset">
                <legend className="field__label">{t("assist.responseType", "Response type")}</legend>
                <div className="asv-types">
                  <TypeOption
                    id="asv-type-request"
                    checked={!isInstant}
                    onSelect={() => setDraft({ ...draft, type: SERVICE_TYPE.REQUEST })}
                    icon={ConciergeBell}
                    label={t("assist.typeRequest", "Staff Request")}
                    hint={t("assist.typeRequestHint", "The guest selects it and your team gets one request.")}
                  />
                  <TypeOption
                    id="asv-type-instant"
                    checked={isInstant}
                    onSelect={() => setDraft({ ...draft, type: SERVICE_TYPE.INSTANT })}
                    icon={MessageSquareText}
                    label={t("assist.typeInstant", "Instant Answer")}
                    hint={t("assist.typeInstantHint", "The guest reads it on the spot. Never reaches your team.")}
                  />
                </div>
              </fieldset>
            )}

            {/* Switching type keeps whatever was typed in the answer, so
                flipping back and forth loses nothing; only an Instant Answer
                saves it. */}
            {isInstant && !isWifi && (
              <LocalizedField
                id="asv-answer"
                label={t("assist.answer", "Answer")}
                value={draft.answer}
                onChange={(answer) => setDraft({ ...draft, answer })}
                error={errors.answer ? t("assist.answerRequired", "Add the answer in at least one language.") : null}
                required
                multiline
                autoGrow
                stablePair
                rows={3}
                maxLength={ANSWER_MAX}
              />
            )}

            {isWifi && (
              <div className="asv-wifi">
                <h4 className="asv-subtitle">{t("assist.wifiDetails", "Wi-Fi details")}</h4>
                <div className="asv-wifi__grid">
                  <Input
                    id="asv-wifi-network"
                    label={t("assist.networkName", "Network name")}
                    value={draft.wifiNetwork}
                    maxLength={WIFI_FIELD_MAX}
                    autoComplete="off"
                    spellCheck={false}
                    dir="auto"
                    onChange={(e) => setDraft({ ...draft, wifiNetwork: e.target.value })}
                  />
                  {/* A visible field on purpose: this is the guest-network
                      credential handed to every guest who asks, and the
                      person typing it needs to see that it is right. */}
                  <Input
                    id="asv-wifi-password"
                    label={t("assist.password", "Password")}
                    value={draft.wifiPassword}
                    maxLength={WIFI_FIELD_MAX}
                    autoComplete="off"
                    spellCheck={false}
                    dir="auto"
                    onChange={(e) => setDraft({ ...draft, wifiPassword: e.target.value })}
                  />
                </div>
                <p className="field__hint asv-wifi__hint">
                  {t("assist.wifiHint", "Shown to any guest who opens this answer. Use your guest network, not a private one.")}
                  {" "}
                  {t("assist.wifiBothNeeded", "Guests see it once both are filled in.")}
                </p>
              </div>
            )}

            {dialogError && <p className="asv-alert" role="alert">{dialogError}</p>}
          </div>
        )}
      </Modal>

      {/* ── Delete confirmation ─────────────────────────────────────────── */}
      <Modal
        open={confirmDelete !== null}
        onClose={() => setConfirmDelete(null)}
        title={t("assist.deleteTitle", "Delete this service?")}
        footer={
          <>
            <Button variant="ghost" onClick={() => setConfirmDelete(null)}>
              {t("common.cancel", "Cancel")}
            </Button>
            <Button variant="danger" onClick={() => remove(confirmDelete)}>
              {t("assist.deleteConfirm", "Delete service")}
            </Button>
          </>
        }
      >
        {/* Says what happens to history: a request already sent keeps the
            words it was sent with. */}
        <p className="asv-confirm">
          {t(
            "assist.deleteBody",
            "Guests will no longer see “{name}”. Requests already sent keep their original wording."
          ).replace("{name}", serviceName(confirmDelete, language))}
        </p>
      </Modal>
    </Card>
  );
}

/**
 * One response-type choice: a real radio, the whole card its label, with its
 * consequence written out. The accessible name is set explicitly (the
 * computed one from the two spans used to come out as "on").
 */
function TypeOption({ id, checked, onSelect, icon: Icon, label, hint }) {
  return (
    <div className="asv-type">
      <input
        type="radio"
        id={id}
        name="asv-type"
        className="ap-choice__input"
        checked={checked}
        onChange={onSelect}
        aria-label={`${label} — ${hint}`}
      />
      <label className="asv-type__label" htmlFor={id}>
        <span className="asv-type__icon" aria-hidden="true"><Icon size={18} strokeWidth={2} /></span>
        <span className="asv-type__name">{label}</span>
        <span className="asv-type__check" aria-hidden="true"><Check size={14} strokeWidth={2.6} /></span>
        <span className="asv-type__hint">{hint}</span>
      </label>
    </div>
  );
}
