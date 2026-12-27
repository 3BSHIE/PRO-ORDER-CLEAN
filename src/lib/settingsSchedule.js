/**
 * settingsSchedule — Phase 130.2. What the Settings hours editor shows about
 * each weekday row, and the one draft operation it adds (copy hours).
 *
 * Nothing here evaluates a schedule. Every row is read through the
 * evaluator's own readWorkingDay(), so "24 hours", "next day" and "missing
 * time" are the evaluator's reading of the row, not a second parser that
 * could disagree with it. Nothing here reads or writes storage either: the
 * editor owns one draft, and these functions only ever return a new draft
 * value for it.
 */

import { WEEKDAY_KEYS, readWorkingDay } from "./acceptingOrders.js";
import { parseTimeToMinutes } from "./categoryVisibility.js";

/**
 * "9:17" → "09:17". The picker works in canonical HH:mm; a legacy value the
 * evaluator accepts with a one-digit hour is shown and opened as the same
 * minute. null when the evaluator cannot read it (missing, "25:00", "abc").
 * Display only — never written back by itself.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
export function canonicalTimeKey(value) {
  const minutes = parseTimeToMinutes(value);
  if (minutes === null) return null;
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/**
 * The row's status as the editor states it.
 *
 *   closed     the day is marked closed (its stored times are kept, dormant)
 *   allDay     open, both times readable and equal: open 24 hours
 *   overnight  open, closing earlier than opening: closes the next day
 *   hours      open, an ordinary same-day window
 *   invalid    open, but one or both times cannot be read — the evaluator
 *              fails open for this day; nothing is invented for it
 *
 * `openValid` / `closeValid` say which half is unreadable, so the editor can
 * mark the right field rather than the whole row.
 *
 * @param {object} row  one normalised weekday row
 */
export function describeDay(row) {
  const day = readWorkingDay(row);
  const openValid = day.from !== null;
  const closeValid = day.until !== null;
  let state;
  if (day.isClosed) state = "closed";
  else if (!day.usable) state = "invalid";
  else if (day.alwaysOpen) state = "allDay";
  else if (day.overnight) state = "overnight";
  else state = "hours";
  return {
    state,
    openValid,
    closeValid,
    openKey: canonicalTimeKey(day.openTime),
    closeKey: canonicalTimeKey(day.closeTime),
  };
}

/** A row that can be copied FROM: open, and both times readable. */
export function isCopySource(row) {
  const day = readWorkingDay(row);
  return !day.isClosed && day.usable;
}

/** Weekdays (in WEEKDAY_KEYS order) that can be a copy source. */
export function copySourceKeys(hours) {
  return WEEKDAY_KEYS.filter((key) => isCopySource(hours?.[key]));
}

/** The suggested source: Monday when it qualifies, otherwise the first that does. */
export function suggestedCopySource(hours) {
  const keys = copySourceKeys(hours);
  return keys.includes("mon") ? "mon" : (keys[0] || null);
}

/**
 * Copy one day's opening and closing time to every OTHER open day.
 *
 * Only openTime and closeTime move, as the exact stored strings. Closed days
 * keep both their flag and their dormant times; the source row is not
 * touched; nothing else in the schedule (or the settings) is read or
 * changed. `next` is the same object as `hours` when nothing would change,
 * so a no-op copy cannot dirty the draft.
 *
 * @param {object} hours      the CURRENT draft's normalised seven rows
 * @param {string} sourceKey  a WEEKDAY_KEYS entry
 * @returns {{ok:boolean, reason?:"invalid_source", next:object,
 *            targets:string[], changed:string[], skippedClosed:string[]}}
 */
export function planCopyHours(hours, sourceKey) {
  const empty = { next: hours, targets: [], changed: [], skippedClosed: [] };
  if (!WEEKDAY_KEYS.includes(sourceKey) || !isCopySource(hours?.[sourceKey])) {
    return { ok: false, reason: "invalid_source", ...empty };
  }
  const source = hours[sourceKey];
  const targets = [];
  const changed = [];
  const skippedClosed = [];
  for (const key of WEEKDAY_KEYS) {
    if (key === sourceKey) continue;
    const row = hours[key] || {};
    if (row.isClosed) { skippedClosed.push(key); continue; }
    targets.push(key);
    if (row.openTime !== source.openTime || row.closeTime !== source.closeTime) changed.push(key);
  }
  if (!changed.length) return { ok: true, ...empty, targets, skippedClosed };
  const next = { ...hours };
  for (const key of changed) next[key] = { ...hours[key], openTime: source.openTime, closeTime: source.closeTime };
  return { ok: true, next, targets, changed, skippedClosed };
}
