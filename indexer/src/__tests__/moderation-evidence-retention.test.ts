/**
 * moderation-evidence-retention.test.ts
 *
 * Issue #1268 — Document Moderation Evidence Retention.
 *
 * Verifies the retention rules and the redaction sweep:
 *
 *  1. The closed set of report categories and evidence fields is enforced
 *     purely by moderation-rules.ts (single source of truth for the guide).
 *  2. Wallet-secret-shaped material (Stellar secret keys, "private key" /
 *     "seed phrase" text) is detected and would be rejected at the report
 *     boundary — while ordinary public addresses and report text are not.
 *  3. The appeal window is measured from case closure (30 days) and the
 *     evidence redaction cutoff from 180 days.
 *  4. redactExpiredModerationEvidence() redacts report/appeal evidence in
 *     place, keeps the decision audit trail, honours legal holds and dry-run,
 *     and never touches a canonical table.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Pure rules under test ─────────────────────────────────────────────────────

import {
  REPORT_CATEGORIES,
  ALLOWED_REPORT_EVIDENCE_FIELDS,
  APPEAL_WINDOW_DAYS,
  MODERATION_EVIDENCE_RETENTION_DAYS,
  REDACTED_EVIDENCE_PLACEHOLDER,
  containsWalletSecretMaterial,
  appealWindowDeadline,
  isAppealWithinWindow,
  evidenceRedactionCutoff,
  isClosedModerationState,
  redactedPrincipalLabel,
  nextModerationStateAfterReport,
} from '../api/moderation-rules.js';

// ── Prisma proxy for the archive sweep ────────────────────────────────────────

const mockFindMany   = vi.fn();
const mockUpdate     = vi.fn();
const mockUpdateMany = vi.fn();
const mockCreate     = vi.fn();
const mockDelete     = vi.fn();
const mockDeleteMany = vi.fn();
const mockCount      = vi.fn();

const accessedModels: string[] = [];
const transactions: any[][] = [];

function makeModelProxy(modelName: string) {
  return {
    findMany:   (...a: any[]) => { accessedModels.push(modelName); return mockFindMany(...a); },
    update:     (...a: any[]) => mockUpdate(modelName, ...a),
    updateMany: (...a: any[]) => mockUpdateMany(modelName, ...a),
    create:     (...a: any[]) => mockCreate(...a),
    delete:     (...a: any[]) => mockDelete(...a),
    deleteMany: (...a: any[]) => mockDeleteMany(...a),
    count:      (...a: any[]) => mockCount(...a),
  };
}

const prismaProxy = new Proxy({} as any, {
  get(_target, prop: string) {
    if (prop === '$queryRawUnsafe') return vi.fn().mockResolvedValue([{ pg_try_advisory_lock: true }]);
    if (prop === '$transaction') {
      return async (arg: any) => {
        if (Array.isArray(arg)) {
          transactions.push(arg);
          return arg;
        }
        return arg(prismaProxy);
      };
    }
    return makeModelProxy(prop);
  },
});

vi.mock('../db.js', () => ({ default: prismaProxy }));
vi.mock('../logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

const DAY_MS = 24 * 60 * 60 * 1000;

function closedCaseFixture(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    cid: 'bafyreiretentioncase0000000000000000000000000000000000',
    state: 'REJECTED',
    closedAt: new Date(Date.now() - 400 * DAY_MS),
    evidenceRedactedAt: null,
    reports: [
      { id: 10, reporterAddress: 'GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F', evidenceRedactedAt: null },
      { id: 11, reporterAddress: null, evidenceRedactedAt: null },
    ],
    appeals: [
      { id: 20, appellantAddress: 'GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F', evidenceRedactedAt: null },
    ],
    ...overrides,
  };
}

// ── Section 1: Category + evidence-field closure ──────────────────────────────

describe('REPORT_CATEGORIES — closed category set', () => {
  it('contains exactly the six documented categories', () => {
    expect([...REPORT_CATEGORIES]).toEqual([
      'PROHIBITED_CONTENT',
      'INTELLECTUAL_PROPERTY',
      'MISLEADING_METADATA',
      'SPAM',
      'MALWARE_SUSPECTED',
      'OTHER',
    ]);
  });

  it('has no duplicates', () => {
    expect(new Set(REPORT_CATEGORIES).size).toBe(REPORT_CATEGORIES.length);
  });

  it('carries no free-form or escape-hatch category beyond OTHER', () => {
    for (const category of REPORT_CATEGORIES) {
      expect(category).toMatch(/^[A-Z_]+$/);
    }
  });
});

describe('ALLOWED_REPORT_EVIDENCE_FIELDS — closed evidence-field set', () => {
  it('lists exactly the five evidence fields a report may carry', () => {
    expect([...ALLOWED_REPORT_EVIDENCE_FIELDS]).toEqual([
      'cid',
      'kind',
      'category',
      'description',
      'reporterAddress',
    ]);
  });

  it('contains no field that could carry secret material (keys, tokens, files)', () => {
    for (const field of ALLOWED_REPORT_EVIDENCE_FIELDS) {
      expect(/key|secret|token|file|url|attachment/i.test(field)).toBe(false);
    }
  });
});

// ── Section 2: Wallet-secret rejection at the evidence boundary ──────────────

const SECRET_KEY = 'SBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

describe('containsWalletSecretMaterial()', () => {
  it('detects a Stellar secret key (S + 55 base32 chars)', () => {
    expect(containsWalletSecretMaterial(`leaked: ${SECRET_KEY}`)).toBe(true);
  });

  it('detects explicit key-material mentions in free text', () => {
    expect(containsWalletSecretMaterial('my private key is attached')).toBe(true);
    expect(containsWalletSecretMaterial('here is my seed phrase')).toBe(true);
    expect(containsWalletSecretMaterial('wallet secret below')).toBe(true);
    expect(containsWalletSecretMaterial('12-word mnemonic inside')).toBe(true);
  });

  it('does NOT flag a Stellar public address — reports may reference public keys', () => {
    expect(
      containsWalletSecretMaterial('GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F')
    ).toBe(false);
  });

  it('does not flag ordinary report text', () => {
    expect(containsWalletSecretMaterial('Artwork appears to copy a licensed photograph.')).toBe(false);
  });

  it('returns false for empty or missing values', () => {
    expect(containsWalletSecretMaterial('')).toBe(false);
    expect(containsWalletSecretMaterial(null)).toBe(false);
    expect(containsWalletSecretMaterial(undefined)).toBe(false);
  });
});

// ── Section 3: Appeal window + retention cutoff math ─────────────────────────

describe('appeal window and redaction cutoff', () => {
  it('windows use the documented durations (30-day appeal, 180-day evidence)', () => {
    expect(APPEAL_WINDOW_DAYS).toBe(30);
    expect(MODERATION_EVIDENCE_RETENTION_DAYS).toBe(180);
    expect(APPEAL_WINDOW_DAYS).toBeLessThan(MODERATION_EVIDENCE_RETENTION_DAYS);
  });

  it('appealWindowDeadline is exactly APPEAL_WINDOW_DAYS after closure', () => {
    const closedAt = new Date('2026-08-01T00:00:00.000Z');
    const deadline = appealWindowDeadline(closedAt);
    expect(deadline.getTime() - closedAt.getTime()).toBe(APPEAL_WINDOW_DAYS * DAY_MS);
  });

  it('appeals are accepted before the deadline and rejected after it', () => {
    const closedAt = new Date(Date.now() - 10 * DAY_MS);
    expect(isAppealWithinWindow(closedAt)).toBe(true);

    const longClosed = new Date(Date.now() - (APPEAL_WINDOW_DAYS + 1) * DAY_MS);
    expect(isAppealWithinWindow(longClosed)).toBe(false);
  });

  it('an open (never closed) case has no window running yet', () => {
    expect(isAppealWithinWindow(null)).toBe(true);
  });

  it('evidenceRedactionCutoff is retentionDays before now', () => {
    const now = new Date();
    const cutoff = evidenceRedactionCutoff(MODERATION_EVIDENCE_RETENTION_DAYS, now);
    expect(cutoff.getTime()).toBe(now.getTime() - MODERATION_EVIDENCE_RETENTION_DAYS * DAY_MS);
  });

  it('only APPROVED and REJECTED count as closed states', () => {
    expect(isClosedModerationState('APPROVED')).toBe(true);
    expect(isClosedModerationState('REJECTED')).toBe(true);
    expect(isClosedModerationState('QUARANTINED')).toBe(false);
    expect(isClosedModerationState('REPORTED')).toBe(false);
    expect(isClosedModerationState('PENDING')).toBe(false);
  });

  it('escalation rule is unchanged — threshold still quarantines', () => {
    expect(nextModerationStateAfterReport('PENDING', 3)).toBe('QUARANTINED');
    expect(nextModerationStateAfterReport('PENDING', 1)).toBe('REPORTED');
  });
});

// ── Section 4: Redaction helpers ──────────────────────────────────────────────

describe('redactedPrincipalLabel()', () => {
  it('is deterministic and prefixed', () => {
    const a = redactedPrincipalLabel('GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F');
    const b = redactedPrincipalLabel('GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F');
    expect(a).toBe(b);
    expect(a.startsWith('redacted:')).toBe(true);
  });

  it('does not retain the original address', () => {
    const original = 'GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F';
    expect(redactedPrincipalLabel(original)).not.toContain(original);
  });

  it('distinguishes two different principals', () => {
    const one = redactedPrincipalLabel('GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    const two = redactedPrincipalLabel('GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB');
    expect(one).not.toBe(two);
  });

  it('placeholder text is non-empty and mentions redaction', () => {
    expect(REDACTED_EVIDENCE_PLACEHOLDER.length).toBeGreaterThan(0);
    expect(REDACTED_EVIDENCE_PLACEHOLDER).toMatch(/redact/i);
  });
});

// ── Section 5: redactExpiredModerationEvidence() sweep ─────────────────────────

describe('redactExpiredModerationEvidence()', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    accessedModels.length = 0;
    transactions.length = 0;
    // Keep the mocked db/logger bound after resetModules.
    vi.mock('../db.js', () => ({ default: prismaProxy }));
    vi.mock('../logger.js', () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
  });

  it('selects only closed, not-yet-redacted cases past the cutoff', async () => {
    mockFindMany.mockResolvedValue([]);

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    await redactExpiredModerationEvidence({ retentionDays: 180 });

    expect(mockFindMany).toHaveBeenCalledOnce();
    const where = mockFindMany.mock.calls[0][0].where as any;
    expect(where.closedAt.lt).toBeInstanceOf(Date);
    expect(Math.abs(where.closedAt.lt.getTime() - (Date.now() - 180 * DAY_MS))).toBeLessThan(5000);
    expect(where.evidenceRedactedAt).toBeNull();
  });

  it('redacts evidence in place and keeps the decision audit trail', async () => {
    mockFindMany.mockResolvedValue([closedCaseFixture()]);

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    const summary = await redactExpiredModerationEvidence({ retentionDays: 180 });

    // One transaction for the single eligible case.
    expect(transactions).toHaveLength(1);
    const ops: any[] = transactions[0];

    const caseUpdate = ops.find((op: any) => op.model === 'moderationCase') as any;
    expect(caseUpdate.args.data.evidenceRedactedAt).toBeInstanceOf(Date);
    expect(caseUpdate.args.data.reason).toBe(REDACTED_EVIDENCE_PLACEHOLDER);
    // Final state, cid, and report count are never rewritten by redaction.
    expect(caseUpdate.args.data.state).toBeUndefined();
    expect(caseUpdate.args.data.reportCount).toBeUndefined();

    // Decision rows keep state/actor/createdAt and only lose free-text reason.
    const decisionSweep = ops.find((op: any) => op.model === 'moderationDecision') as any;
    expect(decisionSweep.args.data.reason).toBe(REDACTED_EVIDENCE_PLACEHOLDER);
    expect(decisionSweep.args.data.reasonRedactedAt).toBeInstanceOf(Date);
    expect(decisionSweep.args.data.previousState).toBeUndefined();
    expect(decisionSweep.args.data.actor).toBeUndefined();

    // Report evidence: text replaced, address replaced with a label.
    const reportUpdates = ops.filter((op: any) => op.model === 'moderationReport');
    expect(reportUpdates).toHaveLength(2);
    const named = reportUpdates.find((op: any) => op.args.where.id === 10);
    expect(named.args.data.description).toBe(REDACTED_EVIDENCE_PLACEHOLDER);
    expect(named.args.data.reporterAddress.startsWith('redacted:')).toBe(true);
    expect(named.args.data.reporterAddress).not.toContain('GBFUNHEQ');
    const anonymous = reportUpdates.find((op: any) => op.args.where.id === 11);
    expect(anonymous.args.data.reporterAddress).toBeNull();

    // Appeal evidence: statement replaced, appellant address labelled.
    const appealUpdate = ops.find((op: any) => op.model === 'moderationAppeal') as any;
    expect(appealUpdate.args.data.statement).toBe(REDACTED_EVIDENCE_PLACEHOLDER);
    expect(appealUpdate.args.data.appellantAddress.startsWith('redacted:')).toBe(true);

    expect(summary.considered).toBe(1);
    expect(summary.redactedCases).toBe(1);
    expect(summary.redactedReports).toBe(2);
    expect(summary.redactedAppeals).toBe(1);
    expect(summary.redactedDecisionReasons).toBe(1);
    expect(summary.skippedLegalHold).toBe(0);
  });

  it('dry-run reports counts without writing any redaction', async () => {
    mockFindMany.mockResolvedValue([closedCaseFixture()]);

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    const summary = await redactExpiredModerationEvidence({ retentionDays: 180, dryRun: true });

    expect(transactions).toHaveLength(0);
    expect(mockUpdate).not.toHaveBeenCalled();
    expect(mockUpdateMany).not.toHaveBeenCalled();
    expect(summary.dryRun).toBe(true);
    expect(summary.redactedCases).toBe(1);
    expect(summary.redactedReports).toBe(2);
    expect(summary.redactedAppeals).toBe(1);
  });

  it('skips cases under legal hold regardless of closure age', async () => {
    const held = closedCaseFixture({ cid: 'bafyrei-held-under-investigation0000000000000000' });
    mockFindMany.mockResolvedValue([held]);

    const originalEnv = process.env.LEGAL_HOLD_MODERATION_CIDS;
    process.env.LEGAL_HOLD_MODERATION_CIDS = held.cid;

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    const summary = await redactExpiredModerationEvidence({ retentionDays: 180 });

    expect(summary.skippedLegalHold).toBe(1);
    expect(summary.redactedCases).toBe(0);
    expect(transactions).toHaveLength(0);

    process.env.LEGAL_HOLD_MODERATION_CIDS = originalEnv ?? '';
    vi.resetModules();
  });

  it('can be scoped to a single case cid for a manual operator run', async () => {
    mockFindMany.mockResolvedValue([]);

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    await redactExpiredModerationEvidence({ retentionDays: 180, cid: 'bafyreiscopedcid000000000000000000000000000000000' });

    const where = mockFindMany.mock.calls[0][0].where as any;
    expect(where.cid).toBe('bafyreiscopedcid000000000000000000000000000000000');
  });

  it('never touches a canonical table', async () => {
    mockFindMany.mockResolvedValue([closedCaseFixture()]);

    const { redactExpiredModerationEvidence } = await import('../archive.js');
    await redactExpiredModerationEvidence({ retentionDays: 180 });

    for (const canonical of ['Listing', 'Auction', 'Offer', 'Bid', 'RoyaltyPayment', 'Collection']) {
      const model = canonical.charAt(0).toLowerCase() + canonical.slice(1);
      expect(
        accessedModels.includes(model),
        `redactExpiredModerationEvidence must not touch canonical table "${canonical}"`,
      ).toBe(false);
    }
  });
});
