# Support Triage & Diagnostic Collection Guide

This guide defines safe diagnostic collection for support requests, severity classification, escalation paths, and safe redaction practices to protect user credentials.

---

## Table of Contents

- [Overview](#overview)
- [Safe Diagnostic Collection](#safe-diagnostic-collection)
- [Support Request Template](#support-request-template)
- [Frontend Copy-Diagnostic Action](#frontend-copy-diagnostic-action)
- [Frontend Diagnostic Export Template](#frontend-diagnostic-export-template)
- [Severity Classification](#severity-classification)
- [Escalation Paths](#escalation-paths)
- [Transaction State Distinctions](#transaction-state-distinctions)
- [Runbook References](#runbook-references)

---

## Overview

Users experiencing transaction failures, wallet issues, indexer lag, or reorgs need support responses that are **accurate**, **safe**, and **actionable**. Support engineers must collect enough information to investigate without requesting secrets like private keys, seed phrases, or credential-bearing URLs.

**Core principles:**
1. **Never ask users for private keys or seed phrases.**
2. **Collect stable identifiers:** transaction hash, public address, request ID, network, timestamp.
3. **Provide clear state distinctions:** pending vs. failed vs. reorg-corrected.
4. **Escalate based on severity and domain.**

---

## Safe Diagnostic Collection

### ✅ Safe to Collect

| Data Type | Example | Why It's Safe |
|---|---|---|
| Transaction hash | `a1b2c3d4e5f6...` | Public blockchain data |
| Public Stellar address | `GBUYER...` | Public identifier, no signing capability |
| Request ID | `req_1234567890` | Application-level correlation ID |
| Error code | `Error(Contract, #23)` | No secrets, helps root-cause |
| Visible error message | `Insufficient token balance` | User-facing copy, no credentials |
| Approximate time | `2026-08-26 14:35 UTC` | Helps locate logs and ledger range |
| Network | `testnet` / `mainnet` | Required for investigation |
| Wallet type | `Freighter` / `Magic.link` | Helps identify wallet-specific issues |

### ❌ Never Request

| Data Type | Why It's Dangerous | Alternative |
|---|---|---|
| Private key (`S...`) | Full account control, irreversible if leaked | Use public address (`G...`) |
| Seed phrase / recovery phrase | Permanent account takeover | Use transaction hash |
| Magic.link session token | Session hijacking | Use request ID from UI |
| Full URL with auth params | Credential leakage via logs/screenshots | Use redacted URL or route name |
| API keys in screenshots | Service compromise | Redact `.env` values |

---

## Support Request Template

Users can open a support request using `.github/ISSUE_TEMPLATE/support_request.md`. The template automatically prompts for safe diagnostic fields and includes a security notice warning against sharing secrets.

**Key sections:**
1. **Request Details** — transaction hash, network, wallet, time, error message
2. **Security Notice** — explicit list of what NOT to share
3. **Reproduction Steps** — step-by-step failure scenario
4. **Diagnostic Information** — browser version, console logs (redacted)
5. **Severity Assessment** — triage level for maintainers

**Template location:** [`.github/ISSUE_TEMPLATE/support_request.md`](../../.github/ISSUE_TEMPLATE/support_request.md)

---

## Frontend Copy-Diagnostic Action

### Implementation Plan

Add a **"Copy Diagnostic Info"** button to the transaction error toast or failure modal. When clicked, it copies a safe, pre-redacted diagnostic payload to the user's clipboard.

**Implementation location:** `frontend/elcarehub-app/src/components/ErrorToast.tsx` or `CheckoutModal.tsx`

### Example Diagnostic Payload

```json
{
  "type": "transaction_failure",
  "timestamp": "2026-08-26T14:35:22.123Z",
  "network": "testnet",
  "txHash": "a1b2c3d4e5f6789...",
  "publicAddress": "GBUYER...",
  "walletType": "Freighter",
  "errorCode": "Contract#23",
  "errorMessage": "Insufficient token balance to complete this transaction.",
  "requestId": "req_1234567890",
  "userAgent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)...",
  "appVersion": "1.2.3"
}
```

**Redacted fields (never included):**
- Private keys
- Seed phrases
- Magic.link session tokens
- Full URLs with auth params
- Environment variables

### Safe Redaction Logic

```typescript
// frontend/elcarehub-app/src/lib/diagnostic-redaction.ts

export interface DiagnosticPayload {
  type: 'transaction_failure' | 'wallet_connection_failure' | 'indexer_lag';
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
}

export function createSafeDiagnostic(context: {
  txHash?: string;
  publicAddress?: string;
  walletType?: string;
  errorCode?: string;
  errorMessage?: string;
  requestId?: string;
}): DiagnosticPayload {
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
    userAgent: navigator.userAgent,
    appVersion: process.env.NEXT_PUBLIC_APP_VERSION || 'unknown',
  };
}

export async function copyDiagnosticToClipboard(payload: DiagnosticPayload): Promise<void> {
  const formatted = JSON.stringify(payload, null, 2);
  await navigator.clipboard.writeText(formatted);
}
```

### Testing Against Secret Fixtures

Add a test that verifies the diagnostic payload does not leak secrets:

```typescript
// frontend/elcarehub-app/src/__tests__/diagnostic-redaction.test.ts

import { createSafeDiagnostic } from '@/lib/diagnostic-redaction';

it('does not include private keys in diagnostic payload', () => {
  const payload = createSafeDiagnostic({
    txHash: 'abc123',
    publicAddress: 'GBUYER...',
    walletType: 'Freighter',
    errorCode: 'Contract#23',
    errorMessage: 'Insufficient balance',
    requestId: 'req_123',
  });

  const serialized = JSON.stringify(payload);
  expect(serialized).not.toMatch(/S[A-Z0-9]{55}/); // Stellar private key format
  expect(serialized).not.toMatch(/pk_live_[a-zA-Z0-9]+/); // Magic.link API key format
  expect(serialized).not.toMatch(/authorization.*Bearer/i); // Bearer tokens
});
```

---

## Frontend Diagnostic Export Template

> Issue #1250 · Schema: `elcarehub.diagnostic-export.v1` · Implementation: [`frontend/elcarehub-app/src/lib/diagnostic-redaction.ts`](../../frontend/elcarehub-app/src/lib/diagnostic-redaction.ts) · Tests: [`frontend/elcarehub-app/src/__tests__/diagnostic-redaction.test.ts`](../../frontend/elcarehub-app/src/__tests__/diagnostic-redaction.test.ts)

When users export a support diagnostic bundle from the frontend, the bundle MUST be constructed exclusively through `createSupportDiagnosticExport()` using a strict allowlist. No raw wallet-extension objects, browser storage dumps, or request header maps may be serialized into the export.

### Allowed Fields

| Field | Required | Format / Validation | Notes |
|---|---|---|---|
| `schemaVersion` | Yes | Literal `"elcarehub.diagnostic-export.v1"` | Identifies bundle format for triage tooling |
| `timestamp` | Yes | ISO-8601 UTC timestamp | Time the diagnostic bundle was generated |
| `appVersion` | Yes | Semver / build string (default `NEXT_PUBLIC_APP_VERSION` or `"unknown"`) | Passed through `redactSensitiveData()` |
| `route` | Yes | Pathname only (e.g. `"/listings/42"`) | Normalized via `sanitizeRoute()`; origin, query strings (`?token=...`), and `#` fragments are stripped |
| `network` | Yes | `"testnet"` \| `"mainnet"` \| `"unknown"` | Identifies Stellar network (`NEXT_PUBLIC_STELLAR_NETWORK`) |
| `indexerStatus` | Yes | `{ "status": "ok" \| "degraded" \| "down" \| "unknown", "lagLedgers"?: number \| null }` | Mirrors `IndexerHealthSnapshot` from `lib/indexerStatus.ts` (`/health`) |
| `txHash` | Optional | 64-character lowercase hex SHA-256 Stellar tx hash | Validated via `sanitizeTxHash()`; any non-64-hex value (such as a `S...` secret key) is silently dropped |
| `errorCode` | Yes | Sanitized error identifier (e.g. `"Contract#23"`, `"RATE_LIMIT_EXCEEDED"`) | Passed through `redactSensitiveData()`; defaults to `"UNKNOWN_ERROR"` |
| `errorMessage` | Optional | Sanitized human-readable summary | Passed through `redactSensitiveData()` (redacts keys, tokens, auth headers, seed phrases, emails) |
| `requestId` | Optional | Application correlation ID (`X-Request-Id`) | Ties support ticket to indexer structured logs |
| `walletType` | Optional | Provider label (`"Freighter"`, `"LOBSTR"`, `"Magic.link"`) | Name only — never extension state or account secrets |

### Prohibited Fields (Never Included)

| Prohibited Data | Why Prohibited | Enforcement |
|---|---|---|
| Private keys / Stellar secret seeds (`S...`, 56-char SEP-23 base32) | Irreversible full account compromise | Omitted from allowlist; `redactPrivateKeys()` + `sanitizeTxHash()` block accidental inclusion |
| Seed / recovery phrases (12-, 15-, 18-, 21-, or 24-word BIP-39 mnemonics) | Permanent multi-account takeover | Omitted from allowlist; `redactSeedPhrases()` strips labeled and standalone phrases |
| Email addresses (when not explicitly needed for Magic.link recovery) | Unnecessary PII exposure in support tickets/logs | Omitted from allowlist; `redactEmails()` strips emails from free-text fields |
| Full authentication headers (`Authorization`, `Proxy-Authorization`, `X-Operator-Token`, `X-Admin-Token`, `X-API-Key`, `Cookie`, `Set-Cookie`) | Session hijacking and privilege escalation | Omitted from allowlist; `redactAuthHeaders()` + `redactBearerTokens()` scrub accidental pastes |
| Magic.link API keys (`pk_live_*`, `pk_test_*`) and session tokens | Credential leakage and session replay | Omitted from allowlist; `redactMagicApiKeys()` scrubs accidental pastes |
| Raw URLs with query strings or fragments (`?operator_token=...`, `?token=...`) | Credential leakage via URL params | `sanitizeRoute()` strips query strings and fragments before export |
| Wallet-extension internal state, raw signed XDRs with auth secrets, `localStorage`/`sessionStorage` dumps | May expose extension metadata, tokens, or PII | Never read or serialized by `createSupportDiagnosticExport()` |

### Sample Support Diagnostic Export

The following sample export conforms to `elcarehub.diagnostic-export.v1` and is verified by `frontend/elcarehub-app/src/__tests__/diagnostic-redaction.test.ts` to contain only allowed fields and pass all redaction checks idempotently (`redactSensitiveData(json) === json`):

```json
{
  "schemaVersion": "elcarehub.diagnostic-export.v1",
  "timestamp": "2026-12-17T20:00:00.000Z",
  "appVersion": "1.2.3",
  "route": "/listings/42",
  "network": "testnet",
  "indexerStatus": {
    "status": "degraded",
    "lagLedgers": 12
  },
  "txHash": "a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890",
  "errorCode": "Contract#23",
  "errorMessage": "Insufficient token balance to complete purchase",
  "requestId": "req_0192837465",
  "walletType": "Freighter"
}
```

---

## Severity Classification

Use the following severity levels for triage and SLA assignment:

| Severity | Definition | Response Time | Example |
|---|---|---|---|
| **Critical** | Funds at risk, cannot complete critical transaction, data loss | 1 hour | Contract pause, wallet compromise, settlement error |
| **High** | Feature completely broken, blocking user workflow | 4 hours | Cannot list artwork, bids failing, indexer completely stalled |
| **Medium** | Feature partially broken, workaround exists | 1 business day | Image upload slow, activity feed not updating, minor UI glitch |
| **Low** | Minor UI issue, no functional impact | 1 week | Tooltip typo, color inconsistency, missing translation |

**Escalation trigger:** If a Medium severity issue affects >10 users or >1 hour, escalate to High.

---

## Escalation Paths

### Domain-Based Routing

| Issue Domain | Primary Owner | Secondary Escalation | Slack Channel |
|---|---|---|---|
| Contract execution errors | Backend Lead (contracts) | Security Lead | #alerts |
| Indexer lag / stalls | Backend Lead (indexer) | DevOps Engineer | #alerts |
| Wallet connection failures | Frontend Lead | Backend Lead | #support |
| Transaction UI errors | Frontend Lead | Backend Lead | #support |
| Payment token issues | Backend Lead (contracts) | Security Lead | #alerts |
| Reorg-related failures | Backend Lead (indexer) | DevOps Engineer | #alerts |

### Escalation Procedure

1. **Acknowledge** the support request within the severity response time.
2. **Collect diagnostics** using the support template or copy-diagnostic action.
3. **Classify severity** and assign domain owner.
4. **Investigate** using runbooks, metrics dashboards, and logs.
5. **Resolve** or escalate to secondary owner if outside domain expertise.
6. **Document** resolution in the support issue and close.
7. **Create backlog item** if a systemic issue or reliability gap is identified.

---

## Transaction State Distinctions

Users often confuse pending, failed, and reorg-corrected transactions. Support responses must clarify the exact state.

### State Definitions

| State | User-Facing Copy | Diagnostic Guidance |
|---|---|---|
| **Pending** | "Your transaction is being confirmed on the blockchain. This may take 5–10 seconds." | Check `txHash` in Stellar explorer. If ledger confirmed, check indexer lag. |
| **Failed** | "Your transaction failed with error: [message]. No funds were transferred." | Extract contract error code. Check wallet balance, allowances, authorization. |
| **Reorg-Corrected** | "A blockchain reorganization occurred. Your transaction was reverted and must be retried." | Check `docs/runbooks/reorganization.md`. Verify transaction was dropped from chain. |
| **Rejected by User** | "You cancelled the transaction in your wallet. No action was taken." | Expected behavior. No investigation needed. |

### Example Response Templates

#### Pending Transaction
```
Your transaction is pending confirmation on the Stellar blockchain.

Transaction Hash: a1b2c3d4e5f6...
Network: Testnet
Status: Waiting for ledger inclusion

Expected wait time: 5–10 seconds. If this transaction has been pending for >1 minute, please share your transaction hash and we'll investigate.
```

#### Failed Transaction
```
Your transaction failed with error code #23: "Insufficient token balance."

To resolve this issue:
1. Ensure your wallet has enough XLM to cover the transaction amount plus network fees.
2. Check your balance in Freighter or the Stellar laboratory.
3. If your balance is sufficient, please share your transaction hash for further investigation.

No funds were transferred. You can retry the transaction once your balance is confirmed.
```

#### Reorg-Corrected Transaction
```
A blockchain reorganization occurred, and your transaction was reverted.

What happened: The Stellar network temporarily rolled back recent ledgers. Your transaction was valid but was dropped during the reorganization.

Next steps:
1. Retry the transaction in the UI.
2. Your wallet balance was not affected by the reorg.
3. If you continue to see failures, share your transaction hash and we'll investigate.
```

---

## Runbook References

For common failure modes, refer to the following operational runbooks:

| Failure Mode | Runbook | Quick Fix |
|---|---|---|
| Indexer stalled / lagging | [`stalled-ingestion.md`](../runbooks/stalled-ingestion.md) | Check poller health, restart if needed |
| Reorg detected | [`reorganization.md`](../runbooks/reorganization.md) | Verify rollback depth, re-index affected range |
| Wallet connection failure | [`wallet-incompatibility.md`](../runbooks/wallet-incompatibility.md) | Check wallet extension version, network mismatch |
| Contract paused | [`contract-pause.md`](../runbooks/contract-pause.md) | Verify pause state, notify users, resume when safe |
| IPFS metadata unavailable | [`pinata-outage.md`](../runbooks/pinata-outage.md) | Check Pinata status, display fallback UI |
| Transaction simulation error | [`frontend-transaction-debugging.md`](./frontend-transaction-debugging.md) | Extract contract error code, verify parameters |

---

## Triage Examples

Each example below follows the same structure: a brief scenario description, the assigned severity, what evidence to collect and what to redact, the owner who handles it, and the immediate containment action to take before investigation begins.

**Privacy rule that applies to every example:** never ask for a private key (starts with `S`), seed phrase, Magic.link session token, or any URL that contains an auth parameter. If a user pastes one accidentally, acknowledge the mistake, tell them to rotate the credential immediately, and redact it from the support thread before any further discussion.

---

### Example 1 — Wallet address mismatch

**Scenario:** A user reports that the NFT they purchased appears in a different wallet address in their account view, or that a purchased token was delivered to the wrong address.

**Severity:** High. The token was transferred on-chain; reversing a blockchain transfer requires the recipient's cooperation and cannot be done unilaterally.

**Evidence to collect:**

| Collect | Redact / Do not request |
|---|---|
| Transaction hash | Private key or seed phrase |
| Buyer's public Stellar address (`G…`) | Any `S…` key the user mentions |
| Recipient address shown on the transaction | — |
| Wallet type (Freighter, Magic.link, etc.) | Magic.link session token |
| Approximate time and network | — |
| Screenshot of the account view (address visible) | Any auth params in the URL bar |

**Owner:** Frontend Lead (wallet connection); escalate to Backend Lead (contracts) if the mismatch originates from an on-chain transfer to an unexpected address.

**Immediate containment:** No funds are at further risk once the transaction has settled. Ask the user to confirm the receiving address they intended and verify it against the transaction hash in the Stellar explorer. If the mismatch is a display bug (UI showing the wrong address while the chain shows the correct one), file a High-severity frontend issue and add the `metadata_status` of the affected listing to the report. Cross-reference [`wallet-incompatibility.md`](../runbooks/wallet-incompatibility.md).

---

### Example 2 — Stuck transaction

**Scenario:** A user reports that a transaction has been pending for several minutes and has not confirmed or failed.

**Severity:** Medium by default. Escalate to High if the user cannot retry (e.g., funds are locked in escrow) or if more than ten users report the same symptom simultaneously.

**Evidence to collect:**

| Collect | Redact / Do not request |
|---|---|
| Transaction hash | Private key or seed phrase |
| Public Stellar address (`G…`) | — |
| Network (testnet / mainnet) | — |
| Wallet type | — |
| Approximate submission time (UTC) | — |
| Error message shown in the UI, if any | — |

**Owner:** Backend Lead (indexer). If the Stellar network itself is degraded, also loop in DevOps.

**Immediate containment:** Look up the transaction hash in the Stellar explorer. Distinguish between these states:

- **Not found on chain** — the transaction was never submitted or was dropped from the mempool. Tell the user it is safe to retry; no funds were deducted.
- **Confirmed on chain but not reflected in the UI** — the indexer is lagging. Follow [`stalled-ingestion.md`](../runbooks/stalled-ingestion.md) to assess indexer health. The UI will update once ingestion catches up; no retry is needed.
- **Failed on chain** — a contract error code is present in the transaction result. Decode it using the error catalog and provide the mapped user message and recovery action.

Do not advise the user to retry until you have confirmed whether the transaction landed on chain. A retry of a confirmed transaction wastes their gas and may trigger `AlreadyMigrated` or `DuplicateSalt` errors depending on the operation.

---

### Example 3 — Incorrect display (metadata or price wrong in the UI)

**Scenario:** A user reports that a token's title, image, description, or listed price appears incorrect or outdated in the marketplace.

**Severity:** Low if isolated to one token and no financial transaction is blocked. Medium if the wrong price is leading users to submit bids against stale data.

**Evidence to collect:**

| Collect | Redact / Do not request |
|---|---|
| Token ID and collection contract address | Private key or seed phrase |
| Screenshot of the incorrect display | Auth params in URL |
| The CID or URI the user believes is correct (if known) | — |
| Approximate time the issue was first noticed | — |
| Network | — |

**Owner:** Frontend Lead for display rendering; Backend Lead (indexer) if the data returned by the API is itself wrong.

**Immediate containment:** Compare the displayed data against the raw indexer API response (`GET /listings/<id>`) and against the IPFS metadata document at the token's URI. This identifies which layer holds the stale value:

- **IPFS is correct, API is wrong** — the indexer has not re-fetched or re-indexed the metadata. Check `metadata_status` on the `Collection` row; if it is `"unknown"`, the collection predates validation and the indexer may hold a stale snapshot.
- **API is correct, UI renders wrong** — a frontend rendering bug. File a High or Medium issue and include the raw API response as evidence.
- **IPFS is wrong** — the content owner submitted incorrect metadata. Because IPFS content is immutable by CID, the owner must upload a corrected document and call `set_token_uri` or `set_base_uri` on the contract (if metadata is not frozen) to point to the new CID. Refer them to the [collection metadata schema guide](./collection-metadata-schema.md) for URI format and freeze rules.
- **Price is stale** — confirm the listing's on-chain state via the marketplace contract event log. If the listing was updated on chain but the indexer has not reflected it, follow [`stalled-ingestion.md`](../runbooks/stalled-ingestion.md).

---

### Example 4 — Moderation appeal

**Scenario:** A user reports that their token or collection has been hidden from the marketplace due to a moderation hold and they believe the hold was applied in error.

**Severity:** Medium. The user's ability to transact is blocked but no funds are at risk.

**Evidence to collect:**

| Collect | Redact / Do not request |
|---|---|
| Token ID or collection contract address | Private key or seed phrase |
| CID of the content in question | Unredacted personal identity documents |
| The moderation notification the user received (screenshot or text) | — |
| The user's public address | — |
| Any prior moderation history the user is aware of | — |

**Owner:** Moderation team (primary). Escalate to Backend Lead (indexer) if the `moderation_status` database field needs to be manually updated after the appeal is resolved.

**Immediate containment:** Confirm the `moderation_status` on the `Listing` or `Collection` record via the internal admin API. Do not change `moderation_status` without a written moderation decision from the moderation team lead — this is a policy action, not a technical fix.

The appeal process is:
1. User submits an appeal with their public address, token ID, and the reason they believe the hold is incorrect.
2. The moderation team reviews the content against the content policy within one business day.
3. If the appeal is upheld, the moderation team instructs the Backend Lead to clear the hold. The token reappears in search results after the next indexer cache TTL cycle (typically under 60 seconds).
4. If the appeal is rejected, the user is notified with the specific policy clause. They may submit one further appeal.

Do not ask the user to re-upload the same content — a re-upload does not clear an existing moderation decision tied to that content's CID or creator address. Cross-reference the platform privacy policy for data-handling rules around moderation evidence.

---

### Example 5 — Suspected financial discrepancy

**Scenario:** A user reports that their wallet balance or royalty payout does not match what they expected after a sale or auction settlement.

**Severity:** High. Any discrepancy involving user funds must be treated as High until arithmetic error is ruled out.

**Evidence to collect:**

| Collect | Redact / Do not request |
|---|---|
| Transaction hash of the sale or settlement | Private key or seed phrase |
| Public Stellar address of all parties (`G…`) | Seed phrase |
| Expected payout amount and currency | — |
| Actual received amount and currency | — |
| Listing ID or auction ID | — |
| Screenshot of the UI showing the discrepancy | Auth params in URL |
| Network | — |

**Owner:** Backend Lead (contracts), with Security Lead looped in immediately if the discrepancy is not explained by known fee logic (platform fee, royalty split, XLM minimum balance reserve).

**Immediate containment:**

1. Pull the full payout plan from the transaction result. The `PayoutPlan` struct records each recipient address and their `bps` allocation. Verify that the sum of all allocations equals 10,000 bps (100%).
2. Check the transaction result for `ArithmeticOverflow`, `RoyaltyExceedsLimit`, `RoyaltyAlreadyClaimed`, or `TokenAlreadyEscrowed` error codes. Any of these on a completed settlement requires immediate escalation to the Security Lead — do not attempt to resolve without them.
3. If the arithmetic checks out but the user received less than expected, verify the platform fee and royalty bps configured at listing time against the `CollectionRecord` on the launchpad. Fee configurations are immutable per listing; a creator cannot retroactively change the royalty on a sale that already occurred.
4. If the transaction result is correct on chain but the UI shows a different figure, the discrepancy is a display bug. File a High issue and include the raw transaction result.
5. Document the full payout breakdown (addresses, bps, amounts) in the support ticket before closing. Cross-reference [`docs/INCIDENT_RUNBOOK.md`](../INCIDENT_RUNBOOK.md) if the discrepancy exceeds a threshold that triggers an incident, and [`accounting-reconciliation.md`](./accounting-reconciliation.md) for reconciliation procedure.

---

## Change Log

| Date | Change |
|---|---|
| 2026-08-26 | Initial support triage guide (Issue #347) |
| 2026-12-17 | Added triage examples: wallet mismatch, stuck transaction, incorrect display, moderation appeal, suspected financial discrepancy |
| 2026-12-17 | Added Frontend Diagnostic Export Template (`elcarehub.diagnostic-export.v1`) with allowed/prohibited field tables and redaction-tested sample bundle (Issue #1250) |
