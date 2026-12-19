/**
 * moderation-rules.ts
 *
 * Pure business rules shared by moderation-routes.ts and the retention job in
 * archive.ts. Mirrors the logic in frontend/elcarehub-app/src/lib/moderation.ts
 * (nextStateAfterReport) so the indexer — the source of truth in production —
 * and the frontend fallback agree on when a case escalates.
 *
 * Issue #1268 additionally makes this module the single source of truth for
 * moderation evidence retention (see docs/guides/moderation-evidence-retention.md
 * and docs/MODERATION_POLICY.md §4b):
 *
 *   - the closed set of report categories accepted by POST /moderation/reports
 *   - the closed set of evidence fields a report may carry (anything else — in
 *     particular any private-key / wallet-secret-shaped material — is rejected
 *     at the boundary and never persisted)
 *   - the appeal window measured from case closure
 *   - the evidence retention window measured from case closure, after which
 *     report/appeal evidence is redacted in place while the state-transition
 *     audit trail (states, actors, timestamps) is kept
 */

import { createHash } from 'node:crypto';
import type { ModerationState } from '@prisma/client';

/** How many user reports trigger automatic quarantine. */
export const QUARANTINE_REPORT_THRESHOLD = 3;

/**
 * The only report categories accepted anywhere in the moderation workflow.
 * POST /moderation/reports validates its `category` against this list; any
 * other value is a 400 before a row is written.
 */
export const REPORT_CATEGORIES = [
  'PROHIBITED_CONTENT',
  'INTELLECTUAL_PROPERTY',
  'MISLEADING_METADATA',
  'SPAM',
  'MALWARE_SUSPECTED',
  'OTHER',
] as const;

export type AllowedReportCategory = (typeof REPORT_CATEGORIES)[number];

/**
 * The complete set of evidence fields a ModerationReport may carry. Reports
 * intentionally have no file-upload, URL, or contact channel — evidence is
 * limited to the CID under report, its asset kind, one category, and an
 * optional bounded free-text description. The request schema is strict, so a
 * payload carrying any other field (e.g. `privateKey`) is rejected wholesale
 * rather than silently dropped.
 */
export const ALLOWED_REPORT_EVIDENCE_FIELDS = [
  'cid',
  'kind',
  'category',
  'description',
  'reporterAddress',
] as const;

// ── Retention windows (Issue #1268) ───────────────────────────────────────────

/**
 * Days after case closure during which the uploader/creator may file an
 * appeal. The window is part of (not additional to) the evidence retention
 * window below: evidence must outlive the appeal window so an appeal can be
 * adjudicated against the original reports.
 */
export const APPEAL_WINDOW_DAYS = 30;

/**
 * Days after case closure that report/appeal evidence remains queryable by
 * operators. After this window the retention job redacts evidence in place
 * (see redactExpiredModerationEvidence in archive.ts) while the
 * ModerationDecision state-transition audit trail is kept indefinitely.
 */
export const MODERATION_EVIDENCE_RETENTION_DAYS = 180;

/** Replacement text written over redacted evidence fields. */
export const REDACTED_EVIDENCE_PLACEHOLDER =
  '[redacted after moderation evidence retention window]';

/** Prefix for the non-reversible replacement of a redacted wallet address. */
export const REDACTED_PRINCIPAL_PREFIX = 'redacted:';

// ── Wallet-secret rejection ──────────────────────────────────────────────────

/** Stellar secret keys are 56-char base32 strings starting with `S`. */
const STELLAR_SECRET_KEY_PATTERN = /\bS[A-Z2-7]{55}\b/;

/** Free-text mentions of key material a report description must never carry. */
const SECRET_KEYWORD_PATTERN =
  /(private\s*key|secret\s*key|wallet\s*secret|seed\s*phrase|mnemonic)/i;

/**
 * True when a value looks like, or explicitly names, wallet secret material.
 * Used at the report boundary so no private key or wallet secret is ever
 * persisted as moderation evidence (Issue #1268 acceptance criterion).
 *
 * A Stellar *public* key (`G…`, 56 chars) is NOT secret material and reports
 * may legitimately reference reporter/appellant public addresses.
 */
export function containsWalletSecretMaterial(
  value: string | null | undefined
): boolean {
  if (typeof value !== 'string' || value.length === 0) return false;
  return STELLAR_SECRET_KEY_PATTERN.test(value) || SECRET_KEYWORD_PATTERN.test(value);
}

// ── Closure / appeal window ───────────────────────────────────────────────────

/**
 * Terminal case states. A case reaching one of these states is *closed*:
 * `closedAt` is stamped on the ModerationCase row and both the appeal window
 * and the evidence retention window run from that timestamp.
 */
export function isClosedModerationState(state: ModerationState): boolean {
  return state === 'APPROVED' || state === 'REJECTED';
}

/** Deadline for filing an appeal against a closed case. */
export function appealWindowDeadline(closedAt: Date): Date {
  return new Date(closedAt.getTime() + APPEAL_WINDOW_DAYS * 24 * 60 * 60 * 1000);
}

/**
 * Whether an appeal may still be filed for a case. A case that has never been
 * closed (`closedAt` is null — still PENDING/REPORTED/QUARANTINED) has no
 * window running yet, so appeals against a QUARANTINED case remain open as
 * before; once a terminal decision is recorded the 30-day window applies.
 */
export function isAppealWithinWindow(
  closedAt: Date | null,
  now: Date = new Date()
): boolean {
  if (closedAt === null) return true;
  return now.getTime() <= appealWindowDeadline(closedAt).getTime();
}

/** Cases closed strictly before this timestamp are eligible for redaction. */
export function evidenceRedactionCutoff(
  retentionDays: number = MODERATION_EVIDENCE_RETENTION_DAYS,
  now: Date = new Date()
): Date {
  return new Date(now.getTime() - retentionDays * 24 * 60 * 60 * 1000);
}

// ── Redaction helpers ─────────────────────────────────────────────────────────

/**
 * Stable, non-reversible replacement label for a redacted wallet address.
 *
 * The label keeps rows distinguishable per original principal (so the
 * (cid, reporterAddress) uniqueness on ModerationReport still holds after
 * redaction and an auditor can tell two reports came from different
 * reporters) while no longer retaining the wallet address itself. Plain-text
 * addresses and secret material are both irrecoverably gone.
 */
export function redactedPrincipalLabel(original: string): string {
  const digest = createHash('sha256').update(original).digest('hex').slice(0, 16);
  return `${REDACTED_PRINCIPAL_PREFIX}${digest}`;
}

// ── Escalation rule (unchanged) ───────────────────────────────────────────────

/**
 * Determines the next moderation state after a new report is received,
 * based on the current state and cumulative report count.
 */
export function nextModerationStateAfterReport(
  current: ModerationState,
  newReportCount: number
): ModerationState {
  if (current === 'REJECTED') return 'REJECTED';
  if (current === 'QUARANTINED') return 'QUARANTINED';
  if (newReportCount >= QUARANTINE_REPORT_THRESHOLD) return 'QUARANTINED';
  return 'REPORTED';
}
