// ─────────────────────────────────────────────────────────────────────────────
// lib/artistProfile.ts — Local-storage backed artist profile metadata store
//
// Stores per-address profile metadata (display name, bio, social links) in
// localStorage under the key `artist_profile_<address>`.
// All functions are SSR-safe (guarded by `typeof window` checks).
// ─────────────────────────────────────────────────────────────────────────────

export interface ArtistProfile {
    /** Human-readable display name (max 50 chars) */
    displayName: string;
    /** Short artist bio (max 300 chars) */
    bio: string;
    /** Twitter / X handle — stored WITHOUT the leading '@' */
    twitterHandle: string;
    /** Artist website URL */
    websiteUrl: string;
}

/** Partial version used when saving — all fields are optional */
export type ArtistProfileUpdate = Partial<ArtistProfile>;

/**
 * Normalized, render-safe view of a profile.
 * Every field is guaranteed to be a plain string (never markup, never
 * oversized) so consumers can render it directly without layout shift.
 */
export interface SafeArtistProfile {
    /** Sanitized display name; empty string when missing/invalid */
    displayName: string;
    /** Sanitized bio; empty string when missing/invalid */
    bio: string;
    /** Sanitized Twitter/X handle (no leading '@'); empty when invalid */
    twitterHandle: string;
    /** Validated website URL; empty string when invalid */
    websiteUrl: string;
    /** Stable wallet-derived identity, always non-empty */
    walletIdentity: string;
    /** Display name with fallback order applied (never empty) */
    resolvedDisplayName: string;
    /** Whether a real (non-fallback) display name is available */
    hasDisplayName: boolean;
    /** Whether a real bio is available */
    hasBio: boolean;
    /** Whether a valid Twitter/X handle is available */
    hasTwitter: boolean;
    /** Whether a valid website URL is available */
    hasWebsite: boolean;
}

export const MAX_DISPLAY_NAME_LENGTH = 50;
export const MAX_BIO_LENGTH = 300;
export const MAX_TWITTER_HANDLE_LENGTH = 15;
export const MAX_URL_LENGTH = 2048;

const STORAGE_PREFIX = 'artist_profile_';

function storageKey(address: string): string {
    return `${STORAGE_PREFIX}${address}`;
}

/**
 * Strip anything that could be interpreted as markup or control characters
 * and collapse whitespace. Never returns raw markup.
 */
function sanitizeText(value: unknown, maxLength: number): string {
    if (typeof value !== 'string') return '';

    const cleaned = value
        // Remove HTML/XML tags entirely
        .replace(/<[^>]*>/g, '')
        // Remove control characters (except common whitespace)
        .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
        // Collapse runs of whitespace into single spaces
        .replace(/\s+/g, ' ')
        .trim();

    if (cleaned.length <= maxLength) return cleaned;
    return cleaned.slice(0, maxLength).trim();
}

/**
 * Normalize a Twitter/X handle: strip leading '@', allow only
 * [A-Za-z0-9_], and enforce the platform length limit.
 */
function sanitizeTwitterHandle(value: unknown): string {
    if (typeof value !== 'string') return '';

    const stripped = value.trim().replace(/^@+/, '');
    if (!/^[A-Za-z0-9_]+$/.test(stripped)) return '';
    if (stripped.length > MAX_TWITTER_HANDLE_LENGTH) return '';
    return stripped;
}

/**
 * Validate a website URL. Only http(s) URLs are accepted; anything else
 * (javascript:, data:, malformed, oversized) yields an empty string.
 */
function sanitizeWebsiteUrl(value: unknown): string {
    if (typeof value !== 'string') return '';

    const trimmed = value.trim();
    if (!trimmed || trimmed.length > MAX_URL_LENGTH) return '';

    try {
        const url = new URL(trimmed);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return '';
        if (!url.hostname) return '';
        return url.toString();
    } catch {
        return '';
    }
}

/**
 * Derive a stable, wallet-based identity from an address.
 * Returns a truncated `0x1234…abcd` style string when possible, or a
 * generic fallback when the address is missing/malformed.
 */
