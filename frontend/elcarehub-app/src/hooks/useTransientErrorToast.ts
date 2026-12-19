"use client";

import { useEffect, useRef } from "react";
import { useToast } from "@/components/ToastProvider";
import { getReadableErrorMessage } from "@/lib/errors";

export type TransientErrorCategory = "retriable" | "wait" | "do-not-resubmit";

export interface TransientErrorClassification {
  category: TransientErrorCategory;
  message: string;
  retryable: boolean;
  statusUncertain: boolean;
}

const RETRIABLE_PATTERNS = [
  /network/i,
  /timeout/i,
  /timed out/i,
  /failed to fetch/i,
  /econnrefused/i,
  /econnreset/i,
  /offline/i,
  /connection/i,
  /rate limit/i,
  /too many requests/i,
  /temporar/i,
  /unavailable/i,
];

const WAIT_PATTERNS = [
  /pending/i,
  /in progress/i,
  /processing/i,
  /confirming/i,
  /not yet/i,
  /wait/i,
  /still/i,
];

const DO_NOT_RESUBMIT_PATTERNS = [
  /already exists/i,
  /duplicate/i,
  /insufficient/i,
  /rejected/i,
  /denied/i,
  /unauthorized/i,
  /forbidden/i,
  /invalid/i,
  /not found/i,
  /expired/i,
  /cancelled/i,
  /canceled/i,
];

const UNCERTAIN_STATUS_PATTERNS = [
  /timeout/i,
  /timed out/i,
  /network/i,
  /failed to fetch/i,
  /connection/i,
  /unknown/i,
  /unconfirmed/i,
  /uncertain/i,
  /no response/i,
];

function matchesAny(value: string, patterns: RegExp[]): boolean {
  return patterns.some((pattern) => pattern.test(value));
}

export function classifyTransientError(
  error: string | null | undefined,
): TransientErrorClassification | null {
  if (!error) return null;

  const raw = String(error);
  const readable = getReadableErrorMessage(raw);
  const haystack = `${raw} ${readable}`;

  const statusUncertain = matchesAny(haystack, UNCERTAIN_STATUS_PATTERNS);

  if (matchesAny(haystack, DO_NOT_RESUBMIT_PATTERNS)) {
    return {
      category: "do-not-resubmit",
      message: readable,
      retryable: false,
      statusUncertain,
    };
  }

  if (matchesAny(haystack, WAIT_PATTERNS)) {
    return {
      category: "wait",
      message: readable,
      retryable: false,
      statusUncertain,
    };
  }

  if (matchesAny(haystack, RETRIABLE_PATTERNS)) {
    return {
      category: "retriable",
      message: readable,
      retryable: true,
      statusUncertain,
    };
  }

  return {
    category: statusUncertain ? "wait" : "do-not-resubmit",
    message: readable,
    retryable: false,
    statusUncertain,
  };
}

export function buildTransientErrorCopy(
  classification: TransientErrorClassification,
): string {
  const { category, message, statusUncertain } = classification;

  if (category === "retriable") {
    if (statusUncertain) {
      return `${message}. The transaction status is uncertain — check your history before retrying to avoid a duplicate submission.`;
    }
    return `${message}. You can safely retry.`;
  }

  if (category === "wait") {
    if (statusUncertain) {
      return `${message}. Please wait and check your transaction status before trying again — do not resubmit to avoid duplicates.`;
    }
    return `${message}. Please wait a moment before trying again.`;
  }

  if (statusUncertain) {
    return `${message}. Do not resubmit — the transaction may already exist. Check your history first.`;
  }
  return `${message}. This action cannot be retried as-is.`;
}

export function useTransientErrorToast(
  error: string | null,
  options?: { onRetry?: () => void },
) {
  const { pushToast } = useToast();
  const lastErrorRef = useRef<string | null>(null);
  const onRetryRef = useRef<(() => void) | undefined>(options?.onRetry);

  useEffect(() => {
    onRetryRef.current = options?.onRetry;
  }, [options?.onRetry]);

  useEffect(() => {
    if (!error) {
      lastErrorRef.current = null;
      return;
    }
    if (lastErrorRef.current === error) return;
    lastErrorRef.current = error;

    const classification = classifyTransientError(error);
    if (!classification) return;

    const copy = buildTransientErrorCopy(classification);
    const retryAction =
      classification.category === "retriable" && !classification.statusUncertain && onRetryRef.current
        ? { label: "Retry", onClick: () => onRetryRef.current?.() }
        : undefined;

    pushToast(copy, "error", retryAction ? { action: retryAction } : undefined);
  }, [error, pushToast]);
}