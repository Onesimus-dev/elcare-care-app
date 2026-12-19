// ─────────────────────────────────────────────────────────────
// app/dashboard/page.tsx — Artist Dashboard
// ─────────────────────────────────────────────────────────────

"use client";

import { useState, useEffect } from "react";
import { useWalletContext } from "@/context/WalletContext";
import { useArtistListings, useCancelListing, useCancelListings } from "@/hooks/useMarketplace";
import { ListingForm } from "@/components/ListingForm";
import { ListingWizard } from "@/components/ListingWizard";
import { AuctionForm } from "@/components/AuctionForm";
import { Listing } from "@/lib/contract";
import { fetchArtistMetrics, ArtistMetrics, MetricsRange, fetchRoyaltyBreakdown, RoyaltyPaymentRow } from "@/lib/indexer";
import { Plus, Package, XCircle, Wallet, Edit2, Activity, TrendingUp, Gavel, BarChart2, Coins, ChevronLeft, ChevronRight, ExternalLink } from "lucide-react";
import Link from "next/link";
import { config } from "@/lib/config";
import { WalletGuard } from "@/components/WalletGuard";
import { AdminConfirmationModal } from "@/components/AdminConfirmationModal";
import { SUPPORTED_TOKENS } from "@/config/tokens";
import { baseUnitsStringToBigInt, formatAmount, formatTokenAmount } from "@/lib/amount";
import { clsx } from "clsx";

type Tab = "listings" | "list" | "edit" | "auction" | "metrics" | "royalties";

const STATUS_COLOR: Record<string, string> = {
  Active: "text-green-600 bg-green-50",
  Sold: "text-gray-500 bg-gray-100",
  Cancelled: "text-red-500 bg-red-50",
};

// ── Inline bar chart (no extra deps) ─────────────────────────────────────────

function MiniBarChart({ data, label }: { data: { date: string; count: number }[]; label: string }) {
  if (data.length === 0) {
    return (
      <div className="flex items-center justify-center h-24 text-white/30 text-xs">
        No {label} data yet
      </div>
    );
  }
  const max = Math.max(...data.map((d) => d.count), 1);
  return (
    <div className="w-full">
      <p className="text-[10px] uppercase tracking-widest font-bold text-white/40 mb-3">{label}</p>
      <div className="flex items-end gap-1 h-20">
        {data.map((d) => (
          <div key={d.date} className="flex-1 flex flex-col items-center gap-1 group" title={`${d.date}: ${d.count}`}>
            <div
              className="w-full rounded-t bg-brand-500/60 group-hover:bg-brand-400 transition-all"
              style={{ height: `${Math.max((d.count / max) * 100, 8)}%` }}
            />
          </div>
        ))}
      </div>
      <div className="flex justify-between mt-1">
        <span className="text-[9px] text-white/20">{data[0]?.date}</span>
        <span className="text-[9px] text-white/20">{data[data.length - 1]?.date}</span>
      </div>
    </div>
  );
}

// ── RoyaltyHistory (Issue #201) ───────────────────────────────────────────────

const ROYALTY_PAGE_SIZE = 20;

