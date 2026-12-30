/**
 * previewExperiences — Phase 130.1a, revised in 130.1b.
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
    /* Phase 130.1b — a counter monitor, not a laptop: the cashier works at a
       fixed screen beside the till, like the kitchen at the pass. */
    id: "cashier",
    device: "monitor",
    labelKey: "admin.previewExpCashier",
    label: "Cashier Workspace",
    descKey: "admin.previewExpCashierDesc",
    desc: "Live orders at the counter",
    viewport: { width: 1440, height: 810 },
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
   Phase 130.1b — there is no language control OUTSIDE the devices any more.
   Each screen keeps its own: the staff screens' EN | AR switch (both
   languages, as in the live app) and the guest menu's switch, which offers
   only the languages the restaurant enables and disappears when it enables
   one. Whatever is pressed moves this preview's language state only — the
   app's setLanguage is never called and nothing persists. */
export const PREVIEW_LANGUAGES = ["en", "ar"];

export function initialPreviewLanguage(appLanguage) {
  return PREVIEW_LANGUAGES.includes(appLanguage) ? appLanguage : "en";
}

/* The guest menu speaks only an enabled language — the same rule the live
   menu applies — so a preview language the restaurant does not offer falls
   back to the first one it does. */
export function guestPreviewLanguage(language, enabled) {
  const list = Array.isArray(enabled) && enabled.length > 0 ? enabled : ["en"];
  return list.includes(language) ? language : list[0];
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

/* Phase 130.1b — a phone is a phone: always the real 390 × 844 viewport, so
   its proportions are a handset's rather than a short, wide card, scaled
   down as a whole to the largest size the stage allows. The text gets
   smaller with it; the guest page still scrolls only inside the screen. */
export const PHONE_VIEWPORT = { width: 390, height: 844 };

export function fitPhone({ availWidth, availHeight, chrome = { x: 0, y: 0 } }) {
  return { ...fitDevice({ availWidth, availHeight, viewport: PHONE_VIEWPORT, chrome }), viewport: PHONE_VIEWPORT };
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
        line("d1", n.burger, 2, 7.5, { itemId: "preview-burger", selectedRemovals: [n.noOnion], selectedPaidAddOns: [{ name: n.cheese, price: 0.75 }] }),
        line("d2", n.fries, 1, 3.25, { itemId: "preview-fries" }),
        line("d3", n.lemonade, 2, 2.5, { itemId: "preview-lemonade" }),
      ],
    }),
    order(now, {
      id: "DEMO-1041", table: 3, guest: n.guestB, status: "preparing", ago: 19, preparingAgo: 15, estimate: 15,
      items: [
        line("d4", n.pasta, 1, 9.0, { itemId: "preview-pasta", selectedChoices: [{ groupName: n.size, optionName: n.large }] }),
        line("d5", n.salad, 1, 5.5, { itemId: "preview-salad", notes: n.note }),
      ],
    }),
    order(now, {
      id: "DEMO-1040", table: null, staff: true, status: "preparing", ago: 9, preparingAgo: 6, estimate: 20,
      items: [line("d6", n.soup, 2, 3.75, { itemId: "preview-soup" }), line("d7", n.coffee, 2, 2.0, { itemId: "preview-coffee" })],
    }),
    order(now, {
      id: "DEMO-1039", table: 4, guest: n.guestC, status: "ready", ago: 24, preparingAgo: 20, readyAgo: 3, paid: true,
      items: [line("d8", n.cake, 3, 4.25, { itemId: "preview-cake" }), line("d9", n.coffee, 1, 2.0, { itemId: "preview-coffee" })],
    }),
    order(now, {
      id: "DEMO-1038", table: 7, guest: n.guestA, status: "delivered", ago: 58, preparingAgo: 52, readyAgo: 44, paid: false,
      items: [line("d10", n.burger, 1, 7.5, { itemId: "preview-burger" }), line("d11", n.lemonade, 1, 2.5, { itemId: "preview-lemonade" })],
    }),
    order(now, {
      id: "DEMO-1037", table: 9, guest: n.guestB, status: "delivered", ago: 95, preparingAgo: 90, readyAgo: 80, paid: true,
      items: [line("d12", n.salad, 2, 5.5, { itemId: "preview-salad" })],
    }),
  ];
}

/* Phase 130.1b — earlier, settled orders for the same fictional day, so the
   Admin preview's Revenue Analytics has a real shape (hours, methods, top
   items) instead of three bars. Delivered, mostly paid, never active — they
   change nothing on the Cashier or Kitchen previews. */
const HISTORY = [
  { ago: 128, table: 2, items: [["burger", 2, 7.5], ["fries", 2, 3.25]], method: "card_at_table" },
  { ago: 171, table: 8, items: [["pasta", 1, 9.0], ["lemonade", 2, 2.5]], method: "cash_at_table" },
  { ago: 214, table: 6, items: [["salad", 2, 5.5], ["coffee", 2, 2.0]], method: "card_at_table" },
  { ago: 262, table: 1, items: [["burger", 3, 7.5]], method: "card_at_table" },
  { ago: 318, table: 11, items: [["soup", 2, 3.75], ["cake", 2, 4.25]], method: "cash_at_table" },
  { ago: 377, table: 3, items: [["pasta", 2, 9.0], ["coffee", 1, 2.0]], method: "card_at_table" },
  { ago: 446, table: 5, items: [["fries", 3, 3.25], ["lemonade", 3, 2.5]], method: "cash_at_table" },
  { ago: 512, table: 9, items: [["cake", 4, 4.25], ["coffee", 4, 2.0]], method: "card_at_table" },
];

export function buildPreviewHistory(now, language = "en") {
  const n = NAMES[language] || NAMES.en;
  return HISTORY.map((h, i) => {
    const o = order(now, {
      id: `DEMO-${1036 - i}`, table: h.table, status: "delivered", ago: h.ago,
      preparingAgo: h.ago - 4, readyAgo: h.ago - 16, paid: true,
      items: h.items.map(([key, qty, price], j) => line(`h${i}-${j}`, n[key], qty, price, { itemId: `preview-${key}` })),
    });
    const cash = h.method === "cash_at_table";
    return { ...o, paymentMethod: { id: h.method, label: cash ? "Cash at table" : "Card at table" } };
  });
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
