# Cursor Pagination Guide

> Issue #1253 · Audited against [`indexer/src/api/cursor.ts`](../../indexer/src/api/cursor.ts), [`indexer/src/api/query-schemas.ts`](../../indexer/src/api/query-schemas.ts), [`indexer/src/api/routes.ts`](../../indexer/src/api/routes.ts), [`indexer/src/api/cache-middleware.ts`](../../indexer/src/api/cache-middleware.ts), [`indexer/src/__tests__/cursor-hardening.test.ts`](../../indexer/src/__tests__/cursor-hardening.test.ts), and [`indexer/src/__tests__/cursor-pagination.test.ts`](../../indexer/src/__tests__/cursor-pagination.test.ts).

---

## 1. Opaque Cursor Contract

**Cursors are opaque server-issued tokens — they are NOT user-editable identifiers.**

Clients **must** follow these rules:
1. **Treat `X-Next-Cursor` as an opaque string.** Do not decode, construct, modify, or rely on internal JSON fields.
2. **Never reuse a cursor across endpoints.** Every opaque cursor binds an endpoint tag into its HMAC-SHA-256 signature; sending a `/listings` cursor to `/auctions` is rejected with `400 BAD_REQUEST`.
3. **Never combine cursor and offset pagination.** Passing `cursor` (or legacy `cursor_ledger`) forces `skip = 0` on the server; client code should remove `offset` whenever a cursor is present (see `applyCursorToParams` in `cursor.ts`).
4. **Preserve filter and sort parameters across pages.** Changing filters or `cursor_direction` mid-walk invalidates the page boundary.
5. **Prefer `cursor` over legacy `cursor_ledger`.** `cursor` is composite (`ledger` + row `id` tiebreaker) so multiple rows created within the same Stellar ledger are never skipped or duplicated under concurrent ingestion. When both `cursor` and `cursor_ledger` are sent, `cursor` takes precedence and `cursor_ledger` is ignored.

---

## 2. Cursor Encoding & Integrity Verification

Implemented in [`indexer/src/api/cursor.ts`](../../indexer/src/api/cursor.ts):

### 2.1 Envelope Structure (Internal — Informational Only)

`encodeCursor(ledger, id, endpoint)` serializes a JSON envelope and encodes it as URL-safe Base64 (`base64url`, no padding):

```json
{
  "v": 1,
  "l": 500,
  "i": 42,
  "e": "lst",
  "s": "<64-char-hex-hmac-sha256>"
}
```

| Field | Meaning |
|-------|---------|
| `v` | Schema version (currently `1`; any other version returns `400 BAD_REQUEST`). |
| `l` | Primary ledger sort key (`updatedAtLedger`, `deployedAtLedger`, or `ledgerSequence`). |
| `i` | Integer row ID tiebreaker for rows sharing the same ledger sequence. |
| `e` | Endpoint tag (`lst`, `auc`, `off`, `col`, `crc`, `wac`, `roy`). |
| `s` | `HMAC-SHA-256(CURSOR_SECRET, "${v}:${l}:${i}:${e}")` verified via constant-time comparison. |

- `CURSOR_SECRET` (32+ characters) is **required in production** (`NODE_ENV=production`); non-production environments fall back to a deterministic dev/test secret.
- Maximum accepted query length for `cursor` is **512 characters** (`z.string().max(512)` in `query-schemas.ts`).
- Any malformed base64url/JSON, missing field, unsupported version, tampered byte, or endpoint mismatch returns `400 BAD_REQUEST`.

### 2.2 Legacy `cursor_ledger` Compatibility

Plain non-negative integer strings passed via `cursor_ledger` (or directly in `cursor`) decode with `isLegacy: true` and `id: 0`, applying a single-field ledger boundary (`<` or `>`). Because single-field ledger cursors have no row-ID tiebreaker, multiple rows in the same ledger can be skipped when a page boundary falls inside a ledger. New clients should always use opaque `cursor` tokens.

---

## 3. Sort Direction & Query Predicates

All cursor-capable routes accept:
- `cursor_direction`: `"desc"` (default, newest-first) or `"asc"` (oldest-first).

`buildCursorWhere(cursor, direction, ledgerField, idField)` translates a decoded composite cursor into an exclusive Prisma `WHERE` boundary:

| Direction | Composite SQL / Prisma Predicate |
|-----------|----------------------------------|
| `desc` (default) | `(ledgerField < l) OR (ledgerField = l AND idField < i)` |
| `asc` | `(ledgerField > l) OR (ledgerField = l AND idField > i)` |

