// ─────────────────────────────────────────────────────────────
// hooks/useFilterUrlSync.ts — Sync SearchFilter state ↔ URL
// ─────────────────────────────────────────────────────────────
//
// Reads the initial filter state from URL query params on mount
// and exposes a `syncToUrl` function that performs a shallow
// router replace so the URL stays shareable and survives reloads.
//
// ─────────────────────────────────────────────────────────────

"use client";

import { useCallback, useRef } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import type { Filters } from "@/components/FilterSidebar";

/** Return type for {@link useFilterUrlSync}. */
export interface FilterUrlSync {
  /** Initial filter values parsed from the URL on mount. */
  initialFilters: Filters;
  /** Initial page number parsed from the URL on mount. */
  initialPage: number;
  /**
   * Call this whenever filters or page change to keep the URL
   * in sync.  Uses `router.replace` (shallow) so the page does
   * not scroll or re-fetch server data.
   */
  syncToUrl: (filters: Filters, page: number) => void;
  /** Update one query parameter without dropping unrelated parameters. */
  syncQueryParam: (name: string, value: string | null) => void;
}

/**
 * Reads initial `Filters` from URL search params
 * and provides a `syncToUrl` function to push filter changes back
 * to the URL with shallow routing.
 */
export function useFilterUrlSync(): FilterUrlSync {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  // Snapshot initial values once on mount (via ref) so that a
  // subsequent router.replace from syncToUrl doesn't read stale
  // values on the next render.
  const initialFilters = useRef<Filters>({
    search: searchParams.get("q") ?? "",
    status: (searchParams.get("status") as Filters["status"]) ?? "All",
    collection: searchParams.getAll("collection") ?? [],
    minPrice: searchParams.get("minPrice") ?? "",
    maxPrice: searchParams.get("maxPrice") ?? "",
    artist: searchParams.get("artist") ?? "",
    sort: (searchParams.get("sort") as Filters["sort"]) ?? "newest",
  }).current;

  const initialPage = useRef(
    Math.max(1, parseInt(searchParams.get("page") ?? "1", 10) || 1),
  ).current;

  const syncToUrl = useCallback(
    (filters: Filters, page: number) => {
      // Start from the current query string so unrelated params
      // (e.g. ones not managed by Filters) survive chip removal.
      const params = new URLSearchParams(searchParams.toString());

      // Managed params are always rewritten from the filter state,
      // so removed filters are omitted rather than left behind.
      if (filters.search) params.set("q", filters.search);
      else params.delete("q");

      if (filters.status !== "All") params.set("status", filters.status);
      else params.delete("status");

      params.delete("collection");
      if (filters.collection && filters.collection.length > 0) {
        filters.collection.forEach((c) => params.append("collection", c));
      }

      if (filters.minPrice) params.set("minPrice", filters.minPrice);
      else params.delete("minPrice");

      if (filters.maxPrice) params.set("maxPrice", filters.maxPrice);
      else params.delete("maxPrice");

      if (filters.artist) params.set("artist", filters.artist);
      else params.delete("artist");

      if (filters.sort !== "newest") params.set("sort", filters.sort);
      else params.delete("sort");

      if (page > 1) params.set("page", String(page));
      else params.delete("page");

      const qs = params.toString();
      const url = qs ? `${pathname}?${qs}` : pathname;

      // Shallow replace — no server re-fetch, no scroll change
      router.replace(url, { scroll: false });
    },
    [router, pathname, searchParams],
  );

  const syncQueryParam = useCallback(
    (name: string, value: string | null) => {
      const params = new URLSearchParams(searchParams.toString());
      if (value === null || value === "") {
        params.delete(name);
      } else {
        params.set(name, value);
      }

      const qs = params.toString();
      router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
    },
    [router, pathname, searchParams],
  );

  return { initialFilters, initialPage, syncToUrl, syncQueryParam };
}
