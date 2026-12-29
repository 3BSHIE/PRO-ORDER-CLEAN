/**
 * alertSound — shared alert tones, synthesized with the Web Audio API. No
 * audio files, no network requests, no bundled binaries: every sound is
 * generated from oscillators at play time.
 *
 * Introduced for the Kitchen board in Phase 27 and renamed in Phase 59, when
 * Staff Call alerts became a second consumer. Nothing in here was ever
 * kitchen-specific — it takes a sound type and a volume and plays once — so
 * the rename is the whole refactor: no behaviour changed, and the Kitchen
 * board calls the identical function it always did. Each caller owns its own
 * settings and decides WHEN to play; this module only decides how it sounds.
 *
 * Why synthesis instead of shipping .mp3/.wav assets:
 *   The phase explicitly rules out uploaded/custom audio. Generating the
 *   tones keeps the repo free of binary blobs, keeps the production bundle
 *   unchanged in size, and means the three choices can never fail to load.
 *
 * Autoplay policy:
 *   Browsers only allow audio after a user gesture. The kitchen user has
 *   always typed a PIN and pressed "Enter kitchen" in this tab before any
 *   alert can fire, so the gesture requirement is satisfied in practice. The
 *   AudioContext is still created lazily (on the first actual play, never at
 *   import time) and resume() is attempted before each sound, because a
 *   context can also be suspended by tab backgrounding.
 *
 * Failure is always silent:
 *   Every entry point is wrapped so a blocked, unsupported, or suspended
 *   audio stack can never throw into React's render/effect path and never
 *   spams the console. A kitchen that can't play a sound still shows every
 *   order — the sound is an enhancement, not the mechanism.
 */

/* ── Phase 116.0 — eight voices, and why that number matters ─────────────
   Three purposes (new order, cancelled order, staff call) must each own a
   DISTINCT sound — see alertPurposes.js. With exactly three sounds the
   product was saturated: every arrangement was the only arrangement, and an
   Admin who disliked one assignment had nowhere to move it. Eight gives the
   rule room to breathe, which is the operational point of this expansion
   rather than variety for its own sake.

   The first three are untouched, in id and in audio: a restaurant that
   chose "chime" in Phase 27 hears the same chime today. */
export const SOUND_TYPES = [
  "bell", "chime", "beep",
  "softBell", "doublePing", "kitchenBell", "digital", "alert",
  /* Phase 130.3 — twelve original effects, APPENDED so every existing id
     keeps its place, its name and its sound. See NEW_VOICES below. */
  "crispTick", "serviceStrike", "mutedKnock", "hollowKnock",
  "roundPulse", "airyPulse", "twoTone", "tripleTap",
  "fallingTone", "risingSweep", "softNotice", "rapidTicks",
];
export const DEFAULT_SOUND_TYPE = "bell";

/* The label for each voice, next to the voice itself.
   Phase 116.0 — this map used to be copied into KitchenAlertsCard and
   StaffCallAlertsCard, so adding a sound meant editing three files and
   getting all three right. One catalogue now: the cards read it. */
export const SOUND_LABELS = {
  bell:        ["kitchen.soundBell", "Bell"],
  chime:       ["kitchen.soundChime", "Chime"],
  beep:        ["kitchen.soundBeep", "Beep"],
  softBell:    ["kitchen.soundSoftBell", "Soft Bell"],
  doublePing:  ["kitchen.soundDoublePing", "Double Ping"],
  kitchenBell: ["kitchen.soundKitchenBell", "Kitchen Bell"],
  digital:     ["kitchen.soundDigital", "Digital Alert"],
  alert:       ["kitchen.soundAlert", "Clear Alert"],
  crispTick:     ["kitchen.soundCrispTick", "Crisp Tick"],
  serviceStrike: ["kitchen.soundServiceStrike", "Service Strike"],
  mutedKnock:    ["kitchen.soundMutedKnock", "Muted Knock"],
  hollowKnock:   ["kitchen.soundHollowKnock", "Hollow Knock"],
  roundPulse:    ["kitchen.soundRoundPulse", "Round Pulse"],
  airyPulse:     ["kitchen.soundAiryPulse", "Airy Pulse"],
  twoTone:       ["kitchen.soundTwoTone", "Two-Tone"],
  tripleTap:     ["kitchen.soundTripleTap", "Triple Tap"],
  fallingTone:   ["kitchen.soundFallingTone", "Falling Tone"],
  risingSweep:   ["kitchen.soundRisingSweep", "Rising Sweep"],
  softNotice:    ["kitchen.soundSoftNotice", "Soft Notice"],
  rapidTicks:    ["kitchen.soundRapidTicks", "Rapid Ticks"],
};

