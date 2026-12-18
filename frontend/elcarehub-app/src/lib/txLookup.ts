// ─────────────────────────────────────────────────────────────────────────────
// lib/txLookup.ts — Transaction hash lookup client (Issue #301)
//
// Provides two functions for recovering transaction status from a hash:
//
//   lookupTxOnRpc(hash, options)
//     → Polls the Soroban RPC directly with bounded retries and cancellation.
//       Used by the /tx/[hash] recovery page and by useTxLifecycle when it
//       needs to confirm an already-submitted transaction after a page reload.
//
//   lookupTxOnIndexer(hash, options)
//     → Queries the ELCARE-HUB indexer for enriched event data (related
//       resources, events, explorer URL).  Falls back gracefully.
//
//   lookupTx(hash, options)
//     → Combines both calls; returns a TxLookupResult that merges the chain
//       status from the RPC with the event/resource data from the indexer.
//
// Network-context validation:
//   The caller passes the expected network passphrase.  If the indexer
//   returns a `network` field that does not match, the result carries
//   chainStatus: "wrong_network" so the UI can give an instant, clear error.
//
// Security note:
//   This module never handles secret keys or XDR signing.  It only reads
//   public data (transaction status, indexed events) from the RPC and
//   indexer endpoints.
//
// Post-deploy smoke route matrix (Issue #1215):
//   Transaction lookup is a public, unauthenticated read and is part of the
//   post-deploy smoke route matrix.  Manual or scripted checks should verify:
//
//   | Check                         | Request / route                                   | Expected status | Identity fields to assert                                   | Auth |
//   |-------------------------------|---------------------------------------------------|-----------------|-------------------------------------------------------------|------|
//   | Indexer transaction lookup    | GET {indexerUrl}/transactions/{hash}              | 200             | `hash` (64-char hex, equals requested hash), `network`      | None |
//   | Indexer transaction not found | GET {indexerUrl}/transactions/{unknownHash}       | 404             | (no body required; client maps 404 → null)                  | None |
//   | RPC transaction status        | Soroban RPC `getTransaction(hash)`                | 200             | `status` (SUCCESS/FAILED/NOT_FOUND), `ledger`               | None |
//   | Frontend tx recovery page     | /tx/{hash}                                        | 200             | rendered hash, chain status, explorer URL                   | None |
//
//   Notes for scripted checks:
//     - `hash` must match /^[0-9a-fA-F]{64}$/ (see isValidTxHash); invalid
//       hashes short-circuit to chainStatus "not_found" with a lookupError.
//     - The indexer response `network` field is cross-checked against the
//       expected network passphrase; a mismatch yields chainStatus
//       "wrong_network" (never a silent success).
//     - `explorer_url` is returned by the indexer when present, otherwise
//       derived as https://stellar.expert/explorer/{mainnet|testnet}/tx/{hash}.
//     - A 404 from the indexer is not an error: the RPC remains the source of
//       truth for chainStatus and indexerStatus resolves to "not_found" or
//       "pending" (staleIndexer = true when chain succeeded).
// ─────────────────────────────────────────────────────────────────────────────

import { SorobanRpc } from "@stellar/stellar-sdk";
import { config } from "./config";

// ── Status types ──────────────────────────────────────────────────────────────

/**
 * Authoritative on-chain status returned by the Soroban RPC.
 *
 * - success       : included in a finalized ledger, all operations succeeded
 * - failed        : included in a finalized ledger, at least one op failed
 * - pending       : submitted but not yet included in any ledger
 * - not_found     : RPC has no record (may be very recent or too old)
 * - wrong_network : the hash was looked up on the wrong network passphrase
 * - rpc_error     : the RPC itself returned an error or was unreachable
 * - reorged       : the transaction was previously seen but is no longer in
 *                   the canonical ledger (chain reorg)
 */
export type TxChainStatus =
  | "success"
  | "failed"
  | "pending"
  | "not_found"
  | "wrong_network"
  | "rpc_error"
  | "reorged";

/**
 * User-facing transaction lookup state (Issue #1243).
 *
 * Every state has unique copy and a refresh interval aligned with the
 * indexer freshness behaviour.  A stale success is never presented as final.
 */
export type TxLookupState =
  | "unknown"
  | "pending"
  | "confirmed"
  | "failed"
  | "reorged"
  | "stale"
  | "wrong_network"
  | "not_found";

