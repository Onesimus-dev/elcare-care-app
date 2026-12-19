/**
 * lib/notifications/permission-copy.ts
 *
 * Issue #1247 — Canonical notification permission copy and Web Notifications
 * API state mapping (`prompt`, `granted`, `denied`, `unsupported`, `later`).
 *
 * Per MDN Notifications API specification:
 *  - `Notification.permission` is `"default" | "granted" | "denied"`.
 *  - `"default"` must be treated as not granted and split in UI copy into
 *    `"prompt"` (user has not decided) and `"later"` (user deferred).
 *  - `Notification.requestPermission()` must only be invoked from an explicit
 *    user gesture and only operates in secure contexts (HTTPS / localhost).
 *  - In-app SSE Notification Center alerts remain active regardless of browser
 *    permission, giving `denied` and `unsupported` states a working alternative.
 */

export type NotificationPermissionState =
  | "prompt"
  | "granted"
  | "denied"
  | "unsupported"
  | "later";

export interface NotificationPermissionCopy {
  state: NotificationPermissionState;
  badge: string;
  heading: string;
  /** Clear explanation of what notifications do and why permission is requested. */
  purpose: string;
  /** Additional state-specific guidance or browser settings instructions. */
  detail: string;
  /** Usable alternative that works without browser permission. */
  alternative: string;
  primaryActionLabel?: string;
  secondaryActionLabel?: string;
  settingsInstructions?: string;
}

export const NOTIFICATION_PERMISSION_COPY: Record<
  NotificationPermissionState,
  NotificationPermissionCopy
> = {
  prompt: {
    state: "prompt",
    badge: "Browser alerts off",
    heading: "Get timely browser alerts for watched activity",
    purpose:
      "Browser notifications alert you when a watched auction is ending, an offer is accepted, a listing sells, or a scheduled reminder is due—even when this tab is in the background.",
    detail:
      "Alerts are generated locally from live marketplace events for items you watch. You can turn categories on or off anytime.",
    alternative:
      "If you skip browser alerts, live updates will still appear in the in-app Notification Center.",
    primaryActionLabel: "Enable browser alerts",
    secondaryActionLabel: "Maybe later",
  },
  granted: {
    state: "granted",
    badge: "Browser alerts on",
    heading: "Browser notifications are enabled",
    purpose:
      "You will receive browser alerts for enabled categories such as ending auctions, accepted offers, sales, and scheduled reminders.",
    detail:
      "Use the category toggles below to choose which events notify you, or revoke site permission anytime in your browser settings.",
    alternative:
      "All notifications are also recorded in your in-app Notification Center.",
  },
  denied: {
    state: "denied",
    badge: "Browser alerts blocked",
    heading: "Browser notifications are currently blocked",
    purpose:
      "Your browser is blocking notification prompts for this site, so desktop and background alerts cannot be shown.",
    detail:
      "You can re-enable them in your browser site settings whenever you want.",
    settingsInstructions:
      "Click the site-info or lock icon in your browser address bar, open Site Settings → Notifications, set it to Allow, and reload this page.",
    alternative:
      "In-app notifications are still active: keep using the Notification Center bell and your notification preferences in Settings for live updates.",
  },
  unsupported: {
    state: "unsupported",
    badge: "Browser alerts unavailable",
    heading: "Browser notifications aren't supported here",
    purpose:
      "This browser, private browsing window, or non-HTTPS connection does not support Web Notifications.",
    detail:
      "Switch to a supported browser over HTTPS to enable desktop alerts.",
    alternative:
      "In-app notifications still work normally: check the Notification Center bell for live marketplace updates and manage categories in Settings.",
  },
  later: {
    state: "later",
    badge: "Decide later",
    heading: "Browser alerts paused for now",
    purpose:
      "You chose not to enable browser alerts right now. We will not prompt you automatically.",
    detail:
      "You can turn browser notifications on anytime if you want background alerts for ending auctions, accepted offers, or reminders.",
    alternative:
      "Live updates continue to appear in your in-app Notification Center while you browse.",
    primaryActionLabel: "Turn on browser alerts",
  },
};

const DEFERRED_STORAGE_KEY = "elcarehub:notification-permission-later";

export function isNotificationLaterDeferred(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(DEFERRED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

export function setNotificationLaterDeferred(deferred: boolean): void {
  if (typeof window === "undefined") return;
  try {
    if (deferred) {
      window.localStorage.setItem(DEFERRED_STORAGE_KEY, "true");
    } else {
      window.localStorage.removeItem(DEFERRED_STORAGE_KEY);
    }
  } catch {
    // Storage unavailable (e.g. private browsing) — degrade gracefully to in-memory state.
  }
}

/**
 * Resolve the canonical UI permission state from the Web Notifications API.
 * O(1) time and O(1) space.
 */
export function resolveNotificationPermissionState(
  deferred: boolean = isNotificationLaterDeferred()
): NotificationPermissionState {
  if (typeof window === "undefined") return "unsupported";
  if (typeof window.isSecureContext === "boolean" && !window.isSecureContext) {
    return "unsupported";
  }
  if (typeof window.Notification === "undefined") {
    return "unsupported";
  }

  const raw = window.Notification.permission;
  if (raw === "granted") return "granted";
  if (raw === "denied") return "denied";
  return deferred ? "later" : "prompt";
}

/**
 * Request browser notification permission from an explicit user gesture.
 * Returns the resulting canonical `NotificationPermissionState`.
 */
export async function requestBrowserNotificationPermission(): Promise<NotificationPermissionState> {
  if (
    typeof window === "undefined" ||
    (typeof window.isSecureContext === "boolean" && !window.isSecureContext) ||
    typeof window.Notification === "undefined" ||
    typeof window.Notification.requestPermission !== "function"
  ) {
    return "unsupported";
  }

  try {
    const result = await window.Notification.requestPermission();
    if (result === "granted") {
      setNotificationLaterDeferred(false);
      return "granted";
    }
    if (result === "denied") {
      setNotificationLaterDeferred(false);
      return "denied";
    }
    // User dismissed native prompt without choosing — treat as deferred ("later")
    setNotificationLaterDeferred(true);
    return "later";
  } catch {
    return resolveNotificationPermissionState();
  }
}