/* Phase 130.3 — what kind of signal each voice is. Documentation that the
   tests read (the set must span several kinds, not twelve pitches of one);
   never shown, never used to restrict which purpose may use a sound. */
export const SOUND_FAMILIES = {
  bell: "struck", chime: "tonal", beep: "pulse", softBell: "struck",
  doublePing: "tonal", kitchenBell: "struck", digital: "pulse", alert: "pulse",
  crispTick: "tap", serviceStrike: "struck", mutedKnock: "knock", hollowKnock: "knock",
  roundPulse: "pulse", airyPulse: "air", twoTone: "tonal", tripleTap: "tap",
  fallingTone: "sweep", risingSweep: "sweep", softNotice: "tonal", rapidTicks: "tap",
};

/**
 * The translated name of one voice. Unknown ids fall back to the default's
 * label rather than printing a raw key at an operator.
 *
 * @param {string} type
 * @param {(key:string, fallback:string)=>string} t
 */
export function soundLabel(type, t) {
  const [key, fallback] = SOUND_LABELS[type] || SOUND_LABELS[DEFAULT_SOUND_TYPE];
  return t(key, fallback);
}

/* One shared context for the page. Created on first use only — constructing
   an AudioContext before a user gesture is exactly what browsers penalize. */
let audioCtx = null;

/* Phase 130.3b — who wants to know when the shared context changes state
   (the live alert runtime uses "running again" as a recovery signal after a
   blocked attempt). Attached once, when the context is first created. */
const audioStateListeners = new Set();
function watchState(ctx) {
  try {
    ctx.addEventListener?.("statechange", () => {
      for (const cb of [...audioStateListeners]) { try { cb(ctx.state); } catch { /* a listener never breaks audio */ } }
    });
  } catch { /* no state events on this platform */ }
}

/** Subscribe to the shared context's state changes. Returns unsubscribe. */
export function subscribeAlertAudioState(cb) {
  audioStateListeners.add(cb);
  return () => audioStateListeners.delete(cb);
}

/* Phase 130.3 — where the tones of the voice being built right now go.
   null (always, for every live alert) means the speakers, exactly as
   before. A Settings audition sets it, synchronously, for the length of one
   voice call, so that audition's tones land on its own gain bus and can be
   silenced without touching anything else that is playing. */
let sink = null;

function getAudioContext() {
  try {
    if (typeof window === "undefined") return null;
    const Ctor = window.AudioContext || window.webkitAudioContext;
    if (!Ctor) return null;
    if (!audioCtx) { audioCtx = new Ctor(); watchState(audioCtx); }
    return audioCtx;
  } catch {
    return null;
  }
}

function clampVolume(volume) {
  const v = Number(volume);
  if (!Number.isFinite(v)) return 0.8;
  return Math.min(1, Math.max(0, v));
}

/**
 * One decaying tone. Everything here is scheduled ahead of time on the audio
 * clock rather than driven by timers, so the sound is unaffected by React
 * re-renders or a busy main thread.
 *
 * @param {AudioContext} ctx
 * @param {number} startAt   — ctx.currentTime offset in seconds
 * @param {number} frequency — Hz
 * @param {number} duration  — seconds until silence
 * @param {number} peakGain  — 0..1 at the top of the attack
 * @param {OscillatorType} type
 */
function scheduleTone(ctx, startAt, frequency, duration, peakGain, type = "sine") {
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();

  osc.type = type;
  osc.frequency.setValueAtTime(frequency, startAt);

  /* Fast attack, exponential decay — the shape of a struck/rung object.
     exponentialRampToValueAtTime can never reach exactly 0, hence the small
     floor value followed by an explicit stop. */
  gain.gain.setValueAtTime(0.0001, startAt);
  gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peakGain), startAt + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, startAt + duration);

  osc.connect(gain);
  gain.connect(sink ? sink.bus : ctx.destination);

  osc.start(startAt);
  osc.stop(startAt + duration + 0.02);
  if (sink) sink.track(osc, startAt + duration + 0.02);
}

/* ── Phase 130.3 — building blocks for the new voices ───────────────────
   The legacy eight are built from scheduleTone alone and are not touched.
   The twelve new ones also need a pitch glide, a softer attack and a
   filtered noise burst (the click of a tap, the body of a knock), which a
   sine-only tone cannot make. Same scheduling model: everything is set on
   the audio clock in advance, every node is stopped, nothing loops. */

/* One second of white noise per context, from a fixed seed — the same
   samples every time, so the voices are deterministic and testable. */