### Special Sort Interactions on `GET /listings`
- `sort=oldest` forces `direction = "asc"` regardless of `cursor_direction`.
- `sort=newest` (default) and `sort=recently-sold` (implicitly scopes `status='Sold'`) order by `updatedAtLedger` and support cursor pagination.
- `sort=price-low` and `sort=price-high` order by `price`, not ledger sequence. Combining `cursor_ledger` with `sort=price-low` or `sort=price-high` is rejected with `400 BAD_REQUEST`, and price-sorted responses always return `X-Next-Cursor: ""`. Use `offset` pagination for price-sorted queries.

---

## 4. Limit & Offset Bounds

Validated by Zod in [`indexer/src/api/query-schemas.ts`](../../indexer/src/api/query-schemas.ts):

| Parameter | Listings / Auctions / Offers / Collections / Creator Collections | Wallet Activity (`/wallets/:address/activity`) |
|-----------|------------------------------------------------------------------|------------------------------------------------|
| `limit` | Integer `0..100` (default **`20`**) | Integer `0..200` (default **`50`**) |
| `offset` | Integer `0..10000` (default `0`; ignored when `cursor` or `cursor_ledger` is set) | Integer `0..10000` (default `0`; ignored when cursor is set) |
| `cursor` | Optional string, max `512` chars | Optional string, max `512` chars |
| `cursor_ledger` | Optional integer `>= 0` (legacy) | Optional integer `>= 0` (legacy) |
| `cursor_direction` | `"desc"` (default) \| `"asc"` | `"desc"` (default) \| `"asc"` |

---

## 5. Route Matrix (Forward Cursor vs. Offset-Only)

### 5.1 Routes Supporting Forward Cursor Pagination

| Route | Endpoint Tag (`CursorEndpoint`) | Sort Key (`ledgerField`) | Tiebreaker (`idField`) | Default / Max `limit` | `X-Next-Cursor` Format Emitted |
|---|---|---|---|---|---|
| `GET /listings` | `lst` | `updatedAtLedger` | `id` | `20` / `100` | Ledger string (empty `""` for price sorts; accepts opaque `cursor` & legacy `cursor_ledger`) |
| `GET /auctions` | `auc` | `updatedAtLedger` | `id` | `20` / `100` | Opaque base64url HMAC token (`nextCursorFromRows`) |
| `GET /offers` | `off` | `updatedAtLedger` | `id` | `20` / `100` | Opaque base64url HMAC token (`nextCursorFromRows`) |
| `GET /collections` | `col` | `deployedAtLedger` | `id` | `20` / `100` | Opaque base64url HMAC token (`nextCursorFromRows`) |
| `GET /creators/:address/collections` | `crc` | `deployedAtLedger` | `id` | `20` / `100` | Opaque base64url HMAC token (`nextCursorFromRows`) |
| `GET /wallets/:address/activity` | `wac` | `ledgerSequence` | `id` | `50` / `200` | Opaque base64url HMAC token (`nextCursorFromRows`) |

> **Note on `CursorEndpoint.ROYALTIES` (`roy`):** Defined in `cursor.ts` as a reserved tag, while `GET /wallets/:address/royalty-breakdown` currently paginates via `from`/`to` ledger bounds + `limit` (`0..1000`) and `offset` (`0..10000`).

### 5.2 Offset-Only / Non-Cursor List Routes

These routes do **not** accept `cursor` or emit `X-Next-Cursor`:
- `GET /collections/:address/tokens` (`limit` `0..100`, `offset` `0..10000`)
- `GET /wallets/:address/royalty-breakdown` (`from`, `to`, `limit` `0..1000`, `offset` `0..10000`)
- `GET /sync/gaps` (`limit` `0..500`, `offset` `0..10000`, operator-only)
- `GET /search` (`q`, `types`, `limit` `0..50`, default `10`)

---

## 6. Response Headers & Next-Cursor Behavior

Every cursor-paginated response sets two headers:

| Header | Meaning |
|--------|---------|
| `X-Next-Cursor` | Token to pass as `?cursor=<token>` for the next page, or **empty string `""`** when no more pages remain. |
| `X-Total-Count` | Total matching row count computed independently of the cursor boundary (does not shrink as you advance pages). |

> **CORS note (`indexer/src/cors.ts`):** `X-Next-Cursor` and `X-Total-Count` are readable by server-to-server and same-origin requests. Cross-origin browser `fetch()` calls require these headers to be listed in `exposedHeaders` or proxied through a same-origin API route.

### Exhaustion Rule (`nextCursorFromRows`)
- If `rows.length < pageSize` (including `0` rows): `X-Next-Cursor` is `""` — stop paginating.
- If `rows.length === pageSize`: `X-Next-Cursor` encodes the last row's `(ledger, id, endpoint)`.
- **Exact-multiple boundary:** When the total number of matching rows is an exact multiple of `limit` (e.g., 40 rows with `limit=20`), page 2 returns 20 rows and a non-empty `X-Next-Cursor`; requesting page 3 with that cursor returns `[]` and `X-Next-Cursor: ""`. Clients must always treat an empty array or empty `X-Next-Cursor` as end-of-stream.

