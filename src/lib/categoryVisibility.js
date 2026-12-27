/**
 * categoryVisibility — Phase 28. Pure functions deciding whether a category
 * should be shown to a customer right now.
 *
 * Nothing here reads or writes storage: callers pass the category plus the
 * restaurant's timezone, so the same logic serves the customer menu, the
 * Admin category list, and the Cashier's operational card without any of
 * them disagreeing about the rule.
 *
 * Two independent manual flags, deliberately kept separate:
 *
 *   isActive   — CATALOG state. Owned by Category Management (Admin-only,
 *                three-layer guarded since Phase 21). "Is this category part
 *                of the menu at all?"
 *   isVisible  — OPERATIONAL state, added this phase. Owned jointly by Admin
 *                and Cashier. "Is this category being served right now?"
 *                (the everyday 86'd-for-today switch)
 *
 * They are not merged because the phase requires a Cashier toggle that does
 * NOT hand Cashier a Category Management field. Writing isActive from an
 * operational screen would do exactly that; a separate field keeps the
 * Admin-only catalog boundary intact.
 *
 * Schedule is a third, independent axis: it never mutates isVisible. A
 * category outside its window is hidden while the clock says so and returns
 * on its own — the stored flags are untouched.
 *
 * Fail-open principle:
 *   An unparseable time, a half-configured schedule, or an unusable timezone
 *   results in the category being SHOWN, never hidden. Accidentally hiding
 *   food a restaurant is actually selling is the worse failure.
 *
 * ── Phase 127.0 — one control, and the Temporary Schedule Override ─────────
 *   Staff now see ONE availability control per category (Available Now /
 *   Unavailable) instead of "On the Menu" plus "Available Now". The STORED
 *   fields are unchanged and nothing is migrated; the single control is a
 *   view over them, and the compatibility rules live in
 *   planCategoryAvailabilityToggle below:
 *
 *     isActive   — still the Admin-only catalog flag. No screen writes it
 *                  false any more. A legacy category stored with
 *                  isActive:false reads as Unavailable, and only a session
 *                  holding categories.edit (Admin) may bring it back; a
 *                  Cashier is refused rather than handed a catalog field.
 *     isVisible  — the operational flag the control writes for an
 *                  always-available category (Admin and Cashier).
 *     schedule   — unchanged. For a category with a usable schedule the
 *                  control never edits the schedule: it places a TEMPORARY
 *                  OVERRIDE on the record instead.
 *
 *   The override (`availabilityOverride` on the category record) holds the
 *   state it forces, an ABSOLUTE expiry instant, the schedule and timezone it
 *   was computed against, and who set it. It is evaluated here, at read time,
 *   against the clock the caller passes — there is no timer anywhere, so an
 *   override that expired while every tab was closed has simply stopped
 *   applying the next time anything reads it, and nothing is ever written
 *   back to clean it up.
 *
 *   An override only ever applies to the schedule it was made for. If the
 *   window, the mode or the restaurant timezone no longer matches what it
 *   recorded, it is ignored (and updateCategory also marks it cleared when an
 *   Admin changes the schedule). That is what keeps an override from
 *   outliving the boundaries its expiry was computed from.
 *
 *   Precedence is therefore: catalog → manual → override → schedule.
 */

/** Restaurant timezone used when Settings has nothing usable. */
export const FALLBACK_TIME_ZONE = "Asia/Amman";

/**
 * "HH:MM" (24-hour) → minutes since midnight, or null if unparseable.
 * @param {string} value
 * @returns {number|null}
 */
export function parseTimeToMinutes(value) {
  if (typeof value !== "string") return null;
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return null;
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;

  return hours * 60 + minutes;
}

/**
 * Format one instant in one timezone, or return null if that zone is unusable.
 *
 * Intl.DateTimeFormat throws a RangeError on an unknown IANA name, so a
 * single try/catch here is what lets every caller express "try this zone,
 * then the fallback" without repeating the guard.
 *
 * @param {string} timeZone
 * @param {Date} now
 * @param {object} options — Intl.DateTimeFormat options
 * @returns {Intl.DateTimeFormatPart[]|null}
 */
function formatInZone(timeZone, now, options) {
  if (!timeZone) return null;
  try {
    return new Intl.DateTimeFormat("en-US", { timeZone, ...options }).formatToParts(now);
  } catch {
    return null;
  }
}

