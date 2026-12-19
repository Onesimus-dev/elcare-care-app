// ─────────────────────────────────────────────────────────────
// app/settings/page.tsx — Settings Page for Wallet/Network Preferences
// ─────────────────────────────────────────────────────────────

"use client";

import { useState, useEffect, useCallback, useMemo } from "react";
import { useWalletContext } from "@/context/WalletContext";
import { getLocalePreferences, setLocalePreferences } from "@/lib/format";
import { useLocale } from "@/context/LocaleContext";
import {
  NOTIFICATION_PERMISSION_COPY,
  NotificationPermissionState,
  requestBrowserNotificationPermission,
  resolveNotificationPermissionState,
  setNotificationLaterDeferred,
} from "@/lib/notifications/permission-copy";
import {
  Settings,
  Wallet,
  Network,
  Shield,
  Globe,
  Bell,
  Eye,
  EyeOff,
  Save,
  RefreshCw,
  Check,
  X,
  AlertTriangle,
  Info,
  ExternalLink,
  Download,
  Trash2,
  Loader2,
  FileJson
} from "lucide-react";

// ── Privacy requests (Issue #543) ───────────────────────────────
//
// Mirrors the record shape returned by indexer/src/api/privacy-routes.ts
// via the frontend proxy at /api/privacy/requests.

type PrivacyRequestType = "EXPORT" | "DELETION";
type PrivacyRequestStatus =
  | "PENDING"
  | "VERIFIED"
  | "PROCESSING"
  | "COMPLETED"
  | "REJECTED"
  | "FAILED";

interface PrivacyRequestRecord {
  id: string;
  type: PrivacyRequestType;
  status: PrivacyRequestStatus;
  requestedAt: string;
  completedAt: string | null;
  exportPayload: unknown;
  retainedRecordsNote: string | null;
}

