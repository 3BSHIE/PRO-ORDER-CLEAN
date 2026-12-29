// Phase 130.3a — Smart alert repetition regression checks.
//
// Deterministic and browser-free. The scheduler is driven by a fake clock
// and a fake player, so every timing rule is checked to the millisecond
// without waiting and without sound:
//
//   · modes: exactly once / three / untilHandled, unknown → once, labels
//   · stored settings: legacy records read as Once, invalid values read as
//     Once, the repeat fields save through the checked patch, dirty state
//   · scheduler: per-purpose budgets, a 3 000 ms gap measured from the END
//     of the previous sound, coalescing, one sound at a time, cancellation
//     first, fair alternation (no starvation), handling stops a repeat,
//     master off / volume 0 cancel with no burst on unmute, switching to
//     Once ends outstanding repeats, saved sound and volume used, silent
//     first pass, dispose, refused plays never spin
//   · ledger: reload keeps a 3 Times count, never replays an exhausted
//     alert, resumes Until, ignores damaged / expired / other-restaurant
//     records, never bursts to catch up
//   · audio: volume 0 creates no context and schedules nothing; a live
//     alert is stoppable, reports its real length, defers auditions and
//     ends any audition; a resume that never lands cannot wedge it; all 20
//     voices schedule exactly as at b46b818
//   · runtime registry: a remount reuses the runtime, the last release
//     disposes it
//   · source checks on the screens and the Alerts controls
//
//   node tests/regression/alert-repeat.harness.mjs [--root <dir>]
// Exit code: 0 when every check passes, 1 when any fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const src = (p) => path.join(repoRoot, p);
let fresh = 0;
const load = (p, isolate = false) =>
  import(pathToFileURL(src(p)).href + (isolate ? `?fresh=${++fresh}` : "")).catch((e) => ({ __error: e }));
const read = (p) => { try { return readFileSync(src(p), "utf8"); } catch { return ""; } };
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

