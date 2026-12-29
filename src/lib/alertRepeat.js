/**
 * alertRepeat — Phase 130.3a. Optional, per-purpose alert repetition.
 *
 * ── THE SETTING ───────────────────────────────────────────────────────────
 * Each of the three alert purposes (New Order, Canceled Order, Staff Call)
 * has its own repeat mode, stored beside its sound in the existing alert
 * records:
 *
 *   kitchen   repeatMode          — New Order
 *             canceledRepeatMode  — Canceled Order
 *   staffCall repeatMode          — Staff Call
 *
 * Exactly three values. The mode is the number of audible plays per event,
 * the first one included:
 *
 *   "once"          one play — what every restaurant had before (default)
 *   "three"         the first play and at most two more
 *   "untilHandled"  keep playing while the event is still waiting
 *                   (shown as "Until Acknowledged" for Canceled Order)
 *
 * A missing or unknown value reads as "once": nothing ever starts repeating
 * because a record was old, hand-edited or damaged.
 *
 * ── THE SCHEDULER ─────────────────────────────────────────────────────────
 * createRepeatScheduler() is the one place that decides WHEN an operational
 * alert sounds. It does not detect events and it does not change them: the
 * screen tells it which events exist (sync), which ones just arrived
 * (admit / observe) and what the SAVED settings are (configure). It owns a
 * single "mixer" — one operational sound at a time — and one timer.
 *
 *   gap       the next sound starts no earlier than 3 000 ms after the
 *             previous one ENDED (end-to-start, never start-to-start). The
 *             end is the voice's real recipe length (alertSound.js), not a
 *             guess. A late timer only ever makes the gap longer.
 *   coalesce  every waiting event of the chosen purpose is covered by one
 *             play, and only those events have that play counted.
 *   priority  a purpose with an event that has never sounded goes first —
 *             Canceled Order before New Order when both do. Otherwise the
 *             purpose that sounded least recently goes next, so an endless
 *             "Until Acknowledged" stream cannot starve new orders, or the
 *             other way round.
 *   budget    snapshotted when an event is admitted. A later mode change
 *             applies to later arrivals — except a change to "once", which
 *             ends every outstanding repeat (never restarting one).
 *   mute      master off or volume 0 stops the purpose's sound and retires
 *             its waiting events; events that arrive while muted are never
 *             replayed later.
 *   retired   an exhausted, handled or muted event can never be admitted
 *             again in this runtime.
 *
 * The clock, the timers and the player are injected, so every rule above is
 * tested with a fake clock (tests/regression/alert-repeat.harness.mjs).
 *
 * ── THE LEDGER ────────────────────────────────────────────────────────────
 * A reload or a lock/unlock must not restart a "3 Times" count, replay a
 * finished alert, or forget an "Until Handled" one. The scheduler keeps its
 * waiting events in a small per-tab, per-restaurant, per-surface record in
 * sessionStorage (createSessionLedger). It never touches settings, orders,
 * calls or cancellation records. A damaged or unreadable ledger is ignored —
 * which can only make an alert quieter, never louder.
 */

import { ALERT_PURPOSE_IDS } from "./alertPurposes.js";

export const REPEAT_MODES = ["once", "three", "untilHandled"];
export const DEFAULT_REPEAT_MODE = "once";
export const REPEAT_GAP_MS = 3000;
/* How long the scheduler waits after being woken before it chooses a sound.
   The Kitchen board learns of a cancellation one render after the orders
   that caused it (the record is written, then read back), so a new order
   and a cancellation from the same poll reach the scheduler a few ms apart.
   This window lets both arrive, so the cancellation can go first. */
export const ADMIT_SETTLE_MS = 150;

/** A stored value, made safe: anything unrecognised is "once". */
export function normalizeRepeatMode(value) {
  return REPEAT_MODES.includes(value) ? value : DEFAULT_REPEAT_MODE;
}

/** Audible plays per event, the first included. */
export function repeatBudget(mode) {
  const m = normalizeRepeatMode(mode);
  if (m === "three") return 3;
  if (m === "untilHandled") return Infinity;
  return 1;
}

/** The user-facing name of a mode for one purpose. */
export function repeatModeLabel(mode, purposeId, t) {
  const m = normalizeRepeatMode(mode);
  if (m === "three") return t("kitchen.repeatThree", "3 Times");
  if (m === "untilHandled") {
    return purposeId === ALERT_PURPOSE_IDS.CANCELED_ORDER
      ? t("kitchen.repeatUntilAcknowledged", "Until Acknowledged")
      : t("kitchen.repeatUntilHandled", "Until Handled");
  }
  return t("kitchen.repeatOnce", "Once");
}