const noiseBuffers = new WeakMap();
function noiseBuffer(ctx) {
  let buf = noiseBuffers.get(ctx);
  if (buf) return buf;
  const rate = ctx.sampleRate || 44100;
  buf = ctx.createBuffer(1, Math.ceil(rate * 0.6), rate);
  const data = buf.getChannelData(0);
  let seed = 0x2f6b1d3a;
  for (let i = 0; i < data.length; i += 1) {
    seed = (seed + 0x6d2b79f5) | 0;
    let x = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    data[i] = (((x ^ (x >>> 14)) >>> 0) / 4294967296) * 2 - 1;
  }
  noiseBuffers.set(ctx, buf);
  return buf;
}

/**
 * One shaped sound: an oscillator (optionally gliding in pitch) or a burst of
 * band-limited noise, under an attack / exponential-decay envelope.
 *
 * @param {AudioContext} ctx
 * @param {object} s
 * @param {number} s.at      start, on the audio clock
 * @param {number} s.dur     seconds until silence (always < 0.6 for noise)
 * @param {number} s.peak    gain at the top of the attack (already × volume)
 * @param {OscillatorType} [s.wave]
 * @param {number} [s.freq]  Hz (oscillator)
 * @param {number} [s.to]    Hz to glide to over `glide` seconds
 * @param {number} [s.glide]
 * @param {number} [s.attack] seconds, default 5 ms
 * @param {{type: BiquadFilterType, freq: number, q?: number}} [s.noise]
 */
function shaped(ctx, { at, dur, peak, wave = "sine", freq = 440, to = 0, glide = 0, attack = 0.005, noise = null }) {
  const gain = ctx.createGain();
  let src;
  if (noise) {
    src = ctx.createBufferSource();
    src.buffer = noiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = noise.type;
    filter.frequency.setValueAtTime(noise.freq, at);
    filter.Q.setValueAtTime(noise.q ?? 1, at);
    src.connect(filter);
    filter.connect(gain);
  } else {
    src = ctx.createOscillator();
    src.type = wave;
    src.frequency.setValueAtTime(freq, at);
    if (to) src.frequency.exponentialRampToValueAtTime(to, at + (glide || dur));
    src.connect(gain);
  }
  gain.gain.setValueAtTime(0.0001, at);
  gain.gain.linearRampToValueAtTime(Math.max(0.0002, peak), at + attack);
  gain.gain.exponentialRampToValueAtTime(0.0001, at + dur);
  gain.connect(sink ? sink.bus : ctx.destination);
  src.start(at);
  src.stop(at + dur + 0.02);
  if (sink) sink.track(src, at + dur + 0.02);
}

/* ── Phase 130.3 — twelve original operational effects ──────────────────
   Written for this product from first principles — oscillators, glides and
   filtered noise under simple envelopes. Nothing here imitates a melody, a
   device's notification, a siren or any recorded sound.

   The set is built to be told apart, not to fill a number: each differs
   from its neighbours in its SOURCE (tone, noise or both), its COUNT and
   SPACING of events, its PITCH MOTION and its LENGTH — never in pitch alone.
   Every one is shorter than 1.6 s, peaks no higher than the legacy voices,
   ends on its own and can serve any alert purpose:

     crispTick      two tight noise ticks                ~0.14 s  very light
     serviceStrike  one metal strike, inharmonic ring    ~1.5 s   carrying
     mutedKnock     two low thuds, pitch falling         ~0.35 s  dull
     hollowKnock    one resonant knock and its echo      ~0.26 s  woody
     roundPulse     one soft-edged rounded tone          ~0.42 s  gentle
     airyPulse      two breathy pulses                   ~0.66 s  gentlest
     twoTone        four alternating notes               ~0.54 s  insistent
     tripleTap      three widely spaced taps             ~0.51 s  clear
     fallingTone    one quick downward glide             ~0.24 s  "stop"
     risingSweep    one upward glide                     ~0.42 s  "look"
     softNotice     two soft rising notes, long tail     ~1.03 s  calm
     rapidTicks     five rapid ticks                     ~0.32 s  busy  */
