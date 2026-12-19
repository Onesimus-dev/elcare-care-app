// ─────────────────────────────────────────────────────────────
// app/offers/page.tsx — Offerer Dashboard
// ─────────────────────────────────────────────────────────────

"use client";

import { useState, useEffect } from "react";
import Link from "next/link";
import { useWalletContext } from "@/context/WalletContext";
import { useOffersWithReconciliation, useWithdrawOffer, useReclaimOffer } from "@/hooks/useOffers";
import { Offer, deriveOfferUIStatus } from "@/lib/contract";
import { formatTokenAmount } from "@/lib/amount";
import { ShoppingBag, Clock, CheckCircle, XCircle, ArrowUpRight, History, Activity, TrendingUp, Loader2, Inbox, CalendarClock, Timer, Coins, AlertTriangle, X, ExternalLink, AlertOctagon } from "lucide-react";
import { WalletGuard } from "@/components/WalletGuard";
import { AdminConfirmationModal } from "@/components/AdminConfirmationModal";
import { ResourceState } from "@/components/PageStates";
import { categorizePageError } from "@/lib/pageState";
import { SUPPORTED_TOKENS } from "@/config/tokens";
import { OfferStatusBadge, getOfferStatusExplanation } from "@/components/OfferStatusBadge";
import { clsx } from "clsx";

type Tab = "all" | "Pending" | "Expired" | "Accepted" | "Rejected" | "Withdrawn";