---

## 7. API Cache Keys & Cursor Correctness

`cacheMiddleware` in [`indexer/src/api/cache-middleware.ts`](../../indexer/src/api/cache-middleware.ts) keys Redis entries directly by raw request URL:

```text
cache:${req.originalUrl || req.url}
```

Consequences for clients and caching:
1. **Deterministic cursor tokens keep cache keys stable.** Because `encodeCursor` is deterministic for `(v, l, i, e)`, two clients walking the same page receive the identical `X-Next-Cursor` and hit the same Redis cache entry.
2. **Keep query parameter order canonical.** Sending `?limit=20&cursor=<tok>` vs. `?cursor=<tok>&limit=20` produces distinct Redis cache keys (`cache:/auctions?...`). Use consistent parameter ordering (e.g. via `applyCursorToParams`).
3. **Do not include `offset` alongside `cursor`.** Redundant `offset` values fragment cache keys even though the server ignores `offset` when a cursor is present.
4. **Never mutate cursors.** Altered cursor strings miss cache and fail HMAC verification with `400 BAD_REQUEST`.

---

## 8. HTTP Examples

### 8.1 First Page (`GET /auctions?limit=2`)

Request:
```http
GET /auctions?limit=2 HTTP/1.1
Host: indexer.elcarehub.example
```

Response (`200 OK`):
```http
HTTP/1.1 200 OK
Content-Type: application/json
X-Next-Cursor: eyJ2IjoxLCJsIjozOTAsImkiOjE4LCJlIjoiYXVjIiwicyI6IjlmOGU3ZC4uLiJ9
X-Total-Count: 3

[
  { "auctionId": "19", "status": "Active", "updatedAtLedger": 400 },
  { "auctionId": "18", "status": "Active", "updatedAtLedger": 390 }
]
```

### 8.2 Final Page (Fewer Rows Than `limit`)

Request:
```http
GET /auctions?limit=2&cursor=eyJ2IjoxLCJsIjozOTAsImkiOjE4LCJlIjoiYXVjIiwicyI6IjlmOGU3ZC4uLiJ9 HTTP/1.1
Host: indexer.elcarehub.example
```

Response (`200 OK`):
```http
HTTP/1.1 200 OK
Content-Type: application/json
X-Next-Cursor: 
X-Total-Count: 3

[
  { "auctionId": "17", "status": "Active", "updatedAtLedger": 380 }
]
```

Because `rows.length (1) < limit (2)`, `X-Next-Cursor` is `""` — pagination is complete.

### 8.3 Empty Page (No Matching Rows or Exact-Multiple Boundary)

Request:
```http
GET /auctions?status=Cancelled&limit=20 HTTP/1.1
Host: indexer.elcarehub.example
```

Response (`200 OK`):
```http
HTTP/1.1 200 OK
Content-Type: application/json
X-Next-Cursor: 
X-Total-Count: 0

[]
```

`X-Next-Cursor` is `""` and the body is `[]`. On `GET /listings` when `limit`, `offset`, `search`, or a cursor is supplied, an empty page returns `{ "listings": [], "total": 0 }` with `X-Next-Cursor: ""` and `X-Total-Count: 0`.

### 8.4 Tampered or Cross-Endpoint Cursor (`400 BAD_REQUEST`)

Request (sending an `/auctions` cursor to `/offers`):
```http
GET /offers?cursor=eyJ2IjoxLCJsIjozOTAsImkiOjE4LCJlIjoiYXVjIiwicyI6IjlmOGU3ZC4uLiJ9 HTTP/1.1
Host: indexer.elcarehub.example
```

Response (`400 Bad Request`):
```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Invalid cursor: cursor was issued for endpoint \"auc\" but used on \"off\"",
    "class": "validation"
  }
}
```

---

## 9. Reference Client Loop

Pure browser-safe helpers exported from [`indexer/src/api/cursor.ts`](../../indexer/src/api/cursor.ts):

```ts
import { extractNextCursor, applyCursorToParams } from "indexer/src/api/cursor";

async function fetchAllAuctions(baseUrl: string) {
  const all = [];
  let params = new URLSearchParams({ limit: "20", cursor_direction: "desc" });

  while (true) {
    const res = await fetch(`${baseUrl}/auctions?${params.toString()}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);

    const page = await res.json();
    all.push(...page);

    const nextCursor = extractNextCursor(res); // null when X-Next-Cursor is "" or absent
    if (!nextCursor || page.length === 0) break;

    params = applyCursorToParams(params, nextCursor); // sets cursor, removes offset
  }

  return all;
}
```
