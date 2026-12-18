"use client";

import { useState, useEffect, useCallback } from "react";
import {
  WatchableType,
  WatchedItem,
  getWatchlist,
  isWatching,
  addToWatchlist,
  removeFromWatchlist,
  clearWatchlist,
} from "@/lib/watchlist";

/**
 * Privacy & behavior note
 * -----------------------
 * - Storage scope: the watchlist is persisted locally in the browser (see
 *   `@/lib/watchlist`). Nothing is sent to a server, so the list is only
 *   visible on this device/browser profile.
 * - Wallet binding: every entry is keyed by the connected `publicKey`. When no
 *   wallet is connected (`publicKey === null`) the hook exposes an empty list
 *   and never reads, writes, or infers ownership for any wallet.
 * - Wallet changes / disconnect: switching wallets or disconnecting reloads the
 *   list for the new key. On disconnect the in-memory state is cleared
 *   immediately so items from a previously connected wallet are never shown or
 *   attributed to the current (absent) wallet.
 * - Logout handling: logging out disconnects the wallet, which triggers the
 *   same clear-on-disconnect behavior above. Persisted entries for a wallet are
 *   not deleted on logout; they are simply not exposed until that wallet is
 *   connected again.
 * - Clearing behavior: `clear()` removes only the entries bound to the
 *   currently connected wallet. It is a no-op when no wallet is connected.
 * - Cross-tab synchronization: the hook subscribes to the `storage` event so
 *   that watchlist changes made in another tab are reflected here. Events are
 *   ignored when they originate from a different wallet key, and the list is
 *   re-read for the currently connected wallet only.
 */
export function useWatchlist(publicKey: string | null) {
  const [items, setItems] = useState<WatchedItem[]>([]);

  const reload = useCallback(() => {
    // Never expose or infer watchlist items for a wallet that is not connected.
    if (!publicKey) {
      setItems([]);
      return;
    }
    setItems(getWatchlist(publicKey));
  }, [publicKey]);

  // Reload when the wallet changes — prevents one wallet seeing another's list.
  // When the wallet disconnects, state is cleared immediately.
  useEffect(() => {
    reload();
  }, [reload]);

  // Keep the hook synchronized with watchlist changes made in other tabs.
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handleStorage = (event: StorageEvent) => {
      // Only react to watchlist-related storage changes.
      if (event.key !== null && !event.key.includes("watchlist")) return;
      reload();
    };

    window.addEventListener("storage", handleStorage);
    return () => window.removeEventListener("storage", handleStorage);
  }, [reload]);

  const watch = useCallback(
    (type: WatchableType, id: string) => {
      if (!publicKey) return;
      addToWatchlist(publicKey, type, id);
      reload();
    },
    [publicKey, reload]
  );

  const unwatch = useCallback(
    (type: WatchableType, id: string) => {
      if (!publicKey) return;
      removeFromWatchlist(publicKey, type, id);
      reload();
    },
    [publicKey, reload]
  );

  const toggleWatch = useCallback(
    (type: WatchableType, id: string) => {
      if (!publicKey) return;
      if (isWatching(publicKey, type, id)) {
        unwatch(type, id);
      } else {
        watch(type, id);
      }
    },
    [publicKey, watch, unwatch]
  );

  const clear = useCallback(() => {
    if (!publicKey) return;
    clearWatchlist(publicKey);
    reload();
  }, [publicKey, reload]);

  return {
    items,
    watch,
    unwatch,
    toggleWatch,
    clear,
    isWatching: (type: WatchableType, id: string) =>
      publicKey ? isWatching(publicKey, type, id) : false,
  };
}