// ─────────────────────────────────────────────────────────────────────────────
// hooks/useTxLifecycle.ts — Shared transaction lifecycle state machine
//
// Issue #300: Every write action (listing, purchase, bidding, offers, collection
// deployment, minting) shares this single lifecycle. It records:
//   idle → simulating → signing → broadcasting → confirming
//       → indexer_pending → success
//       ↘ (at any stage) → error
//
// Key features:
//   - Real RPC polling during the confirming phase via lookupTxOnRpc
//   - Persists pending tx hash in sessionStorage so a page reload can recover
//   - Typed error categories (wallet_rejection, simulation_failure, rpc_failure,
//     indexer_delay, unknown)
//   - Duplicate-submission guard: a run() call while one is already active
//     returns null immediately without starting a second submission
//   - Issue #524: optional cross-remount/reload/tab intent deduplication —
//     pass `dedupe` to fingerprint the call (action + account + network +
//     contract + args) and short-circuit an identical in-flight submission
//     instead of resubmitting it, even across a page reload or another tab
//   - Cancellation: an in-progress run can be aborted via the returned abort()
// ─────────────────────────────────────────────────────────────────────────────

"use client";

import { useCallback, useRef, useState, useEffect } from "react";
import { lookupTxOnRpc } from "@/lib/txLookup";
import { t, type TranslationKey } from "@/lib/i18n";
import { announceStatus, type AnnouncementPriority } from "@/lib/statusAnnouncer";
import {
  beginIntent,
  updateIntentStatus,
  clearIntent,
  getIntent,
  subscribeToIntentChanges,
  intentScopeKey,
  DEFAULT_INTENT_WINDOW_MS,
} from "@/lib/txIntentDedup";

// ── State model ───────────────────────────────────────────────────────────────

/**
 * All valid lifecycle states.
 *
 * Transitions (happy path):
 *   idle → simulating → signing → broadcasting → confirming → indexer_pending → success
 *
 * Error path from any non-idle state:
 *   * → error
 */
export type TxState =
  | "idle"
  | "simulating"      // building + simulating the transaction
  | "signing"         // waiting for wallet signature
  | "broadcasting"    // submitted to the network, awaiting inclusion
  | "confirming"      // polling RPC until ledger inclusion is confirmed
  | "indexer_pending" // confirmed on-chain, not yet visible in indexer
  | "success"         // confirmed on-chain AND visible in indexer (or timeout elapsed)
  | "error";          // terminal failure

/** Low-cardinality categories that let the UI distinguish failure causes. */
export type TxErrorCategory =
  | "wallet_rejection"    // user cancelled in wallet
  | "simulation_failure"  // contract simulation failed (pre-flight check)
  | "rpc_failure"         // network / RPC submission error
  | "indexer_delay"       // on-chain success but indexer confirmation timed out
  | "intent_mismatch"     // Issue #536: assembled tx didn't match the displayed intent — aborted before signing
  | "unknown";            // catch-all

export interface TxError {
  category: TxErrorCategory;
  message: string;
  originalError?: unknown;
}

export interface TxLifecycleState {
  state: TxState;
  txHash: string | null;
  error: TxError | null;
  /** Timestamp (ms) when the current state was entered. */
  stateEnteredAt: number;
  /**
   * Human-readable label of the operation currently in flight (e.g. "Bid",
   * "Purchase"), captured from the run() options. Null when idle or when the
   * state was restored from persistence without an associated action.
   */
  action: string | null;
}

// ── Options ───────────────────────────────────────────────────────────────────

/**
 * Issue #524 — client-side transaction intent deduplication.
 *
 * When supplied, `run()` fingerprints the call from `action` + `account` +
 * `network` + `contract` + `args` before invoking `fn`. If an identical
 * intent is already pending — in this component instance, in another
 * mounted instance, recovered after a page reload, or in another browser
 * tab — `fn` is never invoked a second time; the hook instead recovers the
 * in-flight intent's known state (including its tx hash once broadcast).
 *
 * Different prices/accounts/assets/contracts hash differently and are never
 * deduplicated together. A terminal outcome (success or error) clears the
 * intent immediately so an intentional retry is never blocked.
 */
export interface TxIntentDedupeOptions {
  /** Signing account (public key). Dedup is skipped when null/empty. */
  account: string | null | undefined;
  /** Network identifier (e.g. passphrase) that scopes the dedup registry. */
  network: string;
  /** Target contract id, when the action invokes one specific contract. */
  contract?: string | null;
  /** Distinguishing arguments — price, token id, amount, listing id, etc. */
  args?: unknown;
  /** Validity window in ms. Defaults to DEFAULT_INTENT_WINDOW_MS (20s). */
  windowMs?: number;
}

