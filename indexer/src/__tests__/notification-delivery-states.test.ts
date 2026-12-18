/**
 * notification-delivery-states.test.ts — Issue #1262
 *
 * Tests for the notification delivery state machine:
 *   • `notificationDedupKey`     — deterministic ID construction
 *   • `isValidTransition`        — allowed / disallowed transitions
 *   • `notificationExpiresAt`    — TTL computation
 *   • `createNotificationRecord` — idempotent insert, duplicate detection
 *   • `markDelivered`            — pending → delivered
 *   • `markRead`                 — delivered → read
 *   • `expireStaleNotifications` — bulk TTL sweep
 *   • `POST /wallets/:a/notifications/:id/read` HTTP route
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import express from 'express';
import request from 'supertest';

// ── Mocks ─────────────────────────────────────────────────────────────────────

const mockNotification = {
  create: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
};

const mockPrisma = vi.hoisted(() => ({
  marketplaceEvent: { findMany: vi.fn(), count: vi.fn() },
  notification: mockNotification,
}));

vi.mock('../db.js', () => ({ default: mockPrisma }));
vi.mock('../redis.js', () => ({
  default: { isReady: false, get: vi.fn(), set: vi.fn(), on: vi.fn() },
}));
vi.mock('../realtime/index.js', () => ({
  hub: { connectionCount: 0, attachClient: vi.fn() },
  ensureRealtimeStarted: vi.fn(),
}));
vi.mock('../logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock('../api/auth-middleware.js', () => ({
  authMiddleware: () => (_req: any, _res: any, next: any) => next(),
  classifyRoute:  () => 'public',
  operatorActorLabel: () => 'operator:test',
}));

// ── Imports under test ────────────────────────────────────────────────────────

import {
  notificationDedupKey,
  isValidTransition,
  notificationExpiresAt,
  NOTIFICATION_TTL_MS,
  type NotificationDeliveryStatus,
} from '../notification/notification-model';
import {
  createNotificationRecord,
  markDelivered,
  markRead,
  expireStaleNotifications,
} from '../notification/notification-states';
import { classifyEvent, buildNotification } from '../notification/index';
import notificationRouter from '../api/notification-routes';

// ── Helpers ───────────────────────────────────────────────────────────────────

const VALID_WALLET = 'GABC1234567890123456789012345678901234567890123456';

function makeNotification(overrides: Partial<Record<string, unknown>> = {}) {
  const cls = classifyEvent('ARTWORK_SOLD');
  return buildNotification(
    {
      id: 1,
      eventType: 'ARTWORK_SOLD',
      listingId: '10',
      actor: VALID_WALLET,
      data: { listing_id: '10', price: '10000000', buyer: VALID_WALLET },
      ledgerSequence: 1000,
      ledgerTimestamp: new Date('2025-01-01T12:00:00Z'),
      ...overrides,
    },
    cls,
    VALID_WALLET
  );
}

const app = express();
app.use(express.json());
app.use(notificationRouter);

// ── notificationDedupKey ───────────────────────────────────────────────────────

describe('notificationDedupKey', () => {
  it('produces deterministic output for same inputs', () => {
    const k1 = notificationDedupKey('ARTWORK_SOLD', '42', 1000);
    const k2 = notificationDedupKey('ARTWORK_SOLD', '42', 1000);
    expect(k1).toBe(k2);
  });

  it('uses "global" when resourceId is null', () => {
    const k = notificationDedupKey('CONTRACT_PAUSED', null, 500);
    expect(k).toBe('CONTRACT_PAUSED:global:500');
  });

  it('distinguishes different event types', () => {
    const k1 = notificationDedupKey('ARTWORK_SOLD', '1', 100);
    const k2 = notificationDedupKey('BID_PLACED', '1', 100);
    expect(k1).not.toBe(k2);
  });

  it('distinguishes different ledger sequences', () => {
    const k1 = notificationDedupKey('ARTWORK_SOLD', '1', 100);
    const k2 = notificationDedupKey('ARTWORK_SOLD', '1', 101);
    expect(k1).not.toBe(k2);
  });

  it('distinguishes different resource ids', () => {
    const k1 = notificationDedupKey('BID_PLACED', '1', 100);
    const k2 = notificationDedupKey('BID_PLACED', '2', 100);
    expect(k1).not.toBe(k2);
  });
});

// ── isValidTransition ─────────────────────────────────────────────────────────

describe('isValidTransition', () => {
  const cases: Array<[NotificationDeliveryStatus, NotificationDeliveryStatus, boolean]> = [
    // allowed
    ['pending',   'delivered', true],
    ['pending',   'duplicate', true],
    ['pending',   'expired',   true],
    ['delivered', 'read',      true],
    ['delivered', 'expired',   true],
    // disallowed
    ['pending',   'read',      false],
    ['delivered', 'pending',   false],
    ['delivered', 'duplicate', false],
    ['read',      'delivered', false],
    ['read',      'pending',   false],
    ['expired',   'pending',   false],
    ['expired',   'delivered', false],
    ['duplicate', 'pending',   false],
    ['duplicate', 'delivered', false],
  ];

  for (const [from, to, expected] of cases) {
    it(`${from} → ${to}: ${expected ? 'allowed' : 'disallowed'}`, () => {
      expect(isValidTransition(from, to)).toBe(expected);
    });
  }

  it('terminal states have no valid outbound transitions', () => {
    const terminals: NotificationDeliveryStatus[] = ['read', 'expired', 'duplicate'];
    const all: NotificationDeliveryStatus[] = ['pending', 'delivered', 'read', 'expired', 'duplicate'];
    for (const terminal of terminals) {
      for (const next of all) {
        expect(isValidTransition(terminal, next)).toBe(false);
      }
    }
  });
});

// ── notificationExpiresAt ─────────────────────────────────────────────────────

describe('notificationExpiresAt', () => {
  it('returns a date NOTIFICATION_TTL_MS in the future from the given now', () => {
    const now = new Date('2026-01-01T00:00:00Z');
    const expires = notificationExpiresAt(now);
    expect(expires.getTime() - now.getTime()).toBe(NOTIFICATION_TTL_MS);
  });

  it('NOTIFICATION_TTL_MS is 30 days in milliseconds', () => {
    expect(NOTIFICATION_TTL_MS).toBe(30 * 24 * 60 * 60 * 1000);
  });
});

// ── createNotificationRecord ──────────────────────────────────────────────────

describe('createNotificationRecord', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns created status on successful insert', async () => {
    mockNotification.create.mockResolvedValue({ id: 1, notificationId: 'ARTWORK_SOLD:10:1000' });

    const notif = makeNotification();
    const result = await createNotificationRecord(notif, VALID_WALLET, 42);

    expect(result.status).toBe('created');
    expect(result.id).toBe(1);
    expect(result.notificationId).toBe('ARTWORK_SOLD:10:1000');
  });

  it('returns duplicate status on P2002 conflict', async () => {
    const conflictErr = { code: 'P2002', message: 'Unique constraint failed' };
    mockNotification.create.mockRejectedValue(conflictErr);
    mockNotification.findUnique.mockResolvedValue({ id: 2, notificationId: 'ARTWORK_SOLD:10:1000' });

    const notif = makeNotification();
    const result = await createNotificationRecord(notif, VALID_WALLET, 42);

    expect(result.status).toBe('duplicate');
    expect(result.id).toBe(2);
  });

  it('propagates non-conflict database errors', async () => {
    mockNotification.create.mockRejectedValue(new Error('connection lost'));

    const notif = makeNotification();
    await expect(createNotificationRecord(notif, VALID_WALLET, 42)).rejects.toThrow(
      'connection lost'
    );
  });

  it('writes the correct Prisma fields', async () => {
    mockNotification.create.mockResolvedValue({ id: 1, notificationId: 'ARTWORK_SOLD:10:1000' });

    const notif = makeNotification();
    await createNotificationRecord(notif, VALID_WALLET, 99, new Date('2026-01-01T00:00:00Z'));

    const createCall = mockNotification.create.mock.calls[0][0];
    expect(createCall.data.targetWallet).toBe(VALID_WALLET);
    expect(createCall.data.sourceEventId).toBe(99);
    expect(createCall.data.status).toBe('Pending');
    expect(createCall.data.expiresAt).toBeInstanceOf(Date);
    // expiresAt should be 30 days after the injected `now`
    const expectedExpiry = new Date('2026-01-01T00:00:00Z').getTime() + NOTIFICATION_TTL_MS;
    expect(createCall.data.expiresAt.getTime()).toBe(expectedExpiry);
  });
});

// ── markDelivered ─────────────────────────────────────────────────────────────

describe('markDelivered', () => {
  beforeEach(() => vi.clearAllMocks());

  it('succeeds when the row is Pending', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 1 });

    const result = await markDelivered(1);
    expect(result.success).toBe(true);
    expect(result.status).toBe('delivered');
  });

  it('reports invalid_transition when already delivered', async () => {
    // updateMany returns 0 (the WHERE status=Pending matched nothing)
    mockNotification.updateMany.mockResolvedValue({ count: 0 });
    mockNotification.findUnique.mockResolvedValue({ status: 'Delivered' });

    const result = await markDelivered(1);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('invalid_transition');
    expect(result.status).toBe('delivered');
  });

  it('reports not_found when the row does not exist', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 0 });
    mockNotification.findUnique.mockResolvedValue(null);

    const result = await markDelivered(999);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('not_found');
  });
});

// ── markRead ──────────────────────────────────────────────────────────────────

describe('markRead', () => {
  beforeEach(() => vi.clearAllMocks());

  it('succeeds when the row is Delivered', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 1 });

    const result = await markRead(1);
    expect(result.success).toBe(true);
    expect(result.status).toBe('read');
  });

  it('reports invalid_transition for Pending rows (must deliver first)', async () => {
    // markRead is guarded by isValidTransition(delivered → read), so it
    // will never reach the DB for a Pending row — the guard fires first.
    // We verify the guard by calling directly with 'pending' as expectedCurrent.
    // The public markRead calls _transition('delivered', 'read') so it also
    // fails to match a row that has status=Pending.
    mockNotification.updateMany.mockResolvedValue({ count: 0 });
    mockNotification.findUnique.mockResolvedValue({ status: 'Pending' });

    const result = await markRead(1);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('invalid_transition');
  });

  it('reports invalid_transition for already-read rows', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 0 });
    mockNotification.findUnique.mockResolvedValue({ status: 'Read' });

    const result = await markRead(1);
    expect(result.success).toBe(false);
    expect(result.reason).toBe('invalid_transition');
  });
});

// ── expireStaleNotifications ──────────────────────────────────────────────────

describe('expireStaleNotifications', () => {
  beforeEach(() => vi.clearAllMocks());

  it('calls updateMany with status in [Pending, Delivered] and expiresAt < now', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 5 });

    const now = new Date('2026-06-01T00:00:00Z');
    const count = await expireStaleNotifications(now);

    expect(count).toBe(5);
    const updateCall = mockNotification.updateMany.mock.calls[0][0];
    expect(updateCall.where.status.in).toContain('Pending');
    expect(updateCall.where.status.in).toContain('Delivered');
    expect(updateCall.where.expiresAt.lt).toEqual(now);
    expect(updateCall.data.status).toBe('Expired');
  });

  it('returns 0 when no rows are stale', async () => {
    mockNotification.updateMany.mockResolvedValue({ count: 0 });
    const count = await expireStaleNotifications();
    expect(count).toBe(0);
  });
});

// ── POST /wallets/:address/notifications/:id/read ─────────────────────────────

describe('POST /wallets/:address/notifications/:id/read', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns 200 and updated status when transition succeeds', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue({
      id: 1,
      targetWallet: VALID_WALLET,
      status: 'Delivered',
      notificationId: 'ARTWORK_SOLD:10:1000',
    });
    mockNotification.updateMany.mockResolvedValue({ count: 1 });

    const res = await request(app)
      .post(`/wallets/${VALID_WALLET}/notifications/1/read`)
      .expect(200);

    expect(res.body).toMatchObject({ id: 1, status: 'read' });
  });

  it('returns 400 for a malformed wallet address', async () => {
    await request(app)
      .post('/wallets/bad-address/notifications/1/read')
      .expect(400);
  });

  it('returns 400 for a non-integer notification id', async () => {
    await request(app)
      .post(`/wallets/${VALID_WALLET}/notifications/abc/read`)
      .expect(400);
  });

  it('returns 404 when notification does not exist', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue(null);

    await request(app)
      .post(`/wallets/${VALID_WALLET}/notifications/999/read`)
      .expect(404);
  });

  it('returns 403 when notification belongs to a different wallet', async () => {
    mockPrisma.notification.findUnique.mockResolvedValue({
      id: 1,
      targetWallet: 'GDIFFERENTWALLET1234567890123456789012345678901234',
      status: 'Delivered',
      notificationId: 'ARTWORK_SOLD:10:1000',
    });

    await request(app)
      .post(`/wallets/${VALID_WALLET}/notifications/1/read`)
      .expect(403);
  });

  it('returns 409 when transition is invalid (already read)', async () => {
    mockPrisma.notification.findUnique
      .mockResolvedValueOnce({
        id: 1,
        targetWallet: VALID_WALLET,
        status: 'Read',
        notificationId: 'ARTWORK_SOLD:10:1000',
      })
      // second call from inside _transition's fallback
      .mockResolvedValueOnce({ status: 'Read' });
    mockNotification.updateMany.mockResolvedValue({ count: 0 });

    await request(app)
      .post(`/wallets/${VALID_WALLET}/notifications/1/read`)
      .expect(409);
  });
});
