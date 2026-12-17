/**
 * Tests for diagnostic payload creation and secret redaction.
 * 
 * These tests verify that diagnostic payloads never leak private keys,
 * seed phrases, session tokens, or API keys.
 */

import { describe, it, expect } from '@jest/globals';
import {
  createSafeDiagnostic,
  redactPrivateKeys,
  redactMagicApiKeys,
  redactBearerTokens,
  redactAuthHeaders,
  redactSeedPhrases,
  redactEmails,
  redactSensitiveData,
  sanitizeRoute,
  sanitizeTxHash,
  createSupportDiagnosticExport,
  DIAGNOSTIC_EXPORT_SCHEMA_VERSION,
  ALLOWED_DIAGNOSTIC_EXPORT_FIELDS,
  PROHIBITED_DIAGNOSTIC_EXPORT_FIELDS,
} from '@/lib/diagnostic-redaction';

describe('createSafeDiagnostic', () => {
  it('creates a diagnostic payload with safe fields', () => {
    const payload = createSafeDiagnostic({
      txHash: 'abc123def456',
      publicAddress: 'GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX',
      walletType: 'Freighter',
      errorCode: 'Contract#23',
      errorMessage: 'Insufficient token balance',
      requestId: 'req_1234567890',
      route: '/checkout',
    });

    expect(payload.type).toBe('transaction_failure');
    expect(payload.txHash).toBe('abc123def456');
    expect(payload.publicAddress).toBe('GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX');
    expect(payload.walletType).toBe('Freighter');
    expect(payload.errorCode).toBe('Contract#23');
    expect(payload.errorMessage).toBe('Insufficient token balance');
    expect(payload.requestId).toBe('req_1234567890');
    expect(payload.route).toBe('/checkout');
    expect(payload.network).toBeDefined();
    expect(payload.timestamp).toBeDefined();
  });

  it('does not include private keys in serialized payload', () => {
    const payload = createSafeDiagnostic({
      txHash: 'abc123',
      publicAddress: 'GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX',
      walletType: 'Freighter',
      errorCode: 'Contract#23',
      errorMessage: 'Insufficient balance',
      requestId: 'req_123',
    });

    const serialized = JSON.stringify(payload);

    // Stellar private key format: S followed by 55 base32 characters
    expect(serialized).not.toMatch(/\bS[A-Z2-7]{55}\b/);
  });

  it('does not include Magic.link API keys in serialized payload', () => {
    const payload = createSafeDiagnostic({
      txHash: 'abc123',
      publicAddress: 'GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX',
      walletType: 'Magic.link',
      errorCode: 'wallet_connection_failed',
    });

    const serialized = JSON.stringify(payload);

    // Magic.link key format: pk_live_ or pk_test_ followed by alphanumeric
    expect(serialized).not.toMatch(/pk_live_[a-zA-Z0-9]+/);
    expect(serialized).not.toMatch(/pk_test_[a-zA-Z0-9]+/);
  });

  it('does not include Bearer tokens in serialized payload', () => {
    const payload = createSafeDiagnostic({
      txHash: 'abc123',
      publicAddress: 'GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX',
      errorMessage: 'Authorization failed',
    });

    const serialized = JSON.stringify(payload);

    expect(serialized).not.toMatch(/Bearer\s+[a-zA-Z0-9._-]+/);
  });
});

describe('redactPrivateKeys', () => {
  it('redacts Stellar private keys', () => {
    const input = 'Secret key: SBXYZ123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJK';
    const redacted = redactPrivateKeys(input);

    expect(redacted).toBe('Secret key: [REDACTED_PRIVATE_KEY]');
    expect(redacted).not.toContain('SBXYZ');
  });

  it('redacts multiple private keys', () => {
    const input = 'Key1: SBXYZ123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJK Key2: SB222333444555666777888999AAABBBCCCDDDEEEFFFGGGHHHIIIJJJKKK';
    const redacted = redactPrivateKeys(input);

    expect(redacted).toBe('Key1: [REDACTED_PRIVATE_KEY] Key2: [REDACTED_PRIVATE_KEY]');
  });

  it('does not redact public keys starting with G', () => {
    const input = 'Public: GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX';
    const redacted = redactPrivateKeys(input);

    expect(redacted).toBe(input); // unchanged
  });

  it('does not redact partial matches', () => {
    const input = 'Not a key: S123'; // too short
    const redacted = redactPrivateKeys(input);

    expect(redacted).toBe(input);
  });
});

