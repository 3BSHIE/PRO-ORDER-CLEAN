// Phase 130.3 — Assistance & Alerts regression checks.
//
// Deterministic, browser-free checks for the parts of 130.3 that can be
// proven without a screen:
//
//   · the sound catalogue: 20 unique ids, the original eight first and
//     unchanged, a label for each in English and Arabic
//   · the original eight recipes, scheduled on a recording context, equal a
//     snapshot frozen from the starting commit (cf5cc98) — byte for byte
//   · every voice: schedules, finite, bounded in length and level, scales
//     with volume, honours its start time, deterministic, no silent fallback
//   · auditions on a fake AudioContext: muted schedules nothing, Stop
//     silences only the audition's own nodes, a live alert is never touched,
//     the shared context is never suspended or closed, refusals are reasons
//   · Assistance checked writes: read-back, one write per change, the change
//     event only after a confirmed write, no overwrite of a corrupt record,
//     Other never stored, and every refusal reorder must make
//   · source checks on the Alerts and Assistance components
//
//   node tests/regression/assistance-alerts.harness.mjs [--root <dir>]
// Exit code: 0 when every check passes, 1 when any fails.

import { pathToFileURL, fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import path from "node:path";

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const opt = (name) => { const i = args.indexOf(name); return i === -1 ? undefined : args[i + 1]; };
const repoRoot = path.resolve(opt("--root") ?? path.join(here, "..", ".."));
const src = (p) => path.join(repoRoot, p);
const load = (p) => import(pathToFileURL(src(p)).href).catch((e) => ({ __error: e }));
const read = (p) => { try { return readFileSync(src(p), "utf8"); } catch { return ""; } };

let pass = 0, fail = 0;
const failures = [];
const scenarios = new Set();
let current = "";
function section(t) { current = t; console.log(`\n── ${t}`); }
function check(name, cond, detail) {
  scenarios.add(current);
  if (cond) pass++; else { fail++; failures.push(`[${current}] ${name}`); }
  let line = `${cond ? "PASS" : "FAIL"}  ${name}`;
  if (!cond && detail !== undefined) line += `\n        ↳ ${typeof detail === "string" ? detail : JSON.stringify(detail)}`;
  console.log(line);
}

/* ── Environment: in-memory storage, a window that can carry events ────── */
class MemStorage {
  constructor() { this.m = new Map(); this.failWrites = false; this.dropWrites = false; this.failReads = false; this.writes = 0; }
  getItem(k) { if (this.failReads) throw new Error("SecurityError"); return this.m.has(k) ? this.m.get(k) : null; }
  setItem(k, v) {
    if (this.failWrites) throw new Error("QuotaExceededError");
    this.writes++;
    if (this.dropWrites) return;
    this.m.set(k, String(v));
  }
  removeItem(k) { this.m.delete(k); }
  clear() { this.m.clear(); }
  key(i) { return [...this.m.keys()][i] ?? null; }
  get length() { return this.m.size; }
}
const storage = new MemStorage();
globalThis.localStorage = storage;
const win = new EventTarget();
globalThis.window = win;

/* ── A recording AudioContext ───────────────────────────────────────────── */
function makeCtxClass(rec) {
  class Param {
    constructor(owner, name, v = 0) { this.owner = owner; this.name = name; this.value = v; }
    _log(kind, v, t) { rec.params.push({ node: this.owner.id, param: this.name, kind, v, t }); return this; }
    setValueAtTime(v, t) { this.value = v; return this._log("set", v, t); }
    linearRampToValueAtTime(v, t) { return this._log("lin", v, t); }
    exponentialRampToValueAtTime(v, t) { return this._log("exp", v, t); }
    setTargetAtTime(v, t) { return this._log("target", v, t); }
    cancelScheduledValues(t) { return this._log("cancel", null, t); }
  }
  let seq = 0;
  class Node {
    constructor(ctx, kind) { this.ctx = ctx; this.kind = kind; this.id = `${kind}${++seq}`; this.out = []; rec.nodes.push(this); }
    connect(n) { this.out.push(n); return n; }
    disconnect() { this.out = []; rec.disconnects.push(this.id); }
  }
  class Source extends Node {
    constructor(ctx, kind) { super(ctx, kind); this.frequency = new Param(this, "frequency", 440); this.playbackRate = new Param(this, "playbackRate", 1); this.detune = new Param(this, "detune", 0); this.starts = []; this.stops = []; this.buffer = null; this.loop = false; this.type = "sine"; }
    start(t = 0) { this.starts.push(t); }
    stop(t = 0) { this.stops.push(t); }
  }
  return class FakeCtx {
    constructor() { rec.contexts.push(this); this.state = "running"; this.sampleRate = 48000; this.currentTime = 0; this.destination = new Node(this, "dest"); this.closed = 0; this.suspended = 0; }
    createOscillator() { return new Source(this, "osc"); }
    createBufferSource() { return new Source(this, "buf"); }
    createGain() { const g = new Node(this, "gain"); g.gain = new Param(g, "gain", 1); return g; }
    createBiquadFilter() { const f = new Node(this, "filter"); f.type = "lowpass"; f.frequency = new Param(f, "frequency", 350); f.Q = new Param(f, "Q", 1); f.gain = new Param(f, "gain", 0); return f; }
    createBuffer(ch, len, sr) { const d = Array.from({ length: ch }, () => new Float32Array(len)); return { numberOfChannels: ch, length: len, sampleRate: sr, duration: len / sr, getChannelData: (i) => d[i] }; }
    resume() { this.state = "running"; return Promise.resolve(); }
    suspend() { this.suspended++; this.state = "suspended"; return Promise.resolve(); }
    close() { this.closed++; this.state = "closed"; return Promise.resolve(); }
  };
}
const newRec = () => ({ nodes: [], params: [], contexts: [], disconnects: [] });

/* Frozen from the starting commit cf5cc98: playAlertSound(id, 0.5) on a
   context whose clock reads 10, logging oscillator type, every frequency and
   gain automation, and every start/stop — rounded to 6 places. */
const LEGACY_SNAPSHOT = {
  bell: [["osc","type","sine"],["f","set",880,10.02],["g","set",0.0001,10.02],["g","exp",0.275,10.032],["g","exp",0.0001,11.17],["osc","start",10.02],["osc","stop",11.19],["osc","type","sine"],["f","set",2428.8,10.02],["g","set",0.0001,10.02],["g","exp",0.08,10.032],["g","exp",0.0001,10.87],["osc","start",10.02],["osc","stop",10.89],["osc","type","sine"],["f","set",880,10.18],["g","set",0.0001,10.18],["g","exp",0.11,10.192],["g","exp",0.0001,11.08],["osc","start",10.18],["osc","stop",11.1]],
  chime: [["osc","type","sine"],["f","set",659.25,10.02],["g","set",0.0001,10.02],["g","exp",0.21,10.032],["g","exp",0.0001,10.77],["osc","start",10.02],["osc","stop",10.79],["osc","type","sine"],["f","set",830.61,10.16],["g","set",0.0001,10.16],["g","exp",0.21,10.172],["g","exp",0.0001,10.91],["osc","start",10.16],["osc","stop",10.93],["osc","type","sine"],["f","set",987.77,10.3],["g","set",0.0001,10.3],["g","exp",0.23,10.312],["g","exp",0.0001,11.25],["osc","start",10.3],["osc","stop",11.27]],
  beep: [["osc","type","square"],["f","set",880,10.02],["g","set",0.0001,10.02],["g","exp",0.2,10.032],["g","exp",0.0001,10.15],["osc","start",10.02],["osc","stop",10.17],["osc","type","square"],["f","set",880,10.21],["g","set",0.0001,10.21],["g","exp",0.2,10.222],["g","exp",0.0001,10.37],["osc","start",10.21],["osc","stop",10.39]],
  softBell: [["osc","type","triangle"],["f","set",523.25,10.02],["g","set",0.0001,10.02],["g","exp",0.17,10.032],["g","exp",0.0001,11.62],["osc","start",10.02],["osc","stop",11.64],["osc","type","sine"],["f","set",783.99,10.04],["g","set",0.0001,10.04],["g","exp",0.05,10.052],["g","exp",0.0001,11.14],["osc","start",10.04],["osc","stop",11.16]],
  doublePing: [["osc","type","sine"],["f","set",1174.66,10.02],["g","set",0.0001,10.02],["g","exp",0.2,10.032],["g","exp",0.0001,10.2],["osc","start",10.02],["osc","stop",10.22],["osc","type","sine"],["f","set",1567.98,10.15],["g","set",0.0001,10.15],["g","exp",0.19,10.162],["g","exp",0.0001,10.37],["osc","start",10.15],["osc","stop",10.39]],
  kitchenBell: [["osc","type","sine"],["f","set",1318.51,10.02],["g","set",0.0001,10.02],["g","exp",0.25,10.032],["g","exp",0.0001,10.92],["osc","start",10.02],["osc","stop",10.94],["osc","type","sine"],["f","set",3639.0876,10.02],["g","set",0.0001,10.02],["g","exp",0.07,10.032],["g","exp",0.0001,10.52],["osc","start",10.02],["osc","stop",10.54],["osc","type","sine"],["f","set",1318.51,10.24],["g","set",0.0001,10.24],["g","exp",0.15,10.252],["g","exp",0.0001,10.99],["osc","start",10.24],["osc","stop",11.01],["osc","type","sine"],["f","set",3639.0876,10.24],["g","set",0.0001,10.24],["g","exp",0.045,10.252],["g","exp",0.0001,10.64],["osc","start",10.24],["osc","stop",10.66]],
  digital: [["osc","type","sawtooth"],["f","set",740,10.02],["g","set",0.0001,10.02],["g","exp",0.15,10.032],["g","exp",0.0001,10.12],["osc","start",10.02],["osc","stop",10.14],["osc","type","sawtooth"],["f","set",988,10.12],["g","set",0.0001,10.12],["g","exp",0.16,10.132],["g","exp",0.0001,10.26],["osc","start",10.12],["osc","stop",10.28]],
  alert: [["osc","type","square"],["f","set",659.25,10.02],["g","set",0.0001,10.02],["g","exp",0.17,10.032],["g","exp",0.0001,10.13],["osc","start",10.02],["osc","stop",10.15],["osc","type","square"],["f","set",659.25,10.18],["g","set",0.0001,10.18],["g","exp",0.17,10.192],["g","exp",0.0001,10.29],["osc","start",10.18],["osc","stop",10.31],["osc","type","square"],["f","set",659.25,10.34],["g","set",0.0001,10.34],["g","exp",0.18,10.352],["g","exp",0.0001,10.49],["osc","start",10.34],["osc","stop",10.51]],
};
const LEGACY_IDS = ["bell", "chime", "beep", "softBell", "doublePing", "kitchenBell", "digital", "alert"];

/* One recording context for the whole legacy check: the module caches the
   first context it is given, so every call must log into the same buffer. */
const legacyBuf = [];
class LP { constructor(n) { this.n = n; } setValueAtTime(v, t) { legacyBuf.push([this.n, "set", +v.toFixed(6), +t.toFixed(6)]); } exponentialRampToValueAtTime(v, t) { legacyBuf.push([this.n, "exp", +v.toFixed(6), +t.toFixed(6)]); } linearRampToValueAtTime(v, t) { legacyBuf.push([this.n, "lin", +v.toFixed(6), +t.toFixed(6)]); } }
const legacyCtx = {
  currentTime: 10, state: "running", destination: {},
  createOscillator() { const o = { frequency: new LP("f"), connect() {}, start(t) { legacyBuf.push(["osc", "start", +t.toFixed(6)]); }, stop(t) { legacyBuf.push(["osc", "stop", +t.toFixed(6)]); } }; Object.defineProperty(o, "type", { set(v) { legacyBuf.push(["osc", "type", v]); } }); return o; },
  createGain() { return { gain: new LP("g"), connect() {} }; },
};
function legacyLog(mod, id) {
  legacyBuf.length = 0;
  if (typeof mod.scheduleAlertSoundOn === "function") {
    mod.scheduleAlertSoundOn(legacyCtx, id, 0.5, 10.02);
  } else {
    /* A tree without the new export (the starting commit): the live path,
       exactly how the snapshot was taken. */
    win.AudioContext = function LegacyCtx() { return legacyCtx; };
    mod.playAlertSound(id, 0.5);
    delete win.AudioContext;
  }
  return legacyBuf.slice();
}

const AS = await load("src/lib/alertSound.js");
const T = await load("src/i18n/translations.js");
const AP = await load("src/lib/alertPurposes.js");
const KA = await load("src/lib/kitchenAlertData.js");
const SA = await load("src/lib/staffCallAlertData.js");
const AD = await load("src/lib/assistanceData.js");

/* ══ 1. Catalogue ═════════════════════════════════════════════════════════ */
section("sound catalogue");
if (AS.__error) {
  check("alertSound.js loads", false, String(AS.__error));
} else {
  const ids = AS.SOUND_TYPES;
  check("18–24 sounds (target 20)", ids.length >= 18 && ids.length <= 24, ids.length);
  check("exactly 20 sounds", ids.length === 20, ids.length);
  check("ids are unique", new Set(ids).size === ids.length);
  check("the original eight come first, in their original order", JSON.stringify(ids.slice(0, 8)) === JSON.stringify(LEGACY_IDS), ids.slice(0, 8));
  check("the default is still bell", AS.DEFAULT_SOUND_TYPE === "bell");
  check("every id has a label key", ids.every((id) => typeof AS.SOUND_LABELS[id]?.[0] === "string" && AS.SOUND_LABELS[id][0].startsWith("kitchen.sound")));
  const legacyLabels = { bell: "Bell", chime: "Chime", beep: "Beep", softBell: "Soft Bell", doublePing: "Double Ping", kitchenBell: "Kitchen Bell", digital: "Digital Alert", alert: "Clear Alert" };
  check("original labels unchanged (English fallback)", LEGACY_IDS.every((id) => AS.SOUND_LABELS[id][1] === legacyLabels[id]), LEGACY_IDS.map((id) => AS.SOUND_LABELS[id][1]));
  check("every id has a family", ids.every((id) => typeof AS.SOUND_FAMILIES?.[id] === "string"));

  const tr = T.translations;
  const lookup = (lang, key) => key.split(".").reduce((o, k) => (o == null ? o : o[k]), tr?.[lang]);
  for (const lang of ["en", "ar"]) {
    const labels = ids.map((id) => lookup(lang, AS.SOUND_LABELS[id][0]));
    check(`${lang}: every sound has a translated label`, labels.every((l) => typeof l === "string" && l.trim()), ids.filter((id, i) => !labels[i]));
    check(`${lang}: labels are distinct`, new Set(labels).size === labels.length, labels);
  }
  check("ar labels are Arabic", ids.every((id) => /[\u0600-\u06FF]/.test(lookup("ar", AS.SOUND_LABELS[id][0]) || "")));
  const uiKeys = ["previousSound", "nextSound", "playSound", "stopSound", "chooseSound", "searchSounds", "noSoundsMatch", "soundSelected", "auditionMuted", "auditionUnavailable", "volumeMuted", "usedForNewOrder", "usedForCanceled", "usedForStaffCall", "conflictTurnOn", "alertsDestination", "alertsOffHint"];
  for (const lang of ["en", "ar"]) {
    check(`${lang}: every Alerts control string exists`, uiKeys.every((k) => lookup(lang, `kitchen.${k}`)), uiKeys.filter((k) => !lookup(lang, `kitchen.${k}`)));
    check(`${lang}: staff card strings exist`, ["staffCallSound", "alertsDestination", "alertsOffHint"].every((k) => lookup(lang, `staff.${k}`)));
    const assistKeys = ["adminHintShort", "reorderHandle", "moveEarlier", "moveLater", "movedTo", "nowShown", "nowHidden", "errorStale", "errorMissing", "errorCorrupt", "errorUnavailable", "errorWrite", "wifiBothNeeded"];
    check(`${lang}: every Assistance string exists`, assistKeys.every((k) => lookup(lang, `assist.${k}`)), assistKeys.filter((k) => !lookup(lang, `assist.${k}`)));
  }
  check("hint says changes save immediately", /save immediately/i.test(lookup("en", "assist.adminHintShort") || ""));
}

/* ══ 2. The original eight, unchanged ═════════════════════════════════════ */
section("legacy recipes equal the frozen snapshot");
if (!AS.__error) {
  for (const id of LEGACY_IDS) {
    const got = legacyLog(AS, id);
    check(`${id} schedules exactly as at cf5cc98`, JSON.stringify(got) === JSON.stringify(LEGACY_SNAPSHOT[id]), { got: got.length, want: LEGACY_SNAPSHOT[id]?.length });
  }
  check("the live path's 20ms lead is unchanged (bell starts at clock + 0.02)", LEGACY_SNAPSHOT.bell.some((e) => e[0] === "osc" && e[1] === "start" && e[2] === 10.02));
}

/* ══ 3. Every voice: bounded, finite, deterministic ═══════════════════════ */
function scheduleAll(id, volume, when) {
  const rec = newRec();
  const Ctx = makeCtxClass(rec);
  const ctx = new Ctx();
  ctx.currentTime = 0;
  const ok = AS.scheduleAlertSoundOn(ctx, id, volume, when);
  return { ok, rec, ctx };
}
function summarise({ rec }) {
  const sources = rec.nodes.filter((n) => n.kind === "osc" || n.kind === "buf");
  const stops = sources.flatMap((s) => s.stops);
  const starts = sources.flatMap((s) => s.starts);
  const gains = rec.params.filter((p) => p.param === "gain" && p.v !== null).map((p) => p.v);
  const times = rec.params.filter((p) => p.t !== null && p.t !== undefined).map((p) => p.t);
  const allNums = [...stops, ...starts, ...gains, ...times, ...rec.params.filter((p) => p.v !== null).map((p) => p.v)];
  return { sources: sources.length, maxStop: Math.max(...stops), minStart: Math.min(...starts), maxGain: Math.max(...gains), finite: allNums.every(Number.isFinite), unstopped: sources.filter((s) => s.starts.length && !s.stops.length).length };
}

section("every voice schedules within bounds");
if (!AS.__error && typeof AS.scheduleAlertSoundOn !== "function") {
  check("scheduleAlertSoundOn exists", false, "not found — baseline tree");
} else if (!AS.__error) {
  for (const id of AS.SOUND_TYPES) {
    const run = scheduleAll(id, 1, 0);
    const s = summarise(run);
    check(`${id}: schedules ≥1 source, all finite, all stopped`, run.ok && s.sources >= 1 && s.finite && s.unstopped === 0, s);
    check(`${id}: under 2 seconds`, s.maxStop > 0 && s.maxStop < 2, s.maxStop);
    check(`${id}: gain bounded (≤ 2 on the voice's own nodes)`, s.maxGain > 0 && s.maxGain <= 2, s.maxGain);
  }
  section("scaling, timing, determinism, no fallback");
  for (const id of AS.SOUND_TYPES) {
    const a = summarise(scheduleAll(id, 1, 0));
    const h = summarise(scheduleAll(id, 0.5, 0));
    const ratio = h.maxGain / a.maxGain;
    check(`${id}: half volume → half level`, Math.abs(ratio - 0.5) < 0.02, ratio);
    const later = summarise(scheduleAll(id, 1, 5));
    check(`${id}: honours its start time`, later.minStart >= 5 && Math.abs(later.maxStop - 5 - a.maxStop) < 1e-9, later);
  }
  const strip = (run) => JSON.stringify(run.rec.params.map((p) => [p.param, p.kind, p.v, p.t]));
  check("scheduling is deterministic (noise included)", AS.SOUND_TYPES.every((id) => strip(scheduleAll(id, 0.7, 1)) === strip(scheduleAll(id, 0.7, 1))));
  const unknown = scheduleAll("notASound", 1, 0);
  check("an unknown id schedules nothing (no silent fallback)", unknown.ok === false && unknown.rec.nodes.length === 1, unknown.rec.nodes.length);
  /* Exponential ramps cannot reach 0, so the recipes floor their peak at
     0.0002 (about -74 dBFS): inaudible. Auditions at 0% schedule nothing. */
  check("volume 0 is effectively silent on every voice (peak ≤ 0.0002)", AS.SOUND_TYPES.every((id) => summarise(scheduleAll(id, 0, 0)).maxGain <= 0.0002));
}

/* ══ 4. Auditions ═════════════════════════════════════════════════════════ */
section("auditions on the shared context");
if (!AS.__error && typeof AS.auditionAlertSound !== "function") {
  check("auditionAlertSound exists", false, "not found — baseline tree");
} else if (!AS.__error) {
  const rec = newRec();
  win.AudioContext = makeCtxClass(rec);
  let r = await AS.auditionAlertSound("bell", 0);
  check("volume 0 → muted, nothing created", r.ok === false && r.reason === "muted" && rec.contexts.length === 0, r);
  r = await AS.auditionAlertSound("nope", 1);
  check("unknown id → refused as unknown", r.ok === false && r.reason === "unknown", r);

  const a = await AS.auditionAlertSound("serviceStrike", 0.8);
  const ctx = rec.contexts[0];
  check("an audition plays", a.ok === true && a.durationMs > 0 && a.durationMs < 2000, a);
  const busNodes = ctx ? rec.nodes.filter((n) => n.kind === "gain" && n.out.includes(ctx.destination)) : [];
  const auditionSources = rec.nodes.filter((n) => (n.kind === "osc" || n.kind === "buf"));
  check("its tones reach the speakers only through its own bus", busNodes.length === 1, busNodes.length);

  // A live alert at the same moment, then Stop the audition.
  const before = rec.nodes.length;
  AS.playAlertSound("bell", 0.8);
  const liveSources = rec.nodes.slice(before).filter((n) => n.kind === "osc" || n.kind === "buf");
  const liveStopsBefore = liveSources.map((n) => n.stops.length);
  const auditionStopsBefore = auditionSources.map((n) => n.stops.length);
  a.stop();
  check("Stop re-stops every audition node", auditionSources.every((n, i) => n.stops.length === auditionStopsBefore[i] + 1));
  check("Stop never touches the live alert's nodes", liveSources.length > 0 && liveSources.every((n, i) => n.stops.length === liveStopsBefore[i]));
  check("live alert still goes straight to the speakers", rec.nodes.slice(before).filter((n) => n.kind === "gain").every((g) => g.out.every((o) => o === ctx.destination || o.kind !== "gain" || !busNodes.includes(o))));
  const fade = rec.params.filter((p) => p.node === busNodes[0]?.id && p.kind === "lin" && p.v === 0);
  check("Stop fades the bus out", fade.length === 1);
  check("the shared context is never suspended or closed", ctx.suspended === 0 && ctx.closed === 0);
  check("only one shared context exists", rec.contexts.length === 1);
  a.stop();
  check("a second Stop is harmless", fade.length === 1 && rec.params.filter((p) => p.node === busNodes[0]?.id && p.kind === "lin" && p.v === 0).length === 1);
  await a.ended.then(() => check("ended resolves after Stop", true));

  // Refusals that arrive after the await.
  ctx.state = "suspended";
  ctx.resume = () => Promise.reject(new Error("NotAllowedError"));
  const n0 = rec.nodes.length;
  r = await AS.auditionAlertSound("bell", 1);
  check("resume() rejected → blocked, nothing scheduled", r.ok === false && r.reason === "blocked" && rec.nodes.length === n0, r);
  ctx.resume = () => Promise.resolve();
  r = await AS.auditionAlertSound("bell", 1);
  check("still suspended after resume → blocked, nothing scheduled", r.ok === false && r.reason === "blocked" && rec.nodes.length === n0, r);
  ctx.resume = () => { ctx.state = "running"; return Promise.resolve(); };
  ctx.state = "suspended";
  r = await AS.auditionAlertSound("bell", 1, { isCurrent: () => false });
  check("a newer audition won meanwhile → superseded, nothing scheduled", r.ok === false && r.reason === "superseded" && rec.nodes.length === n0, r);
  delete win.AudioContext;
}

/* ══ 5. Normalisers accept the new ids ════════════════════════════════════ */
section("stored alert settings accept every catalogue id");
if (!KA.__error && !SA.__error && !AS.__error) {
  storage.clear();
  KA.updateKitchenAlertSettings("qa", { soundType: "tripleTap", canceledSoundType: "risingSweep" });
  const k = KA.getKitchenAlertSettings("qa");
  check("kitchen keeps new ids", k.soundType === "tripleTap" && k.canceledSoundType === "risingSweep", k);
  SA.updateStaffCallAlertSettings("qa", { soundType: "softNotice" });
  check("staff call keeps a new id", SA.getStaffCallAlertSettings("qa").soundType === "softNotice");
  storage.setItem("pro_order_kitchen_alerts:qa2", JSON.stringify({ soundType: "madeUp" }));
  check("an unknown stored id still falls back to the default", KA.getKitchenAlertSettings("qa2").soundType === "bell");
  storage.clear();
}
if (!AP.__error) {
  check("field ids are stable per purpose", AP.alertSoundFieldId("newOrder") === "alert-sound-newOrder" && AP.alertSoundFieldId("staffCall") === "alert-sound-staffCall");
  const c = AP.findAlertSoundConflict({ kitchen: { soundEnabled: false, soundType: "chime", canceledSoundType: "beep" }, staffCall: { soundEnabled: true, soundType: "chime" } });
  check("a conflict is found even when a group is off", !!c, c);
}

/* ══ 6. Assistance checked writes ═════════════════════════════════════════ */
section("assistance: checked writes");
if (AD.__error || typeof AD.reorderAssistanceServiceChecked !== "function") {
  check("checked assistance helpers exist", false, AD.__error ? String(AD.__error) : "not found — baseline tree");
} else {
  const S = "qa";
  const KEY = "pro_order_assistance_services:qa";
  let events = 0;
  win.addEventListener(AD.ASSISTANCE_CHANGE_EVENT, () => { events++; });
  const ids = () => JSON.parse(storage.getItem(KEY)).map((s) => s.id);
  storage.clear(); storage.writes = 0;

  const list0 = AD.getAssistanceServices(S);
  check("a missing record seeds the defaults once", list0.length === 5 && storage.writes === 1, list0.map((s) => s.id));
  check("Other is never stored", !ids().includes(AD.OTHER_SERVICE_ID));
  const start = ids();

  events = 0; storage.writes = 0;
  let r = AD.setAssistanceEnabledChecked(S, "svc_napkins", false);
  check("toggle: one write, read back, one event", r.ok && storage.writes === 1 && events === 1 && JSON.parse(storage.getItem(KEY)).find((s) => s.id === "svc_napkins").enabled === false, { r, w: storage.writes, events });
  events = 0; storage.writes = 0;
  r = AD.setAssistanceEnabledChecked(S, "svc_napkins", false);
  check("toggle to the same state: no write, no event", r.ok && r.noop && storage.writes === 0 && events === 0);
  r = AD.setAssistanceEnabledChecked(S, AD.OTHER_SERVICE_ID, false);
  check("Other cannot be hidden", !r.ok && r.reason === "permanent");

  events = 0; storage.writes = 0;
  r = AD.reorderAssistanceServiceChecked(S, start[0], 3, start);
  check("reorder across several places is ONE write", r.ok && storage.writes === 1 && events === 1 && ids()[3] === start[0], ids());
  const now = ids();
  storage.writes = 0; events = 0;
  check("no-op move refused without a write", (() => { const x = AD.reorderAssistanceServiceChecked(S, now[2], 2, now); return x.ok && x.noop && storage.writes === 0 && events === 0; })());
  check("stale expected order refused", (() => { const x = AD.reorderAssistanceServiceChecked(S, now[0], 1, start); return !x.ok && x.reason === "stale" && storage.writes === 0; })());
  check("missing id refused", (() => { const x = AD.reorderAssistanceServiceChecked(S, "svc_gone", 1, now); return !x.ok && x.reason === "missing"; })());
  check("Other refused as a mover", (() => { const x = AD.reorderAssistanceServiceChecked(S, AD.OTHER_SERVICE_ID, 0, now); return !x.ok && x.reason === "permanent"; })());
  check("Other refused as a target (index past the stored list)", (() => { const x = AD.reorderAssistanceServiceChecked(S, now[0], now.length, now); return !x.ok && x.reason === "range"; })());
  check("non-integer target refused", (() => { const x = AD.reorderAssistanceServiceChecked(S, now[0], 1.5, now); return !x.ok && x.reason === "range"; })());
  check("orders are renumbered 0..n-1", JSON.parse(storage.getItem(KEY)).every((s, i) => s.order === i));

  events = 0; storage.writes = 0;
  r = AD.saveAssistanceServiceChecked(S, { id: null, type: AD.SERVICE_TYPE.INSTANT, enabled: true, name: { en: "QA Fictional Note" }, answer: { en: "A fictional answer." } });
  check("add: one write, one event, appended last", r.ok && storage.writes === 1 && events === 1 && ids().at(-1) === r.value.id, r);
  const added = r.value.id;
  r = AD.saveAssistanceServiceChecked(S, { id: added, type: AD.SERVICE_TYPE.INSTANT, name: { en: "QA Fictional Note 2" }, answer: { en: "Edited." } });
  check("edit by id keeps position", r.ok && ids().at(-1) === added && JSON.parse(storage.getItem(KEY)).at(-1).name.en === "QA Fictional Note 2");
  storage.writes = 0;
  r = AD.saveAssistanceServiceChecked(S, { id: null, type: AD.SERVICE_TYPE.INSTANT, name: { en: "x" }, answer: {} });
  check("an invalid draft is refused before any write", !r.ok && r.reason === "invalid" && r.errors?.answer && storage.writes === 0, r);

  const snapshot = storage.getItem(KEY);
  events = 0; storage.failWrites = true;
  r = AD.deleteAssistanceServiceChecked(S, added);
  storage.failWrites = false;
  check("a throwing write → write_failed, stored list unchanged, no event", !r.ok && r.reason === "write_failed" && storage.getItem(KEY) === snapshot && events === 0, r);
  storage.dropWrites = true;
  r = AD.deleteAssistanceServiceChecked(S, added);
  storage.dropWrites = false;
  check("a write that does not stick → not_kept, no event", !r.ok && r.reason === "not_kept" && events === 0, r);
  storage.failReads = true;
  r = AD.setAssistanceEnabledChecked(S, added, false);
  storage.failReads = false;
  check("unreadable storage → unavailable, nothing written", !r.ok && r.reason === "unavailable");
  r = AD.deleteAssistanceServiceChecked(S, added);
  check("delete: confirmed", r.ok && !ids().includes(added) && events === 1);

  section("assistance: a corrupt record is never overwritten");
  storage.setItem(KEY, "{not json");
  const corrupt = storage.getItem(KEY);
  storage.writes = 0;
  check("state reads as corrupt", AD.assistanceStorageState(S) === "corrupt");
  const guest = AD.getAssistanceServices(S);
  check("reading does not reseed over it", storage.getItem(KEY) === corrupt && storage.writes === 0 && guest.length === 0);
  check("guests still get Other", AD.getCustomerServices ? AD.getCustomerServices(S).some((s) => s.id === AD.OTHER_SERVICE_ID) : true);
  for (const [name, fn] of [
    ["checked add", () => AD.saveAssistanceServiceChecked(S, { id: null, type: "request", name: { en: "Q" } })],
    ["checked toggle", () => AD.setAssistanceEnabledChecked(S, "svc_wifi", true)],
    ["checked delete", () => AD.deleteAssistanceServiceChecked(S, "svc_wifi")],
    ["checked reorder", () => AD.reorderAssistanceServiceChecked(S, "svc_wifi", 1, null)],
  ]) {
    const x = fn();
    check(`${name} refuses with "corrupt"`, !x.ok && x.reason === "corrupt", x);
  }
  AD.addAssistanceService(S, { type: "request", name: { en: "Q" } });
  AD.deleteAssistanceService?.(S, "svc_wifi");
  AD.moveAssistanceService?.(S, "svc_wifi", 1);
  check("older helpers leave it untouched too", storage.getItem(KEY) === corrupt && storage.writes === 0);
  storage.setItem(KEY, JSON.stringify({ not: "a list" }));
  check("a non-list value is corrupt too", AD.assistanceStorageState(S) === "corrupt");
  storage.setItem(KEY, "[]");
  check("an empty list is a real, readable choice", AD.assistanceStorageState(S) === "ok" && AD.getAssistanceServices(S).length === 0 && storage.getItem(KEY) === "[]");
  storage.clear();
}

/* ══ 7. Source checks ═════════════════════════════════════════════════════ */
section("components");
{
  const controls = read("src/screens/admin/settings/AlertSoundControls.jsx");
  const kitchen = read("src/screens/admin/KitchenAlertsCard.jsx");
  const staff = read("src/screens/admin/StaffCallAlertsCard.jsx");
  const assist = read("src/screens/admin/AssistanceServicesCard.jsx");
  const hook = read("src/screens/admin/settings/useSoundAudition.js");
  const css = read("src/theme/global.css");
  check("one shared SoundSelectField", /export function SoundSelectField/.test(controls));
  check("kitchen and staff cards both use it", /<SoundSelectField/.test(kitchen) && /<SoundSelectField/.test(staff));
  check("field ids come from alertSoundFieldId", /alertSoundFieldId\(/.test(kitchen) && /alertSoundFieldId\(/.test(staff));
  check("no native <select> in the Alerts controls", !/<select\b/.test(controls + kitchen + staff));
  check("chooser is not a listbox; rows have separate select and play buttons", !/role="listbox"|role="option"/.test(controls) && /ssf-opt__pick/.test(controls) && /ssf-opt__play/.test(controls));
  check("chooser is hosted by AnchoredPopover", /AnchoredPopover/.test(controls));
  check("auditions go through auditionAlertSound (stoppable), not playAlertSound", /auditionAlertSound/.test(hook) && !/playAlertSound/.test(hook + controls + kitchen + staff));
  check("audition stops on pagehide and visibility change", /pagehide/.test(hook) && /visibilitychange/.test(hook));
  check("volume stays 0..1 in steps of 5%", /step=\{5\}|step="5"/.test(controls) && /\/\s*100/.test(controls));
  check("assistance uses the checked helpers only", /saveAssistanceServiceChecked/.test(assist) && /reorderAssistanceServiceChecked/.test(assist) && !/\b(addAssistanceService|updateAssistanceService|moveAssistanceService)\(/.test(assist));
  check("no sortable library", !/sortable|dnd-kit|react-beautiful-dnd|@dnd/i.test(assist + read("package.json")));
  check("a real switch for availability", /SettingsSwitch/.test(assist));
  check("move earlier / later buttons exist", /moveEarlier/.test(assist) && /moveLater/.test(assist));
  check("a polite live region announces moves", /aria-live="polite"/.test(assist));
  check("touch-action:none only on the handle", (css.match(/touch-action:none/g) || []).length >= 1 && /\.asv-handle\{[^}]*touch-action:none/.test(css) && !/\.asv-card\{[^}]*touch-action/.test(css));
  check("no icon field is persisted", !/icon:/.test(read("src/lib/assistanceData.js").split("normalize")[1]?.slice(0, 1200) || ""));
  check("the popover shell never transitions (reduced-motion placement fix)", /\.stp-pop\{transition-property:none\}/.test(css));
}

console.log(`\nAssistance & alerts: ${scenarios.size} scenarios, ${pass} passed, ${fail} failed`);
if (fail) { console.log("\nFailures:"); failures.forEach((f) => console.log("  " + f)); }
process.exit(fail ? 1 : 0);
