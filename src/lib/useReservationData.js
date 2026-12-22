import { useState, useEffect, useCallback } from "react";
import { getReservationsState } from "./reservationData.js";
import { RESERVATION_CHANGE_EVENT, reservationsKey } from "./reservationStore.js";

/**
 * useReservationData — Phase 129.3. Live reservations for ONE restaurant.
 *
 * Refreshes on: a reservation write in this tab (scoped change event), a
 * write in another tab of the same browser (the `storage` event, for this
 * restaurant's key only), and the window regaining focus or visibility.
 * Reading never writes.
 *
 * @returns {{ state: "ok"|"unavailable", reservations: object[], refresh: () => void }}
 */
export function useReservationData(restaurantSlug) {
  const read = useCallback(() => getReservationsState(restaurantSlug), [restaurantSlug]);
  const [snap, setSnap] = useState(read);

  const refresh = useCallback(() => setSnap(read()), [read]);

  useEffect(() => {
    refresh();
    const key = reservationsKey(restaurantSlug);
    const onChange = (e) => {
      if (e.detail?.restaurantSlug && e.detail.restaurantSlug !== restaurantSlug) return;
      refresh();
    };
    const onStorage = (e) => { if (e.key === null || e.key === key) refresh(); };
    const onVisible = () => { if (document.visibilityState === "visible") refresh(); };
    window.addEventListener(RESERVATION_CHANGE_EVENT, onChange);
    window.addEventListener("storage", onStorage);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener(RESERVATION_CHANGE_EVENT, onChange);
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refresh, restaurantSlug]);

  return {
    state: snap.state,
    reservations: snap.state === "ok" ? snap.list : [],
    refresh,
  };
}

/**
 * useNow — the present instant for time-relative labels ("Booked now",
 * "Upcoming"), refreshed every `intervalMs` and when the window regains
 * focus or visibility. Only re-renders; never writes anything.
 */
export function useNow(intervalMs = 30000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const id = setInterval(tick, intervalMs);
    const onVisible = () => { if (document.visibilityState === "visible") tick(); };
    window.addEventListener("focus", tick);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", tick);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [intervalMs]);
  return now;
}
