// ─────────────────────────────────────────────────────────────────────────────
// lib/listingWizardDraft.ts — sessionStorage-backed draft for the listing
// creation wizard (Issue #526)
//
// The wizard walks a creator through several steps (collection, ownership,
// quantity, pricing, royalties, expiry, review) before ever asking a wallet
// to sign. A page reload, an accidental back-navigation, or a failed
// transaction should never force the creator to re-enter all of that.
//
// This module persists exactly the fields needed to resume the form —
// nothing else. No private keys or wallet secrets ever pass through it:
// Freighter/Lobstr/Magic never expose those to the app in the first place,
// and the only "sensitive-ish" values here are public Stellar addresses
// (the collection address and recipient addresses), which are already
// public on-chain once a listing is created. Storage is scoped to
// `sessionStorage` (cleared when the tab closes) and keyed per connected
// wallet so switching wallets never leaks one creator's draft into
// another's session.
//
// Draft lifetime & behaviour (Issue #1242):
//   • Lifetime: stored in `sessionStorage`, so a draft survives page reloads
//     and back-navigation within the same tab, and is discarded automatically
//     when the tab closes. Drafts also expire after DRAFT_TTL_MS (24h) so a
//     stale form is never silently resurrected days later.
//   • Scope: keyed as `elcarehub:listing-wizard-draft:<publicKey>`, i.e. one
//     draft per connected wallet address. Switching wallets never exposes
//     another creator's draft.
//   • Sensitive fields: only public, non-signing form values are persisted
//     (addresses, quantities, prices, royalty splits, expiry choice). Private
//     keys, seed phrases, signed XDRs, transaction hashes, auth tokens and any
//     other signing material are never written — `sanitizeDraft` strips
//     anything outside the allow-list before persistence.
//   • Restore confirmation: `loadListingWizardDraft` returns a discriminated
//     result (`valid` | `expired` | `invalid` | `empty`) so the UI can ask the
//     creator to confirm restoring a saved draft, or show clear copy for
//     expired/corrupt data instead of silently pre-filling the form.
//   • Clear-draft behaviour: `clearListingWizardDraft` removes the entry for
//     the current wallet and is called on successful submit, on explicit
//     "Discard draft", and whenever a draft is found to be expired/invalid.
// ─────────────────────────────────────────────────────────────────────────────

export interface ListingDraftRecipient {
  address: string;
  /** Display percentage (0–100), NOT basis points. Converted at submit time. */
  percentage: number;
}

export type ExpiryOption = "none" | "1d" | "7d" | "30d" | "custom";

export interface ListingWizardDraft {
  step: number;
  collectionAddress: string;
  editionMode: "single" | "multi";
  nftTokenId: string;
  quantity: string;
  price: string;
  tokenAddress: string;
  recipients: ListingDraftRecipient[];
  expiryOption: ExpiryOption;
  customExpiry: string;
}

const DRAFT_KEY_PREFIX = "elcarehub:listing-wizard-draft";

/** Drafts older than this are treated as expired and discarded. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

/** Persisted envelope: the draft plus the metadata needed to validate it. */
interface StoredDraftEnvelope {
  version: number;
  savedAt: number;
  draft: ListingWizardDraft;
}

const DRAFT_VERSION = 1;

/** Fields that must never be persisted, even if accidentally passed in. */
const SENSITIVE_FIELD_PATTERN =
  /(private|secret|seed|mnemonic|passphrase|signature|signed|signedXdr|xdr|auth|token|password|key)/i;

function draftKey(publicKey: string): string {
  return `${DRAFT_KEY_PREFIX}:${publicKey}`;
}

function isSensitiveKey(key: string): boolean {
  // `tokenAddress` is a public contract address, not a secret — allow it.
  if (key === "tokenAddress") return false;
  return SENSITIVE_FIELD_PATTERN.test(key);
}

/**
 * Strip anything outside the draft allow-list (and any sensitive-looking
 * keys) so signing material can never reach storage.
 */
