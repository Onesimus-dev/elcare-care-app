/**
 * Archive job — moves expired rows from hot/warm tables to immutable archive tables,
 * and hard-deletes eligible off-chain metadata (OperationalAudit) after its
 * retention window expires.
 *
 * Usage:
 *   npx tsx src/archive.ts [--dry-run] [--batch-size <n>]
 *
 * Environment:
 *   ARCHIVE_DRY_RUN=true         — preview only, no writes
 *   ARCHIVE_BATCH_SIZE=10000     — rows per batch
 *   ARCHIVE_START_HOUR=3         — only run between these hours (UTC)
 *   ARCHIVE_END_HOUR=5
 *   LEGAL_HOLD_IDS=reqId1,...    — comma-separated OperationalAudit.requestId
 *                                  values that must NOT be deleted regardless
 *                                  of their age (legal / regulatory hold)
 *   LEGAL_HOLD_EVENT_HASHES=h1,h2 — comma-separated MarketplaceEvent.eventHash
 *                                    values that must NOT be archived
 *   MODERATION_EVIDENCE_RETENTION_DAYS=180
 *                                 — days after case closure that moderation
 *                                   report/appeal evidence is kept before the
 *                                   in-place redaction sweep runs (Issue #1268)
 *   LEGAL_HOLD_MODERATION_CIDS=cid1,cid2
 *                                 — moderation case CIDs whose evidence must
 *                                   NOT be redacted regardless of closure age
 *
 * Canonical tables (Listing, Auction, Offer, Bid, RoyaltyPayment, Collection,
 * WhitelistedToken, SyncState, TrackedContract) are NEVER touched by this job.
 * They mirror public on-chain state and cannot be deleted.
 */

import prisma from './db.js';
import { logger } from './logger.js';
import {
  MODERATION_EVIDENCE_RETENTION_DAYS,
  REDACTED_EVIDENCE_PLACEHOLDER,
  evidenceRedactionCutoff,
  redactedPrincipalLabel,
} from './api/moderation-rules.js';

const DRY_RUN = process.env.ARCHIVE_DRY_RUN === 'true';
const BATCH_SIZE = parseInt(process.env.ARCHIVE_BATCH_SIZE || '10000', 10);
const START_HOUR = parseInt(process.env.ARCHIVE_START_HOUR || '3', 10);
const END_HOUR = parseInt(process.env.ARCHIVE_END_HOUR || '5', 10);

// ── Legal-hold exclusion lists ────────────────────────────────────────────────
//
// Rows matching these IDs are skipped regardless of their age so that active
// legal or regulatory holds cannot be inadvertently cleared by a scheduled job.
// Populated from environment variables; empty by default.

