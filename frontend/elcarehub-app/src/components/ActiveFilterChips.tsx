// ─────────────────────────────────────────────────────────────
// components/ActiveFilterChips.tsx
//
// One removable chip per active filter on the explore/search page.
// Wired directly into the same `filterReducer` + `Filters` state that
// FilterSidebar and useFilterUrlSync already read/write — this is not a
// parallel state system, it dispatches the exact same actions the
// sidebar controls use, so removing a chip keeps the URL and sidebar
// in sync for free.
// ─────────────────────────────────────────────────────────────

"use client";

import { X } from "lucide-react";
import { useRef, type Dispatch } from "react";
import type { Filters, FilterAction, SortOption } from "./FilterSidebar";
import type { IndexerCollectionRow } from "@/lib/indexer";

/** Human-readable labels — kept in sync with SORT_OPTIONS in app/explore/page.tsx. */
const SORT_LABELS: Record<SortOption, string> = {
  newest: "Newest First",
  oldest: "Oldest First",
  "price-low": "Price: Low to High",
  "price-high": "Price: High to Low",
  "recently-sold": "Recently Sold",
};

/** Default sort value — mirrors the URL contract default (no `sort` param). */
const DEFAULT_SORT: SortOption = "newest";

/** Default status value — mirrors the URL contract default (no `status` param). */
const DEFAULT_STATUS = "All";

/**
 * Normalizes a sort value coming from (possibly stale or hand-edited) URL state.
 * Unknown values fall back to the default instead of rendering raw keys.
 */
function normalizeSort(value: unknown): SortOption {
  return typeof value === "string" && value in SORT_LABELS ? (value as SortOption) : DEFAULT_SORT;
}

/**
 * Normalizes a status value. Unknown/empty values fall back to "All" so the
 * chip list never renders a raw or malformed key.
 */
function normalizeStatus(value: unknown): string {
  if (typeof value !== "string") return DEFAULT_STATUS;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : DEFAULT_STATUS;
}

/** Normalizes a price string; returns "" for non-numeric or negative input. */
function normalizePrice(value: unknown): string {
  if (typeof value !== "string") return "";
  const trimmed = value.trim();
  if (!trimmed) return "";
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed) || parsed < 0) return "";
  return trimmed;
}

/** Shortens an address/artist id for display, tolerating short or malformed values. */
function shortenId(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 12) return trimmed;
  return `${trimmed.slice(0, 8)}…${trimmed.slice(-4)}`;
}
=======

interface Chip {
  key: string;
  label: string;
  /** Accessible name for the removal control, e.g. "Remove Price: under 100 XLM". */
  removeLabel: string;
  onRemove: () => void;
}

interface ActiveFilterChipsProps {
  filters: Filters;
  dispatch: Dispatch<FilterAction>;
  /** Used to resolve a collection contract address to a human-readable name. */
  collections?: IndexerCollectionRow[];
  className?: string;
}