const clamp01 = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
};
const audible = (cfg) => !!cfg && cfg.enabled && cfg.volume > 0;

/**
 * @param {object} o
 * @param {string[]} o.purposes        priority order, highest first
 * @param {(purposeId:string, cfg:object) => ({ok:boolean, durationMs?:number, stop?:()=>void}|null)} o.play
 * @param {() => number} [o.now]       ms clock
 * @param {(fn:Function, ms:number) => any} [o.setTimer]
 * @param {(h:any) => void} [o.clearTimer]
 * @param {number} [o.gapMs]
 * @param {number} [o.settleMs]      wait after a wake before choosing (ADMIT_SETTLE_MS)
 * @param {{load:()=>object|null, save:(state:object)=>void}|null} [o.ledger]
 * @param {number} [o.maxPending]      per purpose
 * @param {number} [o.maxRetired]      per purpose
 * @param {(entry:object)=>void} [o.onTrace]
 */
export function createRepeatScheduler({
  purposes,
  play,
  now = () => Date.now(),
  setTimer = (fn, ms) => setTimeout(fn, ms),
  clearTimer = (h) => clearTimeout(h),
  gapMs = REPEAT_GAP_MS,
  settleMs = ADMIT_SETTLE_MS,
  ledger = null,
  maxPending = 50,
  maxRetired = 400,
  onTrace = null,
}) {
  const order = [...purposes];
  const config = {};
  const pending = {};
  const retired = {};
  const stash = {};
  const synced = {};
  const seen = {};
  const seeded = {};
  const lastPlayedAt = {};
  for (const p of order) {
    pending[p] = new Map();
    retired[p] = new Set();
    stash[p] = new Map();
    synced[p] = false;
    seen[p] = new Set();
    seeded[p] = false;
    lastPlayedAt[p] = -Infinity;
  }

  let current = null;
  let lastEndAt = -Infinity;
  let timer = null;
  let disposed = false;

  /* ── Resume what an earlier page in this tab left waiting ─────────── */
  const saved = (() => { try { return ledger?.load?.() || null; } catch { return null; } })();
  if (saved) {
    for (const p of order) {
      for (const [id, remaining, plays] of saved.events?.[p] || []) {
        stash[p].set(id, { remaining: remaining === -1 ? Infinity : remaining, plays, at: 0 });
      }
    }
    if (Number.isFinite(saved.lastEndAt)) lastEndAt = Math.min(saved.lastEndAt, now());
  }

  const trace = (entry) => { try { onTrace?.(entry); } catch { /* tracing never breaks playback */ } };

  function retire(p, id) {
    pending[p].delete(id);
    retired[p].add(id);
    if (retired[p].size > maxRetired) retired[p].delete(retired[p].values().next().value);
  }

  function persist() {
    if (!ledger) return;
    const events = {};
    let any = false;
    for (const p of order) {
      const rows = [];
      const add = (id, e) => rows.push([id, e.remaining === Infinity ? -1 : e.remaining, e.plays]);
      for (const [id, e] of pending[p]) if (e.remaining > 0) add(id, e);
      if (!synced[p]) for (const [id, e] of stash[p]) if (e.remaining > 0) add(id, e);
      if (rows.length) { events[p] = rows; any = true; }
    }
    try {
      ledger.save(any
        ? { v: 1, savedAt: now(), lastEndAt: Number.isFinite(lastEndAt) ? lastEndAt : null, events }
        : null);
    } catch { /* bookkeeping is best-effort; playback does not depend on it */ }
  }

  function stopCurrent() {
    if (!current) return;
    const c = current;
    current = null;
    clearTimer(c.endTimer);
    try { c.handle.stop?.(); } catch { /* already silent */ }
    lastEndAt = now();
    trace({ t: lastEndAt, purpose: c.purpose, event: "stop" });
  }

  function silence(p) {
    for (const id of [...pending[p].keys()]) retire(p, id);
    stash[p].clear();
    if (current?.purpose === p) stopCurrent();
  }

  function enforceCap(p) {
    if (pending[p].size <= maxPending) return;
    const played = [...pending[p]].filter(([, e]) => e.plays > 0).map(([id]) => id);
    const rest = [...pending[p].keys()].filter((id) => !played.includes(id));
    for (const id of [...played, ...rest]) {
      if (pending[p].size <= maxPending) break;
      retire(p, id);
    }
  }

  function onEnd() {
    if (!current) return;
    const c = current;
    current = null;
    lastEndAt = now();
    trace({ t: lastEndAt, purpose: c.purpose, event: "end" });
    persist();
    pump();
  }

  /* Wake the scheduler shortly rather than at once, so everything one
     detection pass reports — across the renders it takes — is in before a
     sound is chosen: a new order and a cancellation seen in the same poll
     must let the cancellation go first, whichever was reported first. A
     pending gap timer already covers this and is left alone. */
  function kick() {
    if (disposed || current || timer !== null) return;
    timer = setTimer(() => { timer = null; pump(); }, settleMs);
  }

  function pump() {
    if (disposed || current) return;
    if (timer !== null) { clearTimer(timer); timer = null; }
    const waiting = (p) => [...pending[p].values()].some((e) => e.remaining > 0);
    const candidates = order.filter((p) => audible(config[p]) && waiting(p));
    if (candidates.length === 0) return;

    const t = now();
    const dueAt = Number.isFinite(lastEndAt) ? lastEndAt + gapMs : t;
    if (t < dueAt) {
      timer = setTimer(() => { timer = null; pump(); }, dueAt - t);
      return;
    }

    const fresh = candidates.filter((p) => [...pending[p].values()].some((e) => e.plays === 0 && e.remaining > 0));
    const p = fresh.length
      ? fresh[0]
      : [...candidates].sort((a, b) => (lastPlayedAt[a] - lastPlayedAt[b]) || (order.indexOf(a) - order.indexOf(b)))[0];

    const cfg = config[p];
    const covered = [...pending[p]].filter(([, e]) => e.remaining > 0).map(([id]) => id);
    let handle = null;
    try { handle = play(p, cfg); } catch { handle = null; }
    const ok = !!handle?.ok;

    /* Budget is spent on the attempt: a refused or blocked attempt is not
       counted as heard (trace says so), but it is not retried at once
       either — the gap still applies, so there is never a spin or a burst. */
    for (const id of covered) {
      const e = pending[p].get(id);
      if (!e) continue;
      e.remaining -= 1;
      e.plays += 1;
      if (e.remaining <= 0) retire(p, id);
    }
    lastPlayedAt[p] = t;
    const durationMs = ok ? Math.max(0, Math.round(Number(handle.durationMs) || 0)) : 0;
    trace({ t, purpose: p, event: "play", covered, sound: cfg.soundType, volume: cfg.volume, ok, durationMs });

    if (durationMs > 0) {
      current = { purpose: p, covered: new Set(covered), handle, endsAt: t + durationMs, endTimer: null };
      lastEndAt = t + durationMs;
      persist();
      current.endTimer = setTimer(onEnd, durationMs);
    } else {
      lastEndAt = t;
      persist();
      pump();
    }
  }

  const api = {
    /** The SAVED settings of one purpose. Idempotent. Never plays by itself. */
    configure(p, cfg) {
      if (disposed || !pending[p]) return;
      const next = {
        enabled: cfg?.enabled !== false,
        volume: clamp01(cfg?.volume),
        soundType: cfg?.soundType,
        mode: normalizeRepeatMode(cfg?.mode),
      };
      const prev = config[p];
      if (prev && prev.enabled === next.enabled && prev.volume === next.volume &&
          prev.soundType === next.soundType && prev.mode === next.mode) return;
      config[p] = next;
      trace({ t: now(), purpose: p, event: "configure", ...next });
      if (!audible(next)) { silence(p); persist(); kick(); return; }
      if (next.mode === "once") {
        for (const [id, e] of [...pending[p]]) {
          if (e.plays > 0) retire(p, id);
          else e.remaining = Math.min(e.remaining, 1);
        }
        for (const [id, e] of [...stash[p]]) {
          if (e.plays > 0) stash[p].delete(id);
          else e.remaining = Math.min(e.remaining, 1);
        }
      }
      persist();
      kick();
    },

    /** The live set of events that still need attention for one purpose. */
    sync(p, eligibleIds) {
      if (disposed || !pending[p]) return;
      const live = new Set(eligibleIds);
      if (!synced[p]) {
        synced[p] = true;
        const cfg = config[p];
        for (const [id, e] of stash[p]) {
          if (!live.has(id) || !audible(cfg) || e.remaining <= 0) continue;
          if (cfg.mode === "once" && e.plays > 0) continue;
          pending[p].set(id, { ...e, at: now() });
          seen[p].add(id);
        }
        stash[p].clear();
      }
      for (const id of [...pending[p].keys()]) if (!live.has(id)) retire(p, id);
      if (current?.purpose === p && ![...current.covered].some((id) => live.has(id))) stopCurrent();
      persist();
      kick();
    },

    /** Genuinely new events. Returns the ids actually admitted. */
    admit(p, ids) {
      if (disposed || !pending[p]) return [];
      const cfg = config[p];
      if (!audible(cfg)) {
        for (const id of ids) retire(p, id);
        return [];
      }
      const budget = repeatBudget(cfg.mode);
      const added = [];
      for (const id of ids) {
        if (pending[p].has(id) || retired[p].has(id)) continue;
        pending[p].set(id, { remaining: budget, plays: 0, at: now() });
        added.push(id);
      }
      if (added.length) {
        trace({ t: now(), purpose: p, event: "admit", ids: added, mode: cfg.mode });
        enforceCap(p);
        persist();
        kick();
      }
      return added;
    },

    /**
     * The arrival rule the Kitchen board and the Admin layout already used,
     * kept with the runtime so it survives a remount: the FIRST call seeds
     * what is already waiting silently (resuming only what this tab's ledger
     * says was already admitted); later calls admit ids never seen before.
     * Always syncs eligibility. Returns the new arrivals (sounding or not).
     */
    observe(p, eligibleIds) {
      if (disposed || !pending[p]) return [];
      if (!seeded[p]) {
        seeded[p] = true;
        for (const id of eligibleIds) seen[p].add(id);
        api.sync(p, eligibleIds);
        return [];
      }
      const arrived = eligibleIds.filter((id) => !seen[p].has(id));
      for (const id of arrived) seen[p].add(id);
      if (seen[p].size > 2000) seen[p] = new Set(eligibleIds);
      api.sync(p, eligibleIds);
      if (arrived.length) api.admit(p, arrived);
      return arrived;
    },

    /** Stop everything this runtime owns. The ledger keeps what is waiting. */
    dispose() {
      if (disposed) return;
      stopCurrent();
      persist();
      disposed = true;
      if (timer !== null) { clearTimer(timer); timer = null; }
    },

    /** For tests and diagnostics only. */
    inspect() {
      const out = { playing: current ? { purpose: current.purpose, covered: [...current.covered], endsAt: current.endsAt } : null, lastEndAt, timer: timer !== null, disposed, purposes: {} };
      for (const p of order) {
        out.purposes[p] = {
          config: config[p] || null,
          pending: [...pending[p]].map(([id, e]) => ({ id, remaining: e.remaining, plays: e.plays })),
          retired: retired[p].size,
          stash: stash[p].size,
        };
      }
      return out;
    },
  };
  return api;
}

