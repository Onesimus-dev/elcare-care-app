import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Module under test
// ---------------------------------------------------------------------------
import {
  saveListingWizardDraft,
  loadListingWizardDraft,
  clearListingWizardDraft,
  isListingWizardDraftExpired,
  isListingWizardDraftValid,
  LISTING_WIZARD_DRAFT_STORAGE_KEY,
  LISTING_WIZARD_DRAFT_TTL_MS,
  LISTING_WIZARD_DRAFT_VERSION,
  type ListingWizardDraft,
} from '../listingWizardDraft';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STORAGE_KEY = LISTING_WIZARD_DRAFT_STORAGE_KEY;

const baseDraft = (): ListingWizardDraft =>
  ({
    version: LISTING_WIZARD_DRAFT_VERSION,
    step: 2,
    savedAt: Date.now(),
    data: {
      title: 'Vintage bicycle',
      description: 'A well-loved road bike',
      category: 'sports',
      price: '120',
      currency: 'XLM',
      location: 'Lisbon',
      images: ['ipfs://bafy-image-1'],
    },
  }) as unknown as ListingWizardDraft;

const readRaw = (): string | null => window.localStorage.getItem(STORAGE_KEY);

const writeRaw = (value: string) => window.localStorage.setItem(STORAGE_KEY, value);