describe('redactMagicApiKeys', () => {
  it('redacts Magic.link live API keys', () => {
    const input = 'Magic key: pk_live_ABC123DEF456GHI789';
    const redacted = redactMagicApiKeys(input);

    expect(redacted).toBe('Magic key: [REDACTED_MAGIC_KEY]');
  });

  it('redacts Magic.link test API keys', () => {
    const input = 'Magic key: pk_test_XYZ999UVW888';
    const redacted = redactMagicApiKeys(input);

    expect(redacted).toBe('Magic key: [REDACTED_MAGIC_KEY]');
  });

  it('redacts multiple Magic keys', () => {
    const input = 'Live: pk_live_ABC123 Test: pk_test_XYZ789';
    const redacted = redactMagicApiKeys(input);

    expect(redacted).toBe('Live: [REDACTED_MAGIC_KEY] Test: [REDACTED_MAGIC_KEY]');
  });
});

describe('redactBearerTokens', () => {
  it('redacts Bearer tokens', () => {
    const input = 'Authorization: Bearer eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.payload.signature';
    const redacted = redactBearerTokens(input);

    expect(redacted).toBe('Authorization: Bearer [REDACTED_TOKEN]');
  });

  it('redacts Bearer tokens case-insensitively', () => {
    const input = 'Header: bearer abc123def456';
    const redacted = redactBearerTokens(input);

    expect(redacted).toBe('Header: Bearer [REDACTED_TOKEN]');
  });
});

describe('redactSensitiveData', () => {
  it('applies all redaction rules', () => {
    const input = `
      Private key: SBXYZ123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJK
      Magic key: pk_live_ABC123
      Token: Bearer jwt_token_abc123
    `;
    const redacted = redactSensitiveData(input);

    expect(redacted).toContain('[REDACTED_PRIVATE_KEY]');
    expect(redacted).toContain('[REDACTED_MAGIC_KEY]');
    expect(redacted).toContain('[REDACTED_TOKEN]');
    expect(redacted).not.toContain('SBXYZ');
    expect(redacted).not.toContain('pk_live_ABC123');
    expect(redacted).not.toContain('jwt_token_abc123');
  });

  it('leaves safe data unchanged', () => {
    const input = 'Public address: GBUYER7XVJFCSQFBVWNFJ2LHVOSWGNLR3EMAQHK7KFG6ZQGM5TRSKQHX Tx: abc123';
    const redacted = redactSensitiveData(input);

    expect(redacted).toBe(input);
  });
});

describe('redactAuthHeaders, redactSeedPhrases, and redactEmails (Issue #1250)', () => {
  it('redacts full auth headers and credential query parameters', () => {
    const input = [
      'Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.abc.def',
      'X-Operator-Token: super-secret-op-token',
      'X-API-Key: key_12345',
      'Cookie: session=abc123',
      'GET /admin/audit?operator_token=topsecret&limit=10',
    ].join('\n');

    const redacted = redactAuthHeaders(input);

    expect(redacted).toContain('Authorization: [REDACTED_AUTH_HEADER]');
    expect(redacted).toContain('X-Operator-Token: [REDACTED_AUTH_HEADER]');
    expect(redacted).toContain('X-API-Key: [REDACTED_AUTH_HEADER]');
    expect(redacted).toContain('Cookie: [REDACTED_AUTH_HEADER]');
    expect(redacted).toContain('?operator_token=[REDACTED]&limit=10');
    expect(redacted).not.toContain('super-secret-op-token');
    expect(redacted).not.toContain('topsecret');
  });

  it('redacts labeled and standalone BIP-39 seed phrases (12–24 words) without mangling normal prose', () => {
    const mnemonic12 = 'abandon ability able about above absent absorb abstract absurd abuse access accident';
    const mnemonic15 = 'abandon ability able about above absent absorb abstract absurd abuse access accident account accuse achieve';
    expect(redactSeedPhrases(`recovery phrase: ${mnemonic12}`)).toBe(
      'recovery phrase: [REDACTED_SEED_PHRASE]',
    );
    expect(redactSeedPhrases(mnemonic12)).toBe('[REDACTED_SEED_PHRASE]');
    expect(redactSeedPhrases(mnemonic15)).toBe('[REDACTED_SEED_PHRASE]');

    const normalError = 'Transaction failed: Insufficient token balance on testnet.';
    expect(redactSeedPhrases(normalError)).toBe(normalError);
  });

  it('redacts email addresses', () => {
    expect(redactEmails('Magic login failed for collector@example.com')).toBe(
      'Magic login failed for [REDACTED_EMAIL]',
    );
  });
});

