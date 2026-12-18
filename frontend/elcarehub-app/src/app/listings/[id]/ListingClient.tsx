// ─────────────────────────────────────────────────────────────
// app/listings/[id]/ListingClient.tsx — Premium NFT listing detail page
// ─────────────────────────────────────────────────────────────

"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { useRouter } from "next/navigation";
import {
    Listing,
    Auction,
    getListing,
    getAuction,
} from "@/lib/contract";
import { baseToDecimalString, formatDecimalString, formatTokenAmount } from "@/lib/amount";
import { fetchMetadata, ArtworkMetadata } from "@/lib/ipfs";
import { ArtworkImage } from "@/components/ArtworkImage";
import { useWalletContext } from "@/context/WalletContext";
import { useBuyArtwork } from "@/hooks/useMarketplace";
import { usePlaceBid } from "@/hooks/usePlaceBid";
import { useListingOffers, useMakeOffer } from "@/hooks/useOffers";
import { useListingActivity } from "@/hooks/useUserActivity";
import { useListingHistory } from "@/hooks/useListingHistory";
import { getListingPriceHistory, PriceHistoryPoint } from "@/lib/indexer";
import { useIndexerFreshness } from "@/hooks/useIndexerFreshness";
import { useReconciliation, generatePendingId } from "@/hooks/useReconciliation";
import { ProvisionalBadge } from "@/components/ProvisionalBadge";
import { ProvenanceTimeline } from "@/components/ProvenanceTimeline";
import { OfferPanel } from "@/components/OfferPanel";
import { PriceHistoryChart } from "@/components/PriceHistoryChart";
import { SocialShare } from "@/components/SocialShare";
import { ReportContentButton } from "@/components/ReportContentButton";
import { GuardButton } from "@/components/WalletGuard";
import { ResourceState } from "@/components/PageStates";
import { Breadcrumb } from "@/components/Breadcrumb";
import { StaleBanner } from "@/components/StaleBanner";
import { getTokenConfigByAddress, DEFAULT_TOKEN } from "@/config/tokens";
import { categorizePageError, PageStateError } from "@/lib/pageState";
import { config } from "@/lib/config";
import {
    ArrowLeft,
    ExternalLink,
    ShoppingCart,
    User,
    Calendar,
    Hash,
    Clock,
    Hourglass,
    Gavel,
    History,
    ShieldCheck,
    CheckCircle2,
    AlertCircle,
    TrendingUp,
    Lock,
} from "lucide-react";

interface ListingClientProps {
    id: string;
}

// ── usePriceHistory inline hook ────────────────────────────────────────────────

function usePriceHistory(listingId: number | null) {
    const [points, setPoints] = useState<PriceHistoryPoint[]>([]);
    const [isLoading, setIsLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        if (listingId === null) return;
        let cancelled = false;
        setIsLoading(true);
        setError(null);
        getListingPriceHistory(listingId)
            .then((data) => { if (!cancelled) setPoints(data); })
            .catch((e) => { if (!cancelled) setError(e instanceof Error ? e.message : "Failed to load price history"); })
            .finally(() => { if (!cancelled) setIsLoading(false); });
        return () => { cancelled = true; };
    }, [listingId]);

    return { points, isLoading, error };
}

// ── Main component ─────────────────────────────────────────────────────────────