describe('listingWizardDraft', () => {
  beforeEach(() => {
    window.localStorage.clear();
    vi.useRealTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  // -------------------------------------------------------------------------
  // Constants / storage scope
  // -------------------------------------------------------------------------
  describe('storage scope', () => {
    it('exposes a namespaced storage key', () => {
      expect(typeof STORAGE_KEY).toBe('string');
      expect(STORAGE_KEY.length).toBeGreaterThan(0);
      expect(STORAGE_KEY).toMatch(/listing/i);
      expect(STORAGE_KEY).toMatch(/draft/i);
    });

    it('exposes a positive TTL', () => {
      expect(LISTING_WIZARD_DRAFT_TTL_MS).toBeGreaterThan(0);
    });

    it('writes only to the dedicated draft key in localStorage', () => {
      const setItemSpy = vi.spyOn(Storage.prototype, 'setItem');
      saveListingWizardDraft(baseDraft());

      expect(setItemSpy).toHaveBeenCalled();
      const keys = setItemSpy.mock.calls.map(([key]) => key);
      expect(new Set(keys)).toEqual(new Set([STORAGE_KEY]));
      expect(window.localStorage.length).toBe(1);
      expect(readRaw()).not.toBeNull();
    });

    it('does not persist drafts to sessionStorage', () => {
      const sessionSetSpy = vi.spyOn(Storage.prototype, 'setItem');
      saveListingWizardDraft(baseDraft());

      const sessionKeys = sessionSetSpy.mock.calls
        .map(([key]) => key)
        .filter((key) => window.sessionStorage.getItem(key) !== null);
      expect(sessionKeys).toEqual([]);
      expect(window.sessionStorage.length).toBe(0);
    });

    it('clears only the draft key and leaves unrelated storage intact', () => {
      window.localStorage.setItem('unrelated-key', 'keep-me');
      saveListingWizardDraft(baseDraft());

      clearListingWizardDraft();

      expect(readRaw()).toBeNull();
      expect(window.localStorage.getItem('unrelated-key')).toBe('keep-me');
    });
  });

  // -------------------------------------------------------------------------
  // Save / restore
  // -------------------------------------------------------------------------
  describe('save and restore', () => {
    it('round-trips a saved draft', () => {
      const draft = baseDraft();
      saveListingWizardDraft(draft);

      const restored = loadListingWizardDraft();

      expect(restored).not.toBeNull();
      expect(restored).toMatchObject({
        version: LISTING_WIZARD_DRAFT_VERSION,
        step: draft.step,
      });
      expect(restored?.data).toMatchObject(draft.data);
    });

    it('returns null when no draft has been saved', () => {
      expect(loadListingWizardDraft()).toBeNull();
    });

    it('stamps savedAt when saving a draft without one', () => {
      vi.useFakeTimers();
      const now = new Date('2024-05-01T12:00:00.000Z').getTime();
      vi.setSystemTime(now);

      const draft = baseDraft();
      delete (draft as Partial<ListingWizardDraft>).savedAt;
      saveListingWizardDraft(draft);

      const restored = loadListingWizardDraft();
      expect(restored?.savedAt).toBe(now);
    });

    it('overwrites a previous draft on subsequent saves', () => {
      saveListingWizardDraft({ ...baseDraft(), step: 1 });
      saveListingWizardDraft({
        ...baseDraft(),
        step: 3,
        data: { ...baseDraft().data, title: 'Updated title' },
      });

      const restored = loadListingWizardDraft();
      expect(restored?.step).toBe(3);
      expect(restored?.data.title).toBe('Updated title');
    });

    it('does not throw when storage is unavailable', () => {
      vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
        throw new Error('QuotaExceededError');
      });

      expect(() => saveListingWizardDraft(baseDraft())).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Discard
  // -------------------------------------------------------------------------
  describe('discard', () => {
    it('removes the saved draft so it can no longer be restored', () => {
      saveListingWizardDraft(baseDraft());
      expect(loadListingWizardDraft()).not.toBeNull();

      clearListingWizardDraft();

      expect(loadListingWizardDraft()).toBeNull();
      expect(readRaw()).toBeNull();
    });

    it('is a no-op when no draft exists', () => {
      expect(() => clearListingWizardDraft()).not.toThrow();
      expect(readRaw()).toBeNull();
    });

    it('does not throw when storage removal fails', () => {
      saveListingWizardDraft(baseDraft());
      vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(() => {
        throw new Error('storage unavailable');
      });

      expect(() => clearListingWizardDraft()).not.toThrow();
    });
  });

  // -------------------------------------------------------------------------
  // Expiry
  // -------------------------------------------------------------------------
  describe('expiry', () => {
    it('treats a freshly saved draft as not expired', () => {
      const draft = baseDraft();
      expect(isListingWizardDraftExpired(draft)).toBe(false);
    });

    it('treats a draft older than the TTL as expired', () => {
      const draft = {
        ...baseDraft(),
        savedAt: Date.now() - LISTING_WIZARD_DRAFT_TTL_MS - 1_000,
      };
      expect(isListingWizardDraftExpired(draft)).toBe(true);
    });

    it('treats a draft exactly at the TTL boundary as expired', () => {
      const draft = {
        ...baseDraft(),
        savedAt: Date.now() - LISTING_WIZARD_DRAFT_TTL_MS,
      };
      expect(isListingWizardDraftExpired(draft)).toBe(true);
    });

    it('returns null from load when the stored draft has expired', () => {
      const expired = {
        ...baseDraft(),
        savedAt: Date.now() - LISTING_WIZARD_DRAFT_TTL_MS - 60_000,
      };
      writeRaw(JSON.stringify(expired));

      expect(loadListingWizardDraft()).toBeNull();
    });

    it('removes expired drafts from storage on load', () => {
      const expired = {
        ...baseDraft(),
        savedAt: Date.now() - LISTING_WIZARD_DRAFT_TTL_MS - 60_000,
      };
      writeRaw(JSON.stringify(expired));

      loadListingWizardDraft();

      expect(readRaw()).toBeNull();
    });

    it('treats a draft with a missing or non-numeric savedAt as expired', () => {
      const missing = { ...baseDraft() } as Record<string, unknown>;
      delete missing.savedAt;
      expect(isListingWizardDraftExpired(missing as unknown as ListingWizardDraft)).toBe(true);

      const invalid = { ...baseDraft(), savedAt: 'not-a-number' };
      expect(isListingWizardDraftExpired(invalid as unknown as ListingWizardDraft)).toBe(true);
    });
  });

  // -------------------------------------------------------------------------
  // Invalid draft handling
  // -------------------------------------------------------------------------
  describe('invalid draft handling', () => {
    it('returns null for malformed JSON', () => {
      writeRaw('{not valid json');
      expect(loadListingWizardDraft()).toBeNull();
    });

    it('returns null for a non-object payload', () => {
      writeRaw(JSON.stringify('just a string'));
      expect(loadListingWizardDraft()).toBeNull();
    });

    it('returns null for a payload missing required fields', () => {
      writeRaw(JSON.stringify({ version: LISTING_WIZARD_DRAFT_VERSION }));
      expect(loadListingWizardDraft()).toBeNull();
    });

    it('returns null for an unsupported draft version', () => {
      writeRaw(
        JSON.stringify({
          ...baseDraft(),
          version: LISTING_WIZARD_DRAFT_VERSION + 999,
        }),
      );
      expect(loadListingWizardDraft()).toBeNull();
    });

    it('removes invalid drafts from storage on load', () => {
      writeRaw('{not valid json');
      loadListingWizardDraft();
      expect(readRaw()).toBeNull();
    });

    it('reports validity via isListingWizardDraftValid', () => {
      expect(isListingWizardDraftValid(baseDraft())).toBe(true);
      expect(isListingWizardDraftValid(null)).toBe(false);
      expect(isListingWizardDraftValid(undefined)).toBe(false);
      expect(isListingWizardDraftValid({} as unknown as ListingWizardDraft)).toBe(false);
      expect(
        isListingWizardDraftValid({
          ...baseDraft(),
          version: LISTING_WIZARD_DRAFT_VERSION + 1,
        }),
      ).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Sensitive-field exclusion
  // -------------------------------------------------------------------------
  describe('sensitive-field exclusion', () => {
    const sensitiveFields = [
      'privateKey',
      'secretKey',
      'seedPhrase',
      'mnemonic',
      'signingKey',
      'signature',
      'signedXdr',
      'xdr',
      'transactionXdr',
      'authToken',
      'accessToken',
      'refreshToken',
      'password',
      'walletSecret',
      'walletAddress',
      'publicKey',
    ];

    it('never persists private or signing data at the top level', () => {
      const draft = {
        ...baseDraft(),
        privateKey: 'S-PRIVATE-KEY',
        secretKey: 'S-SECRET',
        seedPhrase: 'word word word',
        mnemonic: 'word word word',
        signingKey: 'S-SIGNING',
        signature: 'sig-abc',
        signedXdr: 'AAAA...',
        xdr: 'AAAA...',
        transactionXdr: 'AAAA...',
        authToken: 'token-123',
        accessToken: 'access-123',
        refreshToken: 'refresh-123',
        password: 'hunter2',
        walletSecret: 'S-WALLET',
        walletAddress: 'G-WALLET',
        publicKey: 'G-PUBLIC',
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);

      const raw = readRaw();
      expect(raw).not.toBeNull();
      const serialized = raw as string;

      for (const field of sensitiveFields) {
        expect(serialized).not.toContain(field);
      }
      expect(serialized).not.toContain('S-PRIVATE-KEY');
      expect(serialized).not.toContain('S-SECRET');
      expect(serialized).not.toContain('word word word');
      expect(serialized).not.toContain('sig-abc');
      expect(serialized).not.toContain('AAAA...');
      expect(serialized).not.toContain('token-123');
      expect(serialized).not.toContain('hunter2');
      expect(serialized).not.toContain('S-WALLET');
      expect(serialized).not.toContain('G-WALLET');
      expect(serialized).not.toContain('G-PUBLIC');
    });

    it('never persists private or signing data nested inside draft data', () => {
      const draft = {
        ...baseDraft(),
        data: {
          ...baseDraft().data,
          privateKey: 'S-NESTED-PRIVATE',
          secretKey: 'S-NESTED-SECRET',
          seedPhrase: 'nested seed phrase',
          signingKey: 'S-NESTED-SIGNING',
          signature: 'nested-sig',
          signedXdr: 'NESTED-XDR',
          authToken: 'nested-token',
          password: 'nested-password',
        },
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);

      const serialized = readRaw() as string;
      expect(serialized).not.toContain('S-NESTED-PRIVATE');
      expect(serialized).not.toContain('S-NESTED-SECRET');
      expect(serialized).not.toContain('nested seed phrase');
      expect(serialized).not.toContain('S-NESTED-SIGNING');
      expect(serialized).not.toContain('nested-sig');
      expect(serialized).not.toContain('NESTED-XDR');
      expect(serialized).not.toContain('nested-token');
      expect(serialized).not.toContain('nested-password');
    });

    it('never persists private or signing data deeply nested in arrays/objects', () => {
      const draft = {
        ...baseDraft(),
        data: {
          ...baseDraft().data,
          images: [
            { url: 'ipfs://bafy-image-1', privateKey: 'S-DEEP-PRIVATE' },
            { url: 'ipfs://bafy-image-2', signature: 'deep-sig' },
          ],
          meta: {
            nested: {
              seedPhrase: 'deep seed phrase',
              signedXdr: 'DEEP-XDR',
            },
          },
        },
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);

      const serialized = readRaw() as string;
      expect(serialized).not.toContain('S-DEEP-PRIVATE');
      expect(serialized).not.toContain('deep-sig');
      expect(serialized).not.toContain('deep seed phrase');
      expect(serialized).not.toContain('DEEP-XDR');
    });

    it('strips sensitive fields from restored drafts', () => {
      const draft = {
        ...baseDraft(),
        privateKey: 'S-PRIVATE-KEY',
        data: {
          ...baseDraft().data,
          secretKey: 'S-SECRET',
        },
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);
      const restored = loadListingWizardDraft() as unknown as Record<string, unknown>;

      expect(restored).not.toBeNull();
      expect(restored).not.toHaveProperty('privateKey');
      expect(restored.data).not.toHaveProperty('secretKey');
    });

    it('preserves non-sensitive user-entered fields after sanitization', () => {
      const draft = {
        ...baseDraft(),
        privateKey: 'S-PRIVATE-KEY',
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);
      const restored = loadListingWizardDraft();

      expect(restored?.data.title).toBe('Vintage bicycle');
      expect(restored?.data.description).toBe('A well-loved road bike');
      expect(restored?.data.price).toBe('120');
      expect(restored?.data.images).toEqual(['ipfs://bafy-image-1']);
    });

    it('does not persist sensitive values even when they appear as free-text values', () => {
      const draft = {
        ...baseDraft(),
        data: {
          ...baseDraft().data,
          description: 'Contact me at secret-key S-ABC123XYZ',
        },
      } as unknown as ListingWizardDraft;

      saveListingWizardDraft(draft);

      const serialized = readRaw() as string;
      expect(serialized).not.toContain('S-ABC123XYZ');
    });
  });
});