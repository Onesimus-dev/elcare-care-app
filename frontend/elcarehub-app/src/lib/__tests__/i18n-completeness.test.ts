import { describe, expect, it } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

/**
 * #1235 Audit Locale String Completeness
 *
 * This test inventories translation keys across all supported locales and
 * verifies that:
 *  1. Every supported locale exposes the same key set as the reference locale,
 *     OR any missing key is explicitly documented in DOCUMENTED_FALLBACKS.
 *  2. Route copy (support, privacy, moderation, settings) is present in every
 *     supported locale and does not fall back to raw translation keys.
 *  3. No raw translation key (e.g. "support.title") would be rendered to users.
 */

const APP_ROOT = path.resolve(__dirname, '..', '..', '..');
const LOCALES_DIR = path.join(APP_ROOT, 'src', 'locales');
const REFERENCE_LOCALE = 'en';

/**
 * Keys that are intentionally allowed to be missing from a locale because the
 * app falls back to the reference locale at runtime. Each entry must document
 * why the fallback is acceptable. Keep this list as small as possible.
 */
const DOCUMENTED_FALLBACKS: Record<string, string[]> = {
  // Example:
  // 'es': ['moderation.auditLog.retentionNotice'],
};

/**
 * Route copy namespaces that must be fully translated for every supported
 * locale. These correspond to the support, privacy, moderation and settings
 * screens called out in the audit.
 */
const REQUIRED_ROUTE_NAMESPACES = ['support', 'privacy', 'moderation', 'settings'];

