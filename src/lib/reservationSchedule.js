import { zonedToInstant, dayKeyOf, timeKeyOf } from "./reservationTime.js";
import { LIMITS } from "./reservationStore.js";

/* ═══════════════════════════════════════════════════════════════════════════
   reservationSchedule — Phase 129.5. Pure helpers behind the editor's
   Date · Reservation time · Estimated duration row.

   Staff choose a duration, never an end time. The end instant is derived:
   start + elapsed minutes, so a late booking simply ends on the next day and
   a DST change inside the booking is handled by real elapsed time. The
   duration is an ESTIMATE used for conflicts only; nothing here completes a
   booking or changes its status.

   Stored records are never rewritten by reading them: a record whose length
   is not one of the presets (an older 75-minute booking, say) keeps that
   exact length as an extra, selected choice, and an edit that leaves the
   schedule alone resubmits the ORIGINAL instants unchanged.
   ═══════════════════════════════════════════════════════════════════════ */

export const DURATION_PRESETS = Object.freeze([60, 90, 120, 180]);
export const DEFAULT_DURATION_MINUTES = 90;
const MIN = 60000;

/** A duration the data layer accepts: whole minutes, 1 … 24 h. */
export function isValidDuration(minutes) {
  return Number.isInteger(minutes) && minutes > 0 && minutes <= LIMITS.maxDurationMinutes;
}

/**
 * The choices offered for one booking: the four presets, plus the record's
 * own length when it is not a preset (marked legacy). Ascending.
 *
 * @param {number|null} originalMinutes — the stored booking's length, or null for a new one
 * @returns {{minutes:number, legacy:boolean}[]}
 */
export function durationChoices(originalMinutes) {
  const out = DURATION_PRESETS.map((minutes) => ({ minutes, legacy: false }));
  if (isValidDuration(originalMinutes) && !DURATION_PRESETS.includes(originalMinutes)) {
    out.push({ minutes: originalMinutes, legacy: true });
    out.sort((a, b) => a.minutes - b.minutes);
  }
  return out;
}

/**
 * The editable schedule of a stored record, as the editor shows it.
 * Whole minutes are a display of the stored instants, not a replacement.
 *
 * @returns {{day:string, time:string, duration:number, startMs:number, endMs:number} | null}
 */
export function scheduleOfRecord(record, timeZone) {
  const startMs = Date.parse(record?.startAt), endMs = Date.parse(record?.endAt);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) return null;
  return {
    day: dayKeyOf(timeZone, startMs),
    time: timeKeyOf(timeZone, startMs),
    duration: Math.round((endMs - startMs) / MIN),
    startMs,
    endMs,
  };
}

/**
 * The interval a draft names — the SAME answer for the availability preview
 * and for the payload that is saved.
 *
 * When `original` (scheduleOfRecord of the record being edited) is given and
 * the draft's date, time and duration are all unchanged, the original
 * instants are returned exactly (seconds, DST-ambiguous starts and odd
 * lengths included) — an edit to the notes must never move a booking.
 *
 * @returns {{ok:true, startMs:number, endMs:number, preserved:boolean}
 *         | {ok:false, reason:"invalid"|"nonexistent"|"ambiguous"|"duration"}}
 */
export function resolveSchedule({ timeZone, day, time, duration, original = null }) {
  if (original && day === original.day && time === original.time && duration === original.duration) {
    return { ok: true, startMs: original.startMs, endMs: original.endMs, preserved: true };
  }
  const start = zonedToInstant(timeZone, day, time);
  if (!start.ok) return { ok: false, reason: start.reason };
  if (!isValidDuration(duration)) return { ok: false, reason: "duration" };
  return { ok: true, startMs: start.ms, endMs: start.ms + duration * MIN, preserved: false };
}

/**
 * Phase 129.5 §6 — the state of an EDIT session against live storage. The
 * editor keeps the draft in every case; only "ok" may save.
 *
 *   unavailable — reservations can't be read (no record can be trusted)
 *   missing     — the store is readable but the record is gone
 *   stale       — the record exists at a newer revision than the one opened
 *   ok          — the record is there at the revision the editor holds
 *
 * @param {{id:string, revision:number}} base — captured when Edit was opened
 * @param {{readable:boolean, live:object|null}} now
 */
export function editSessionStatus(base, { readable, live }) {
  if (!readable) return "unavailable";
  if (!live || live.id !== base?.id) return "missing";
  if (!Number.isInteger(base?.revision) || live.revision !== base.revision) return "stale";
  return "ok";
}
