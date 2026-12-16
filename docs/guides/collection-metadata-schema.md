# Collection Metadata Schema Validation

**Issue:** [#476](https://github.com/Elcare-care/elcare-care-app/issues/476)  
**Status:** Implemented  
**Applies to:** `collection_nft_erc721`, `collection_nft_erc1155`, `lazy_mint_erc721`,
`lazy_mint_erc1155`, and the `launchpad` factory contract.

---

## Overview

Metadata in this platform lives at two distinct layers that a content owner must both satisfy before a collection goes live:

1. **On-chain collection metadata** — the `name`, `symbol`, `max_supply`, `royalty_bps`, and URI fields written to the contract at `initialize` time and validated by the contract itself.
2. **IPFS artwork metadata** — the JSON document uploaded to Pinata/IPFS that each token URI points to, validated by the frontend pipeline before the transaction is signed.

An invalid combination at either layer will block creation. Contract-layer failures return a numeric error code; IPFS-layer failures are caught before the wallet prompt and displayed in the UI.

The shared on-chain validation logic lives in `contracts/<collection>/src/metadata.rs` (identical copy per contract, as Soroban does not yet support shared crates in a workspace without publish).

---

## IPFS Artwork Metadata

This section covers the JSON document uploaded to IPFS for each token. The frontend validates this document before initiating any upload. A content owner can run this validation mentally or use the preview component in the creation wizard before submitting.

### Required fields

| Field | Type | Constraint | Why required |
|---|---|---|---|
| `title` | `string` | Non-empty | Displayed as the token's primary label in the marketplace and indexer |
| `description` | `string` | Non-empty | Shown on the token detail page and in social previews |
| `artist` | `string` | Non-empty | Wallet address or display name; written to the `Listing` row by the indexer |
| `image` | `string` | Must be `ipfs://` URI (see URI formats below) | The primary visual asset; also used for social og:image |

If `altText` is absent and `isDecorativeImage` is not `true`, the field is treated as required (tracked in Issue #68).

### Optional fields

| Field | Type | Purpose |
|---|---|---|
| `altText` | `string` | Accessibility description for the image; max 300 bytes |
| `isDecorativeImage` | `boolean` | Set `true` only for purely decorative images where alt text would be redundant |
| `year` | `string` | Year of creation; free-form string |
| `category` | `string` | Genre or style classification |
| `creator` | `string` | On-chain creator address when different from `artist` |
| `medium` | `string` | Physical or digital medium, e.g. `"Oil on canvas"` |
| `dimensions` | `string` | Pixel or physical dimensions, e.g. `"4096×4096 px"` |
| `culturalContext` | `string` | Provenance or cultural significance notes |
| `attribution` | `string` | Third-party attribution or credit line |
| `license` | `string` | License identifier, e.g. `"CC BY 4.0"` |
| `contentAdvisory` | `string` | Content warning, e.g. `"Contains mature themes"` |

Unknown field names are ignored by the indexer but preserved in the IPFS document. Keep names stable — a renamed field is treated as a new unknown field.

### URI formats

The `image` field must use the `ipfs://` scheme:

```
ipfs://<CIDv1-or-CIDv0>
```

Examples of valid values:
```
ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi
ipfs://QmYwAPJzv5CZsnA625s3Xf2nemtYgPpHdWEz79ojWnPbdG
```

Bare HTTPS gateway URLs (`https://ipfs.io/ipfs/…`, `https://gateway.pinata.cloud/ipfs/…`) are not accepted in the `image` field. The frontend upload pipeline converts the Pinata response CID to an `ipfs://` URI automatically — you do not need to construct the URI by hand.

### Image file requirements

The image file must be uploaded via the `/api/ipfs/upload-image` route before the metadata document is uploaded. The route enforces:

| Constraint | Limit | Validation error |
|---|---|---|
| Accepted MIME types | `image/jpeg`, `image/png`, `image/gif`, `image/webp`, `image/svg+xml` | `UNSUPPORTED_TYPE` |
| Maximum file size | 20 MB | `FILE_TOO_LARGE` |
| Minimum dimensions | 100 × 100 px | `DIMENSIONS_TOO_SMALL` |
| Maximum dimensions | 8192 × 8192 px | `DIMENSIONS_TOO_LARGE` |
| Empty file | — | `FILE_EMPTY` |

SVG files are accepted but are not rasterized on upload. Animated GIFs and WebP are accepted; only the first frame is used for the og:image preview.

### Content hash and CID verification

After every upload the pipeline re-fetches the content from the gateway, recomputes a SHA-256 hash of the raw bytes (image) or a canonical JSON hash (metadata), and compares it against the hash of the original upload. A mismatch throws `CidVerificationError` and the upload is rejected — the transaction is never offered to the wallet.

The `IpfsUploadResult` returned from each upload includes:

```typescript
{
  cid: string;          // e.g. "bafybei..."
  url: string;          // primary gateway URL
  uploadId: string;     // Pinata upload ID, for reconciliation
  contentHash: string;  // SHA-256 hex of the uploaded content
  isDuplicate: boolean; // true if Pinata already had this exact content
}
```

`isDuplicate: true` means the content was already pinned. This is safe — the same CID will be served. It is not an error.

### Size limits for the metadata JSON document

The metadata document is an upload itself, so the same 20 MB file-size cap applies, though in practice a metadata JSON document is rarely more than a few kilobytes. No field-length limits are enforced on optional string fields by the IPFS pipeline, but the indexer truncates `description` at 2,000 characters when writing to the database.

### Gateway fallback and cache behavior

If the primary Pinata gateway is unavailable during CID verification, the pipeline retries in this order:

1. Primary Pinata gateway (`config.pinataGateway`)
2. `ipfs.io`
3. `cloudflare-ipfs.com`
4. `dweb.link`

Fallback applies only during the post-upload verification step. The `url` returned in `IpfsUploadResult` always points to the primary Pinata gateway. If a downstream consumer (e.g., a social preview service) cannot reach the primary gateway, it must implement its own fallback using the CID.

IPFS content is immutable by CID — there is no cache invalidation. If a metadata document is uploaded with an error, it cannot be edited in place. You must upload a corrected document and obtain a new CID, then update the token URI on-chain (if the metadata is not frozen).

### Moderation handling

The upload pipeline does not scan content for policy violations before uploading to Pinata. Post-upload moderation checks run asynchronously via a webhook registered with the content moderation service. If a moderation hold is placed on a CID after upload, the indexer marks the corresponding `Listing` with `moderation_status: "held"` and suppresses the token from public search results. The content owner receives an in-app notification. Appeal instructions are in the support triage guide.

---

| Field | Kind | Mutable? |
|---|---|---|
| `name` | collection identity | ❌ Immutable |
| `symbol` | collection ticker (721-shaped only) | ❌ Immutable |
| `max_supply` | hard cap (721-shaped only) | ❌ Immutable |
| `royalty_receiver` | collection-level royalty address | ❌ Immutable |
| `royalty_bps` | royalty percentage | ✅ Mutable (creator) |
| `base_uri` | collection-level URI prefix | ✅ Mutable (creator, until frozen) |
| per-token `uri` | individual token metadata URI | ✅ Mutable (creator, until frozen) |

---

## Validation rules

### `name`
- Minimum length: **1 byte** → `EmptyName`
- Maximum length: **64 bytes** (UTF-8 encoded) → `NameTooLong`
- Applied to: all four collection kinds + launchpad preflight

### `symbol`
- Minimum length: **1 byte** → `EmptySymbol`
- Maximum length: **16 bytes** → `SymbolTooLong`
- Applied to: `collection_nft_erc721`, `lazy_mint_erc721` (1155-shaped kinds have no symbol)
- Also validated in launchpad `deploy_normal_721` / `deploy_lazy_721`

### `max_supply`
- Must be **> 0** → `InvalidMaxSupply`
- Must be **≤ 1,000,000,000** (one billion) → `MaxSupplyTooLarge` (launchpad) /
  `InvalidMaxSupply` (collection contracts)
- Applied to: `collection_nft_erc721`, `lazy_mint_erc721` (1155-shaped kinds allow
  per-token supply configured independently via `set_token_max_supply`)

### `royalty_bps`
- Range: **0 – 10,000** (0 – 100 %) → `InvalidBps`
- Applied to: all four collection kinds

### URI (base URI and per-token URI)
- Minimum length: **1 byte** → `EmptyUri`
- Maximum length: **2,048 bytes** → `UriTooLong`
- Applied at every `set_base_uri`, `mint`, `mint_new`, `redeem`, and
  related calls that accept a URI parameter

---

## Error codes by contract

### `collection_nft_erc721`

| Code | Name | Trigger |
|------|------|---------|
| 16 | `EmptyUri` | URI is empty |
| 17 | `UriTooLong` | URI > 2048 bytes |
| 18 | `EmptyBatch` | Batch call with empty list |
| 19 | `BatchTooLarge` | Batch > MAX_BATCH_SIZE (200) |
| 20 | `EmptyName` | `name` is empty at init |
| 21 | `NameTooLong` | `name` > 64 bytes at init |
| 22 | `EmptySymbol` | `symbol` is empty at init |
| 23 | `SymbolTooLong` | `symbol` > 16 bytes at init |
| 24 | `InvalidMaxSupply` | `max_supply` == 0 or > 1,000,000,000 |

### `collection_nft_erc1155`

| Code | Name | Trigger |
|------|------|---------|
| 21 | `ApprovalExpired` | Approval expiry is in the past |
| 22 | `EmptyName` | `name` is empty at init |
| 23 | `NameTooLong` | `name` > 64 bytes at init |

### `lazy_mint_erc721`

| Code | Name | Trigger |
|------|------|---------|
| 21 | `EmptyName` | `name` is empty at init |
| 22 | `NameTooLong` | `name` > 64 bytes at init |
| 23 | `EmptySymbol` | `symbol` is empty at init |
| 24 | `SymbolTooLong` | `symbol` > 16 bytes at init |
| 25 | `InvalidMaxSupply` | `max_supply` == 0 or > 1,000,000,000 |

### `lazy_mint_erc1155`

| Code | Name | Trigger |
|------|------|---------|
| 27 | `EmptyName` | `name` is empty at init |
| 28 | `NameTooLong` | `name` > 64 bytes at init |

### `launchpad`

| Code | Name | Trigger |
|------|------|---------|
| 16 | `AlreadyMigrated` | Migration already applied |
| 17 | `CollectionNotFound` | Address not in registry |
| 18 | `NameTooLong` | `name` > 64 bytes |
| 19 | `SymbolTooLong` | `symbol` > 16 bytes |
| 20 | `MaxSupplyTooLarge` | `max_supply` > 1,000,000,000 |

---

## Indexer normalisation

The indexer stores a `metadata_status` field on every `Collection` record:

| Value | Meaning |
|-------|---------|
| `"valid"` | All emitted fields passed launchpad validation |
| `"unknown"` | Collection was deployed before #476 validation rules; no validation event seen |

The `metadata_status` is set to `"valid"` when the `collection_deployed` event is
emitted by the launchpad (i.e., the deployment passed all validations). Legacy
collections that predate this change remain `"unknown"` and are not retroactively
revalidated.

---

## Frontend constraints

The launchpad creation wizard enforces the same limits client-side before
submitting a transaction:

- Name: required, max 64 characters
- Symbol (721-shaped): required, max 16 characters
- Max supply: required > 0, ≤ 1,000,000,000
- Base URI: optional at creation; if provided, max 2,048 characters

These match the on-chain rules exactly so the `preflight_deploy_*` call
can be used as a secondary validation gate before the user signs.

---

## Validation examples

The examples below show the minimum valid metadata document for each collection kind plus the on-chain init parameters. Use them to verify a submission before signing.

### ERC-721 collection (standard or lazy mint)

**On-chain init parameters (all required):**

```json
{
  "name": "Meridian Prints",
  "symbol": "MRDP",
  "max_supply": 500,
  "royalty_bps": 500,
  "royalty_receiver": "GCREATOR...",
  "base_uri": "ipfs://bafybeihdwdcefgh..."
}
```

Constraints applied: `name` ≤ 64 bytes, `symbol` ≤ 16 bytes, `max_supply` between 1 and 1,000,000,000, `royalty_bps` between 0 and 10,000, `base_uri` ≤ 2,048 bytes.

**IPFS token metadata document (minimum required fields):**

```json
{
  "title": "Meridian Print #001",
  "description": "A limited-edition giclée print from the Meridian series, exploring coastal light.",
  "artist": "GCREATOR...",
  "image": "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"
}
```

**IPFS token metadata document (all fields populated):**

```json
{
  "title": "Meridian Print #001",
  "description": "A limited-edition giclée print from the Meridian series, exploring coastal light.",
  "artist": "GCREATOR...",
  "image": "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
  "altText": "A warm-toned abstract print showing horizontal bands of colour evoking a coastal horizon at dusk.",
  "year": "2026",
  "category": "Fine Art",
  "creator": "GCREATOR...",
  "medium": "Giclée on archival paper",
  "dimensions": "4096×4096 px",
  "culturalContext": "Part of the Pacific Coast Heritage Project.",
  "attribution": "Photography: Jane Doe",
  "license": "CC BY-NC 4.0",
  "contentAdvisory": ""
}
```

The token URI for token `1` would be `<base_uri>/1` if `base_uri` ends without a trailing slash, or the result of `set_token_uri` if per-token URIs are set individually.

---

### ERC-1155 collection (standard or lazy mint)

ERC-1155 collections have no `symbol` or `max_supply` at the collection level. Each token edition defines its own supply via `set_token_max_supply`.

**On-chain init parameters (all required):**

```json
{
  "name": "Elcare Edition Drops",
  "royalty_bps": 750,
  "royalty_receiver": "GCREATOR..."
}
```

Constraints applied: `name` ≤ 64 bytes, `royalty_bps` between 0 and 10,000. There is no `symbol` or `max_supply` for 1155-shaped collections.

**IPFS token metadata document (minimum required fields):**

```json
{
  "title": "Edition Drop: Solstice",
  "description": "Open-edition digital print, 100 copies. Minted December 2026.",
  "artist": "GCREATOR...",
  "image": "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi"
}
```

**IPFS token metadata document (all fields populated):**

```json
{
  "title": "Edition Drop: Solstice",
  "description": "Open-edition digital print, 100 copies. Minted December 2026.",
  "artist": "GCREATOR...",
  "image": "ipfs://bafybeigdyrzt5sfp7udm7hu76uh7y26nf3efuylqabf3oclgtqy55fbzdi",
  "altText": "A deep indigo field with a circular gradient representing the winter solstice sun.",
  "year": "2026",
  "category": "Digital Art",
  "creator": "GCREATOR...",
  "medium": "Digital illustration",
  "dimensions": "3000×3000 px",
  "license": "CC BY 4.0"
}
```

For 1155-shaped collections the same metadata document is usually shared across all tokens in an edition (they share one URI). If editions need distinct artwork, call `set_token_uri` for each token ID after minting.

---

## Common pre-submission validation failures

A content owner can catch these problems before signing without reading the contract source:

| Failure | Cause | Fix |
|---|---|---|
| `EmptyName` / `NameTooLong` | Collection name absent or over 64 bytes | Shorten the name or fill it in |
| `EmptySymbol` / `SymbolTooLong` | Symbol absent or over 16 bytes (721-shaped only) | Use a ticker ≤ 16 characters |
| `InvalidMaxSupply` / `MaxSupplyTooLarge` | Supply is 0 or over 1,000,000,000 | Set a positive integer within the cap |
| `InvalidBps` | `royalty_bps` outside 0–10,000 | Express royalty as basis points (500 = 5%) |
| `EmptyUri` / `UriTooLong` | Token URI absent or over 2,048 bytes | Shorten the URI or upload to IPFS first |
| `MISSING_IMAGE` | `image` field absent or not an `ipfs://` URI | Upload the image first; use the returned `ipfs://` URI |
| `MISSING_ALT_TEXT` | `altText` absent and `isDecorativeImage` not set | Add descriptive alt text or set `isDecorativeImage: true` |
| `FILE_TOO_LARGE` | Image file over 20 MB | Compress or resize below 20 MB |
| `UNSUPPORTED_TYPE` | Image MIME type not in allowed list | Use JPEG, PNG, GIF, WebP, or SVG |
