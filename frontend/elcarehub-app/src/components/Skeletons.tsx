// ─────────────────────────────────────────────────────────────
// components/Skeletons.tsx — Reusable skeleton loading components
//
// Issue 1033: each skeleton preserves the exact final grid geometry so
// the page does not reflow when real data arrives. The shimmer cells use
// aria-hidden="true" and are wrapped in a container with
// role="status" + aria-label at the call site (see ListingCardGridSkeleton
// and AuctionCardGridSkeleton below) so screen-reader users get one
// consistent "loading" announcement per page rather than N per card.
//
// Issue 1236 (Loading Skeleton Budget): skeletons are reserved for stable
// layout regions only (card grids, route shells). Content-shaped skeletons
// that implied misleading progress (e.g. fake price/bid rows) have been
// simplified to neutral blocks, and every wrapper exposes exactly one
// polite role="status" announcement so assistive technology is never
// flooded with rapid skeleton updates.
// ─────────────────────────────────────────────────────────────

// ── Single card skeletons ─────────────────────────────────────────────────────
//
// Budget: a card skeleton only reserves the stable outer geometry (image
// aspect ratio + card frame). Inner content is a single neutral block so we
// never imply specific content (prices, bids, titles) that may not match.

export function ListingCardSkeleton() {
  return (
    // aria-hidden: individual cards are not announced; the grid wrapper
    // exposes a single role="status" announcement (see ListingCardGridSkeleton).
    <div
      aria-hidden="true"
      className="flex flex-col overflow-hidden rounded-2xl border border-gray-100 bg-white shadow-sm motion-safe:animate-pulse"
    >
      {/* Image placeholder — aspect-square matches the real ListingCard */}
      <div className="aspect-square bg-gray-100" />

      {/* Neutral info placeholder — reserves the info section height only */}
      <div className="flex flex-1 flex-col p-4">
        <div className="h-16 w-full rounded bg-gray-100" />
      </div>
    </div>
  );
}

export function AuctionCardSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="rounded-2xl border border-gray-100 bg-white shadow-sm overflow-hidden motion-safe:animate-pulse"
    >
      {/* Image placeholder — aspect-square matches real AuctionCard */}
      <div className="aspect-square bg-gray-100" />

      {/* Neutral info placeholder — reserves the info section height only */}
      <div className="p-4">
        <div className="h-14 w-full rounded bg-gray-100" />
      </div>
    </div>
  );
}

export function FeaturedListingSkeleton() {
  return (
    <div
      aria-hidden="true"
      className="relative aspect-[4/5] overflow-hidden rounded-2xl motion-safe:animate-pulse bg-gray-100"
    />
  );
}

// ── Grid wrappers ─────────────────────────────────────────────────────────────
//
// Render a full page-worth of card skeletons inside a correctly-sized grid so
// the page layout does not shift when the real grid mounts. The wrapper holds
// the single role="status" / aria-live announcement; individual cards are
// aria-hidden to avoid screen readers announcing each one.

interface GridSkeletonProps {
  /** Number of skeleton cards to show. Defaults to the standard page size. */
  count?: number;
  /** Optional extra class names for the grid container. */
  className?: string;
  /** Accessible loading label. Defaults to "Loading…". */
  label?: string;
}

/**
 * ListingCardGridSkeleton
 *
 * Matches the grid used in ExplorePage: 1 column on mobile, 2 on sm,
 * 3 on lg — exactly matching `grid gap-6 sm:grid-cols-2 lg:grid-cols-3`.
 */
export function ListingCardGridSkeleton({
  count = 12,
  className = "",
  label = "Loading artworks…",
}: GridSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={`grid gap-6 sm:grid-cols-2 lg:grid-cols-3 ${className}`}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }).map((_, i) => (
        <ListingCardSkeleton key={i} />
      ))}
    </div>
  );
}

/**
 * AuctionCardGridSkeleton
 *
 * Matches the grid used in AuctionsPage: 1 column on mobile, 2 on sm,
 * 3 on lg, 4 on xl — exactly matching
 * `grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4`.
 */
export function AuctionCardGridSkeleton({
  count = 8,
  className = "",
  label = "Loading auctions…",
}: GridSkeletonProps) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={`grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 ${className}`}
    >
      <span className="sr-only">{label}</span>
      {Array.from({ length: count }).map((_, i) => (
        <AuctionCardSkeleton key={i} />
      ))}
    </div>
  );
}

// ── Route-level loading shell ─────────────────────────────────────────────────
//
// Issue 1236: a single shared shell for route-level loading states. It
// reserves the stable header + grid geometry so the loaded page does not
// shift, and exposes exactly one polite role="status" announcement for the
// whole route (no per-cell announcements, no rapid updates).

interface RouteLoadingShellProps {
  /** Accessible loading label. Defaults to "Loading…". */
  label?: string;
  /** Number of skeleton cards to reserve in the grid. */
  count?: number;
  /** Grid variant to reserve geometry for. */
  variant?: "listing" | "auction";
  /** Optional extra class names for the outer shell. */
  className?: string;
}

export function RouteLoadingShell({
  label = "Loading…",
  count,
  variant = "listing",
  className = "",
}: RouteLoadingShellProps) {
  const gridClass =
    variant === "auction"
      ? "grid gap-6 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
      : "grid gap-6 sm:grid-cols-2 lg:grid-cols-3";
  const resolvedCount = count ?? (variant === "auction" ? 8 : 12);

  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={label}
      className={`w-full ${className}`}
    >
      <span className="sr-only">{label}</span>

      {/* Stable header region — reserves the page heading height */}
      <div aria-hidden="true" className="mb-6 space-y-3 animate-pulse">
        <div className="h-8 w-56 rounded bg-gray-100" />
        <div className="h-4 w-80 max-w-full rounded bg-gray-100" />
      </div>

      {/* Stable grid region — matches the loaded grid geometry */}
      <div aria-hidden="true" className={gridClass}>
        {Array.from({ length: resolvedCount }).map((_, i) =>
          variant === "auction" ? (
            <AuctionCardSkeleton key={i} />
          ) : (
            <ListingCardSkeleton key={i} />
          ),
        )}
      </div>
    </div>
  );
}