/**
 * THE restaurant clock. Every question about what time or day it is at a
 * venue goes through here, so the answers can never come from two different
 * fallback chains — a weekday resolved one way and an hour resolved another
 * is how a schedule ends up reading Friday's hours against Saturday's time.
 *
 * Chain: configured zone → Asia/Amman → null (caller decides).
 * The device timezone is deliberately absent from that list.
 *
 * @param {string} timeZone
 * @param {Date} now
 * @param {object} options — Intl.DateTimeFormat options
 * @returns {Intl.DateTimeFormatPart[]|null}
 */
export function getRestaurantClockParts(timeZone, now, options) {
  return formatInZone(timeZone, now, options) || formatInZone(FALLBACK_TIME_ZONE, now, options);
}

/**
 * The timezone actually in force — the configured one if the engine can use
 * it, otherwise Asia/Amman.
 *
 * Exists so a state object can REPORT the zone it computed with rather than
 * the zone it was handed. Echoing back "Invalid/Timezone" beside a verdict
 * derived from Asia/Amman would be a small lie in exactly the record someone
 * would consult while debugging a schedule.
 *
 * @param {string} timeZone
 * @returns {string} a usable IANA name
 */
export function resolveTimeZone(timeZone) {
  return formatInZone(timeZone, new Date(), { hour: "2-digit" }) ? timeZone : FALLBACK_TIME_ZONE;
}

/**
 * Phase 130.2 — would the restaurant clock use this zone AS GIVEN?
 *
 * The same acceptance test resolveTimeZone applies (this engine's Intl can
 * format with it), asked directly. Comparing resolveTimeZone(x) === x is not
 * the same question: it is true for "Asia/Amman" even on an engine that
 * cannot use Asia/Amman, because that is also the fallback's own name.
 *
 * @param {unknown} timeZone
 * @returns {boolean}
 */
export function isUsableTimeZone(timeZone) {
  return typeof timeZone === "string" && !!formatInZone(timeZone, new Date(), { hour: "2-digit" });
}

/**
 * Minutes since midnight *in the restaurant's timezone*.
 *
 * ── Phase 79.1: the device clock is no longer a fallback ────────────────
 *   This used to degrade to `now.getHours()` when the configured zone was
 *   missing or unusable, which quietly made the VIEWER's timezone
 *   authoritative — the exact thing this function exists to prevent. A
 *   restaurant with a typo in its timezone would serve a different menu to a
 *   tourist whose phone is still on another continent, and Working Hours
 *   would open and close at the wrong moment for whoever happened to be
 *   looking.
 *
 *   The fallback chain is now: configured zone → Asia/Amman → UTC. Every
 *   step is a fixed, restaurant-side clock; none of them is the device's.
 *   The UTC step is unreachable in practice (it needs an engine that cannot
 *   format Asia/Amman) and exists only so this can never throw.
 *
 * @param {string} timeZone — IANA name, e.g. "Asia/Amman"
 * @param {Date} [now]
 * @returns {number}
 */
export function getCurrentMinutesInTimeZone(timeZone, now = new Date()) {
  const parts = getRestaurantClockParts(timeZone, now, {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });

  if (parts) {
    const hour = Number(parts.find((p) => p.type === "hour")?.value);
    const minute = Number(parts.find((p) => p.type === "minute")?.value);
    if (Number.isInteger(hour) && Number.isInteger(minute)) {
      /* Some engines render midnight as "24" under hour12:false; the
         modulo normalizes that back to 0 rather than yielding 1440. */
      return (hour % 24) * 60 + minute;
    }
  }

  /* Last resort — UTC, not the device. Deterministic and identical for every
     viewer, which is the property that matters here. */
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}


/**
 * Is `nowMinutes` inside the window, including windows that wrap past
 * midnight (20:00 → 02:00)?
 *
 * Start is inclusive, end is exclusive: a 07:00→12:00 breakfast is visible
 * at exactly 07:00 and gone at exactly 12:00, which is what "after 12:00 the
 * category disappears" means.
 *
 * A zero-length window (start === end) is treated as always-on rather than
 * never-on — a category that could never appear is certainly not what an
 * admin meant to configure.
 */
export function isWithinWindow(nowMinutes, fromMinutes, untilMinutes) {
  if (fromMinutes === untilMinutes) return true;
  if (fromMinutes < untilMinutes) {
    return nowMinutes >= fromMinutes && nowMinutes < untilMinutes;
  }
  // Wraps midnight: visible from `from` to 23:59, and from 00:00 to `until`.
  return nowMinutes >= fromMinutes || nowMinutes < untilMinutes;
}

