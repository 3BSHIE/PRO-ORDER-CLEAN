import { useEffect, useRef } from "react";
import {
  createRepeatScheduler,
  createSessionLedger,
  ALERT_REPEAT_LEDGER_PREFIX,
} from "./alertRepeat.js";
import { startAlertSound, subscribeAlertAudioState } from "./alertSound.js";

/**
 * useAlertRuntime — Phase 130.3a. The live repeat scheduler for one
 * operational surface of one restaurant, held at a stable owner.
 *
 * Why a registry rather than a plain useMemo: every Admin/Cashier page
 * renders its own AdminLayout, so moving from Overview to Live Orders
 * unmounts one layout and mounts the next. A scheduler created per mount
 * would forget its waiting staff calls (and restart counts) on every click.
 * Instead each surface:restaurant key has ONE runtime per tab. Unmounting
 * releases it a tick later; a remount in the same commit — the next page's
 * layout, or React StrictMode's double effect — takes it back first, so it
 * is never duplicated and never reset. When nothing takes it back (sign-out,
 * Kitchen lock, a different restaurant, leaving the route) it is disposed:
 * its sound stops and its timer is cleared. What was still waiting stays in
 * this tab's ledger, so a reload or unlock resumes a known cycle instead of
 * restarting or replaying it.
 *
 * The runtime plays only through startAlertSound (stoppable, own bus) and
 * only ever receives SAVED settings. Settings auditions and the Preview
 * Experience never reach it.
 *
 * Phase 130.3b — the player reports a real start and a real end to the
 * scheduler (startAlertSound's hooks), so only a delivered sound spends a
 * repeat and the 3 s gap runs from the actual end. After a blocked attempt
 * (the browser kept audio suspended), a pointer or key press in this tab, or
 * the context running again, lets the scheduler try once more straight away
 * instead of waiting out its back-off. That changes no order or call.
 *
 * @param {"kitchen"|"staff"} surface
 * @param {string} restaurantSlug
 * @param {string[]} purposes — priority order
 * @returns {{current: ReturnType<typeof createRepeatScheduler>|null}}
 */

const registry = new Map();

/* Exported for the deterministic tests (tests/regression/alert-repeat.harness.mjs);
   the screens use useAlertRuntime below. */
export function acquireAlertRuntime(key, create) {
  const entry = registry.get(key);
  if (entry) {
    clearTimeout(entry.release);
    entry.release = null;
    entry.refs += 1;
    return entry.runtime;
  }
  const runtime = create();
  registry.set(key, { runtime, refs: 1, release: null });
  return runtime;
}

export function releaseAlertRuntime(key) {
  const entry = registry.get(key);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.release = setTimeout(() => {
    if (entry.refs > 0 || registry.get(key) !== entry) return;
    registry.delete(key);
    entry.runtime.dispose();
  }, 0);
}

export function createLiveAlertRuntime(surface, restaurantSlug, purposes) {
  const runtime = createRepeatScheduler({
    purposes,
    play: (_purposeId, cfg, hooks) => startAlertSound(cfg.soundType, cfg.volume, hooks),
    ledger: createSessionLedger(`${ALERT_REPEAT_LEDGER_PREFIX}:${surface}:${restaurantSlug}`),
  });

  const poke = () => { runtime.audioMayBeReady(); };
  const target = typeof window !== "undefined" && typeof window.addEventListener === "function" ? window : null;
  target?.addEventListener("pointerdown", poke, true);
  target?.addEventListener("keydown", poke, true);
  const unsubscribe = subscribeAlertAudioState((state) => { if (state === "running") poke(); });

  const dispose = runtime.dispose;
  runtime.dispose = () => {
    target?.removeEventListener("pointerdown", poke, true);
    target?.removeEventListener("keydown", poke, true);
    unsubscribe();
    dispose();
  };
  return runtime;
}

export function useAlertRuntime(surface, restaurantSlug, purposes) {
  const ref = useRef(null);
  const key = `${surface}:${restaurantSlug}`;
  const purposeKey = purposes.join(",");
  /* Declared before the screen's detection effects, so it has run by the
     time they do in the same commit. */
  useEffect(() => {
    ref.current = acquireAlertRuntime(key, () => createLiveAlertRuntime(surface, restaurantSlug, purposeKey.split(",")));
    return () => {
      ref.current = null;
      releaseAlertRuntime(key);
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return ref;
}