const NEW_VOICES = {
  crispTick(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.05, peak: 1.7 * vol, noise: { type: "bandpass", freq: 4200, q: 5 } });
    shaped(ctx, { at: t0, dur: 0.03, peak: 0.06 * vol, freq: 3150 });
    shaped(ctx, { at: t0 + 0.08, dur: 0.05, peak: 1.45 * vol, noise: { type: "bandpass", freq: 4600, q: 5 } });
    shaped(ctx, { at: t0 + 0.08, dur: 0.03, peak: 0.05 * vol, freq: 3450 });
  },

  serviceStrike(ctx, t0, vol) {
    const f = 1046.5;
    shaped(ctx, { at: t0, dur: 0.03, peak: 0.3 * vol, noise: { type: "highpass", freq: 2600, q: 0.7 } });
    shaped(ctx, { at: t0, dur: 1.5, peak: 0.28 * vol, freq: f, attack: 0.003 });
    shaped(ctx, { at: t0, dur: 1.0, peak: 0.12 * vol, freq: f * 2.32, attack: 0.003 });
    shaped(ctx, { at: t0, dur: 0.55, peak: 0.07 * vol, freq: f * 4.25, attack: 0.003 });
    shaped(ctx, { at: t0, dur: 0.3, peak: 0.035 * vol, freq: f * 6.8, attack: 0.003 });
  },

  mutedKnock(ctx, t0, vol) {
    for (const at of [t0, t0 + 0.17]) {
      shaped(ctx, { at, dur: 0.16, peak: 0.5 * vol, freq: 190, to: 105, glide: 0.09, attack: 0.003 });
      shaped(ctx, { at, dur: 0.05, peak: 0.45 * vol, noise: { type: "lowpass", freq: 750, q: 0.8 } });
    }
  },

  hollowKnock(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.1, peak: 1.9 * vol, noise: { type: "bandpass", freq: 1150, q: 9 } });
    shaped(ctx, { at: t0, dur: 0.11, peak: 0.3 * vol, wave: "triangle", freq: 760, attack: 0.002 });
    shaped(ctx, { at: t0 + 0.13, dur: 0.08, peak: 0.7 * vol, noise: { type: "bandpass", freq: 1150, q: 9 } });
    shaped(ctx, { at: t0 + 0.13, dur: 0.09, peak: 0.1 * vol, wave: "triangle", freq: 760, attack: 0.002 });
  },

  roundPulse(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.42, peak: 0.42 * vol, freq: 620, attack: 0.04 });
    shaped(ctx, { at: t0, dur: 0.3, peak: 0.06 * vol, freq: 1240, attack: 0.04 });
  },

  airyPulse(ctx, t0, vol) {
    for (const at of [t0, t0 + 0.36]) {
      shaped(ctx, { at, dur: 0.3, peak: 0.6 * vol, attack: 0.07, noise: { type: "bandpass", freq: 1800, q: 1.2 } });
      shaped(ctx, { at, dur: 0.3, peak: 0.07 * vol, freq: 1040, attack: 0.07 });
    }
  },

  twoTone(ctx, t0, vol) {
    [784, 587.33, 784, 587.33].forEach((freq, i) => {
      shaped(ctx, { at: t0 + i * 0.14, dur: 0.12, peak: 0.32 * vol, wave: "triangle", freq, attack: 0.008 });
    });
  },

  tripleTap(ctx, t0, vol) {
    for (const at of [t0, t0 + 0.22, t0 + 0.44]) {
      shaped(ctx, { at, dur: 0.07, peak: 0.34 * vol, freq: 1480, attack: 0.002 });
      shaped(ctx, { at, dur: 0.015, peak: 0.25 * vol, noise: { type: "highpass", freq: 3000, q: 0.7 } });
    }
  },

  fallingTone(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.24, peak: 0.36 * vol, wave: "triangle", freq: 1150, to: 480, glide: 0.2, attack: 0.004 });
    shaped(ctx, { at: t0, dur: 0.2, peak: 0.05 * vol, freq: 2300, to: 960, glide: 0.2, attack: 0.004 });
  },

  risingSweep(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.42, peak: 0.34 * vol, freq: 440, to: 1320, glide: 0.3, attack: 0.03 });
    shaped(ctx, { at: t0, dur: 0.36, peak: 0.08 * vol, wave: "triangle", freq: 220, to: 660, glide: 0.3, attack: 0.03 });
  },

  softNotice(ctx, t0, vol) {
    shaped(ctx, { at: t0, dur: 0.7, peak: 0.3 * vol, wave: "triangle", freq: 698.46, attack: 0.012 });
    shaped(ctx, { at: t0 + 0.18, dur: 0.85, peak: 0.28 * vol, wave: "triangle", freq: 1046.5, attack: 0.012 });
    shaped(ctx, { at: t0 + 0.18, dur: 0.4, peak: 0.03 * vol, freq: 2093, attack: 0.012 });
  },

  rapidTicks(ctx, t0, vol) {
    for (let i = 0; i < 5; i += 1) {
      shaped(ctx, { at: t0 + i * 0.07, dur: 0.035, peak: (i === 4 ? 0.32 : 0.26) * vol, wave: "triangle", freq: 1760, attack: 0.002 });
    }
  },
};

/* Each voice is a small recipe of scheduled tones. Kept deliberately short
   and mid-to-high pitched so they cut through a noisy kitchen without being
   startling, and so they finish well before a 4s poll could queue another. */
