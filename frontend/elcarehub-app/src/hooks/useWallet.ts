// ─────────────────────────────────────────────────────────────
// hooks/useWallet.ts — Freighter wallet connection state
// ─────────────────────────────────────────────────────────────

"use client";

import { isE2eMockChain } from "@/lib/e2e-chain-mock";
import { useE2eWallet } from "./useE2eWallet";
import { useFreighterWallet } from "./useFreighterWallet";

export type WalletStatus =
  | "NOT_INSTALLED"
  | "DISCONNECTED"
  | "CONNECTING"
  | "CONNECTED"
  | "WRONG_NETWORK";

/**
 * Persistence state for wallet preference / network settings.
 *
 * - "saved":   the selection has been persisted and confirmed.
 * - "pending": a save is in flight / confirmation is incomplete.
 * - "unsaved": the user has selected a value that is not persisted yet.
 */
export type WalletPreferenceStatus = "saved" | "pending" | "unsaved";

export interface WalletPreferenceState {
  status: WalletPreferenceStatus;
  /** Human-readable label suitable for badges/banners. */
  label: string;
  /** True when the current selection is not yet persisted. */
  hasUnsavedChanges: boolean;
  /** True while a save/confirmation is in flight. */
  isPending: boolean;
  /** True only once the selection is persisted and confirmed. */
  isSaved: boolean;
}

export const WALLET_PREFERENCE_LABELS: Record<WalletPreferenceStatus, string> = {
  saved: "Saved",
  pending: "Saving…",
  unsaved: "Unsaved changes",
};

/**
 * Build a preference state descriptor from a status value.
 * Preference-only changes never initiate on-chain transactions.
 */
export function getWalletPreferenceState(
  status: WalletPreferenceStatus,
): WalletPreferenceState {
  return {
    status,
    label: WALLET_PREFERENCE_LABELS[status],
    hasUnsavedChanges: status !== "saved",
    isPending: status === "pending",
    isSaved: status === "saved",
  };
}

export interface WalletState {
  publicKey: string | null;
  balance: string | null;
  isLoadingBalance: boolean;
  networkPassphrase: string | null;
  status: WalletStatus;
  isInstalled: boolean;
  isConnecting: boolean;
  isConnected: boolean;
  isWrongNetwork: boolean;
  error: string | null;
  connect: () => Promise<void>;
  disconnect: () => void;
  refresh: () => Promise<void>;
}

export function useWallet(): WalletState {
  const e2eWallet = useE2eWallet();
  const freighterWallet = useFreighterWallet();
  return isE2eMockChain() ? e2eWallet : freighterWallet;
}