/**
 * Phase 127.0 — the schedule window a category actually runs on, or null
 * when its schedule cannot open and close anything: not scheduled, a time
 * missing or malformed (which fails open, as above), or start === end (the
 * zero-length window that isWithinWindow treats as always-on). Only a usable
 * window has a "next opening" and an "end of this window", so only a usable
 * window can carry a temporary override.
 *
 * @param {object} category
 * @returns {{from: number, until: number, fromText: string, untilText: string}|null}
 */
export function getUsableSchedule(category) {
  if (category?.visibilityMode !== "scheduled") return null;
  const from = parseTimeToMinutes(category.visibleFrom);
  const until = parseTimeToMinutes(category.visibleUntil);
  if (from === null || until === null || from === until) return null;
  return { from, until, fromText: category.visibleFrom.trim(), untilText: category.visibleUntil.trim() };
}

/** An override can never reach further ahead than this — see getActiveOverride. */
const MAX_OVERRIDE_SPAN_MS = 48 * 60 * 60 * 1000;

/**
 * Phase 127.0 — the temporary override that applies to this category at
 * `now`, or null.
 *
 * Read-only and defensive: a stored value that is not a well-formed,
 * unexpired, uncancelled override for the schedule and timezone in force
 * has no effect. Nothing here writes, so an expired override stays in
 * storage, inert, until the next deliberate change to that category replaces
 * it.
 *
 *   • expiresAt is an absolute instant; at or after it the override is over.
 *   • It must name the window it was made for. A changed start or end time,
 *     or a switch to Always Available, leaves it describing boundaries that
 *     no longer exist, so it stops applying.
 *   • It must name the timezone it was computed in. A restaurant that moves
 *     timezone has moved every boundary, so the same rule applies.
 *   • An expiry more than 48 hours away cannot come from this feature (the
 *     longest possible is just under 24h); a hand-edited or corrupt value is
 *     not allowed to pin a category indefinitely.
 *
 * @param {object} category
 * @param {{timeZone?: string, now?: Date}} [context]
 * @returns {{state: "available"|"unavailable", expiresAt: Date, createdAt: string|null, actor: object|null}|null}
 */
export function getActiveOverride(category, { timeZone, now } = {}) {
  const o = category?.availabilityOverride;
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  if (o.state !== "available" && o.state !== "unavailable") return null;
  if (o.canceledAt) return null;

  const at = (now instanceof Date ? now : new Date()).getTime();
  const expires = typeof o.expiresAt === "string" ? Date.parse(o.expiresAt) : NaN;
  if (!Number.isFinite(expires) || at >= expires || expires - at > MAX_OVERRIDE_SPAN_MS) return null;

  const win = getUsableSchedule(category);
  if (!win) return null;
  const made = o.schedule;
  if (!made || made.from !== win.fromText || made.until !== win.untilText) return null;
  if (o.timeZone !== resolveTimeZone(timeZone || FALLBACK_TIME_ZONE)) return null;

  return {
    state: o.state,
    expiresAt: new Date(expires),
    createdAt: typeof o.createdAt === "string" ? o.createdAt : null,
    actor: o.actor && typeof o.actor === "object" ? o.actor : null,
  };
}

/**
 * Full visibility verdict, with the reason — so Admin/Cashier UI can explain
 * *why* something is hidden instead of just showing a dead toggle.
 *
 * Precedence: catalog → manual → override → schedule (Phase 127.0 adds the
 * override; with no override stored every answer is exactly as before).
 *
 * `withinWindow` is reported for a scheduled category whose times parse, and
 * `override` whenever an override is what decided the answer.
 *
 * @param {object} category
 * @param {{timeZone?: string, now?: Date}} [context]
 * @returns {{visible: boolean, reason: "ok"|"inactive"|"manual"|"schedule"|"override", scheduled: boolean, withinWindow?: boolean, override?: object}}
 */
