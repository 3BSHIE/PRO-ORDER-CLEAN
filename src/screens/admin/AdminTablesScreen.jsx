import { useState, useEffect, useMemo, useRef, useId, useCallback } from "react";
import { Pencil, Trash2, Plus, QrCode, Copy, Check, ExternalLink, RefreshCw, Search, Printer, GripVertical, AlertTriangle, CalendarPlus, CalendarDays, RotateCcw } from "lucide-react";
import Button  from "../../components/ui/Button.jsx";
import Input   from "../../components/ui/Input.jsx";
import Modal   from "../../components/ui/Modal.jsx";
import Toast   from "../../components/ui/Toast.jsx";
import MenuSearchField from "../../components/menu/MenuSearchField.jsx";
import AdminLayout from "./AdminLayout.jsx";
import { QRCodeSVG } from "qrcode.react";
import TableQrPrintCard from "./TableQrPrintCard.jsx";
import { useTableData } from "../../lib/useTableData.js";
import { useSettingsData } from "../../lib/useSettingsData.js";
import {
  createTable,
  updateTable,
  deleteTable,
  regenerateQrToken,
  reorderTables,
  suggestNextTableNumber,
} from "../../lib/tableData.js";
import { restaurantDisplayName } from "../../lib/restaurantName.js";
import { registerNavigationGuard } from "../../lib/navigationGuard.js";
import { useDialogFocus } from "./categories/dialogFocus.js";
import { useGridDrag } from "./categories/useGridDrag.js";
import { useLanguage } from "../../i18n/useLanguage.js";
import { formatDateTime } from "../../i18n/dateFormat.js";
import { formatTableCount, formatCounted } from "../../i18n/counts.js";
import { can, PERMISSIONS } from "../../lib/permissions.js";
import { prepareStandForPrint } from "../../lib/standPrintReadiness.js";
import { ConfirmDialog, DiscardDialog } from "./tables/TableDialogs.jsx";
import ReservationEditor from "./tables/ReservationEditor.jsx";
import {
  DateControl, BookingFilterPick, CardBookings, DayBookingsDialog, ReservationDetailModal, DeleteBlockedDialog,
} from "./tables/ReservationParts.jsx";
import { useReservationData, useNow } from "../../lib/useReservationData.js";
import { createReservation, updateReservation, statusRequest, applyStatusRequest, RESERVATION_STATUS } from "../../lib/reservationData.js";
import { liveReservationsForTable, snapshotsOf } from "../../lib/reservationStore.js";
import {
  DEFAULT_RESERVATION_FILTER, reservationsByTable, reservationMatchesFilter, tableMatchesReservationFilter,
  uniqueReservationCount, removedTableGroups, isMeaningful, compareReservations,
  guestMatchesFor, showReservationControls,
} from "../../lib/reservationFilters.js";
import { restaurantTimeZone, todayKey, dayBounds, addDays, formatDayKey } from "../../lib/reservationTime.js";

/* The technical rows pad the hour ("04:23", not "4:23"). */
const TECH_STAMP = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" };

/* ═══════════════════════════════════════════════════════════════════════════
   AdminTablesScreen — Phase 22, redesigned in Phase 129.

   Table CRUD for Admin, one QR credential per table, and a separate,
   explicitly confirmed Regenerate QR action (it invalidates a printed stand
   for new guests).

   Phase 129:
     • QR is the only access method. NFC (Phase 93.2) is retired: no links,
       no regeneration, no labels — see src/lib/tableData.js for how old NFC
       links are now refused on every entry path.
     • Wide Admin shell, the shared Menu search field, a compact All / Active
       / Inactive switch, and cards in a responsive grid (3–4 across on wide
       content, 2 on medium, 1 on a phone — container queries, so the sidebar
       is accounted for).
     • One Active/Inactive control per card replaces the badge + Deactivate
       pair; deactivating still asks first, activating does not.
     • Tables are reordered by dragging a handle (useGridDrag — pointer,
       touch and keyboard), never by typing a Sort Order. Reordering is
       paused while a search or filter hides part of the list, because a
       partial list cannot express a complete order.
     • Table Access is two regions: the real QR, and the table's identity,
       link and actions. Print Table Stand leads; Regenerate is set apart.

   Phase 129.3 — staff reservations live on this same page: a Reserve
   Table action, one toolbar (search, QR access, day, bookings), bookings
   on each card for the chosen day, and dialogs to create, correct and
   close a booking. Reservations never change QR access, orders or bills.

   Access — the same three layers as before (nav filtering in AdminLayout,
   the route guard in App.jsx, the check below), now any-of two
   capabilities: Admin manages tables and reservations; Cashier manages
   reservations and sees QR access read-only, without credentials.

   All writes go through src/lib/tableData.js. Each returns a result; this
   screen reports exactly that result and never announces a refused or
   failed write as saved.
   ═══════════════════════════════════════════════════════════════════════ */

function customerUrl(restaurantSlug, qrToken) {
  const origin = typeof window !== "undefined" && window.location ? window.location.origin : "";
  return `${origin}/r/${restaurantSlug}/table/${qrToken}`;
}

/**
 * Phase 58 — search normalisation: trim, collapse whitespace, lowercase.
 * Applied to both sides. Arabic text passes through unchanged apart from
 * whitespace, so Arabic and mixed names match as typed.
 */
