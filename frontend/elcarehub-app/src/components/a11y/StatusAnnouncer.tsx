"use client";

// ─────────────────────────────────────────────────────────────
// components/a11y/StatusAnnouncer.tsx
//
// Visually-hidden live region for transaction/wallet dialogs.
// Mount one per dialog and pass the current human-readable status
// (e.g. "Awaiting signature…", "Purchase complete") so screen-reader
// users hear state changes that sighted users see as spinners,
// checkmarks, or color changes.
//
// Transaction lifecycle support:
//   - pending / signed / submitted  → polite announcements
//   - confirmed / failed / cancelled → assertive announcements
//   - Repeated identical messages (e.g. from polling) are deduplicated
//     so they are not re-announced.
// ─────────────────────────────────────────────────────────────

import { useEffect, useRef, useState } from "react";

export type TransactionStatus =
  | "pending"
  | "signed"
  | "submitted"
  | "confirmed"
  | "failed"
  | "cancelled";

const POLITE_STATUSES: ReadonlySet<TransactionStatus> = new Set<TransactionStatus>([
  "pending",
  "signed",
  "submitted",
]);

const ASSERTIVE_STATUSES: ReadonlySet<TransactionStatus> = new Set<TransactionStatus>([
  "confirmed",
  "failed",
  "cancelled",
]);

const DEFAULT_STATUS_MESSAGES: Record<TransactionStatus, string> = {
  pending: "Transaction pending.",
  signed: "Transaction signed.",
  submitted: "Transaction submitted. Waiting for confirmation.",
  confirmed: "Transaction confirmed.",
  failed: "Transaction failed.",
  cancelled: "Transaction cancelled.",
};

/** Returns the recommended politeness for a transaction lifecycle status. */
export function getPolitenessForStatus(status: TransactionStatus): "polite" | "assertive" {
  return ASSERTIVE_STATUSES.has(status) ? "assertive" : "polite";
}

/** Returns the default human-readable announcement for a transaction status. */
export function getDefaultStatusMessage(status: TransactionStatus): string {
  return DEFAULT_STATUS_MESSAGES[status];
}

interface StatusAnnouncerProps {
  /** Human-readable status message. Repeated identical values are not re-announced. */
  message?: string | null;
  /** Transaction lifecycle status; drives politeness and default messaging. */
  status?: TransactionStatus;
  /** "assertive" interrupts current speech — reserve for failures. */
  politeness?: "polite" | "assertive";
}

export function StatusAnnouncer({ message, status, politeness }: StatusAnnouncerProps) {
  const resolvedMessage =
    message ?? (status ? DEFAULT_STATUS_MESSAGES[status] : null);

  const resolvedPoliteness: "polite" | "assertive" =
    politeness ??
    (status
      ? getPolitenessForStatus(status)
      : resolvedMessage && /fail|error|cancel/i.test(resolvedMessage)
        ? "assertive"
        : "polite");

  // Track the last announced message so polling updates that do not change
  // the decisive state do not re-announce.
  const lastAnnouncedRef = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState<string>("");

  useEffect(() => {
    const next = resolvedMessage ?? null;

    if (next === lastAnnouncedRef.current) {
      return;
    }

    lastAnnouncedRef.current = next;

    if (next === null) {
      setAnnouncement("");
      return;
    }

    // Clear then set so screen readers reliably detect a change even when
    // the same text is announced again after an intervening state.
    setAnnouncement("");
    const timer = setTimeout(() => setAnnouncement(next), 50);
    return () => clearTimeout(timer);
  }, [resolvedMessage]);

  return (
    <div
      role="status"
      aria-live={resolvedPoliteness}
      aria-atomic="true"
      className="sr-only"
    >
      {announcement}
    </div>
  );
}

export default StatusAnnouncer;