export default function SettingsPage() {
  const { 
    publicKey, 
    isConnected, 
    isWrongNetwork, 
    disconnect, 
    networkPassphrase,
    status 
  } = useWalletContext();
  const { t, locale } = useLocale();

  // Derive a human-readable network name from the passphrase
  const network = networkPassphrase?.includes('Test SDF')
    ? 'testnet'
    : networkPassphrase?.includes('Public Global')
      ? 'public'
      : networkPassphrase
        ? 'futurenet'
        : 'public';

  const localePrefs = getLocalePreferences();

  const [settings, setSettings] = useState({
    // Network Settings
    preferredNetwork: network || 'public',
    autoSwitchNetwork: true,

    // Wallet Settings
    showBalance: true,
    showTransactionHistory: true,
    confirmTransactions: true,

    // Notification Settings
    priceAlerts: true,
    offerUpdates: true,
    auctionEndings: true,

    // Privacy Settings
    rememberWallet: true, // Will be loaded from preferences
    showProfilePublicly: true,
    shareActivityData: false,

    // Display Settings — wired to localePrefs for Issue #67
    theme: 'dark',
    language: localePrefs.locale,
    timeZone: localePrefs.timeZone,
    currency: 'XLM'
  });

  // Keep the language selector in sync when the active locale changes elsewhere.
  useEffect(() => {
    setSettings(prev => (prev.language === locale ? prev : { ...prev, language: locale }));
  }, [locale]);

  // Load wallet preferences on mount
  useEffect(() => {
    const { getWalletPreferences } = require('@/lib/wallet-preferences');
    const prefs = getWalletPreferences();
    setSettings(prev => ({ ...prev, rememberWallet: prefs.rememberWallet }));
  }, []);

  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [notificationPermission, setNotificationPermission] =
    useState<NotificationPermissionState>("unsupported");
  const [requestingNotificationPermission, setRequestingNotificationPermission] =
    useState(false);

  useEffect(() => {
    setNotificationPermission(resolveNotificationPermissionState());
  }, []);

  const notificationPermissionCopy =
    NOTIFICATION_PERMISSION_COPY[notificationPermission];

  const handleEnableBrowserNotifications = async () => {
    setRequestingNotificationPermission(true);
    try {
      const next = await requestBrowserNotificationPermission();
      setNotificationPermission(next);
    } finally {
      setRequestingNotificationPermission(false);
    }
  };

  const handleDeferBrowserNotifications = () => {
    setNotificationLaterDeferred(true);
    setNotificationPermission("later");
  };

  // ── Privacy requests (Issue #543) ─────────────────────────────
  const [privacyRequests, setPrivacyRequests] = useState<PrivacyRequestRecord[]>([]);
  const [privacyLoading, setPrivacyLoading] = useState(false);
  const [privacyActionPending, setPrivacyActionPending] = useState<PrivacyRequestType | null>(null);
  const [privacyError, setPrivacyError] = useState<string | null>(null);

  const loadPrivacyRequests = async () => {
    if (!publicKey) return;
    setPrivacyLoading(true);
    setPrivacyError(null);
    try {
      const res = await fetch("/api/privacy/requests", {
        headers: { "x-wallet-address": publicKey },
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? t("settings.privacy.loadError"));
      setPrivacyRequests(Array.isArray(data) ? data : []);
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : t("settings.privacy.loadError"));
    } finally {
      setPrivacyLoading(false);
    }
  };

  useEffect(() => {
    if (isConnected && publicKey) {
      loadPrivacyRequests();
    } else {
      setPrivacyRequests([]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isConnected, publicKey]);

  const submitPrivacyRequest = async (type: PrivacyRequestType) => {
    if (!publicKey) return;
    if (type === "DELETION" && !window.confirm(t("settings.privacy.deletionConfirm"))) {
      return;
    }
    setPrivacyActionPending(type);
    setPrivacyError(null);
    try {
      const res = await fetch("/api/privacy/requests", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-wallet-address": publicKey,
        },
        body: JSON.stringify({ type }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? t("settings.privacy.submitError"));
      await loadPrivacyRequests();
    } catch (err) {
      setPrivacyError(err instanceof Error ? err.message : t("settings.privacy.requestFailed"));
    } finally {
      setPrivacyActionPending(null);
    }
  };

  const downloadExport = (request: PrivacyRequestRecord) => {
    if (typeof window === "undefined" || !request.exportPayload) return;
    const blob = new Blob([JSON.stringify(request.exportPayload, null, 2)], {
      type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `elcarehub-privacy-export-${request.id}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const handleSave = async () => {
    setSaveStatus("pending");
    try {
      // Persist locale and time zone preferences via format utilities (Issue #67)
      setLocalePreferences({ locale: settings.language, timeZone: settings.timeZone });

      // Persist wallet preferences (local storage only — no blockchain transaction)
      const { setWalletPreferences } = require('@/lib/wallet-preferences');
      setWalletPreferences({ rememberWallet: settings.rememberWallet });

      await new Promise(resolve => setTimeout(resolve, 500));
      setLastSavedAt(new Date());
      setSaveStatus("saved");
    } catch (err) {
      console.error("Failed to persist preferences:", err);
      // Never claim an unpersisted setting is saved.
      setSaveStatus("unsaved");
    }
  };

  const handleLanguageChange = (nextLocale: string) => {
    setSettings(prev => ({ ...prev, language: nextLocale }));
    setLocalePreferences({ locale: nextLocale, timeZone: settings.timeZone });
  };

  const handleNetworkSwitch = async (newNetwork: string) => {
    // Network switching is handled by the wallet extension (Freighter).
    // Here we only update the local preference — no blockchain transaction.
    console.info('Network preference set to:', newNetwork);
    updateSettings(prev => ({ ...prev, preferredNetwork: newNetwork }));
  };

  const statusLabel = useMemo(() => {
    if (saveStatus === "pending") return "Saving…";
    if (saveStatus === "unsaved") return "Unsaved changes";
    return "Saved";
  }, [saveStatus]);

  const networks = [
    { id: 'public', name: t("settings.network.public.name"), description: t("settings.network.public.description") },
    { id: 'testnet', name: t("settings.network.testnet.name"), description: t("settings.network.testnet.description") },
    { id: 'futurenet', name: t("settings.network.futurenet.name"), description: t("settings.network.futurenet.description") }
  ];

  const currencies = [
    { code: 'XLM', name: t("settings.currency.xlm") },
    { code: 'USD', name: t("settings.currency.usd") },
    { code: 'EUR', name: t("settings.currency.eur") },
    { code: 'NGN', name: t("settings.currency.ngn") }
  ];

  const languages = [
    { code: 'en-US', name: 'English (US)' },
    { code: 'en-NG', name: 'English (Nigeria)' },
    { code: 'en-GH', name: 'English (Ghana)' },
    { code: 'en-KE', name: 'English (Kenya)' },
    { code: 'es', name: 'Español' },
    { code: 'fr-FR', name: 'Français' },
    { code: 'pt', name: 'Português' },
    { code: 'sw-KE', name: 'Kiswahili' },
    { code: 'am', name: 'አማርኛ (Amharic)' },
    { code: 'ha', name: 'Hausa' },
    { code: 'yo', name: 'Yorùbá' },
    { code: 'ig', name: 'Igbo' },
    { code: 'ar', name: 'العربية (Arabic)' },
  ];

  const timeZones = [
    { value: 'UTC', label: 'UTC' },
    { value: 'Africa/Lagos', label: 'Africa/Lagos (WAT, UTC+1)' },
    { value: 'Africa/Nairobi', label: 'Africa/Nairobi (EAT, UTC+3)' },
    { value: 'Africa/Johannesburg', label: 'Africa/Johannesburg (SAST, UTC+2)' },
    { value: 'Africa/Accra', label: 'Africa/Accra (GMT, UTC+0)' },
    { value: 'Africa/Cairo', label: 'Africa/Cairo (EET, UTC+2)' },
    { value: 'Africa/Abidjan', label: 'Africa/Abidjan (GMT, UTC+0)' },
    { value: 'Africa/Addis_Ababa', label: 'Africa/Addis Ababa (EAT, UTC+3)' },
    { value: 'Africa/Casablanca', label: 'Africa/Casablanca (WET, UTC+0/+1)' },
    { value: 'Africa/Dakar', label: 'Africa/Dakar (GMT, UTC+0)' },
    { value: 'America/New_York', label: 'America/New_York (ET)' },
    { value: 'Europe/London', label: 'Europe/London (GMT/BST)' },
    { value: 'Europe/Paris', label: 'Europe/Paris (CET)' },
    { value: 'Asia/Dubai', label: 'Asia/Dubai (GST, UTC+4)' },
  ];

  if (!isConnected) {
    return (
      <div className="min-h-screen bg-midnight-950 pt-24">
        <div className="mx-auto max-w-4xl px-4 sm:px-6">
          <div className="text-center py-20">
            <Wallet className="mx-auto h-16 w-16 text-brand-400 mb-4" />
            <h1 className="text-2xl font-bold text-white mb-2">{t("settings.connectWallet.title")}</h1>
            <p className="text-gray-400 mb-6">{t("settings.connectWallet.description")}</p>
            <button
              onClick={() => window.location.href = '/'}
              className="inline-flex items-center gap-2 rounded-xl bg-brand-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-500/25 hover:bg-brand-600"
            >
              {t("settings.connectWallet.button")}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-midnight-950 pt-24">
      <div className="mx-auto max-w-4xl px-4 sm:px-6">
        {/* Header */}
        <div className="mb-8">
          <div className="flex items-center gap-3 mb-2">
            <Settings className="h-6 w-6 text-brand-400" />
            <h1 className="text-3xl font-bold text-white">{t("settings.title")}</h1>
          </div>
          <p className="text-gray-400">Manage your wallet, network, and application preferences</p>
          <div className="mt-3 flex items-center gap-2">
            <span
              role="status"
              aria-live="polite"
              className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-xs font-semibold ${
                saveStatus === "pending"
                  ? "bg-brand-500/20 border-brand-500/30 text-brand-400"
                  : saveStatus === "unsaved"
                    ? "bg-terracotta-500/20 border-terracotta-500/30 text-terracotta-400"
                    : "bg-mint-500/20 border-mint-500/30 text-mint-400"
              }`}
            >
              {saveStatus === "pending" ? (
                <RefreshCw className="h-3 w-3 animate-spin" />
              ) : saveStatus === "unsaved" ? (
                <AlertTriangle className="h-3 w-3" />
              ) : (
                <Check className="h-3 w-3" />
              )}
              {statusLabel}
            </span>
            {saveStatus === "saved" && lastSavedAt && (
              <span className="text-xs text-gray-500">
                Last saved {lastSavedAt.toLocaleTimeString()}
              </span>
            )}
            {saveStatus === "unsaved" && (
              <span className="text-xs text-gray-500">
                Changes are not persisted until you save.
              </span>
            )}
          </div>
        </div>

        {/* Network Status Card */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center justify-between mb-4">
            <div className="flex items-center gap-3">
              <Network className="h-5 w-5 text-brand-400" />
              <h2 className="text-lg font-semibold text-white">{t("settings.networkStatus.title")}</h2>
            </div>
            {isWrongNetwork && (
              <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-terracotta-500/20 border border-terracotta-500/30 text-xs font-semibold text-terracotta-400">
                <AlertTriangle className="h-3 w-3" />
                {t("settings.networkStatus.wrongNetwork")}
              </span>
            )}
          </div>
          
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">{t("settings.networkStatus.currentNetwork")}</label>
              <div className="grid grid-cols-1 gap-2">
                {networks.map((net) => (
                  <button
                    key={net.id}
                    onClick={() => handleNetworkSwitch(net.id)}
                    className={`flex items-center justify-between p-3 rounded-lg border transition-all ${
                      settings.preferredNetwork === net.id
                        ? 'bg-brand-500/10 border-brand-500/30 text-brand-400'
                        : 'bg-white/5 border-white/10 text-gray-300 hover:bg-white/10'
                    }`}
                  >
                    <div className="text-left">
                      <div className="font-medium">{net.name}</div>
                      <div className="text-xs opacity-70">{net.description}</div>
                    </div>
                    {settings.preferredNetwork === net.id && <Check className="h-4 w-4" />}
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.networkStatus.autoSwitch")}</div>
                <div className="text-xs text-gray-400">{t("settings.networkStatus.autoSwitchDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, autoSwitchNetwork: !prev.autoSwitchNetwork }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.autoSwitchNetwork ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.autoSwitchNetwork ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Wallet Settings */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <Wallet className="h-5 w-5 text-brand-400" />
            <h2 className="text-lg font-semibold text-white">{t("settings.wallet.title")}</h2>
          </div>
          
          <div className="space-y-4">
            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.wallet.showBalance")}</div>
                <div className="text-xs text-gray-400">{t("settings.wallet.showBalanceDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, showBalance: !prev.showBalance }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.showBalance ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.showBalance ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.wallet.transactionHistory")}</div>
                <div className="text-xs text-gray-400">{t("settings.wallet.transactionHistoryDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, showTransactionHistory: !prev.showTransactionHistory }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.showTransactionHistory ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.showTransactionHistory ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.wallet.confirmTransactions")}</div>
                <div className="text-xs text-gray-400">{t("settings.wallet.confirmTransactionsDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, confirmTransactions: !prev.confirmTransactions }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.confirmTransactions ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.confirmTransactions ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Notification Settings */}
        <div id="notifications" className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <Bell className="h-5 w-5 text-brand-400" />
              <h2 className="text-lg font-semibold text-white">Notifications</h2>
            </div>
            <span
              className="rounded-full bg-white/10 px-2.5 py-0.5 text-xs font-semibold text-gray-300"
              data-testid="settings-notification-permission-badge"
            >
              {notificationPermissionCopy.badge}
            </span>
          </div>

          {/* Browser Notification Permission Copy & Fallback (Issue #1247) */}
          <div
            className="mb-4 rounded-lg bg-white/5 border border-white/10 p-4 space-y-2"
            data-testid="settings-notification-permission-card"
            data-permission-state={notificationPermission}
          >
            <p className="text-sm font-medium text-white">
              {notificationPermissionCopy.heading}
            </p>
            <p className="text-xs text-gray-300 leading-relaxed">
              {notificationPermissionCopy.purpose}
            </p>
            <p className="text-xs text-gray-400 leading-relaxed">
              {notificationPermissionCopy.detail}
            </p>
            {notificationPermissionCopy.settingsInstructions && (
              <p className="text-xs text-amber-300 leading-relaxed">
                {notificationPermissionCopy.settingsInstructions}
              </p>
            )}
            <p className="text-xs text-mint-400/90 leading-relaxed">
              {notificationPermissionCopy.alternative}
            </p>
            {notificationPermissionCopy.primaryActionLabel && (
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleEnableBrowserNotifications}
                  disabled={requestingNotificationPermission}
                  className="rounded-lg bg-brand-500 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-brand-600 transition-colors disabled:opacity-50"
                >
                  {requestingNotificationPermission
                    ? "Requesting…"
                    : notificationPermissionCopy.primaryActionLabel}
                </button>
                {notificationPermissionCopy.secondaryActionLabel && (
                  <button
                    type="button"
                    onClick={handleDeferBrowserNotifications}
                    disabled={requestingNotificationPermission}
                    className="rounded-lg bg-white/5 border border-white/10 px-3.5 py-1.5 text-xs font-medium text-gray-300 hover:bg-white/10 transition-colors"
                  >
                    {notificationPermissionCopy.secondaryActionLabel}
                  </button>
                )}
              </div>
            )}
          </div>
          
          <div className="space-y-4">
            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.notifications.priceAlerts")}</div>
                <div className="text-xs text-gray-400">{t("settings.notifications.priceAlertsDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, priceAlerts: !prev.priceAlerts }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.priceAlerts ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.priceAlerts ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.notifications.offerUpdates")}</div>
                <div className="text-xs text-gray-400">{t("settings.notifications.offerUpdatesDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, offerUpdates: !prev.offerUpdates }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.offerUpdates ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.offerUpdates ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.notifications.auctionEndings")}</div>
                <div className="text-xs text-gray-400">{t("settings.notifications.auctionEndingsDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, auctionEndings: !prev.auctionEndings }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.auctionEndings ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.auctionEndings ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>
          </div>
        </div>

        {/* Display Settings */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <Eye className="h-5 w-5 text-brand-400" />
            <h2 className="text-lg font-semibold text-white">{t("settings.display.title")}</h2>
          </div>
          
          <div className="space-y-4">
            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">{t("settings.display.language")}</label>
              <select
                value={settings.language}
                onChange={(e) => updateSettings(prev => ({ ...prev, language: e.target.value }))}
                className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                {languages.map((lang) => (
                  <option key={lang.code} value={lang.code}>
                    {lang.name}
                  </option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                {t("settings.display.languageDescription")}
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">{t("settings.display.timeZone")}</label>
              <select
                value={settings.timeZone}
                onChange={(e) => updateSettings(prev => ({ ...prev, timeZone: e.target.value }))}
                className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                {timeZones.map((tz) => (
                  <option key={tz.value} value={tz.value}>
                    {tz.label}
                  </option>
                ))}
              </select>
              <p className="text-xs text-gray-500 mt-1">
                {t("settings.display.timeZoneDescription")}
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-300 mb-2">{t("settings.display.currency")}</label>
              <select
                value={settings.currency}
                onChange={(e) => updateSettings(prev => ({ ...prev, currency: e.target.value }))}
                className="w-full px-3 py-2 bg-white/5 border border-white/10 rounded-lg text-white focus:outline-none focus:ring-2 focus:ring-brand-500"
              >
                {currencies.map((curr) => (
                  <option key={curr.code} value={curr.code}>
                    {curr.code} - {curr.name}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </div>

        {/* Privacy Settings */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <Shield className="h-5 w-5 text-brand-400" />
            <h2 className="text-lg font-semibold text-white">{t("settings.privacy.title")}</h2>
          </div>
          
          <div className="space-y-4">
            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.privacy.rememberWallet")}</div>
                <div className="text-xs text-gray-400">
                  {t("settings.privacy.rememberWalletDescription")}
                </div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, rememberWallet: !prev.rememberWallet }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.rememberWallet ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.rememberWallet ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.privacy.publicProfile")}</div>
                <div className="text-xs text-gray-400">{t("settings.privacy.publicProfileDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, showProfilePublicly: !prev.showProfilePublicly }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.showProfilePublicly ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.showProfilePublicly ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="flex items-center justify-between p-3 rounded-lg bg-white/5 border border-white/10">
              <div>
                <div className="font-medium text-white">{t("settings.privacy.shareActivityData")}</div>
                <div className="text-xs text-gray-400">{t("settings.privacy.shareActivityDataDescription")}</div>
              </div>
              <button
                onClick={() => updateSettings(prev => ({ ...prev, shareActivityData: !prev.shareActivityData }))}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  settings.shareActivityData ? 'bg-brand-500' : 'bg-gray-600'
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    settings.shareActivityData ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            </div>

            <div className="p-3 rounded-lg bg-brand-500/5 border border-brand-500/20">
              <div className="flex gap-2">
                <Info className="h-4 w-4 text-brand-400 flex-shrink-0 mt-0.5" />
                <div className="text-xs text-gray-400 leading-relaxed">
                  <strong className="text-white">{t("settings.privacy.walletPrivacyTitle")}</strong>{" "}
                  {t("settings.privacy.walletPrivacyBody")}
                </div>
              </div>
            </div>
          </div>
        </div>

        {/* Data & Privacy Controls (Issue #543) */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <FileJson className="h-5 w-5 text-brand-400" />
            <h2 className="text-lg font-semibold text-white">{t("settings.privacyControls.title")}</h2>
          </div>

          <p className="text-xs text-gray-400 mb-4 leading-relaxed">
            {t("settings.privacyControls.description")}{" "}
            <a href="/privacy" className="text-brand-400 hover:underline">
              {t("settings.privacyControls.policyLink")}
            </a>{" "}
            {t("settings.privacyControls.descriptionSuffix")}
          </p>

          <div className="flex flex-col sm:flex-row gap-3 mb-4">
            <button
              onClick={() => submitPrivacyRequest("EXPORT")}
              disabled={privacyActionPending !== null}
              className="flex items-center justify-center gap-2 flex-1 rounded-lg bg-white/5 border border-white/10 px-4 py-2.5 text-sm font-medium text-white hover:bg-white/10 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
              {privacyActionPending === "EXPORT" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              {t("settings.privacyControls.requestExport")}
            </button>
            <button
              onClick={() => submitPrivacyRequest("DELETION")}
              disabled={privacyActionPending !== null}
              className="flex items-center justify-center gap-2 flex-1 rounded-lg border border-terracotta-500/30 bg-terracotta-500/10 px-4 py-2.5 text-sm font-medium text-terracotta-400 hover:bg-terracotta-500/20 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
            >
              {privacyActionPending === "DELETION" ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Trash2 className="h-4 w-4" />
              )}
              {t("settings.privacyControls.requestDeletion")}
            </button>
          </div>

          {privacyError && (
            <div className="mb-4 p-3 rounded-lg bg-terracotta-500/10 border border-terracotta-500/30 text-xs text-terracotta-300">
              {privacyError}
            </div>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-sm font-medium text-gray-300">{t("settings.privacyControls.requestHistory")}</span>
              <button
                onClick={loadPrivacyRequests}
                disabled={privacyLoading}
                className="text-xs text-gray-400 hover:text-white flex items-center gap-1"
              >
                <RefreshCw className={`h-3 w-3 ${privacyLoading ? "animate-spin" : ""}`} />
                {t("settings.privacyControls.refresh")}
              </button>
            </div>

            {privacyRequests.length === 0 ? (
              <p className="text-xs text-gray-500 py-2">{t("settings.privacyControls.empty")}</p>
            ) : (
              privacyRequests.map((r) => (
                <div
                  key={r.id}
                  className="p-3 rounded-lg bg-white/5 border border-white/10 text-xs"
                >
                  <div className="flex items-center justify-between mb-1">
                    <span className="font-mono text-white">{r.id}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-semibold ${
                        r.status === "COMPLETED"
                          ? "bg-mint-500/20 text-mint-400"
                          : r.status === "FAILED" || r.status === "REJECTED"
                            ? "bg-terracotta-500/20 text-terracotta-400"
                            : "bg-brand-500/20 text-brand-400"
                      }`}
                    >
                      {r.status}
                    </span>
                  </div>
                  <div className="text-gray-400">
                    {t(`settings.privacyControls.requestType.${r.type}`)} —{" "}
                    {t("settings.privacyControls.requestedAt", {
                      date: new Date(r.requestedAt).toLocaleString(locale),
                    })}
                  </div>
                  {r.retainedRecordsNote && (
                    <div className="mt-2 text-gray-500 leading-relaxed">{r.retainedRecordsNote}</div>
                  )}
                  {r.status === "COMPLETED" && r.type === "EXPORT" && r.exportPayload ? (
                    <button
                      onClick={() => downloadExport(r)}
                      className="mt-2 flex items-center gap-1 text-brand-400 hover:underline"
                    >
                      <Download className="h-3 w-3" />
                      {t("settings.privacyControls.downloadExport")}
                    </button>
                  ) : null}
                </div>
              ))
            )}
          </div>
        </div>

        {/* Wallet Info */}
        <div className="bg-midnight-900 rounded-xl border border-white/5 p-6 mb-6">
          <div className="flex items-center gap-3 mb-4">
            <Info className="h-5 w-5 text-brand-400" />
            <h2 className="text-lg font-semibold text-white">{t("settings.walletInfo.title")}</h2>
          </div>
          
          <div className="space-y-3">
            <div className="flex justify-between items-center p-3 bg-white/5 rounded-lg">
              <span className="text-sm text-gray-400">{t("settings.walletInfo.address")}</span>
              <span className="text-sm font-mono text-white">
                {publicKey?.slice(0, 8)}…{publicKey?.slice(-8)}
              </span>
            </div>
            <div className="flex justify-between items-center p-3 bg-white/5 rounded-lg">
              <span className="text-sm text-gray-400">{t("settings.walletInfo.connectionStatus")}</span>
              <span className="text-sm font-medium text-mint-400">{t("settings.walletInfo.connected")}</span>
            </div>
            <div className="flex justify-between items-center p-3 bg-white/5 rounded-lg">
              <span className="text-sm text-gray-400">{t("settings.walletInfo.network")}</span>
              <span className="text-sm font-medium text-white capitalize">{network}</span>
            </div>
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col sm:flex-row gap-4">
          <button
            onClick={handleSave}
            disabled={saving || !hasUnsavedChanges}
            className="flex items-center justify-center gap-2 flex-1 rounded-xl bg-brand-500 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-500/25 hover:bg-brand-600 disabled:opacity-50 disabled:cursor-not-allowed transition-all"
          >
            {saving ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" />
                Saving…
              </>
            ) : hasUnsavedChanges ? (
              <>
                <Save className="h-4 w-4" />
                Save Settings
              </>
            ) : (
              <>
                <Check className="h-4 w-4" />
                Saved
              </>
            )}
          </button>
          
          <button
            onClick={() => {
              if (
                hasUnsavedChanges &&
                !window.confirm(
                  "You have unsaved preference changes. Disconnecting now will discard them. Continue?"
                )
              ) {
                return;
              }
              disconnect();
            }}
            className="flex items-center justify-center gap-2 px-6 py-3 rounded-xl border border-terracotta-500/30 bg-terracotta-500/10 text-sm font-semibold text-terracotta-400 hover:bg-terracotta-500/20 transition-all"
          >
            <X className="h-4 w-4" />
            {t("settings.actions.disconnect")}
          </button>
        </div>
      </div>
    </div>
  );
}
