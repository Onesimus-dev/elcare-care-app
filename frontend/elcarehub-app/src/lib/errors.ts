import { CONTRACT_ERROR_CATALOG } from "./contractErrors/catalog";

/**
 * Flat code → message map for the marketplace contract, derived from the
 * authoritative catalog in lib/contractErrors/catalog.ts so this file can't
 * silently drift out of sync with it (a prior hand-maintained copy of this
 * map had codes 22-24 mapped to the wrong messages after the contract's
 * error enum grew past 24 variants). New code should prefer
 * `decodeContractError` directly; this is kept for existing callers of
 * `getReadableErrorMessage` / `mapSorobanErrorMessage`.
 */
export const SOROBAN_ERROR_MESSAGES: Record<number, string> = Object.fromEntries(
  CONTRACT_ERROR_CATALOG.marketplace.map((def) => [def.code, def.message])
);

/**
 * Phrases that indicate the user cancelled signing in their wallet extension.
 * Checked case-insensitively against the raw error message string.
 */
const USER_REJECTION_PHRASES: string[] = [
  "user rejected",
  "user denied",
  "user cancelled",
  "user canceled",
  "rejected by user",
  "transaction was rejected",
  "sign request was rejected",
  "request rejected",
];

/**
 * Returns true when the error was caused by the user explicitly declining
 * the signing request in their wallet (Freighter, LOBSTR, etc.).
 */
export function isUserRejectionError(error: unknown): boolean {
  const msg =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  const lower = msg.toLowerCase();
  return USER_REJECTION_PHRASES.some((phrase) => lower.includes(phrase));
}