export function getWalletIdentity(address: string | null | undefined): string {
    const raw = typeof address === 'string' ? address.trim() : '';
    if (!raw) return 'Anonymous Artist';

    // Keep only a plausible address-like prefix; avoid echoing arbitrary input
    const normalized = raw.replace(/[^A-Za-z0-9]/g, '');
    if (normalized.length < 6) return 'Anonymous Artist';

    const prefix = normalized.slice(0, 6);
    const suffix = normalized.slice(-4);
    return `${prefix}…${suffix}`;
}

/**
 * Normalize any (possibly partial, malformed, or oversized) profile input
 * into a render-safe shape with fallbacks applied.
 */
export function normalizeProfile(
    address: string | null | undefined,
    profile?: ArtistProfileUpdate | null,
): SafeArtistProfile {
    const walletIdentity = getWalletIdentity(address);

    const displayName = sanitizeText(profile?.displayName, MAX_DISPLAY_NAME_LENGTH);
    const bio = sanitizeText(profile?.bio, MAX_BIO_LENGTH);
    const twitterHandle = sanitizeTwitterHandle(profile?.twitterHandle);
    const websiteUrl = sanitizeWebsiteUrl(profile?.websiteUrl);

    return {
        displayName,
        bio,
        twitterHandle,
        websiteUrl,
        walletIdentity,
        resolvedDisplayName: displayName || walletIdentity,
        hasDisplayName: displayName.length > 0,
        hasBio: bio.length > 0,
        hasTwitter: twitterHandle.length > 0,
        hasWebsite: websiteUrl.length > 0,
    };
}

/**
 * Convenience helper: read the stored profile for `address` and return a
 * normalized, render-safe view. Never throws and never returns raw markup.
 */
export function getSafeProfile(address: string | null | undefined): SafeArtistProfile {
    const stored = address ? getProfile(address) : null;
    return normalizeProfile(address, stored);
}

/**
 * Read the stored profile for `address`.
 * Returns `null` if nothing is stored or storage is unavailable.
 */
export function getProfile(address: string): ArtistProfile | null {
    if (typeof window === 'undefined') return null;

    try {
        const raw = localStorage.getItem(storageKey(address));
        if (!raw) return null;

        const parsed = JSON.parse(raw) as Partial<ArtistProfile> | null;
        if (!parsed || typeof parsed !== 'object') return null;

        return {
            displayName: sanitizeText(parsed.displayName, MAX_DISPLAY_NAME_LENGTH),
            bio: sanitizeText(parsed.bio, MAX_BIO_LENGTH),
            twitterHandle: sanitizeTwitterHandle(parsed.twitterHandle),
            websiteUrl: sanitizeWebsiteUrl(parsed.websiteUrl),
        };
    } catch (err) {
        console.warn('[artistProfile] Failed to read profile', err);
        return null;
    }
}

/**
 * Persist (or update) the profile for `address`.
 * Merges `data` over any existing stored values so callers can do partial
 * updates.
 */
export function saveProfile(address: string, data: ArtistProfileUpdate): void {
    if (typeof window === 'undefined') return;

    try {
        const existing = getProfile(address) ?? {
            displayName: '',
            bio: '',
            twitterHandle: '',
            websiteUrl: '',
        };

        const updated: ArtistProfile = {
            displayName: sanitizeText(
                data.displayName ?? existing.displayName,
                MAX_DISPLAY_NAME_LENGTH,
            ),
            bio: sanitizeText(data.bio ?? existing.bio, MAX_BIO_LENGTH),
            twitterHandle: sanitizeTwitterHandle(
                data.twitterHandle ?? existing.twitterHandle,
            ),
            websiteUrl: sanitizeWebsiteUrl(data.websiteUrl ?? existing.websiteUrl),
        };

        localStorage.setItem(storageKey(address), JSON.stringify(updated));
    } catch (err) {
        console.warn('[artistProfile] Failed to save profile', err);
    }
}

/**
 * Remove the stored profile for `address`.
 */
export function clearProfile(address: string): void {
    if (typeof window === 'undefined') return;

    try {
        localStorage.removeItem(storageKey(address));
    } catch {
        // Ignore
    }
}