function normalizeSearchText(value) {
  return String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Phase 58 — does one table match the query? Name substring or number
 * substring. Never the QR token: making the credential searchable would turn
 * a convenience field into a way to confirm a guessed token.
 */
export function tableMatchesQuery(table, normalizedQuery) {
  if (!normalizedQuery) return true;
  if (normalizeSearchText(table?.displayName).includes(normalizedQuery)) return true;
  return String(table?.tableNumber ?? "").includes(normalizedQuery);
}

/** Phase 58 — Active/Inactive filter; a legacy row without the flag counts as active. */
export function tableMatchesStatus(table, statusFilter) {
  if (statusFilter === "active") return table?.isActive !== false;
  if (statusFilter === "inactive") return table?.isActive === false;
  return true;
}

/**
 * Phase 129 — the name worth showing beside the number, or "" when the
 * stored name is just the default "Table N" for this same number (showing
 * "5 · Table 5" says the number twice). Display only; the stored name is
 * never changed by this, and a "Table 3" stored on table 5 is shown as is.
 */
export function customTableName(table) {
  const name = String(table?.displayName ?? "").trim();
  if (!name) return "";
  const m = /^table\s+(\d+)$/i.exec(name);
  if (m && Number(m[1]) === Number(table?.tableNumber)) return "";
  return name;
}

const FILTERS = ["all", "active", "inactive"];

/**
 * Phase 129.4 — how many columns the card grid shows right now, read from
 * the rendered grid (its container queries decide; nothing is duplicated
 * here). Used only to keep booking rows level within one visual row.
 */
function useGridColumns() {
  const [cols, setCols] = useState(1);
  const ro = useRef(null);
  const ref = useCallback((el) => {
    ro.current?.disconnect();
    ro.current = null;
    if (!el || typeof ResizeObserver !== "function") return;
    const read = () => {
      const n = getComputedStyle(el).gridTemplateColumns.split(" ").filter(Boolean).length;
      setCols(n > 0 ? n : 1);
    };
    ro.current = new ResizeObserver(read);
    ro.current.observe(el);
    read();
  }, []);
  return [cols, ref];
}

export default function AdminTablesScreen({ restaurant, session, onSignOut, onNavigate }) {
  const { tables, readState, refresh } = useTableData(restaurant.slug);
  const { settings } = useSettingsData(restaurant.slug);
  const { state: rsvState, reservations } = useReservationData(restaurant.slug);
  const now = useNow(30000);
  const { t, language } = useLanguage();
  const rtl = language === "ar";

  /* Phase 129.3 — two capabilities on one page. Admin holds both; Cashier
     holds reservations only and sees QR access read-only. */
  const canManage = can(session, PERMISSIONS.TABLES_ACCESS_MANAGE);
  const canReserve = can(session, PERMISSIONS.TABLE_RESERVATIONS_MANAGE);

  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [bookingFilter, setBookingFilter] = useState(DEFAULT_RESERVATION_FILTER);
  const [pickedDay, setPickedDay] = useState(null); // null = today, and stays today across midnight
  const [editingTable, setEditingTable] = useState(null); // table, or {} for a new one
  const [accessId, setAccessId] = useState(null);
  const [pendingRegenerate, setPendingRegenerate] = useState(null);
  const [pendingDeactivate, setPendingDeactivate] = useState(null);
  const [pendingDelete, setPendingDelete] = useState(null);
  const [deleteBlocked, setDeleteBlocked] = useState(null); // { table, unavailable, bookings }
  const [rsvEditor, setRsvEditor] = useState(null); // { id: null, tableId?, day? } new · { id, returnKey? } edit
  const [rsvDetailId, setRsvDetailId] = useState(null);
  const [rsvMore, setRsvMore] = useState(null); // { tableId, label, removed }
  const [rsvConfirm, setRsvConfirm] = useState(null); // { id, next, expectedRevision } — bound when asked (129.4)
  const [toast, setToast] = useState({ visible: false, message: "" });
  const [announcement, setAnnouncement] = useState("");
  const [filterNote, setFilterNote] = useState("");

  const writable = readState === "ok";
  const rsvOk = rsvState === "ok";
  const timeZone = restaurantTimeZone(settings);
  const today = todayKey(timeZone, now);
  const dayKey = pickedDay ?? today;
  const isToday = dayKey === today;
  /* Unreadable reservations never narrow anything: a table must not look
     "unbooked" because its bookings could not be read. */
  const effBookingFilter = rsvOk ? bookingFilter : "all";
  const filterCtx = useMemo(() => ({ now, isToday }), [now, isToday]);

  /* Bookings for the chosen day, by table. Cancelled and no-show records
     stay off the cards unless their own filter asks for them. */
  const byTable = useMemo(() => {
    if (!rsvOk) return new Map();
    return reservationsByTable(reservations, dayBounds(timeZone, dayKey));
  }, [rsvOk, reservations, timeZone, dayKey]);
  const shownFor = (list) => (list || []).filter((r) => isMeaningful(r)
    || ((effBookingFilter === "cancelled" || effBookingFilter === "noShow") && reservationMatchesFilter(r, effBookingFilter, filterCtx)));

  /* Phase 129.4 — the page search also finds a guest booked on the chosen
     day. Only bookings the card would show under the booking filter count,
     so a match never comes from another day, a hidden status or another
     restaurant (byTable holds this restaurant's chosen day only). A
     multi-table booking matches on each of its tables. */
  const query = normalizeSearchText(searchQuery);
  const guestHits = useMemo(() => {
    const m = new Map();
    if (!rsvOk || !canReserve || !query) return m;
    for (const [id, list] of byTable) {
      const hits = guestMatchesFor(list, query, effBookingFilter, filterCtx);
      if (hits.length) m.set(id, hits);
    }
    return m;
  }, [rsvOk, canReserve, query, byTable, effBookingFilter, filterCtx]);

  const visibleTables = useMemo(() => tables.filter((tb) => tableMatchesStatus(tb, statusFilter)
    && (tableMatchesQuery(tb, query) || guestHits.has(tb.id))
    && tableMatchesReservationFilter(byTable.get(tb.id), effBookingFilter, filterCtx)),
  [tables, query, guestHits, statusFilter, byTable, effBookingFilter, filterCtx]);

  const liveIds = useMemo(() => new Set(tables.map((tb) => tb.id)), [tables]);
  /* Cards in a visual row that holds a custom name keep the name slot, so
     their booking lists start on one line; other rows stay compact. */
  const [gridCols, gridColsRef] = useGridColumns();
  const namedRows = useMemo(() => {
    const out = new Set();
    for (let i = 0; i < visibleTables.length; i += gridCols) {
      const row = visibleTables.slice(i, i + gridCols);
      if (row.some((tb) => customTableName(tb))) row.forEach((tb) => out.add(tb.id));
    }
    return out;
  }, [visibleTables, gridCols]);
  /* Deleted tables that still carry history on this day: a separate,
     read-only group, never part of the live inventory. */
  const removedGroups = useMemo(() => {
    if (!rsvOk || statusFilter !== "all" || effBookingFilter === "free") return [];
    return removedTableGroups(byTable, liveIds).filter((g) => {
      const snap = { displayName: g.snapshot?.displayName, tableNumber: g.snapshot?.tableNumber };
      return (tableMatchesQuery(snap, query) || guestHits.has(g.tableId))
        && tableMatchesReservationFilter(g.reservations, effBookingFilter, filterCtx)
        && g.reservations.some((r) => isMeaningful(r) || reservationMatchesFilter(r, effBookingFilter, filterCtx));
    });
  }, [rsvOk, byTable, liveIds, query, guestHits, statusFilter, effBookingFilter, filterCtx]);

  const searchActive = query !== "";
  const narrowed = searchActive || statusFilter !== "all" || effBookingFilter !== "all";
  const canReorder = canManage && writable && !narrowed && tables.length > 1;
  const notDefault = narrowed || bookingFilter !== "all" || pickedDay !== null;

  /* Labels for any table id: the live table, else the newest snapshot kept
     on a reservation (a deleted table keeps its number in history). */
  const snapshotLabels = useMemo(() => {
    const m = new Map();
    for (const r of rsvOk ? reservations : []) {
      for (const s of snapshotsOf(r)) if (s?.id && !m.has(s.id)) m.set(s.id, s);
    }
    return m;
  }, [rsvOk, reservations]);
  const tableWord = t("admin.tableWord", "Table");
  const labelForTable = (id) => {
    const live = tables.find((tb) => tb.id === id);
    const num = live ? live.tableNumber : snapshotLabels.get(id)?.tableNumber;
    return num != null ? `${tableWord} ${num}` : tableWord;
  };
  const isLiveTable = (id) => liveIds.has(id);
  const numberForTable = (id) => {
    const live = tables.find((tb) => tb.id === id);
    return live ? live.tableNumber : snapshotLabels.get(id)?.tableNumber ?? null;
  };

  /* Phase 129.4 — a confirmation whose record disappeared, or whose store
     can no longer be read, is closed with a reason instead of lingering. */
  useEffect(() => {
    if (!rsvConfirm) return;
    const gone = !rsvOk || !reservations.some((r) => r.id === rsvConfirm.id);
    if (!gone) return;
    setRsvConfirm(null);
    setToast({ visible: true, message: !rsvOk
      ? t("reservations.errStorage", "Saved reservations can't be read right now, so nothing was saved.")
      : t("reservations.errNotFound", "This reservation no longer exists.") });
  }, [rsvConfirm, rsvOk, reservations, t]);

  function notify(message) { setToast({ visible: true, message }); }
  const labelOf = (table) => customTableName(table) || `${tableWord} ${table?.tableNumber ?? ""}`.trim();

  /* ── reordering ─────────────────────────────────────────────────────── */
  const dnd = useGridDrag({
    enabled: canReorder,
    specialEnabled: false,
    ordinaryIds: visibleTables.map((tb) => tb.id),
    specialId: null,
    rtl,
    onDrop: handleDrop,
    onAnnounce: handleAnnounce,
  });

  const dndGridRef = dnd.gridRef;
  const gridElRef = useCallback((el) => { dndGridRef.current = el; gridColsRef(el); }, [dndGridRef, gridColsRef]);

  function handleDrop({ id, source, target }) {
    if (!canManage || source !== "grid" || target?.zone !== "grid") return;
    /* The grid only reorders when nothing is hidden, so the visible list IS
       the complete list; reorderTables still refuses anything partial. */
    const ids = tables.map((tb) => tb.id);
    const from = ids.indexOf(id);
    if (from === -1 || from === target.index) return; // dropped where it started: nothing to write
    const order = [...ids];
    order.splice(from, 1);
    order.splice(target.index, 0, id);
    const r = reorderTables(restaurant.slug, order);
    if (!r.ok) {
      notify(t("admin.tbOrderFailed", "The new order could not be saved. The previous order is unchanged."));
      refresh();
    }
  }

  function handleAnnounce({ type, id, target, total }) {
    const name = labelOf(tables.find((tb) => tb.id === id));
    if (type === "pick") {
      setAnnouncement(t("admin.tbDragPicked", "{name} picked up. Position {pos} of {total}.")
        .replace("{name}", name).replace("{pos}", String(target.index + 1)).replace("{total}", String(total)));
    } else if (type === "move") {
      setAnnouncement(t("admin.tbDragMoved", "Position {pos} of {total}.")
        .replace("{pos}", String(target.index + 1)).replace("{total}", String(total)));
    } else if (type === "cancel") {
      setAnnouncement(t("admin.tbDragCancelled", "Reordering cancelled. The order is unchanged."));
    } else if (type === "drop" && target?.zone === "grid") {
      setAnnouncement(t("admin.tbDragDropped", "{name} moved to position {pos}.")
        .replace("{name}", name).replace("{pos}", String(target.index + 1)));
    }
  }

  if (!canManage && !canReserve) {
    return (
      <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="tables" onNavigate={onNavigate}>
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><QrCode size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">{t("admin.accessRestricted", "Access restricted")}</h3>
          <p className="ad-empty__sub">{t("admin.accessRestrictedMsg", "This section is only available to Admin accounts.")}</p>
          <Button onClick={() => onNavigate("overview")} style={{ marginTop: 16 }}>
            {t("admin.backToOverview", "Back to Overview")}
          </Button>
        </div>
      </AdminLayout>
    );
  }

  /* ── filters ────────────────────────────────────────────────────────── */
  function chooseDay(next) {
    if (!next) return;
    setPickedDay(next === today ? null : next);
    if (bookingFilter === "now" && next !== today) {
      /* "Booked now" only means something today; keep the intent visible. */
      setBookingFilter("booked");
      setFilterNote(t("reservations.nowSwitchedNote", "Showing bookings for {date}. “Booked now” only applies to today.")
        .replace("{date}", formatDayKey(next, language)));
    } else {
      setFilterNote("");
    }
  }
  function resetFilters() {
    setSearchQuery("");
    setStatusFilter("all");
    setBookingFilter(DEFAULT_RESERVATION_FILTER);
    setPickedDay(null);
    setFilterNote("");
  }

  /* ── table writes (Admin only) ──────────────────────────────────────── */
  function handleSave(data) {
    if (!canManage) return "forbidden";
    const result = editingTable?.id
      ? updateTable(restaurant.slug, editingTable.id, data)
      : createTable(restaurant.slug, data);
    if (!result.ok) return result.reason; // the editor keeps the draft and shows why
    setEditingTable(null);
    if (!result.unchanged) notify(t("admin.tableSaved", "Table saved"));
    return null;
  }

  function setTableActive(table, nextActive) {
    if (!canManage) return;
    const result = updateTable(restaurant.slug, table.id, { isActive: nextActive });
    if (!result.ok) {
      notify(t("admin.tableSaveFailed", "Couldn't update this table. Please try again."));
      refresh();
      return;
    }
    notify(nextActive ? t("admin.tableActivated", "Table activated") : t("admin.tableDeactivated", "Table deactivated"));
  }

  function handleStatusPress(table) {
    if (!writable || !canManage) return;
    if (table.isActive !== false) setPendingDeactivate(table);
    else setTableActive(table, true);
  }

  function handleConfirmDeactivate() {
    const table = pendingDeactivate;
    setPendingDeactivate(null);
    if (table) setTableActive(table, false);
  }

  function handleConfirmRegenerate() {
    const table = pendingRegenerate;
    setPendingRegenerate(null);
    if (!table || !canManage) return;
    const r = regenerateQrToken(restaurant.slug, table.id);
    notify(r.ok
      ? t("admin.qrRegenerated", "New QR code created")
      : t("admin.tbRegenerateFailed", "A new QR code could not be created. The current code still works."));
    if (!r.ok) refresh();
  }

  /* Delete asks the reservations first (so staff see why before confirming)
     and deleteTable asks again at the moment of writing. */
  function blockedFrom(table, check) {
    if (check.state !== "ok") return { table, unavailable: true, bookings: [] };
    if (check.blocking.length) return { table, unavailable: false, bookings: [...check.blocking].sort(compareReservations) };
    return null;
  }
  function handleDeletePress(table) {
    if (!canManage) return;
    const blocked = blockedFrom(table, liveReservationsForTable(restaurant.slug, table.id, Date.now()));
    if (blocked) setDeleteBlocked(blocked);
    else setPendingDelete(table);
  }

  function handleConfirmDelete() {
    const table = pendingDelete;
    setPendingDelete(null);
    if (!table || !canManage) return;
    const r = deleteTable(restaurant.slug, table.id, { now: Date.now() });
    if (r.ok && accessId === table.id) setAccessId(null);
    if (!r.ok && (r.reason === "has_live_reservations" || r.reason === "reservations_unavailable")) {
      setDeleteBlocked(blockedFrom(table, liveReservationsForTable(restaurant.slug, table.id, Date.now()))
        || { table, unavailable: r.reason === "reservations_unavailable", bookings: [] });
      return;
    }
    notify(r.ok
      ? t("admin.tableDeleted", "Table deleted")
      : t("admin.tbDeleteFailed", "This table could not be deleted. Nothing was changed."));
    if (!r.ok) refresh();
  }

  /* ── reservation writes (Admin and Cashier) ─────────────────────────── */
  function handleReservationSave(value, baseRevision) {
    if (!canReserve) return { ok: false, reason: "write_failed" };
    const id = rsvEditor?.id;
    const result = id
      ? updateReservation(restaurant.slug, id, value, { expectedRevision: baseRevision, now: Date.now() })
      : createReservation(restaurant.slug, value, { now: Date.now() });
    if (result.ok) {
      setRsvEditor(null);
      if (!result.unchanged) notify(t("reservations.saved", "Reservation saved"));
    }
    return result;
  }

  /* Phase 129.4 — the request is bound to the revision staff were looking
     at when they pressed the button. A confirmation keeps that revision
     across refreshes; if the record moved on meanwhile the write is refused
     as stale and the newer record stays exactly as it is. */
  function requestStatus(shown, next) {
    if (!canReserve) return;
    const req = statusRequest(shown, next);
    if (!req) { notify(t("reservations.errNotFound", "This reservation no longer exists.")); return; }
    if (next === RESERVATION_STATUS.ARRIVED) applyStatus(req);
    else setRsvConfirm(req);
  }

  function applyStatus(req) {
    if (!req || !canReserve) return;
    const r = applyStatusRequest(restaurant.slug, req, { now: Date.now(), timeZone });
    const done = {
      [RESERVATION_STATUS.ARRIVED]: t("reservations.arrivedDone", "Arrival recorded"),
      [RESERVATION_STATUS.COMPLETED]: t("reservations.completedDone", "Reservation completed"),
      [RESERVATION_STATUS.CANCELLED]: t("reservations.cancelledDone", "Reservation cancelled"),
      [RESERVATION_STATUS.NO_SHOW]: t("reservations.noShowDone", "Marked as no-show"),
    };
    const failed = {
      stale: t("reservations.statusStale", "This reservation changed after you opened it. Check it and try again."),
      not_found: t("reservations.errNotFound", "This reservation no longer exists."),
      too_early: t("reservations.errTooEarly", "Arrival can be recorded from the day of the booking."),
      not_started: t("reservations.errNotStarted", "A no-show can be recorded once the booking time has started."),
      transition_forbidden: t("reservations.errTransition", "This change isn't possible for the reservation's current status."),
      storage_unavailable: t("reservations.errStorage", "Saved reservations can't be read right now, so nothing was saved."),
    };
    notify(r.ok ? done[req.next] : failed[r.reason] || t("reservations.statusFailed", "The change could not be saved. Nothing was changed."));
  }


  const accessTable = canManage && accessId ? tables.find((x) => x.id === accessId) || null : null;
  const hintId = "tb-dnd-hint";
  const dragging = dnd.drag;
  const focusFallback = () => document.querySelector(".tb-head .btn, .tb-card__manage, .menu-search__input");
  const detailRecord = rsvDetailId ? reservations.find((r) => r.id === rsvDetailId) || null : null;
  const editRecord = rsvEditor?.id ? reservations.find((r) => r.id === rsvEditor.id) || null : null;
  const confirmRecord = rsvConfirm ? reservations.find((r) => r.id === rsvConfirm.id) || null : null;
  const reserveDisabled = !canReserve || !rsvOk || !writable || tables.length === 0;
  const reserveTitle = !rsvOk
    ? t("reservations.reservePaused", "Reservations are paused because saved data can't be read.")
    : tables.length === 0 ? t("reservations.reserveNeedsTables", "Add a table before making a reservation.") : undefined;

  /* Phase 129.4 — the controls stay while there is anything to navigate:
     live tables, OR readable reservation history (a deleted last table
     must not trap staff on a day with nothing to show). */
  const showToolbar = showReservationControls({
    writable, liveCount: tables.length, rsvState: canReserve ? rsvState : "missing", rsvCount: rsvOk ? reservations.length : 0,
  });
  const historyOnly = showToolbar && tables.length === 0;
  const guestMatchCount = uniqueReservationCount([...guestHits.values()]);
  const dayLabel = formatDayKey(dayKey, language);
  const dayBookingCount = rsvOk
    ? uniqueReservationCount([...visibleTables.map((tb) => shownFor(byTable.get(tb.id))), ...removedGroups.map((g) => shownFor(g.reservations))])
    : 0;
  const moreBookings = rsvMore
    ? shownFor(rsvMore.removed ? removedGroups.find((g) => g.tableId === rsvMore.tableId)?.reservations : byTable.get(rsvMore.tableId))
    : [];

  return (
    <AdminLayout restaurant={restaurant} session={session} onSignOut={onSignOut} activeKey="tables" onNavigate={onNavigate}>
      <header className="ad-header tb-head anim-rise">
        <div className="tb-head__text">
          <h1 className="ad-header__title">{t("admin.tablesAndAccess", "Tables & Access")}</h1>
          <p className="ad-header__subtitle">
            {canManage
              ? t("reservations.pageSubtitle", "Add, arrange and manage your tables, their QR codes and reservations.")
              : t("reservations.pageSubtitleCashier", "See your tables and manage their reservations.")}
          </p>
        </div>
        <div className="tb-head__actions">
          {canReserve && (
            <Button
              variant={canManage ? "outline" : "primary"}
              icon={CalendarPlus}
              disabled={reserveDisabled}
              title={reserveTitle}
              data-focus-key="reserve-table"
              onClick={() => setRsvEditor({ id: null })}
            >
              {t("reservations.reserveTable", "Reserve Table")}
            </Button>
          )}
          {canManage && (
            <Button icon={Plus} disabled={!writable} onClick={() => setEditingTable({})}>
              {t("admin.addTable", "Add Table")}
            </Button>
          )}
        </div>
      </header>

      {!writable && (
        <div className="tb-alert anim-rise" role="alert">
          <AlertTriangle size={18} strokeWidth={2} aria-hidden="true" />
          <div>
            <p className="tb-alert__title">{t("admin.tbStorageTitle", "Tables can't be read right now")}</p>
            <p className="tb-alert__msg">
              {t("admin.tbStorageMsg", "This browser's saved table data could not be read, so changes are paused to protect it. Nothing has been changed or reset.")}
            </p>
          </div>
        </div>
      )}

      {canReserve && !rsvOk && (
        <div className="tb-alert anim-rise" role="alert">
          <AlertTriangle size={18} strokeWidth={2} aria-hidden="true" />
          <div>
            <p className="tb-alert__title">{t("reservations.unavailableTitle", "Reservations can't be read right now")}</p>
            <p className="tb-alert__msg">
              {t("reservations.unavailableMsg", "This browser's saved reservation data could not be read, so bookings are hidden and reservation changes are paused to protect it. Nothing has been changed or reset.")}
            </p>
          </div>
        </div>
      )}

      {showToolbar && (
        <div className="tb-toolbar anim-rise" role="group" aria-label={t("reservations.filtersLabel", "Table filters")}>
          <MenuSearchField
            className="tb-search"
            value={searchQuery}
            onChange={setSearchQuery}
            placeholder={canReserve ? t("reservations.searchHint", "Search table, name or guest") : t("admin.searchTablesHint", "Search by number or name")}
            ariaLabel={canReserve ? t("reservations.searchLabel", "Search tables by number, name or guest on the chosen date") : t("admin.searchTables", "Search tables")}
            clearLabel={t("admin.clearSearch", "Clear search")}
          />
          <div className="tb-seg" role="group" aria-label={t("reservations.qrAccessFilter", "Filter by QR access")}>
            {FILTERS.map((f) => (
              <button
                key={f}
                type="button"
                className={`tb-seg__opt ${statusFilter === f ? "tb-seg__opt--on" : ""}`}
                aria-pressed={statusFilter === f}
                onClick={() => setStatusFilter(f)}
              >
                {f === "all" ? t("admin.filterAll", "All") : f === "active" ? t("admin.active", "Active") : t("admin.inactive", "Inactive")}
              </button>
            ))}
          </div>
          {canReserve && (
            <div className="tb-toolbar__rsv">
              <DateControl
                dayKey={dayKey}
                isToday={isToday}
                onChange={chooseDay}
                onToday={() => chooseDay(today)}
                onStep={(n) => chooseDay(addDays(dayKey, n))}
              />
              <BookingFilterPick
                value={effBookingFilter}
                isToday={isToday}
                disabled={!rsvOk}
                onChange={(v) => { setBookingFilter(v); setFilterNote(""); }}
              />
            </div>
          )}
          {notDefault && (
            <button type="button" className="tb-reset" onClick={resetFilters} aria-label={t("reservations.resetFiltersLabel", "Reset search, filters and date")}>
              <RotateCcw size={14} strokeWidth={2.2} aria-hidden="true" />
              <span>{t("reservations.resetFilters", "Reset")}</span>
            </button>
          )}
        </div>
      )}

      {showToolbar && (
        <div className="tb-meta anim-rise">
          <p className="tb-count" role="status" aria-live="polite">
            {formatTableCount(t, visibleTables.length, tables.length)}
          </p>
          {canReserve && rsvOk && (
            <p className="tb-meta__rsv" aria-live="polite">
              {dayBookingCount === 0
                ? t("reservations.dayCountNone", "No reservations on {date}").replace("{date}", dayLabel)
                : formatCounted(t, "reservations.dayCount", dayBookingCount, { date: dayLabel })}
            </p>
          )}
          {canManage && narrowed && tables.length > 1 && visibleTables.length > 0 && (
            <p className="tb-meta__note" id="tb-reorder-off">
              {effBookingFilter !== "all"
                ? t("reservations.reorderPaused", "Reset the filters to reorder tables.")
                : t("admin.tbReorderPaused", "Clear the search and show All to reorder tables.")}
            </p>
          )}
          {searchActive && guestMatchCount > 0 && (
            <p className="tb-meta__note tb-meta__guest" role="status">
              {formatCounted(t, "reservations.guestMatchCount", guestMatchCount, { date: dayLabel })}
            </p>
          )}
          {filterNote && <p className="tb-meta__note" role="status">{filterNote}</p>}
        </div>
      )}

      {!writable ? null : historyOnly && removedGroups.length === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><CalendarDays size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">{t("reservations.historyEmptyTitle", "No tables or bookings on {date}").replace("{date}", dayLabel)}</h3>
          <p className="ad-empty__sub">
            {t("reservations.historyEmptySub", "There are no tables yet, but earlier reservations are kept. Choose another date to see them.")}
          </p>
          <div className="ad-empty__actions">
            {notDefault && <Button variant="outline" icon={RotateCcw} onClick={resetFilters}>{t("reservations.resetFilters", "Reset")}</Button>}
            {canManage && <Button icon={Plus} onClick={() => setEditingTable({})}>{t("admin.addTable", "Add Table")}</Button>}
          </div>
        </div>
      ) : tables.length === 0 && removedGroups.length === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><QrCode size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">{t("admin.noTablesYet", "No tables yet.")}</h3>
          <p className="ad-empty__sub">{t("admin.noTablesSub", "Add a table to create its QR code for guests to scan and order.")}</p>
          {canManage && (
            <div className="ad-empty__actions">
              <Button icon={Plus} onClick={() => setEditingTable({})}>{t("admin.addTable", "Add Table")}</Button>
            </div>
          )}
        </div>
      ) : visibleTables.length === 0 && removedGroups.length === 0 ? (
        <div className="ad-empty anim-rise">
          <span className="ad-empty__icon"><Search size={28} strokeWidth={1.7} /></span>
          <h3 className="ad-empty__title">
            {effBookingFilter !== "all" ? t("reservations.noMatchTitle", "No tables match these filters.") : t("admin.noTablesMatch", "No tables match your search.")}
          </h3>
          <p className="ad-empty__sub">
            {effBookingFilter !== "all" ? t("reservations.noMatchHint", "Try another date, search or booking filter.") : t("admin.noTablesMatchHint", "Try a different name or number, or change the status filter.")}
          </p>
          <div className="ad-empty__actions">
            <Button variant="outline" onClick={resetFilters}>
              {t("admin.tbShowAll", "Show all tables")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          {visibleTables.length > 0 && (
            <div className="tb-wrap anim-rise">
              {canReorder && (
                <p id={hintId} className="sr-only">
                  {t("admin.tbDragHint", "Press Space or Enter to pick up. Use the arrow keys to move, then Space or Enter to drop, or Escape to cancel.")}
                </p>
              )}
              <div ref={gridElRef} className={`tb-grid ${dragging ? "tb-grid--dragging" : ""}`}>
                {visibleTables.map((table) => (
                  <TableCard
                    key={table.id}
                    table={table}
                    name={customTableName(table)}
                    label={labelOf(table)}
                    canManage={canManage}
                    showHandle={canManage && tables.length > 1}
                    canDrag={canReorder}
                    hintId={canReorder ? hintId : "tb-reorder-off"}
                    dragging={dragging?.id === table.id}
                    keyboardDrag={dragging?.id === table.id && dragging.keyboard}
                    cardRef={dnd.cardRef(table.id)}
                    handleProps={dnd.handleProps(table.id, "grid")}
                    onStatus={() => handleStatusPress(table)}
                    onManage={() => setAccessId(table.id)}
                    onEdit={() => setEditingTable(table)}
                    onDelete={() => handleDeletePress(table)}
                    rowNamed={namedRows.has(table.id)}
                    canReserve={canReserve}
                    reserveDisabled={reserveDisabled}
                    reserveTitle={reserveTitle}
                    onReserve={() => setRsvEditor({ id: null, tableId: table.id, day: dayKey })}
                  >
                    {canReserve && (
                      <CardBookings
                        guestHits={guestHits.get(table.id)}
                        numberForTable={numberForTable}
                        bookings={shownFor(byTable.get(table.id))}
                        tableId={table.id}
                        tableLabel={labelOf(table)}
                        dayKey={dayKey}
                        now={now}
                        timeZone={timeZone}
                        filter={effBookingFilter}
                        ctx={filterCtx}
                        onOpen={setRsvDetailId}
                        onMore={() => setRsvMore({ tableId: table.id, label: labelOf(table), removed: false })}
                        labelForTable={labelForTable}
                      />
                    )}
                  </TableCard>
                ))}
                <div ref={dnd.indicatorRef} className="cg-drop tb-drop" aria-hidden="true" />
              </div>
              <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
            </div>
          )}

          {canReserve && removedGroups.length > 0 && (
            <section className="tb-removed anim-rise" aria-labelledby="tb-removed-title">
              <h2 id="tb-removed-title" className="tb-removed__title">{t("reservations.removedHeading", "Removed tables")}</h2>
              <p className="tb-removed__note">{t("reservations.removedNote", "Reservation history for tables that no longer exist.")}</p>
              <div className="tb-wrap">
                <div className="tb-grid">
                  {removedGroups.map((g) => {
                    const label = labelForTable(g.tableId);
                    return (
                      <article key={g.tableId} className="tb-card tb-card--readonly tb-card--removed tb-card--booked">
                        <div className="tb-card__top">
                          <h3 className="tb-card__id">
                            <span className="tb-card__word">{tableWord}</span>{" "}
                            <span className="tb-card__num" dir="ltr">{g.snapshot?.tableNumber ?? ""}</span>
                          </h3>
                          <span className="tb-state tb-state--gone">{t("reservations.removedTag", "Removed")}</span>
                        </div>
                        {customTableName(g.snapshot) ? (
                          <p className="tb-card__name"><bdi>{customTableName(g.snapshot)}</bdi></p>
                        ) : (
                          <span className="tb-card__name tb-card__name--none" aria-hidden="true" />
                        )}
                        <CardBookings
                          guestHits={guestHits.get(g.tableId)}
                          numberForTable={numberForTable}
                          bookings={shownFor(g.reservations)}
                          tableId={g.tableId}
                          tableLabel={label}
                          dayKey={dayKey}
                          now={now}
                          timeZone={timeZone}
                          filter={effBookingFilter}
                          ctx={filterCtx}
                          onOpen={setRsvDetailId}
                          onMore={() => setRsvMore({ tableId: g.tableId, label, removed: true })}
                          labelForTable={labelForTable}
                        />
                      </article>
                    );
                  })}
                </div>
              </div>
            </section>
          )}
        </>
      )}

      {canManage && editingTable && (
        <TableEditorModal
          table={editingTable}
          suggestedNumber={editingTable.id ? null : suggestNextTableNumber(restaurant.slug)}
          onSave={handleSave}
          onClose={() => setEditingTable(null)}
          fallbackFocus={focusFallback}
        />
      )}

      {accessTable && (
        <TableAccessDialog
          table={accessTable}
          restaurant={restaurant}
          settings={settings}
          url={customerUrl(restaurant.slug, accessTable.qrToken)}
          writable={writable}
          onClose={() => setAccessId(null)}
          onRegenerate={() => setPendingRegenerate(accessTable)}
          notify={notify}
        />
      )}

      {canManage && pendingRegenerate && (
        <ConfirmDialog
          title={t("admin.regenerateQrConfirmTitle", "Generate a new QR code?")}
          cancelLabel={t("admin.keepCurrentQr", "Keep Current QR")}
          confirmLabel={t("admin.regenerateQr", "Regenerate QR")}
          confirmVariant="warn"
          onCancel={() => setPendingRegenerate(null)}
          onConfirm={handleConfirmRegenerate}
        >
          <p className="ad-cancel-modal__msg">
            {t("admin.regenerateQrWarning", "The current QR code for this table will stop working for new guests. Any printed stand using the old QR will need to be replaced.")}
          </p>
          <ul className="tb-regen-effects">
            <li>{t("admin.regenerateKeepsSessions", "Guests who are already ordering at this table can carry on as normal.")}</li>
            <li>{t("admin.regenerateKeepsOrders", "Open orders, tracking and past history are not changed.")}</li>
          </ul>
        </ConfirmDialog>
      )}

      {canManage && pendingDeactivate && (
        <ConfirmDialog
          title={t("admin.deactivateTableTitle", "Close this table?")}
          cancelLabel={t("common.cancel", "Cancel")}
          confirmLabel={t("admin.deactivateTable", "Deactivate")}
          confirmVariant="warn"
          onCancel={() => setPendingDeactivate(null)}
          onConfirm={handleConfirmDeactivate}
        >
          <p className="ad-cancel-modal__msg">
            {t("admin.deactivateTableMsg", "Guests scanning this table's QR won't be able to start a new order. The table and its QR code are kept, and you can reactivate it at any time.")}
          </p>
        </ConfirmDialog>
      )}

      {canManage && pendingDelete && (
        <ConfirmDialog
          title={t("admin.deleteTable", "Delete Table")}
          cancelLabel={t("common.cancel", "Cancel")}
          confirmLabel={t("admin.deleteTable", "Delete Table")}
          confirmVariant="danger"
          onCancel={() => setPendingDelete(null)}
          onConfirm={handleConfirmDelete}
          fallbackFocus={focusFallback}
        >
          <p className="ad-cancel-modal__msg">
            <bdi className="tb-confirm-name">{labelOf(pendingDelete)}</bdi>{" "}
            {t("admin.deleteTableConfirmMsg", "This table will be permanently removed. Historical orders are not affected.")}
          </p>
        </ConfirmDialog>
      )}

      {canManage && deleteBlocked && (
        <DeleteBlockedDialog
          tableLabel={labelOf(deleteBlocked.table)}
          tableId={deleteBlocked.table.id}
          unavailable={deleteBlocked.unavailable}
          bookings={deleteBlocked.bookings}
          now={now}
          timeZone={timeZone}
          onOpen={(id) => { setDeleteBlocked(null); setRsvDetailId(id); }}
          onClose={() => setDeleteBlocked(null)}
          labelForTable={labelForTable}
          numberForTable={numberForTable}
        />
      )}

      {canReserve && rsvMore && moreBookings.length > 0 && (
        <DayBookingsDialog
          title={t("reservations.dayListTitle", "{table}: reservations").replace("{table}", rsvMore.removed
            ? t("reservations.removedTable", "{table} (removed)").replace("{table}", rsvMore.label) : rsvMore.label)}
          dayKey={dayKey}
          bookings={moreBookings}
          tableId={rsvMore.tableId}
          now={now}
          timeZone={timeZone}
          onOpen={setRsvDetailId}
          onClose={() => setRsvMore(null)}
          labelForTable={labelForTable}
          numberForTable={numberForTable}
        />
      )}

      {canReserve && rsvDetailId && (
        <ReservationDetailModal
          reservation={detailRecord}
          now={now}
          timeZone={timeZone}
          canAct={canReserve}
          writable={rsvOk}
          onEdit={() => { setRsvEditor({ id: rsvDetailId, returnKey: `booking:${rsvDetailId}:` }); setRsvDetailId(null); }}
          onStatus={(next) => requestStatus(detailRecord, next)}
          onClose={() => setRsvDetailId(null)}
          labelForTable={labelForTable}
          isLiveTable={isLiveTable}
        />
      )}

      {canReserve && rsvConfirm && confirmRecord && (
        <ConfirmDialog
          title={{
            [RESERVATION_STATUS.CANCELLED]: t("reservations.confirmCancelTitle", "Cancel this reservation?"),
            [RESERVATION_STATUS.NO_SHOW]: t("reservations.confirmNoShowTitle", "Mark as no-show?"),
            [RESERVATION_STATUS.COMPLETED]: t("reservations.confirmCompleteTitle", "Complete this reservation?"),
          }[rsvConfirm.next]}
          cancelLabel={t("reservations.keepReservation", "Keep Reservation")}
          confirmLabel={{
            [RESERVATION_STATUS.CANCELLED]: t("reservations.cancelReservation", "Cancel Reservation"),
            [RESERVATION_STATUS.NO_SHOW]: t("reservations.markNoShow", "No-show"),
            [RESERVATION_STATUS.COMPLETED]: t("reservations.complete", "Complete"),
          }[rsvConfirm.next]}
          confirmVariant={rsvConfirm.next === RESERVATION_STATUS.CANCELLED ? "danger" : rsvConfirm.next === RESERVATION_STATUS.NO_SHOW ? "warn" : "primary"}
          onCancel={() => setRsvConfirm(null)}
          onConfirm={() => { const c = rsvConfirm; setRsvConfirm(null); applyStatus(c); }}
        >
          <p className="ad-cancel-modal__msg">
            <bdi className="tb-confirm-name">{confirmRecord.guestName}</bdi>{" "}
            {{
              [RESERVATION_STATUS.CANCELLED]: t("reservations.confirmCancelMsg", "The tables become free for new bookings at this time. The reservation stays in history and can't be reopened."),
              [RESERVATION_STATUS.NO_SHOW]: t("reservations.confirmNoShowMsg", "Records that the guests didn't arrive. The tables become free for new bookings, and the reservation stays in history."),
              [RESERVATION_STATUS.COMPLETED]: t("reservations.confirmCompleteMsg", "Closes the visit and frees the tables for new bookings. It stays in history and can't be reopened."),
            }[rsvConfirm.next]}
          </p>
        </ConfirmDialog>
      )}

      {canReserve && rsvEditor && (rsvEditor.id === null || editRecord) && (
        <ReservationEditor
          key={rsvEditor.id || "new"}
          reservation={editRecord}
          defaultDay={rsvEditor.day ?? dayKey}
          presetTableId={rsvEditor.tableId && isLiveTable(rsvEditor.tableId) ? rsvEditor.tableId : null}
          timeZone={timeZone}
          tables={tables}
          reservations={reservations}
          readable={rsvOk}
          isLiveTable={isLiveTable}
          labelForTable={labelForTable}
          onSave={handleReservationSave}
          onClose={() => setRsvEditor(null)}
          returnFocus={rsvEditor.returnKey ? () => document.querySelector(`[data-focus-key^="${rsvEditor.returnKey}"]`) : undefined}
          fallbackFocus={() => document.querySelector('[data-focus-key="reserve-table"], .tb-head .btn')}
        />
      )}

      <Toast visible={toast.visible} message={toast.message} onDone={() => setToast((s) => ({ ...s, visible: false }))} />
    </AdminLayout>
  );
}