describe('createSupportDiagnosticExport (Issue #1250)', () => {
  const VALID_TX_HASH = 'a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890a1b2c3d4e5f67890';

  it('builds a sample export that contains only allowed fields and passes all redaction rules', () => {
    const sampleExport = createSupportDiagnosticExport({
      appVersion: '1.2.3',
      route: '/listings/42?operator_token=leaked&email=user@example.com#section',
      network: 'testnet',
      indexerStatus: { status: 'degraded', lagLedgers: 12 },
      txHash: VALID_TX_HASH,
      errorCode: 'Contract#23',
      errorMessage: 'Insufficient token balance to complete purchase',
      requestId: 'req_0192837465',
      walletType: 'Freighter',
      timestamp: '2026-12-17T20:00:00.000Z',
    });

    expect(sampleExport.schemaVersion).toBe(DIAGNOSTIC_EXPORT_SCHEMA_VERSION);
    expect(sampleExport.appVersion).toBe('1.2.3');
    expect(sampleExport.route).toBe('/listings/42');
    expect(sampleExport.network).toBe('testnet');
    expect(sampleExport.indexerStatus).toEqual({ status: 'degraded', lagLedgers: 12 });
    expect(sampleExport.txHash).toBe(VALID_TX_HASH);
    expect(sampleExport.errorCode).toBe('Contract#23');

    // Every exported key must be in the explicit allowlist
    const allowedSet = new Set<string>(ALLOWED_DIAGNOSTIC_EXPORT_FIELDS);
    for (const key of Object.keys(sampleExport)) {
      expect(allowedSet.has(key)).toBe(true);
    }

    // No prohibited key may exist on the exported object
    for (const prohibited of PROHIBITED_DIAGNOSTIC_EXPORT_FIELDS) {
      expect(sampleExport).not.toHaveProperty(prohibited);
    }

    // Sample export must pass existing redaction assertions cleanly and idempotently
    const serialized = JSON.stringify(sampleExport);
    expect(serialized).not.toMatch(/\bS[A-Z2-7]{55}\b/);
    expect(serialized).not.toMatch(/pk_(live|test)_[a-zA-Z0-9]+/);
    expect(serialized).not.toMatch(/Bearer\s+[a-zA-Z0-9._-]+/i);
    expect(serialized).not.toContain('leaked');
    expect(serialized).not.toContain('user@example.com');
    expect(redactSensitiveData(serialized)).toBe(serialized);
  });

  it('sanitizes accidental secrets in errorCode/errorMessage and rejects invalid txHash', () => {
    // Valid 56-char SEP-23 base32 format (S + 55 [A-Z2-7] chars)
    const fakeSecretKey = 'SBXYZ234567ABCDEFGHIJKLMNOPQRSTUVWXYZ234567ABCDEFGHIJKLM';
    const exported = createSupportDiagnosticExport({
      route: 'https://app.elcarehub.xyz/auctions/7?token=secret123',
      network: 'mainnet',
      indexerStatus: 'ok',
      txHash: fakeSecretKey, // not a 64-hex tx hash -> must be dropped
      errorCode: `ERR:${fakeSecretKey}`,
      errorMessage: 'Auth failed with Authorization: Bearer secret.jwt.token for alice@example.com',
    });

    expect(exported.route).toBe('/auctions/7');
    expect(exported.txHash).toBeUndefined();
    expect(exported.errorCode).toBe('ERR:[REDACTED_PRIVATE_KEY]');
    expect(exported.errorCode).not.toContain('SBXYZ');
    expect(exported.errorMessage).toContain('[REDACTED_AUTH_HEADER]');
    expect(exported.errorMessage).toContain('[REDACTED_EMAIL]');
    expect(exported.errorMessage).not.toContain('secret.jwt.token');
    expect(exported.errorMessage).not.toContain('alice@example.com');
  });

  it('sanitizes route and txHash helpers directly', () => {
    expect(sanitizeRoute('/checkout?api_key=123#pay')).toBe('/checkout');
    expect(sanitizeRoute('https://elcarehub.xyz/profile/GABC?token=abc')).toBe('/profile/GABC');
    expect(sanitizeRoute('')).toBe('/');
    expect(sanitizeTxHash(VALID_TX_HASH.toUpperCase())).toBe(VALID_TX_HASH);
    expect(sanitizeTxHash('not-a-hash')).toBeUndefined();
  });
});