export function getCategoryVisibilityState(category, { timeZone, now } = {}) {
  const scheduled = category?.visibilityMode === "scheduled";

  if (!category) return { visible: false, reason: "inactive", scheduled: false };

  // Catalog switch (Admin-only, pre-existing).
  if (category.isActive === false) {
    return { visible: false, reason: "inactive", scheduled };
  }

  // Operational switch (Admin + Cashier, this phase). Undefined on categories
  // created before Phase 28, which must keep behaving as visible.
  if (category.isVisible === false) {
    return { visible: false, reason: "manual", scheduled };
  }

  if (!scheduled) return { visible: true, reason: "ok", scheduled };

  const fromMinutes = parseTimeToMinutes(category.visibleFrom);
  const untilMinutes = parseTimeToMinutes(category.visibleUntil);

  // Half-configured or malformed schedule — fail open.
  if (fromMinutes === null || untilMinutes === null) {
    return { visible: true, reason: "ok", scheduled };
  }

  const nowMinutes = getCurrentMinutesInTimeZone(timeZone || FALLBACK_TIME_ZONE, now);
  const withinWindow = isWithinWindow(nowMinutes, fromMinutes, untilMinutes);

  /* Phase 127.0 — a live override flips the schedule's answer until it
     expires. One that agrees with the schedule changes nothing and is not
     reported as the reason. */
  const override = getActiveOverride(category, { timeZone, now });
  if (override && (override.state === "available") !== withinWindow) {
    return {
      visible: override.state === "available",
      reason: "override",
      scheduled,
      withinWindow,
      override,
    };
  }

  return {
    visible: withinWindow,
    reason: withinWindow ? "ok" : "schedule",
    scheduled,
    withinWindow,
  };
}

/**
 * Phase 127.0 — the first instant strictly after `now` at which the
 * restaurant's wall clock reads `targetMinutes` (minutes since midnight).
 *
 * Counted in wall-clock minutes from the restaurant clock and then checked
 * against it: across a daylight-saving change the naive count lands an hour
 * off, so the candidate is corrected by whatever the restaurant clock
 * actually reads there (twice, which settles every real transition). A wall
 * time that does not exist on that day — inside a spring-forward gap —
 * resolves to a moment shortly after the jump. By then the schedule itself
 * has already flipped (the restaurant clock is past the boundary), so it
 * agrees with the override and nothing changes at the hand-over. Asia/Amman,
 * the default, has no DST, so there the count is exact on the first pass.
 *
 * @param {number} targetMinutes
 * @param {string} timeZone
 * @param {Date} now
 * @returns {Date}
 */
export function nextWallClockInstant(targetMinutes, timeZone, now) {
  const zone = timeZone || FALLBACK_TIME_ZONE;
  const nowMs = now.getTime();
  const minuteStart = nowMs - (((nowMs % 60000) + 60000) % 60000);
  const nowMinutes = getCurrentMinutesInTimeZone(zone, now);
  let delta = (targetMinutes - nowMinutes + 1440) % 1440;
  if (delta === 0) delta = 1440;
  const naive = minuteStart + delta * 60000;

  let candidate = naive;
  for (let pass = 0; pass < 2; pass++) {
    const reads = getCurrentMinutesInTimeZone(zone, new Date(candidate));
    let diff = (targetMinutes - reads + 1440) % 1440;
    if (diff > 720) diff -= 1440;
    if (diff === 0) break;
    candidate += diff * 60000;
  }
  /* Never earlier than now, never a full day late: if a correction ever went
     wrong, the uncorrected count is the safer answer. */
  if (candidate <= nowMs || candidate > nowMs + 1440 * 60000 + 3600000) candidate = naive;
  return new Date(candidate);
}

/**
 * Phase 127.0 — when an override placed now should end.
 *
 *   "available"   (made outside the window) → the start of the NEXT window,
 *                 where the schedule takes over and opens it anyway.
 *   "unavailable" (made inside the window)  → the end of the CURRENT window,
 *                 where the schedule takes over and closes it anyway.
 *
 * Either way the hand-over is seamless: at the expiry instant the schedule
 * already says what the override said.
 *
 * @returns {Date|null} null when the category has no usable window
 */
export function computeOverrideExpiry(category, state, { timeZone, now = new Date() } = {}) {
  const win = getUsableSchedule(category);
  if (!win) return null;
  return nextWallClockInstant(state === "available" ? win.from : win.until, timeZone, now);
}

/**
 * Phase 127.0 — what the ONE availability control does when pressed, decided
 * from the category's effective state. Pure: the screen uses it to choose a
 * confirmation, and menuData.changeCategoryAvailability runs it again on the
 * stored record at the moment of writing, so the write always follows the
 * state as it is then, not as it was when a dialog opened.
 *
 *   kind "set"            — write `patch` directly (Always Available, or a
 *                           scheduled category whose schedule already agrees)
 *   kind "override"       — needs confirmation (`confirm` "enable" = Scenario
 *                           A, "disable" = Scenario B), then writes `patch`
 *                           plus an override until `expiresAt`
 *   kind "cancelOverride" — Scenario C: an override is in force; pressing
 *                           again ends it and the schedule resumes
 *   kind "blocked"        — not allowed (`reason` "inactive": the category
 *                           was taken off the menu by an Admin and this
 *                           session may not return it)
 *
 * `target` is always the state the press asks for.
 *
 * @param {object} category  normalized (as getCategories() returns it)
 * @param {{timeZone?: string, now?: Date, canReactivate?: boolean}} [context]
 */
