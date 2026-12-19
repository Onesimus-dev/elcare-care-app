"use client";

import React, { useEffect, useState } from "react";
import { X, Check } from "lucide-react";
import { getCollections, IndexerCollectionRow } from "@/lib/indexer";

export const STATUS_FILTERS = ["All", "Active", "Sold", "Expired"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];

export const SORT_OPTIONS = [
  "newest",
  "oldest",
  "price-low",
  "price-high",
  "recently-sold",
] as const;
export type SortOption = (typeof SORT_OPTIONS)[number];

export const DEFAULT_STATUS: StatusFilter = "All";
export const DEFAULT_SORT: SortOption = "newest";

export const DEFAULT_FILTERS: Filters = {
  search: "",
  status: DEFAULT_STATUS,
  collection: [],
  minPrice: "",
  maxPrice: "",
  artist: "",
  sort: DEFAULT_SORT,
};

/**
 * Normalizes a raw status value (e.g. from a URL query param) to a supported
 * StatusFilter. Matching is case-insensitive; unknown or malformed values fall
 * back to the default status.
 */
export function normalizeStatusFilter(value: unknown): StatusFilter {
  if (typeof value !== "string") return DEFAULT_STATUS;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return DEFAULT_STATUS;
  const match = STATUS_FILTERS.find((s) => s.toLowerCase() === trimmed);
  return match ?? DEFAULT_STATUS;
}

/**
 * Normalizes a raw sort value (e.g. from a URL query param) to a supported
 * SortOption. Matching is case-insensitive; unknown or malformed values fall
 * back to the default sort.
 */
export function normalizeSortOption(value: unknown): SortOption {
  if (typeof value !== "string") return DEFAULT_SORT;
  const trimmed = value.trim().toLowerCase();
  if (!trimmed) return DEFAULT_SORT;
  const match = SORT_OPTIONS.find((s) => s === trimmed);
  return match ?? DEFAULT_SORT;
}

/**
 * Normalizes a collection list, dropping empty entries and duplicates while
 * preserving first-seen order.
 */
export function normalizeCollections(value: unknown): string[] {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    result.push(trimmed);
  }
  return result;
}

/**
 * Normalizes an arbitrary (possibly partial or malformed) filter object into a
 * complete, valid Filters object. Unknown keys are ignored.
 */
export function normalizeFilters(input: unknown): Filters {
  const source = (input && typeof input === "object" ? input : {}) as Partial<Record<keyof Filters, unknown>>;
  return {
    search: typeof source.search === "string" ? source.search : DEFAULT_FILTERS.search,
    status: normalizeStatusFilter(source.status),
    collection: normalizeCollections(source.collection),
    minPrice: typeof source.minPrice === "string" ? source.minPrice : DEFAULT_FILTERS.minPrice,
    maxPrice: typeof source.maxPrice === "string" ? source.maxPrice : DEFAULT_FILTERS.maxPrice,
    artist: typeof source.artist === "string" ? source.artist : DEFAULT_FILTERS.artist,
    sort: normalizeSortOption(source.sort),
  };
}

export interface Filters {
  search: string;
  status: StatusFilter;
  collection: string[];
  minPrice: string;
  maxPrice: string;
  artist: string;
  sort: SortOption;
}

export type FilterAction =
  | { type: "SET_SEARCH"; payload: string }
  | { type: "SET_STATUS"; payload: StatusFilter }
  | { type: "TOGGLE_COLLECTION"; payload: string }
  | { type: "SET_MIN_PRICE"; payload: string }
  | { type: "SET_MAX_PRICE"; payload: string }
  | { type: "SET_ARTIST"; payload: string }
  | { type: "SET_SORT"; payload: SortOption }
  | { type: "CLEAR_ALL" }
  | { type: "SET_ALL"; payload: Filters };

export function filterReducer(state: Filters, action: FilterAction): Filters {
  switch (action.type) {
    case "SET_SEARCH":
      return { ...state, search: action.payload };
    case "SET_STATUS":
      return { ...state, status: normalizeStatusFilter(action.payload) };
    case "TOGGLE_COLLECTION": {
      const value = typeof action.payload === "string" ? action.payload.trim() : "";
      if (!value) return state;
      const exists = state.collection.includes(value);
      return {
        ...state,
        collection: exists
          ? state.collection.filter((c) => c !== value)
          : [...state.collection, value],
      };
    }
    case "SET_MIN_PRICE":
      return { ...state, minPrice: action.payload };
    case "SET_MAX_PRICE":
      return { ...state, maxPrice: action.payload };
    case "SET_ARTIST":
      return { ...state, artist: action.payload };
    case "SET_SORT":
      return { ...state, sort: normalizeSortOption(action.payload) };
    case "CLEAR_ALL":
      return { ...DEFAULT_FILTERS, collection: [] };
    case "SET_ALL":
      return normalizeFilters(action.payload);
    default:
      return state;
  }
}

interface FilterSidebarProps {
  filters: Filters;
  dispatch: React.Dispatch<FilterAction>;
  isOpen: boolean;
  setIsOpen: (isOpen: boolean) => void;
  recentArtists?: string[];
}

