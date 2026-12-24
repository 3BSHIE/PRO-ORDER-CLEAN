/**
 * previewExperiences — Phase 130.1a.
 *
 * The pure half of "Preview Experience": which experiences exist, which
 * device each one is shown on, how a device's logical viewport is fitted to
 * the stage, which languages the preview offers, and the fictional,
 * deterministic demo data the staff previews render.
 *
 * Nothing here touches the DOM, storage, the network or a clock it was not
 * handed: every time value is derived from the `now` the caller passes in,
 * so a preview opened at one moment shows the same tickets for as long as it
 * stays open, and a test can pin it exactly.
 */

/* ── The four experiences ────────────────────────────────────────────────
   `viewport` is the LOGICAL CSS viewport the experience is laid out at — the
   page really reflows to it (media queries answer to the frame's width).
   Display scaling, when the stage is smaller, happens only after layout. */
export const PREVIEW_EXPERIENCES = [
  {
    id: "guest",
    device: "phone",
    labelKey: "admin.previewExpGuest",
    label: "Guest Experience",
    descKey: "admin.previewExpGuestDesc",
    desc: "The menu your guests order from",
    viewport: { width: 390, height: 844 },
  },
  {
    id: "admin",
    device: "laptop",
    labelKey: "admin.previewExpAdmin",
    label: "Admin Dashboard",
    descKey: "admin.previewExpAdminDesc",
    desc: "Overview for managers",
    viewport: { width: 1280, height: 800 },
  },
  {
    id: "cashier",
    device: "laptop",
    labelKey: "admin.previewExpCashier",
    label: "Cashier Workspace",
    descKey: "admin.previewExpCashierDesc",
    desc: "Live orders at the counter",
    viewport: { width: 1280, height: 800 },
  },
  {
    id: "kitchen",
    device: "monitor",
    labelKey: "admin.previewExpKitchen",
    label: "Kitchen Display",
    descKey: "admin.previewExpKitchenDesc",
    desc: "The board at the pass",
    /* 16:9 and comfortably above the board's 920px three-column threshold,
       so the real column layout renders, at a scale that stays legible. */
    viewport: { width: 1440, height: 810 },
  },
];

export const DEFAULT_EXPERIENCE = "guest";

export function experienceById(id) {
  return PREVIEW_EXPERIENCES.find((e) => e.id === id) || PREVIEW_EXPERIENCES[0];
}

/* ── Languages ───────────────────────────────────────────────────────────
   The preview always offers both languages, independent of which ones the
   restaurant has enabled for guests: an owner who runs an English-only menu
   still wants to see what an Arabic-speaking cashier sees. The preview's
   language is its own state — it never calls the app's setLanguage and never
   persists. */
export const PREVIEW_LANGUAGES = ["en", "ar"];

export function initialPreviewLanguage(appLanguage) {
  return PREVIEW_LANGUAGES.includes(appLanguage) ? appLanguage : "en";
}

/* ── Fitting a device's logical viewport into the stage ──────────────────
   Layout first, visual scaling second: the frame is laid out at the full
   logical width; this only answers how far the finished picture must be
   shrunk to fit the room available, never enlarged past 1:1.

   `chrome` is the device body drawn around the screen (bezel, stand), in
   stage pixels, which does not scale with the screen. */
export function fitDevice({ availWidth, availHeight, viewport, chrome = { x: 0, y: 0 }, maxScale = 1 }) {
  const w = Math.max(0, availWidth - chrome.x);
  const h = Math.max(0, availHeight - chrome.y);
  if (!viewport || viewport.width <= 0 || viewport.height <= 0 || w <= 0 || h <= 0) {
    return { scale: 0, width: 0, height: 0 };
  }
  const scale = Math.min(maxScale, w / viewport.width, h / viewport.height);
  const s = Math.floor(scale * 1000) / 1000;
  return {
    scale: s,
    width: Math.floor(viewport.width * s),
    height: Math.floor(viewport.height * s),
  };
}