const CONTRACT_CODE_PATTERNS: RegExp[] = [
  /Error\(Contract,\s*#(\d+)\)/i,
  /Contract(?:Error)?[^\d#]*(?:#|code[:=\s])\s*(\d+)/i,
  /"contractCode"\s*:\s*(\d+)/i,
];

export function extractSorobanContractCode(raw: string): number | null {
  for (const pattern of CONTRACT_CODE_PATTERNS) {
    const match = raw.match(pattern);
    if (match?.[1]) {
      const parsed = Number.parseInt(match[1], 10);
      if (Number.isFinite(parsed)) {
        return parsed;
      }
    }
  }
  return null;
}

export function mapSorobanErrorMessage(raw: string): string | null {
  const code = extractSorobanContractCode(raw);
  if (code === null) return null;
  const mapped = SOROBAN_ERROR_MESSAGES[code];
  return mapped ? `${mapped} (code ${code})` : null;
}

/**
 * Default user-facing fallback message used by `getReadableErrorMessage` and
 * any UI component that needs a generic error string. Centralised here so
 * copy changes only need to happen in one place.
 */
export const DEFAULT_ERROR_MESSAGE = "Something went wrong. Please try again.";

export function getReadableErrorMessage(
  error: unknown,
  fallback = DEFAULT_ERROR_MESSAGE
): string {
  if (error instanceof Error) {
    const mapped = mapSorobanErrorMessage(error.message);
    return mapped ?? (error.message || fallback);
  }
  if (typeof error === "string") {
    const mapped = mapSorobanErrorMessage(error);
    return mapped ?? error;
  }
  return fallback;
}

/**
 * Returns true when the error represents a network-level failure — i.e. the
 * request never received an HTTP response (no connectivity, DNS failure, CORS
 * block, request timeout, etc.). Distinct from `isServerError`, which
 * indicates the server responded with a 5xx status.
 *
 * Only recognises Axios errors. All other values (plain Error, string,
 * unknown) return false.
 */
export function isNetworkError(err: unknown): boolean {
  return (
    isAxiosError(err) &&
    err.response === undefined &&
    err.request !== undefined
  );
}

/**
 * Returns true when the error is an Axios error with an HTTP response whose
 * status code is 500 or higher (server-side error). These warrant a "try
 * again later" UI message, distinct from network errors ("check your
 * connection") and 4xx client errors (actionable by the user).
 *
 * Only recognises Axios errors. All other values return false.
 */
export function isServerError(err: unknown): boolean {
  return isAxiosError(err) && (err.response?.status ?? 0) >= 500;
}

// ── Retry classification ──────────────────────────────────────

/**
 * How a caller should react to a failure.
 *
 * - `retriable`: the request definitely did not take effect, so it is safe to
 *   offer a retry action.
 * - `wait`: the failure is transient but the outcome is unknown or the server
 *   is temporarily unavailable; show a "try again later" message and avoid
 *   automatic resubmission.
 * - `do-not-resubmit`: the request may already have been accepted (or the
 *   failure is not recoverable by retrying); never offer a retry action and
 *   warn the user against duplicate submission.
 */
export type RetryCategory = "retriable" | "wait" | "do-not-resubmit";

/**
 * Optional context describing the transaction intent behind a failure. Used to
 * decide whether a retry is safe: a failure that occurs *after* a transaction
 * was submitted (or while its status is uncertain) must never be retried
 * blindly, because the transaction may already exist on-chain.
 */
export interface RetryContext {
  /** True when the transaction was already signed/submitted before failing. */
  submitted?: boolean;
  /** True when the transaction status could not be confirmed. */
  statusUncertain?: boolean;
  /** True when the failure happened while only reading/preparing (no submission). */
  readOnly?: boolean;
}

export interface RetryClassification {
  category: RetryCategory;
  /** True only when it is safe to show a retry action to the user. */
  canRetry: boolean;
  /** True when the UI must warn the user against duplicate submission. */
  warnDuplicateSubmission: boolean;
  /** User-facing copy appropriate for the category. */
  message: string;
}

export const RETRY_MESSAGES = {
  retriable:
    "The request didn't go through. You can safely try again.",
  wait: "The network is having trouble right now. Please wait a moment and try again later.",
  doNotResubmit:
    "We couldn't confirm whether your transaction was submitted. Do not resubmit — check your wallet or transaction history first to avoid a duplicate transaction.",
} as const;

/**
 * Classifies a failure into a retry category using the existing error-decoder
 * utilities (`isUserRejectionError`, `isNetworkError`, `isServerError`,
 * `extractSorobanContractCode`) plus optional transaction intent context.
 *
 * A retry action should only be shown when `canRetry` is true. When
 * `warnDuplicateSubmission` is true the UI must warn against resubmitting.
 */
export function classifyRetry(
  error: unknown,
  context: RetryContext = {}
): RetryClassification {
  const { submitted = false, statusUncertain = false, readOnly = false } = context;

  // User explicitly declined signing — nothing was submitted, safe to retry.
  if (isUserRejectionError(error)) {
    return {
      category: "retriable",
      canRetry: true,
      warnDuplicateSubmission: false,
      message: "You cancelled the request. You can try again when you're ready.",
    };
  }

  // A contract-level revert means the transaction was rejected on-chain and
  // did not take effect; it is safe to retry after fixing the cause.
  const rawMessage =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "";
  if (rawMessage && extractSorobanContractCode(rawMessage) !== null) {
    return {
      category: "retriable",
      canRetry: true,
      warnDuplicateSubmission: false,
      message: getReadableErrorMessage(error),
    };
  }

  // If the transaction may already exist, never offer a retry.
  if (submitted || statusUncertain) {
    return {
      category: "do-not-resubmit",
      canRetry: false,
      warnDuplicateSubmission: true,
      message: RETRY_MESSAGES.doNotResubmit,
    };
  }

  // Network failure with no submission yet: transient, wait and retry later.
  if (isNetworkError(error)) {
    if (readOnly) {
      return {
        category: "retriable",
        canRetry: true,
        warnDuplicateSubmission: false,
        message: RETRY_MESSAGES.retriable,
      };
    }
    return {
      category: "wait",
      canRetry: false,
      warnDuplicateSubmission: false,
      message: RETRY_MESSAGES.wait,
    };
  }

  // Server-side 5xx: transient, wait before retrying.
  if (isServerError(error)) {
    return {
      category: "wait",
      canRetry: false,
      warnDuplicateSubmission: false,
      message: RETRY_MESSAGES.wait,
    };
  }

  // 4xx client errors are actionable by the user and safe to retry.
  if (isAxiosError(error) && (error.response?.status ?? 0) >= 400) {
    return {
      category: "retriable",
      canRetry: true,
      warnDuplicateSubmission: false,
      message: getReadableErrorMessage(error),
    };
  }

  // Unknown failure: be conservative and avoid offering a retry.
  return {
    category: "wait",
    canRetry: false,
    warnDuplicateSubmission: false,
    message: RETRY_MESSAGES.wait,
  };
}

// ── Internal Axios type guard ─────────────────────────────────

/** Lightweight type guard that identifies Axios errors without importing axios. */
interface AxiosLikeError {
  isAxiosError: true;
  response?: { status: number };
  request?: unknown;
}

function isAxiosError(err: unknown): err is AxiosLikeError {
  return (
    typeof err === "object" &&
    err !== null &&
    (err as Record<string, unknown>).isAxiosError === true
  );
}

/**
 * Structured logger for React error boundaries.
 *
 * Call this inside a class component's `componentDidCatch` to produce a
 * consistent, searchable log entry that includes both the error details and
 * the React component stack. Using a centralised helper means every error
 * boundary in the app emits the same shape, making log aggregation and
 * alerting rules straightforward.
 *
 * @param error - The Error object caught by the boundary.
 * @param info  - The React ErrorInfo object containing `componentStack`.
 */
export function onErrorBoundary(
  error: Error,
  info: { componentStack: string }
): void {
  console.error("[ErrorBoundary]", {
    error: error.message,
    stack: error.stack,
    componentStack: info.componentStack,
  });
}