function RoyaltyHistory({ publicKey }: { publicKey: string }) {
  const [payments, setPayments] = useState<RoyaltyPaymentRow[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!publicKey) return;
    setLoading(true);
    fetchRoyaltyBreakdown(publicKey, { limit: ROYALTY_PAGE_SIZE, offset: page * ROYALTY_PAGE_SIZE })
      .then((res) => {
        setPayments(res.payments);
        setTotal(res.total);
      })
      .finally(() => setLoading(false));
  }, [publicKey, page]);

  const pageCount = Math.max(Math.ceil(total / ROYALTY_PAGE_SIZE), 1);
  const explorerNetwork = config.network === "mainnet" ? "mainnet" : "testnet";

  const saleHref = (p: RoyaltyPaymentRow) =>
    p.auctionId !== null && p.auctionId !== undefined
      ? `/auctions/${p.auctionId}`
      : `/listings/${p.listingId}`;

  const saleLabel = (p: RoyaltyPaymentRow) =>
    p.auctionId !== null && p.auctionId !== undefined
      ? `Auction #${p.auctionId}`
      : `Listing #${p.listingId}`;

  if (loading) {
    return (
      <div className="space-y-4">
        {[1, 2, 3].map((i) => (
          <div key={i} className="h-16 animate-pulse rounded-[2rem] bg-white/[0.03] border border-white/5" />
        ))}
      </div>
    );
  }

  if (payments.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center rounded-[3.5rem] bg-midnight-900/50 border-2 border-dashed border-white/5 py-24 px-10 text-center">
        <div className="mb-8 flex h-24 w-24 items-center justify-center rounded-[2rem] bg-midnight-950 text-white/10 shadow-inner">
          <Coins size={40} />
        </div>
        <h3 className="font-display text-2xl font-bold text-white tracking-tight">No royalty payouts yet.</h3>
        <p className="mt-3 max-w-sm text-sm text-brand-300/40 leading-relaxed font-medium">
          When artworks that name you as a royalty recipient sell, each payout will appear here.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="overflow-x-auto rounded-[2rem] bg-white/[0.03] border border-white/5 shadow-2xl">
        <table className="w-full min-w-[640px] text-left">
          <thead>
            <tr className="border-b border-white/5">
              {["Sale Date", "Artwork", "Sale Price", "Your Share", "Transaction"].map((h) => (
                <th key={h} className="px-6 py-4 text-[10px] uppercase tracking-[0.2em] font-bold text-white/40">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {payments.map((p) => (
              <tr key={p.id} className="border-b border-white/5 last:border-b-0 hover:bg-white/[0.04] transition-colors">
                <td className="px-6 py-4 text-sm text-white/70 whitespace-nowrap">
                  {p.createdAt ? new Date(p.createdAt).toLocaleDateString() : "—"}
                </td>
                <td className="px-6 py-4">
                  <Link
                    href={saleHref(p)}
                    className="text-sm font-bold text-brand-400 hover:text-brand-300 transition-colors"
                  >
                    {saleLabel(p)}
                  </Link>
                </td>
                <td className="px-6 py-4 text-sm font-mono text-white/70 whitespace-nowrap">
                  {/* Issue #521: p.salePrice is a raw base-unit (stroops) string
                      from the indexer — parse it as a bigint directly rather
                      than routing it through parseFloat/Math.round, which
                      loses precision for large sums. */}
                  {formatAmount(baseUnitsStringToBigInt(p.salePrice), { symbol: "XLM", decimals: 7 }, { showSymbol: false })}
                </td>
                <td className="px-6 py-4 text-sm font-mono font-bold text-mint-400 whitespace-nowrap">
                  {formatAmount(baseUnitsStringToBigInt(p.amount), { symbol: "XLM", decimals: 7 }, { showSymbol: false })}
                </td>
                <td className="px-6 py-4 whitespace-nowrap">
                  <a
                    href={`https://stellar.expert/explorer/${explorerNetwork}/ledger/${p.ledgerSequence}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-mono text-white/40 hover:text-white transition-colors"
                  >
                    Ledger #{p.ledgerSequence}
                    <ExternalLink size={12} />
                  </a>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {pageCount > 1 && (
        <div className="flex items-center justify-between">
          <p className="text-xs text-white/40">
            Page {page + 1} of {pageCount} · {total} payout{total === 1 ? "" : "s"}
          </p>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((p) => Math.max(p - 1, 0))}
              disabled={page === 0}
              aria-label="Previous page"
              className="flex items-center gap-1 rounded-xl bg-white/5 px-4 py-2 text-sm font-bold text-white border border-white/10 hover:border-white/20 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
            >
              <ChevronLeft size={16} />
              Prev
            </button>
            <button
              onClick={() => setPage((p) => Math.min(p + 1, pageCount - 1))}
              disabled={page >= pageCount - 1}
              aria-label="Next page"
              className="flex items-center gap-1 rounded-xl bg-white/5 px-4 py-2 text-sm font-bold text-white border border-white/10 hover:border-white/20 transition-all disabled:opacity-30 disabled:cursor-not-allowed"
            >
              Next
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

// ── MetricsDashboard ──────────────────────────────────────────────────────────

function MetricsDashboard({ publicKey }: { publicKey: string }) {
  const [range, setRange] = useState<MetricsRange>("week");
  const [metrics, setMetrics] = useState<ArtistMetrics | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!publicKey) return;
    setLoading(true);
    fetchArtistMetrics(publicKey, range)
      .then(setMetrics)
      .finally(() => setLoading(false));
  }, [publicKey, range]);

  const ranges: MetricsRange[] = ["day", "week", "month", "all"];

  return (
    <div className="space-y-8">
      {/* Range selector */}
      <div className="flex items-center gap-2">
        {ranges.map((r) => (
          <button
            key={r}
            onClick={() => setRange(r)}
            className={clsx(
              "px-4 py-1.5 rounded-full text-[11px] font-bold uppercase tracking-widest border transition-all",
              range === r
                ? "bg-brand-500/20 text-brand-400 border-brand-500/40"
                : "bg-white/5 text-white/40 border-white/10 hover:text-white hover:border-white/20"
            )}
          >
            {r}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {[1, 2, 3, 4].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded-[2rem] bg-white/[0.03] border border-white/5" />
          ))}
        </div>
      ) : metrics ? (
        <>
          {/* KPI cards */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            {[
              { label: "Listings", value: metrics.totalListings, color: "brand" },
              { label: "Sales", value: metrics.totalSales, color: "mint" },
              { label: "Unique Buyers", value: metrics.uniqueBuyers, color: "terracotta" },
              {
                label: "Conversion",
                value: `${(metrics.conversionRate * 100).toFixed(1)}%`,
                color: "brand",
              },
            ].map(({ label, value, color }) => (
              <div
                key={label}
                className="rounded-[2rem] bg-white/[0.03] border border-white/5 p-5 space-y-2"
              >
                <p className="text-[10px] uppercase tracking-widest font-bold text-white/40">{label}</p>
                <p
                  className={clsx(
                    "text-3xl font-display font-bold",
                    color === "brand" ? "text-brand-400" :
                      color === "mint" ? "text-mint-400" : "text-terracotta-400"
                  )}
                >
                  {value}
                </p>
              </div>
            ))}
          </div>

          {/* Volume */}
          <div className="rounded-[2rem] bg-white/[0.03] border border-white/5 p-6 space-y-2">
            <p className="text-[10px] uppercase tracking-widest font-bold text-white/40">Total Volume</p>
            <p className="text-4xl font-display font-bold text-white">
              {/* Issue #282: metrics.totalVolume is the RAW on-chain base-unit
                  (stroops) sum as a string — routing it through
                  parseFloat/Math.round first (as this used to) both loses
                  precision for large sums and double-applies the stroops→XLM
                  scaling, since stroopsToXlm already divides by 10^7. Parse
                  the integer part directly as a BigInt instead (now shared
                  via lib/amount.ts's baseUnitsStringToBigInt, Issue #521). */}
              {formatAmount(baseUnitsStringToBigInt(metrics.totalVolume), { symbol: "XLM", decimals: 7 }, { showSymbol: false })}
              <span className="ml-2 text-sm font-normal text-brand-400">XLM</span>
            </p>
          </div>

          {/* Sales timeline chart */}
          <div className="rounded-[2rem] bg-white/[0.03] border border-white/5 p-6">
            <MiniBarChart data={metrics.salesTimeline} label="Sales over time" />
          </div>
        </>
      ) : (
        <div className="flex items-center justify-center h-40 text-white/30 text-sm">
          No metrics available
        </div>
      )}
    </div>
  );
}

// ── BidRefundBanner ───────────────────────────────────────────────────────────
//
// Shown on the dashboard when the indexer records an AUCTION_BID_REFUNDED
// event for the connected wallet — notifying bidders their funds were returned
// because the artist was suspended (Issue #214).

function useBidRefundNotifications(publicKey: string | null) {
  const [refunds, setRefunds] = useState<ActivityEvent[]>([]);

  useEffect(() => {
    if (!publicKey) return;
    getWalletActivity(publicKey)
      .then((events) => {
        const refundEvents = events.filter(
          (e) => (e as any).type === "AUCTION_BID_REFUNDED" ||
                  (e.type === "SALE" && (e as any).reason === "admin_revoke")
        );
        setRefunds(refundEvents);
      })
      .catch(() => {});
  }, [publicKey]);

  return refunds;
}

function BidRefundBanner({ refunds, onDismiss }: { refunds: ActivityEvent[]; onDismiss: () => void }) {
  if (refunds.length === 0) return null;
  return (
    <div
      className="mb-8 flex items-start gap-4 rounded-[2rem] border border-amber-500/20 bg-amber-500/10 p-5"
      role="alert"
      data-testid="bid-refund-banner"
    >
      <div className="shrink-0 mt-0.5 w-9 h-9 rounded-full bg-amber-500/20 flex items-center justify-center">
        <AlertTriangle size={18} className="text-amber-400" />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-bold text-amber-300">Auction bid{refunds.length > 1 ? "s" : ""} refunded</p>
        <p className="mt-1 text-xs text-amber-400/80 leading-relaxed">
          {refunds.length === 1
            ? "One of your bids was refunded because the auction was cancelled — the artist's account was suspended by the platform. Your funds have been returned to your wallet."
            : `${refunds.length} of your bids were refunded because their auctions were cancelled due to artist suspension. Your funds have been returned to your wallet.`}
        </p>
      </div>
      <button
        onClick={onDismiss}
        className="shrink-0 text-amber-400/60 hover:text-amber-300 transition-colors text-lg leading-none"
        aria-label="Dismiss refund notification"
      >
        ×
      </button>
    </div>
  );
}

export default function DashboardPage() {
  const { publicKey } = useWalletContext();
  const { listings, isLoading, refresh } = useArtistListings(publicKey);
  const { cancel, isCancelling } = useCancelListing(publicKey);
  const { cancelMany, isCancelling: isBatchCancelling } = useCancelListings(publicKey);
  const [tab, setTab] = useState<Tab>("listings");
  const [editingListing, setEditingListing] = useState<Listing | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const [cancelTarget, setCancelTarget] = useState<
    | { mode: "single"; listing: Listing }
    | { mode: "batch"; ids: number[] }
    | null
  >(null);
  const [cancelWalletNote, setCancelWalletNote] = useState<string | null>(null);
  const bidRefunds = useBidRefundNotifications(publicKey);
  const [refundsDismissed, setRefundsDismissed] = useState(false);
  const activeCnt = listings.filter((l: Listing) => l.status === "Active").length;
  const soldCnt = listings.filter((l: Listing) => l.status === "Sold").length;
  const activeListings = listings.filter((l: Listing) => l.status === "Active");

  const getTokenSymbol = (address: string) => {
    return SUPPORTED_TOKENS.find(t => t.address === address)?.symbol || "Tokens";
  };

  const toggleSelection = (listingId: number) => {
    setSelectedIds((current) =>
      current.includes(listingId)
        ? current.filter((id) => id !== listingId)
        : [...current, listingId]
    );
  };

  const requestBatchCancel = () => {
    if (selectedIds.length === 0) return;
    setCancelWalletNote(null);
    setCancelTarget({ mode: "batch", ids: [...selectedIds] });
  };

  const requestSingleCancel = (listing: Listing) => {
    setCancelWalletNote(null);
    setCancelTarget({ mode: "single", listing });
  };

  const confirmCancelListings = async () => {
    if (!cancelTarget) return;
    setCancelWalletNote(null);
    if (cancelTarget.mode === "single") {
      const ok = await cancel(cancelTarget.listing.listing_id);
      if (ok) {
        setCancelTarget(null);
        refresh();
      } else {
        setCancelWalletNote(
          "Wallet prompt was closed or the transaction did not confirm. Listing remains active on-chain."
        );
      }
    } else {
      const ok = await cancelMany(cancelTarget.ids);
      if (ok) {
        setCancelTarget(null);
        setSelectedIds([]);
        refresh();
      } else {
        setCancelWalletNote(
          "Wallet prompt was closed or the transaction did not confirm. Selected listings remain active until on-chain receipt."
        );
      }
    }
  };

  const selectAllActive = () => {
    setSelectedIds(activeListings.map((listing) => listing.listing_id));
  };

  const clearSelection = () => {
    setSelectedIds([]);
  };

  return (
    <div className="min-h-screen bg-midnight-950 pb-20 pt-24 selection:bg-brand-500 selection:text-white">
      <div className="fixed inset-0 pointer-events-none opacity-[0.03] z-0 overflow-hidden">
        <div className="absolute inset-0 tribal-pattern scale-150 rotate-12" />
      </div>

      <WalletGuard actionName="To access your artist dashboard">
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">

          {/* Bid refund notification banner (Issue #214) */}
          {!refundsDismissed && (
            <BidRefundBanner
              refunds={bidRefunds}
              onDismiss={() => setRefundsDismissed(true)}
            />
          )}

          <div className="relative mb-12 overflow-hidden rounded-[3rem] bg-midnight-900 border border-white/5 shadow-2xl p-8 sm:p-12">
            <div className="absolute -top-24 -right-24 h-64 w-64 rounded-full bg-brand-500/10 blur-[100px]" />
            <div className="absolute -bottom-24 -left-24 h-64 w-64 rounded-full bg-mint-500/10 blur-[100px]" />
            <div className="absolute top-0 right-0 left-0 tribal-strip h-1.5 opacity-40" />

            <div className="relative flex flex-col items-center justify-between gap-10 md:flex-row md:items-start">
              <div className="flex flex-col items-center gap-8 md:flex-row md:items-start text-center md:text-left">
                <div className="relative group">
                  <div className="absolute -inset-1.5 rounded-[2.5rem] bg-gradient-to-tr from-brand-500 via-terracotta-400 to-mint-500 opacity-80 blur transition duration-700 group-hover:opacity-100 group-hover:duration-200" />
                  <div className="relative flex h-28 w-28 items-center justify-center rounded-[2.2rem] bg-midnight-950 border border-white/10 shadow-2xl overflow-hidden group-hover:scale-[1.02] transition-transform duration-500">
                    <Wallet size={56} className="text-brand-400/80 group-hover:text-brand-400 transition-colors" />
                  </div>
                </div>

                <div className="flex flex-col gap-4">
                  <div className="space-y-1">
                    <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-white">
                      Artist <span className="text-brand-400">Dashboard</span>
                    </h1>
                    <p className="text-brand-300/60 font-medium text-sm tracking-widest uppercase">Manage your art collection</p>
                  </div>

                  <div className="flex flex-col gap-3 font-mono">
                    <p className="text-[11px] sm:text-xs text-mint-400/90 break-all bg-white/5 px-4 py-2.5 rounded-2xl border border-white/10 backdrop-blur-md shadow-inner inline-flex">
                      {publicKey}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div className="mb-12 grid gap-6 sm:grid-cols-3">
            {[
              { label: "Total Artworks", value: listings.length, icon: Package, color: "brand" },
              { label: "Available Now", value: activeCnt, icon: Activity, color: "mint" },
              { label: "Successful Sales", value: soldCnt, icon: TrendingUp, color: "terracotta" },
            ].map(({ label, value, icon: Icon, color }) => (
              <div
                key={label}
                className={clsx(
                  "group relative rounded-[2.5rem] bg-white/5 border border-white/10 p-6 backdrop-blur-md transition-all duration-500 hover:border-white/20 overflow-hidden shadow-2xl",
                  color === "brand" && "hover:border-brand-500/30 hover:bg-white/[0.07]",
                  color === "mint" && "hover:border-mint-500/30 hover:bg-white/[0.07]",
                  color === "terracotta" && "hover:border-terracotta-500/30 hover:bg-white/[0.07]"
                )}
              >
                <div className={clsx(
                  "absolute top-0 right-0 w-32 h-32 rounded-full blur-3xl transition-colors",
                  color === "brand" && "bg-brand-500/5 group-hover:bg-brand-500/10",
                  color === "mint" && "bg-mint-500/5 group-hover:bg-mint-500/10",
                  color === "terracotta" && "bg-terracotta-500/5 group-hover:bg-terracotta-500/10"
                )} />
                <div className="flex items-center justify-between relative z-10">
                  <p className="text-[10px] uppercase tracking-[0.3em] font-bold text-white/40">{label}</p>
                  <div className={clsx(
                    "rounded-full p-2 border",
                    color === "brand" ? "border-brand-500/20 bg-brand-500/10" :
                      color === "mint" ? "border-mint-500/20 bg-mint-500/10" :
                        "border-terracotta-500/20 bg-terracotta-500/10"
                  )}>
                    <Icon size={16} className={clsx(
                      color === "brand" ? "text-brand-400" :
                        color === "mint" ? "text-mint-400" :
                          "text-terracotta-400"
                    )} />
                  </div>
                </div>
                <p className="mt-4 text-4xl font-display font-bold tracking-tight text-white relative z-10">{value}</p>
              </div>
            ))}
          </div>

          <div className="mb-10 flex flex-wrap gap-2 border-b border-white/5 pb-px overflow-x-auto no-scrollbar scroll-smooth">
            <button
              onClick={() => setTab("listings")}
              className={clsx(
                "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                tab === "listings" ? "text-brand-400" : "text-white/40 hover:text-white"
              )}
            >
              <Package size={18} className={clsx("transition-all duration-500 group-hover:scale-125", tab === "listings" && "text-brand-400 drop-shadow-[0_0_8px_rgba(226,125,96,0.5)]")} />
              Gallery
              {tab === "listings" && (
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-brand-500 shadow-[0_-5px_15px_rgba(226,125,96,0.6)] animate-slide-in-right" />
              )}
            </button>
            <button
              onClick={() => setTab("metrics")}
              className={clsx(
                "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                tab === "metrics" ? "text-mint-400" : "text-white/40 hover:text-white"
              )}
            >
              <BarChart2 size={18} className={clsx("transition-all duration-500 group-hover:scale-125", tab === "metrics" && "text-mint-400 drop-shadow-[0_0_8px_rgba(38,167,110,0.5)]")} />
              Metrics
              {tab === "metrics" && (
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-mint-500 shadow-[0_-5px_15px_rgba(38,167,110,0.6)] animate-slide-in-right" />
              )}
            </button>
            <button
              onClick={() => setTab("royalties")}
              className={clsx(
                "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                tab === "royalties" ? "text-terracotta-400" : "text-white/40 hover:text-white"
              )}
            >
              <Coins size={18} className={clsx("transition-all duration-500 group-hover:scale-125", tab === "royalties" && "text-terracotta-400 drop-shadow-[0_0_8px_rgba(235,79,27,0.5)]")} />
              Royalty History
              {tab === "royalties" && (
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-terracotta-500 shadow-[0_-5px_15px_rgba(235,79,27,0.6)] animate-slide-in-right" />
              )}
            </button>
            <button
              onClick={() => setTab("list")}
              className={clsx(
                "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                tab === "list" ? "text-mint-400" : "text-white/40 hover:text-white"
              )}
            >
              <Plus size={18} className={clsx("transition-all duration-500 group-hover:scale-125", tab === "list" && "text-mint-400 drop-shadow-[0_0_8px_rgba(38,167,110,0.5)]")} />
              New Listing
              {tab === "list" && (
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-mint-500 shadow-[0_-5px_15px_rgba(38,167,110,0.6)] animate-slide-in-right" />
              )}
            </button>
            <button
              onClick={() => setTab("auction")}
              className={clsx(
                "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                tab === "auction" ? "text-brand-400" : "text-white/40 hover:text-white"
              )}
            >
              <Gavel size={18} className={clsx("transition-all duration-500 group-hover:scale-125", tab === "auction" && "text-brand-400 drop-shadow-[0_0_8px_rgba(226,125,96,0.5)]")} />
              New Auction
              {tab === "auction" && (
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-brand-500 shadow-[0_-5px_15px_rgba(226,125,96,0.6)] animate-slide-in-right" />
              )}
            </button>
            {tab === "edit" && (
              <button
                className="group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap text-terracotta-400"
              >
                <Edit2 size={18} className="text-terracotta-400 drop-shadow-[0_0_8px_rgba(235,79,27,0.5)]" />
                Edit Listing #{editingListing?.listing_id}
                <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-terracotta-500 shadow-[0_-5px_15px_rgba(235,79,27,0.6)] animate-slide-in-right" />
              </button>
            )}
          </div>

          <div className="animate-fade-in duration-700">
            {tab === "metrics" ? (
              <MetricsDashboard publicKey={publicKey ?? ""} />
            ) : tab === "royalties" ? (
              <RoyaltyHistory publicKey={publicKey ?? ""} />
            ) : tab === "list" ? (
              <div className="w-full">
                <ListingWizard
                  onSuccess={() => {
                    refresh();
                    setTab("listings");
                  }}
                  onCancel={() => setTab("listings")}
                />
              </div>
            ) : tab === "auction" ? (
              <div className="w-full">
                <AuctionForm
                  onSuccess={() => setTab("listings")}
                  onCancel={() => setTab("listings")}
                />
              </div>
            ) : tab === "edit" ? (
              <div className="w-full">
                {editingListing && (
                  <ListingForm
                    listing={editingListing}
                    onSuccess={() => {
                      refresh();
                      setTab("listings");
                      setEditingListing(null);
                    }}
                    onCancel={() => {
                      setTab("listings");
                      setEditingListing(null);
                    }}
                  />
                )}
              </div>
            ) : (
              <>
                {isLoading ? (
                  <div className="space-y-4">
                    {[1, 2, 3].map((i) => (
                      <div key={i} className="h-24 animate-pulse rounded-[2rem] bg-white/[0.03] border border-white/5" />
                    ))}
                  </div>
                ) : listings.length === 0 ? (
                  <div className="col-span-full flex flex-col items-center justify-center rounded-[3.5rem] bg-midnight-900/50 border-2 border-dashed border-white/5 py-32 px-10 text-center backdrop-blur-sm relative overflow-hidden group">
                    <div className="absolute inset-0 tribal-pattern opacity-[0.02] group-hover:opacity-[0.04] transition-opacity duration-500" />
                    <div className="relative mb-10 flex h-28 w-28 items-center justify-center rounded-[2.5rem] bg-midnight-950 text-white/10 shadow-inner group-hover:text-brand-500/30 transition-colors duration-500">
                      <Package size={48} />
                    </div>
                    <h3 className="font-display text-3xl font-bold text-white tracking-tight relative z-10">No listings yet.</h3>
                    <p className="mt-4 max-w-sm text-sm text-brand-300/40 leading-relaxed font-medium relative z-10">Start your journey by creating your first listing.</p>
                    <button
                      onClick={() => setTab("list")}
                      className="mt-8 rounded-2xl bg-brand-500 px-8 py-3.5 text-lg font-bold text-white hover:bg-brand-600 shadow-xl shadow-brand-500/20 transition-all hover:scale-[1.02] relative z-10"
                    >
                      Create your first listing
                    </button>
                  </div>
                ) : (
                  <div className="space-y-4">
                    {selectedIds.length > 0 && (
                      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[2rem] border border-white/10 bg-white/[0.04] px-4 py-3">
                        <p className="text-sm text-white/70">{selectedIds.length} selected</p>
                        <div className="flex flex-wrap gap-2">
                          <button
                            onClick={selectAllActive}
                            className="rounded-xl bg-white/5 px-3 py-2 text-sm font-semibold text-white/70 hover:bg-white/10"
                          >
                            Select all active
                          </button>
                          <button
                            onClick={clearSelection}
                            className="rounded-xl bg-white/5 px-3 py-2 text-sm font-semibold text-white/70 hover:bg-white/10"
                          >
                            Clear
                          </button>
                          <button
                            onClick={requestBatchCancel}
                            disabled={isBatchCancelling}
                            className="flex items-center gap-2 rounded-xl bg-terracotta-500/20 px-3 py-2 text-sm font-semibold text-terracotta-400 border border-terracotta-500/20 hover:bg-terracotta-500/30 disabled:opacity-50"
                          >
                            <XCircle size={16} />
                            Cancel selected
                          </button>
                        </div>
                      </div>
                    )}
                    <div className="grid gap-6">
                    {listings.map((l: Listing) => {
                      const isSelected = selectedIds.includes(l.listing_id);
                      const canSelect = l.status === "Active";
                      return (
                        <div key={l.listing_id} className="group relative flex flex-col sm:flex-row items-center justify-between gap-6 rounded-[2.5rem] bg-white/[0.03] hover:bg-white/[0.07] hover:border-white/10 transition-all duration-500 border border-white/5 p-6 shadow-2xl">
                        <div className="flex items-center gap-4 w-full sm:w-auto">
                          {canSelect ? (
                            <button
                              type="button"
                              onClick={() => toggleSelection(l.listing_id)}
                              className="rounded-lg border border-white/10 bg-white/5 p-2 text-white/60"
                              aria-label={`Toggle selection for listing ${l.listing_id}`}
                            >
                              {isSelected ? <CheckSquare2 size={18} className="text-brand-400" /> : <Square size={18} />}
                            </button>
                          ) : (
                            <div className="h-9 w-9" />
                          )}
                          <div className="h-16 w-16 rounded-[1.2rem] bg-brand-500/10 flex items-center justify-center text-brand-400 border border-brand-500/20 shadow-inner">
                            <span className="font-bold text-xl">#{l.listing_id}</span>
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <span className="text-[10px] font-mono text-white/40 tracking-wider">CID: {l.metadata_cid?.slice(0, 16) || "N/A"}…</span>
                            <div className="flex items-center gap-3">
                              <span className="font-display text-2xl font-bold text-white">
                                {formatTokenAmount(
                                  l.price,
                                  SUPPORTED_TOKENS.find((t) => t.address === l.token),
                                  { showSymbol: false }
                                )}
                              </span>
                              <span className="text-[10px] font-bold text-brand-400 uppercase tracking-widest">{getTokenSymbol(l.token)}</span>
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between w-full sm:w-auto gap-6 sm:gap-8 border-t sm:border-t-0 border-white/5 pt-4 sm:pt-0">
                          <div className="flex items-center gap-2">
                            <span className={clsx(
                              "px-4 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-[0.2em] border",
                              l.status === "Active" ? "bg-mint-500/10 text-mint-400 border-mint-500/20" :
                                l.status === "Sold" ? "bg-white/5 text-white/40 border-white/10" :
                                  "bg-terracotta-500/10 text-terracotta-400 border-terracotta-500/20"
                            )}>
                              {l.status}
                            </span>
                          </div>

                          <div className="flex items-center gap-3 w-full sm:w-auto sm:opacity-0 group-hover:opacity-100 transition-opacity justify-end">
                            {l.status === "Active" && (
                              <>
                                <button
                                  onClick={() => {
                                    setEditingListing(l);
                                    setTab("edit");
                                  }}
                                  className="flex flex-1 sm:flex-none justify-center items-center gap-2 rounded-xl bg-white/5 hover:bg-brand-500/20 px-4 py-2 text-sm font-bold text-white hover:text-brand-400 border border-white/10 hover:border-brand-500/30 transition-all shadow-sm"
                                >
                                  <Edit2 size={16} />
                                  Edit
                                </button>
                                <button
                                  onClick={() => requestSingleCancel(l)}
                                  disabled={isCancelling}
                                  className="flex flex-1 sm:flex-none justify-center items-center gap-2 rounded-xl bg-white/5 hover:bg-terracotta-500/20 px-4 py-2 text-sm font-bold text-terracotta-400 border border-white/10 hover:border-terracotta-500/30 transition-all shadow-sm disabled:opacity-50"
                                >
                                  <XCircle size={16} />
                                  Cancel
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                    })}
                  </div>
                </div>
                )}
              </>
            )}
          </div>
        </div>
        <AdminConfirmationModal
          isOpen={cancelTarget !== null}
          onClose={() => {
            setCancelTarget(null);
            setCancelWalletNote(null);
          }}
          onConfirm={confirmCancelListings}
          title={
            cancelTarget?.mode === "batch"
              ? `Cancel ${cancelTarget.ids.length} Selected Listings`
              : "Cancel Listing"
          }
          affectedResource={
            cancelTarget?.mode === "single"
              ? `Listing #${cancelTarget.listing.listing_id} (${formatTokenAmount(
                  cancelTarget.listing.price,
                  SUPPORTED_TOKENS.find((t) => t.address === cancelTarget.listing.token),
                  { fallbackSymbol: getTokenSymbol(cancelTarget.listing.token) }
                )})`
              : cancelTarget?.mode === "batch"
              ? `${cancelTarget.ids.length} active listings (${cancelTarget.ids.map((id) => `#${id}`).join(", ")})`
              : undefined
          }
          actionDescription={
            cancelTarget?.mode === "single"
              ? `Submit a cancellation transaction for Listing #${cancelTarget.listing.listing_id}.`
              : cancelTarget?.mode === "batch"
              ? `Submit a batch cancellation transaction for ${cancelTarget.ids.length} active listings.`
              : ""
          }
          consequences={[
            "Once confirmed on the Stellar ledger, the listing is permanently cancelled and removed from the marketplace.",
            "Cancellation cannot be undone—you must create a new listing to offer this artwork for sale again.",
            "If you close or reject the wallet prompt, nothing changes on-chain and this dialog stays open.",
          ]}
          confirmText={
            cancelTarget?.mode === "batch" ? "Cancel Listings" : "Cancel Listing"
          }
          cancelText={
            cancelTarget?.mode === "batch" ? "Keep Listings" : "Keep Listing"
          }
          confirmVariant="danger"
          isProcessing={isCancelling || isBatchCancelling}
          walletStatusNote={cancelWalletNote}
        />
      </WalletGuard>
    </div>
  );
}