/* A phone keeps its 390px logical width and takes the stage's height, so the
   guest page has a real, phone-shaped viewport to scroll inside — capped at a
   tall phone's 844px. Below 390px of room the whole phone is scaled. */
export function fitPhone({ availWidth, availHeight, chrome = { x: 0, y: 0 } }) {
  const width = 390;
  const height = Math.max(480, Math.min(844, Math.floor(availHeight - chrome.y)));
  return { ...fitDevice({ availWidth, availHeight, viewport: { width, height }, chrome }), viewport: { width, height } };
}

/* ── Fictional demo data ─────────────────────────────────────────────────
   Every name, id, table and amount below is invented for the preview. None
   of it is read from or written to the restaurant's real stores. */
const NAMES = {
  en: {
    burger: "Charred Smash Burger",
    salad: "Garden Fattoush",
    fries: "Za'atar Fries",
    lemonade: "Mint Lemonade",
    pasta: "Lemon Herb Linguine",
    soup: "Lentil Soup",
    cake: "Pistachio Cake",
    coffee: "Cardamom Coffee",
    noOnion: "Onion",
    size: "Size",
    large: "Large",
    note: "Sauce on the side, please",
    cheese: "Extra cheese",
    guestA: "Maya",
    guestB: "Omar",
    guestC: "Lina",
  },
  ar: {
    burger: "برغر مشوي",
    salad: "فتوش الحديقة",
    fries: "بطاطا بالزعتر",
    lemonade: "ليمون بالنعناع",
    pasta: "لينغويني بالليمون والأعشاب",
    soup: "شوربة عدس",
    cake: "كيك الفستق",
    coffee: "قهوة بالهيل",
    noOnion: "بصل",
    size: "الحجم",
    large: "كبير",
    note: "الصلصة جانبًا من فضلك",
    cheese: "جبنة إضافية",
    guestA: "مايا",
    guestB: "عمر",
    guestC: "لينا",
  },
};

const iso = (now, minutesAgo) => new Date(now - minutesAgo * 60000).toISOString();

function line(id, name, quantity, unitPrice, extra = {}) {
  return {
    cartItemId: id,
    name,
    quantity,
    unitPrice,
    lineTotal: Math.round(quantity * unitPrice * 100) / 100,
    selectedRemovals: [],
    selectedChoices: [],
    selectedPaidAddOns: [],
    notes: "",
    ...extra,
  };
}

function order(now, spec) {
  const createdAt = iso(now, spec.ago);
  const history = [{ status: "received", at: createdAt, label: "Order received" }];
  if (spec.preparingAgo !== undefined) history.push({ status: "preparing", at: iso(now, spec.preparingAgo), label: "Kitchen started preparing" });
  if (spec.readyAgo !== undefined) history.push({ status: "ready", at: iso(now, spec.readyAgo), label: "Order marked ready" });
  if (spec.status === "delivered") history.push({ status: "delivered", at: iso(now, Math.max(0, spec.ago - 20)), label: "Delivered" });
  const total = Math.round(spec.items.reduce((s, l) => s + l.lineTotal, 0) * 100) / 100;
  return {
    orderId: spec.id,
    restaurantSlug: "preview-demo",
    tableId: spec.table ? `preview-table-${spec.table}` : null,
    tableNumber: spec.table || null,
    customerName: spec.guest || "",
    status: spec.status,
    paymentStatus: spec.paid ? "paid" : "pending_at_table",
    paymentMethod: { id: spec.paid ? "card_at_table" : "cash_at_table", label: spec.paid ? "Card at table" : "Cash at table" },
    items: spec.items,
    total,
    createdAt,
    updatedAt: history[history.length - 1].at,
    statusHistory: history,
    estimatedPrepMinutes: spec.estimate ?? 15,
    source: spec.staff ? "staff" : "customer",
  };
}

/**
 * The demo orders every staff preview renders, in `language`, with every
 * timestamp a fixed offset from `now`.
 */