/** A single entry in the transaction state table. */
export interface TxStateDefinition {
  /** Stable identifier for the state. */
  state: TxLookupState;
  /** Short label suitable for a badge or heading. */
  label: string;
  /** Unique user-facing description for this state. */
  description: string;
  /**
   * Auto-refresh interval in ms for this state, derived from indexer
   * freshness behaviour.  `null` means no further polling is required.
   */
  refreshIntervalMs: number | null;
  /** True when the state is terminal and no further polling is needed. */
  terminal: boolean;
  /** True when the state may be presented as a final, successful result. */
  finalSuccess: boolean;
}

/**
 * State table for transaction lookup (Issue #1243).
 *
 * Refresh intervals:
 *   - pending / unknown / stale : fast polling (indexer catching up)
 *   - reorged                   : moderate polling (awaiting re-inclusion)
 *   - confirmed                 : slow polling (healthy, background check)
 *   - failed / wrong_network / not_found : no polling (terminal)
 */
export const TX_STATE_TABLE: Record<TxLookupState, TxStateDefinition> = {
  unknown: {
    state: "unknown",
    label: "Checking transaction",
    description:
      "We are still checking this transaction hash. No status has been determined yet.",
    refreshIntervalMs: 3_000,
    terminal: false,
    finalSuccess: false,
  },
  pending: {
    state: "pending",
    label: "Pending",
    description:
      "This transaction has been submitted but is not yet confirmed on-chain. Keep this page open while we wait.",
    refreshIntervalMs: 3_000,
    terminal: false,
    finalSuccess: false,
  },
  confirmed: {
    state: "confirmed",
    label: "Confirmed",
    description:
      "This transaction is confirmed on-chain and has been indexed. It is final.",
    refreshIntervalMs: 30_000,
    terminal: true,
    finalSuccess: true,
  },
  failed: {
    state: "failed",
    label: "Failed",
    description:
      "This transaction was included in a ledger but failed. No state changes were applied.",
    refreshIntervalMs: null,
    terminal: true,
    finalSuccess: false,
  },
  reorged: {
    state: "reorged",
    label: "Reorged",
    description:
      "This transaction was previously seen but is no longer part of the canonical chain. It may be re-included shortly.",
    refreshIntervalMs: 10_000,
    terminal: false,
    finalSuccess: false,
  },
  stale: {
    state: "stale",
    label: "Confirming indexer",
    description:
      "The chain reports this transaction as successful, but the indexer has not caught up yet. This is not final until indexing completes.",
    refreshIntervalMs: 5_000,
    terminal: false,
    finalSuccess: false,
  },
  wrong_network: {
    state: "wrong_network",
    label: "Wrong network",
    description:
      "This transaction belongs to a different network than the one your wallet is connected to.",
    refreshIntervalMs: null,
    terminal: true,
    finalSuccess: false,
  },
  not_found: {
    state: "not_found",
    label: "Not found",
    description:
      "No transaction was found for this hash. It may be invalid, very recent, or too old to be indexed.",
    refreshIntervalMs: null,
    terminal: true,
    finalSuccess: false,
  },
};

/**
 * Indexer ingestion status.
 *
 * - confirmed : at least one event for this hash is in the indexer database
 * - pending   : the chain confirmed but indexer hasn't ingested it yet
 * - not_found : no indexer data (includes the case where the chain failed)
 */
export type TxIndexerStatus = "confirmed" | "pending" | "not_found";

/** A single marketplace event associated with the transaction. */
export interface TxEvent {
  id: number;
  eventType: string;
  listingId?: string | null;
  auctionId?: string | null;
  actor: string;
  ledgerSequence: number;
  ledgerTimestamp?: string | null;
  contractId?: string | null;
}

/** Resources related to the transaction (listing, auction, offer). */
export interface TxRelatedResources {
  listing_id?: string | null;
  auction_id?: string | null;
  offer_id?: string | null;
}

/**
 * Combined result from both the RPC and the indexer.
 */
export interface TxLookupResult {
  hash: string;
  /** Network passphrase-validated chain status */
  chainStatus: TxChainStatus;
  /** Indexer ingestion status (not_found when chain failed/not_found) */
  indexerStatus: TxIndexerStatus;
  /**
   * True when chainStatus is "success" but indexerStatus is not yet "confirmed".
   * The UI should show a "catching up" message rather than an error.
   */
  staleIndexer: boolean;
  /**
   * Unified user-facing lookup state (Issue #1243).  Derived from the
   * chain and indexer statuses; a stale success is never "confirmed".
   */
  state: TxLookupState;
  /** Ledger sequence in which the transaction was included (0 when unknown) */
  ledger: number;
  /** Error result XDR when the transaction failed on-chain */
  errorResultXdr?: string;
  /** Network name from the indexer response (e.g. "testnet", "mainnet") */
  network: string;
  /** Stellar Expert explorer URL (network-aware) */
  explorerUrl: string;
  /** Indexed marketplace events for this transaction */
  events: TxEvent[];
  /** Related marketplace resources */
  relatedResources: TxRelatedResources;
  /** Human-readable error message when something went wrong during lookup */
  lookupError?: string;
}

