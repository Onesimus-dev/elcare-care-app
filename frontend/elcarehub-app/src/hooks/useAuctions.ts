// ─────────────────────────────────────────────────────────────
// hooks/useAuctions.ts — Auction data + actions hooks
// ─────────────────────────────────────────────────────────────

"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import {
  getAllAuctions,
  getAuction,
  getArtistAuctions,
  createAuction,
  placeBid,
  finalizeAuction,
  cancelAuction,
  refundLosingBid,
  getMinBidIncrement,
  Auction,
} from "@/lib/contract";
import { fetchAuctions } from "@/lib/indexer";
import { getReadableErrorMessage } from "@/lib/errors";
import { config } from "@/lib/config";
import { useTransientErrorToast } from "./useTransientErrorToast";
import { useTxToast } from "./useTxToast";
import { t } from "@/lib/i18n";
import { assertSupportedTokenAddress } from "@/lib/token-support";
import { DEFAULT_TOKEN } from "@/config/tokens";
import {
  useReconciliation,
  generatePendingId,
  type ConfirmedSnapshot,
} from "./useReconciliation";

/** Reads the contract's global bid increment; the fallback matches contract default. */
export function useMinBidIncrement() {
  const [minimumIncrement, setMinimumIncrement] = useState(1_000_000n);

  useEffect(() => {
    let cancelled = false;
    getMinBidIncrement().then((increment) => {
      if (!cancelled) setMinimumIncrement(increment);
    }).catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return minimumIncrement;
}

// ── useAuctions ──────────────────────────────────────────────

/**
 * Issue #1244 — server-time reference for countdowns.
 *
 * Countdowns must not rely on the local clock (which drifts and freezes
 * while a tab is suspended). Instead we anchor to the server/indexer time
 * captured at the moment auction data was fetched, and derive the current
 * server time as `serverTimeAtFetch + (Date.now() - localTimeAtFetch)`.
 * This keeps countdowns accurate after resume without re-fetching.
 */
export interface AuctionServerTime {
  /** Server/indexer time (ms since epoch) at the moment auctions were fetched. */
  serverTimeMs: number;
  /** Local clock time (ms since epoch) captured alongside `serverTimeMs`. */
  localTimeMs: number;
}

function readServerTimeMs(response: unknown): number | null {
  if (!response || typeof response !== "object") return null;
  const candidate =
    (response as { serverTime?: unknown }).serverTime ??
    (response as { server_time?: unknown }).server_time ??
    (response as { timestamp?: unknown }).timestamp;
  if (typeof candidate === "number" && Number.isFinite(candidate)) return candidate;
  if (typeof candidate === "string") {
    const parsed = Date.parse(candidate);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

/**
 * Fetches all auctions — prefers the indexer, falls back to on-chain.
 * Also exposes a server-time reference so countdowns stay accurate across
 * tab suspension and local-clock drift.
 */
export function useAuctions() {
  const [auctions, setAuctions] = useState<Auction[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [serverTime, setServerTime] = useState<AuctionServerTime | null>(null);
  useTransientErrorToast(error);

  const refresh = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      try {
        const raw = await fetchAuctions();
        if (raw.length >= 0) {
          const localNow = Date.now();
          const serverNow = readServerTimeMs(raw) ?? localNow;
          setServerTime({ serverTimeMs: serverNow, localTimeMs: localNow });
          setAuctions(raw as Auction[]);
          return;
        }
      } catch {
        // Indexer unreachable — fall through to on-chain
      }
      const all = await getAllAuctions();
      const localNow = Date.now();
      setServerTime({ serverTimeMs: localNow, localTimeMs: localNow });
      setAuctions(all);
    } catch (err: unknown) {
      setError(getReadableErrorMessage(err, "Failed to load auctions"));
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  /**
   * Returns the current server time in ms, derived from the last fetch
   * anchor. Falls back to the local clock before the first fetch resolves.
   */
  const getServerNowMs = useCallback((): number => {
    if (!serverTime) return Date.now();
    return serverTime.serverTimeMs + (Date.now() - serverTime.localTimeMs);
  }, [serverTime]);

  return { auctions, isLoading, error, refresh, serverTime, getServerNowMs };
}

// ── useArtistAuctions ────────────────────────────────────────

/**
 * Fetches all auctions created by a specific artist.
 */
export function useArtistAuctions(artistPublicKey: string | null) {
  const [auctions, setAuctions] = useState<Auction[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useTransientErrorToast(error);

  const refresh = useCallback(async () => {
    if (!artistPublicKey) return;
    setIsLoading(true);
    setError(null);
    try {
      try {
        const raw = await fetchAuctions({ creator: artistPublicKey });
        if (raw && raw.length >= 0) {
          setAuctions(raw as Auction[]);
          return;
        }
      } catch (e) {
        console.warn("[indexer] useArtistAuctions fallback:", e);
      }

      const ids = await getArtistAuctions(artistPublicKey);
      const resolved = await Promise.all(ids.map((id) => getAuction(id)));
      setAuctions(resolved);
    } catch (err: unknown) {
      setError(getReadableErrorMessage(err, "Failed to load artist auctions"));
    } finally {
      setIsLoading(false);
    }
  }, [artistPublicKey]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { auctions, isLoading, error, refresh };
}

// ── useCreateAuction ─────────────────────────────────────────
//
// Auction creation escrows an NFT the creator already owns — mirrors
// useCreateListing in useMarketplace.ts. Recipients, reserve price and
// duration map 1:1 onto the contract's create_auction bounds (Issue #527).

export interface CreateAuctionInput {
  /** Address of the NFT collection contract the token belongs to. */
  collectionAddress: string;
  /** Token ID within the collection. */
  nftTokenId: number;
  /** Reserve price in the selected token's display units (e.g. XLM). */
  reservePriceXlm: number;
  /** Auction duration in seconds — contract minimum is 1 hour. */
  durationSeconds: number;
  /** Royalty split recipients — defaults to 100% creator when omitted. */
  recipients?: Array<{ address: string; percentage: number }>;
  tokenAddress?: string;
  /**
   * Issue #530 — when the caller has already run the image + metadata
   * through the validated/verified upload pipeline (see useIpfsUpload),
   * pass the resulting CIDs here to skip re-uploading. This guarantees the
   * on-chain auction is only ever created with a metadata CID that has
   * already been confirmed to resolve to the intended content — a failed
   * or unverified upload never reaches this point.
   */
  verifiedMetadataCid?: string;
}

export function useCreateAuction(creatorPublicKey: string | null) {
  const [isCreating, setIsCreating] = useState(false);
  const [progress, setProgress] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useTransientErrorToast(error);
  const { run } = useTxToast();

  const create = useCallback(
    async (input: CreateAuctionInput): Promise<number | null> => {
      if (!creatorPublicKey) {
        setError("Wallet not connected");
        return null;
      }

      setIsCreating(true);
      setError(null);

      try {
        // Issue #530: when the caller (AuctionForm) has already run the
        // upload through the validated/verified pipeline (useIpfsUpload),
        // reuse that CID instead of re-uploading. Otherwise fall back to
        // uploading here directly (legacy/simple callers).
        let metadataCid = input.verifiedMetadataCid;

        if (!metadataCid) {
          // Step 1: Upload image to IPFS.
          setProgress(t("progress_uploading_image"));
          const imageResult = await uploadImageToIPFS(input.imageFile, input.title);

          // Step 2: Build metadata JSON.
          const metadata: ArtworkMetadata = {
            title: input.title,
            description: input.description,
            artist: input.artistName,
            image: `ipfs://${imageResult.cid}`,
            year: input.year,
            category: input.category,
          };

          // Step 3: Upload metadata to IPFS.
          setProgress(t("progress_uploading_metadata"));
          const metadataResult = await uploadMetadataToIPFS(metadata, input.title);
          metadataCid = metadataResult.cid;
        }

        // Step 4: Validate token and call the Soroban contract via useTxToast.
        setProgress(t("progress_creating_auction"));
        const token = await assertSupportedTokenAddress(
          input.tokenAddress ?? DEFAULT_TOKEN.address,
          "auction"
        );

        setProgress(t("progress_creating_auction"));
        const auctionId = await run(
          () =>
            createAuction(
              creatorPublicKey,
              metadataCid as string,
              input.reservePriceXlm,
              input.durationSeconds,
              input.recipients ?? [],
              token.address
            ),
          { action: "Auction" }
        );

        if (auctionId === null) return null;

        setProgress(t("progress_auction_created"));
        return auctionId;
      } catch (err: unknown) {
        setError(getReadableErrorMessage(err, "Failed to create auction"));
        return null;
      } finally {
        setIsCreating(false);
      }
    },
    [creatorPublicKey, run]
  );

  return { create, isCreating, progress, error };
}

// ── useEditAuctionBeforeFirstBid ─────────────────────────────
//
// The marketplace contract has no `update_auction` entry point — reserve
// price, duration, asset, and recipients are immutable for the lifetime of
// an auction once created. The only way to change them is to cancel (which
// the contract only permits while `highest_bid == 0`, i.e. before any bid
// has landed) and recreate with the new values. This hook wraps that
// two-step flow as a single "edit" action so the UI can present it as one
// operation; callers MUST also gate the edit affordance on
// `auction.highest_bid === 0n` so users never attempt this once a bid has
// escrowed real funds (the contract would reject the cancel with
// `AuctionHasBids` and leave the original auction untouched).

export function useEditAuctionBeforeFirstBid(creatorPublicKey: string | null) {
  const [isSaving, setIsSaving] = useState(false);
  const [progress, setProgress] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  useTransientErrorToast(error);
  const { run } = useTxToast();

  const save = useCallback(
    async (
      auction: Auction,
      input: CreateAuctionInput
    ): Promise<number | null> => {
      if (!creatorPublicKey) {
        setError("Wallet not connected");
        return null;
      }
      if (auction.highest_bid > 0n) {
        setError(
          "This auction already has a bid — reserve price, duration, asset, and recipients are now immutable."
        );
        return null;
      }

      setIsSaving(true);
      setError(null);
      try {
        setProgress("Cancelling previous configuration…");
        const cancelled = await run(
          () => cancelAuction(creatorPublicKey, auction.auction_id),
          { action: "Cancel auction" }
        );
        if (cancelled === null) return null;

        setProgress("Validating payment token…");
        const token = await assertSupportedTokenAddress(
          input.tokenAddress ?? DEFAULT_TOKEN.address,
          "auction"
        );

        setProgress("Recreating auction with updated settings…");
        const newAuctionId = await run(
          () =>
            createAuction(
              creatorPublicKey,
              input.collectionAddress,
              input.nftTokenId,
              input.reservePriceXlm,
              input.durationSeconds,
              input.recipients ?? [],
              token.address
            ),
          { action: "Auction" }
        );
        if (newAuctionId === null) return null;

        setProgress("Auction updated successfully!");
        return newAuctionId;
      } catch (err: unknown) {
        setError(getReadableErrorMessage(err, "Failed to update auction"));
        return null;
      } finally {
        setIsSaving(false);
      }
    },
    [creatorPublicKey, run]
  );

  return { save, isSaving, progress, error };
}

// ── useFinalizeAuction ───────────────────────────────────────

export function useFinalizeAuction(callerPublicKey: string | null) {
  const { run, isRunning: isFinalizing } = useTxToast();

  const finalize = useCallback(
    async (auctionId: number): Promise<boolean> => {
      if (!callerPublicKey) return false;
      const result = await run(
        () => finalizeAuction(callerPublicKey, auctionId),
        { action: "Finalize auction" }
      );
      return result !== null;
    },
    [callerPublicKey, run]
  );

  return { finalize, isFinalizing, error: null };
}

// ── useCancelAuction ─────────────────────────────────────────
//
// Only valid while the auction is Active and has zero bids — the contract
// rejects with AuctionHasBids otherwise. Callers should hide/disable the
// triggering control once `auction.highest_bid > 0n`.

export function useCancelAuction(creatorPublicKey: string | null) {
  const { run, isRunning: isCancelling } = useTxToast();

  const cancel = useCallback(
    async (auctionId: number): Promise<boolean> => {
      if (!creatorPublicKey) return false;
      const result = await run(
        () => cancelAuction(creatorPublicKey, auctionId),
        { action: "Cancel auction" }
      );
      return result !== null;
    },
    [creatorPublicKey, run]
  );

  return { cancel, isCancelling, error: null };
}

// ── useRefundLosingBid ───────────────────────────────────────
//
// Refund-guidance action for a losing bidder on a terminal (Finalized or
// Cancelled) auction. Most losing bids are refunded automatically the
// moment they're outbid inside place_bid — this covers the edge case where
// the frontend believes a refund is still outstanding after finalization.

export function useRefundLosingBid(bidderPublicKey: string | null) {
  const { run, isRunning: isRefunding } = useTxToast();

  const refund = useCallback(
    async (auctionId: number): Promise<boolean> => {
      if (!bidderPublicKey) return false;
      const result = await run(
        () => refundLosingBid(bidderPublicKey, auctionId),
        { action: "Claim refund" }
      );
      return result !== null;
    },
    [bidderPublicKey, run]
  );

  return { refund, isRefunding, error: null };
}

// ── useAuctionsWithReconciliation (Issue #302) ────────────────────────────────
//
// Wraps useAuctions with provisional state tracking for bid and finalize actions.

import { useRef } from "react";

export function useAuctionsWithReconciliation() {
  const auctionsHook = useAuctions();
  const auctionsRefreshRef = useRef(auctionsHook.refresh);
  auctionsRefreshRef.current = auctionsHook.refresh;

  const recon = useReconciliation<Auction>({
    mutationTtlMs: 60_000,
    // Issue #520: a chain reorg invalidates any provisional bid/finalize
    // state — reset and re-fetch confirmed truth instead of leaving stale
    // local entities behind.
    reorgIndexerUrl: config.indexerUrl || null,
    onReorgReset: () => auctionsRefreshRef.current(),
  });

  const prevRef = useRef<Auction[]>([]);
  useEffect(() => {
    if (auctionsHook.auctions === prevRef.current) return;
    prevRef.current = auctionsHook.auctions;

    const snapshots: ConfirmedSnapshot<Auction>[] = auctionsHook.auctions.map((a) => ({
      resourceId: String(a.auction_id),
      data: a,
      ledger: (a as any).updatedAtLedger ?? 0,
    }));
    recon.applyConfirmedData(snapshots);
  }, [auctionsHook.auctions]); // eslint-disable-line react-hooks/exhaustive-deps

  const addAuctionMutation = useCallback(
    (
      action: "bid" | "finalize" | "create",
      auction: Auction,
      txHash: string | null = null
    ): string => {
      const pendingId = generatePendingId(`auction-${action}`);
      recon.addMutation({
        pendingId,
        txHash,
        kind: "auction",
        resourceId: String(auction.auction_id),
        optimisticValue: auction,
      });
      return pendingId;
    },
    [recon]
  );

  const getAuctionState = useCallback(
    (auctionId: string | number) =>
      recon.getResourceState(String(auctionId), "auction"),
    [recon]
  );

  return {
    ...auctionsHook,
    pendingMutations: recon.pendingMutations,
    addAuctionMutation,
    getAuctionState,
    resolveMutation: recon.resolveMutation,
    rejectMutation: recon.rejectMutation,
  };
}

// ── useAuctionCountdown (Issue #1244) ────────────────────────
//
// Derives a countdown from server time rather than the local clock, so it
// stays accurate after tab suspension. Returns the remaining milliseconds
// and a coarse phase ("active" | "ending" | "ended") that only changes at
// meaningful thresholds — callers should announce phase transitions, not
// every tick.

export type AuctionCountdownPhase = "active" | "ending" | "ended";

/** Threshold (ms) at which an auction is considered "ending soon". */
export const AUCTION_ENDING_SOON_MS = 60_000;

export function useAuctionCountdown(
  endTimeMs: number | null | undefined,
  getServerNowMs: () => number,
  tickMs: number = 1_000
) {
  const [nowMs, setNowMs] = useState<number>(() => getServerNowMs());

  useEffect(() => {
    if (endTimeMs == null) return;
    // Re-sync immediately on mount/resume so a suspended tab catches up.
    setNowMs(getServerNowMs());
    const id = setInterval(() => setNowMs(getServerNowMs()), tickMs);
    const onVisible = () => {
      if (typeof document !== "undefined" && document.visibilityState === "visible") {
        setNowMs(getServerNowMs());
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisible);
    }
    return () => {
      clearInterval(id);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisible);
      }
    };
  }, [endTimeMs, getServerNowMs, tickMs]);

  const remainingMs = useMemo(() => {
    if (endTimeMs == null) return 0;
    return Math.max(0, endTimeMs - nowMs);
  }, [endTimeMs, nowMs]);

  const phase: AuctionCountdownPhase = useMemo(() => {
    if (endTimeMs == null || remainingMs <= 0) return "ended";
    if (remainingMs <= AUCTION_ENDING_SOON_MS) return "ending";
    return "active";
  }, [endTimeMs, remainingMs]);

  return { remainingMs, phase };
}