let pass = 0, fail = 0;
const failures = [];
let current = "";
function section(t) { current = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  if (cond) pass++; else { fail++; failures.push(`[${current}] ${name}`); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}

/* ── Environment ─────────────────────────────────────────────────────── */
class MemStorage {
  constructor() { this.m = new Map(); this.failAll = false; }
  getItem(k) { if (this.failAll) throw new Error("SecurityError"); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) { if (this.failAll) throw new Error("QuotaExceededError"); this.m.set(k, String(v)); }
  removeItem(k) { if (this.failAll) throw new Error("SecurityError"); this.m.delete(k); }
  clear() { this.m.clear(); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
globalThis.localStorage = new MemStorage();
globalThis.sessionStorage = new MemStorage();
globalThis.window = new EventTarget();
if (typeof globalThis.CustomEvent === "undefined") {
  globalThis.CustomEvent = class extends Event { constructor(t, o) { super(t); this.detail = o?.detail; } };
}

/* A fake clock: timers fire in time order, optionally late. */
function makeClock({ start = 1_000_000, lag = 0 } = {}) {
  let t = start, seq = 0;
  const timers = new Map();
  return {
    now: () => t,
    setTimer: (fn, ms) => { const id = ++seq; timers.set(id, { at: t + Math.max(0, ms) + lag, fn, id }); return id; },
    clearTimer: (id) => { timers.delete(id); },
    advance(ms) {
      const end = t + ms;
      for (let guard = 0; guard < 100000; guard++) {
        let next = null;
        for (const x of timers.values()) if (x.at <= end && (!next || x.at < next.at || (x.at === next.at && x.id < next.id))) next = x;
        if (!next) break;
        timers.delete(next.id);
        t = Math.max(t, next.at);
        next.fn();
      }
      t = end;
    },
    pending: () => timers.size,
  };
}

/* A fake player: records every play and notices any overlap. */
function makePlayer(clock, { dur = 1000, ok = true } = {}) {
  const calls = [];
  let overlap = 0;
  const play = (p, cfg) => {
    const busy = calls.some((c) => c.ok && !c.h.stopped && clock.now() < c.end);
    if (busy) overlap++;
    const h = { ok, durationMs: dur, stopped: false, stop() { h.stopped = true; } };
    calls.push({ p, at: clock.now(), sound: cfg.soundType, volume: cfg.volume, h, end: clock.now() + dur, ok });
    return ok ? h : { ok: false, reason: "blocked" };
  };
  return { play, calls, get overlap() { return overlap; } };
}

const R = await load("src/lib/alertRepeat.js");
const AP = await load("src/lib/alertPurposes.js");
const N = AP.ALERT_PURPOSE_IDS?.NEW_ORDER ?? "newOrder";
const C = AP.ALERT_PURPOSE_IDS?.CANCELED_ORDER ?? "canceledOrder";
const S = AP.ALERT_PURPOSE_IDS?.STAFF_CALL ?? "staffCall";
const on = (mode, extra = {}) => ({ enabled: true, volume: 0.8, soundType: "bell", mode, ...extra });
const haveR = !R.__error && typeof R.createRepeatScheduler === "function";

function mk(o = {}) {
  const clock = o.clock || makeClock(o);
  const player = o.player || makePlayer(clock, o);
  const trace = [];
  const s = R.createRepeatScheduler({
    purposes: o.purposes || [C, N],
    play: player.play,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    ledger: o.ledger || null,
    settleMs: o.settleMs ?? 0,
    maxPending: o.maxPending,
    onTrace: (e) => trace.push(e),
  });
  return { s, clock, player, trace, rel: () => player.calls.map((c) => c.at - (o.start ?? 1_000_000)) };
}

/* ══ 1. Modes ════════════════════════════════════════════════════════════ */
section("repeat modes");
check("alertRepeat.js loads with the scheduler", haveR, R.__error ? String(R.__error) : "missing createRepeatScheduler");
if (haveR) {
  check("exactly three modes, in order", JSON.stringify(R.REPEAT_MODES) === JSON.stringify(["once", "three", "untilHandled"]), R.REPEAT_MODES);
  check("default is once", R.DEFAULT_REPEAT_MODE === "once");
  check("the gap is a fixed 3 000 ms", R.REPEAT_GAP_MS === 3000);
  check("unknown, missing and damaged values read as once",
    [undefined, null, "", "forever", 3, "Three", {}, "untilhandled"].every((v) => R.normalizeRepeatMode(v) === "once"));
  check("valid values survive", ["once", "three", "untilHandled"].every((v) => R.normalizeRepeatMode(v) === v));
  check("budgets are 1 / 3 / unlimited", R.repeatBudget("once") === 1 && R.repeatBudget("three") === 3 && R.repeatBudget("untilHandled") === Infinity && R.repeatBudget("junk") === 1);
  const t = (k, f) => f;
  check("labels: Once / 3 Times / Until Handled", R.repeatModeLabel("once", N, t) === "Once" && R.repeatModeLabel("three", N, t) === "3 Times" && R.repeatModeLabel("untilHandled", N, t) === "Until Handled" && R.repeatModeLabel("untilHandled", S, t) === "Until Handled");
  check("Canceled Order reads Until Acknowledged", R.repeatModeLabel("untilHandled", C, t) === "Until Acknowledged");
}

/* ══ 2. Stored settings ══════════════════════════════════════════════════ */
section("stored settings");
const KA = await load("src/lib/kitchenAlertData.js");
const SA = await load("src/lib/staffCallAlertData.js");
const SS = await load("src/lib/settingsSave.js");
if (KA.__error || SA.__error || SS.__error) {
  check("alert data modules load", false, String(KA.__error || SA.__error || SS.__error));
} else {
  const slug = "qa-repeat";
  localStorage.clear();
  const k0 = KA.getKitchenAlertSettings(slug);
  const s0 = SA.getStaffCallAlertSettings(slug);
  check("no record: kitchen repeat fields are once", k0.repeatMode === "once" && k0.canceledRepeatMode === "once", k0);
  check("no record: staff repeat field is once", s0.repeatMode === "once", s0);
  const kKey = [...Array(0)].length; void kKey;
  /* A legacy record (pre-130.3a) has no repeat fields at all. */
  KA.saveKitchenAlertPatch(slug, { volume: 0.6 });
  const legacyKey = [...localStorage.m.keys()].find((k) => k.includes(slug) && !k.includes("staff"));
  const legacy = JSON.parse(localStorage.getItem(legacyKey));
  delete legacy.repeatMode; delete legacy.canceledRepeatMode;
  localStorage.setItem(legacyKey, JSON.stringify(legacy));
  const k1 = KA.getKitchenAlertSettings(slug);
  check("legacy record reads as once and is not rewritten by reading", k1.repeatMode === "once" && k1.canceledRepeatMode === "once" && !("repeatMode" in JSON.parse(localStorage.getItem(legacyKey))));
  localStorage.setItem(legacyKey, JSON.stringify({ ...legacy, repeatMode: "forever", canceledRepeatMode: 7 }));
  const k2 = KA.getKitchenAlertSettings(slug);
  check("invalid stored values read as once", k2.repeatMode === "once" && k2.canceledRepeatMode === "once");
  const r1 = KA.saveKitchenAlertPatch(slug, { repeatMode: "three", canceledRepeatMode: "untilHandled" });
  const k3 = KA.getKitchenAlertSettings(slug);
  check("kitchen repeat fields save through the checked patch", r1.ok && k3.repeatMode === "three" && k3.canceledRepeatMode === "untilHandled", r1);
  check("other kitchen fields untouched by a repeat save", k3.volume === 0.6 && k3.soundType === k0.soundType);
  const r2 = KA.saveKitchenAlertPatch(slug, { repeatMode: "bogus" });
  check("a bogus value saves as once, never as itself", r2.ok && JSON.parse(localStorage.getItem(legacyKey)).repeatMode === "once");
  const r3 = SA.saveStaffCallAlertPatch(slug, { repeatMode: "untilHandled" });
  check("staff repeat field saves", r3.ok && SA.getStaffCallAlertSettings(slug).repeatMode === "untilHandled", r3);
  check("staff and kitchen stay independent", KA.getKitchenAlertSettings(slug).canceledRepeatMode === "untilHandled" && KA.getKitchenAlertSettings(slug).repeatMode === "once");
  check("settings save tracks the repeat fields", SS.KITCHEN_ALERT_FIELDS.includes("repeatMode") && SS.KITCHEN_ALERT_FIELDS.includes("canceledRepeatMode") && SS.STAFF_ALERT_FIELDS.includes("repeatMode"));
  const base = { soundEnabled: true, soundType: "bell", canceledSoundType: "beep", volume: 0.8, repeatMode: "once", canceledRepeatMode: "once" };
  const dirty = SS.alertPatch({ ...base, canceledRepeatMode: "three" }, base, SS.KITCHEN_ALERT_FIELDS);
  check("changing Repeat makes the draft dirty with only that field", dirty && JSON.stringify(Object.keys(dirty)) === JSON.stringify(["canceledRepeatMode"]), dirty);
  const clean = SS.alertPatch({ ...base }, base, SS.KITCHEN_ALERT_FIELDS);
  check("an unchanged draft is clean", !clean || Object.keys(clean).length === 0, clean);
  localStorage.clear();
}

/* ══ 3. Scheduler ════════════════════════════════════════════════════════ */
if (haveR) {
  section("scheduler: budgets and the gap");
  {
    const { s, clock, player, rel } = mk();
    s.configure(N, on("once"));
    s.admit(N, ["a"]);
    clock.advance(120000);
    check("Once plays exactly once", player.calls.length === 1, rel());
  }
  {
    const { s, clock, rel } = mk();
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(120000);
    check("3 Times plays at 0, 4000, 8000 (1 000 ms sound + 3 000 ms gap) and stops", JSON.stringify(rel()) === "[0,4000,8000]", rel());
  }
  {
    const { s, clock, rel, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(20000);
    check("Until Handled keeps going every end + 3 000 ms", JSON.stringify(rel()) === "[0,4000,8000,12000,16000,20000]", rel());
    clock.advance(500);
    s.sync(N, []);
    check("handling during a sound stops that sound at once", player.calls.at(-1).h.stopped === true);
    clock.advance(60000);
    check("…and nothing plays after handling", player.calls.length === 6, rel());
  }
  {
    const { s, clock, rel } = mk({ dur: 2500 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(60000);
    check("the gap is end-to-start: a 2 500 ms sound repeats at 5 500 ms", JSON.stringify(rel()) === "[0,5500,11000]", rel());
  }
  {
    const { s, clock, trace } = mk({ lag: 450 });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(40000);
    const ends = trace.filter((e) => e.event === "end").map((e) => e.t);
    const plays = trace.filter((e) => e.event === "play").map((e) => e.t);
    const gaps = plays.slice(1).map((p, i) => p - ends[i]);
    check("late timers only ever lengthen the gap (never < 3 000 ms)", gaps.length > 3 && gaps.every((g) => g >= 3000), gaps);
  }

  section("scheduler: coalescing, one at a time");
  {
    const { s, clock, trace, player } = mk();
    s.configure(N, on("three"));
    s.admit(N, ["a", "b"]);
    clock.advance(500);
    s.admit(N, ["c"]);
    clock.advance(60000);
    const plays = trace.filter((e) => e.event === "play");
    check("two orders in one cycle share each sound", JSON.stringify(plays[0].covered) === '["a","b"]', plays[0].covered);
    check("an arrival mid-sound waits for the gap, then joins", plays[1].t - plays[0].t === 4000 && plays[1].covered.includes("c"), plays.map((p) => [p.t, p.covered]));
    const count = (id) => plays.filter((p) => p.covered.includes(id)).length;
    check("each order is counted exactly three times", count("a") === 3 && count("b") === 3 && count("c") === 3, { a: count("a"), c: count("c") });
    check("total plays 4, never overlapping", plays.length === 4 && player.overlap === 0, { n: plays.length, overlap: player.overlap });
  }

  section("scheduler: priority and fairness");
  {
    const { s, clock, player } = mk();
    s.configure(N, on("three"));
    s.configure(C, on("three", { soundType: "beep" }));
    s.admit(N, ["n1"]); // the board's new-order effect runs first…
    s.admit(C, ["c1"]); // …and the cancellation effect second, same commit
    clock.advance(0);
    check("a new cancellation goes before a new order seen in the same pass", player.calls[0]?.p === C, player.calls.map((c) => c.p));
    clock.advance(4000);
    check("the new order follows after the gap", player.calls[1]?.p === N && player.calls[1].at - player.calls[0].at === 4000);
  }
  {
    /* As on the real board: the cancellation is reported one render (a few
       ms) after the new order from the same poll. */
    const { s, clock, player } = mk({ settleMs: R.ADMIT_SETTLE_MS });
    s.configure(N, on("three"));
    s.configure(C, on("three", { soundType: "beep" }));
    s.admit(N, ["n1"]);
    clock.advance(40);
    s.admit(C, ["c1"]);
    clock.advance(200);
    check("…also when the cancellation is reported a render later", player.calls[0]?.p === C && player.calls[0].at - 1_000_000 === R.ADMIT_SETTLE_MS, player.calls.map((c) => [c.p, c.at - 1_000_000]));
    check("the settle window is short (≤ 250 ms)", R.ADMIT_SETTLE_MS > 0 && R.ADMIT_SETTLE_MS <= 250);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.configure(C, on("untilHandled", { soundType: "beep" }));
    s.admit(C, ["c1"]);
    s.admit(N, ["n1"]);
    clock.advance(4000 * 7);
    const seq = player.calls.map((c) => c.p[0]).join("");
    check("two Until streams alternate — neither starves", seq.startsWith("cncncnc"), seq);
    check("one operational sound at a time", player.overlap === 0);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("once"));
    s.configure(C, on("untilHandled", { soundType: "beep" }));
    s.admit(C, ["c1"]);
    clock.advance(10000);
    s.admit(N, ["n9"]);
    clock.advance(4000);
    const after = player.calls.filter((c) => c.at > 1_000_000 + 10000).map((c) => c.p);
    check("a fresh order is next even while a cancellation keeps repeating", after[0] === N, after);
  }

  section("scheduler: master off, volume 0, mode changes");
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(500);
    s.configure(N, on("untilHandled", { enabled: false }));
    check("master off stops the sound in flight", player.calls[0].h.stopped === true);
    clock.advance(30000);
    s.configure(N, on("untilHandled"));
    clock.advance(30000);
    check("…cancels the repeat, and turning it back on plays nothing (no burst)", player.calls.length === 1, player.calls.length);
    s.configure(N, on("untilHandled", { enabled: false }));
    s.admit(N, ["b"]);
    s.configure(N, on("untilHandled"));
    clock.advance(30000);
    check("an order that arrived while off is never played later", player.calls.length === 1);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(200);
    s.configure(N, on("three", { volume: 0 }));
    clock.advance(30000);
    s.configure(N, on("three", { volume: 0.7 }));
    clock.advance(30000);
    check("volume 0 cancels like master off, no burst on unmute", player.calls.length === 1 && player.calls[0].h.stopped, player.calls.length);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(1500);
    s.configure(N, on("once"));
    clock.advance(30000);
    check("switching to Once ends outstanding repeats", player.calls.length === 1, player.calls.length);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    s.configure(N, on("once"));
    clock.advance(30000);
    check("an order admitted then switched to Once before its first sound plays once", player.calls.length === 1);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(1500);
    s.configure(N, on("three"));
    clock.advance(16000);
    check("the mode is snapshotted at admission (Until → 3 Times keeps the running alert)", player.calls.length >= 5, player.calls.length);
    s.admit(N, ["b"]);
    clock.advance(4000);
    const pb = player.calls.filter((c) => c.at >= 1_000_000 + 17500);
    check("…while new arrivals use the new mode", pb.length >= 1);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("three", { soundType: "chime", volume: 0.45 }));
    s.admit(N, ["a"]);
    clock.advance(1500);
    s.configure(N, on("three", { soundType: "digital", volume: 0.3 }));
    clock.advance(30000);
    check("plays use the configured (saved) sound and volume", player.calls[0].sound === "chime" && player.calls[0].volume === 0.45);
    check("a saved sound change applies to the next repeat without restarting the count", player.calls.length === 3 && player.calls[1].sound === "digital" && player.calls[1].volume === 0.3, player.calls.map((c) => c.sound));
    const before = player.calls.length;
    s.configure(N, on("three", { soundType: "digital", volume: 0.3 }));
    clock.advance(30000);
    check("re-applying the same settings plays nothing", player.calls.length === before);
  }

  section("scheduler: arrivals, handling, teardown");
  {
    const { s, clock, player } = mk();
    s.configure(N, on("once"));
    const first = s.observe(N, ["a", "b"]);
    clock.advance(10000);
    check("the first pass seeds what is already waiting, silently", first.length === 0 && player.calls.length === 0);
    const second = s.observe(N, ["a", "b", "c"]);
    clock.advance(10000);
    check("a later arrival is reported and plays once", JSON.stringify(second) === '["c"]' && player.calls.length === 1);
    s.observe(N, ["a", "b", "c"]);
    s.observe(N, ["b", "c"]);
    clock.advance(30000);
    check("seen orders never replay", player.calls.length === 1);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled", { enabled: false }));
    s.observe(N, []);
    const arrived = s.observe(N, ["x"]);
    clock.advance(10000);
    check("arrivals are still reported while muted (the banner still shows) but nothing plays", JSON.stringify(arrived) === '["x"]' && player.calls.length === 0);
  }
  {
    const { s, clock, player, trace } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a", "b"]);
    clock.advance(4500);
    s.sync(N, ["b"]);
    clock.advance(4000);
    const last = trace.filter((e) => e.event === "play").at(-1);
    check("handling one of two coalesced orders leaves the other repeating", player.calls.length === 3 && JSON.stringify(last.covered) === '["b"]', last?.covered);
    check("…and does not cut the shared sound off", player.calls[1].h.stopped === false);
  }
  {
    const { s, clock, player } = mk();
    s.configure(C, on("untilHandled"));
    s.sync(C, ["c1"]);
    s.admit(C, ["c1"]);
    clock.advance(8000);
    s.sync(C, []);
    clock.advance(30000);
    check("Acknowledge (cancellation leaves the unacknowledged list) ends its repeat", player.calls.length === 3, player.calls.length);
    s.admit(C, ["c1"]);
    clock.advance(30000);
    check("a handled event can never be admitted again", player.calls.length === 3);
  }
  {
    const { s, clock, player } = mk({ purposes: [S] });
    s.configure(S, on("untilHandled", { soundType: "chime" }));
    s.observe(S, []);
    s.observe(S, ["call-1"]);
    clock.advance(9000);
    s.observe(S, []);
    clock.advance(30000);
    check("Staff Call Until Handled stops on Resolve", player.calls.length === 3 && player.calls.every((c) => c.sound === "chime"), player.calls.length);
  }
  {
    const { s, clock, player } = mk();
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(300);
    s.dispose();
    check("dispose stops the sound and clears every timer", player.calls[0].h.stopped && clock.pending() === 0, clock.pending());
    s.admit(N, ["z"]);
    clock.advance(30000);
    check("nothing plays after dispose", player.calls.length === 1);
  }
  {
    const { s, clock, player, trace } = mk({ ok: false });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(10000);
    check("a refused play never spins: still one attempt per gap", player.calls.length <= 4 && player.calls.length >= 3, player.calls.length);
    check("…and is traced as not played", trace.filter((e) => e.event === "play").every((e) => e.ok === false));
  }
  {
    const { s } = mk({ maxPending: 50 });
    s.configure(N, on("three"));
    s.admit(N, Array.from({ length: 80 }, (_, i) => `o${i}`));
    check("waiting events are capped per purpose", s.inspect().purposes[N].pending.length <= 50);
  }

  section("ledger: reload, lock and restaurant switch");
  const ss = new MemStorage();
  const ledgerFor = (key, clock) => R.createSessionLedger(key, ss, clock.now);
  {
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-a";
    const a = mk({ clock, ledger: ledgerFor(key, clock) });
    a.s.configure(N, on("three"));
    a.s.observe(N, []);
    a.s.observe(N, ["a"]);
    clock.advance(2000); // one play heard, waiting for the second
    a.s.dispose();
    check("dispose keeps what is still waiting in the ledger", !!ss.getItem(key));
    const b = mk({ clock, ledger: ledgerFor(key, clock) });
    b.s.configure(N, on("three"));
    b.s.observe(N, ["a"]); // first pass after reload
    clock.advance(60000);
    check("reload does not restart a 3 Times count (2 more, not 3)", b.player.calls.length === 2, b.player.calls.length);
    check("…and the first resumed sound still respects the gap", b.player.calls[0].at - (1_000_000 + 1000) >= 3000, b.player.calls[0].at - 1_000_000);
    b.s.dispose();
    check("an exhausted cycle leaves no ledger behind", ss.getItem(key) === null);
    const c = mk({ clock, ledger: ledgerFor(key, clock) });
    c.s.configure(N, on("three"));
    c.s.observe(N, ["a"]);
    clock.advance(60000);
    check("an exhausted alert is never replayed after reload", c.player.calls.length === 0);
    c.s.dispose();
  }
  {
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-b";
    const a = mk({ clock, ledger: ledgerFor(key, clock) });
    a.s.configure(C, on("untilHandled"));
    a.s.sync(C, ["c1"]);
    a.s.admit(C, ["c1"]);
    clock.advance(9000);
    a.s.dispose();
    clock.advance(600000); // ten minutes locked
    const b = mk({ clock, ledger: ledgerFor(key, clock) });
    b.s.configure(C, on("untilHandled"));
    b.s.sync(C, ["c1"]);
    clock.advance(3999);
    check("Until resumes after unlock with ONE sound — no catch-up burst", b.player.calls.length === 1, b.player.calls.length);
    clock.advance(20000);
    check("…then continues at the normal pace", b.player.calls.length === 6, b.player.calls.length);
    b.s.dispose();
    const other = mk({ clock, ledger: ledgerFor("pro_order_alert_repeat:kitchen:qa-other", clock) });
    other.s.configure(C, on("untilHandled"));
    other.s.sync(C, ["c1"]);
    clock.advance(20000);
    check("another restaurant's runtime resumes nothing", other.player.calls.length === 0);
    other.s.dispose();
    const muted = mk({ clock, ledger: ledgerFor(key, clock) });
    muted.s.configure(C, on("untilHandled", { enabled: false }));
    muted.s.sync(C, ["c1"]);
    clock.advance(20000);
    check("a reload while muted resumes nothing and forgets the cycle", muted.player.calls.length === 0 && ss.getItem(key) === null);
    muted.s.dispose();
  }
  {
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-c";
    const a = mk({ clock, ledger: ledgerFor(key, clock) });
    a.s.configure(N, on("untilHandled"));
    a.s.admit(N, ["a"]);
    clock.advance(500);
    a.s.dispose();
    const b = mk({ clock, ledger: ledgerFor(key, clock) });
    b.s.configure(N, on("once"));
    b.s.observe(N, ["a"]);
    clock.advance(30000);
    check("after a switch to Once, a reload does not resume an already-heard alert", b.player.calls.length === 0);
    b.s.dispose();
  }
  {
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-d";
    for (const bad of ["{not json", JSON.stringify({ v: 1, savedAt: clock.now(), lastEndAt: null, events: { newOrder: [["a", 7, 0]] } }), JSON.stringify({ v: 2, savedAt: clock.now(), events: {} }), JSON.stringify({ v: 1, savedAt: clock.now() - 13 * 3600 * 1000, lastEndAt: null, events: { newOrder: [["a", 3, 0]] } })]) {
      ss.setItem(key, bad);
      let threw = false, x;
      try { x = mk({ clock, ledger: ledgerFor(key, clock) }); x.s.configure(N, on("three")); x.s.observe(N, ["a"]); clock.advance(20000); } catch { threw = true; }
      check(`a damaged or expired ledger is ignored (${bad.slice(0, 18)}…)`, !threw && x.player.calls.length === 0 && ss.getItem(key) === null);
      x?.s.dispose();
    }
    const broken = new MemStorage();
    broken.failAll = true;
    let threw = false, x;
    try {
      x = mk({ clock, ledger: R.createSessionLedger(key, broken, clock.now) });
      x.s.configure(N, on("three")); x.s.admit(N, ["q"]); clock.advance(20000);
    } catch { threw = true; }
    check("unavailable storage: repetition still works in memory", !threw && x.player.calls.length === 3);
    x?.s.dispose();
  }
}

/* ══ 4. Audio ════════════════════════════════════════════════════════════ */
function ctxClass(opts = {}) {
  const made = [];
  class Ctx {
    constructor() { made.push(this); this.state = opts.state || "running"; this.currentTime = 0; this.sampleRate = 48000; this.destination = { kind: "dest" }; this.nodes = []; }
    _n(kind) {
      const param = () => ({ value: 1, log: [], setValueAtTime(v, t) { this.log.push(["set", v, t]); this.value = v; }, linearRampToValueAtTime(v, t) { this.log.push(["lin", v, t]); }, exponentialRampToValueAtTime(v, t) { this.log.push(["exp", v, t]); }, setTargetAtTime() {}, cancelScheduledValues(t) { this.log.push(["cancel", t]); } });
      const n = { kind, connect(d) { return d; }, disconnect() { n.disconnected = true; }, frequency: param(), Q: param(), gain: param(), detune: param(), playbackRate: param(), starts: [], stops: [], start(t) { n.starts.push(t); }, stop(t) { n.stops.push(t); }, type: "", buffer: null };
      this.nodes.push(n);
      return n;
    }
    createOscillator() { return this._n("osc"); }
    createGain() { return this._n("gain"); }
    createBiquadFilter() { return this._n("flt"); }
    createBufferSource() { return this._n("buf"); }
    createBuffer(ch, len, sr) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: (i) => d[i] }; }
    resume() { if (opts.resume === "never") return new Promise(() => {}); if (opts.resume === "stays") return Promise.resolve(); this.state = "running"; return Promise.resolve(); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  return { Ctx, made };
}

section("audio: volume 0 is silence");
{
  const { Ctx, made } = ctxClass();
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  if (AS.__error) {
    check("alertSound.js loads", false, String(AS.__error));
  } else {
    const r = AS.playAlertSound("bell", 0);
    check("playAlertSound at 0 returns false", r === false);
    check("…and creates no audio context and schedules nothing", made.length === 0, made.length);
    AS.playAlertSound("bell", -1);
    check("a negative volume is silence too", made.length === 0);
    const live = typeof AS.startAlertSound === "function" ? AS.startAlertSound("bell", 0) : null;
    check("the live repeat path at 0 is refused as muted", live?.ok === false && live.reason === "muted", live);
    const aud = await AS.auditionAlertSound("bell", 0);
    check("an audition at 0 is refused as muted", aud.ok === false && aud.reason === "muted");
    check("still no context after all of it", made.length === 0, made.length);
  }
  delete window.AudioContext;
}

section("audio: live alerts and auditions");
{
  const { Ctx, made } = ctxClass();
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const have = !AS.__error && typeof AS.startAlertSound === "function";
  check("startAlertSound exists", have);
  if (have) {
    const h = AS.startAlertSound("bell", 0.8);
    check("a live alert plays and is heard", h.ok && h.heard === true && made.length === 1 && made[0].nodes.some((n) => n.kind === "osc"));
    check("it reports the recipe's real length", h.durationMs === AS.alertSoundDurationMs("bell") && h.durationMs > 500 && h.durationMs < 3000, h.durationMs);
    const busy = await AS.auditionAlertSound("chime", 0.5);
    check("an audition is deferred while a live alert sounds (busy)", busy.ok === false && busy.reason === "busy", busy);
    const bus = made[0].nodes.find((n) => n.kind === "gain");
    h.stop();
    const ended = await h.ended;
    check("stop fades the live bus to 0 and reports heard", bus.gain.log.some((e) => e[0] === "lin" && e[1] === 0) && ended.heard === true);
    const aud = await AS.auditionAlertSound("chime", 0.5);
    check("auditions work again once it ended", aud.ok === true);
    let audEnded = false;
    aud.ended.then(() => { audEnded = true; });
    const h2 = AS.startAlertSound("beep", 0.8);
    await tick(0);
    check("a real alert ends a running audition, never the other way round", audEnded && h2.heard === true);
    h2.stop();
    check("unknown ids fall back to the default voice", AS.startAlertSound("nope", 0.5).durationMs === AS.alertSoundDurationMs("bell"));
    const all = AS.SOUND_TYPES.map((id) => AS.alertSoundDurationMs(id));
    check("every voice has a finite, bounded length", all.length === 20 && all.every((ms) => Number.isFinite(ms) && ms > 50 && ms < 6000), all);
  }
  delete window.AudioContext;
}

section("audio: a context that will not resume");
for (const mode of ["never", "stays"]) {
  const { Ctx, made } = ctxClass({ state: "suspended", resume: mode });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  if (AS.__error || typeof AS.startAlertSound !== "function") { check(`startAlertSound exists (${mode})`, false); continue; }
  const h = AS.startAlertSound("bell", 0.8);
  await tick(380);
  check(`resume ${mode}: nothing is scheduled and it is not "heard"`, h.heard === false && !made[0].nodes.some((n) => n.kind === "osc"));
  made[0].state = "running"; // so the audition itself does not wait on resume
  const aud = await AS.auditionAlertSound("chime", 0.5);
  aud.stop?.();
  check(`resume ${mode}: the handle does not stay live (auditions are not wedged as busy)`, aud.reason !== "busy", aud);
  delete window.AudioContext;
}

section("audio: all 20 voices unchanged at positive volume");
{
  /* Fingerprints frozen from b46b818: scheduleAlertSoundOn(ctx, id, 0.5, 10.02)
     on a recording context, every node, parameter event, start and stop. */
  const FROZEN = {"bell":"853e2fb1d3d54e475b6ae244:27","chime":"7f988bdbbefc54a5b02b1a00:27","beep":"fd8e424642228e25477f5d61:18","softBell":"6da930508476820a39d9ff64:18","doublePing":"39a421593ab1287bda02f524:18","kitchenBell":"cb59ca4cb858e0a0a2b53499:36","digital":"b55c9e8e8d0862185e9fe8c2:18","alert":"d08dca2ec8232af9fe9455d2:27","crispTick":"3ce4772e6dd67bfe88d21851:42","serviceStrike":"54f3e621a6e1b33c645a4533:48","mutedKnock":"bfc3c44b1379cc7b0c037106:44","hollowKnock":"7a0bfd2e320d996c3d7640a7:42","roundPulse":"32655829dbbc88a27edc4484:18","airyPulse":"dbf632ff3ad2f629157998a6:42","twoTone":"a6cc1b5b293f5463d85ff3d5:36","tripleTap":"a95b0b6163cb7aacb75323c7:63","fallingTone":"1e7377e9f060f3c8c46ff6c5:20","risingSweep":"83e94c40f645deb707b21d6c:20","softNotice":"33d8f2434891771348b7261a:27","rapidTicks":"bf759ab8b0c12f52db0916ab:45"};
  const AS = await load("src/lib/alertSound.js", true);
  function fingerprint(id) {
    const log = [];
    let seq = 0;
    const r6 = (v) => (typeof v === "number" ? +v.toFixed(6) : v);
    const param = (pid, n) => ({ value: 0,
      setValueAtTime: (v, t) => log.push([pid, n, "set", r6(v), r6(t)]),
      linearRampToValueAtTime: (v, t) => log.push([pid, n, "lin", r6(v), r6(t)]),
      exponentialRampToValueAtTime: (v, t) => log.push([pid, n, "exp", r6(v), r6(t)]),
      setTargetAtTime: (v, t, c) => log.push([pid, n, "tgt", r6(v), r6(t), r6(c)]),
      cancelScheduledValues: (t) => log.push([pid, n, "cancel", r6(t)]) });
    const node = (kind) => {
      const nid = kind + (++seq);
      const o = { id: nid, connect: (d) => { log.push([nid, "connect", d?.id || "dest"]); return d; }, disconnect() {},
        frequency: param(nid, "f"), Q: param(nid, "Q"), gain: param(nid, "g"), detune: param(nid, "d"), playbackRate: param(nid, "pr"),
        start: (t = 0) => log.push([nid, "start", r6(t)]), stop: (t = 0) => log.push([nid, "stop", r6(t)]) };
      let type = ""; Object.defineProperty(o, "type", { get: () => type, set: (v) => { type = v; log.push([nid, "type", v]); } });
      let buf = null; Object.defineProperty(o, "buffer", { get: () => buf, set: (v) => { buf = v; log.push([nid, "buffer", v ? v.length : 0, v ? createHash("sha256").update(Buffer.from(v.getChannelData(0).buffer)).digest("hex").slice(0, 16) : ""]); } });
      return o;
    };
    const ctx = { currentTime: 10, sampleRate: 48000, state: "running", destination: { id: "dest" },
      createOscillator: () => node("osc"), createBufferSource: () => node("buf"), createGain: () => node("gain"), createBiquadFilter: () => node("flt"),
      createBuffer: (ch, len, sr) => { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: (i) => d[i] }; } };
    AS.scheduleAlertSoundOn(ctx, id, 0.5, 10.02);
    return createHash("sha256").update(JSON.stringify(log)).digest("hex").slice(0, 24) + ":" + log.length;
  }
  if (AS.__error) check("alertSound.js loads", false);
  else {
    check("20 sound ids, same ids and order as b46b818", JSON.stringify(AS.SOUND_TYPES) === JSON.stringify(Object.keys(FROZEN)));
    const changed = AS.SOUND_TYPES.filter((id) => fingerprint(id) !== FROZEN[id]);
    check("every recipe schedules exactly as at b46b818", changed.length === 0, changed);
  }
}

/* ══ 5. Runtime registry ═════════════════════════════════════════════════ */
section("runtime registry");
{
  const U = await load("src/lib/useAlertRepetition.js");
  const have = !U.__error && typeof U.acquireAlertRuntime === "function" && typeof U.releaseAlertRuntime === "function";
  check("useAlertRepetition exposes the registry", have, U.__error ? String(U.__error) : Object.keys(U));
  if (have) {
    let made = 0, disposed = 0;
    const create = () => { made++; return { dispose() { disposed++; } }; };
    const a = U.acquireAlertRuntime("kitchen:qa", create);
    U.releaseAlertRuntime("kitchen:qa");
    const b = U.acquireAlertRuntime("kitchen:qa", create); // the next page / StrictMode re-run
    await tick(5);
    check("a remount in the same turn reuses the runtime (no reset, no duplicate)", a === b && made === 1 && disposed === 0);
    const c = U.acquireAlertRuntime("kitchen:qa", create);
    check("two owners of one key share one runtime", c === a && made === 1);
    U.releaseAlertRuntime("kitchen:qa");
    U.releaseAlertRuntime("kitchen:qa");
    await tick(5);
    check("the last release disposes it (sign-out, lock, restaurant switch)", disposed === 1);
    const d = U.acquireAlertRuntime("kitchen:qa", create);
    check("a later mount starts a fresh runtime", d !== a && made === 2);
    U.releaseAlertRuntime("kitchen:qa");
    const e = U.acquireAlertRuntime("staff:qa", create);
    check("each surface and restaurant has its own runtime", e !== d && made === 3);
    U.releaseAlertRuntime("staff:qa");
    await tick(5);

    const { Ctx } = ctxClass();
    window.AudioContext = Ctx;
    sessionStorage.clear();
    const rt = U.createLiveAlertRuntime("kitchen", "qa-live", [C, N]);
    rt.configure(N, on("three"));
    rt.observe(N, []);
    rt.observe(N, ["o1"]);
    await tick(5);
    check("the live runtime keeps its ledger per surface and restaurant", sessionStorage.getItem("pro_order_alert_repeat:kitchen:qa-live") !== null);
    check("…and never touches business storage", localStorage.length === 0);
    rt.dispose();
    delete window.AudioContext;
    sessionStorage.clear();
  }
}

/* ══ 6. Source checks ════════════════════════════════════════════════════ */
section("source checks");
{
  const rep = read("src/lib/alertRepeat.js");
  const hook = read("src/lib/useAlertRepetition.js");
  check("no setInterval loops in the scheduler or the runtime", rep && hook && !/setInterval/.test(rep) && !/setInterval/.test(hook));
  check("the scheduler imports nothing that can change an order, call or record",
    rep && [...rep.matchAll(/^import .* from "(.*)";/gm)].every((m) => m[1] === "./alertPurposes.js"));
  const kb = read("src/screens/kitchen/KitchenBoardScreen.jsx");
  const al = read("src/screens/admin/AdminLayout.jsx");
  check("Kitchen board plays through the shared runtime, not playAlertSound", /useAlertRuntime\("kitchen"/.test(kb) && !/playAlertSound/.test(kb));
  check("Admin/Cashier staff calls play through the shared runtime", /useAlertRuntime\("staff"/.test(al) && !/playAlertSound/.test(al));
  const firstUse = (s, re) => { const m = s.search(re); return m === -1 ? Infinity : m; };
  check("the runtime is acquired before the board's detection effects", firstUse(kb, /useAlertRuntime\(/) < firstUse(kb, /observe\(ALERT_PURPOSE_IDS\.NEW_ORDER/));
  check("the runtime is acquired before the staff-call detection effect", firstUse(al, /useAlertRuntime\(/) < firstUse(al, /observe\(ALERT_PURPOSE_IDS\.STAFF_CALL/));
  check("new orders: observe on Received; Start Preparing ends the repeat", /status === "received"[\s\S]{0,200}observe\(ALERT_PURPOSE_IDS\.NEW_ORDER/.test(kb));
  check("cancellations: sync on unacknowledged, admit only at first notification", /sync\(\s*ALERT_PURPOSE_IDS\.CANCELED_ORDER[\s\S]{0,160}!c\.acknowledgedAt/.test(kb) && /markKitchenCancellationsNotified[\s\S]{0,300}admit\(ALERT_PURPOSE_IDS\.CANCELED_ORDER/.test(kb));
  check("each purpose is configured from the SAVED repeat setting", /mode: s\.repeatMode/.test(kb) && /mode: s\.canceledRepeatMode/.test(kb) && /mode: staffAlertSettings\.repeatMode/.test(al));
  const users = ["src/screens/kitchen/KitchenBoardScreen.jsx", "src/screens/admin/AdminLayout.jsx"];
  const previewish = ["src/screens/admin/settings/useSoundAudition.js", "src/screens/admin/settings/AlertSoundControls.jsx", "src/screens/admin/AdminSettingsScreen.jsx"];
  check("auditions and Settings never reach the live runtime", previewish.every((p) => !/useAlertRepetition|alertRepeat\.js"[\s\S]*createRepeatScheduler|startAlertSound/.test(read(p))));
  check("only the Kitchen board and the Admin layout own a runtime", users.every((p) => /useAlertRepetition/.test(read(p))));

  const ctl = read("src/screens/admin/settings/AlertSoundControls.jsx");
  const fn = (name) => { const i = ctl.indexOf(`export function ${name}(`); if (i === -1) return ""; const j = ctl.indexOf("\nexport function ", i + 10); const k = ctl.indexOf("\nfunction ", i + 10); const end = Math.min(j === -1 ? Infinity : j, k === -1 ? Infinity : k); return ctl.slice(i, end); };
  const ssf = fn("SoundSelectField");
  const rsf = fn("RepeatSelectField");
  check("selector: prev / name / next inside one group, no caret", /className=\{`ssf__box/.test(ssf) && /role="group"/.test(ssf) && /ssf__arrow--prev/.test(ssf) && /ssf__arrow--next/.test(ssf) && !/ChevronDown/.test(ssf));
  check("selector: the field id stays on the name button", /ref=\{triggerRef\}\s*\n\s*id=\{id\}\s*\n\s*type="button"\s*\n\s*className="ssf__pick"/.test(ssf));
  check("selector: Play / Stop is a separate button", /className=\{`ssf__play/.test(ssf));
  check("Repeat: a themed menu of exactly three radio items, no native select", /role="menu"/.test(rsf) && /menuitemradio/.test(ctl) && !/<select/.test(ctl) && /REPEAT_MODES\.map/.test(ctl));
  check("Repeat: changing it plays nothing", rsf && !/audition|play\(/.test(rsf));
  check("audition 'busy' is surfaced to the owner", /"busy"/.test(read("src/screens/admin/settings/useSoundAudition.js")) && /auditionBusy/.test(ssf));

  const T = await load("src/i18n/translations.js");
  const look = (lang, key) => key.split(".").reduce((o, k) => (o == null ? o : o[k]), T.translations?.[lang]);
  const want = {
    en: { repeat: "Repeat", repeatOnce: "Once", repeatThree: "3 Times", repeatUntilHandled: "Until Handled", repeatUntilAcknowledged: "Until Acknowledged" },
    ar: { repeat: "التكرار", repeatOnce: "مرة واحدة", repeatThree: "3 مرات", repeatUntilHandled: "حتى التعامل معه", repeatUntilAcknowledged: "حتى تأكيد الإلغاء" },
  };
  for (const lang of ["en", "ar"]) {
    const bad = Object.entries(want[lang]).filter(([k, v]) => look(lang, `kitchen.${k}`) !== v).map(([k]) => k);
    check(`${lang}: Repeat labels exactly as approved`, bad.length === 0, bad);
    check(`${lang}: one helper about the 3-second gap, and the busy note`, /3/.test(look(lang, "kitchen.repeatNote") || "") && !!look(lang, "kitchen.auditionBusy"));
  }
  const css = read("src/theme/global.css");
  check("the Alerts card lays out by container width, not the window", /container:sal2\/inline-size/.test(css) && /@container sal2 \(min-width:860px\)/.test(css));
  check("touch: the selector, play and Repeat reach 44px", /@media \(pointer:coarse\)\{[\s\S]{0,400}\.ssf__box\{height:44px/.test(css) && /\.srep__trigger\{height:44px\}/.test(css));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log("\nFailures:\n  " + failures.join("\n  ")); process.exit(1); }
process.exit(0);