function sanitizeDraft(input: unknown): ListingWizardDraft | null {
  if (!input || typeof input !== "object") return null;
  const raw = input as Record<string, unknown>;
  const recipients: ListingDraftRecipient[] = Array.isArray(raw.recipients)
    ? raw.recipients
        .filter((r): r is Record<string, unknown> => !!r && typeof r === "object")
        .map((r) => ({
          address: typeof r.address === "string" ? r.address : "",
          percentage: typeof r.percentage === "number" ? r.percentage : Number(r.percentage) || 0,
        }))
    : [];

  const expiryOption: ExpiryOption =
    raw.expiryOption === "1d" ||
    raw.expiryOption === "7d" ||
    raw.expiryOption === "30d" ||
    raw.expiryOption === "custom"
      ? raw.expiryOption
      : "none";

  const draft: ListingWizardDraft = {
    step: typeof raw.step === "number" && Number.isFinite(raw.step) ? raw.step : 0,
    collectionAddress: typeof raw.collectionAddress === "string" ? raw.collectionAddress : "",
    editionMode: raw.editionMode === "multi" ? "multi" : "single",
    nftTokenId: typeof raw.nftTokenId === "string" ? raw.nftTokenId : "",
    quantity: typeof raw.quantity === "string" ? raw.quantity : "",
    price: typeof raw.price === "string" ? raw.price : "",
    tokenAddress: typeof raw.tokenAddress === "string" ? raw.tokenAddress : "",
    recipients,
    expiryOption,
    customExpiry: typeof raw.customExpiry === "string" ? raw.customExpiry : "",
  };

  // Defensive: drop any extra keys that slipped through (e.g. signing data).
  for (const key of Object.keys(raw)) {
    if (isSensitiveKey(key)) {
      delete (draft as unknown as Record<string, unknown>)[key];
    }
  }

  return draft;
}

/** Discriminated result so the UI can render appropriate copy. */
export type ListingDraftLoadResult =
  | { status: "valid"; draft: ListingWizardDraft; savedAt: number }
  | { status: "expired"; savedAt: number }
  | { status: "invalid" }
  | { status: "empty" };

function getSessionStorage(): Storage | null {
  try {
    if (typeof sessionStorage === "undefined") return null;
    return sessionStorage;
  } catch {
    // Some environments (SSR, certain private-browsing modes) throw on access
    return null;
  }
}

export function loadListingWizardDraft(publicKey: string | null): ListingDraftLoadResult {
  const storage = getSessionStorage();
  if (!publicKey || !storage) return { status: "empty" };
  try {
    const raw = storage.getItem(draftKey(publicKey));
    if (!raw) return { status: "empty" };

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      clearListingWizardDraft(publicKey);
      return { status: "invalid" };
    }

    if (!parsed || typeof parsed !== "object") {
      clearListingWizardDraft(publicKey);
      return { status: "invalid" };
    }

    const envelope = parsed as Partial<StoredDraftEnvelope>;
    const savedAt = typeof envelope.savedAt === "number" ? envelope.savedAt : NaN;
    const draft = sanitizeDraft(envelope.draft);

    if (!draft || !Number.isFinite(savedAt) || envelope.version !== DRAFT_VERSION) {
      clearListingWizardDraft(publicKey);
      return { status: "invalid" };
    }

    if (Date.now() - savedAt > DRAFT_TTL_MS) {
      clearListingWizardDraft(publicKey);
      return { status: "expired", savedAt };
    }

    return { status: "valid", draft, savedAt };
  } catch {
    return { status: "invalid" };
  }
}

export function saveListingWizardDraft(publicKey: string, draft: ListingWizardDraft): void {
  const storage = getSessionStorage();
  if (!storage) return;
  const safeDraft = sanitizeDraft(draft);
  if (!safeDraft) return;
  try {
    const envelope: StoredDraftEnvelope = {
      version: DRAFT_VERSION,
      savedAt: Date.now(),
      draft: safeDraft,
    };
    storage.setItem(draftKey(publicKey), JSON.stringify(envelope));
  } catch {
    // Storage unavailable or quota exceeded — silently skip persistence,
    // the in-memory form state still works for the current page session.
  }
}

export function clearListingWizardDraft(publicKey: string | null): void {
  const storage = getSessionStorage();
  if (!publicKey || !storage) return;
  try {
    storage.removeItem(draftKey(publicKey));
  } catch {
    // ignore
  }
}

/** UI copy for expired or invalid drafts (Issue #1242). */
export const DRAFT_COPY = {
  restorePrompt:
    "We found a saved listing draft from this session. Restore it to pick up where you left off, or discard it to start fresh.",
  expired:
    "Your saved listing draft has expired and was cleared. Please re-enter your listing details.",
  invalid:
    "Your saved listing draft could not be read and was cleared. Please re-enter your listing details.",
  discarded: "Saved listing draft discarded.",
} as const;
