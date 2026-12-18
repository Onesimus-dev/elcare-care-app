/**
 * notification/index.ts — public surface for the notification subsystem.
 *
 * Re-exports the event priority model, notification builder, delivery state
 * machine, and persistence helpers so routes.ts and tests can import from a
 * single path.
 *
 * Issue #1262 adds delivery-state types and state-transition helpers.
 */

export { classifyEvent, isWalletInvolved, EVENT_CLASSIFICATIONS } from './event-priority.js';
export type { EventClassification, EventPriority, EventDomain } from './event-priority.js';

export {
  buildNotification,
  buildSummary,
  notificationDedupKey,
  isValidTransition,
  notificationExpiresAt,
  NOTIFICATION_TTL_MS,
} from './notification-model.js';
export type {
  IndexerNotification,
  NotificationDeliveryStatus,
} from './notification-model.js';

export {
  createNotificationRecord,
  markDelivered,
  markRead,
  expireStaleNotifications,
} from './notification-states.js';
export type {
  CreateNotificationResult,
  TransitionResult,
} from './notification-states.js';