// Format the time remaining until an offer's expiry as a compact countdown.
// Returns null once the deadline has passed.
function formatCountdown(expiresAtSec: number, nowMs: number): string | null {
  const remainingMs = expiresAtSec * 1000 - nowMs;
  if (remainingMs <= 0) return null;
  const totalSec = Math.floor(remainingMs / 1000);
  const days = Math.floor(totalSec / 86400);
  const hours = Math.floor((totalSec % 86400) / 3600);
  const minutes = Math.floor((totalSec % 3600) / 60);
  const seconds = totalSec % 60;
  if (days > 0) return `${days}d ${hours}h ${minutes}m`;
  if (hours > 0) return `${hours}h ${minutes}m ${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

export default function OffersPage() {
  const { publicKey } = useWalletContext();
  const {
    offers,
    isLoading,
    error,
    refresh,
    addOfferMutation,
    getOfferState,
    resolveMutation,
    rejectMutation,
  } = useOffersWithReconciliation(publicKey);
  const { withdraw, isWithdrawing, error: withdrawError } = useWithdrawOffer(publicKey);
  const { reclaim, isReclaiming } = useReclaimOffer(publicKey);
  const [tab, setTab] = useState<Tab>("all");
  const [confirmOffer, setConfirmOffer] = useState<Offer | null>(null);
  const [withdrawConfirmOffer, setWithdrawConfirmOffer] = useState<Offer | null>(null);
  const [withdrawWalletNote, setWithdrawWalletNote] = useState<string | null>(null);
  const [reclaimWalletNote, setReclaimWalletNote] = useState<string | null>(null);

  // Ticks once a second so pending-offer countdowns update live.
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Optimistic transition with rollback (Issue #528 / #302 infra): flip the
  // offer to its terminal status immediately on submit, and only persist
  // that view once the tx confirms via refresh(); a failed tx rolls back to
  // the last confirmed snapshot automatically via useReconciliation.
  const handleWithdraw = async (o: Offer) => {
    setWithdrawWalletNote(null);
    const pendingId = addOfferMutation("withdraw", { ...o, status: "Withdrawn" });
    const ok = await withdraw(o.offer_id);
    if (ok) {
      resolveMutation(pendingId);
      setWithdrawConfirmOffer(null);
      refresh();
    } else {
      rejectMutation(pendingId);
      setWithdrawWalletNote(
        "Wallet prompt was closed or the transaction did not confirm. Your offer remains pending on-chain."
      );
    }
  };

  const handleReclaim = async () => {
    if (!confirmOffer) return;
    setReclaimWalletNote(null);
    const pendingId = addOfferMutation("reclaim", { ...confirmOffer, status: "Withdrawn" });
    const ok = await reclaim(confirmOffer.offer_id);
    if (ok) {
      setConfirmOffer(null);
      resolveMutation(pendingId);
      refresh();
    } else {
      rejectMutation(pendingId);
      setReclaimWalletNote(
        "Wallet prompt was closed or the transaction did not confirm. Escrowed funds remain in the contract until ledger receipt."
      );
    }
  };

  const pendingCnt = offers.filter((o: Offer) => deriveOfferUIStatus(o, now) === "Pending").length;
  const acceptedCnt = offers.filter((o: Offer) => o.status === "Accepted").length;
  const expiredCnt = offers.filter((o: Offer) => deriveOfferUIStatus(o, now) === "Expired").length;

  const filtered =
    tab === "all"
      ? offers
      : tab === "Expired"
      ? offers.filter((o: Offer) => deriveOfferUIStatus(o, now) === "Expired")
      : tab === "Pending"
      ? offers.filter((o: Offer) => {
          const s = deriveOfferUIStatus(o, now);
          return s === "Pending" || s === "Stale";
        })
      : offers.filter((o: Offer) => o.status === tab);

  const getTokenConfig = (address: string) =>
    SUPPORTED_TOKENS.find(t => t.address === address);

  const getTokenSymbol = (address: string) => {
    return getTokenConfig(address)?.symbol || "Tokens";
  };

  const formatOfferNumber = (amount: bigint, tokenAddress: string) =>
    formatTokenAmount(amount, getTokenConfig(tokenAddress), { showSymbol: false });

  const tabs: { key: Tab; label: string; icon: any }[] = [
    { key: "all", label: "All Offers", icon: History },
    { key: "Pending", label: "Pending", icon: Clock },
    { key: "Expired", label: "Expired", icon: AlertOctagon },
    { key: "Accepted", label: "Accepted", icon: CheckCircle },
    { key: "Rejected", label: "Rejected", icon: XCircle },
    { key: "Withdrawn", label: "Withdrawn", icon: History },
  ];

  return (
    <div className="min-h-screen bg-midnight-950 pb-20 pt-24 selection:bg-brand-500 selection:text-white">
      {/* Heritage Background Pattern */}
      <div className="fixed inset-0 pointer-events-none opacity-[0.03] z-0 overflow-hidden">
        <div className="absolute inset-0 tribal-pattern scale-150 rotate-12" />
      </div>

      <WalletGuard actionName="To access your offers dashboard">
        <div className="relative z-10 mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">

          <Breadcrumb
            items={[
              { label: "Home", href: "/" },
              { label: "My Offers" },
            ]}
            className="mb-8"
          />

          {/* Header — Heritage Glow Design */}
          <div className="relative mb-12 overflow-hidden rounded-[3rem] bg-midnight-900 border border-white/5 shadow-2xl p-8 sm:p-12">
            <div className="absolute -top-24 -right-24 h-64 w-64 rounded-full bg-brand-500/10 blur-[100px]" />
            <div className="absolute -bottom-24 -left-24 h-64 w-64 rounded-full bg-mint-500/10 blur-[100px]" />
            <div className="absolute top-0 right-0 left-0 tribal-strip h-1.5 opacity-40" />

            <div className="relative flex flex-col items-center justify-between gap-10 md:flex-row md:items-start">
              <div className="flex flex-col items-center gap-8 md:flex-row md:items-start text-center md:text-left">
                <div className="relative group">
                  <div className="absolute -inset-1.5 rounded-[2.5rem] bg-gradient-to-tr from-brand-500 via-terracotta-400 to-mint-500 opacity-80 blur transition duration-700 group-hover:opacity-100 group-hover:duration-200" />
                  <div className="relative flex h-28 w-28 items-center justify-center rounded-[2.2rem] bg-midnight-950 border border-white/10 shadow-2xl overflow-hidden group-hover:scale-[1.02] transition-transform duration-500">
                    <ShoppingBag size={56} className="text-brand-400/80 group-hover:text-brand-400 transition-colors" />
                  </div>
                </div>

                <div className="flex flex-col gap-4">
                  <div className="space-y-1">
                    <h1 className="font-display text-4xl sm:text-5xl font-bold tracking-tight text-white">
                      My <span className="text-brand-400">Offers</span>
                    </h1>
                    <p className="text-brand-300/60 font-medium text-sm tracking-widest uppercase">Track your art acquisitions</p>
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

          {/* Cross-Navigation Link */}
          <div className="mb-8 flex justify-end">
            <Link
              href="/offers/incoming"
              data-testid="nav-incoming"
              className="inline-flex items-center gap-2 rounded-2xl bg-white/5 border border-white/10 px-6 py-3 text-sm font-bold text-white/60 hover:text-brand-400 hover:border-brand-500/30 hover:bg-white/[0.07] transition-all duration-300"
            >
              <Inbox size={16} />
              View Offer Inbox
              <ArrowUpRight size={14} className="opacity-50" />
            </Link>
          </div>

          {/* Stats Metrics Area */}
          <div className="mb-12 grid gap-6 sm:grid-cols-3" data-testid="stats-grid">
            {[
              { label: "Total Placed", value: offers.length, icon: History, color: "brand" },
              { label: "Pending Response", value: pendingCnt, icon: Activity, color: "mint" },
              { label: "Successfully Accepted", value: acceptedCnt, icon: TrendingUp, color: "terracotta" },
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

          {/* Navigational Tabs — status filter, exposed as an accessible tablist */}
          <div
            role="tablist"
            aria-label="Filter offers by status"
            className="mb-10 flex flex-wrap gap-2 border-b border-white/5 pb-px overflow-x-auto no-scrollbar scroll-smooth"
          >
            {tabs.map(({ key, label, icon: Icon }) => (
              <button
                key={key}
                role="tab"
                id={`offers-tab-${key}`}
                aria-selected={tab === key}
                aria-controls="offers-tabpanel"
                tabIndex={tab === key ? 0 : -1}
                onClick={() => setTab(key)}
                className={clsx(
                  "group relative flex items-center gap-3 px-6 sm:px-8 py-5 text-sm font-bold transition-all duration-500 whitespace-nowrap",
                  tab === key ? "text-brand-400" : "text-white/40 hover:text-white"
                )}
              >
                <Icon size={18} className={clsx(
                  "transition-all duration-500 group-hover:scale-125",
                  tab === key && "text-brand-400 drop-shadow-[0_0_8px_rgba(226,125,96,0.5)]"
                )} />
                {label}
                {tab === key && (
                  <div className="absolute inset-x-4 bottom-0 h-1.5 rounded-t-full bg-brand-500 shadow-[0_-5px_15px_rgba(226,125,96,0.6)] animate-slide-in-right" />
                )}
              </button>
            ))}
          </div>

          {/* Withdraw errors are a write-action failure, not a fetch failure —
              surfaced inline so a failed withdraw never masks an already-loaded
              offers list behind a full-page error state. */}
          {withdrawError && (
            <div role="alert" className="mb-4 flex items-center gap-2 rounded-2xl border border-terracotta-500/20 bg-terracotta-500/10 px-4 py-3 text-sm text-terracotta-400">
              <AlertTriangle size={16} aria-hidden="true" />
              {withdrawError}
            </div>
          )}

          {/* Content area */}
          <div
            className="animate-fade-in duration-700"
            role="tabpanel"
            id="offers-tabpanel"
            aria-labelledby={`offers-tab-${tab}`}
          >
            {error ? (
              <ResourceState
                isLoading={false}
                error={categorizePageError(error, { resourceLabel: "offers" })}
                onRetry={refresh}
                tone="dark"
              />
            ) : isLoading ? (
              <div role="status" aria-live="polite" className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                <span className="sr-only">Loading your offers…</span>
                {[1, 2, 3].map((i) => (
                  <div key={i} className="h-64 animate-pulse rounded-[2.5rem] bg-white/[0.03] border border-white/5" />
                ))}
              </div>
            ) : filtered.length === 0 ? (
              <ResourceState
                isLoading={false}
                error={null}
                isEmpty
                empty={{
                  icon: ShoppingBag,
                  title: tab === "all" ? "No offers yet." : `No ${tab.toLowerCase()} offers.`,
                  description: "Your offers help secure the most beautiful African art pieces.",
                  action: tab === "all" ? { label: "Browse listings", href: "/" } : undefined,
                  iconClassName: "bg-midnight-950 text-white/10 shadow-inner",
                  titleClassName: "text-white",
                  descriptionClassName: "text-brand-300/40",
                }}
                className="rounded-[3.5rem] bg-midnight-900/50 border-2 border-dashed border-white/5 backdrop-blur-sm relative"
              />
            ) : (
              <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
                {filtered.map((raw) => {
                  // Show the optimistic value while a mutation is in flight;
                  // falls back to the confirmed/raw offer otherwise.
                  const o = (getOfferState(raw.offer_id).data as Offer) ?? raw;
                  const uiStatus = deriveOfferUIStatus(o, now);
                  const isExpired = uiStatus === "Expired";
                  const isPending = uiStatus === "Pending" || uiStatus === "Stale";
                  return (
                  <div key={o.offer_id} data-testid={`offer-card-${o.offer_id}`} className="group relative flex flex-col rounded-[2.5rem] bg-white/[0.03] hover:bg-white/[0.07] hover:border-white/10 transition-all duration-500 border border-white/5 p-6 shadow-2xl overflow-hidden">
                    {/* Background Pattern Hint */}
                    <div className="absolute -top-10 -right-10 tribal-pattern opacity-[0.03] scale-50 group-hover:rotate-12 transition-transform duration-700" />

                    <div className="flex items-center justify-between mb-6">
                      <div className="h-12 w-12 rounded-[1rem] bg-white/5 flex items-center justify-center text-white/40 border border-white/10 shadow-inner">
                        <span className="font-bold text-sm font-mono">#{o.offer_id}</span>
                      </div>
                      <OfferStatusBadge
                        uiStatus={uiStatus}
                        data-testid={`offer-status-badge-${o.offer_id}`}
                      />
                    </div>

                    <div className="flex flex-col gap-1 mb-8">
                      <p className="text-[10px] font-bold text-white/40 uppercase tracking-widest">Offer Amount</p>
                      <div className="flex items-baseline gap-2">
                        <span className="font-display text-4xl font-bold text-white">{formatOfferNumber(o.amount, o.token)}</span>
                        <span className="text-[11px] font-bold text-brand-400 uppercase tracking-widest">{getTokenSymbol(o.token)}</span>
                      </div>
                      {o.parent_offer_id != null && (
                        <span
                          className="mt-1 text-[10px] font-bold text-white/30 uppercase tracking-widest"
                          data-testid={`counter-offer-indicator-${o.offer_id}`}
                        >
                          Counter-offer to offer #{o.parent_offer_id}
                        </span>
                      )}
                    </div>

                    <div className="mt-auto space-y-6">
                      <div className="flex items-center justify-between pt-6 border-t border-white/5">
                        <div className="flex flex-col">
                          <span className="text-[10px] uppercase font-bold text-white/20 tracking-widest mb-1">Target Listing</span>
                          <Link
                            href={`/listings/${o.listing_id}`}
                            className="text-xs font-mono text-mint-400 hover:text-mint-300 flex items-center gap-1 transition-colors"
                          >
                            #{o.listing_id}
                            <ArrowUpRight size={12} />
                          </Link>
                        </div>
                        <div className="flex flex-col text-right">
                          <span className="text-[10px] uppercase font-bold text-white/20 tracking-widest mb-1">Placed On</span>
                          <span className="text-xs text-white/40">{new Date(o.created_at * 1000).toLocaleDateString()}</span>
                        </div>
                      </div>

                      {/* Listing Expiry */}
                      <div className="flex items-center justify-between pt-4 border-t border-white/5" data-testid={`offer-expiry-${o.offer_id}`}>
                        <div className="flex items-center gap-2">
                          <CalendarClock size={13} className="text-white/20" />
                          <span className="text-[10px] uppercase font-bold text-white/20 tracking-widest">Listing Expiry</span>
                        </div>
                        <span className="text-xs text-white/40">
                          {(o as any).listing?.expires_at
                            ? new Date((o as any).listing.expires_at * 1000).toLocaleDateString()
                            : "No expiry"}
                        </span>
                      </div>

                      {/* Offer Expiry Countdown — the offer's own deadline */}
                      {o.expires_at != null && (
                        <div
                          data-testid={`offer-countdown-${o.offer_id}`}
                          className="flex items-center justify-between rounded-2xl bg-white/[0.03] border border-white/10 px-4 py-3"
                        >
                          <div className="flex items-center gap-2">
                            <Timer size={13} className={clsx(isExpired ? "text-terracotta-400" : "text-mint-400")} />
                            <span className="text-[10px] uppercase font-bold text-white/30 tracking-widest">Offer Expiry</span>
                          </div>
                          <span className={clsx("text-xs font-mono font-bold", isExpired ? "text-terracotta-400" : "text-mint-400")}>
                            {formatCountdown(o.expires_at, now) ?? "Expired"}
                          </span>
                        </div>
                      )}

                      {/* Escrow / refund transaction links */}
                      {(o.escrow_tx_hash || o.refund_tx_hash) && (
                        <div className="flex flex-col gap-1 pt-2 border-t border-white/5">
                          {o.escrow_tx_hash && (
                            <div
                              className="flex items-center gap-2 text-[10px] text-white/30"
                              data-testid={`escrow-tx-${o.offer_id}`}
                            >
                              <span className="uppercase font-bold tracking-widest text-white/20">Escrow:</span>
                              <span className="font-mono">{o.escrow_tx_hash.slice(0, 8)}…</span>
                              <a
                                href={`https://stellar.expert/explorer/testnet/tx/${o.escrow_tx_hash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label="View escrow transaction on Stellar Expert"
                                className="hover:text-brand-400 transition-colors"
                              >
                                <ExternalLink size={10} />
                              </a>
                            </div>
                          )}
                          {o.refund_tx_hash && (
                            <div
                              className="flex items-center gap-2 text-[10px] text-white/30"
                              data-testid={`refund-tx-${o.offer_id}`}
                            >
                              <span className="uppercase font-bold tracking-widest text-white/20">
                                {o.status === "Accepted" ? "Payment:" : "Refund:"}
                              </span>
                              <span className="font-mono">{o.refund_tx_hash.slice(0, 8)}…</span>
                              <a
                                href={`https://stellar.expert/explorer/testnet/tx/${o.refund_tx_hash}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                aria-label="View refund transaction on Stellar Expert"
                                className="hover:text-mint-400 transition-colors"
                              >
                                <ExternalLink size={10} />
                              </a>
                            </div>
                          )}
                        </div>
                      )}

                      {/* Action buttons — only shown for Pending/Expired */}
                      {isExpired ? (
                        <button
                          data-testid={`reclaim-btn-${o.offer_id}`}
                          onClick={() => setConfirmOffer(o)}
                          disabled={isReclaiming}
                          className="w-full flex items-center justify-center gap-2 rounded-2xl bg-brand-500/15 hover:bg-brand-500/25 py-4 text-xs font-bold text-brand-300 border border-brand-500/30 hover:border-brand-500/50 transition-all shadow-xl group/btn"
                        >
                          {isReclaiming ? (
                            <Loader2 size={16} className="animate-spin" />
                          ) : (
                            <>
                              <Coins size={16} className="group-hover/btn:scale-110 transition-transform" />
                              Reclaim Funds
                            </>
                          )}
                        </button>
                      ) : isPending ? (
                        <button
                          data-testid={`withdraw-btn-${o.offer_id}`}
                          onClick={() => {
                            setWithdrawWalletNote(null);
                            setWithdrawConfirmOffer(o);
                          }}
                          disabled={isWithdrawing}
                          className="w-full flex items-center justify-center gap-2 rounded-2xl bg-white/5 hover:bg-terracotta-500/20 py-4 text-xs font-bold text-terracotta-400 border border-white/10 hover:border-terracotta-500/30 transition-all shadow-xl group/btn"
                        >
                          {isWithdrawing ? (
                            <Loader2 size={16} className="animate-spin" />
                          ) : (
                            <>
                              <XCircle size={16} className="group-hover/btn:scale-110 transition-transform" />
                              Withdraw Offer
                            </>
                          )}
                        </button>
                      ) : (
                        /* Non-withdrawable terminal state: explain why no action is available.
                           This text is derived from the existing contract state and does NOT
                           imply any off-chain action can override it (issue #891). */
                        (() => {
                          const explanation = getOfferStatusExplanation(uiStatus);
                          return explanation ? (
                            <p
                              data-testid={`offer-status-reason-${o.offer_id}`}
                              className="w-full rounded-2xl bg-white/[0.03] border border-white/5 px-4 py-3 text-xs text-white/40 text-center"
                            >
                              {explanation}
                            </p>
                          ) : null;
                        })()
                      )}
                    </div>
                  </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        {/* Reclaim confirmation modal */}
        {confirmOffer && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4"
            data-testid="reclaim-modal"
            role="dialog"
            aria-modal="true"
          >
            <div
              className="absolute inset-0 bg-midnight-950/80 backdrop-blur-sm"
              onClick={() => !isReclaiming && setConfirmOffer(null)}
            />
            <div className="relative w-full max-w-md rounded-[2.5rem] bg-midnight-900 border border-white/10 shadow-2xl p-8 animate-fade-in">
              <button
                onClick={() => setConfirmOffer(null)}
                disabled={isReclaiming}
                aria-label="Close"
                className="absolute top-5 right-5 rounded-full p-2 text-white/30 hover:text-white hover:bg-white/5 transition-colors disabled:opacity-40"
              >
                <X size={18} />
              </button>

              <div className="flex flex-col items-center text-center gap-5">
                <div className="flex h-16 w-16 items-center justify-center rounded-[1.4rem] bg-brand-500/10 border border-brand-500/20">
                  <Coins size={30} className="text-brand-400" />
                </div>
                <div className="space-y-1">
                  <span className="inline-block rounded-full border border-brand-400/30 bg-brand-500/10 px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-brand-300">
                    Irreversible on-chain action
                  </span>
                  <h2 className="font-display text-2xl font-bold text-white">Reclaim Funds</h2>
                  <p className="text-sm text-white/40">
                    Affected resource: Offer #{confirmOffer.offer_id} on Listing #{confirmOffer.listing_id}. Once confirmed on the Stellar ledger, reclaiming returns your escrowed amount and permanently closes the offer.
                  </p>
                </div>

                <div className="w-full rounded-2xl bg-white/5 border border-white/10 px-6 py-5">
                  <p className="text-[10px] uppercase tracking-widest font-bold text-white/40 mb-1">Amount to Reclaim</p>
                  <div className="flex items-baseline justify-center gap-2">
                    <span className="font-display text-4xl font-bold text-white">{formatOfferNumber(confirmOffer.amount, confirmOffer.token)}</span>
                    <span className="text-xs font-bold text-brand-400 uppercase tracking-widest">{getTokenSymbol(confirmOffer.token)}</span>
                  </div>
                </div>

                <div className="flex items-start gap-2 text-left w-full rounded-2xl bg-terracotta-500/5 border border-terracotta-500/15 px-4 py-3">
                  <AlertTriangle size={16} className="text-terracotta-400 shrink-0 mt-0.5" />
                  <p className="text-[11px] text-terracotta-300/80">
                    Requires wallet signature. Funds return only after Stellar ledger confirmation—closing the wallet prompt keeps this dialog open without modifying on-chain state.
                  </p>
                </div>

                {reclaimWalletNote && (
                  <p role="status" className="w-full rounded-xl bg-amber-500/10 border border-amber-500/20 px-4 py-2.5 text-left text-xs text-amber-300">
                    {reclaimWalletNote}
                  </p>
                )}

                <div className="flex w-full gap-3 pt-1">
                  <button
                    onClick={() => setConfirmOffer(null)}
                    disabled={isReclaiming}
                    className="flex-1 rounded-2xl bg-white/5 hover:bg-white/10 py-4 text-xs font-bold text-white/60 border border-white/10 transition-all disabled:opacity-40"
                  >
                    Cancel
                  </button>
                  <button
                    data-testid="reclaim-confirm-btn"
                    onClick={handleReclaim}
                    disabled={isReclaiming}
                    className="flex-1 flex items-center justify-center gap-2 rounded-2xl bg-brand-500 hover:bg-brand-400 py-4 text-xs font-bold text-white shadow-xl shadow-brand-500/20 transition-all disabled:opacity-60"
                  >
                    {isReclaiming ? <Loader2 size={16} className="animate-spin" /> : <><Coins size={16} /> Confirm Reclaim</>}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
        {/* Withdraw offer confirmation modal (Issue #1249) */}
        <AdminConfirmationModal
          isOpen={withdrawConfirmOffer !== null}
          onClose={() => {
            setWithdrawConfirmOffer(null);
            setWithdrawWalletNote(null);
          }}
          onConfirm={() => {
            if (withdrawConfirmOffer) void handleWithdraw(withdrawConfirmOffer);
          }}
          title="Withdraw Offer"
          affectedResource={
            withdrawConfirmOffer
              ? `Offer #${withdrawConfirmOffer.offer_id} on Listing #${withdrawConfirmOffer.listing_id} (${formatOfferNumber(withdrawConfirmOffer.amount, withdrawConfirmOffer.token)} ${getTokenSymbol(withdrawConfirmOffer.token)})`
              : undefined
          }
          actionDescription={
            withdrawConfirmOffer
              ? `Submit a withdrawal transaction for Offer #${withdrawConfirmOffer.offer_id} on Listing #${withdrawConfirmOffer.listing_id}.`
              : ""
          }
          consequences={[
            "Once confirmed on the Stellar ledger, this offer is permanently cancelled and cannot be reopened.",
            "Your escrowed funds are returned to your wallet only after on-chain transaction receipt.",
            "You will need to submit a new offer if you wish to bid on this listing again.",
          ]}
          confirmText="Withdraw Offer"
          cancelText="Keep Offer"
          confirmVariant="danger"
          isProcessing={isWithdrawing}
          walletStatusNote={withdrawWalletNote}
        />
      </WalletGuard>
    </div>
  );
}