const VOICES = {
  /* Struck bell — fundamental plus an inharmonic partial (the ~2.76 ratio is
     what makes a bell read as a bell rather than a flute). */
  bell(ctx, t0, vol) {
    scheduleTone(ctx, t0, 880, 1.15, 0.55 * vol, "sine");
    scheduleTone(ctx, t0, 880 * 2.76, 0.85, 0.16 * vol, "sine");
    scheduleTone(ctx, t0 + 0.16, 880, 0.9, 0.22 * vol, "sine");
  },

  /* Chime — a rising three-note figure (E5, G#5, B5). */
  chime(ctx, t0, vol) {
    scheduleTone(ctx, t0, 659.25, 0.75, 0.42 * vol, "sine");
    scheduleTone(ctx, t0 + 0.14, 830.61, 0.75, 0.42 * vol, "sine");
    scheduleTone(ctx, t0 + 0.28, 987.77, 0.95, 0.46 * vol, "sine");
  },

  /* Beep — two clipped blips, the most utilitarian of the three. */
  beep(ctx, t0, vol) {
    scheduleTone(ctx, t0, 880, 0.13, 0.4 * vol, "square");
    scheduleTone(ctx, t0 + 0.19, 880, 0.16, 0.4 * vol, "square");
  },

  /* ── Phase 116.0 ──────────────────────────────────────────────────────
     Five additions. Each differs from every other in at least three of:
     waveform, number of notes, interval, timing and decay length — not in
     pitch alone, which is the one axis that produces eight sounds nobody
     can tell apart. Two are quieter than the originals and two are more
     insistent, so a room can match the sound to how much it needs to cut
     through; none exceeds the peak gain the existing three already use, so
     nothing spikes when an Admin switches. */

  /* Soft Bell — one low triangle note with a long, unhurried decay and no
     partial. The gentlest voice here: for a quiet dining room where a sharp
     tone would carry to the guests. */
  softBell(ctx, t0, vol) {
    scheduleTone(ctx, t0, 523.25, 1.6, 0.34 * vol, "triangle");
    scheduleTone(ctx, t0 + 0.02, 783.99, 1.1, 0.1 * vol, "sine");
  },

  /* Double Ping — two bright, very short sine pips a fifth apart, close
     together. Reads as "two" at a glance, which makes it easy to tell from
     every single-note voice without being loud. */
  doublePing(ctx, t0, vol) {
    scheduleTone(ctx, t0, 1174.66, 0.18, 0.4 * vol, "sine");
    scheduleTone(ctx, t0 + 0.13, 1567.98, 0.22, 0.38 * vol, "sine");
  },

  /* Kitchen Bell — the struck counter bell: a bright fundamental, a strong
     inharmonic partial and a second strike. More presence than the original
     bell, and deliberately the most carrying voice here, for a loud pass. */
  kitchenBell(ctx, t0, vol) {
    scheduleTone(ctx, t0, 1318.51, 0.9, 0.5 * vol, "sine");
    scheduleTone(ctx, t0, 1318.51 * 2.76, 0.5, 0.14 * vol, "sine");
    scheduleTone(ctx, t0 + 0.22, 1318.51, 0.75, 0.3 * vol, "sine");
    scheduleTone(ctx, t0 + 0.22, 1318.51 * 2.76, 0.4, 0.09 * vol, "sine");
  },

  /* Digital Alert — a two-step RISING sawtooth figure, clipped short. The
     only sawtooth in the set, so its timbre alone separates it from the
     square-wave beep even before the rising interval does. */
  digital(ctx, t0, vol) {
    scheduleTone(ctx, t0, 740, 0.1, 0.3 * vol, "sawtooth");
    scheduleTone(ctx, t0 + 0.1, 988, 0.14, 0.32 * vol, "sawtooth");
  },

  /* Clear Alert — three even mid-pitched square pulses. The repetition is
     what makes it noticeable in a busy room; the mid pitch and short
     duration are what keep it from being an alarm. */
  alert(ctx, t0, vol) {
    scheduleTone(ctx, t0, 659.25, 0.11, 0.34 * vol, "square");
    scheduleTone(ctx, t0 + 0.16, 659.25, 0.11, 0.34 * vol, "square");
    scheduleTone(ctx, t0 + 0.32, 659.25, 0.15, 0.36 * vol, "square");
  },

  ...NEW_VOICES,
};

/**
 * Play one alert. Safe to call at any time: unknown sound types fall back to
 * the default, and any failure (no Web Audio, blocked autoplay, suspended
 * context) is swallowed silently.
 *
 * @param {string} soundType — any member of SOUND_TYPES
 * @param {number} volume — 0..1
 * @returns {boolean} true if playback was successfully scheduled
 */