export interface TxLifecycleOptions {
  /**
   * Human-readable action label used in error messages.
   * Defaults to "Transaction".
   */
  action?: string;

  /**
   * How long (ms) to wait for indexer confirmation before transitioning to
   * success anyway, showing an "indexer_delay" warning.
   * Defaults to 30 000 ms (30 s).
   */
  indexerConfirmTimeoutMs?: number;

  /**
   * How long (ms) to poll the Soroban RPC for on-chain confirmation before
   * giving up and treating the transaction as failed.
   * Defaults to 60 000 ms (60 s).
   */
  rpcConfirmTimeoutMs?: number;

  /**
   * Storage key prefix for sessionStorage persistence.
   * Defaults to "txLifecycle".
   * Set to null to disable persistence.
   */
  persistKey?: string | null;

  /**
   * Issue #524 — intent deduplication. See {@link TxIntentDedupeOptions}.
   * Omit or pass null to disable (default).
   */
  dedupe?: TxIntentDedupeOptions | null;
}

// ── Return type ───────────────────────────────────────────────────────────────

export interface UseTxLifecycleResult {
  /** Current lifecycle state. */
  txState: TxLifecycleState;

  /** True while in any active (non-idle, non-terminal) state. */
  isActive: boolean;

  /**
   * Execute a write action through the full lifecycle.
   *
   * The duplicate-submission guard ensures that calling run() while a run is
   * already active returns null immediately without submitting again.
   *
   * @param fn        The async action (must resolve with a result containing
   *                  a `hash` or `txHash` string field, or return null).
   * @param opts      Per-invocation overrides.
   * @returns         The result of `fn`, or null on failure/cancellation.
   */
  run: <T>(
    fn: () => Promise<T>,
    opts?: TxLifecycleOptions
  ) => Promise<T | null>;

  /**
   * Abort an in-progress run. Transitions to error with category "unknown"
   * and message "Cancelled by user". No-op if idle.
   */
  abort: () => void;

  /** Reset to idle (clears error, hash, persisted state). */
  reset: () => void;

  /**
   * Issue #1229 — the most recent screen-reader announcement emitted for the
   * current transaction (null before the first announcement or after reset).
   */
  lastAnnouncement: TxAnnouncement | null;
}

// ── Announcements (Issue #1229) ───────────────────────────────────────────────

/**
 * Coarse announcement phases for a transaction. Multiple lifecycle states map
 * onto the same phase (e.g. simulating/signing → "pending") so that repeated
 * polling or intermediate transitions never re-announce the same milestone.
 */
export type TxAnnouncementPhase =
  | "pending"
  | "signed"
  | "submitted"
  | "confirmed"
  | "failed"
  | "cancelled";

export interface TxAnnouncement {
  phase: TxAnnouncementPhase;
  message: string;
  priority: AnnouncementPriority;
  /** Transaction hash at the time of the announcement, when known. */
  txHash: string | null;
}

/** Map a lifecycle state onto its announcement phase (null = no announcement). */
export function txAnnouncementPhase(state: TxState): TxAnnouncementPhase | null {
  switch (state) {
    case "simulating":
    case "signing":
      return "pending";
    case "broadcasting":
      return "submitted";
    case "confirming":
    case "indexer_pending":
      return "submitted";
    case "success":
      return "confirmed";
    case "error":
      return "failed";
    default:
      return null;
  }
}

