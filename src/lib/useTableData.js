import { useState, useEffect, useCallback } from "react";
import { getTables, getTablesReadState, TABLE_CHANGE_EVENT } from "./tableData.js";

function snapshot(restaurantSlug) {
  return { tables: getTables(restaurantSlug), readState: getTablesReadState(restaurantSlug) };
}

/**
 * useTableData — React hook giving any component the live tables list for
 * ONE restaurant, automatically re-rendering whenever Admin Tables & Access
 * writes a change (create/update/delete/reorder/regenerate token) *for that
 * same restaurant*. Mirrors useMenuData.js exactly.
 *
 * Phase 129 — also reports `readState`: "ok" when `tables` really is this
 * restaurant's stored data, "unreadable" when storage could not be used and
 * `tables` is only the display fallback. Existing consumers that read
 * `tables` alone are unaffected.
 *
 * @param {string} restaurantSlug
 * @returns {{ tables: object[], readState: "ok"|"unreadable", refresh: () => void }}
 */
export function useTableData(restaurantSlug) {
  const [state, setState] = useState(() => snapshot(restaurantSlug));

  const refresh = useCallback(() => {
    setState(snapshot(restaurantSlug));
  }, [restaurantSlug]);

  useEffect(() => {
    refresh();
    function handleTableChange(event) {
      if (event.detail?.restaurantSlug && event.detail.restaurantSlug !== restaurantSlug) return;
      refresh();
    }
    window.addEventListener(TABLE_CHANGE_EVENT, handleTableChange);
    window.addEventListener("focus", refresh);
    return () => {
      window.removeEventListener(TABLE_CHANGE_EVENT, handleTableChange);
      window.removeEventListener("focus", refresh);
    };
  }, [refresh, restaurantSlug]);

  return { tables: state.tables, readState: state.readState, refresh };
}