export function ActiveFilterChips({ filters, dispatch, collections = [], className = "" }: ActiveFilterChipsProps) {
  const collectionName = (address: string) => {
    const name = collections.find((c) => c.contractAddress === address)?.name;
    return name || shortenId(address);
  };

  // Normalize incoming state so malformed/unknown URL values never render raw
  // keys or crash the chip list.
  const search = typeof filters.search === "string" ? filters.search.trim() : "";
  const status = normalizeStatus(filters.status);
  const sort = normalizeSort(filters.sort);
  const minPrice = normalizePrice(filters.minPrice);
  const maxPrice = normalizePrice(filters.maxPrice);
  const artist = typeof filters.artist === "string" ? filters.artist.trim() : "";
  const collectionsSelected = Array.isArray(filters.collection)
    ? Array.from(new Set(filters.collection.filter((a): a is string => typeof a === "string" && a.trim().length > 0)))
    : [];

  const chips: Chip[] = [];

  if (filters.search.trim()) {
    const value = filters.search.trim();
    chips.push({
      key: "search",
      label: `Search: "${value}"`,
      removeLabel: `Remove Search: ${value}`,
      onRemove: () => dispatch({ type: "SET_SEARCH", payload: "" }),
    });
  }

  if (status !== DEFAULT_STATUS) {
    chips.push({
      key: "status",
      label: `Status: ${filters.status}`,
      removeLabel: `Remove Status: ${filters.status}`,
      onRemove: () => dispatch({ type: "SET_STATUS", payload: "All" }),
    });
  }

  for (const address of filters.collection) {
    const name = collectionName(address);
    chips.push({
      key: `collection:${address}`,
      label: `Collection: ${name}`,
      removeLabel: `Remove Collection: ${name}`,
      onRemove: () => dispatch({ type: "TOGGLE_COLLECTION", payload: address }),
    });
  }

  if (minPrice || maxPrice) {
    const min = minPrice || "0";
    const max = maxPrice || "∞";
    chips.push({
      key: "price",
      label: `Price: ${min} – ${max} XLM`,
      removeLabel: `Remove Price: ${min} – ${max} XLM`,
      onRemove: () => {
        dispatch({ type: "SET_MIN_PRICE", payload: "" });
        dispatch({ type: "SET_MAX_PRICE", payload: "" });
      },
    });
  }

  if (filters.artist) {
    const artist = `${filters.artist.slice(0, 8)}…${filters.artist.slice(-4)}`;
    chips.push({
      key: "artist",
      label: `Artist: ${artist}`,
      removeLabel: `Remove Artist: ${artist}`,
      onRemove: () => dispatch({ type: "SET_ARTIST", payload: "" }),
    });
  }

  if (sort !== DEFAULT_SORT) {
    chips.push({
      key: "sort",
      label: `Sort: ${SORT_LABELS[filters.sort]}`,
      removeLabel: `Remove Sort: ${SORT_LABELS[filters.sort]}`,
      onRemove: () => dispatch({ type: "SET_SORT", payload: "newest" }),
    });
  }

  if (chips.length === 0) return null;

  const groupRef = useRef<HTMLDivElement>(null);
  const removeButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const handleRemove = (index: number, onRemove: () => void) => {
    onRemove();
    // After removal, focus the chip that takes this slot, or the previous
    // one if this was the last chip. If no chips remain, focus the group.
    requestAnimationFrame(() => {
      const remaining = chips.length - 1;
      if (remaining <= 0) {
        groupRef.current?.focus();
        return;
      }
      const nextIndex = Math.min(index, remaining - 1);
      const nextButton = removeButtonRefs.current[nextIndex];
      if (nextButton) {
        nextButton.focus();
      } else {
        groupRef.current?.focus();
      }
    });
  };

  return (
    <div
      ref={groupRef}
      tabIndex={-1}
      className={`flex flex-wrap items-center gap-2 ${className}`}
      role="group"
      aria-label="Active filters"
    >
      {chips.map((chip, index) => (
        <button
          key={chip.key}
          type="button"
          ref={(el) => {
            removeButtonRefs.current[index] = el;
          }}
          onClick={() => handleRemove(index, chip.onRemove)}
          aria-label={chip.removeLabel}
          className="inline-flex items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 py-1 pl-3 pr-1.5 text-xs font-medium text-brand-700 transition-colors hover:bg-brand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1"
        >
          <span>{chip.label}</span>
          <span
            aria-hidden="true"
            className="flex h-4 w-4 items-center justify-center rounded-full text-brand-500 hover:bg-brand-200 hover:text-brand-800"
          >
            <X size={11} aria-hidden="true" />
          </span>
        </button>
      ))}
      {chips.length > 1 && (
        <button
          type="button"
          onClick={() => dispatch({ type: "CLEAR_ALL" })}
          className="rounded text-xs font-semibold text-gray-500 underline-offset-2 hover:text-gray-700 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:ring-offset-1"
        >
          Clear all
        </button>
      )}
    </div>
  );
}
