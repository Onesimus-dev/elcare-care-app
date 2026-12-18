/**
 * notification-states.ts — Issue #1262
 *
 * State-machine helpers for persisted Notification rows:
 *
 *   • createNotificationRecord  — idempotent insert; suppresses duplicates
 *   • markDelivered             — pending → delivered
 *   • markRead                  — delivered → read
 *   • expireStaleNotifications  — pending/delivered → expired (TTL sweep)
 *
 * Every write validates the transition via `isValidTransition` before it
 * touches the database, so illegal transitions are caught at the application
 * layer rather than relying on ad-hoc checks in routes or background workers.
 *
 * Deduplication
 * ─────────────
 * The `Notification` table enforces a unique constraint on
 * (targetWallet, sourceEventId).  When a duplicate is detected the
 * function returns { status: 'duplicate', existing: <existingRow> } instead
 * of throwing.  Callers should increment a metrics counter and move on.
 *
 * Wallet Privacy
 * ──────────────
 * `targetWallet` is a full Stellar public key.  It is stored verbatim because
 * it is essential for notification routing (the wallet is the subject of the
 * query).  Presentation-layer callers (CSV exports, debug logs) should use
 * `pseudonymizeWallet` from wallet-privacy.ts.  This module never logs wallet
 * addresses at INFO level or above.
 *
 * Retention
 * ─────────
 * Notification rows expire after NOTIFICATION_TTL_MS (30 days by default).
 * The TTL sweep (`expireStaleNotifications`) is intended to run as a
 * background cron every hour alongside the keeper and stats-scheduler jobs.
 * Expired rows are NOT deleted — they are transitioned to `Expired` status so
 * the audit trail is preserved.  Hard-deletion is handled by the archive job
 * (indexer/src/archive.ts) using the same tiered-retention rules as other
 * hot/warm tables.
 */

import prisma from '../db.js';
import { logger } from '../logger.js';
import {
  isValidTransition,
  notificationExpiresAt,
  type NotificationDeliveryStatus,
  type IndexerNotification,
} from './notification-model.js';

// ── Types ──────────────────────────────────────────────────────────────────────

export interface CreateNotificationResult {
  status: 'created' | 'duplicate';
  id: number;
  notificationId: string;
}

export interface TransitionResult {
  success: boolean;
  /** The final status after the attempted transition. */
  status: NotificationDeliveryStatus;
  /** Set when success is false. */
  reason?: 'invalid_transition' | 'not_found' | 'db_error';
}

// ── Create ─────────────────────────────────────────────────────────────────────

/**
 * Persist a notification for a target wallet, derived from an
 * IndexerNotification DTO.  Idempotent: if a row already exists for the
 * (targetWallet, sourceEventId) pair the existing row is returned with
 * status `'duplicate'`.
 *
 * @param notification  The DTO produced by `buildNotification`.
 * @param targetWallet  The wallet address this record is for.
 * @param sourceEventId The numeric PK of the source `MarketplaceEvent` row.
 * @param now           Injected clock (for testing).
 */
export async function createNotificationRecord(
  notification: IndexerNotification,
  targetWallet: string,
  sourceEventId: number,
  now: Date = new Date()
): Promise<CreateNotificationResult> {
  const expiresAt = notificationExpiresAt(now);

  try {
    const row = await prisma.notification.create({
      data: {
        notificationId:  notification.id,
        targetWallet,
        eventType:       notification.eventType,
        domain:          notification.domain,
        priority:        notification.priority,
        summary:         notification.summary,
        resourceId:      notification.resourceId,
        resourceType:    notification.resourceType,
        amount:          notification.amount,
        token:           notification.token,
        ledgerSequence:  notification.ledgerSequence,
        ledgerTimestamp: notification.ledgerTimestamp
          ? new Date(notification.ledgerTimestamp)
          : null,
        status:          'Pending',
        expiresAt,
        sourceEventId,
      },
      select: { id: true, notificationId: true },
    });
    return { status: 'created', id: row.id, notificationId: row.notificationId };
  } catch (err: unknown) {
    // Prisma unique-constraint violation → duplicate
    const isPrismaConflict =
      typeof err === 'object' &&
      err !== null &&
      'code' in err &&
      (err as { code: string }).code === 'P2002';

    if (isPrismaConflict) {
      const existing = await prisma.notification.findUnique({
        where: { targetWallet_sourceEventId: { targetWallet, sourceEventId } },
        select: { id: true, notificationId: true },
      });
      if (existing) {
        logger.debug('[NotificationStates] duplicate suppressed', {
          notificationId: notification.id,
          sourceEventId,
        });
        return { status: 'duplicate', id: existing.id, notificationId: existing.notificationId };
      }
    }
    throw err;
  }
}

