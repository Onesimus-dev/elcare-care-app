// ─────────────────────────────────────────────────────────────
// lib/notifications/store.ts
// ─────────────────────────────────────────────────────────────

import type { CareReminder, ScheduleReminderRequest, ReceiptUpdateRequest, NotificationStatus } from "./types";

// In-memory store for reminders. In production this would be backed by
// PostgreSQL or Redis, but for the feature branch we keep it in-process
// so the scheduler and API routes can share state without extra deps.
//
// Storage & privacy behavior:
// - This store is process-local (server memory only). It is NOT persisted to
//   browser storage (localStorage/sessionStorage) and is lost on process
//   restart. It is never written to the client.
// - Reminders are keyed by `userId`, not by wallet address. No reminder is
//   bound to, or inferred to belong to, a wallet; a disconnected wallet does
//   not change reminder ownership or visibility.
// - Client-side notification read/preference state (e.g. dismissed/read
//   flags) is handled by the watchlist/notification localStorage model, which
//   is scoped per browser and wallet-bound only while that wallet is
//   connected. On logout or wallet change, that local state is cleared and
//   never re-attributed to a wallet that is no longer connected.
// - Cross-tab synchronization of client notification state is handled by the
//   watchlist/notification storage layer (storage events), not by this store.
const reminders = new Map<string, CareReminder>();
const userIndex = new Map<string, Set<string>>();

export function insertReminder(input: ScheduleReminderRequest): CareReminder {
  const now = new Date().toISOString();
  const reminder: CareReminder = {
    id: crypto.randomUUID(),
    userId: input.userId,
    kind: input.kind,
    title: input.title,
    message: input.message,
    scheduledAt: input.scheduledAt,
    timezone: input.timezone,
    channel: input.channel,
    status: "pending",
    createdAt: now,
    updatedAt: now,
  };

  reminders.set(reminder.id, reminder);
  const bucket = userIndex.get(input.userId) ?? new Set<string>();
  bucket.add(reminder.id);
  userIndex.set(input.userId, bucket);

  return reminder;
}

export function getReminder(id: string): CareReminder | undefined {
  return reminders.get(id);
}

export function getRemindersForUser(userId: string): CareReminder[] {
  const ids = userIndex.get(userId);
  if (!ids) return [];
  const result: CareReminder[] = [];
  for (const id of Array.from(ids)) {
    const reminder = reminders.get(id);
    if (reminder) {
      result.push(reminder);
    } else {
      // Stale index entry — reminder was deleted without updating the index.
      // Self-heal by removing it now.
      ids.delete(id);
    }
  }
  return result;
}

export function updateReminderReceipt(id: string, update: ReceiptUpdateRequest): CareReminder | undefined {
  const existing = reminders.get(id);
  if (!existing) return undefined;

  const next: CareReminder = {
    ...existing,
    status: update.status,
    updatedAt: new Date().toISOString(),
  };

  if (update.deliveredAt) next.deliveredAt = update.deliveredAt;
  if (update.readAt) next.readAt = update.readAt;
  if (update.failedReason) next.failedReason = update.failedReason;

  reminders.set(id, next);
  return next;
}

export function markReminderSent(id: string): CareReminder | undefined {
  return updateReminderReceipt(id, { status: "sent" });
}

export function markReminderDelivered(id: string, at?: string): CareReminder | undefined {
  return updateReminderReceipt(id, {
    status: "delivered",
    deliveredAt: at ?? new Date().toISOString(),
  });
}

export function markReminderRead(id: string, at?: string): CareReminder | undefined {
  return updateReminderReceipt(id, {
    status: "read",
    readAt: at ?? new Date().toISOString(),
  });
}

export function markReminderFailed(id: string, reason: string): CareReminder | undefined {
  return updateReminderReceipt(id, {
    status: "failed",
    failedReason: reason,
  });
}

export function listAllReminders(): CareReminder[] {
  return Array.from(reminders.values());
}
