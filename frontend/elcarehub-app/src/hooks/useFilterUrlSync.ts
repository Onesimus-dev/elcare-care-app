// ─────────────────────────────────────────────────────────────
// hooks/useFilterUrlSync.ts — Sync SearchFilter state ↔ URL
// ─────────────────────────────────────────────────────────────
//
// Reads the initial filter state from URL query params on mount
// and exposes a `syncToUrl` function that performs a shallow
// router replace so the URL stays shareable and survives reloads.
//
// ── URL Contract ─────────────────────────────────────────────
//
// Supported query keys, their defaults and normalization rules:
//
//   q           string   default ""            trimmed; empty omitted
//   status      enum     default "All"         one of "All" | "Active" |
//                                              "Draft" | "Sold" | "Paused";
//                                              unknown values fall back to "All"
//   collection  string[] default []            repeated key; empty entries
//                                              dropped, duplicates removed
//   minPrice    string   default ""            numeric string >= 0; negative
//                                              or non-numeric values dropped
//   maxPrice    string   default ""            numeric string >= 0; negative
//                                              or non-numeric values dropped
//   artist      string   default ""            trimmed; empty omitted
//   sort        enum     default "newest"      one of "newest" | "oldest" |
//                                              "price_asc" | "price_desc";
//                                              unknown values fall back to
//                                              "newest"
//   page        number   default 1             integer >= 1; non-numeric or
//                                              < 1 values fall back to 1
//
// Unknown parameters:
//   Unknown query keys are ignored when parsing (they never crash or
//   leak into filter state) and are preserved by `syncQueryParam`, which
//   only mutates the single requested key.
//
// Conflicting values:
//   - If both minPrice and maxPrice are present and minPrice > maxPrice,
//     the pair is normalized deterministically by swapping them.
//   - Duplicate `collection` values are de-duplicated preserving order.
//   - Duplicate scalar keys resolve to the first value (URLSearchParams.get).
//
// History behavior:
//   All updates use `router.replace(..., { scroll: false })` so filter
//   changes never push new history entries and never scroll the page.
//   Back/forward navigation therefore leaves the Explore page in one
//   predictable history slot.
//
// ─────────────────────────────────────────────────────────────

"use client";

import { useCallback, useRef } from "react";
import { useRouter, useSearchParams, usePathname } from "next/navigation";
import type { Filters } from "@/components/FilterSidebar";

/** Allowed values for the `status` filter. */
const VALID_STATUSES: ReadonlyArray<Filters["status"]> = [
  "All",
  "Active",
  "Draft",
  "Sold",
  "Paused",
];

/** Allowed values for the `sort` filter. */
const VALID_SORTS: ReadonlyArray<Filters["sort"]> = [
  "newest",
  "oldest",
  "price_asc",
  "price_desc",
];

/** Normalize a status value, falling back to "All" for unknown input. */
function normalizeStatus(raw: string | null): Filters["status"] {
  if (raw && (VALID_STATUSES as ReadonlyArray<string>).includes(raw)) {
    return raw as Filters["status"];
  }
  return "All";
}

/** Normalize a sort value, falling back to "newest" for unknown input. */
function normalizeSort(raw: string | null): Filters["sort"] {
  if (raw && (VALID_SORTS as ReadonlyArray<string>).includes(raw)) {
    return raw as Filters["sort"];
  }
  return "newest";
}

/** Normalize a price value: keep only finite, non-negative numeric strings. */
function normalizePrice(raw: string | null): string {
  if (raw === null) return "";
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return "";
  return trimmed;
}

/** Normalize a page value: integer >= 1, otherwise 1. */
function normalizePage(raw: string | null): number {
  if (raw === null) return 1;
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return 1;
  return parsed;
}

/** Normalize the repeated `collection` param: drop empties, de-duplicate. */
function normalizeCollections(values: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    const trimmed = value.trim();
    if (trimmed === "" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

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
  const initialFilters = useRef<Filters>(() => {
    let minPrice = normalizePrice(searchParams.get("minPrice"));
    let maxPrice = normalizePrice(searchParams.get("maxPrice"));

    // Deterministic conflict resolution: swap inverted price bounds.
    if (minPrice !== "" && maxPrice !== "" && Number(minPrice) > Number(maxPrice)) {
      [minPrice, maxPrice] = [maxPrice, minPrice];
    }

    return {
      search: (searchParams.get("q") ?? "").trim(),
      status: normalizeStatus(searchParams.get("status")),
      collection: normalizeCollections(searchParams.getAll("collection")),
      minPrice,
      maxPrice,
      artist: (searchParams.get("artist") ?? "").trim(),
      sort: normalizeSort(searchParams.get("sort")),
    };
  }).current;

  const initialPage = useRef(normalizePage(searchParams.get("page"))).current;

  const syncToUrl = useCallback(
    (filters: Filters, page: number) => {
      const params = new URLSearchParams();

      const search = (filters.search ?? "").trim();
      const artist = (filters.artist ?? "").trim();
      const status = normalizeStatus(filters.status ?? null);
      const sort = normalizeSort(filters.sort ?? null);
      let minPrice = normalizePrice(filters.minPrice ?? null);
      let maxPrice = normalizePrice(filters.maxPrice ?? null);

      // Deterministic conflict resolution: swap inverted price bounds.
      if (minPrice !== "" && maxPrice !== "" && Number(minPrice) > Number(maxPrice)) {
        [minPrice, maxPrice] = [maxPrice, minPrice];
      }

      const collections = normalizeCollections(filters.collection ?? []);
      const normalizedPage = normalizePage(String(page));

      if (search) params.set("q", search);
      if (status !== "All") params.set("status", status);
      if (collections.length > 0) {
        collections.forEach((c) => params.append("collection", c));
      }
      if (minPrice) params.set("minPrice", minPrice);
      if (maxPrice) params.set("maxPrice", maxPrice);
      if (artist) params.set("artist", artist);
      if (sort !== "newest") params.set("sort", sort);
      if (normalizedPage > 1) params.set("page", String(normalizedPage));

      const qs = params.toString();
      const url = qs ? `${pathname}?${qs}` : pathname;

      // Shallow replace — no server re-fetch, no scroll change
      router.replace(url, { scroll: false });
    },
    [router, pathname],
  );

  const syncQueryParam = useCallback(
    (name: string, value: string | null) => {
      // Preserve unrelated (including unknown) params; only mutate `name`.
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
