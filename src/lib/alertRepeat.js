/**
 * alertRepeat — Phase 130.3a / 130.3b. Optional, per-purpose alert repetition.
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
 * Exactly three values. The mode is the number of DELIVERED sounds per
 * event, the first one included:
 *
 *   "once"          one sound — what every restaurant had before (default)
 *   "three"         the first sound and at most two more
 *   "untilHandled"  keep sounding while the event is still waiting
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
 * single "mixer" — one operational sound at a time.
 *
 * Phase 130.3b — every sound is an ATTEMPT with an explicit outcome, reported
 * by the player through two callbacks (see `play` below):
 *
 *   requested  play() was called for a reserved cohort of event ids. Nothing
 *              is counted yet. Only one attempt is ever in flight.
 *   started    onStarted(): the tones were really scheduled on a RUNNING
 *              audio context. This — and only this — spends one delivery
 *              from every cohort id that is still waiting, and is written to
 *              the ledger once. (Web Audio cannot tell whether anyone heard
 *              it: speaker, device volume and the room are out of reach. A
 *              start is "delivered to the audio system", never "heard".)
 *   ended      onEnded() after a start: the real end of the sound (its last
 *              node stopped, or the audible end of a stop fade). The 3 000 ms
 *              silence is measured from here — never from a nominal length
 *              counted from when play() was called.
 *   failed     refused, blocked, suspended, timed out or failed to build
 *              before any tone was scheduled. Nothing is spent, the events
 *              keep their full entitlement, and the next attempt waits on a
 *              bounded back-off (3 s, 6 s, 12 s, 30 s, then every 60 s) or on
 *              a recovery signal (audioMayBeReady: a user gesture, or the
 *              context running again), at most one per second. A gesture is
 *              never an acknowledgement: it only allows one more attempt, for
 *              whatever is STILL eligible at that moment.
 *
 *   gap       the next sound starts no earlier than 3 000 ms after the
 *              previous one actually ended. A late timer only ever makes the
 *              gap longer; there is never a catch-up burst.
 *   coalesce  every waiting event of the chosen purpose is covered by one
 *              sound; an event that arrives after an attempt was requested
 *              waits for the next one and is not counted by it.
 *   fairness  among the purposes with something waiting, the one served
 *              least recently in the current busy stretch goes next; ties go
 *              to the priority order (Canceled Order before New Order). So a
 *              new order and a cancellation found together put the
 *              cancellation first, and while both stay busy they strictly
 *              alternate: neither can be passed over by more than one sound
 *              of the other, however fast new events keep arriving. A
 *              sounding alert is never cut off to make room for another.
 *   budget    snapshotted when an event is admitted. A later mode change
 *              applies to later arrivals — except a change to "once", which
 *              ends every outstanding repeat (never restarting one).
 *   mute      master off or volume 0 stops the purpose's sound and retires
 *              its waiting events; events that arrive while muted are never
 *              replayed later.
 *   retired   an exhausted, handled or muted event can never be admitted
 *              again in this runtime. Every waiting event is kept, however
 *              many there are: none is ever dropped to satisfy a size limit.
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
 * which can only make an alert quieter, never louder. If the browser refuses
 * to store it, the scheduler keeps working in memory and removes any older
 * copy, so a reload can never resume from a stale, larger count.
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
/* A requested sound that has neither started nor failed by now is given up
   (and stopped), uncounted. The live player gives up on its own much sooner;
   this is the scheduler's own guarantee that nothing stays "in flight". */
export const START_TIMEOUT_MS = 1500;
/* A started sound that has not reported its end by its expected length plus
   this is silenced by the scheduler, which then counts the end from there. */
export const END_GRACE_MS = 2000;
/* Waits after consecutive failed attempts (no tone scheduled), last repeats. */
export const RETRY_BACKOFF_MS = [3000, 6000, 12000, 30000, 60000];
/* At most one recovery-signalled attempt per this many ms. */
export const RECOVERY_MIN_MS = 1000;

/** A stored value, made safe: anything unrecognised is "once". */
export function normalizeRepeatMode(value) {
  return REPEAT_MODES.includes(value) ? value : DEFAULT_REPEAT_MODE;
}

