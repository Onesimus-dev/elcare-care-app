/**
 * Safe diagnostic payload creation and redaction for support requests.
 * 
 * This module ensures that diagnostic information shared with support does not
 * leak private keys, seed phrases, session tokens, or other credentials.
 * 
 * See: docs/guides/support-triage.md
 */

export interface DiagnosticPayload {
  type: 'transaction_failure' | 'wallet_connection_failure' | 'indexer_lag' | 'generic_error';
  timestamp: string;
  network: string;
  txHash?: string;
  publicAddress?: string;
  walletType?: string;
  errorCode?: string;
  errorMessage?: string;
  requestId?: string;
  userAgent: string;
  appVersion: string;
  route?: string;
}

export interface DiagnosticContext {
  txHash?: string;
  publicAddress?: string;
  walletType?: string;
  errorCode?: string;
  errorMessage?: string;
  requestId?: string;
  route?: string;
}

/**
 * Creates a safe diagnostic payload from transaction or wallet context.
 * 
 * This function explicitly includes ONLY safe-to-share fields and omits
 * private keys, seed phrases, session tokens, and credential-bearing URLs.
 * 
 * Safe fields:
 * - Transaction hash (public blockchain data)
 * - Public Stellar address (G... format)
 * - Error codes and messages
 * - Network identifier
 * - Wallet type (Freighter, LOBSTR, Magic.link)
 * - Request ID (application correlation)
 * 
 * @param context - Transaction or wallet context
 * @returns Safe diagnostic payload ready for clipboard or support submission
 */
export function createSafeDiagnostic(context: DiagnosticContext): DiagnosticPayload {
  return {
    type: 'transaction_failure',
    timestamp: new Date().toISOString(),
    network: process.env.NEXT_PUBLIC_STELLAR_NETWORK || 'unknown',
    txHash: context.txHash,
    publicAddress: context.publicAddress,
    walletType: context.walletType,
    errorCode: context.errorCode,
    errorMessage: context.errorMessage,
    requestId: context.requestId,
    route: context.route,
    userAgent: navigator.userAgent,
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION || 'unknown',
  };
}

/**
 * Copies a diagnostic payload to the user's clipboard as formatted JSON.
 * 
 * @param payload - Diagnostic payload to copy
 * @throws Error if clipboard API is not available or write fails
 */
export async function copyDiagnosticToClipboard(payload: DiagnosticPayload): Promise<void> {
  const formatted = JSON.stringify(payload, null, 2);
  await navigator.clipboard.writeText(formatted);
}

/**
 * Redacts private keys from a string for logging or display purposes.
 * 
 * This function replaces Stellar private keys (S...) with [REDACTED_PRIVATE_KEY].
 * 
 * @param input - String potentially containing private keys
 * @returns String with private keys redacted
 */
export function redactPrivateKeys(input: string): string {
  // Stellar private keys start with 'S' and are 56 characters (base32)
  return input.replace(/\bS[A-Z2-7]{55}\b/g, '[REDACTED_PRIVATE_KEY]');
}

/**
 * Redacts Magic.link API keys from a string for logging or display purposes.
 * 
 * @param input - String potentially containing Magic.link keys
 * @returns String with API keys redacted
 */
export function redactMagicApiKeys(input: string): string {
  // Magic.link publishable keys: pk_live_... or pk_test_...
  return input.replace(/\bpk_(live|test)_[a-zA-Z0-9]+/g, '[REDACTED_MAGIC_KEY]');
}

/**
 * Redacts Bearer tokens from a string for logging or display purposes.
 * 
 * @param input - String potentially containing Bearer tokens
 * @returns String with tokens redacted
 */
export function redactBearerTokens(input: string): string {
  return input.replace(/\bBearer\s+[a-zA-Z0-9._-]+/gi, 'Bearer [REDACTED_TOKEN]');
}

/**
 * Applies all redaction rules to a string.
 *
 * Use this for logging error messages or user-provided text that may
 * accidentally contain credentials.
 *
 * Time complexity: O(n) in input length (fixed count of linear regex passes).
 * Space complexity: O(n) for the redacted output string.
 *
 * @param input - String to redact
 * @returns Redacted string safe for logging or support
 */