/* ── Ledger ───────────────────────────────────────────────────────────── */

const LEDGER_MAX_AGE_MS = 12 * 60 * 60 * 1000;

function validLedger(state, nowMs) {
  if (!state || typeof state !== "object" || state.v !== 1) return null;
  if (!Number.isFinite(state.savedAt) || nowMs - state.savedAt > LEDGER_MAX_AGE_MS || state.savedAt - nowMs > 60000) return null;
  if (!state.events || typeof state.events !== "object" || Array.isArray(state.events)) return null;
  const events = {};
  for (const [p, rows] of Object.entries(state.events)) {
    if (!Array.isArray(rows)) return null;
    const clean = [];
    for (const row of rows.slice(0, 50)) {
      if (!Array.isArray(row) || row.length !== 3) return null;
      const [id, remaining, plays] = row;
      if (typeof id !== "string" || !id || id.length > 200) return null;
      if (!Number.isInteger(remaining) || (remaining !== -1 && (remaining < 1 || remaining > 3))) return null;
      if (!Number.isInteger(plays) || plays < 0 || plays > 100000) return null;
      clean.push([id, remaining, plays]);
    }
    events[p] = clean;
  }
  const lastEndAt = state.lastEndAt === null ? null : Number(state.lastEndAt);
  if (lastEndAt !== null && !Number.isFinite(lastEndAt)) return null;
  return { v: 1, savedAt: state.savedAt, lastEndAt, events };
}

/**
 * The per-tab bookkeeping record. Separate from every business record:
 * `pro_order_alert_repeat:<surface>:<slug>` in sessionStorage.
 *
 * @param {string} key
 * @param {Storage|null} [storage]
 * @param {() => number} [now]
 */
export function createSessionLedger(key, storage = typeof sessionStorage !== "undefined" ? sessionStorage : null, now = () => Date.now()) {
  return {
    load() {
      if (!storage) return null;
      try {
        const raw = storage.getItem(key);
        if (!raw) return null;
        const state = validLedger(JSON.parse(raw), now());
        if (!state) storage.removeItem(key);
        return state;
      } catch {
        return null;
      }
    },
    save(state) {
      if (!storage) return;
      try {
        if (state) storage.setItem(key, JSON.stringify(state));
        else storage.removeItem(key);
      } catch {
        /* unavailable or full: in-memory only for this page */
      }
    },
  };
}

export const ALERT_REPEAT_LEDGER_PREFIX = "pro_order_alert_repeat";