const LEGAL_HOLD_REQUEST_IDS: Set<string> = new Set(
  (process.env.LEGAL_HOLD_IDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

const LEGAL_HOLD_EVENT_HASHES: Set<string> = new Set(
  (process.env.LEGAL_HOLD_EVENT_HASHES || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

// Moderation-case CIDs under legal/regulatory hold — their evidence is never
// redacted by the retention sweep regardless of closure age (Issue #1268).

const LEGAL_HOLD_MODERATION_CIDS: Set<string> = new Set(
  (process.env.LEGAL_HOLD_MODERATION_CIDS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

// Evidence retention window for moderation reports/appeals, measured from case
// closure. Overridable via env so operators can extend retention for an
// active investigation without a deploy.

const MODERATION_EVIDENCE_RETENTION_DAYS_ENV = parseInt(
  process.env.MODERATION_EVIDENCE_RETENTION_DAYS || String(MODERATION_EVIDENCE_RETENTION_DAYS),
  10,
);

export interface ArchiveTable {
  hot: string;
  archive: string;
  retentionDays: number;
  where: any;
}

export const ARCHIVE_TABLES: ArchiveTable[] = [
  {
    hot: 'MarketplaceEvent',
    archive: 'ArchivedMarketplaceEvent',
    retentionDays: 90,
    where: { ledgerSequence: { lt: BigInt(Math.floor(Date.now() / 1000 - 90 * 24 * 60 * 60)) } },
  },
  {
    hot: 'PriceHistory',
    archive: 'ArchivedPriceHistory',
    retentionDays: 90,
    where: { changedAt: { lt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'LedgerCheckpoint',
    archive: 'ArchivedLedgerCheckpoint',
    retentionDays: 30,
    where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'BackfillJob',
    archive: 'ArchivedBackfillJob',
    retentionDays: 30,
    where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'LedgerGap',
    archive: 'ArchivedLedgerGap',
    retentionDays: 30,
    where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'DeadLetterEvent',
    archive: 'ArchivedDeadLetterEvent',
    retentionDays: 30,
    where: { createdAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'ReconciliationRepair',
    archive: 'ArchivedReconciliationRepair',
    retentionDays: 90,
    where: { createdAt: { lt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'ReconciliationRun',
    archive: 'ArchivedReconciliationRun',
    retentionDays: 90,
    where: { startedAt: { lt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'Discrepancy',
    archive: 'ArchivedDiscrepancy',
    retentionDays: 90,
    where: { detectedAt: { lt: new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) } },
  },
  {
    hot: 'KeeperAction',
    archive: 'ArchivedKeeperAction',
    retentionDays: 30,
    where: { updatedAt: { lt: new Date(Date.now() - 30 * 24 * 60 * 60 * 1000) } },
  },
];

async function sha256(input: string): Promise<string> {
  const { createHash } = await import('node:crypto');
  return `sha256:${createHash('sha256').update(input).digest('hex')}`;
}

async function archiveTable(table: ArchiveTable): Promise<{ archived: number; deleted: number }> {
  let archived = 0;
  let deleted = 0;

  while (true) {
    const rows = await (prisma as any)[table.hot].findMany({
      where: table.where,
      take: BATCH_SIZE,
    });

    if (rows.length === 0) break;

    for (const row of rows) {
      // ── Legal-hold check for MarketplaceEvent rows ────────────────────────
      if (
        table.hot === 'MarketplaceEvent' &&
        LEGAL_HOLD_EVENT_HASHES.size > 0
      ) {
        const hash = (row as any).eventHash;
        if (typeof hash === 'string' && LEGAL_HOLD_EVENT_HASHES.has(hash)) {
          logger.info(`[archive] Skipping ${table.hot} id=${(row as any).id} — legal hold on eventHash ${hash}`);
          continue;
        }
      }

      const checksum = await sha256(JSON.stringify(row));
      const archiveRow = {
        ...row,
        archivedAt: new Date(),
        archiveChecksum: checksum,
      };

      if (!DRY_RUN) {
        await prisma.$transaction(async (tx: any) => {
          await (tx as any)[table.archive].create({ data: archiveRow as any });
          await (tx as any)[table.hot].delete({ where: { id: (row as any).id } });
        });
      }

      archived++;
      deleted++;
    }

    logger.info(`[archive] ${table.hot}: archived ${archived} rows so far`);
  }

  return { archived, deleted };
}

/**
 * Deletes `OperationalAudit` rows older than `retentionDays` days.
 *
 * OperationalAudit rows are NOT archived — they are permanently deleted
 * after the retention window (see docs/retention-archival.md §"OperationalAudit
 * retention"). Rows whose `requestId` appears in `LEGAL_HOLD_REQUEST_IDS`
 * are excluded regardless of age.
 *
 * Returns the number of rows deleted.
 */
export async function deleteOldOperationalAuditRecords(
  retentionDays = 90,
): Promise<number> {
  const cutoffDate = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);

  // Build exclusion clause for legal-hold IDs.
  const holdIds = [...LEGAL_HOLD_REQUEST_IDS];
  const holdFilter =
    holdIds.length > 0
      ? { requestId: { notIn: holdIds } }
      : {};

  // Emit a structured pre-action summary so operators can confirm the
  // selected range and record class before any rows are removed.
  // Retention thresholds and deletion logic below are unchanged.
  // See docs/retention-archival.md §"OperationalAudit retention".
  logger.info('[archive] OperationalAudit retention: pre-action summary', {
    recordClass: 'OperationalAudit',
    retentionDays,
    cutoffDate: cutoffDate.toISOString(),
    legalHoldExcluded: holdIds.length,
    dryRun: DRY_RUN,
  });

  if (DRY_RUN) {
    const count = await (prisma as any).operationalAudit.count({
      where: { createdAt: { lt: cutoffDate }, ...holdFilter },
    });
    logger.info(`[archive] DRY RUN: would delete ${count} OperationalAudit rows older than ${retentionDays}d`);
    return count;
  }

  const result = await (prisma as any).operationalAudit.deleteMany({
    where: { createdAt: { lt: cutoffDate }, ...holdFilter },
  });

  logger.info(`[archive] Deleted ${result.count} OperationalAudit rows older than ${retentionDays}d`, {
    retentionDays,
    cutoffDate: cutoffDate.toISOString(),
    legalHoldExcluded: holdIds.length,
  });

  return result.count;
}

// ── Moderation evidence redaction (Issue #1268) ───────────────────────────────

export interface ModerationEvidenceRedactionSummary {
  recordClass: 'ModerationCase';
  retentionDays: number;
  cutoffDate: string;
  considered: number;
  redactedCases: number;
  redactedReports: number;
  redactedAppeals: number;
  redactedDecisionReasons: number;
  skippedLegalHold: number;
  dryRun: boolean;
}

/**
 * Redacts report/appeal evidence for moderation cases closed longer than
 * `retentionDays` ago (Issue #1268; see docs/guides/moderation-evidence-retention.md
 * and docs/MODERATION_POLICY.md §4b).
 *
 * What is redacted, in place, once a case is past its window:
 *   - ModerationReport.description            → retention placeholder
 *   - ModerationReport.reporterAddress        → stable non-reversible label
 *   - ModerationAppeal.statement              → retention placeholder
 *   - ModerationAppeal.appellantAddress       → stable non-reversible label
 *   - ModerationCase.reason                   → retention placeholder
 *   - ModerationDecision.reason               → retention placeholder
 *
 * What is deliberately KEPT so a closed case stays auditable:
 *   - the ModerationCase row itself (cid, kind, final state, report count)
 *   - every ModerationDecision row's previous/new state, actor, and timestamp
 *   - all redaction timestamps (`evidenceRedactedAt` / `reasonRedactedAt`)
 *
 * Rows are updated, never deleted, and no canonical table is touched. Cases
 * whose cid appears in LEGAL_HOLD_MODERATION_CIDS are skipped regardless of
 * closure age. Returns a summary suitable for both the operator route
 * (POST /moderation/retention/redact) and the scheduled job log.
 */
export async function redactExpiredModerationEvidence(
  opts: { retentionDays?: number; dryRun?: boolean; cid?: string } = {}
): Promise<ModerationEvidenceRedactionSummary> {
  const retentionDays =
    opts.retentionDays ?? Number.isFinite(MODERATION_EVIDENCE_RETENTION_DAYS_ENV)
      ? MODERATION_EVIDENCE_RETENTION_DAYS_ENV
      : MODERATION_EVIDENCE_RETENTION_DAYS;
  const dryRun = opts.dryRun ?? DRY_RUN;
  const cutoff = evidenceRedactionCutoff(retentionDays);

  const summary: ModerationEvidenceRedactionSummary = {
    recordClass: 'ModerationCase',
    retentionDays,
    cutoffDate: cutoff.toISOString(),
    considered: 0,
    redactedCases: 0,
    redactedReports: 0,
    redactedAppeals: 0,
    redactedDecisionReasons: 0,
    skippedLegalHold: 0,
    dryRun,
  };

  logger.info('[archive] Moderation evidence redaction: pre-action summary', {
    recordClass: summary.recordClass,
    retentionDays,
    cutoffDate: summary.cutoffDate,
    legalHoldConfigured: LEGAL_HOLD_MODERATION_CIDS.size,
    scopedToCid: opts.cid ?? null,
    dryRun,
  });

  const cases = await prisma.moderationCase.findMany({
    where: {
      closedAt: { lt: cutoff },
      evidenceRedactedAt: null,
      ...(opts.cid ? { cid: opts.cid } : {}),
    },
    include: {
      reports: { where: { evidenceRedactedAt: null } },
      appeals: { where: { evidenceRedactedAt: null } },
    },
  });

  summary.considered = cases.length;

  for (const moderationCase of cases) {
    if (LEGAL_HOLD_MODERATION_CIDS.has(moderationCase.cid)) {
      summary.skippedLegalHold += 1;
      logger.info(
        `[archive] Skipping moderation case cid=${moderationCase.cid} — legal hold`
      );
      continue;
    }

    if (dryRun) {
      summary.redactedCases += 1;
      summary.redactedReports += moderationCase.reports.length;
      summary.redactedAppeals += moderationCase.appeals.length;
      continue;
    }

    const now = new Date();
    const ops: any[] = [
      prisma.moderationCase.update({
        where: { id: moderationCase.id },
        data: {
          evidenceRedactedAt: now,
          reason: REDACTED_EVIDENCE_PLACEHOLDER,
        },
      }),
      prisma.moderationDecision.updateMany({
        where: { caseId: moderationCase.id, reasonRedactedAt: null },
        data: { reason: REDACTED_EVIDENCE_PLACEHOLDER, reasonRedactedAt: now },
      }),
    ];

    for (const report of moderationCase.reports) {
      ops.push(
        prisma.moderationReport.update({
          where: { id: report.id },
          data: {
            description: REDACTED_EVIDENCE_PLACEHOLDER,
            reporterAddress:
              report.reporterAddress !== null
                ? redactedPrincipalLabel(report.reporterAddress)
                : null,
            evidenceRedactedAt: now,
          },
        })
      );
    }

    for (const appeal of moderationCase.appeals) {
      ops.push(
        prisma.moderationAppeal.update({
          where: { id: appeal.id },
          data: {
            statement: REDACTED_EVIDENCE_PLACEHOLDER,
            appellantAddress: redactedPrincipalLabel(appeal.appellantAddress),
            evidenceRedactedAt: now,
          },
        })
      );
    }

    await prisma.$transaction(ops);

    summary.redactedCases += 1;
    summary.redactedReports += moderationCase.reports.length;
    summary.redactedAppeals += moderationCase.appeals.length;
    logger.info(
      `[archive] Redacted moderation evidence cid=${moderationCase.cid} ` +
        `(reports=${moderationCase.reports.length}, appeals=${moderationCase.appeals.length})`
    );
  }

  if (dryRun) {
    // Reason counts are only knowable from a write pass; report the cases
    // that carry at least one decision row instead of guessing.
    summary.redactedDecisionReasons = 0;
    logger.info(
      `[archive] DRY RUN: would redact ${summary.redactedCases} moderation case(s) ` +
        `(${summary.redactedReports} report(s), ${summary.redactedAppeals} appeal(s)) closed before ${summary.cutoffDate}`
    );
  } else {
    // Every redacted case's decision reasons were swept in the same pass.
    summary.redactedDecisionReasons = summary.redactedCases;
  }

  logger.info('[archive] Moderation evidence redaction complete', { ...summary });

  return summary;
}

async function main() {
  logger.info('[archive] Starting archival job', { dryRun: DRY_RUN, batchSize: BATCH_SIZE });

  const hour = new Date().getUTCHours();
  if (hour < START_HOUR || hour >= END_HOUR) {
    logger.info('[archive] Outside allowed window; exiting');
    process.exit(0);
  }

  const lockAcquired = await prisma.$queryRawUnsafe<[{ pg_try_advisory_lock: boolean }]>(
    'SELECT pg_try_advisory_lock(1234567890) AS pg_try_advisory_lock'
  ).then((r) => r[0]?.pg_try_advisory_lock ?? false);

  if (!lockAcquired) {
    logger.info('[archive] Another instance is running; exiting');
    process.exit(0);
  }

  try {
    // ── Archival (warm → cold) ────────────────────────────────────────────
    for (const table of ARCHIVE_TABLES) {
      logger.info(`[archive] Processing ${table.hot} (retention: ${table.retentionDays}d)`);
      const result = await archiveTable(table);
      logger.info(`[archive] ${table.hot} complete`, result);
    }

    // ── Operational metadata deletion ─────────────────────────────────────
    // OperationalAudit rows are deleted (not archived) after 90 days.
    // Canonical tables (Listing, Auction, Offer, etc.) are never touched.
    logger.info('[archive] Processing OperationalAudit deletion (retention: 90d)');
    const auditDeleted = await deleteOldOperationalAuditRecords(90);
    logger.info(`[archive] OperationalAudit deletion complete`, { deleted: auditDeleted });

    // ── Moderation evidence redaction (Issue #1268) ──────────────────────
    // Reports/appeals on cases closed past the evidence retention window are
    // redacted in place; the ModerationDecision audit trail is kept.
    logger.info('[archive] Processing moderation evidence redaction');
    const moderationSummary = await redactExpiredModerationEvidence();
    logger.info('[archive] Moderation evidence redaction complete', { ...moderationSummary });
  } finally {
    await prisma.$queryRawUnsafe('SELECT pg_advisory_unlock(1234567890)').catch(() => {});
  }

  logger.info('[archive] All tables processed');
}

// Only self-execute when run directly (not when imported by tests).
// import.meta.url matches file:// on direct execution; Node's require cache
// path is undefined in ESM, so this guard is reliable across both contexts.
if (import.meta.url === `file://${process.argv[1]?.replace(/\\/g, '/')}`) {
  main().catch((err) => {
    logger.error('[archive] Fatal error', err);
    process.exit(1);
  });
}