export function buildPreviewOrders(now, language = "en") {
  const n = NAMES[language] || NAMES.en;
  return [
    order(now, {
      id: "DEMO-1042", table: 7, guest: n.guestA, status: "received", ago: 4, estimate: 15,
      items: [
        line("d1", n.burger, 2, 7.5, { selectedRemovals: [n.noOnion], selectedPaidAddOns: [{ name: n.cheese, price: 0.75 }] }),
        line("d2", n.fries, 1, 3.25),
        line("d3", n.lemonade, 2, 2.5),
      ],
    }),
    order(now, {
      id: "DEMO-1041", table: 3, guest: n.guestB, status: "preparing", ago: 19, preparingAgo: 15, estimate: 15,
      items: [
        line("d4", n.pasta, 1, 9.0, { selectedChoices: [{ groupName: n.size, optionName: n.large }] }),
        line("d5", n.salad, 1, 5.5, { notes: n.note }),
      ],
    }),
    order(now, {
      id: "DEMO-1040", table: null, staff: true, status: "preparing", ago: 9, preparingAgo: 6, estimate: 20,
      items: [line("d6", n.soup, 2, 3.75), line("d7", n.coffee, 2, 2.0)],
    }),
    order(now, {
      id: "DEMO-1039", table: 4, guest: n.guestC, status: "ready", ago: 24, preparingAgo: 20, readyAgo: 3, paid: true,
      items: [line("d8", n.cake, 3, 4.25), line("d9", n.coffee, 1, 2.0)],
    }),
    order(now, {
      id: "DEMO-1038", table: 5, guest: n.guestA, status: "delivered", ago: 58, preparingAgo: 52, readyAgo: 44, paid: false,
      items: [line("d10", n.burger, 1, 7.5), line("d11", n.lemonade, 1, 2.5)],
    }),
    order(now, {
      id: "DEMO-1037", table: 9, guest: n.guestB, status: "delivered", ago: 95, preparingAgo: 90, readyAgo: 80, paid: true,
      items: [line("d12", n.salad, 2, 5.5)],
    }),
  ];
}

/** Counts in the shape the dashboard's KPI and status rows show. */
export function summarizePreviewOrders(orders) {
  const by = (s) => orders.filter((o) => o.status === s).length;
  const active = by("received") + by("preparing") + by("ready");
  const pending = orders.filter((o) => o.paymentStatus !== "paid" && o.status !== "canceled").length;
  return {
    ordersToday: orders.length,
    activeOrders: active,
    pendingPayments: pending,
    staffCalls: 1,
    waitingPrep: by("received"),
    preparing: by("preparing"),
    readyToServe: by("ready"),
    completed: by("delivered"),
    canceled: by("canceled"),
  };
}

/** One staff call and one ready order for the dashboard's attention list. */
export function buildPreviewAttention(orders) {
  const ready = orders.find((o) => o.status === "ready" && o.tableNumber);
  const late = orders.find((o) => o.orderId === "DEMO-1041");
  const items = [];
  if (late) items.push({ id: "att-delayed", kind: "delayed", destination: "liveOrders", tableNumber: late.tableNumber, orderId: late.orderId, minutes: 19, overdue: true });
  items.push({ id: "att-call", kind: "staffCall", destination: "staffCalls", tableNumber: 12, minutes: 2, overdue: false });
  if (ready) items.push({ id: "att-ready", kind: "ready", destination: "liveOrders", tableNumber: ready.tableNumber, orderId: ready.orderId, minutes: 3, overdue: false });
  return items;
}

/** Fictional tables for the cashier's Staff Ordering section. */
export const PREVIEW_TABLES = Array.from({ length: 12 }, (_, i) => ({
  id: `preview-table-${i + 1}`,
  tableNumber: i + 1,
  sortOrder: i + 1,
  isActive: i !== 10,
}));

/** The demo session each staff preview is drawn for. No auth is involved. */
export const PREVIEW_SESSIONS = {
  admin: { role: "admin", name: "Preview Admin", preview: true },
  cashier: { role: "cashier", name: "Preview Cashier", preview: true },
};