// ── Lookup options ────────────────────────────────────────────────────────────

export interface TxLookupOptions {
  /**
   * Maximum number of RPC poll iterations before giving up.
   * Each iteration waits `pollIntervalMs` ms.
   * Defaults to 10.
   */
  maxPollAttempts?: number;

  /**
   * Base delay between RPC poll attempts in ms.
   * The actual delay follows the schedule in POLL_INTERVALS_MS.
   * Defaults to 2 000 ms.
   */
  pollIntervalMs?: number;

  /**
   * Expected network passphrase.  When provided and the indexer returns a
   * different network, the result will carry chainStatus: "wrong_network".
   * Defaults to config.networkPassphrase.
   */
  expectedNetwork?: string;

  /**
   * AbortSignal to cancel an in-progress poll loop.
   * Pass signal.abort() to stop polling (e.g. on component unmount).
   */
  signal?: AbortSignal;

  /**
   * Override the Soroban RPC URL (useful for tests).
   * Defaults to config.rpcUrl.
   */
  rpcUrl?: string;

  /**
   * Override the indexer base URL (useful for tests).
   * Defaults to config.indexerUrl.
   */
  indexerUrl?: string;
}

// ── Internal constants ────────────────────────────────────────────────────────

/** Stepped poll intervals in ms: 2s, 3s, 4s, 5s, 5s, … */
const POLL_INTERVALS_MS = [2_000, 3_000, 4_000, 5_000, 5_000];

function pollInterval(attempt: number): number {
  return POLL_INTERVALS_MS[Math.min(attempt, POLL_INTERVALS_MS.length - 1)];
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    });
  });
}

function buildExplorerUrl(hash: string, network: string): string {
  const net = network === "mainnet" ? "mainnet" : "testnet";
  return `https://stellar.expert/explorer/${net}/tx/${hash}`;
}

/** Validate that a hash is a 64-character hex string. */
export function isValidTxHash(hash: string): boolean {
  return /^[0-9a-fA-F]{64}$/.test(hash);
}

// ── RPC lookup ────────────────────────────────────────────────────────────────

/**
 * Polls the Soroban RPC for the status of a submitted transaction.
 *
 * Behaviour:
 *   - Returns immediately on SUCCESS or FAILED.
 *   - Polls up to `maxPollAttempts` times while the status is NOT_FOUND.
 *   - The AbortSignal stops the loop on component unmount.
 *   - Returns chainStatus "not_found" after exhausting retries.
 *   - Returns chainStatus "rpc_error" if the RPC is unreachable.
 *
 * Does NOT throw — the caller should inspect chainStatus.
 */
export async function lookupTxOnRpc(
  hash: string,
  opts: TxLookupOptions = {}
): Promise<{
  chainStatus: TxChainStatus;
  ledger: number;
  errorResultXdr?: string;
}> {
  const {
    maxPollAttempts = 10,
    rpcUrl = config.rpcUrl,
    signal,
  } = opts;

  if (!isValidTxHash(hash)) {
    return { chainStatus: "not_found", ledger: 0 };
  }

  const rpc = new SorobanRpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });

  for (let attempt = 0; attempt < maxPollAttempts; attempt++) {
    if (signal?.aborted) {
      return { chainStatus: "not_found", ledger: 0 };
    }

    try {
      const result = await rpc.getTransaction(hash);

      if (result.status === SorobanRpc.Api.GetTransactionStatus.SUCCESS) {
        const success = result as SorobanRpc.Api.GetSuccessfulTransactionResponse;
        return {
          chainStatus: "success",
          ledger: (success as any).ledger ?? 0,
        };
      }

      if (result.status === SorobanRpc.Api.GetTransactionStatus.FAILED) {
        const failed = result as SorobanRpc.Api.GetFailedTransactionResponse;
        return {
          chainStatus: "failed",
          ledger: (failed as any).ledger ?? 0,
          errorResultXdr: (failed as any).errorResult
            ? JSON.stringify((failed as any).errorResult)
            : undefined,
        };
      }

      // NOT_FOUND — transaction is pending or unknown; wait and retry
      if (attempt < maxPollAttempts - 1) {
        await sleep(pollInterval(attempt), signal);
      }
    } catch (err: unknown) {
      // Abort is expected on component unmount
      if (err instanceof DOMException && err.name === "AbortError") {
        return { chainStatus: "not_found", ledger: 0 };
      }
      // RPC error — return immediately rather than retrying on network failures
      return { chainStatus: "rpc_error", ledger: 0 };
    }
  }

  // Exhausted retries: the tx is not yet visible on the RPC
  return { chainStatus: "not_found", ledger: 0 };
}

