import { useCallback, useEffect, useRef, useState } from "react";
import { auditionAlertSound } from "../../../lib/alertSound.js";

/**
 * useSoundAudition — Phase 130.3. The one place Settings plays a sound.
 *
 * Owned by the Settings screen and handed to both alert cards and their
 * choosers, so there is never more than ONE audition at a time on the page:
 * pressing Play anywhere stops whatever audition was playing first.
 *
 * Each audition carries an OWNER key ("newOrder", "row:staffCall", …). The
 * owner lets a caller stop only what it started — a chooser closing stops a
 * row's preview but not the sound a selection has just started — and lets a
 * button know whether it is the one that is playing.
 *
 * Latest wins: every play takes a new generation number, and an audition
 * whose context is still resuming when a newer one starts is discarded
 * before it makes a sound. Live Kitchen and Admin/Cashier alerts never pass
 * through here and nothing here can stop them (see alertSound.js).
 *
 * status: "idle" | "starting" | "playing" | "muted" | "unavailable" | "busy"
 */
export function useSoundAudition() {
  const [state, setStateRaw] = useState({ owner: null, sound: null, status: "idle" });
  const stateRef = useRef(state);
  const setState = useCallback((next) => { stateRef.current = next; setStateRaw(next); }, []);
  const gen = useRef(0);
  const handle = useRef(null);
  const noteTimer = useRef(0);

  const halt = useCallback(() => {
    clearTimeout(noteTimer.current);
    const h = handle.current;
    handle.current = null;
    if (h) h.stop();
  }, []);

  const stop = useCallback((ownerPrefix = null) => {
    const cur = stateRef.current;
    if (cur.status === "idle") return;
    if (ownerPrefix && !(cur.owner || "").startsWith(ownerPrefix)) return;
    gen.current += 1;
    halt();
    setState({ owner: null, sound: null, status: "idle" });
  }, [halt, setState]);

  const play = useCallback(async (sound, volume, owner) => {
    gen.current += 1;
    const mine = gen.current;
    halt();
    const note = (status) => {
      setState({ owner, sound, status });
      noteTimer.current = setTimeout(() => {
        if (gen.current === mine) setState({ owner: null, sound: null, status: "idle" });
      }, 2400);
    };
    if (!(Number(volume) > 0)) { note("muted"); return; }
    setState({ owner, sound, status: "starting" });
    const result = await auditionAlertSound(sound, volume, { isCurrent: () => gen.current === mine });
    if (gen.current !== mine) {
      if (result.ok) result.stop();
      return;
    }
    if (!result.ok) {
      /* Phase 130.3a — "busy": a live alert is sounding in this tab, and a
         test never talks over a real one. */
      note(result.reason === "superseded" ? "idle" : result.reason === "busy" ? "busy" : "unavailable");
      return;
    }
    handle.current = result;
    setState({ owner, sound, status: "playing" });
    result.ended.then(() => {
      if (gen.current !== mine) return;
      handle.current = null;
      setState({ owner: null, sound: null, status: "idle" });
    });
  }, [halt, setState]);

  /* Nothing keeps playing behind a hidden tab or after the screen goes. */
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") stop(); };
    /* pagehide can arrive while the document still reports "visible"
       (back/forward cache), so it stops unconditionally. */
    const onPageHide = () => stop();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", onPageHide);
      gen.current += 1;
      halt();
    };
  }, [stop, halt]);

  const isPlaying = (owner, sound) =>
    (state.status === "playing" || state.status === "starting") &&
    state.owner === owner && (sound === undefined || state.sound === sound);

  return { state, play, stop, isPlaying };
}