/** Delivered sounds per event, the first included. */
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
 * @param {(purposeId:string, cfg:object, hooks:{onStarted:(info?:{durationMs?:number})=>void, onEnded:(info?:{started?:boolean, reason?:string})=>void})
 *          => ({ok:true, durationMs?:number, stop?:()=>number|void}|{ok:false, reason?:string}|null)} o.play
 *        Returns a handle (or a refusal). The handle must later call
 *        hooks.onStarted once its tones are really scheduled, and
 *        hooks.onEnded once it is over — started or not. Either may be
 *        called synchronously from inside play(). stop() silences only this
 *        handle's own sound and may return the ms its fade still sounds.
 * @param {() => number} [o.now]       ms clock
 * @param {(fn:Function, ms:number) => any} [o.setTimer]
 * @param {(h:any) => void} [o.clearTimer]
 * @param {number} [o.gapMs]
 * @param {number} [o.settleMs]        wait after a wake before choosing (ADMIT_SETTLE_MS)
 * @param {number} [o.startTimeoutMs]
 * @param {number} [o.endGraceMs]
 * @param {number[]} [o.backoffMs]
 * @param {{load:()=>object|null, save:(state:object|null)=>boolean|void}|null} [o.ledger]
 * @param {number} [o.maxRetired]      per purpose; ids still eligible are never forgotten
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
  startTimeoutMs = START_TIMEOUT_MS,
  endGraceMs = END_GRACE_MS,
  backoffMs = RETRY_BACKOFF_MS,
  ledger = null,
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
  const live = {};
  const served = {};
  for (const p of order) {
    pending[p] = new Map();
    retired[p] = new Set();
    stash[p] = new Map();
    synced[p] = false;
    seen[p] = new Set();
    seeded[p] = false;
    live[p] = null;
    served[p] = -Infinity;
  }

  /** The one attempt in flight: {token, purpose, cohort, handle, phase, estEnd, guard}. */
  let current = null;
  let tokens = 0;
  let serial = 0;
  let lastEndAt = -Infinity;
  let timer = null;
  let disposed = false;
  let failures = 0;
  let retryAt = -Infinity;
  let lastRecoveryAt = -Infinity;
  let ledgerOk = true;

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
  const waiting = (p) => { for (const e of pending[p].values()) if (e.remaining > 0) return true; return false; };

  function retire(p, id) {
    pending[p].delete(id);
    retired[p].add(id);
    if (retired[p].size <= maxRetired) return;
    /* Forget the oldest settled ids first — never one the screen still
       reports as eligible, which could otherwise come back as "new". */
    for (const old of retired[p]) {
      if (retired[p].size <= maxRetired) break;
      if (!live[p]?.has(old)) retired[p].delete(old);
    }
  }

  function persist() {
    if (!ledger) return;
    const events = {};
    let any = false;
    for (const p of order) {
      const rows = [];
      const add = (id, e) => rows.push([id, e.remaining === Infinity ? -1 : e.remaining, e.plays]);
      for (const [id, e] of pending[p]) if (e.remaining > 0) add(id, e);
      if (!synced[p]) for (const [id, e] of stash[p]) if (e.remaining > 0 && !pending[p].has(id)) add(id, e);
      if (rows.length) { events[p] = rows; any = true; }
    }
    /* While a sound is playing its end is not known yet; the expected end is
       stored so a reload mid-sound waits at least as long as it should. */
    const endForLedger = current?.phase === "sounding" ? Math.max(lastEndAt, current.estEnd) : lastEndAt;
    let ok = true;
    try {
      ok = ledger.save(any
        ? { v: 1, savedAt: now(), lastEndAt: Number.isFinite(endForLedger) ? endForLedger : null, events }
        : null) !== false;
    } catch { ok = false; }
    if (ok !== ledgerOk) {
      ledgerOk = ok;
      trace({ t: now(), event: ok ? "ledger-ok" : "ledger-unavailable" });
    }
  }

  function stopHandle(a) {
    try {
      const tail = Number(a.handle?.stop?.());
      return Number.isFinite(tail) && tail > 0 ? tail : 0;
    } catch {
      return 0;
    }
  }

  /** Stop the attempt in flight. A started sound sets the gap from the
      audible end of its fade; a sound that never started spends nothing. */
  function stopCurrent(reason) {
    if (!current) return;
    const a = current;
    current = null;
    clearTimer(a.guard);
    const tail = stopHandle(a);
    if (a.phase === "sounding") {
      lastEndAt = now() + tail;
      trace({ t: now(), purpose: a.purpose, event: "stop", reason, endAt: lastEndAt });
    } else {
      trace({ t: now(), purpose: a.purpose, event: "cancel", reason });
    }
  }

  function silence(p) {
    for (const id of [...pending[p].keys()]) retire(p, id);
    stash[p].clear();
    if (current?.purpose === p) stopCurrent("muted");
  }

  /* Wake the scheduler shortly rather than at once, so everything one
     detection pass reports — across the renders it takes — is in before a
     sound is chosen: a new order and a cancellation seen in the same poll
     must let the cancellation go first, whichever was reported first. A
     pending gap or retry timer already covers this and is left alone. */
  function kick() {
    if (disposed || current || timer !== null) return;
    timer = setTimer(() => { timer = null; pump(); }, settleMs);
  }

  function pump() {
    if (disposed || current) return;
    if (timer !== null) { clearTimer(timer); timer = null; }
    const candidates = order.filter((p) => audible(config[p]) && waiting(p));
    if (candidates.length === 0) {
      /* Nothing waiting: the busy stretch is over, and with it the
         alternation. The next simultaneous arrivals start from priority. */
      for (const p of order) served[p] = -Infinity;
      return;
    }

    const t = now();
    const dueAt = Math.max(Number.isFinite(lastEndAt) ? lastEndAt + gapMs : t, retryAt);
    if (t < dueAt) {
      timer = setTimer(() => { timer = null; pump(); }, dueAt - t);
      return;
    }

    /* Least recently served first; ties keep the priority order. */
    let p = candidates[0];
    for (const q of candidates) if (served[q] < served[p]) p = q;

    const cfg = config[p];
    const cohort = new Set();
    for (const [id, e] of pending[p]) if (e.remaining > 0) cohort.add(id);
    const a = { token: ++tokens, purpose: p, cohort, handle: null, phase: "requested", estEnd: t, guard: null };
    current = a;
    trace({ t, purpose: p, event: "attempt", covered: [...cohort], sound: cfg.soundType, volume: cfg.volume });

    let handle = null;
    try {
      handle = play(p, { ...cfg }, {
        onStarted: (info) => started(a, info),
        onEnded: (info) => ended(a, info),
      });
    } catch {
      handle = null;
    }
    a.handle = handle;
    if (current !== a) return; // it already ended or failed from inside play()
    if (!handle || handle.ok !== true) {
      fail(a, handle?.reason || "unavailable");
      return;
    }
    if (a.phase === "requested") {
      a.guard = setTimer(() => {
        if (current !== a || a.phase !== "requested") return;
        stopHandle(a);
        fail(a, "timeout");
      }, startTimeoutMs);
    }
  }

  function started(a, info) {
    if (current === a && a.phase !== "requested") return; // a repeated callback
    if (disposed || current !== a) {
      /* Too late: this attempt was stopped, failed or replaced. Whatever it
         might have scheduled must not sound over anything else. */
      if (a.handle) stopHandle(a);
      return;
    }
    clearTimer(a.guard);
    a.guard = null;
    a.phase = "sounding";
    const t = now();
    const p = a.purpose;
    const est = Math.max(0, Math.round(Number(info?.durationMs ?? a.handle?.durationMs) || 0));
    a.estEnd = t + est;

    /* The delivery is counted now, once, for the cohort ids still waiting. */
    const charged = [];
    for (const id of a.cohort) {
      const e = pending[p].get(id);
      if (!e || e.remaining <= 0) continue;
      e.remaining -= 1;
      e.plays += 1;
      charged.push(id);
      if (e.remaining <= 0) retire(p, id);
    }
    failures = 0;
    retryAt = -Infinity;
    served[p] = ++serial;
    persist();
    const cfg = config[p] || {};
    trace({ t, purpose: p, event: "play", covered: charged, sound: cfg.soundType, volume: cfg.volume, ok: true, durationMs: est });

    a.guard = setTimer(() => {
      if (current !== a) return;
      const tail = stopHandle(a);
      finish(a, now() + tail, "overrun");
    }, est + endGraceMs);
  }

  function ended(a, info) {
    if (disposed || current !== a) return;
    if (a.phase === "requested") {
      fail(a, info?.reason || "not-started");
      return;
    }
    finish(a, now(), info?.reason || "completed");
  }

  function finish(a, endAt, reason) {
    clearTimer(a.guard);
    current = null;
    lastEndAt = endAt;
    trace({ t: now(), purpose: a.purpose, event: "end", reason, endAt });
    persist();
    pump();
  }

  function fail(a, reason) {
    clearTimer(a.guard);
    current = null;
    failures += 1;
    const wait = backoffMs[Math.min(failures, backoffMs.length) - 1] ?? REPEAT_GAP_MS;
    retryAt = now() + wait;
    trace({ t: now(), purpose: a.purpose, event: "fail", reason, ok: false, retryAt });
    pump();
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
      const liveSet = new Set(eligibleIds);
      live[p] = liveSet;
      if (!synced[p]) {
        synced[p] = true;
        const cfg = config[p];
        for (const [id, e] of stash[p]) {
          if (!liveSet.has(id) || !audible(cfg) || e.remaining <= 0) continue;
          if (cfg.mode === "once" && e.plays > 0) continue;
          pending[p].set(id, { ...e, at: now() });
          seen[p].add(id);
        }
        stash[p].clear();
      }
      for (const id of [...pending[p].keys()]) if (!liveSet.has(id)) retire(p, id);
      if (current?.purpose === p && ![...current.cohort].some((id) => liveSet.has(id))) stopCurrent("handled");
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

    /**
     * A sign that audio may work again after a failed attempt: a user
     * gesture in this tab, or the audio context reporting "running". It
     * changes no event; it only lets the next attempt happen now (still
     * after the 3 s gap) instead of at the end of its back-off. Ignored when
     * nothing failed, and at most once per RECOVERY_MIN_MS.
     */
    audioMayBeReady() {
      if (disposed || failures === 0) return false;
      const t = now();
      if (t - lastRecoveryAt < RECOVERY_MIN_MS) return false;
      lastRecoveryAt = t;
      retryAt = t;
      trace({ t, event: "recovery" });
      if (timer !== null) { clearTimer(timer); timer = null; }
      kick();
      return true;
    },

    /** Stop everything this runtime owns. The ledger keeps what is waiting. */
    dispose() {
      if (disposed) return;
      stopCurrent("dispose");
      persist();
      disposed = true;
      if (timer !== null) { clearTimer(timer); timer = null; }
    },

    /** For tests and diagnostics only. */
    inspect() {
      const out = {
        playing: current ? { purpose: current.purpose, phase: current.phase, covered: [...current.cohort], estEnd: current.estEnd } : null,
        lastEndAt, timer: timer !== null, disposed, failures, retryAt, ledgerOk, purposes: {},
      };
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
/* Not a cap on waiting events — a sanity bound on a record far larger than
   any restaurant produces, which can only be damage. Such a record is
   ignored whole (quieter, never louder), like any other damaged one. */
const LEDGER_MAX_ROWS = 20000;

function validLedger(state, nowMs) {
  if (!state || typeof state !== "object" || state.v !== 1) return null;
  if (!Number.isFinite(state.savedAt) || nowMs - state.savedAt > LEDGER_MAX_AGE_MS || state.savedAt - nowMs > 60000) return null;
  if (!state.events || typeof state.events !== "object" || Array.isArray(state.events)) return null;
  const events = {};
  for (const [p, rows] of Object.entries(state.events)) {
    if (!Array.isArray(rows) || rows.length > LEDGER_MAX_ROWS) return null;
    const clean = [];
    const ids = new Set();
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 3) return null;
      const [id, remaining, plays] = row;
      if (typeof id !== "string" || !id || id.length > 200) return null;
      if (!Number.isInteger(remaining) || (remaining !== -1 && (remaining < 1 || remaining > 3))) return null;
      if (!Number.isInteger(plays) || plays < 0 || plays > 100000) return null;
      if (ids.has(id)) continue;
      ids.add(id);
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
 * save() returns false when the browser would not store it. It then removes
 * the previous copy, so a later reload finds nothing rather than an older,
 * larger count; repetition carries on in memory for this page.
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
      if (!storage) return false;
      try {
        if (state) storage.setItem(key, JSON.stringify(state));
        else storage.removeItem(key);
        return true;
      } catch {
        try { storage.removeItem(key); } catch { /* unavailable altogether */ }
        return false;
      }
    },
  };
}

export const ALERT_REPEAT_LEDGER_PREFIX = "pro_order_alert_repeat";