// ── Indexer lookup ────────────────────────────────────────────────────────────

/**
 * Shape the indexer returns for GET /transactions/:hash.
 *
 * Smoke-check identity fields:
 *   - `hash`     : must equal the requested 64-char hex transaction hash
 *   - `network`  : "testnet" | "mainnet" (validated against expectedNetwork)
 *   - `explorer_url` : optional; falls back to buildExplorerUrl()
 */
interface IndexerTxResponse {
  hash: string;
  chain_status?: string;
  indexer_status?: string;
  stale_indexer?: boolean;
  explorer_url?: string;
  events?: TxEvent[];
  related_resources?: TxRelatedResources;
  network?: string;
}

/**
 * Queries the ELCARE-HUB indexer for transaction enrichment data.
 *
 * Endpoint: GET {indexerUrl}/transactions/{hash}  (public, no auth required)
 * Expected status: 200 with a JSON body whose `hash` equals the requested
 * hash; 404 when the transaction is unknown to the indexer.
 *
 * Returns null when the indexer is unreachable or returns 404.
 * The caller uses RPC data as the source of truth for chainStatus.
 */
export async function lookupTxOnIndexer(
  hash: string,
  opts: TxLookupOptions = {}
): Promise<IndexerTxResponse | null> {
  const { indexerUrl = config.indexerUrl, signal } = opts;

  if (!isValidTxHash(hash)) return null;

  try {
    const url = `${indexerUrl}/transactions/${hash}`;
    const res = await fetch(url, { signal });

    if (res.status === 404) return null;
    if (!res.ok) return null;

    const data: IndexerTxResponse = await res.json();
    return data;
  } catch (err: unknown) {
    // Abort or network error — treat as unavailable
    if (err instanceof DOMException && err.name === "AbortError") {
      return null;
    }
    return null;
  }
}

// ── Combined lookup ───────────────────────────────────────────────────────────

/**
 * Combines the Soroban RPC poll with the indexer enrichment query.
 *
 * Strategy:
 *   1. Fire both the RPC poll and the indexer query concurrently.
 *   2. Use the RPC result as the authoritative chainStatus.
 *   3. Enrich with events / resources / related IDs from the indexer.
 *   4. If the indexer returns a `network` field that doesn't match the
 *      expected passphrase, override chainStatus → "wrong_network".
 *
 * Does NOT throw. Inspect `chainStatus` and `lookupError` on the result.
 */