export function redactSensitiveData(input: string): string {
  let redacted = input;
  redacted = redactPrivateKeys(redacted);
  redacted = redactMagicApiKeys(redacted);
  redacted = redactBearerTokens(redacted);
  redacted = redactAuthHeaders(redacted);
  redacted = redactSeedPhrases(redacted);
  redacted = redactEmails(redacted);
  return redacted;
}

// ── Additional redactors (Issue #1250) ────────────────────────────────────────

const AUTH_HEADER_REGEX =
  /\b(Authorization|Proxy-Authorization|X-Operator-Token|X-Admin-Token|X-API-Key|Cookie|Set-Cookie)\s*:\s*(?:(?:Bearer|Basic|Digest|Token|ApiKey)\s+)?[^\s\r\n;,]+(?:;\s*[^\s\r\n;,=]+=[^\s\r\n;,]+)*/gi;

const AUTH_QUERY_PARAM_REGEX =
  /([?&](?:operator_token|token|api_key|apikey|access_token|secret|auth|session)=)[^&\s#]+/gi;

const LABELED_SEED_PHRASE_REGEX =
  /\b((?:seed|mnemonic|recovery)(?:\s+phrase)?\s*[:=]\s*)([a-z]{3,8}(?:\s+[a-z]{3,8}){11,23})\b/gi;

const STANDALONE_SEED_PHRASE_REGEX =
  /(^|[\r\n"'])([a-z]{3,8}(?: [a-z]{3,8}){23}|[a-z]{3,8}(?: [a-z]{3,8}){20}|[a-z]{3,8}(?: [a-z]{3,8}){17}|[a-z]{3,8}(?: [a-z]{3,8}){14}|[a-z]{3,8}(?: [a-z]{3,8}){11})(?=$|[\r\n"'])/gm;

const EMAIL_REGEX =
  /\b[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}\b/g;

const STELLAR_TX_HASH_REGEX = /^[0-9a-fA-F]{64}$/;

/**
 * Redacts full authentication headers and credential-bearing query parameters.
 * Time: O(n), Space: O(n).
 */
export function redactAuthHeaders(input: string): string {
  return input
    .replace(AUTH_HEADER_REGEX, '$1: [REDACTED_AUTH_HEADER]')
    .replace(AUTH_QUERY_PARAM_REGEX, '$1[REDACTED]');
}

/**
 * Redacts 12-, 15-, 18-, 21-, or 24-word BIP-39 style seed/recovery phrases
 * (English wordlist words are 3–8 lowercase letters).
 * Matches explicitly labeled phrases or standalone valid-length lowercase phrases
 * to avoid corrupting normal error prose.
 * Time: O(n), Space: O(n).
 */
export function redactSeedPhrases(input: string): string {
  return input
    .replace(LABELED_SEED_PHRASE_REGEX, '$1[REDACTED_SEED_PHRASE]')
    .replace(STANDALONE_SEED_PHRASE_REGEX, '$1[REDACTED_SEED_PHRASE]');
}

/**
 * Redacts email addresses when not needed for triage.
 * Time: O(n), Space: O(n).
 */
export function redactEmails(input: string): string {
  return input.replace(EMAIL_REGEX, '[REDACTED_EMAIL]');
}

// ── Support Diagnostic Export Template (Issue #1250) ──────────────────────────

export const DIAGNOSTIC_EXPORT_SCHEMA_VERSION = 'elcarehub.diagnostic-export.v1' as const;

export const ALLOWED_DIAGNOSTIC_EXPORT_FIELDS = [
  'schemaVersion',
  'timestamp',
  'appVersion',
  'route',
  'network',
  'indexerStatus',
  'txHash',
  'errorCode',
  'errorMessage',
  'requestId',
  'walletType',
] as const;

export const PROHIBITED_DIAGNOSTIC_EXPORT_FIELDS = [
  'privateKey',
  'secretSeed',
  'seedPhrase',
  'mnemonic',
  'email',
  'authorizationHeader',
  'operatorToken',
  'adminToken',
  'apiKey',
  'sessionToken',
  'cookies',
  'rawUrlWithQuery',
  'walletExtensionState',
] as const;

export type IndexerDiagnosticHealthState = 'ok' | 'degraded' | 'down' | 'unknown';

export interface IndexerDiagnosticStatus {
  status: IndexerDiagnosticHealthState;
  lagLedgers?: number | null;
}

export interface SupportDiagnosticExport {
  schemaVersion: typeof DIAGNOSTIC_EXPORT_SCHEMA_VERSION;
  timestamp: string;
  appVersion: string;
  route: string;
  network: string;
  indexerStatus: IndexerDiagnosticStatus;
  txHash?: string;
  errorCode: string;
  errorMessage?: string;
  requestId?: string;
  walletType?: string;
}

export interface SupportDiagnosticExportInput {
  appVersion?: string;
  route?: string;
  network?: string;
  indexerStatus?: IndexerDiagnosticStatus | IndexerDiagnosticHealthState;
  txHash?: string;
  errorCode?: string;
  errorMessage?: string;
  requestId?: string;
  walletType?: string;
  timestamp?: string;
}

/**
 * Normalizes a route to pathname-only, stripping origin, query string, and hash
 * fragments so credential-bearing URL parameters are never exported.
 * Time: O(n), Space: O(n).
 */
export function sanitizeRoute(route?: string): string {
  if (!route || !route.trim()) return '/';
  const trimmed = route.trim();
  const queryOrHashIdx = trimmed.search(/[?#]/);
  const withoutQuery = queryOrHashIdx >= 0 ? trimmed.slice(0, queryOrHashIdx) : trimmed;

  if (/^https?:\/\//i.test(withoutQuery)) {
    try {
      const parsed = new URL(withoutQuery);
      return redactSensitiveData(parsed.pathname || '/');
    } catch {
      return '/';
    }
  }

  const normalized = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  return redactSensitiveData(normalized);
}

/**
 * Validates a Stellar transaction hash (64-character hex SHA-256 of tx XDR).
 * Rejects non-matching strings so accidentally pasted secret keys (S...) or
 * tokens cannot enter the export via the txHash field.
 * Time: O(1) bounded to 64 chars, Space: O(1).
 */
export function sanitizeTxHash(txHash?: string): string | undefined {
  if (!txHash) return undefined;
  const trimmed = txHash.trim();
  return STELLAR_TX_HASH_REGEX.test(trimmed) ? trimmed.toLowerCase() : undefined;
}

function normalizeIndexerStatus(
  input?: IndexerDiagnosticStatus | IndexerDiagnosticHealthState,
): IndexerDiagnosticStatus {
  if (!input) return { status: 'unknown' };
  if (typeof input === 'string') {
    return { status: input };
  }
  const normalized: IndexerDiagnosticStatus = { status: input.status };
  if (typeof input.lagLedgers === 'number' && Number.isFinite(input.lagLedgers) && input.lagLedgers >= 0) {
    normalized.lagLedgers = Math.trunc(input.lagLedgers);
  } else if (input.lagLedgers === null) {
    normalized.lagLedgers = null;
  }
  return normalized;
}

/**
 * Builds a schema-versioned, allowlist-only diagnostic export bundle for support.
 *
 * Only safe diagnostic fields are copied; every string field is sanitized via
 * `redactSensitiveData()`, query parameters are stripped from `route`, and
 * `txHash` is strictly validated as a 64-hex Stellar transaction hash.
 *
 * Time complexity: O(n) over total input string length.
 * Space complexity: O(n) for the constructed output object.
 */
export function createSupportDiagnosticExport(
  input: SupportDiagnosticExportInput,
): SupportDiagnosticExport {
  const bundle: SupportDiagnosticExport = {
    schemaVersion: DIAGNOSTIC_EXPORT_SCHEMA_VERSION,
    timestamp: input.timestamp ?? new Date().toISOString(),
    appVersion: redactSensitiveData(
      input.appVersion || process.env.NEXT_PUBLIC_APP_VERSION || 'unknown',
    ),
    route: sanitizeRoute(input.route),
    network: redactSensitiveData(
      input.network || process.env.NEXT_PUBLIC_STELLAR_NETWORK || 'unknown',
    ),
    indexerStatus: normalizeIndexerStatus(input.indexerStatus),
    errorCode: redactSensitiveData(input.errorCode?.trim() || 'UNKNOWN_ERROR'),
  };

  const validTxHash = sanitizeTxHash(input.txHash);
  if (validTxHash) {
    bundle.txHash = validTxHash;
  }
  if (input.errorMessage) {
    bundle.errorMessage = redactSensitiveData(input.errorMessage);
  }
  if (input.requestId) {
    bundle.requestId = redactSensitiveData(input.requestId);
  }
  if (input.walletType) {
    bundle.walletType = redactSensitiveData(input.walletType);
  }

  return bundle;
}