export function planCategoryAvailabilityToggle(category, { timeZone, now = new Date(), canReactivate = false } = {}) {
  if (!category) return { kind: "blocked", reason: "not_found", target: "available" };
  const context = { timeZone, now };
  const state = getCategoryVisibilityState(category, context);

  if (state.reason === "override") {
    return {
      kind: "cancelOverride",
      target: state.visible ? "unavailable" : "available",
      override: state.override,
    };
  }

  if (!state.visible) {
    const patch = {};
    if (category.isActive === false) {
      if (!canReactivate) return { kind: "blocked", reason: "inactive", target: "available" };
      patch.isActive = true;
    }
    if (category.isVisible === false) patch.isVisible = true;

    const after = getCategoryVisibilityState({ ...category, ...patch }, context);
    if (after.visible) return { kind: "set", target: "available", patch };
    if (after.reason === "schedule") {
      return {
        kind: "override",
        confirm: "enable",
        target: "available",
        state: "available",
        patch,
        expiresAt: computeOverrideExpiry(category, "available", context),
      };
    }
    return { kind: "blocked", reason: after.reason, target: "available" };
  }

  if (state.withinWindow === true && getUsableSchedule(category)) {
    return {
      kind: "override",
      confirm: "disable",
      target: "unavailable",
      state: "unavailable",
      patch: {},
      expiresAt: computeOverrideExpiry(category, "unavailable", context),
    };
  }
  return { kind: "set", target: "unavailable", patch: { isVisible: false } };
}

/**
 * Phase 127.0 — the single upcoming change a staff member needs to know
 * about, for the category card: "Closes at 12:00 PM" / "Opens at 8:00 AM".
 *
 * Only a usable schedule has one. A category held closed by the catalog flag
 * or the manual switch gets none, because the schedule will NOT open it —
 * showing its opening time there would be the misleading statement the card
 * must never make. Under an override the answer is the next time the
 * effective state really changes, which is past the override's own expiry:
 *
 *   temporarily available   → closes at the end of the NEXT window
 *   temporarily unavailable → opens at the start of the NEXT window
 *
 * Expressed in restaurant wall-clock minutes plus a day offset (0 today,
 * 1 tomorrow), so the caller formats it in the restaurant's terms and never
 * the device's.
 *
 * @returns {{kind: "opens"|"closes", minutes: number, dayOffset: 0|1}|null}
 */
export function getNextCategoryTransition(category, { timeZone, now = new Date() } = {}) {
  const state = getCategoryVisibilityState(category, { timeZone, now });
  if (state.reason !== "ok" && state.reason !== "schedule" && state.reason !== "override") return null;
  const win = getUsableSchedule(category);
  if (!win) return null;

  const nowMinutes = getCurrentMinutesInTimeZone(timeZone || FALLBACK_TIME_ZONE, now);
  const until = (target) => (target - nowMinutes + 1440) % 1440;
  const length = (win.until - win.from + 1440) % 1440;
  const gap = 1440 - length;

  let kind;
  let ahead;
  if (state.reason === "override") {
    if (state.visible) {
      kind = "closes";
      ahead = until(win.from) + length;
    } else {
      kind = "opens";
      ahead = until(win.until) + gap;
    }
  } else if (state.visible) {
    kind = "closes";
    ahead = until(win.until);
  } else {
    kind = "opens";
    ahead = until(win.from);
  }
  const minutes = kind === "opens" ? win.from : win.until;
  return { kind, minutes, dayOffset: nowMinutes + ahead >= 1440 ? 1 : 0 };
}

/**
 * Convenience boolean for the customer menu.
 * @param {object} category
 * @param {{timeZone?: string, now?: Date}} [context]
 * @returns {boolean}
 */
export function isCategoryVisibleNow(category, context) {
  return getCategoryVisibilityState(category, context).visible;
}

/** "07:00 → 12:00", or "" when no usable schedule is configured. */
export function formatSchedule(category) {
  if (category?.visibilityMode !== "scheduled") return "";
  const from = (category.visibleFrom || "").trim();
  const until = (category.visibleUntil || "").trim();
  if (!from || !until) return "";
  return `${from} → ${until}`;
}