/* ── One table ──────────────────────────────────────────────────────────── */
function TableCard({
  table, name, label, canManage, showHandle, canDrag, hintId, dragging, keyboardDrag,
  cardRef, handleProps, onStatus, onManage, onEdit, onDelete, children,
  canReserve, reserveDisabled, reserveTitle, onReserve, rowNamed,
}) {
  const { t } = useLanguage();
  const active = table.isActive !== false;
  /* children is the booking list (or null). React elements are always
     truthy, so ask the list itself whether it will render anything. */
  const booked = Boolean(children && children.props?.bookings?.length);
  const classes = [
    "tb-card",
    active ? "" : "tb-card--off",
    canManage ? "" : "tb-card--readonly",
    !canManage && canReserve ? "tb-card--acts" : "",
    booked ? "tb-card--booked" : "",
    rowNamed ? "tb-card--rowname" : "",
    dragging ? "is-dragging" : "",
    keyboardDrag ? "is-kbdrag" : "",
  ].filter(Boolean).join(" ");
  const stateText = active ? t("admin.active", "Active") : t("admin.inactive", "Inactive");

  return (
    <article ref={cardRef} className={classes}>
      <div className="tb-card__top">
        {showHandle && (
          <button
            type="button"
            className="tb-card__handle"
            aria-label={t("admin.tbReorderHandle", "Reorder {name}").replace("{name}", label)}
            aria-describedby={hintId}
            aria-disabled={!canDrag || undefined}
            aria-pressed={keyboardDrag || undefined}
            data-focus-key={`handle:${table.id}`}
            {...(canDrag ? handleProps : { ref: handleProps.ref })}
          >
            <GripVertical size={17} strokeWidth={2} aria-hidden="true" />
          </button>
        )}
        {/* Phase 129.1 — one title in one type system: the word and the
            number share family, size, weight and baseline; only the number
            takes the restaurant accent. The digits are isolated so they
            never reorder inside the Arabic title. */}
        <h3 className="tb-card__id">
          <span className="tb-card__word">{t("admin.tableWord", "Table")}</span>{" "}
          <span className="tb-card__num" dir="ltr">{table.tableNumber}</span>
        </h3>
        {canManage ? (
          <button
            type="button"
            role="switch"
            aria-checked={active}
            aria-label={`${t("admin.active", "Active")} — ${label}`}
            className={`tb-status ${active ? "tb-status--on" : ""}`}
            data-focus-key={`status:${table.id}`}
            onClick={onStatus}
          >
            <span className="tb-status__track" aria-hidden="true"><span className="tb-status__thumb" /></span>
            <span className="tb-status__text">{stateText}</span>
          </button>
        ) : (
          /* Phase 129.3 — Cashier: the same fact, read-only. Text, not just a dot. */
          <span className={`tb-state ${active ? "tb-state--on" : ""}`} aria-label={t("reservations.accessStateLabel", "QR access: {state}").replace("{state}", stateText)}>
            <span className="tb-state__dot" aria-hidden="true" />
            <span aria-hidden="true">{stateText}</span>
          </span>
        )}
      </div>

      {/* <bdi>, not dir="auto" on the line: the name is isolated (mixed
          Arabic/Latin keeps its own order) while the line keeps the page's
          alignment, so an Arabic name in the English UI does not jump to the
          far edge of the card. Phase 129.1 — a secondary line appears ONLY
          for a real custom label; a default "Table N" shows nothing (the
          slot keeps its height so every card in a row lines up). */}
      {name ? (
        <p className="tb-card__name" title={name}><bdi>{name}</bdi></p>
      ) : (
        <span className="tb-card__name tb-card__name--none" aria-hidden="true" />
      )}

      {children}

      {/* Phase 129.4 — "Reserve this table" lives in the card's own tools:
          an icon beside Edit / Delete for Admin, and Cashier's one labelled
          action. Always visible (never hover-only), with a localized name. */}
      {!canManage && canReserve && (
        <div className="tb-card__actions">
          <button
            type="button"
            className="tb-card__reserve"
            data-focus-key={`reserve:${table.id}`}
            disabled={reserveDisabled}
            title={reserveTitle || t("reservations.reserveThis", "Reserve this table")}
            aria-label={`${t("reservations.reserveThis", "Reserve this table")} — ${label}`}
            onClick={onReserve}
          >
            <CalendarPlus size={15} strokeWidth={2.1} aria-hidden="true" />
            <span>{t("reservations.reserveShort", "Reserve")}</span>
          </button>
        </div>
      )}
      {canManage && (
        <div className="tb-card__actions">
          <button type="button" className="tb-card__manage" data-focus-key={`manage:${table.id}`} onClick={onManage}>
            <QrCode size={15} strokeWidth={2.1} aria-hidden="true" />
            <span>{t("admin.manageAccess", "Manage Access")}</span>
          </button>
          <div className="tb-card__tools">
            {canReserve && (
              <button
                type="button"
                className="mm-icon-btn tb-card__reserve-icon"
                data-focus-key={`reserve:${table.id}`}
                disabled={reserveDisabled}
                onClick={onReserve}
                aria-label={`${t("reservations.reserveThis", "Reserve this table")} — ${label}`}
                title={reserveTitle || t("reservations.reserveThis", "Reserve this table")}
              >
                <CalendarPlus size={15} strokeWidth={2.2} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="mm-icon-btn"
              data-focus-key={`edit:${table.id}`}
              onClick={onEdit}
              aria-label={`${t("admin.editTable", "Edit Table")} — ${label}`}
              title={t("admin.editTable", "Edit Table")}
            >
              <Pencil size={15} strokeWidth={2.2} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="mm-icon-btn mm-icon-btn--danger"
              data-focus-key={`delete:${table.id}`}
              onClick={onDelete}
              aria-label={`${t("admin.deleteTable", "Delete Table")} — ${label}`}
              title={t("admin.deleteTable", "Delete Table")}
            >
              <Trash2 size={15} strokeWidth={2.2} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
    </article>
  );
}

/* ── Table Access ───────────────────────────────────────────────────────── */
async function copyText(text) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fall through to the legacy path
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;top:-9999px;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function TableAccessDialog({ table, restaurant, settings, url, writable, onClose, onRegenerate, notify }) {
  const { t, language } = useLanguage();
  useDialogFocus(true);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const id = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(id);
  }, [copied]);
  /* A new token is a new link: never leave "Copied" showing for the old one. */
  useEffect(() => { setCopied(false); }, [url]);

  const active = table.isActive !== false;
  const name = customTableName(table);
  const venue = restaurantDisplayName(settings, restaurant.name) || restaurant.name;
  const tableLabel = `${t("admin.tableWord", "Table")} ${table.tableNumber}`;
  const techId = useId();

  async function handleCopy() {
    const ok = await copyText(url);
    if (ok) setCopied(true);
    else notify(t("admin.urlCopyFailed", "Couldn't copy — select the link to copy it manually."));
  }

  function handleOpen() {
    try { window.open(url, "_blank", "noopener,noreferrer"); } catch { /* popup blocked */ }
  }

  /* Phase 129.1 — print only once the stand is complete: images loaded and
     decoded, fonts ready, at most ~3 s (standPrintReadiness). An image that
     never arrives is marked and prints in its text-only form, never as a
     broken glyph with alt text. One dialog at a time: a second click while
     preparing or while the dialog is open does nothing. Cancelling the
     dialog needs no cleanup — nothing was changed but those marks, which
     the next attempt re-evaluates. */
  const sheetRef = useRef(null);
  const printBusyRef = useRef(false);
  const accessMountedRef = useRef(true);
  useEffect(() => {
    accessMountedRef.current = true;
    return () => { accessMountedRef.current = false; };
  }, []);
  async function handlePrint() {
    if (printBusyRef.current) return;
    printBusyRef.current = true;
    try {
      await prepareStandForPrint(sheetRef.current);
      if (accessMountedRef.current) window.print();
    } catch {
      /* window.print unavailable (embedded or headless context): nothing to undo. */
    } finally {
      printBusyRef.current = false;
    }
  }

  return (
    <Modal open layered onClose={onClose} title={t("admin.tableAccessTitle", "Table Access")} className="modal--access">
      <div className="tb-acc">
        <section className="tb-acc__qr" aria-label={t("admin.qrCodeLabel", "QR code")}>
          <div className={`tb-acc__plate ${active ? "" : "tb-acc__plate--off"}`}>
            {/* Always black on white with a 4-module quiet zone baked into
                the SVG: a scanner reads reflectance, not theme tokens. Never
                mirrored in RTL. */}
            <QRCodeSVG
              className="tb-acc__code"
              value={url}
              size={232}
              level="M"
              marginSize={4}
              bgColor="#ffffff"
              fgColor="#000000"
              role="img"
              aria-label={`${t("admin.qrCodeOpensOrdering", "QR code that opens ordering for")} ${tableLabel}${name ? ` — ${name}` : ""}`}
            />
          </div>
          <p className="tb-acc__scan">
            {active
              ? t("admin.tbScanCaption", "Guests scan this code to open the menu and order.")
              : t("admin.tbScanPaused", "Scanning won't start an order while this table is inactive.")}
          </p>
        </section>

        <section className="tb-acc__info">
          <p className="tb-acc__venue"><bdi>{venue}</bdi></p>
          <div className="tb-acc__idrow">
            <h4 className="tb-acc__table">
              <span className="tb-acc__eyebrow">{t("admin.tableWord", "Table")}</span>
              <span className="tb-acc__num" dir="ltr">{table.tableNumber}</span>
            </h4>
            <span className={`tb-acc__state ${active ? "tb-acc__state--on" : ""}`}>
              <span className="tb-acc__dot" aria-hidden="true" />
              {active ? t("admin.active", "Active") : t("admin.inactive", "Inactive")}
            </span>
          </div>
          {name && <p className="tb-acc__name"><bdi>{name}</bdi></p>}

          {!active && (
            <p className="tb-acc__warn" role="status">
              <AlertTriangle size={15} strokeWidth={2.1} aria-hidden="true" />
              <span>{t("admin.tbInactiveNote", "This table is inactive. Guests who scan its QR can't start an order until you activate it.")}</span>
            </p>
          )}

          <div className="tb-acc__link">
            <span className="tb-acc__label">{t("admin.accessLink", "Access link")}</span>
            <span className="tb-acc__url" dir="ltr" title={url}>{url}</span>
          </div>

          <div className="tb-acc__actions">
            <Button full icon={Printer} onClick={handlePrint}>
              {t("admin.printTableStand", "Print Table Stand")}
            </Button>
            <div className="tb-acc__row">
              <Button variant="outline" size="sm" icon={copied ? Check : Copy} onClick={handleCopy} aria-live="polite">
                {copied ? t("admin.linkCopied", "Link copied") : t("admin.copyLink", "Copy Link")}
              </Button>
              <Button variant="outline" size="sm" icon={ExternalLink} onClick={handleOpen}>
                {t("admin.testLink", "Open Link")}
              </Button>
            </div>
          </div>

          <div className="tb-acc__adv">
            <div className="tb-acc__adv-text">
              <p className="tb-acc__adv-title">{t("admin.regenerateQr", "Regenerate QR")}</p>
              <p className="tb-acc__adv-hint">
                {t("admin.tbRegenerateHint", "Creates a new code. The printed QR stops working for new guests.")}
              </p>
            </div>
            <Button variant="warn" size="sm" icon={RefreshCw} disabled={!writable} onClick={onRegenerate}>
              {t("admin.tbRegenerate", "Regenerate")}
            </Button>
          </div>

          <details className="tb-tech">
            <summary className="tb-tech__summary" id={techId}>{t("admin.technicalDetails", "Technical details")}</summary>
            <dl className="tb-tech__body" aria-labelledby={techId}>
              <div className="tb-tech__row">
                <dt className="tb-tech__label">{t("admin.qrTokenLabel", "QR Token")}</dt>
                <dd className="tb-tech__value" dir="ltr">{table.qrToken}</dd>
              </div>
              <div className="tb-tech__row">
                <dt className="tb-tech__label">{t("admin.created", "Created")}</dt>
                <dd className="tb-tech__value">{formatDateTime(table.createdAt, language, TECH_STAMP)}</dd>
              </div>
              <div className="tb-tech__row">
                <dt className="tb-tech__label">{t("admin.updatedLabel", "Updated")}</dt>
                <dd className="tb-tech__value">{formatDateTime(table.updatedAt, language, TECH_STAMP)}</dd>
              </div>
            </dl>
          </details>
        </section>
      </div>

      {/* Phase 69 — the two printable faces, off-screen until print media.
          Both encode the SAME url as the preview and Copy Link. */}
      <div className="qr-stand-sheet" aria-hidden="true" ref={sheetRef}>
        <TableQrPrintCard restaurant={restaurant} settings={settings} table={table} qrUrl={url} language="en" />
        <TableQrPrintCard restaurant={restaurant} settings={settings} table={table} qrUrl={url} language="ar" />
      </div>
    </Modal>
  );
}

/* ── Add / Edit table ───────────────────────────────────────────────────── */
const TABLE_NUMBER_FIELD_ID = "tb-table-number";

function TableEditorModal({ table, suggestedNumber, onSave, onClose, fallbackFocus }) {
  const { t } = useLanguage();
  const isNew = !table.id;
  const [tableNumber, setTableNumber] = useState(() =>
    isNew ? (suggestedNumber != null ? String(suggestedNumber) : "") : String(table.tableNumber ?? ""));
  const [displayName, setDisplayName] = useState(isNew ? "" : String(table.displayName ?? ""));
  const [isActive, setIsActive] = useState(isNew ? true : table.isActive !== false);
  const [numberError, setNumberError] = useState(null);
  const [formError, setFormError] = useState(null);
  const [showDiscard, setShowDiscard] = useState(false);
  const switchHintId = useId();

  useDialogFocus(true, { fallback: fallbackFocus });
  useEffect(() => {
    const frame = requestAnimationFrame(() => requestAnimationFrame(() => {
      const el = document.getElementById(TABLE_NUMBER_FIELD_ID);
      if (el && isNew) { el.focus(); el.select?.(); }
    }));
    return () => cancelAnimationFrame(frame);
  }, []); // once, on open

  const signature = JSON.stringify({ n: String(tableNumber).trim(), name: displayName.trim(), isActive });
  const initialSignature = useRef(null);
  if (initialSignature.current === null) initialSignature.current = signature;
  const isDirty = signature !== initialSignature.current;

  const savingRef = useRef(false);
  const [isSaving, setIsSaving] = useState(false);
  /* Set on every mount, not only initialised: React StrictMode mounts,
     unmounts and re-mounts in development, and a ref that is only ever set
     to false left the Save button stuck on "Saving…" after a refused save. */
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  function handleRequestClose() {
    if (savingRef.current || showDiscard) return;
    if (isDirty) { setShowDiscard(true); return; }
    onClose();
  }

  const pendingNavRef = useRef(null);
  useEffect(() => registerNavigationGuard((proceed) => {
    if (!isDirty) return false;
    if (pendingNavRef.current) return true;
    pendingNavRef.current = proceed;
    setShowDiscard(true);
    return true;
  }, isDirty), [isDirty]);

  function resolveDiscard(discard) {
    setShowDiscard(false);
    const pending = pendingNavRef.current;
    pendingNavRef.current = null;
    if (!discard) return;
    onClose();
    if (pending) pending();
  }

  const FIELD_ERROR = {
    invalid_number: t("admin.tableNumberRequired", "Please enter a whole table number of 1 or more."),
    duplicate_number: t("admin.tableNumberDuplicate", "This table number is already in use."),
  };
  const FORM_ERROR = {
    storage_unavailable: t("admin.tbStorageMsgShort", "Saved table data can't be read right now, so nothing was saved."),
    write_failed: t("admin.tbWriteFailed", "The table could not be saved. Your changes are still here — try again."),
    not_found: t("admin.tbNotFound", "This table no longer exists. It may have been deleted elsewhere."),
    duplicate_stored_ids: t("admin.tbWriteFailed", "The table could not be saved. Your changes are still here — try again."),
  };

  async function handleSubmit() {
    if (savingRef.current) return;
    setFormError(null);
    const trimmed = String(tableNumber).trim();
    const n = Number(trimmed);
    if (trimmed === "" || !Number.isInteger(n) || n < 1) {
      setNumberError(FIELD_ERROR.invalid_number);
      document.getElementById(TABLE_NUMBER_FIELD_ID)?.focus();
      return;
    }
    /* The default-name rule: an empty name is saved as "Table N", the same
       on create and on edit. A typed name is saved exactly as typed. */
    const name = displayName.trim() || `Table ${n}`;
    savingRef.current = true;
    setIsSaving(true);
    try {
      const reason = await onSave({ tableNumber: n, displayName: name, isActive });
      if (reason) {
        if (FIELD_ERROR[reason]) {
          setNumberError(FIELD_ERROR[reason]);
          document.getElementById(TABLE_NUMBER_FIELD_ID)?.focus();
        } else {
          setFormError(FORM_ERROR[reason] || FORM_ERROR.write_failed);
        }
      }
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setIsSaving(false);
    }
  }

  const previewNumber = String(tableNumber).trim() || "N";

  return (
    <>
      <Modal
        open
        layered
        onClose={handleRequestClose}
        title={isNew ? t("admin.addTable", "Add Table") : t("admin.editTable", "Edit Table")}
        className="modal--table-editor"
        footer={
          <>
            <Button variant="ghost" disabled={isSaving} onClick={handleRequestClose}>{t("common.cancel", "Cancel")}</Button>
            <Button disabled={isSaving} onClick={handleSubmit}>
              {isSaving ? t("common.saving", "Saving…") : t("common.save", "Save")}
            </Button>
          </>
        }
      >
        {/* Enter in either field saves, like the Save button. */}
        <div
          className="tb-ed"
          onKeyDown={(e) => {
            if (e.key === "Enter" && e.target instanceof HTMLInputElement && !e.nativeEvent.isComposing) {
              e.preventDefault();
              handleSubmit();
            }
          }}
        >
          {formError && <p className="tb-ed__error" role="alert">{formError}</p>}
          <div className="tb-ed__row">
            <Input
              id={TABLE_NUMBER_FIELD_ID}
              label={t("admin.tableNumber", "Table Number")}
              type="number"
              inputMode="numeric"
              min="1"
              step="1"
              dir="ltr"
              value={tableNumber}
              error={numberError}
              aria-invalid={numberError ? true : undefined}
              onChange={(e) => { setTableNumber(e.target.value); if (numberError) setNumberError(null); }}
            />
            <Input
              label={t("admin.displayName", "Display Name")}
              value={displayName}
              dir="auto"
              maxLength={60}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder={`Table ${previewNumber}`}
              hint={t("admin.tbNameHint", "Optional. Leave empty to use “Table {n}”.").replace("{n}", previewNumber)}
            />
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isActive}
            aria-describedby={switchHintId}
            className="tb-switch"
            onClick={() => setIsActive((v) => !v)}
          >
            <span className="tb-switch__text">
              <span className="tb-switch__title">{t("admin.active", "Active")}</span>
              <span className="tb-switch__hint" id={switchHintId}>
                {isActive
                  ? t("admin.tbActiveHint", "Guests can scan this table's QR and order.")
                  : t("admin.tbInactiveHint", "Guests who scan this table's QR can't start an order.")}
              </span>
            </span>
            <span className="tb-switch__track" aria-hidden="true"><span className="tb-switch__thumb" /></span>
          </button>
        </div>
      </Modal>
      {showDiscard && <DiscardDialog onKeep={() => resolveDiscard(false)} onDiscard={() => resolveDiscard(true)} />}
    </>
  );
}