// ── markDelivered ──────────────────────────────────────────────────────────────

/**
 * Transition a notification from `Pending` → `Delivered`.
 *
 * Called by the SSE delivery pipeline or the polling endpoint once it has
 * confirmed the notification reached the wallet's connection.
 */
export async function markDelivered(
  notificationDbId: number,
  now: Date = new Date()
): Promise<TransitionResult> {
  return _transition(notificationDbId, 'pending', 'delivered', { deliveredAt: now });
}

// ── markRead ───────────────────────────────────────────────────────────────────

/**
 * Transition a notification from `Delivered` → `Read`.
 *
 * Called by the `POST /wallets/:address/notifications/:id/read` route when
 * the wallet owner explicitly dismisses or opens a notification.
 */
export async function markRead(
  notificationDbId: number,
  now: Date = new Date()
): Promise<TransitionResult> {
  return _transition(notificationDbId, 'delivered', 'read', { readAt: now });
}

// ── expireStaleNotifications ──────────────────────────────────────────────────

/**
 * TTL sweep: transition all `Pending` or `Delivered` rows whose `expiresAt`
 * is in the past to `Expired`.
 *
 * Returns the number of rows updated.  Intended to be called by a cron job
 * every hour (align with stats-scheduler cadence).
 *
 * This is a bulk UPDATE rather than row-by-row to keep the sweep fast;
 * it bypasses the per-row transition guard intentionally since all rows
 * in the WHERE clause are guaranteed to be in a valid pre-expired state.
 */
export async function expireStaleNotifications(now: Date = new Date()): Promise<number> {
  const result = await prisma.notification.updateMany({
    where: {
      status: { in: ['Pending', 'Delivered'] },
      expiresAt: { lt: now },
    },
    data: { status: 'Expired', updatedAt: now },
  });
  if (result.count > 0) {
    logger.info('[NotificationStates] expired stale notifications', { count: result.count });
  }
  return result.count;
}

// ── Internal transition helper ─────────────────────────────────────────────────

async function _transition(
  notificationDbId: number,
  expectedCurrent: NotificationDeliveryStatus,
  next: NotificationDeliveryStatus,
  extraData: Partial<{ deliveredAt: Date; readAt: Date }>
): Promise<TransitionResult> {
  if (!isValidTransition(expectedCurrent, next)) {
    return { success: false, status: expectedCurrent, reason: 'invalid_transition' };
  }

  try {
    // Map to Prisma enum strings (PascalCase in the DB, lower-case in our TS type)
    const currentPrisma = toPrismaStatus(expectedCurrent);
    const nextPrisma    = toPrismaStatus(next);

    const updated = await prisma.notification.updateMany({
      where: { id: notificationDbId, status: currentPrisma },
      data:  { status: nextPrisma, ...extraData },
    });

    if (updated.count === 0) {
      // Either not found or already in a different state (race)
      const existing = await prisma.notification.findUnique({
        where:  { id: notificationDbId },
        select: { status: true },
      });
      if (!existing) {
        return { success: false, status: expectedCurrent, reason: 'not_found' };
      }
      const currentStatus = fromPrismaStatus(existing.status);
      return { success: false, status: currentStatus, reason: 'invalid_transition' };
    }

    return { success: true, status: next };
  } catch {
    return { success: false, status: expectedCurrent, reason: 'db_error' };
  }
}

// ── Prisma ↔ TS status converters ─────────────────────────────────────────────

/**
 * Map our lowercase TS type to the Prisma PascalCase enum string.
 * Prisma stores `NotificationDeliveryStatus` values as PascalCase in the DB.
 */
function toPrismaStatus(s: NotificationDeliveryStatus): string {
  const MAP: Record<NotificationDeliveryStatus, string> = {
    pending:   'Pending',
    delivered: 'Delivered',
    read:      'Read',
    expired:   'Expired',
    duplicate: 'Duplicate',
  };
  return MAP[s];
}

/**
 * Map a Prisma PascalCase string back to our lowercase TS type.
 * Falls back to `'pending'` for any unrecognised value.
 */
function fromPrismaStatus(s: string): NotificationDeliveryStatus {
  const MAP: Record<string, NotificationDeliveryStatus> = {
    Pending:   'pending',
    Delivered: 'delivered',
    Read:      'read',
    Expired:   'expired',
    Duplicate: 'duplicate',
  };
  return MAP[s] ?? 'pending';
}