export function FilterSidebar({ filters, dispatch, isOpen, setIsOpen, recentArtists = [] }: FilterSidebarProps) {
  const [collections, setCollections] = useState<IndexerCollectionRow[]>([]);

  useEffect(() => {
    const fetchColls = async () => {
      try {
        const res = await getCollections();
        if (res && res.collections) {
          setCollections(res.collections);
        }
      } catch (e) {
        console.warn("Failed to fetch collections", e);
      }
    };
    fetchColls();
  }, []);

  const statuses: readonly StatusFilter[] = STATUS_FILTERS;

  return (
    <>
      {/* Mobile overlay */}
      {isOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 lg:hidden"
          onClick={() => setIsOpen(false)}
          aria-hidden="true"
        />
      )}

      {/* Sidebar */}
      <div
        data-testid="filter-sidebar"
        className={`fixed inset-y-0 left-0 z-50 w-80 transform bg-white shadow-xl transition-transform duration-300 ease-in-out lg:static lg:block lg:translate-x-0 ${
          isOpen ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-full flex-col overflow-y-auto">
          {/* Header */}
          <div className="flex items-center justify-between border-b px-6 py-4">
            <h2 className="text-lg font-semibold text-gray-900">Filters</h2>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close filters"
              className="rounded-lg p-2 text-gray-400 hover:bg-gray-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2 lg:hidden"
            >
              <X size={20} aria-hidden="true" />
            </button>
          </div>

          <div className="flex-1 space-y-8 p-6">
            {/* Status Filter */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-medium text-gray-900">Status</legend>
              <div className="space-y-2">
                {statuses.map((status) => (
                  <label
                    key={status}
                    className="touch-target flex min-h-[44px] cursor-pointer items-center gap-3 py-2"
                  >
                    <input
                      type="radio"
                      name="status"
                      value={status}
                      checked={filters.status === status}
                      onChange={() => dispatch({ type: "SET_STATUS", payload: status })}
                      className="h-4 w-4 border-gray-300 text-brand-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
                    />
                    <span className="text-sm text-gray-700">{status}</span>
                  </label>
                ))}
              </div>
            </fieldset>

            {/* Price Range */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-medium text-gray-900">Price Range (XLM)</legend>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  placeholder="Min"
                  value={filters.minPrice}
                  onChange={(e) => dispatch({ type: "SET_MIN_PRICE", payload: e.target.value })}
                  aria-label="Minimum price in XLM"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
                />
                <span className="text-gray-500" aria-hidden="true">-</span>
                <input
                  type="number"
                  placeholder="Max"
                  value={filters.maxPrice}
                  onChange={(e) => dispatch({ type: "SET_MAX_PRICE", payload: e.target.value })}
                  aria-label="Maximum price in XLM"
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
                />
              </div>
            </fieldset>

            {/* Collection Filter */}
            <fieldset className="space-y-4">
              <legend className="text-sm font-medium text-gray-900">Collections</legend>
              <div className="space-y-2 max-h-48 overflow-y-auto">
                {collections.length > 0 ? (
                  collections.map((coll) => {
                    const isSelected = filters.collection.includes(coll.contractAddress);
                    const collName = coll.name || "Unnamed";
                    return (
                      <label key={coll.contractAddress} className="flex items-center gap-3 cursor-pointer">
                        <button
                          type="button"
                          role="checkbox"
                          aria-checked={isSelected}
                          aria-label={`Filter by collection ${collName}`}
                          className={`flex h-4 w-4 items-center justify-center rounded border focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2 ${
                            isSelected
                              ? "border-brand-500 bg-brand-500 text-white"
                              : "border-gray-300 bg-white"
                          }`}
                          onClick={() =>
                            dispatch({ type: "TOGGLE_COLLECTION", payload: coll.contractAddress })
                          }
                        >
                          {isSelected && <Check size={12} aria-hidden="true" />}
                        </button>
                        <span className="text-sm text-gray-700">{collName}</span>
                        {/* NFT Count badge mock since indexer doesn't explicitly type it */}
                        <span className="ml-auto rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
                          {(coll as any).nftCount || 0}
                        </span>
                      </label>
                    );
                  })
                ) : (
                  <p className="text-sm text-gray-500">Loading collections...</p>
                )}
              </div>
            </fieldset>

            {/* Artist Search */}
            <div className="space-y-4">
              <label htmlFor="filter-artist" className="block text-sm font-medium text-gray-900">
                Artist Address
              </label>
              <input
                id="filter-artist"
                type="text"
                placeholder="Search by artist address"
                value={filters.artist}
                onChange={(e) => dispatch({ type: "SET_ARTIST", payload: e.target.value })}
                list="recent-artists"
                aria-label="Artist address"
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
              />
              <datalist id="recent-artists">
                {recentArtists.map((address) => (
                  <option key={address} value={address} />
                ))}
              </datalist>
            </div>

            {/* Sort */}
            <div className="space-y-4">
              <label htmlFor="filter-sort" className="block text-sm font-medium text-gray-900">
                Sort by
              </label>
              <select
                id="filter-sort"
                value={filters.sort}
                onChange={(e) =>
                  dispatch({ type: "SET_SORT", payload: e.target.value as SortOption })
                }
                aria-label="Sort listings"
                className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
              >
                <option value="newest">Newest First</option>
                <option value="oldest">Oldest First</option>
                <option value="price-low">Price: Low to High</option>
                <option value="price-high">Price: High to Low</option>
                <option value="recently-sold">Recently Sold</option>
              </select>
            </div>
          </div>

          {/* Footer */}
          <div className="border-t p-4 space-y-2">
            <button
              type="button"
              data-testid="filter-reset-all"
              onClick={() => {
                dispatch({ type: "CLEAR_ALL" });
                setIsOpen(false);
              }}
              className="w-full rounded-lg bg-brand-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-600 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2"
            >
              Reset all filters
            </button>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="w-full rounded-lg border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--focus-ring-color)] focus-visible:ring-offset-2 lg:hidden"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </>
  );
}