export function playAlertSound(soundType, volume = 0.8) {
  try {
    /* Phase 130.3a — 0 is silence, not a whisper. The recipes floor their
       envelopes at 0.0002 so the exponential ramps stay valid, which meant
       volume 0 still scheduled (inaudible) oscillators. Now nothing is
       created, resumed or scheduled at all. */
    if (!(clampVolume(volume) > 0)) return false;
    const ctx = getAudioContext();
    if (!ctx) return false;

    /* A context can be suspended (created before a gesture, or the tab was
       backgrounded). resume() returns a promise that rejects when the
       browser refuses — swallow it rather than letting it surface as an
       unhandled rejection in the console. */
    if (ctx.state === "suspended") {
      const resumed = ctx.resume();
      if (resumed && typeof resumed.catch === "function") resumed.catch(() => {});
    }

    const voice = VOICES[soundType] || VOICES[DEFAULT_SOUND_TYPE];
    voice(ctx, ctx.currentTime + 0.02, clampVolume(volume));
    return true;
  } catch {
    // Audio is an enhancement — never let it break the board.
    return false;
  }
}

/**
 * Phase 130.3 — schedule one voice on a context the CALLER owns, at a time
 * the caller chooses, straight to that context's destination.
 *
 * For measurement only: an OfflineAudioContext render of every voice (peak
 * level, length) and the deterministic tests. It never touches the shared
 * live context and never plays anything aloud on its own.
 *
 * @returns {boolean} false for an unknown id (no fallback here: a test must
 *          see that a voice is missing, not hear the default instead)
 */
export function scheduleAlertSoundOn(ctx, soundType, volume, when = 0) {
  const voice = VOICES[soundType];
  if (!voice || !ctx) return false;
  voice(ctx, when, clampVolume(volume));
  return true;
}

/* ── Phase 130.3 — Settings auditions ─────────────────────────────────────
   An audition is the Admin pressing Play on a sound in Settings. It needs
   one thing playAlertSound() never had: a way to be stopped. So it gets its
   OWN gain bus on the shared context — its tones connect to that bus, and
   stopping fades only that bus out and stops only its nodes. The shared
   context is never suspended or closed to stop a sound.

   Phase 130.3a — live alerts use the same mechanism (startAlertSound
   below), because a repeating alert must be stoppable the moment its order
   or call is handled, or its group is muted. Each sound owns its bus, so
   stopping one never touches another. When a live alert starts it stops a
   Settings audition that happens to be playing in the same tab, and an
   audition is refused ("busy") while a live alert is sounding: testing a
   sound never suppresses a real one. */

const STOP_FADE = 0.03;
const LEAD = 0.02;

/** Live alert handles that are not yet finished (pending or sounding). */
const liveHandles = new Set();
/** Audition handles that are sounding. */
const auditionHandles = new Set();

/* Only a live alert whose tones are actually scheduled defers an audition.
   One still waiting for (or refused) a resume never does — so a blocked
   live attempt can never leave Settings' Play stuck on "busy". */
function liveAlertSounding() {
  for (const h of liveHandles) if (h.scheduled) return true;
  return false;
}

/* Build one voice on its own bus, starting LEAD seconds from now. */
function buildOnBus(ctx, voice, vol) {
  const nodes = [];
  let endAt = 0;
  let last = null;
  const bus = ctx.createGain();
  try {
    bus.gain.setValueAtTime(1, ctx.currentTime);
    bus.connect(ctx.destination);
    sink = {
      bus,
      track(node, stopAt) {
        nodes.push(node);
        if (stopAt >= endAt) { endAt = stopAt; last = node; }
      },
    };
    voice(ctx, ctx.currentTime + LEAD, vol);
  } catch (err) {
    try { bus.disconnect(); } catch { /* ignore */ }
    throw err;
  } finally {
    sink = null;
  }
  return { bus, nodes, endAt, last };
}

/* Fade one bus out and stop its nodes — and nothing else. */
function silenceBus(ctx, built) {
  try {
    const now = ctx.currentTime;
    built.bus.gain.cancelScheduledValues(now);
    built.bus.gain.setValueAtTime(built.bus.gain.value, now);
    built.bus.gain.linearRampToValueAtTime(0, now + STOP_FADE);
    for (const node of built.nodes) {
      try { node.stop(now + STOP_FADE + 0.01); } catch { /* already stopped */ }
    }
  } catch {
    /* the context went away; nothing left to silence */
  }
}

function releaseBusLater(built) {
  setTimeout(() => { try { built.bus.disconnect(); } catch { /* ignore */ } }, (STOP_FADE + 0.05) * 1000);
}

/**
 * Start one audition. Must be called from a user gesture (it may create the
 * shared context). Never throws; every refusal is a reason, not an error.
 *
 * @param {string} soundType
 * @param {number} volume — 0..1; 0 schedules nothing at all
 * @param {{isCurrent?: () => boolean}} [opts] — checked after any await, so a
 *        newer audition that started meanwhile wins and this one never sounds
 * @returns {Promise<{ok:true, durationMs:number, stop:()=>void, ended:Promise<void>}
 *                  | {ok:false, reason:"muted"|"unavailable"|"blocked"|"superseded"|"unknown"|"busy"}>}
 */