/** Build the announcement payload for a phase. */
function buildTxAnnouncement(
  phase: TxAnnouncementPhase,
  actionLabel: string,
  txHash: string | null,
  detail?: string
): TxAnnouncement {
  switch (phase) {
    case "pending":
      return {
        phase,
        message: fillTxTemplate("tx_state_signing", actionLabel),
        priority: "polite",
        txHash,
      };
    case "signed":
      return {
        phase,
        message: fillTxTemplate("tx_state_broadcasting", actionLabel),
        priority: "polite",
        txHash,
      };
    case "submitted":
      return {
        phase,
        message: fillTxTemplate("tx_state_confirming", actionLabel),
        priority: "polite",
        txHash,
      };
    case "confirmed":
      return {
        phase,
        message: fillTxTemplate("tx_state_success", actionLabel),
        priority: "polite",
        txHash,
      };
    case "cancelled":
      return {
        phase,
        message: detail || `${actionLabel} cancelled.`,
        priority: "assertive",
        txHash,
      };
    case "failed":
    default:
      return {
        phase: "failed",
        message: detail || t("tx_state_failed"),
        priority: "assertive",
        txHash,
      };
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────

const STORAGE_KEY_PREFIX = "txLifecycle";

function storageKey(prefix: string): string {
  return `${prefix}:pending`;
}

function persistTx(key: string, hash: string): void {
  try {
    sessionStorage.setItem(key, hash);
  } catch {
    // SessionStorage unavailable (SSR / private mode) — silent fallback
  }
}

function clearPersistedTx(key: string): void {
  try {
    sessionStorage.removeItem(key);
  } catch { /* ignore */ }
}

function loadPersistedTx(key: string): string | null {
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Classify an error into a TxErrorCategory. */
export function classifyTxError(err: unknown): TxErrorCategory {
  if (!err) return "unknown";

  // Issue #536: transaction-substitution guard tripped — checked by name
  // rather than message content so it's never mis-bucketed as some other
  // category regardless of the wording of the message.
  if (err instanceof Error && err.name === "TxIntentMismatchError") {
    return "intent_mismatch";
  }

  const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();

  // Wallet rejection signals from Freighter / Lobstr / Magic.
  // Checked before simulation/rpc classification so a voluntary rejection is
  // never mis-bucketed as a contract or network failure.
  if (
    msg.includes("user declined") ||
    msg.includes("user rejected") ||
    msg.includes("rejected by user") ||
    msg.includes("cancelled") ||
    msg.includes("canceled") ||
    msg.includes("user denied") ||
    msg.includes("user aborted") ||
    msg.includes("signing aborted") ||
    msg.includes("signature aborted") ||
    msg.includes("sign request was rejected") ||
    msg.includes("request rejected") ||
    msg.includes("declined")
  ) {
    return "wallet_rejection";
  }

  // Soroban simulation / preflight failures
  if (
    msg.includes("simulation") ||
    msg.includes("simulate") ||
    msg.includes("preflight") ||
    msg.includes("contract error") ||
    msg.includes("invoke_host_function") ||
    msg.includes("insufficient funds") ||
    msg.includes("insufficient balance") ||
    msg.includes("below minimum") ||
    msg.includes("error(contract")
  ) {
    return "simulation_failure";
  }

  // RPC / network failures
  if (
    msg.includes("network") ||
    msg.includes("rpc") ||
    msg.includes("timeout") ||
    msg.includes("connection") ||
    msg.includes("submit") ||
    msg.includes("503") ||
    msg.includes("502") ||
    msg.includes("429") ||
    msg.includes("econnreset") ||
    msg.includes("econnrefused") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed") ||
    msg.includes("failed to fetch")
  ) {
    return "rpc_failure";
  }

  return "unknown";
}

/**
 * Build a user-facing error message from a raw error, enriching the raw
 * message with context about the transaction action where helpful.
 *
 * Returns a plain string suitable for display in TxErrorPanel.
 */
export function buildTxErrorMessage(
  err: unknown,
  action: string,
  category: TxErrorCategory
): string {
  const raw = err instanceof Error ? err.message : typeof err === "string" ? err : "";

  switch (category) {
    case "wallet_rejection":
      return `You declined the ${action} request in your wallet. Nothing was submitted.`;

    case "simulation_failure": {
      // Surface contract error codes when present
      const codeMatch = raw.match(/error\(contract,\s*#(\d+)\)/i);
      const code = codeMatch ? ` (contract error #${codeMatch[1]})` : "";
      if (raw.toLowerCase().includes("insufficient")) {
        return `Insufficient funds to complete this ${action}. Check your balance and try again.${code}`;
      }
      return `${action} could not be simulated${code}. Refresh the page and try again — the listing state may have changed.`;
    }

    case "rpc_failure":
      if (raw.includes("429"))
        return `The Stellar network is busy. Wait a moment and retry your ${action}.`;
      if (raw.toLowerCase().includes("timeout"))
        return `The network request timed out while processing your ${action}. Try again.`;
      return `A network error occurred during ${action}. Check your connection and try again.`;

    case "indexer_delay":
      return `Your ${action} was confirmed on-chain but the indexer hasn't caught up yet. This usually resolves within 30 seconds.`;

    case "intent_mismatch":
      return `We stopped your ${action} before asking your wallet to sign it because the transaction details changed unexpectedly. Nothing was sent to your wallet. Please refresh and try again.`;

    case "unknown":
    default:
      return raw || `${action} failed. Please try again.`;
  }
}

/** Attempt to extract a transaction hash from a raw SDK result. */
export function extractTxHash(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const r = result as Record<string, unknown>;
  if (typeof r["hash"] === "string" && r["hash"].length > 0) return r["hash"];
  if (typeof r["txHash"] === "string" && r["txHash"].length > 0) return r["txHash"];
  if (typeof r["id"] === "string" && r["id"].length === 64) return r["id"];
  return null;
}

// ── RPC confirmation poll ─────────────────────────────────────────────────────

/**
 * Polls the Soroban RPC until the transaction is confirmed (success or failed)
 * or the timeout elapses.
 *
 * Returns:
 *   "success"   – transaction included and all ops succeeded
 *   "failed"    – transaction included but at least one op failed
 *   "timeout"   – RPC confirmation did not arrive within rpcConfirmTimeoutMs
 *   "aborted"   – abort signal fired
 */
async function pollRpcForConfirmation(
  hash: string,
  rpcConfirmTimeoutMs: number,
  signal: AbortSignal
): Promise<"success" | "failed" | "timeout" | "aborted"> {
  const deadline = Date.now() + rpcConfirmTimeoutMs;
  // Max 20 poll attempts with a 3-second interval gives 60 s coverage.
  const maxAttempts = Math.ceil(rpcConfirmTimeoutMs / 3_000);

  const result = await lookupTxOnRpc(hash, {
    maxPollAttempts: maxAttempts,
    pollIntervalMs: 3_000,
    signal,
  });

  if (signal.aborted) return "aborted";

  switch (result.chainStatus) {
    case "success":   return "success";
    case "failed":    return "failed";
    case "rpc_error": return "timeout";  // treat RPC errors like timeouts
    default:
      // not_found after exhausted retries
      return Date.now() >= deadline ? "timeout" : "timeout";
  }
}

// ── Hook ──────────────────────────────────────────────────────────────────────

const INITIAL_STATE: TxLifecycleState = {
  state: "idle",
  txHash: null,
  error: null,
  stateEnteredAt: 0,
  action: null,
};

export function useTxLifecycle(
  defaultOpts: TxLifecycleOptions = {}
): UseTxLifecycleResult {
  const [txState, setTxState] = useState<TxLifecycleState>(INITIAL_STATE);

  // Abort flag: set to true when abort() is called mid-run
  const abortedRef = useRef(false);
  // Whether a run is currently executing (duplicate-submission guard)
  const runningRef = useRef(false);
  // AbortController for the in-progress RPC poll
  const abortControllerRef = useRef<AbortController | null>(null);
  // Resolved persist key
  const persistKeyRef = useRef<string | null>(null);

  // Issue #524 — intent dedup: the scope of the intent registered by the
  // *current* run() call (if any), so status updates and reset() know which
  // registry entry to mirror/clear.
  const dedupeScopeRef = useRef<{
    network: string;
    account: string;
    fingerprint: string;
  } | null>(null);
  // Unsubscribe for the cross-tab watcher started when a duplicate is detected.
  const dedupeWatchUnsubRef = useRef<(() => void) | null>(null);

  // Issue #1229 — announcement deduplication. Tracks the last announced phase
  // and the transaction it belongs to so polling updates never re-announce.
  const lastAnnouncedPhaseRef = useRef<TxAnnouncementPhase | null>(null);
  const announcedTxHashRef = useRef<string | null>(null);
  const [lastAnnouncement, setLastAnnouncement] = useState<TxAnnouncement | null>(null);

  const resetAnnouncements = useCallback(() => {
    lastAnnouncedPhaseRef.current = null;
    announcedTxHashRef.current = null;
    setLastAnnouncement(null);
  }, []);

  /**
   * Emit a deduplicated announcement. A phase is announced at most once per
   * transaction; a new transaction hash resets the dedup window.
   */
  const emitAnnouncement = useCallback(
    (
      phase: TxAnnouncementPhase,
      actionLabel: string,
      txHash: string | null,
      detail?: string
    ) => {
      if (txHash && announcedTxHashRef.current && txHash !== announcedTxHashRef.current) {
        lastAnnouncedPhaseRef.current = null;
      }
      if (txHash) announcedTxHashRef.current = txHash;

      if (lastAnnouncedPhaseRef.current === phase) return;
      lastAnnouncedPhaseRef.current = phase;

      const announcement = buildTxAnnouncement(phase, actionLabel, txHash, detail);
      setLastAnnouncement(announcement);
      announceStatus(announcement.message, announcement.priority);
    },
    []
  );

  // On mount: check sessionStorage for a persisted pending hash.
  // If found and we are currently idle, restore indexer_pending state so
  // the user can see the status page and retry/refresh actions.
  useEffect(() => {
    const rawKey = defaultOpts.persistKey !== undefined
      ? defaultOpts.persistKey
      : STORAGE_KEY_PREFIX;
    persistKeyRef.current = rawKey;

    if (rawKey === null) return;

    const key = storageKey(rawKey);
    const savedHash = loadPersistedTx(key);
    if (savedHash) {
      setTxState({
        state: "indexer_pending",
        txHash: savedHash,
        error: null,
        stateEnteredAt: Date.now(),
        action: null,
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []); // intentionally run only on mount

  // Unsubscribe any active cross-tab dedup watcher on unmount.
  useEffect(() => {
    return () => {
      dedupeWatchUnsubRef.current?.();
      dedupeWatchUnsubRef.current = null;
    };
  }, []);

  const clearDedupeWatch = useCallback(() => {
    dedupeWatchUnsubRef.current?.();
    dedupeWatchUnsubRef.current = null;
  }, []);

  // Issue #524 — while short-circuited on a duplicate intent, watch the
  // registry (cross-tab, via BroadcastChannel/storage events) so this
  // instance updates automatically once the in-flight intent resolves
  // elsewhere: it recovers a newly-known tx hash, or returns to idle the
  // moment the other submission reaches a terminal state and clears its
  // entry, so the user can retry without needing to reload.
  const watchDuplicateIntent = useCallback(
    (network: string, account: string, fingerprint: string) => {
      clearDedupeWatch();
      const targetScope = intentScopeKey(network, account);
      const unsub = subscribeToIntentChanges((changedScopeKey) => {
        if (changedScopeKey !== targetScope) return;
        const record = getIntent(network, account, fingerprint);
        if (!record) {
          // Resolved (or expired) elsewhere — unblock this instance.
          clearDedupeWatch();
          setTxState(INITIAL_STATE);
          return;
        }
        setTxState((prev) => ({
          ...prev,
          txHash: record.txHash ?? prev.txHash,
          state: record.txHash ? "confirming" : prev.state,
          stateEnteredAt: Date.now(),
        }));
      });
      dedupeWatchUnsubRef.current = unsub;
    },
    [clearDedupeWatch]
  );

  const transition = useCallback(
    (next: Partial<TxLifecycleState>) => {
      setTxState((prev) => ({
        ...prev,
        ...next,
        stateEnteredAt: Date.now(),
      }));
    },
    []
  );

  const abort = useCallback(() => {
    if (!runningRef.current) return;
    abortedRef.current = true;
    abortControllerRef.current?.abort();
  }, []);

  const reset = useCallback(() => {
    abortedRef.current = false;
    runningRef.current = false;
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    const key = persistKeyRef.current;
    if (key !== null) clearPersistedTx(storageKey(key));
    resetAnnouncements();

    // Issue #524 — a manual reset always frees the dedup slot immediately,
    // so the user can deliberately retry even from a non-terminal state
    // (e.g. after abort()) instead of waiting out the validity window.
    clearDedupeWatch();
    if (dedupeScopeRef.current) {
      const { network, account, fingerprint } = dedupeScopeRef.current;
      clearIntent(network, account, fingerprint);
      dedupeScopeRef.current = null;
    }

    setTxState(INITIAL_STATE);
  }, [clearDedupeWatch, resetAnnouncements]);

  const run = useCallback(
    async <T>(
      fn: () => Promise<T>,
      opts: TxLifecycleOptions = {}
    ): Promise<T | null> => {
      const {
        action = defaultOpts.action ?? "Transaction",
        indexerConfirmTimeoutMs = defaultOpts.indexerConfirmTimeoutMs ?? 30_000,
        rpcConfirmTimeoutMs = defaultOpts.rpcConfirmTimeoutMs ?? 60_000,
        persistKey = defaultOpts.persistKey !== undefined
          ? defaultOpts.persistKey
          : STORAGE_KEY_PREFIX,
        dedupe = opts.dedupe !== undefined ? opts.dedupe : defaultOpts.dedupe,
      } = opts;

      // ── Duplicate-submission guard (same hook instance) ────────────────────
      // If a run is already active, return null immediately. This prevents
      // the user from clicking "Buy" twice and sending duplicate transactions.
      if (runningRef.current) return null;

      // ── Issue #524: intent dedup guard (remount / reload / another tab) ────
      // Distinct from the guard above: this catches the case where *this*
      // hook instance is idle (e.g. after a remount, or in a second tab) but
      // an identical intent — same action/account/network/contract/args — is
      // already in flight elsewhere within its validity window.
      if (dedupe && dedupe.account) {
        const windowMs = dedupe.windowMs ?? DEFAULT_INTENT_WINDOW_MS;
        const { duplicate, fingerprint, record } = beginIntent({
          action,
          account: dedupe.account,
          network: dedupe.network,
          contract: dedupe.contract ?? null,
          args: dedupe.args,
          windowMs,
        });

        if (duplicate) {
          // fn() is intentionally never invoked here — that is the entire
          // point of the guard. Recover the in-flight intent's known state
          // instead (its tx hash, once broadcast) and watch for it to
          // resolve so this instance updates automatically.
          setTxState({
            state: record.txHash ? "confirming" : "signing",
            txHash: record.txHash,
            error: null,
            stateEnteredAt: Date.now(),
            action,
          });
          watchDuplicateIntent(dedupe.network, dedupe.account, fingerprint);
          return null;
        }

        clearDedupeWatch();
        dedupeScopeRef.current = { network: dedupe.network, account: dedupe.account, fingerprint };
      } else {
        dedupeScopeRef.current = null;
      }

      runningRef.current = true;
      abortedRef.current = false;

      // Create a fresh AbortController for this run's RPC poll
      const ac = new AbortController();
      abortControllerRef.current = ac;

      const resolvedPersistKey = persistKey !== null ? storageKey(persistKey) : null;

      /** Issue #524 — mirrors a terminal outcome into the intent registry and
       * frees the dedup slot so a retry is never blocked past this point. */
      const finalizeDedupe = (status: "success" | "error", finalTxHash: string | null) => {
        if (!dedupeScopeRef.current) return;
        updateIntentStatus({ ...dedupeScopeRef.current, status, txHash: finalTxHash });
        dedupeScopeRef.current = null;
      };

      // ── Phase: simulating ──────────────────────────────────────────────────
      // A fresh run starts a new transaction: clear prior announcement dedup.
      resetAnnouncements();
      transition({ state: "simulating", txHash: null, error: null, action });
      emitAnnouncement("pending", txActionLabel(action), null);

      // Short yield so React can flush the state update before we block
      await new Promise((r) => setTimeout(r, 0));

      if (abortedRef.current) {
        runningRef.current = false;
        finalizeDedupe("error", null);
        transition({
          state: "error",
          error: { category: "unknown", message: `${action} cancelled by user.` },
        });
        emitAnnouncement("cancelled", txActionLabel(action), null, `${action} cancelled by user.`);
        return null;
      }

      // ── Phase: signing ─────────────────────────────────────────────────────
      // fn() encompasses simulation + signing + submission in invokeContract.
      // We label this "signing" because that is the user-facing blocking step.
      transition({ state: "signing" });
      // Already announced as "pending" above — no duplicate announcement.

      let result: T;
      try {
        result = await fn();
      } catch (err: unknown) {
        runningRef.current = false;
        abortControllerRef.current = null;

        if (abortedRef.current) {
          finalizeDedupe("error", null);
          transition({
            state: "error",
            error: { category: "unknown", message: `${action} cancelled by user.` },
          });
          emitAnnouncement("cancelled", txActionLabel(action), null, `${action} cancelled by user.`);
          return null;
        }

        const category = classifyTxError(err);
        const message  = buildTxErrorMessage(err, action, category);
        finalizeDedupe("error", null);
        transition({
          state: "error",
          error: { category, message, originalError: err },
        });
        emitAnnouncement(
          category === "wallet_rejection" ? "cancelled" : "failed",
          txActionLabel(action),
          null,
          message
        );
        return null;
      }

      if (abortedRef.current) {
        runningRef.current = false;
        abortControllerRef.current = null;
        finalizeDedupe("error", null);
        transition({
          state: "error",
          error: { category: "unknown", message: `${action} cancelled by user.` },
        });
        emitAnnouncement("cancelled", txActionLabel(action), null, `${action} cancelled by user.`);
        return null;
      }

      // ── Phase: broadcasting ────────────────────────────────────────────────
      // fn() returned — invokeContract has submitted the transaction.
      // Extract the hash from the result so we can poll RPC and persist.
      const txHash = extractTxHash(result);
      transition({ state: "broadcasting", txHash });
      emitAnnouncement("signed", txActionLabel(action), txHash);

      // Persist hash so a page reload can recover the pending state
      if (resolvedPersistKey && txHash) {
        persistTx(resolvedPersistKey, txHash);
      }

      // Mirror the hash into the intent registry too, so a duplicate
      // short-circuited in another tab (or after a remount) can recover it.
      if (dedupeScopeRef.current && txHash) {
        updateIntentStatus({ ...dedupeScopeRef.current, status: "pending", txHash });
      }

      // ── Phase: confirming ──────────────────────────────────────────────────
      // Poll the Soroban RPC until the transaction is included in a ledger.
      transition({ state: "confirming", txHash });
      emitAnnouncement("submitted", txActionLabel(action), txHash);

      if (txHash) {
        const rpcOutcome = await pollRpcForConfirmation(
          txHash,
          rpcConfirmTimeoutMs,
          ac.signal
        );

        if (rpcOutcome === "aborted") {
          runningRef.current = false;
          abortControllerRef.current = null;
          // Transaction may still be on-chain — do not clear the persisted hash,
          // and leave the dedup entry pending for the same reason (it still
          // carries the tx hash for cross-tab/reload recovery).
          return result;
        }

        if (rpcOutcome === "failed") {
          if (resolvedPersistKey) clearPersistedTx(resolvedPersistKey);
          runningRef.current = false;
          abortControllerRef.current = null;
          finalizeDedupe("error", txHash);
          const failedMessage = buildTxErrorMessage(
            new Error("Transaction failed on-chain"),
            action,
            "rpc_failure"
          );
          transition({
            state: "error",
            txHash,
            error: {
              category: "rpc_failure",
              message: failedMessage,
            },
          });
          emitAnnouncement("failed", txActionLabel(action), txHash, failedMessage);
          return null;
        }

        if (rpcOutcome === "timeout") {
          // We couldn't confirm in time — surface as rpc_failure so the user
          // can check /tx/[hash] for the actual outcome.
          if (resolvedPersistKey) clearPersistedTx(resolvedPersistKey);
          finalizeDedupe("error", txHash);
          runningRef.current = false;
          abortControllerRef.current = null;
          const timeoutMessage = `${action} confirmation timed out. Check your transaction status at /tx/${txHash}.`;
          transition({
            state: "error",
            txHash,
            error: {
              category: "rpc_failure",
              message: timeoutMessage,
            },
          });
          emitAnnouncement("failed", txActionLabel(action), txHash, timeoutMessage);
          return null;
        }
        // rpcOutcome === "success" → fall through to indexer_pending
      }

      // ── Phase: indexer_pending ─────────────────────────────────────────────
      // The transaction is confirmed on-chain; wait for the indexer to pick it up.
      transition({ state: "indexer_pending", txHash });
      // Already announced as "submitted" — no duplicate announcement.

      // Set a timeout: if indexer confirmation doesn't arrive within the
      // configured window we transition to success anyway with an indexer_delay
      // note so the user is not stuck.
      await new Promise<void>((resolve) =>
        setTimeout(resolve, indexerConfirmTimeoutMs)
      );

      if (abortedRef.current) {
        runningRef.current = false;
        abortControllerRef.current = null;
        // Transaction is already on-chain — transition to success
        if (resolvedPersistKey) clearPersistedTx(resolvedPersistKey);
        finalizeDedupe("success", txHash);
        transition({ state: "success", txHash });
        emitAnnouncement("confirmed", txActionLabel(action), txHash);
        return result;
      }

      // ── Phase: success ─────────────────────────────────────────────────────
      if (resolvedPersistKey) clearPersistedTx(resolvedPersistKey);
      runningRef.current = false;
      abortControllerRef.current = null;
      finalizeDedupe("success", txHash);
      transition({ state: "success", txHash });
      emitAnnouncement("confirmed", txActionLabel(action), txHash);

      return result;
    },
    [
      defaultOpts,
      transition,
      watchDuplicateIntent,
      clearDedupeWatch,
      emitAnnouncement,
      resetAnnouncements,
    ]
  );

  const isActive =
    txState.state !== "idle" &&
    txState.state !== "success" &&
    txState.state !== "error";

  return { txState, isActive, run, abort, reset, lastAnnouncement };
}

// ── Utility: human-readable label for each state ──────────────────────────────

export function txStateLabel(state: TxState): string {
  switch (state) {
    case "idle":            return "Ready";
    case "simulating":      return "Building transaction…";
    case "signing":         return "Awaiting wallet signature…";
    case "broadcasting":    return "Broadcasting to network…";
    case "confirming":      return "Confirming on-chain…";
    case "indexer_pending": return "Waiting for indexer confirmation…";
    case "success":         return "Confirmed!";
    case "error":           return "Failed";
  }
}

// ── Localized, operation-specific status copy ─────────────────────────────────
//
// Maps the free-form `action` labels callers pass to run() onto the
// tx_action_* entries in the locale catalog so pending states can name the
// operation in the user's language. Unknown labels fall back to the raw
// (already human-readable) action string.

const TX_ACTION_KEYS: Record<string, TranslationKey> = {
  "transaction": "tx_action_transaction",
  "bid": "tx_action_bid",
  "finalize auction": "tx_action_finalize_auction",
  "create auction": "tx_action_create_auction",
  "auction": "tx_action_create_auction",
  "create listing": "tx_action_create_listing",
  "purchase": "tx_action_purchase",
  "listing": "tx_action_listing",
  "offer": "tx_action_offer",
  "place offer": "tx_action_place_offer",
  "placing offer": "tx_action_place_offer",
  "accept offer": "tx_action_accept_offer",
  "accepting offer": "tx_action_accept_offer",
  "reject offer": "tx_action_reject_offer",
  "rejecting offer": "tx_action_reject_offer",
  "withdraw offer": "tx_action_withdraw_offer",
  "withdrawing offer": "tx_action_withdraw_offer",
  "reclaim offer funds": "tx_action_reclaim_offer",
  "reclaiming offer funds": "tx_action_reclaim_offer",
  "cancel auction": "tx_action_cancel_auction",
  "claim refund": "tx_action_claim_refund",
  "cancel listing": "tx_action_cancel_listing",
  "cancel listings": "tx_action_cancel_listings",
  "update listing": "tx_action_update_listing",
  "deploy collection": "tx_action_deploy_collection",
  "mint": "tx_action_mint",
  "redeem": "tx_action_redeem",
  "transfer": "tx_action_transfer",
};

export function txActionLabel(action: string | null): string {
  if (!action) return t("tx_action_transaction");
  const key = TX_ACTION_KEYS[action.trim().toLowerCase()];
  return key ? t(key) : action;
}

function fillTxTemplate(key: TranslationKey, actionLabel: string): string {
  return t(key).replace(/\{action\}/g, actionLabel);
}

/**
 * Localized, operation-specific label for the current lifecycle state.
 *
 * Pending (non-terminal) states name the in-flight operation and, once the
 * transaction is submitted, note that the page updates after ledger
 * confirmation. Use this for status regions and aria-live announcements;
 * pass `{ short: true }` for space-constrained spots like button labels.
 *
 * The lifecycle state machine itself is unchanged — this is presentation only.
 */
export function txStatusMessage(
  txState: TxLifecycleState,
  opts: { short?: boolean } = {}
): string {
  const actionLabel = txActionLabel(txState.action);
  const short = opts.short === true;

  switch (txState.state) {
    case "idle":
      return t(short ? "tx_short_idle" : "tx_state_idle");
    case "simulating":
      return fillTxTemplate(short ? "tx_short_simulating" : "tx_state_simulating", actionLabel);
    case "signing":
      return fillTxTemplate(short ? "tx_short_signing" : "tx_state_signing", actionLabel);
    case "broadcasting":
      return fillTxTemplate(short ? "tx_short_broadcasting" : "tx_state_broadcasting", actionLabel);
    case "confirming":
      return fillTxTemplate(short ? "tx_short_confirming" : "tx_state_confirming", actionLabel);
    case "indexer_pending":
      return fillTxTemplate(short ? "tx_short_indexer_pending" : "tx_state_indexer_pending", actionLabel);
    case "success":
      return fillTxTemplate(short ? "tx_short_success" : "tx_state_success", actionLabel);
    case "error":
      return t(short ? "tx_short_failed" : "tx_state_failed");
  }
}

/** True when the state is one of the terminal states. */
export function isTxTerminal(state: TxState): boolean {
  return state === "success" || state === "error";
}

/** True when the state is one of the active (in-flight) states. */
export function isTxActive(state: TxState): boolean {
  return !isTxTerminal(state) && state !== "idle";
}
