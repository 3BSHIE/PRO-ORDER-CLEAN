// Phase 130.3a — Smart alert repetition regression checks.
// Phase 130.3b — delivery accounting (only a started sound spends a repeat),
// the gap from the REAL end, bounded fairness, no cap on waiting events,
// the real audio handle on a moving clock, and the segmented Repeat control.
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

/* A fake player on the 130.3b contract: it starts at once (onStarted) and
   reports its real end (onEnded) `dur` ms later on the fake clock. Records
   every call and notices any overlap of two sounding handles. */
function makePlayer(clock, { dur = 1000, ok = true } = {}) {
  const calls = [];
  let overlap = 0;
  const play = (p, cfg, hooks = {}) => {
    const busy = calls.some((c) => c.ok && !c.done && clock.now() < c.end);
    if (busy) overlap++;
    const c = { p, at: clock.now(), sound: cfg.soundType, volume: cfg.volume, end: clock.now() + dur, ok, done: !ok };
    const h = { ok, durationMs: dur, stopped: false, stop() { h.stopped = true; c.done = true; clock.clearTimer(c.timer); return 0; } };
    c.h = h;
    calls.push(c);
    if (!ok) return { ok: false, reason: "blocked" };
    hooks.onStarted?.({ durationMs: dur });
    c.timer = clock.setTimer(() => { if (h.stopped) return; c.done = true; hooks.onEnded?.({ started: true, reason: "completed" }); }, dur);
    return h;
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
    check("a refused play never spins: attempts back off (0, 3 s, 9 s)", player.calls.length === 3, player.calls.map((c) => c.at - 1_000_000));
    /* 130.3b — replaces "…and is traced as not played", which also held when
       no attempt was traced at all. */
    const fails = trace.filter((e) => e.event === "fail");
    check("…each refusal is traced as a failure, and none as a delivery", fails.length === 3 && trace.filter((e) => e.event === "play").length === 0, { fails: fails.length });
  }
  {
    /* 130.3b — replaces "waiting events are capped per purpose" (≤ 50),
       which enshrined silently dropping unresolved events. */
    const { s } = mk();
    s.configure(N, on("three"));
    s.admit(N, Array.from({ length: 80 }, (_, i) => `o${i}`));
    check("every waiting event is kept — 80 admitted, 80 waiting, none retired", s.inspect().purposes[N].pending.length === 80 && s.inspect().purposes[N].retired === 0, s.inspect().purposes[N].pending.length);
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

/* ══ 3b. Phase 130.3b — delivery accounting, real end, fairness, no cap ══
   Each block below reproduces a gap found in the committed 130.3a scheduler
   (cb6eed7) and fails there. The player is an honest asynchronous handle:
   it may start late, end later than its estimate, never start, or report a
   start after it was given up. */
function asyncPlayer(clock, opts = {}) {
  const log = { attempts: 0, starts: [], ends: [], stops: 0, handles: [] };
  let mode = opts.mode || "ok"; // ok | refuse | asyncFail | silent
  const play = (p, cfg, hooks = {}) => {
    log.attempts++;
    const n = log.attempts;
    if (mode === "refuse") return { ok: false, reason: "blocked" };
    let alive = true, st = null, en = null;
    const h = { ok: true, durationMs: opts.est ?? 1000, n, stop() { if (alive) log.stops++; alive = false; clock.clearTimer(st); clock.clearTimer(en); return opts.tail ?? 0; } };
    log.handles.push(h);
    if (mode === "asyncFail") { st = clock.setTimer(() => { if (!alive) return; alive = false; hooks.onEnded?.({ started: false, reason: "blocked" }); }, 320); return h; }
    if (mode === "silent") { h.hooks = hooks; return h; } // never reports anything
    const sd = typeof opts.startDelay === "function" ? opts.startDelay(n) : (opts.startDelay ?? 0);
    const len = opts.len ?? 1000;
    const begin = () => {
      if (!alive) return;
      log.starts.push({ p, t: clock.now(), n });
      hooks.onStarted?.({ durationMs: len });
      if (opts.neverEnds) return;
      en = clock.setTimer(() => { if (!alive) return; alive = false; log.ends.push({ p, t: clock.now(), n }); hooks.onEnded?.({ started: true, reason: "completed" }); }, len);
    };
    if (sd) st = clock.setTimer(begin, sd); else begin();
    return h;
  };
  return { play, log, set mode(m) { mode = m; } };
}
function mkA(o = {}) {
  const clock = o.clock || makeClock();
  const pl = o.player || asyncPlayer(clock, o);
  const trace = [];
  const s = R.createRepeatScheduler({
    purposes: o.purposes || [C, N], play: pl.play, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    settleMs: o.settleMs ?? 0, ledger: o.ledger || null, maxRetired: o.maxRetired, onTrace: (e) => trace.push(e),
  });
  const T0 = 1_000_000;
  const rel = (xs) => xs.map((x) => x.t - T0);
  const overlaps = () => { let n = 0; const st = pl.log.starts, en = pl.log.ends; for (let i = 1; i < st.length; i++) { const prevEnd = en.find((e) => e.n === st[i - 1].n); if (!prevEnd || st[i].t < prevEnd.t) n++; } return n; };
  return { s, clock, pl, trace, rel, overlaps, T0 };
}
const pend = (s, p) => s.inspect().purposes[p].pending;

if (haveR) {
  section("130.3b A: only a delivered sound spends a repeat");
  {
    const { s, clock, pl } = mkA({ mode: "refuse" });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(20000);
    const e = pend(s, N)[0];
    check("refused attempts spend nothing: the event still has all 3 deliveries", !!e && e.remaining === 3 && e.plays === 0, pend(s, N));
    pl.mode = "ok";
    clock.advance(120000);
    check("…and once audio is allowed it gets exactly its 3 delivered sounds", pl.log.starts.length === 3, pl.log.starts.length);
    check("…after which it is done", pend(s, N).length === 0);
  }
  {
    const { s, clock, pl } = mkA({ mode: "asyncFail" });
    s.configure(N, on("once"));
    s.admit(N, ["a"]);
    clock.advance(15000);
    check("an ok:true handle that later ends NOT started spends nothing", pend(s, N)[0]?.remaining === 1 && pl.log.starts.length === 0, pend(s, N));
    pl.mode = "ok";
    clock.advance(70000);
    check("…and Once is still delivered exactly once when audio returns", pl.log.starts.length === 1);
  }
  {
    const { s, clock, pl, trace } = mkA({ mode: "refuse" });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(10 * 60 * 1000);
    const at = trace.filter((e) => e.event === "attempt").map((e) => e.t - 1_000_000);
    check("audio that stays blocked never spins: bounded back-off (≤ 15 attempts in 10 min)", pl.log.attempts <= 15 && pl.log.attempts >= 8, pl.log.attempts);
    check("…back-off grows 3 s → 6 s → 12 s → 30 s → 60 s", JSON.stringify(at.slice(0, 6)) === JSON.stringify([0, 3000, 9000, 21000, 51000, 111000]), at.slice(0, 6));
    check("…and leaves no timer pile-up (one wake timer at most)", clock.pending() <= 1, clock.pending());
  }
  {
    const { s, clock, pl } = mkA({ mode: "silent" });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance((R.START_TIMEOUT_MS ?? 1500) + 10);
    check("a handle that never reports is given up after START_TIMEOUT_MS and stopped, uncounted", pl.log.stops === 1 && pend(s, N)[0]?.remaining === 3, { stops: pl.log.stops, pend: pend(s, N) });
    pl.log.handles[0]?.hooks?.onStarted?.({ durationMs: 1000 });
    check("a start reported after it was given up is silenced and never counted", pl.log.stops >= 1 && pend(s, N)[0]?.remaining === 3 && s.inspect().playing === null, s.inspect().playing);
  }
  {
    const { s, clock, pl } = mkA({ startDelay: 300 });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a", "b"]);
    clock.advance(100);
    s.sync(N, ["b"]);         // a handled before the sound actually started
    s.admit(N, ["c"]);        // c arrived after the attempt was requested
    clock.advance(250);
    const p = pend(s, N);
    check("only cohort ids still waiting at the real start are counted (a handled, c too late)", p.find((e) => e.id === "b")?.plays === 1 && p.find((e) => e.id === "c")?.plays === 0 && !p.find((e) => e.id === "a"), p);
    void pl;
  }
  {
    const { s, clock, pl, trace } = mkA({ startDelay: 300 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(100);
    s.sync(N, []);            // handled while the resume is pending
    clock.advance(10000);
    check("handled while still pending: stopped, nothing counted, no retry back-off", pl.log.stops === 1 && pl.log.starts.length === 0 && !trace.some((e) => e.event === "fail") && s.inspect().failures === 0);
    const before = s.inspect().lastEndAt;
    check("…and no false 'end' moves the gap (nothing sounded)", before === -Infinity, before);
  }
  {
    const { s, clock, pl } = mkA({ startDelay: 300 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(100);
    s.configure(N, on("three", { enabled: false }));
    clock.advance(10000);
    check("master off while pending: stopped, never sounds", pl.log.stops === 1 && pl.log.starts.length === 0);
  }
  {
    const { s, clock, pl } = mkA({ startDelay: 300 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(100);
    s.dispose();
    clock.advance(10000);
    check("dispose while pending: stopped, and the late start can never sound", pl.log.stops === 1 && pl.log.starts.length === 0 && clock.pending() === 0, clock.pending());
  }
  {
    const { s, clock, pl } = mkA({ mode: "refuse" });
    s.configure(N, on("once"));
    s.admit(N, ["a"]);
    clock.advance(500);
    check("a recovery signal is ignored when nothing has failed… ", mkA().s.audioMayBeReady?.() === false);
    pl.mode = "ok";
    const results = Array.from({ length: 10 }, () => s.audioMayBeReady?.());
    clock.advance(10);
    check("…and after a failure brings the retry forward at once, rate-limited (1 of 10 accepted)", results.filter(Boolean).length === 1 && pl.log.starts.length === 1 && pl.log.starts[0].t - 1_000_000 === 500, { ok: results.filter(Boolean).length, starts: pl.log.starts.length });
  }
  {
    const ss2 = new MemStorage();
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-3b-pending";
    const a = mkA({ clock, startDelay: 5000, ledger: R.createSessionLedger(key, ss2, clock.now) });
    a.s.configure(N, on("three"));
    a.s.observe(N, []);
    a.s.observe(N, ["o1"]);
    clock.advance(1000);       // still waiting for the context
    a.s.dispose();             // reload / lock before anything sounded
    const b = mkA({ clock, ledger: R.createSessionLedger(key, ss2, clock.now) });
    b.s.configure(N, on("three"));
    b.s.observe(N, ["o1"]);
    clock.advance(60000);
    check("reload before the first sound ever started keeps the full 3 deliveries", b.pl.log.starts.length === 3, b.pl.log.starts.length);
  }

  section("130.3b B: the 3 s gap runs from the actual end");
  {
    const { s, clock, pl } = mkA({ startDelay: (n) => (n === 1 ? 250 : 0), len: 1000, est: 1000 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(30000);
    const gaps = pl.log.starts.slice(1).map((x, i) => x.t - pl.log.ends[i].t);
    check("estimate 1000 ms, resume +250, real end +1250: next start ≥ real end + 3000", gaps.length === 2 && gaps.every((g) => g >= 3000), gaps);
  }
  {
    const { s, clock, pl } = mkA({ len: 2500, est: 1000 });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(30000);
    const gaps = pl.log.starts.slice(1).map((x, i) => x.t - pl.log.ends[i].t);
    check("a sound that runs past its estimate is waited for (gap from its real end)", gaps.length >= 3 && gaps.every((g) => g >= 3000), gaps);
    check("…never overlapping", pl.log.starts.every((x, i) => i === 0 || x.t >= pl.log.ends[i - 1].t));
  }
  {
    const { s, clock, pl, trace } = mkA({ len: 1000, tail: 40 });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a", "b"]);
    clock.advance(4500);       // second sound is playing
    s.sync(N, []);             // both handled mid-sound
    s.admit(N, ["c"]);
    clock.advance(10000);
    const stop = trace.find((e) => e.event === "stop");
    const next = pl.log.starts.find((x) => x.t > stop.t);
    check("stopping a sound counts its audible fade: next start ≥ stop + fade + 3000", !!next && next.t - stop.t >= 3040, next && next.t - stop.t);
  }
  {
    const { s, clock, pl, trace } = mkA({ neverEnds: true, len: 1000 });
    s.configure(N, on("three"));
    s.admit(N, ["a"]);
    clock.advance(1000 + (R.END_GRACE_MS ?? 2000) + 1);
    const end = trace.find((e) => e.event === "end");
    check("a started sound that never reports its end is silenced after estimate + END_GRACE_MS", !!end && end.reason === "overrun" && pl.log.stops === 1, end);
    clock.advance(3000);
    check("…and the next waits the full gap after that", pl.log.starts.length === 2 && pl.log.starts[1].t - end.endAt >= 3000, pl.log.starts.map((x) => x.t - 1_000_000));
  }
  {
    /* An old handle's end arriving while a newer sound plays must not end
       the newer one early or move the gap. */
    const clock = makeClock();
    const handles = [];
    const play = (p, cfg, hooks) => { const h = { ok: true, durationMs: 1000, hooks, stop() { return 0; } }; handles.push(h); hooks?.onStarted?.({ durationMs: 1000 }); return h; };
    const s = R.createRepeatScheduler({ purposes: [N], play, now: clock.now, setTimer: clock.setTimer, clearTimer: clock.clearTimer, settleMs: 0 });
    s.configure(N, on("untilHandled"));
    s.admit(N, ["a"]);
    clock.advance(500);
    handles[0]?.hooks?.onEnded?.({ started: true });
    clock.advance(3500);       // second sound starts at 3500
    handles[0]?.hooks?.onEnded?.({ started: true });   // stale, again
    handles[0]?.hooks?.onStarted?.({ durationMs: 1000 });
    check("stale callbacks from an earlier sound are ignored", handles.length === 2 && s.inspect().playing?.phase === "sounding", { n: handles.length, playing: s.inspect().playing });
    s.dispose();
  }

  section("130.3b C: cancellation first, but no purpose starves");
  const stress = (headPurpose, headMode, streamPurpose, streamMode, slots = 12) => {
    const x = mkA();
    x.s.configure(headPurpose, on(headMode));
    x.s.configure(streamPurpose, on(streamMode));
    x.s.admit(headPurpose, ["h1"]);
    x.clock.advance(100);
    for (let i = 0; i < slots; i++) { x.clock.advance(3800); x.s.admit(streamPurpose, ["s" + i]); x.clock.advance(200); }
    x.clock.advance(12000);
    const seq = x.pl.log.starts.map((st) => (st.p === headPurpose ? "H" : "S")).join("");
    let worst = 0, run = 0;
    for (const ch of seq) { if (ch === "S") { run++; worst = Math.max(worst, run); } else run = 0; }
    return { ...x, seq, worst };
  };
  {
    const x = stress(C, "untilHandled", N, "once");
    const counts = {};
    for (const e of x.trace.filter((t) => t.event === "play" && t.purpose === N)) for (const id of e.covered) counts[id] = (counts[id] || 0) + 1;
    check("Until cancellation vs a fresh order before every slot (12): the cancellation keeps repeating", (x.seq.match(/H/g) || []).length >= 7, x.seq);
    check("…at most ONE order sound between two cancellation sounds", x.worst <= 1, x.seq);
    check("…and every order still gets its one sound", Array.from({ length: 12 }, (_, i) => counts["s" + i]).every((n) => n === 1), counts);
    check("…one sound at a time", x.overlaps() === 0);
  }
  {
    const x = stress(N, "untilHandled", C, "once");
    let worst = 0, run = 0;
    for (const ch of x.seq) { if (ch === "S") { run++; worst = Math.max(worst, run); } else run = 0; }
    check("reverse: an Until order is not starved by a stream of fresh cancellations", (x.seq.match(/H/g) || []).length >= 7 && worst <= 1, x.seq);
  }
  {
    const x = stress(C, "three", N, "three");
    const cPlays = x.trace.filter((t) => t.event === "play" && t.purpose === C).length;
    check("3 Times cancellation under sustained orders still gets all 3 sounds", cPlays === 3, { cPlays, seq: x.seq });
  }
  {
    const x = mkA();
    x.s.configure(C, on("untilHandled"));
    x.s.configure(N, on("untilHandled"));
    x.s.admit(C, ["c1"]);
    x.clock.advance(8000);
    x.s.sync(C, []);            // acknowledged; nothing left waiting
    x.clock.advance(10000);     // idle: the busy stretch ends
    x.s.admit(N, ["n1"]);
    x.s.admit(C, ["c2"]);
    x.clock.advance(1);
    const last = x.pl.log.starts.at(-1);
    check("after an idle spell, simultaneous arrivals start from priority again (cancellation first)", last?.p === C, x.pl.log.starts.map((st) => st.p));
  }
  {
    const x = stress(C, "untilHandled", N, "once", 6);
    const y = mkA();
    y.s.configure(C, on("untilHandled"));
    y.s.configure(N, on("untilHandled"));
    y.s.admit(C, ["c1"]);
    y.clock.advance(4100);
    y.s.admit(N, ["n1"]);
    y.clock.advance(4000);
    y.s.configure(N, on("untilHandled", { volume: 0 }));
    y.clock.advance(20000);
    const after = y.pl.log.starts.filter((st) => st.t > y.T0 + 8100).map((st) => st.p);
    check("muting one purpose mid-stream leaves only the other, at its normal pace", after.length >= 4 && after.every((p) => p === C), after);
    void x;
  }

  section("130.3b D: no waiting event is ever dropped");
  {
    const x = mkA();
    x.s.configure(N, on("untilHandled"));
    const ids = Array.from({ length: 51 }, (_, i) => "o" + String(i).padStart(2, "0"));
    x.s.admit(N, ids);
    x.clock.advance(10);
    const first = x.trace.find((t) => t.event === "play");
    check("51 Until events: all 51 waiting, none retired", pend(x.s, N).length === 51 && x.s.inspect().purposes[N].retired === 0);
    check("…and one shared sound covers all 51", first?.covered.length === 51);
    x.clock.advance(4000);
    x.s.sync(N, ["o00"]);       // 50 resolved, the OLDEST left
    const before = x.pl.log.starts.length;
    x.clock.advance(16000);
    const later = x.trace.filter((t) => t.event === "play").slice(-3);
    check("resolving 50 of 51 leaves the oldest repeating", x.pl.log.starts.length - before >= 3 && later.every((t) => JSON.stringify(t.covered) === '["o00"]'), later.map((t) => t.covered));
  }
  {
    const x = mkA();
    x.s.configure(N, on("three"));
    const ids = Array.from({ length: 80 }, (_, i) => "t" + i);
    x.s.admit(N, ids);
    x.clock.advance(60000);
    const counts = {};
    for (const e of x.trace.filter((t) => t.event === "play")) for (const id of e.covered) counts[id] = (counts[id] || 0) + 1;
    check("80 events on 3 Times: every one gets exactly 3 deliveries", ids.every((id) => counts[id] === 3), Object.values(counts).filter((n) => n !== 3).length);
    check("…in 3 shared sounds, not 240", x.pl.log.starts.length === 3 && x.overlaps() === 0);
  }
  {
    const x = mkA();
    x.s.configure(C, on("untilHandled"));
    x.s.configure(N, on("untilHandled"));
    const big = Array.from({ length: 600 }, (_, i) => "b" + i);
    x.s.admit(N, big);
    x.s.admit(C, big.slice(0, 300).map((id) => "c" + id));
    x.clock.advance(4000 * 6);
    x.s.sync(N, big.filter((_, i) => i % 2 === 0));
    x.clock.advance(4000 * 4);
    const pn = pend(x.s, N);
    check("600 + 300 mixed events: nothing dropped, handled ones removed exactly", pn.length === 300 && pend(x.s, C).length === 300 && pn.every((e) => Number(e.id.slice(1)) % 2 === 0));
    check("…no overlap, and never more than one sound per gap", x.overlaps() === 0 && x.pl.log.starts.length <= 11, x.pl.log.starts.length);
  }
  {
    const ss2 = new MemStorage();
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-3b-big";
    const ids = Array.from({ length: 60 }, (_, i) => "r" + i);
    const a = mkA({ clock, ledger: R.createSessionLedger(key, ss2, clock.now) });
    a.s.configure(N, on("three"));
    a.s.observe(N, []);
    a.s.observe(N, ids);
    clock.advance(2000);          // one delivered sound
    a.s.dispose();
    const rows = JSON.parse(ss2.getItem(key)).events[N];
    check("the ledger keeps all 60 waiting rows (no 50-row truncation)", rows.length === 60 && rows.every((r) => r[1] === 2 && r[2] === 1));
    const b = mkA({ clock, ledger: R.createSessionLedger(key, ss2, clock.now) });
    b.s.configure(N, on("three"));
    b.s.observe(N, ids);
    clock.advance(60000);
    const counts = {};
    for (const e of b.trace.filter((t) => t.event === "play")) for (const id of e.covered) counts[id] = (counts[id] || 0) + 1;
    check("reload with 60 waiting: each gets its 2 remaining deliveries, not 3", ids.every((id) => counts[id] === 2), Object.values(counts));
    b.s.dispose();
  }
  {
    const ss2 = new MemStorage();
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-3b-until";
    const ids = Array.from({ length: 70 }, (_, i) => "u" + i);
    const a = mkA({ clock, ledger: R.createSessionLedger(key, ss2, clock.now) });
    a.s.configure(C, on("untilHandled"));
    a.s.sync(C, ids);
    a.s.admit(C, ids);
    clock.advance(5000);
    a.s.dispose();               // lock with 70 waiting
    const b = mkA({ clock, ledger: R.createSessionLedger(key, ss2, clock.now) });
    b.s.configure(C, on("untilHandled"));
    b.s.sync(C, ids.slice(0, 69)); // one acknowledged while locked
    clock.advance(1);
    check("unlock with 70 Until waiting resumes the 69 still eligible", pend(b.s, C).length === 69);
    b.s.dispose();
  }
  {
    /* Quota: storage that refuses writes after the first. */
    const quota = new MemStorage();
    let writes = 0;
    const realSet = quota.setItem.bind(quota);
    quota.setItem = (k, v) => { if (++writes > 1) throw new Error("QuotaExceededError"); realSet(k, v); };
    const clock = makeClock();
    const key = "pro_order_alert_repeat:kitchen:qa-3b-quota";
    const a = mkA({ clock, ledger: R.createSessionLedger(key, quota, clock.now) });
    a.s.configure(N, on("three"));
    a.s.admit(N, ["q1"]);         // write 1 ok (remaining 3), then the start's write fails
    clock.advance(2000);
    check("a refused write is reported (ledgerOk false) and repetition continues in memory", a.s.inspect().ledgerOk === false && a.pl.log.starts.length === 1);
    check("…and the older, larger copy is removed, so a reload cannot restart the count", quota.getItem(key) === null);
    a.s.dispose();
  }
  {
    const x = mkA({ maxRetired: 5 });
    x.s.configure(N, on("once"));
    const ids = Array.from({ length: 20 }, (_, i) => "k" + i);
    x.s.sync(N, ids);
    x.s.admit(N, ids);
    x.clock.advance(10000);       // all delivered once, all still eligible
    const again = x.s.admit(N, ids);
    x.clock.advance(10000);
    check("the bounded retired list never forgets an id that is still eligible", again.length === 0 && x.pl.log.starts.length === 1, { again: again.length, starts: x.pl.log.starts.length });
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
    check("a live alert plays and is scheduled", h.ok && h.scheduled === true && made.length === 1 && made[0].nodes.some((n) => n.kind === "osc"));
    check("it reports the recipe's real length", h.durationMs === AS.alertSoundDurationMs("bell") && h.durationMs > 500 && h.durationMs < 3000, h.durationMs);
    const busy = await AS.auditionAlertSound("chime", 0.5);
    check("an audition is deferred while a live alert sounds (busy)", busy.ok === false && busy.reason === "busy", busy);
    const bus = made[0].nodes.find((n) => n.kind === "gain");
    h.stop();
    const ended = await h.ended;
    check("stop fades the live bus to 0 and reports it was scheduled", bus.gain.log.some((e) => e[0] === "lin" && e[1] === 0) && ended.scheduled === true && ended.reason === "stopped");
    const aud = await AS.auditionAlertSound("chime", 0.5);
    check("auditions work again once it ended", aud.ok === true);
    let audEnded = false;
    aud.ended.then(() => { audEnded = true; });
    const h2 = AS.startAlertSound("beep", 0.8);
    await tick(0);
    check("a real alert ends a running audition, never the other way round", audEnded && h2.scheduled === true);
    h2.stop();
    const fallback = AS.startAlertSound("nope", 0.5);
    check("unknown ids fall back to the default voice", fallback.durationMs === AS.alertSoundDurationMs("bell"));
    fallback.stop();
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
  const end = await Promise.race([h.ended, tick(50).then(() => null)]);
  check(`resume ${mode}: nothing is scheduled and it is not "scheduled"`, h.scheduled === false && !made[0].nodes.some((n) => n.kind === "osc"));
  check(`resume ${mode}: it ends as not started (${mode === "never" ? "timeout" : "blocked"})`, end && end.scheduled === false && end.reason === (mode === "never" ? "timeout" : "blocked"), end);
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

/* ══ 4b. Phase 130.3b — the real audio handle on a clock that moves ══════
   A mock AudioContext whose currentTime advances with real time only while
   it is "running" (and freezes while suspended, as a real one does), with
   a controllable resume. The real startAlertSound and the real scheduler
   run on it, on the real wall clock. */
function movingCtxClass(opts = {}) {
  const made = [];
  class Ctx {
    constructor() {
      made.push(this);
      this.state = opts.state || "running"; this.base = 0; this.at = performance.now();
      this.sampleRate = 48000; this.destination = { kind: "dest" }; this.nodes = []; this.resumes = 0; this.listeners = [];
      this.resumeMode = opts.resume || "ok"; this.resumeDelay = opts.resumeDelay ?? 0;
    }
    get currentTime() { return this.state === "running" ? this.base + (performance.now() - this.at) / 1000 : this.base; }
    setState(s) { this.base = this.currentTime; this.at = performance.now(); this.state = s; for (const l of this.listeners) l(); }
    addEventListener(type, fn) { if (type === "statechange") this.listeners.push(fn); }
    _n(kind) {
      const ctx = this;
      const param = () => ({ value: 1, log: [], setValueAtTime(v, t) { this.log.push(["set", v, t]); this.value = v; }, linearRampToValueAtTime(v, t) { this.log.push(["lin", v, t]); }, exponentialRampToValueAtTime(v, t) { this.log.push(["exp", v, t]); }, setTargetAtTime() {}, cancelScheduledValues(t) { this.log.push(["cancel", t]); } });
      const n = { kind, connected: [], disconnected: false, frequency: param(), Q: param(), gain: param(), starts: [], stops: [], type: "", buffer: null,
        connect(d) { n.connected.push(d); return d; }, disconnect() { n.disconnected = true; },
        start(t) { n.starts.push(t); }, stop(t) { n.stops.push(t ?? ctx.currentTime); } };
      this.nodes.push(n);
      return n;
    }
    createOscillator() { return this._n("osc"); }
    createGain() { return this._n("gain"); }
    createBiquadFilter() { return this._n("flt"); }
    createBufferSource() { return this._n("buf"); }
    createBuffer(ch, len, sr) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: sr, getChannelData: (i) => d[i] }; }
    resume() {
      this.resumes++;
      if (this.resumeMode === "never") return new Promise(() => {});
      if (this.resumeMode === "refuse") return Promise.reject(new Error("NotAllowedError"));
      return new Promise((r) => setTimeout(() => { this.setState("running"); r(); }, this.resumeDelay));
    }
    suspend() { this.setState("suspended"); return Promise.resolve(); }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  return { Ctx, made };
}
const waitFor = async (cond, ms = 8000) => { const t0 = Date.now(); while (!cond() && Date.now() - t0 < ms) await tick(10); return cond(); };

section("130.3b: real audio handle — start, end and interruption");
{
  const { Ctx, made } = movingCtxClass({ state: "suspended", resumeDelay: 120 });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  if (AS.__error || typeof AS.startAlertSound !== "function") check("alertSound.js loads", false, String(AS.__error));
  else {
    const ev = [];
    const t0 = Date.now();
    const h = AS.startAlertSound("crispTick", 0.8, { onStarted: (i) => ev.push(["start", Date.now() - t0, i]), onEnded: (i) => ev.push(["end", Date.now() - t0, i]) });
    check("while the context resumes, nothing is scheduled and nothing is reported started", h.ok && h.scheduled === false && ev.length === 0 && !made[0]?.nodes?.some((n) => n.kind === "osc"));
    await waitFor(() => ev.some((e) => e[0] === "end"));
    const st = ev.find((e) => e[0] === "start"), en = ev.find((e) => e[0] === "end");
    check("onStarted fires only after the (late) resume, with tones on a running context", !!st && st[1] >= 110 && made[0]?.nodes?.some((n) => n.kind === "osc"), st);
    check("onEnded reports 'completed' once the audio clock reaches the last node's end", !!en && en[2].reason === "completed" && en[2].started === true, en);
    const endAt = Math.max(...(made[0]?.nodes || []).flatMap((n) => n.stops));
    check("…not before it (measured on the context's own clock)", made[0]?.currentTime >= endAt - 0.006, { now: made[0]?.currentTime, endAt });
    check("…which is later than a nominal length counted from the call", !!en && en[1] >= AS.alertSoundDurationMs("crispTick") + 100, { endMs: en?.[1], nominal: AS.alertSoundDurationMs("crispTick") });
  }
  delete window.AudioContext;
}
{
  const { Ctx, made } = movingCtxClass();
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const ev = [];
  const h = AS.startAlertSound("bell", 0.8, { onEnded: (i) => ev.push(i) });
  await tick(150);
  made[0]?.setState("suspended");            // the tab / OS suspends audio mid-sound
  await waitFor(() => ev.length > 0, 4000);
  const bus = made[0]?.nodes?.find((n) => n.kind === "gain");
  check("suspended mid-sound: the handle ends 'interrupted' instead of waiting on a frozen clock", ev[0]?.reason === "interrupted" && ev[0].started === true, ev[0]);
  check("…and its tones are removed outright (bus disconnected, every node stopped)", bus?.disconnected === true && (made[0]?.nodes || []).filter((n) => n.kind === "osc").every((n) => n.stops.length >= 2));
  made[0]?.setState("running");
  check("…so a later resume cannot release stale tones over a new sound", bus?.disconnected === true);
  void h;
  delete window.AudioContext;
}
{
  const { Ctx, made } = movingCtxClass();
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const ev = [];
  const h = AS.startAlertSound("bell", 0.8, { onEnded: (i) => ev.push(i) });
  await tick(100);
  const tail = h.stop();
  check("stop() returns the audible fade still to come and reports 'stopped' with it", tail > 0 && tail <= 60 && ev[0]?.reason === "stopped" && ev[0].tailMs === tail, { tail, ev });
  check("a stopped handle never reports again", (h.stop(), ev.length === 1));
  void made;
  delete window.AudioContext;
}
{
  const { Ctx } = movingCtxClass({ state: "suspended", resume: "refuse" });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const ev = [];
  AS.startAlertSound("bell", 0.8, { onStarted: () => ev.push("start"), onEnded: (i) => ev.push(i.reason) });
  await tick(30);
  check("a refused resume ends 'blocked' and is never reported started", JSON.stringify(ev) === '["blocked"]', ev);
  delete window.AudioContext;
}

section("130.3b: scheduler + real handle, real time");
{
  /* The first resume lands late (200 ms). The repeat must start ≥ 3 000 ms
     after the first sound's REAL end — measured from the handle's own
     report, not from an estimate. */
  const { Ctx, made } = movingCtxClass({ state: "suspended", resumeDelay: 200 });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const starts = [], ends = [];
  const s = R.createRepeatScheduler({
    purposes: [N], settleMs: 0,
    play: (p, cfg, hooks) => AS.startAlertSound(cfg.soundType, cfg.volume, {
      onStarted: (i) => { starts.push(Date.now()); hooks.onStarted(i); },
      onEnded: (i) => { if (i.started) ends.push(Date.now()); hooks.onEnded(i); },
    }),
  });
  s.configure(N, on("untilHandled", { soundType: "crispTick" }));
  s.admit(N, ["live-1"]);
  await waitFor(() => starts.length >= 2, 6000);
  s.sync(N, []);
  await tick(50);
  const gap = starts[1] - ends[0];
  check("first sound starts only after the late resume (≥ 190 ms)", starts.length >= 1 && made[0]?.resumes === 1, made[0]?.resumes);
  check("the repeat starts ≥ 3 000 ms after the first sound's real end", starts.length >= 2 && gap >= 3000 && gap < 3400, { gap });
  check("Resolve stops it; nothing more is scheduled", (await tick(400), starts.length === 2));
  s.dispose();
  delete window.AudioContext;
}
{
  /* Blocked audio, then a recovery signal: nothing is spent while blocked,
     one resume is in flight at a time, and the Once delivery happens once
     the context runs. */
  const { Ctx, made } = movingCtxClass({ state: "suspended", resume: "refuse" });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  const starts = [];
  const s = R.createRepeatScheduler({
    purposes: [C, N], settleMs: 0,
    play: (p, cfg, hooks) => AS.startAlertSound(cfg.soundType, cfg.volume, { onStarted: (i) => { starts.push(p); hooks.onStarted(i); }, onEnded: hooks.onEnded }),
  });
  s.configure(N, on("once", { soundType: "crispTick" }));
  s.admit(N, ["b-1"]);
  await tick(40);
  s.admit(N, ["b-2"]);
  s.admit(N, ["b-3"]);
  await tick(40);
  check("blocked: one resume attempt, none spent, all three still owed their sound", made[0]?.resumes === 1 && starts.length === 0 && pend(s, N).every((e) => e.remaining === 1) && pend(s, N).length === 3, { resumes: made[0]?.resumes, pend: pend(s, N) });
  if (made[0]) made[0].resumeMode = "ok";
  check("a recovery signal (gesture / context running) is accepted", s.audioMayBeReady?.() === true);
  await waitFor(() => starts.length >= 1, 1000);
  await tick(400);
  check("…one shared sound then covers all three, exactly once", starts.length === 1 && pend(s, N).length === 0, { starts: starts.length, pend: pend(s, N) });
  s.dispose();
  delete window.AudioContext;
}
{
  /* A live attempt stuck waiting on a resume must not wedge a Settings audition as "busy". */
  const { Ctx, made } = movingCtxClass({ state: "suspended", resume: "never" });
  window.AudioContext = Ctx;
  const AS = await load("src/lib/alertSound.js", true);
  AS.startAlertSound("bell", 0.8);
  if (made[0]) made[0].state = "running";
  const aud = await AS.auditionAlertSound("chime", 0.5);
  check("a pending (unscheduled) live attempt never blocks an audition", aud.ok === true, aud);
  aud.stop?.();
  delete window.AudioContext;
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
    const added = [], removed = [];
    const addL = window.addEventListener.bind(window), remL = window.removeEventListener.bind(window);
    window.addEventListener = (t, f, o) => { added.push(t); addL(t, f, o); };
    window.removeEventListener = (t, f, o) => { removed.push(t); remL(t, f, o); };
    const rt2 = U.createLiveAlertRuntime("kitchen", "qa-live-2", [C, N]);
    rt2.dispose();
    window.addEventListener = addL; window.removeEventListener = remL;
    check("130.3b: the recovery listeners (pointer, key) are removed on dispose", added.length === 2 && JSON.stringify(added.sort()) === JSON.stringify(removed.sort()), { added, removed });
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
  const rsf = fn("RepeatChoice");
  check("selector: prev / name / next inside one group, no caret", /className=\{`ssf__box/.test(ssf) && /role="group"/.test(ssf) && /ssf__arrow--prev/.test(ssf) && /ssf__arrow--next/.test(ssf) && !/ChevronDown/.test(ssf));
  check("selector: the field id stays on the name button", /ref=\{triggerRef\}\s*\n\s*id=\{id\}\s*\n\s*type="button"\s*\n\s*className="ssf__pick"/.test(ssf));
  check("selector: Play / Stop is a separate button", /className=\{`ssf__play/.test(ssf));
  /* 130.3b — replaces "a themed menu of exactly three radio items": the
     owner chose the Receipt Language segmented control instead. */
  check("Repeat: the Receipt Language SegmentedChoice with all three modes, no menu, no select", /<SegmentedChoice/.test(rsf) && /REPEAT_MODES\.map/.test(rsf) && !/AnchoredPopover|role="menu"|menuitemradio|<select|ChevronDown/.test(rsf) && !/RepeatSelectField|RepeatMenu|srep__trigger/.test(ctl));
  check("Repeat: master off disables the group but keeps the stored choice", /disabled=\{!!disabled\}/.test(rsf) && /value=\{current\}/.test(rsf));
  check("Repeat: changing it plays nothing", rsf && !/audition|play\(/.test(rsf));
  const sc = read("src/screens/admin/settings/SettingsControls.jsx");
  check("SegmentedChoice: group disabled is opt-in (default off) and keeps radio semantics", /disabled = false,/.test(sc) && /role="radiogroup"/.test(sc) && /role="radio"/.test(sc) && /if \(disabled\) return;/.test(sc));
  check("Receipt Language still uses the same SegmentedChoice, unchanged call", /<SegmentedChoice\s+id="st-receipt-language"\s+labelledBy="st-lang-receipt"\s+describedBy="st-lang-receipt-hint"/.test(read("src/screens/admin/settings/ExperienceControls.jsx")));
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
  check("touch: the selector, play and Repeat reach 44px", /@media \(pointer:coarse\)\{[\s\S]{0,400}\.ssf__box\{height:44px/.test(css) && /\.sal2 \.srep-seg\{min-height:44px\}/.test(css));
  check("the shared segmented styles are not edited for Repeat (scoped under .sal2 .srep-seg)", /\.st-seg\{\s*display:grid;grid-template-columns:repeat\(var\(--st-seg-n,2\),minmax\(0,1fr\)\);gap:3px;/.test(css) && !/\.srep__trigger|\.srep-opt|\.srep-pop/.test(css));
  check("Repeat: the shared focus ring and selected pill are untouched for Receipt Language", /\n\.st-seg__opt\.is-on\{background:var\(--gold\);border-color:var\(--gold\);color:var\(--on-primary\)\}/.test(css) && /\n\.st-seg__opt:focus-visible\{outline:2px solid var\(--gold\);outline-offset:1px\}/.test(css));
  check("Repeat: focus and selection draw in the contrast-solved --gold-ring, scoped to Repeat", /\.sal2 \.srep-seg \.st-seg__opt\.is-on\{border-color:var\(--gold-ring\)\}/.test(css) && /\.sal2 \.srep-seg \.st-seg__opt:focus-visible\{outline-color:var\(--gold-ring\)\}/.test(css));
  check("Repeat: whole words at every column width — only the long third label may wrap, never truncate", /\.sal2 \.srep\{container:srep\/inline-size\}/.test(css) && /\.sal2 \.srep-seg \.st-seg__opt:not\(:last-child\)\{white-space:nowrap\}/.test(css) && /@container srep \(max-width:289\.98px\)\{\s*\.sal2 \.srep-seg\{width:100%;max-width:none\}/.test(css) && !/\.srep-seg[^{]*\{[^}]*text-overflow:ellipsis/.test(css));
  check("Repeat touch: the end segments' hit areas reach the track's ends", /\.sal2 \.srep-seg \.st-seg__opt:first-child::after\{inset-inline-start:-5px\}/.test(css) && /\.sal2 \.srep-seg \.st-seg__opt:last-child::after\{inset-inline-end:-5px\}/.test(css));
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log("\nFailures:\n  " + failures.join("\n  ")); process.exit(1); }
process.exit(0);