export async function auditionAlertSound(soundType, volume, { isCurrent = () => true } = {}) {
  const voice = VOICES[soundType];
  if (!voice) return { ok: false, reason: "unknown" };
  const vol = clampVolume(volume);
  if (vol <= 0) return { ok: false, reason: "muted" };
  const ctx = getAudioContext();
  if (!ctx) return { ok: false, reason: "unavailable" };

  try {
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      await ctx.resume();
    }
  } catch {
    return { ok: false, reason: "blocked" };
  }
  if (!isCurrent()) return { ok: false, reason: "superseded" };
  if (ctx.state === "suspended") return { ok: false, reason: "blocked" };
  if (liveAlertSounding()) return { ok: false, reason: "busy" };

  let built;
  try {
    built = buildOnBus(ctx, voice, vol);
  } catch {
    return { ok: false, reason: "unavailable" };
  }

  const durationMs = Math.max(0, Math.round((built.endAt - ctx.currentTime) * 1000));
  let finished = false;
  let resolveEnded;
  const ended = new Promise((r) => { resolveEnded = r; });
  const handle = { stop };
  const release = () => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    auditionHandles.delete(handle);
    releaseBusLater(built);
    resolveEnded();
  };
  const timer = setTimeout(release, durationMs + 40);
  auditionHandles.add(handle);

  function stop() {
    if (finished) return;
    silenceBus(ctx, built);
    release();
  }

  return { ok: true, durationMs, stop, ended };
}

/* ── Phase 130.3a — live alerts that can be stopped ───────────────────── */

const durations = new Map();

/**
 * The real length of a voice, in ms from the moment it is scheduled to the
 * moment its last node stops — read from the recipe itself by building it
 * once on a silent recording context, never guessed. Cached per voice.
 */
export function alertSoundDurationMs(soundType) {
  const id = VOICES[soundType] ? soundType : DEFAULT_SOUND_TYPE;
  if (durations.has(id)) return durations.get(id);
  let end = 0;
  const param = () => ({
    value: 0,
    setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {},
    setTargetAtTime() {}, cancelScheduledValues() {},
  });
  const node = () => ({
    connect() {}, disconnect() {}, frequency: param(), Q: param(), gain: param(),
    start() {}, stop(t) { if (t > end) end = t; },
  });
  const recorder = {
    currentTime: 0, sampleRate: 8000, destination: {},
    createOscillator: node, createBufferSource: node, createBiquadFilter: node, createGain: node,
    createBuffer: (c, l) => { const d = new Float32Array(l); return { getChannelData: () => d }; },
  };
  const saved = sink;
  sink = null;
  try { VOICES[id](recorder, 0, 1); } catch { end = 2; } finally { sink = saved; }
  const ms = Math.ceil((LEAD + end) * 1000);
  durations.set(id, ms);
  return ms;
}

/* How long a suspended context may take to resume before the attempt is
   given up. A resume that lands later than this is not "now" any more, and
   playing then would be a stale alert. */
const RESUME_WINDOW_MS = 300;
/* The audible tail of a stop: the bus fade plus the node stop margin. */
const STOP_TAIL_MS = Math.ceil((STOP_FADE + 0.01) * 1000);
/* A started sound whose audio clock has not reached its end this long after
   its expected length is silenced rather than waited on for ever. */
const END_SLACK_MS = 1500;

/**
 * Play one live alert and get a handle that can stop it. Used by the repeat
 * scheduler (alertRepeat.js) for the Kitchen board and Admin/Cashier.
 *
 * Unknown ids fall back to the default voice, exactly like playAlertSound.
 * Volume 0 creates and schedules nothing. A suspended context is asked to
 * resume and the sound is built only once it is running — so a context
 * that resumes much later can never release a backlog of queued tones.
 *
 * Phase 130.3b — the handle reports what really happened, through the
 * optional hooks and its `ended` promise:
 *
 *   hooks.onStarted({durationMs})  the tones are now scheduled on a RUNNING
 *        context (may be called before this function returns).
 *   hooks.onEnded({started, reason, tailMs})  it is over. reason:
 *        "completed"   the last node reached its end on the audio clock
 *        "stopped"     stop() was called; tailMs is the fade still sounding
 *        "interrupted" the context stopped running mid-sound; its remaining
 *                      tones were removed outright so they can never play
 *                      late over a newer sound
 *        "overrun"     the audio clock never reached the end; silenced
 *        "blocked" | "timeout" | "failed"   nothing was ever scheduled
 *
 *   `scheduled` (formerly `heard`) is true once tones were scheduled on a
 *   running context. It is NOT proof anyone heard them: Web Audio cannot see
 *   the speaker, the device volume or the room.
 *
 * @returns {{ok:false, reason:"muted"|"unavailable"}
 *         | {ok:true, durationMs:number, scheduled:boolean, stop:()=>number,
 *            ended:Promise<{scheduled:boolean, reason:string}>}}
 *          `durationMs` is the recipe's expected length, for information
 *          only; the real end is what onEnded reports.
 */