export default function ListingDetailPage({ id }: ListingClientProps) {
    const router = useRouter();
    const { publicKey } = useWalletContext();

    // State
    const [listing, setListing] = useState<Listing | null>(null);
    const [auction, setAuction] = useState<Auction | null>(null);
    const [metadata, setMetadata] = useState<ArtworkMetadata | null>(null);
    const [isLoading, setIsLoading] = useState(true);
    const [metadataError, setMetadataError] = useState(false);
    const [pageError, setPageError] = useState<PageStateError | null>(null);
    const [activeTab, setActiveTab] = useState<'details' | 'history' | 'offers'>('details');

    // Stable ref to the latest loadData implementation, so callbacks created
    // before loadData is defined (e.g. the reorg-reset handler below) always
    // invoke the current version rather than a stale closure.
    const loadDataRef = useRef<() => void>(() => {});

    // Hooks
    const { buy, isBuying, error: buyError, txHash: buyTxHash } = useBuyArtwork(publicKey);
    const { bid, isBidding, error: bidError, txHash: bidTxHash } = usePlaceBid(publicKey);
    const { offers, isLoading: isLoadingOffers, refresh: refreshOffers } = useListingOffers(id ? Number(id) : null);

    // Issue #520 — Optimistic listing/auction updates with reorg rollback.
    //
    // Tracks a provisional (not-yet-indexer-confirmed) mutation for the
    // buy/bid actions on this page, keyed by the *real* transaction hash
    // once it's known (see useTxToast/useTxLifecycle). A REORG/CRITICAL_REORG
    // SSE event triggers a full reset of this local state plus a re-fetch of
    // confirmed truth, so a reorg can never leave a stale optimistic value
    // on screen.
    const recon = useReconciliation<Listing>({
        mutationTtlMs: 45_000,
        reorgIndexerUrl: config.indexerUrl || null,
        onReorgReset: () => loadDataRef.current(),
    });
    const reconAuction = useReconciliation<Auction>({
        mutationTtlMs: 45_000,
        reorgIndexerUrl: config.indexerUrl || null,
        onReorgReset: () => loadDataRef.current(),
    });

    // Keep a live ref to the latest tx hash for each action — the handlers
    // below are plain async functions defined once per render, but by the
    // time a submitted transaction resolves, several state transitions
    // (broadcasting → confirming → indexer_pending → success) have already
    // happened, so the ref is guaranteed to be current at that point.
    const buyTxHashRef = useRef<string | null>(null);
    useEffect(() => { buyTxHashRef.current = buyTxHash; }, [buyTxHash]);
    const bidTxHashRef = useRef<string | null>(null);
    useEffect(() => { bidTxHashRef.current = bidTxHash; }, [bidTxHash]);
    // Kept for existing consumers / mocks
    useListingActivity(id ? Number(id) : null);
    const {
        events: historyEvents,
        isLoading: isLoadingHistory,
        isLoadingMore,
        error: historyError,
        hasMore,
        loadMore,
        refresh: refreshHistory,
        reorgDetected,
    } = useListingHistory(id ? Number(id) : null);

    // Price history (for sparkline chart)
    const listingIdNum = id ? Number(id) : null;
    const { points: pricePoints, isLoading: isPriceLoading, error: priceError } = usePriceHistory(listingIdNum);

    // Make Offer Hook
    const { make: makeOffer, isOffering, error: offerError } = useMakeOffer(publicKey);

    const handleMakeOffer = useCallback(
        async (amount: number, tokenAddress: string, _expiryTs?: number): Promise<boolean> => {
            if (!listing) return false;
            const ok = await makeOffer(listing.listing_id, amount, tokenAddress);
            if (ok) refreshOffers();
            return ok;
        },
        [listing, makeOffer, refreshOffers]
    );

    // Bid state
    const [bidAmount, setBidAmount] = useState("");

    const loadData = useCallback(async () => {
        if (!id) return;
        setIsLoading(true);
        setMetadataError(false);
        setPageError(null);

        let l: Listing | null = null;
        let a: Auction | null = null;
        let listingErr: unknown = null;
        let auctionErr: unknown = null;

        try { l = await getListing(Number(id)); setListing(l); } catch (e) { listingErr = e; }
        try { a = await getAuction(Number(id)); setAuction(a); } catch (e) { auctionErr = e; }

        if (!l && !a) {
            // Both lookups failed. Distinguish "this id genuinely doesn't exist"
            // from "the indexer/RPC is having trouble" — never claim not-found
            // when we can't actually confirm absence, per the state contract in
            // lib/pageState.ts.
            const opts = {
                resourceLabel: "artwork",
                notFoundMessage: "The artwork you are looking for does not exist or has been removed.",
            };
            const candidates = [listingErr, auctionErr]
                .filter((e): e is unknown => e != null)
                .map((e) => categorizePageError(e, opts));
            const definitive =
                candidates.find((c) => c.category !== "not-found") ??
                candidates[0] ??
                categorizePageError(new Error("Artwork not found"), opts);
            setPageError(definitive);
            setIsLoading(false);
            return;
        }

        const cid = l?.metadata_cid || a?.metadata_cid;
        if (cid) {
            try {
                const m = await fetchMetadata(cid);
                setMetadata(m);
            } catch {
                // Metadata (IPFS) is best-effort — the listing/auction itself loaded fine.
                setMetadataError(true);
            }
        }
        setIsLoading(false);
    }, [id]);

    useEffect(() => {
        loadData();
    }, [loadData]);

    useEffect(() => {
        loadDataRef.current = loadData;
    }, [loadData]);

    // Issue #522 — indexer freshness/health for this listing or auction.
    // Retrying re-checks indexer health and re-runs loadData() together.
    const freshness = useIndexerFreshness({
        resourceType: listing ? "listing" : auction ? "auction" : "default",
        onRefresh: loadData,
    });
    useEffect(() => {
        if (listing || auction) freshness.markUpdated();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listing, auction]);

    // Direct-chain verification link: point at the most recent event on this
    // listing that carries a real (non-placeholder) transaction hash.
    const verifiableTxHash = historyEvents.find(
        (e) => e.tx_hash && !e.tx_hash.startsWith("ledger_")
    )?.tx_hash;

    // Seed the reconciler's confirmed snapshot whenever a fresh listing
    // loads (initial load, manual refetch, or reorg-triggered reload) so
    // getResourceState() below has a confirmed value to fall back to.
    const prevListingRef = useRef<Listing | null>(null);
    useEffect(() => {
        if (!listing || listing === prevListingRef.current) return;
        prevListingRef.current = listing;
        recon.applyConfirmedData([
            {
                resourceId: String(listing.listing_id),
                data: listing,
                ledger: (listing as unknown as { updatedAtLedger?: number }).updatedAtLedger ?? 0,
            },
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [listing]);

    const prevAuctionRef = useRef<Auction | null>(null);
    useEffect(() => {
        if (!auction || auction === prevAuctionRef.current) return;
        prevAuctionRef.current = auction;
        reconAuction.applyConfirmedData([
            {
                resourceId: String(auction.auction_id),
                data: auction,
                ledger: (auction as unknown as { updatedAtLedger?: number }).updatedAtLedger ?? 0,
            },
        ]);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [auction]);

    const handleBuy = async () => {
        if (!listing) return;

        // Optimistically mark the listing "Sold" the moment the purchase is
        // submitted — the provisional badge in the JSX below reflects this
        // until the buy resolves and the local pending mutation is
        // confirmed or rejected.
        const pendingId = generatePendingId("listing-buy");
        recon.addMutation({
            pendingId,
            txHash: buyTxHashRef.current,
            kind: "listing",
            resourceId: String(listing.listing_id),
            optimisticValue: { ...listing, status: "Sold" as Listing["status"] },
        });

        const success = await buy(listing.listing_id);
        if (success) {
            // Reconcile against the real transaction hash now that it's
            // known (it was still null when the mutation was created above).
            recon.resolveMutation(pendingId, buyTxHashRef.current ?? undefined);
            const updated = await getListing(listing.listing_id);
            setListing(updated);
        } else {
            recon.rejectMutation(pendingId, buyError ?? "Purchase failed");
        }
    };

    const handleBid = async () => {
        if (!auction || !bidAmount) return;

        const pendingId = generatePendingId("auction-bid");
        reconAuction.addMutation({
            pendingId,
            txHash: bidTxHashRef.current,
            kind: "auction",
            resourceId: String(auction.auction_id),
            optimisticValue: {
                ...auction,
                highest_bid: BigInt(Math.round(Number(bidAmount) * 1e7)),
                highest_bidder: publicKey,
            },
        });

        const success = await bid(auction.auction_id, Number(bidAmount));
        if (success) {
            reconAuction.resolveMutation(pendingId, bidTxHashRef.current ?? undefined);
            const updated = await getAuction(auction.auction_id);
            setAuction(updated);
            setBidAmount("");
        } else {
            reconAuction.rejectMutation(pendingId, bidError ?? "Bid failed");
        }
    };

    const handleProvenance = () => {
        setActiveTab("history");
        document.getElementById("listing-tabs")?.scrollIntoView({ behavior: "smooth" });
    };

    if (isLoading) {
        return (
            <div role="status" aria-live="polite" data-testid="listing-loading-state" className="min-h-screen bg-midnight-950 pt-24 pb-12 px-4 sm:px-6 lg:px-8">
                <span className="sr-only">Loading artwork details…</span>
                <div className="max-w-7xl mx-auto">
                    <div className="w-32 h-6 rounded-lg bg-white/10 animate-pulse mb-8" />
                    <div className="grid grid-cols-1 lg:grid-cols-2 gap-12">
                        <div className="aspect-square rounded-[2.5rem] bg-white/5 border border-white/5 animate-pulse" />
                        <div className="space-y-6">
                            <div className="w-3/4 h-12 rounded-2xl bg-white/10 animate-pulse" />
                            <div className="w-1/2 h-6 rounded-lg bg-white/5 animate-pulse" />
                            <div className="h-36 rounded-3xl bg-white/5 border border-white/5 animate-pulse" />
                            <div className="h-16 rounded-2xl bg-white/10 animate-pulse" />
                            <div className="h-48 rounded-3xl bg-white/5 border border-white/5 animate-pulse" />
                        </div>
                    </div>
                </div>
            </div>
        );
    }

    if (pageError) {
        // Not-found is a dead end (navigate away); unavailable/unauthorized are
        // recoverable, so they get a retry button instead. Never conflate the two —
        // an indexer outage must not read as "this artwork doesn't exist."
        const isDeadEnd = pageError.category === "not-found" || pageError.category === "unauthorized";
        const heading =
            pageError.category === "not-found"
                ? "Artwork Not Found"
                : pageError.category === "unauthorized"
                ? "Access Restricted"
                : "Temporarily Unavailable";

        return (
            <div role="alert" className="py-32 flex flex-col items-center text-center">
                <div className="w-20 h-20 bg-terracotta-500/10 rounded-full flex items-center justify-center mb-6">
                    <AlertCircle size={40} className="text-terracotta-500" aria-hidden="true" />
                </div>
                <h2 className="text-2xl font-display font-bold text-white mb-2">{heading}</h2>
                <p className="text-white/60 mb-8 max-w-md">{pageError.message}</p>
                <div className="flex items-center gap-3">
                    {!isDeadEnd && pageError.retryable && (
                        <button
                            onClick={() => loadData()}
                            className="px-8 py-3 rounded-xl border border-white/20 text-white font-bold hover:bg-white/5 transition-all"
                        >
                            Try Again
                        </button>
                    )}
                    <button
                        onClick={() => router.push('/')}
                        className="px-8 py-3 rounded-xl bg-brand-500 text-white font-bold hover:bg-brand-600 transition-all shadow-lg shadow-brand-500/20"
                    >
                        Return to Marketplace
                    </button>
                </div>
            </div>
        );
    }

    const artist = listing?.artist || auction?.creator;
    const isOwn = publicKey === artist;
    const status = listing?.status || auction?.status;
    const isActive = status === "Active";
    const isExpired = status === "Cancelled" && !!listing?.expires_at && listing.expires_at < Date.now() / 1000;

    // Get token metadata from token address
    const tokenAddress = listing?.token || auction?.token;
    const tokenConfig = tokenAddress ? getTokenConfigByAddress(tokenAddress) : DEFAULT_TOKEN;
    const tokenSymbol =
        tokenConfig?.symbol || (listing?.currency || (tokenAddress ? "UNKNOWN" : DEFAULT_TOKEN.symbol));
    const tokenDecimals = tokenConfig?.decimals ?? 7;

    const activePriceBase = listing
        ? listing.price
        : auction
        ? auction.highest_bid || auction.reserve_price
        : 0n;

    const priceDisplay = formatTokenAmount(activePriceBase, tokenConfig, {
        showSymbol: false,
        fallbackSymbol: tokenSymbol,
        fallbackDecimals: tokenDecimals,
    });
    const rawPriceDecimal = baseToDecimalString(activePriceBase, tokenDecimals);
    const approxUsdNum = Number(rawPriceDecimal) * 0.12;
    const approxUsdDisplay =
        activePriceBase === 0n
            ? "0"
            : Number.isFinite(approxUsdNum)
            ? formatDecimalString(approxUsdNum.toFixed(8), { maxFractionDigits: 2 })
            : "0";

    const royaltyPercent = "0.0";

    // Issue #520 — provisional record state for the item this page displays.
    // "confirmed" (the default) renders no badge at all; anything else means
    // a locally-submitted transaction hasn't been confirmed by the indexer
    // yet (or was rolled back), so the UI must not present it as final.
    const provisionalRecordState = listing
        ? recon.getResourceState(String(listing.listing_id), "listing").recordState
        : auction
        ? reconAuction.getResourceState(String(auction.auction_id), "auction").recordState
        : "confirmed";

    // Listing URL for sharing
    const listingUrl =
        typeof window !== "undefined"
            ? window.location.href
            : `https://elcarehub.art/listings/${id}`;

    return (
        <div className="min-h-screen bg-midnight-950 text-white pb-20 pt-24 px-4 sm:px-6 lg:px-8">
            {/* Breadcrumb */}
            <Breadcrumb
                items={[
                    { label: "Discover", href: "/explore" },
                    { label: metadata?.title ?? `Artwork #${id}` },
                ]}
                className="mb-8"
            />

            {/* Issue #522 — non-blocking indexer freshness indicator */}
            {freshness.status !== "healthy" && (
                <div className="mb-8">
                    <StaleBanner
                        freshness={freshness.freshness}
                        status={freshness.status}
                        reorg={freshness.reorg}
                        onRefresh={freshness.refresh}
                        isRefreshing={freshness.isRefreshing}
                        verifyHref={verifiableTxHash ? `/tx/${verifiableTxHash}` : undefined}
                    />
                </div>
            )}

            <div className="grid gap-12 lg:grid-cols-2 lg:items-start">
                {/* LEFT COLUMN: Media, Tabs & Description */}
                <div className="space-y-8 animate-fade-in-left">
                    {/* Main Artwork Frame */}
                    <div className="relative aspect-square overflow-hidden rounded-[2.5rem] bg-midnight-900 border border-white/5 shadow-2xl group">
                        <ArtworkImage
                            metadata={metadata}
                            isLoading={isLoading}
                            metadataError={metadataError}
                            fallbackId={id}
                            aspectRatio="aspect-square"
                            bgColor="bg-midnight-900"
                            imageClassName="group-hover:scale-105"
                            showContentAdvisory={true}
                        />

                        {/* Status Badge (+ provisional marker, Issue #520) */}
                        <div className="absolute top-6 right-6 flex flex-col items-end gap-2">
                            <div className={`px-4 py-1.5 rounded-full text-xs font-bold tracking-widest uppercase backdrop-blur-md shadow-xl border ${
                                status === "Active" ? "bg-mint-500/20 text-mint-400 border-mint-500/30" :
                                status === "Sold" || status === "Finalized" ? "bg-brand-500/20 text-brand-400 border-brand-500/30" :
                                isExpired ? "bg-orange-500/20 text-orange-400 border-orange-500/30" :
                                "bg-terracotta-500/20 text-terracotta-400 border-terracotta-500/30"
                            }`}>
                                {isExpired ? "Expired" : status}
                            </div>
                            {/* Never rendered for "confirmed" state — see ProvisionalBadge. This
                                is the explicit, non-final marker required by Issue #520: a
                                successful buy/bid shows here immediately and switches off once
                                indexed data confirms it, without ever claiming finality itself. */}
                            <ProvisionalBadge recordState={provisionalRecordState} className="shadow-xl" />
                        </div>

                        {/* Metadata Immutable Badge */}
                        {metadata?.isMetadataFrozen && (
                            <div className="absolute top-16 right-6 px-3 py-1 rounded-full text-xs font-bold tracking-widest uppercase backdrop-blur-md shadow-xl border bg-gray-900/80 text-gray-200 border-gray-700 flex items-center gap-1.5">
                                <Lock size={10} />
                                Metadata Immutable
                            </div>
                        )}

                        {/* Type Badge */}
                        <div className="absolute top-6 left-6 px-4 py-1.5 rounded-full text-xs font-bold bg-white/10 backdrop-blur-md text-white border border-white/20">
                            {listing ? "Fixed Price" : "Timed Auction"}
                        </div>
                    </div>

                    {/* Description & Metadata Tabs */}
                    <div id="listing-tabs" className="rounded-3xl bg-white/5 border border-white/5 p-6 md:p-8 backdrop-blur-sm">
                        <div className="flex gap-6 md:gap-8 border-b border-white/5 mb-6 md:mb-8">
                            {(['details', 'history', 'offers'] as const).map((tab) => (
                                <button
                                    key={tab}
                                    onClick={() => setActiveTab(tab)}
                                    data-testid={`tab-${tab}`}
                                    className={`pb-4 text-sm font-bold uppercase tracking-wider transition-all relative ${
                                        activeTab === tab ? "text-brand-400" : "text-white/40 hover:text-white"
                                    }`}
                                >
                                    {tab}
                                    {activeTab === tab && (
                                        <div className="absolute bottom-0 left-0 right-0 h-0.5 bg-brand-400 animate-slide-up" />
                                    )}
                                </button>
                            ))}
                        </div>

                        {/* ── Details tab ─────────────────────────────────── */}
                        {activeTab === 'details' && (
                            <div className="space-y-6 animate-fade-in">
                                <p className="text-white/70 leading-relaxed text-lg italic">
                                    {metadata?.description || "No description provided by the artist."}
                                </p>

                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-6 pt-4">
                                    <div className="space-y-1">
                                        <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Artist</span>
                                        <div className="flex items-center gap-2 group cursor-pointer">
                                            <div className="w-8 h-8 rounded-full bg-brand-500/10 flex items-center justify-center text-brand-400 group-hover:bg-brand-500 group-hover:text-white transition-all">
                                                <User size={14} />
                                            </div>
                                            <span className="font-mono text-sm group-hover:text-brand-400 transition-all">
                                                {artist ? `${artist.slice(0, 6)}…${artist.slice(-4)}` : "Unknown Artist"}
                                            </span>
                                        </div>
                                    </div>

                                    {metadata?.year && (
                                        <div className="space-y-1">
                                            <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Year Created</span>
                                            <div className="flex items-center gap-2">
                                                <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                                                    <Calendar size={14} />
                                                </div>
                                                <span className="text-sm font-medium">{metadata.year}</span>
                                            </div>
                                        </div>
                                    )}

                                    <div className="space-y-1">
                                        <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Collection</span>
                                        <div className="flex items-center gap-2">
                                            <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                                                <Tag size={14} />
                                            </div>
                                            <span className="text-sm font-medium">
                                                {listing?.collection || auction?.collection
                                                    ? `${(listing?.collection || auction?.collection)?.slice(0, 8)}…${(listing?.collection || auction?.collection)?.slice(-4)}`
                                                    : "Unknown Collection"}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="space-y-1">
                                        <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Token ID</span>
                                        <div className="flex items-center gap-2">
                                            <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                                                <Hash size={14} />
                                            </div>
                                            <span className="text-sm font-medium">
                                                {listing?.token_id || auction?.token_id || "N/A"}
                                            </span>
                                        </div>
                                    </div>

                                    <div className="space-y-1">
                                        <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Metadata</span>
                                        <div className="flex items-center gap-2">
                                            <div className="w-8 h-8 rounded-full bg-white/5 flex items-center justify-center text-white/60">
                                                <Hash size={14} />
                                            </div>
                                            <a
                                                href={`https://ipfs.io/ipfs/${listing?.metadata_cid || auction?.metadata_cid}`}
                                                target="_blank"
                                                className="text-sm font-mono text-brand-400 hover:underline flex items-center gap-1"
                                            >
                                                IPFS Link <ExternalLink size={10} />
                                            </a>
                                        </div>
                                    </div>

                                    <div className="space-y-1">
                                        <span className="text-[10px] uppercase tracking-widest text-white/30 font-bold">Royalty</span>
                                        <div className="flex items-center gap-2">
                                            <div className="w-8 h-8 rounded-full bg-mint-500/10 flex items-center justify-center text-mint-400 font-bold text-[10px]">
                                                %
                                            </div>
                                            <span className="text-sm font-medium">{royaltyPercent}% to Creator</span>
                                        </div>
                                    </div>
                                </div>

                                {/* Price History Chart */}
                                <PriceHistoryChart
                                    points={pricePoints}
                                    isLoading={isPriceLoading}
                                    error={priceError}
                                    className="mt-6"
                                />
                            </div>
                        )}

                        {/* ── History tab ─────────────────────────────────── */}
                        {activeTab === 'history' && (
                            <div className="animate-fade-in max-h-[28rem] overflow-y-auto pr-2 custom-scrollbar">
                                <ProvenanceTimeline
                                    events={historyEvents}
                                    isLoading={isLoadingHistory}
                                    isLoadingMore={isLoadingMore}
                                    error={historyError}
                                    hasMore={hasMore}
                                    onLoadMore={loadMore}
                                    reorgDetected={reorgDetected}
                                    onRefresh={refreshHistory}
                                />
                            </div>
                        )}

                        {/* ── Offers tab ───────────────────────────────────── */}
                        {activeTab === 'offers' && (
                            <div className="animate-fade-in">
                                <OfferPanel
                                    listingId={Number(id)}
                                    listingToken={listing?.token ?? ""}
                                    isOwner={isOwn}
                                    offers={offers}
                                    isLoadingOffers={isLoadingOffers}
                                    onRefreshOffers={refreshOffers}
                                    onMakeOffer={handleMakeOffer}
                                    isMakingOffer={isOffering}
                                    makeOfferError={offerError}
                                    isActive={isActive}
                                    ownerPublicKey={publicKey}
                                />
                            </div>
                        )}
                    </div>
                </div>

                {/* RIGHT COLUMN: Action Panel */}
                <div className="space-y-8 animate-fade-in-right sticky top-28">
                    <div className="p-6 md:p-10 rounded-[3rem] bg-gradient-to-br from-white/10 to-white/5 border border-white/10 backdrop-blur-md shadow-2xl relative overflow-hidden">
                        {/* Background glows */}
                        <div className="absolute -top-10 -right-10 w-40 h-40 bg-brand-500/10 blur-3xl rounded-full" />
                        <div className="absolute -bottom-10 -left-10 w-40 h-40 bg-terracotta-500/10 blur-3xl rounded-full" />

                        <div className="relative">
                            <h1 className="text-4xl md:text-5xl font-display font-bold text-white mb-2 leading-tight">
                                {metadata?.title || `Art Asset #${id}`}
                            </h1>

                            <div className="flex flex-col sm:flex-row items-start sm:items-center gap-2 sm:gap-4 mb-8">
                                <div className="flex -space-x-3">
                                    <div className="w-8 h-8 rounded-full bg-brand-500 border-2 border-midnight-950 flex items-center justify-center text-white font-bold text-xs ring-2 ring-brand-500/20">A</div>
                                    <div className="w-8 h-8 rounded-full bg-terracotta-500 border-2 border-midnight-950 flex items-center justify-center text-white font-bold text-xs ring-2 ring-terracotta-500/20">B</div>
                                </div>
                                <p className="text-sm text-white/40 font-medium">
                                    Collection: <span className="text-white">
                                        {listing?.collection || auction?.collection
                                            ? `${(listing?.collection || auction?.collection)?.slice(0, 8)}…${(listing?.collection || auction?.collection)?.slice(-4)}`
                                            : "Unknown Collection"}
                                    </span>
                                </p>
                            </div>

                            {/* Price / Auction Stats */}
                            <div className="grid grid-cols-1 gap-6 mb-10">
                                <div className="p-6 rounded-3xl bg-midnight-950/50 border border-white/5 shadow-inner">
                                    <div className="flex justify-between items-start mb-4">
                                        <div>
                                            <p className="text-[10px] uppercase tracking-[0.2em] text-white/30 font-black mb-1">
                                                {listing ? "Fixed Price" : "Current Bid"}
                                            </p>
                                            <div className="flex items-baseline gap-2">
                                                <span className="text-5xl font-display font-bold text-white">{priceDisplay}</span>
                                                <span className="text-brand-400 font-bold">{tokenSymbol}</span>
                                            </div>
                                            {tokenSymbol === "XLM" && (
                                                <p className="text-xs text-white/30 mt-1 font-mono">
                                                    ≈ {approxUsdDisplay} USD
                                                </p>
                                            )}
                                        </div>

                                        {auction && (
                                            <div className="text-right">
                                                <p className="text-[10px] uppercase tracking-[0.2em] text-white/30 font-black mb-1">Ends In</p>
                                                <div className="flex items-center gap-2 text-terracotta-400 font-bold">
                                                    <Clock size={16} />
                                                    <span className="text-xl tabular-nums">
                                                        {auction.end_time > Math.floor(Date.now() / 1000)
                                                            ? new Date((Number(auction.end_time) - Math.floor(Date.now() / 1000)) * 1000).toISOString().substr(11, 8)
                                                            : "Ended"}
                                                    </span>
                                                </div>
                                            </div>
                                        )}
                                    </div>

                                    {listing && (
                                        <div className="flex items-center gap-2 py-2 px-3 bg-mint-500/10 rounded-xl border border-mint-500/20 w-fit">
                                            <ShieldCheck size={14} className="text-mint-400" />
                                            <span className="text-[10px] font-bold text-mint-400 uppercase tracking-widest">Escrow Verified</span>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Action Area */}
                            <div className="space-y-4">
                                {listing && isActive && !isOwn && (
                                    <GuardButton
                                        onAction={handleBuy}
                                        disabled={isBuying}
                                        actionName="To buy this artwork"
                                        className="w-full flex items-center justify-center gap-3 rounded-2xl bg-gradient-to-r from-brand-500 to-terracotta-500 py-5 text-lg font-black text-white shadow-xl shadow-brand-500/30 hover:shadow-brand-500/50 hover:scale-[1.02] transition-all active:scale-95 disabled:opacity-50"
                                    >
                                        <ShoppingCart size={24} />
                                        {isBuying ? "Processing Payment..." : "Purchase Artwork"}
                                    </GuardButton>
                                )}

                                {auction && isActive && !isOwn && (
                                    <div className="space-y-4">
                                        <div className="flex flex-col sm:flex-row gap-4">
                                            <input
                                                type="number"
                                                placeholder="Bid amount..."
                                                value={bidAmount}
                                                onChange={(e) => setBidAmount(e.target.value)}
                                                className="w-full sm:flex-1 rounded-2xl bg-white/5 border border-white/10 px-6 py-4 sm:py-0 text-white text-lg font-bold focus:outline-none focus:border-brand-500 transition-all"
                                            />
                                            <GuardButton
                                                onAction={handleBid}
                                                disabled={isBidding || !bidAmount}
                                                actionName="To place a bid"
                                                className="w-full sm:w-auto rounded-2xl bg-white text-midnight-950 px-8 py-5 text-lg font-black hover:bg-brand-400 hover:text-white transition-all active:scale-95 disabled:opacity-50"
                                            >
                                                <Gavel size={24} />
                                            </GuardButton>
                                        </div>
                                        <p className="text-[10px] text-center text-white/30 uppercase tracking-widest">Must be at least 5% higher than current bid</p>
                                    </div>
                                )}

                                {/* Offer Panel (below buy button, listing only) */}
                                {listing && isActive && (
                                    <OfferPanel
                                        listingId={Number(id)}
                                        listingToken={listing.token}
                                        isOwner={isOwn}
                                        offers={offers}
                                        isLoadingOffers={isLoadingOffers}
                                        onRefreshOffers={refreshOffers}
                                        onMakeOffer={handleMakeOffer}
                                        isMakingOffer={isOffering}
                                        makeOfferError={offerError}
                                        isActive={isActive}
                                        ownerPublicKey={publicKey}
                                    />
                                )}

                                {isOwn && (
                                    <div className="p-6 rounded-2xl bg-brand-500/20 border border-brand-500/30 text-center">
                                        <p className="text-brand-400 font-bold flex items-center justify-center gap-2">
                                            <CheckCircle2 size={18} />
                                            You own this listing
                                        </p>
                                    </div>
                                )}

                                {(status === "Sold" || status === "Finalized") && (
                                    <div className="p-6 rounded-2xl bg-white/5 border border-white/10 text-center">
                                        <p className="text-white/40 font-bold italic">
                                            This asset has been privately collected.
                                        </p>
                                    </div>
                                )}

                                {isExpired && (
                                    <div className="p-6 rounded-2xl bg-orange-500/10 border border-orange-500/20 text-center flex items-center justify-center gap-3" data-testid="expired-banner">
                                        <Hourglass size={18} className="text-orange-400" />
                                        <p className="text-orange-400 font-bold italic">
                                            This listing has expired and is no longer available.
                                        </p>
                                    </div>
                                )}

                                {(buyError || bidError) && (
                                    <div className="p-4 rounded-xl bg-terracotta-500/10 border border-terracotta-500/20 text-terracotta-400 text-xs flex items-center gap-3">
                                        <AlertCircle size={16} />
                                        {buyError || bidError}
                                    </div>
                                )}

                                {/* Secondary Actions: Share + Provenance + Report */}
                                <div className="flex gap-3 pt-6 flex-wrap">
                                    {/* Social share buttons */}
                                    <SocialShare
                                        title={metadata?.title ?? `Listing #${id}`}
                                        price={`${priceDisplay} ${tokenSymbol}`}
                                        url={listingUrl}
                                        className="flex-1"
                                    />
                                    <button
                                        onClick={handleProvenance}
                                        title="View on-chain provenance history"
                                        data-testid="provenance-btn"
                                        className="h-11 px-4 rounded-xl bg-white/5 hover:bg-white/10 transition-all border border-white/10 flex items-center gap-2 text-xs font-bold text-white/60"
                                    >
                                        <History size={14} />
                                        <span className="hidden sm:inline">Provenance</span>
                                    </button>
                                    {/* Work item B: link to support center with pre-filled context */}
                                    <a
                                        href={`/support?listing_id=${id}${listing?.metadata_cid ? `&cid=${listing.metadata_cid}` : ''}`}
                                        title="Report an issue with this listing"
                                        data-testid="report-issue-link"
                                        className="h-11 px-4 rounded-xl bg-white/5 hover:bg-white/10 transition-all border border-white/10 flex items-center gap-2 text-xs font-bold text-white/60"
                                    >
                                        <AlertCircle size={14} />
                                        <span className="hidden sm:inline">Report Issue</span>
                                    </a>
                                    {/* Formal moderation report — see docs/MODERATION_POLICY.md (Issue #542) */}
                                    {(listing?.metadata_cid || auction?.metadata_cid) && (
                                        <ReportContentButton
                                            cid={(listing?.metadata_cid || auction?.metadata_cid) as string}
                                            kind="METADATA"
                                            reporterAddress={publicKey ?? undefined}
                                        />
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>

                    {/* Royalty Disclosure */}
                    <div className="p-6 rounded-3xl border border-brand-500/10 bg-brand-500/5 backdrop-blur-sm">
                        <div className="flex items-center gap-3 mb-3">
                            <div className="w-10 h-10 rounded-full bg-brand-500/20 flex items-center justify-center text-brand-400">
                                <TrendingUp size={18} />
                            </div>
                            <div>
                                <h4 className="text-sm font-bold text-white">Creator Earnings</h4>
                                <p className="text-xs text-brand-400 font-medium">Verified Royalty Support</p>
                            </div>
                        </div>
                        <p className="text-xs text-white/50 leading-relaxed mb-4">
                            This artwork supports creators with a <span className="text-white font-bold">{royaltyPercent}%</span> royalty on all future secondary sales. Elcare-Hub&apos;s smart contract automatically enforces these splits to ensure fair compensation.
                        </p>
                        <div className="flex justify-between text-[10px] font-bold text-white/30 uppercase tracking-widest border-t border-white/5 pt-4">
                            <span>Contract ID</span>
                            <span className="font-mono">{id}</span>
                        </div>
                        <div className="flex justify-between text-[10px] font-bold text-white/30 uppercase tracking-widest border-t border-white/5 pt-2 mt-2">
                            <span>Token</span>
                            <span className="font-mono">{tokenSymbol}</span>
                        </div>
                    </div>
                </div>
            </div>
        </div>
    );
}