type JsonObject = { [key: string]: unknown };

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readLocaleFile(locale: string): JsonObject {
  const filePath = path.join(LOCALES_DIR, `${locale}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error(`Locale file not found for "${locale}": ${filePath}`);
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed: unknown = JSON.parse(raw);
  if (!isJsonObject(parsed)) {
    throw new Error(`Locale file for "${locale}" must contain a JSON object`);
  }
  return parsed;
}

function flattenKeys(obj: JsonObject, prefix = ''): string[] {
  const keys: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const fullKey = prefix ? `${prefix}.${key}` : key;
    if (isJsonObject(value)) {
      keys.push(...flattenKeys(value, fullKey));
    } else {
      keys.push(fullKey);
    }
  }
  return keys;
}

function getValueByPath(obj: JsonObject, keyPath: string): unknown {
  return keyPath.split('.').reduce<unknown>((acc, segment) => {
    if (isJsonObject(acc) && segment in acc) {
      return acc[segment];
    }
    return undefined;
  }, obj);
}

function discoverLocales(): string[] {
  if (!fs.existsSync(LOCALES_DIR)) {
    throw new Error(`Locales directory not found: ${LOCALES_DIR}`);
  }
  return fs
    .readdirSync(LOCALES_DIR)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.replace(/\.json$/, ''))
    .sort();
}

const locales = discoverLocales();
const localeData: Record<string, JsonObject> = {};
for (const locale of locales) {
  localeData[locale] = readLocaleFile(locale);
}

const referenceKeys = flattenKeys(localeData[REFERENCE_LOCALE] ?? {});
const referenceKeySet = new Set(referenceKeys);

describe('i18n locale completeness (#1235)', () => {
  it('discovers at least the reference locale and one additional locale', () => {
    expect(locales).toContain(REFERENCE_LOCALE);
    expect(locales.length).toBeGreaterThan(1);
  });

  it('has a non-empty reference locale key set', () => {
    expect(referenceKeys.length).toBeGreaterThan(0);
  });

  describe.each(locales.filter((locale) => locale !== REFERENCE_LOCALE))(
    'locale "%s"',
    (locale) => {
      const keys = flattenKeys(localeData[locale]);
      const keySet = new Set(keys);
      const documented = new Set(DOCUMENTED_FALLBACKS[locale] ?? []);

      it('contains every reference key or documents an intentional fallback', () => {
        const missing = referenceKeys.filter(
          (key) => !keySet.has(key) && !documented.has(key),
        );
        expect(
          missing,
          `Locale "${locale}" is missing keys without documented fallbacks: ${missing.join(', ')}`,
        ).toEqual([]);
      });

      it('does not document fallbacks for keys that are actually present', () => {
        const stale = [...documented].filter((key) => keySet.has(key));
        expect(
          stale,
          `Locale "${locale}" documents fallbacks for keys that exist: ${stale.join(', ')}`,
        ).toEqual([]);
      });

      it('does not contain keys absent from the reference locale', () => {
        const extra = keys.filter((key) => !referenceKeySet.has(key));
        expect(
          extra,
          `Locale "${locale}" contains keys not present in "${REFERENCE_LOCALE}": ${extra.join(', ')}`,
        ).toEqual([]);
      });

      it('has no empty or whitespace-only translation values', () => {
        const empty = keys.filter((key) => {
          const value = getValueByPath(localeData[locale], key);
          return typeof value === 'string' && value.trim().length === 0;
        });
        expect(
          empty,
          `Locale "${locale}" has empty translation values: ${empty.join(', ')}`,
        ).toEqual([]);
      });

      it('has no translation values that are raw translation keys', () => {
        const rawKeys = keys.filter((key) => {
          const value = getValueByPath(localeData[locale], key);
          if (typeof value !== 'string') return false;
          // A raw key looks like a dotted identifier with no spaces, e.g.
          // "support.title" or "privacy.section.intro".
          return /^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)+$/.test(value.trim());
        });
        expect(
          rawKeys,
          `Locale "${locale}" renders raw translation keys as values: ${rawKeys.join(', ')}`,
        ).toEqual([]);
      });

      it.each(REQUIRED_ROUTE_NAMESPACES)(
        'provides route copy for the "%s" namespace',
        (namespace) => {
          const namespaceKeys = referenceKeys.filter(
            (key) => key === namespace || key.startsWith(`${namespace}.`),
          );
          expect(
            namespaceKeys.length,
            `Reference locale has no keys for required namespace "${namespace}"`,
          ).toBeGreaterThan(0);

          const missing = namespaceKeys.filter(
            (key) => !keySet.has(key) && !documented.has(key),
          );
          expect(
            missing,
            `Locale "${locale}" is missing "${namespace}" route copy: ${missing.join(', ')}`,
          ).toEqual([]);
        },
      );
    },
  );

  it('documents fallbacks only for locales that exist', () => {
    const unknownLocales = Object.keys(DOCUMENTED_FALLBACKS).filter(
      (locale) => !locales.includes(locale),
    );
    expect(
      unknownLocales,
      `DOCUMENTED_FALLBACKS references unknown locales: ${unknownLocales.join(', ')}`,
    ).toEqual([]);
  });

  it('documents fallbacks only for keys that exist in the reference locale', () => {
    const invalid: string[] = [];
    for (const [locale, keys] of Object.entries(DOCUMENTED_FALLBACKS)) {
      for (const key of keys) {
        if (!referenceKeySet.has(key)) {
          invalid.push(`${locale}:${key}`);
        }
      }
    }
    expect(
      invalid,
      `DOCUMENTED_FALLBACKS references keys not in the reference locale: ${invalid.join(', ')}`,
    ).toEqual([]);
  });

  it('never exposes raw translation keys in the reference locale', () => {
    const rawKeys = referenceKeys.filter((key) => {
      const value = getValueByPath(localeData[REFERENCE_LOCALE], key);
      if (typeof value !== 'string') return false;
      return /^[a-zA-Z0-9_-]+(\.[a-zA-Z0-9_-]+)+$/.test(value.trim());
    });
    expect(
      rawKeys,
      `Reference locale renders raw translation keys as values: ${rawKeys.join(', ')}`,
    ).toEqual([]);
  });
});