export function startAlertSound(soundType, volume, hooks = {}) {
  const id = VOICES[soundType] ? soundType : DEFAULT_SOUND_TYPE;
  const vol = clampVolume(volume);
  if (!(vol > 0)) return { ok: false, reason: "muted" };
  const ctx = getAudioContext();
  if (!ctx || ctx.state === "closed") return { ok: false, reason: "unavailable" };

  const durationMs = alertSoundDurationMs(id);
  let state = "pending";
  let built = null;
  let timerId = 0;
  let startedWall = 0;
  let resolveEnded;
  const ended = new Promise((r) => { resolveEnded = r; });
  const call = (fn, arg) => { try { fn?.(arg); } catch { /* a caller's hook never breaks audio */ } };

  const handle = {
    ok: true,
    durationMs,
    scheduled: false,
    ended,
    /** Silence this sound only. Returns the ms its fade still sounds. */
    stop() {
      if (state === "done") return 0;
      const tail = state === "playing" ? STOP_TAIL_MS : 0;
      if (built) silenceBus(ctx, built);
      finish("stopped", tail);
      return tail;
    },
  };

  function finish(reason, tailMs = 0) {
    if (state === "done") return;
    state = "done";
    clearTimeout(timerId);
    liveHandles.delete(handle);
    if (built) releaseBusLater(built);
    resolveEnded({ scheduled: handle.scheduled, reason });
    call(hooks.onEnded, { started: handle.scheduled, reason, tailMs });
  }

  /* The context stopped advancing mid-sound: drop this sound's tones now,
     so a later resume cannot release them over a newer alert. */
  function cut() {
    try { built.bus.disconnect(); } catch { /* already gone */ }
    for (const node of built.nodes) { try { node.stop(); } catch { /* already stopped */ } }
  }

  /* The end is read from the audio clock, not from a wall-clock guess. */
  function checkEnd() {
    if (state !== "playing") return;
    const left = built.endAt - Number(ctx.currentTime || 0);
    if (left <= 0.005) { finish("completed"); return; }
    if (ctx.state !== "running") { cut(); finish("interrupted"); return; }
    if (Date.now() - startedWall > durationMs + END_SLACK_MS) {
      silenceBus(ctx, built);
      finish("overrun", STOP_TAIL_MS);
      return;
    }
    clearTimeout(timerId);
    timerId = setTimeout(checkEnd, Math.min(250, Math.max(10, left * 1000 + 10)));
  }

  function begin() {
    if (state !== "pending") return;
    if (ctx.state !== "running") { finish("blocked"); return; }
    try {
      built = buildOnBus(ctx, VOICES[id], vol);
    } catch {
      finish("failed");
      return;
    }
    state = "playing";
    startedWall = Date.now();
    handle.scheduled = true;
    for (const a of [...auditionHandles]) a.stop();
    try { if (built.last) built.last.onended = () => checkEnd(); } catch { /* no end events here */ }
    clearTimeout(timerId);
    const leftMs = Math.max(0, (built.endAt - Number(ctx.currentTime || 0)) * 1000);
    timerId = setTimeout(checkEnd, Math.max(10, leftMs + 10));
    call(hooks.onStarted, { durationMs: Math.round(leftMs) });
  }

  liveHandles.add(handle);
  try {
    if (ctx.state === "suspended" && typeof ctx.resume === "function") {
      const asked = Date.now();
      /* A resume that never settles must not leave this handle pending. */
      timerId = setTimeout(() => { if (state === "pending") finish("timeout"); }, RESUME_WINDOW_MS + 20);
      Promise.resolve(ctx.resume()).then(
        () => {
          if (state !== "pending") return;
          if (Date.now() - asked > RESUME_WINDOW_MS) finish("timeout");
          else begin();
        },
        () => finish("blocked")
      );
    } else {
      begin();
    }
  } catch {
    finish("failed");
  }
  return handle;
}

/**
 * Release the shared AudioContext. Not used by the app today (the kitchen
 * board keeps its context for the life of the tab); exposed so a future
 * teardown/test can close it cleanly.
 */
export function disposeAlertAudio() {
  try {
    if (audioCtx && typeof audioCtx.close === "function") {
      const closed = audioCtx.close();
      if (closed && typeof closed.catch === "function") closed.catch(() => {});
    }
  } catch {
    // ignore
  } finally {
    audioCtx = null;
  }
}