export async function lookupTx(
  hash: string,
  opts: TxLookupOptions = {}
): Promise<TxLookupResult> {
  const {
    expectedNetwork = config.networkPassphrase,
    signal,
  } = opts;

  const networkName = config.network ?? "testnet";

  const empty: TxLookupResult = {
    hash,
    chainStatus: "not_found",
    indexerStatus: "not_found",
    staleIndexer: false,
    state: "not_found",
    ledger: 0,
    network: networkName,
    explorerUrl: buildExplorerUrl(hash, networkName),
    events: [],
    relatedResources: {},
  };

  if (!isValidTxHash(hash)) {
    return {
      ...empty,
      state: "not_found",
      lookupError: "Invalid transaction hash — must be 64 hexadecimal characters.",
    };
  }

  // Smoke-check note: this lookup path performs no authentication.  The
  // returned `hash` echoes the requested hash and `network` reports the
  // network the indexer (or config fallback) is bound to, so post-deploy
  // checks can assert contract/network configuration without credentials.

  // Run RPC poll and indexer query concurrently
  const [rpcResult, indexerData] = await Promise.allSettled([
    lookupTxOnRpc(hash, opts),
    lookupTxOnIndexer(hash, { ...opts, maxPollAttempts: 1 }),
  ]);

  const rpc = rpcResult.status === "fulfilled"
    ? rpcResult.value
    : { chainStatus: "rpc_error" as TxChainStatus, ledger: 0 };

  const idx = indexerData.status === "fulfilled" ? indexerData.value : null;

  // ── Network validation ─────────────────────────────────────────────────────
  // The indexer embeds the network it runs against in its response.
  // Cross-check it with the expected passphrase from config.
  if (idx?.network) {
    const indexerNet = idx.network.toLowerCase();
    const expectedNet = expectedNetwork.toLowerCase();
    // A simple heuristic: "mainnet" vs "testnet" substring matching
    const isMainnetExpected = expectedNet.includes("public global");
    const isMainnetIndexer = indexerNet === "mainnet" || indexerNet.includes("public global");
    if (isMainnetExpected !== isMainnetIndexer) {
      return {
        ...empty,
        chainStatus: "wrong_network",
        indexerStatus: "not_found",
        state: "wrong_network",
        network: idx.network,
        explorerUrl: buildExplorerUrl(hash, idx.network),
        lookupError: `This transaction belongs to ${idx.network}, but your wallet is connected to ${isMainnetExpected ? "Mainnet" : "Testnet"}.`,
      };
    }
  }

  // ── Determine indexer status ───────────────────────────────────────────────
  let indexerStatus: TxIndexerStatus = "not_found";
  if (idx) {
    if (idx.indexer_status === "confirmed" || (idx.events && idx.events.length > 0)) {
      indexerStatus = "confirmed";
    } else if (rpc.chainStatus === "success") {
      // Chain confirmed but indexer hasn't caught up yet
      indexerStatus = "pending";
    }
  } else if (rpc.chainStatus === "success") {
    // Indexer unreachable but chain confirmed — treat as pending ingestion
    indexerStatus = "pending";
  }

  const staleIndexer = rpc.chainStatus === "success" && indexerStatus !== "confirmed";

  // ── Derive unified state (Issue #1243) ─────────────────────────────────────
  // A chain success that the indexer has not confirmed is "stale", never
  // "confirmed" — stale success must not be presented as final.
  let state: TxLookupState;
  if (rpc.chainStatus === "success") {
    state = staleIndexer ? "stale" : "confirmed";
  } else if (rpc.chainStatus === "failed") {
    state = "failed";
  } else if (rpc.chainStatus === "reorged") {
    state = "reorged";
  } else if (rpc.chainStatus === "wrong_network") {
    state = "wrong_network";
  } else if (rpc.chainStatus === "pending") {
    state = "pending";
  } else if (rpc.chainStatus === "rpc_error") {
    state = "unknown";
  } else {
    // not_found — safe not-found state for unrecognized hashes
    state = "not_found";
  }

  return {
    hash,
    chainStatus: rpc.chainStatus,
    indexerStatus,
    staleIndexer,
    state,
    ledger: rpc.ledger,
    errorResultXdr: rpc.errorResultXdr,
    network: idx?.network ?? networkName,
    explorerUrl: idx?.explorer_url ?? buildExplorerUrl(hash, idx?.network ?? networkName),
    events: idx?.events ?? [],
    relatedResources: idx?.related_resources ?? {},
  };
}

// ── State helpers (Issue #1243) ───────────────────────────────────────────────

/** Returns the state table entry for a lookup result. */
export function getTxStateDefinition(state: TxLookupState): TxStateDefinition {
  return TX_STATE_TABLE[state];
}

/** Returns the refresh interval (ms) for a lookup result, or null if terminal. */
export function getTxRefreshInterval(result: TxLookupResult): number | null {
  return TX_STATE_TABLE[result.state].refreshIntervalMs;
}

/** True only when the result is a final, indexed success. */
export function isTxFinalSuccess(result: TxLookupResult): boolean {
  return TX_STATE_TABLE[result.state].finalSuccess;
}

// ── Bounded auto-poll helper ──────────────────────────────────────────────────

/**
 * Poll intervals for the auto-refresh loop in the /tx/[hash] page.
 * Backs off from 3 s → 5 s → 10 s → 15 s → 30 s and holds there.
 */
export const TX_PAGE_POLL_INTERVALS_MS = [3_000, 5_000, 10_000, 15_000, 30_000];

export function nextTxPageInterval(attempt: number): number {
  return TX_PAGE_POLL_INTERVALS_MS[
    Math.min(attempt, TX_PAGE_POLL_INTERVALS_MS.length - 1)
  ];
}

/**
 * Returns true when the result is in a terminal state that does NOT need
 * further polling.
 */
export function isTxLookupTerminal(result: TxLookupResult): boolean {
  return TX_STATE_TABLE[result.state].terminal;
}
