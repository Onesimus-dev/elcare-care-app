# API Quick Reference

**Audience:** consumers of the ElcareHub indexer REST API  
**Base URL (local):** `http://localhost:4000`  
**Base URL (production):** `https://indexer.elcarehub.io`  
**Full schemas:** [`indexer/openapi.yaml`](../../indexer/openapi.yaml)  
**Validate the spec:** `cd indexer && bash scripts/check-openapi.sh`

> All BigInt values (IDs, `endTime`) are serialised as decimal strings.  
> Contract addresses are network-specific — never reuse testnet IDs in mainnet.

---

## Common response conventions

| Concern | Behaviour |
|---|---|
| **Error envelope** | `{ "error": { "code": "...", "message": "...", "class": "CLIENT_ERROR \| SERVER_ERROR" } }` |
| **Pagination headers** | `X-Next-Cursor` (empty string = no more pages), `X-Total-Count` |
| **Conditional GET** | All cached routes honour `If-None-Match` / `ETag`; a matching ETag returns `304 No Content` |
| **Versioning** | `Accept: application/vnd.elcarehub.v1+json` selects v1 schema validation |
| **BigInt fields** | `listingId`, `auctionId`, `offerId`, `endTime`, `reservePrice`, `highestBid` are decimal strings |
| **Decimal amounts** | Money fields carry a `<field>Decimal` sibling (human-scaled) alongside the raw base-unit string |
| **Moderation** | `moderationState` is `null` on unmoderated rows; `QUARANTINED`/`REJECTED` rows are excluded from list endpoints but still fetchable by ID |

---

## Route quick-reference table

| Method | Route | Purpose | Auth | Cache TTL | Pagination |
|---|---|---|---|---|---|
| **SSE / Realtime** | | | | | |
| `GET` | `/events` | Server-Sent Events stream; real-time marketplace updates | None | No cache | `Last-Event-ID` replay (200-event buffer) |
| **Listings** | | | | | |
| `GET` | `/listings` | Paginated listing index; full-text search, price/status/collection filters | None | 10 s | Cursor (`X-Next-Cursor`) + offset (`limit`/`offset`) |
| `GET` | `/listings/:id` | Single listing detail + IPFS metadata + moderation state | None | 60 s | — |
| `GET` | `/listings/:id/history` | Provenance timeline (NormalizedEvent[]) ordered by ledger + eventIndex | None | No cache | `limit` / `offset` (max 500 / 10 000) |
| `GET` | `/listings/:id/price-history` | Chronological price-change events for charting | None | 60 s | — |
| **Auctions** | | | | | |
| `GET` | `/auctions` | Paginated auction index; `creator` / `status` filters | None | 10 s | Cursor (`X-Next-Cursor`) + offset |
| `GET` | `/auctions/:id` | Single auction detail + full bid history | None | 5 s | — |
| `GET` | `/auctions/:id/blocked-bidders` | Anti-shill blocklist replay for one auction | None | No cache | — |
| **Offers** | | | | | |
| `GET` | `/offers` | Offers list; filter by `listing_id` or `offerer` | None | No cache | Cursor + offset |
| **Collections** | | | | | |
| `GET` | `/collections` | All indexed NFT collections; `kind` / `creator` filters | None | 60 s | Cursor + offset |
| `GET` | `/collections/:address` | Single collection detail with aggregated stats | None | 60 s | — |
| `GET` | `/collections/:address/tokens` | NFT tokens in a collection | None | No cache | Cursor + offset |
| `GET` | `/collections/:address/fee` | On-chain platform fee for a collection | None | 30 s (Redis `getCached`) | — |
| `GET` | `/collections/:address/royalty-defaults` | Default royalty BPS + receiver snapshotted at deploy | None | 60 s | — |
| `GET` | `/collections/:address/succession` | Current + pending creator succession proposal | None | No cache | — |
| `GET` | `/collections/:address/vouchers` | Lazy-mint vouchers with status filter | None | No cache | `limit` / `offset` |
| `GET` | `/creators/:address/collections` | Collections deployed by a specific creator address | None | No cache | `limit` / `offset` |
| **IPFS / Metadata** | | | | | |
| `GET` | `/ipfs/:cid` | Cached IPFS metadata for a CID; on-demand fetch + DB store | None | 300 s | — |
| **Activity** | | | | | |
| `GET` | `/activity/recent` | Last 20 marketplace events (all types), newest first | None | 30 s (Redis `getCached`) | — |
| `GET` | `/wallets/:address/activity` | Per-wallet activity timeline; `limit` / `offset` / cursor | None | No cache | Cursor + offset |
| `GET` | `/wallets/:address/royalty-stats` | Lifetime royalty earnings for a wallet | None | No cache | — |
| `GET` | `/wallets/:address/royalty-breakdown` | Royalty breakdown over a ledger window (`from` / `to`) | None | 60 s | — |
| **Stats** | | | | | |
| `GET` | `/stats` | Parameterised marketplace stats (`from`, `to`, `range`) | None | Distributed-lock getCached | — |
| `GET` | `/stats/overview` | All-time aggregate: listings, sales, volume, creators, collections | None | No cache | — |
| `GET` | `/stats/daily` | Daily time-series stats | None | No cache | `limit` / `offset` |
| `GET` | `/stats/top-collections` | Top collections by volume | None | No cache | — |
| `GET` | `/stats/top-artists` | Top artists by sales | None | No cache | — |
| **Search** | | | | | |
| `GET` | `/search` | Cross-entity search (listings, auctions, collections); `q`, `types`, `limit` | None | No cache | — |
| **Health / Observability** | | | | | |
| `GET` | `/health` | Liveness: DB, Redis, RPC, sync-lag checks; `200 ok \| 503 down` | None | No cache | — |
| `GET` | `/health/details` | Full diagnostics including poller state and SSE connections | Bearer (`HEALTH_DETAILS_TOKEN`) | No cache | — |
| `GET` | `/readyz` | Readiness probe; `503` while stalled or first ledger not processed | None | No cache | — |
| `GET` | `/metrics` | Prometheus scrape endpoint | None | 15 s | — |
| `GET` | `/version` | App + contract version, network passphrase | None | No cache | — |
| **Moderation** | | | | | |
| *(see moderation-routes.ts)* | `/admin/moderation/…` | Report, review, quarantine, reject, clear cases | Bearer (operator) | No cache | `limit` / `offset` |
| **Admin / Operational** | | | | | |
| `POST` | `/admin/poller/halt` | Halt the ingestion poller | Bearer (operator) | No cache | — |
| `POST` | `/admin/poller/resume` | Resume the ingestion poller | Bearer (operator) | No cache | — |
| `POST` | `/admin/revert-ledgers` | Roll back indexed events to a safe ledger | Bearer (operator) | No cache | — |
| `GET` | `/admin/sync-gaps` | List open ledger gaps | Bearer (operator) | No cache | — |
| `GET` | `/admin/contracts` | List tracked contracts and sync cursors | Bearer (operator) | No cache | — |
| `POST` | `/admin/contracts` | Register a new contract to track | Bearer (operator) | No cache | — |
| `DELETE` | `/admin/contracts/:id` | Deactivate a tracked contract | Bearer (operator) | No cache | — |
| `GET` | `/admin/deployment-fees` | Deployment fee accounting records | Bearer (operator) | No cache | — |
| `GET` | `/admin/artist-metrics` | Per-artist sales and royalty metrics | Bearer (operator) | No cache | — |
| `GET` | `/admin/royalty-breakdown` | Royalty breakdown across all wallets | Bearer (operator) | No cache | — |
| `GET` | `/admin/query-cost` | Query-cost diagnostics for the current request | Bearer (operator) | No cache | — |
| `GET` | `/admin/token-metadata` | Cached token metadata records | Bearer (operator) | No cache | — |
| `POST` | `/admin/token-metadata/:address/invalidate` | Invalidate cached token metadata for one address | Bearer (operator) | No cache | — |
| `GET` | `/admin/orphaned-offers` | Offers whose parent listing is not yet indexed | Bearer (operator) | No cache | — |
| `GET` | `/admin/pending-offers` | Offers staged in PendingOffer awaiting parent listing | Bearer (operator) | No cache | — |
| **Abuse detection** | | | | | |
| `POST` | `/admin/abuse/block` | Block a wallet or IP subject | Bearer (operator) | No cache | — |
| `DELETE` | `/admin/abuse/block/:key` | Unblock a wallet or IP subject | Bearer (operator) | No cache | — |
| `GET` | `/admin/abuse/blocklist` | List active blocks with remaining TTL | Bearer (operator) | No cache | — |
| `GET` | `/admin/abuse/block/:key` | Check whether a subject is blocked | Bearer (operator) | No cache | — |
| **Notifications / Privacy / Audit** | | | | | |
| *(see notification-routes.ts)* | `/notifications/…` | Notification preferences and delivery | Bearer (user) | No cache | — |
| *(see privacy-routes.ts)* | `/privacy/…` | Wallet privacy / data-deletion requests | Bearer (user) | No cache | — |
| *(see audit-routes.ts)* | `/admin/audit/…` | Immutable audit log reads | Bearer (operator) | No cache | — |
| **OpenAPI docs** | | | | | |
| `GET` | `/openapi.json` | Machine-readable OpenAPI 3.0 spec | None | No cache | — |
| `GET` | `/docs` | Swagger UI | None | No cache | — |

---

## Pagination quick guide

**Cursor pagination** (default for most list routes)

```
GET /listings?limit=20                     # first page
GET /listings?limit=20&cursor=<X-Next-Cursor>  # next page
```

`X-Next-Cursor` is an opaque string; an empty value means you are on the last page.  
`X-Total-Count` is the unfiltered total for the current filter set.

**Offset pagination** (alternative, always available)

```
GET /listings?limit=20&offset=40    # page 3
```

Both styles can be combined on most routes; the cursor takes precedence when present.

**SSE resume**

```
GET /events
Last-Event-ID: 142          # resumes from event 142; replays up to 200 buffered events
```

An `event: reset` frame is sent when the cursor is older than the buffer holds — the client should re-fetch current state via REST.

---

## Authentication

Admin and operator routes require `Authorization: Bearer <token>`.  
The token value is controlled by `HEALTH_DETAILS_TOKEN` (health details) and `OPERATOR_TOKEN` (all `/admin/…` routes).  
Never commit these values; set them in `indexer/.env` (local) or the deployment secret store (production).

---

## Detailed schemas

Schemas for `Listing`, `Auction`, `Offer`, `Collection`, `RoyaltyStats`, error envelopes, and pagination shapes are in [`indexer/openapi.yaml`](../../indexer/openapi.yaml) and the generated [`indexer/openapi.json`](../../indexer/openapi.json).  
For search limits, sanitization, and safe query examples, see [Search Query Limits](./search-query-limits.md).  
Validate the spec is in sync with the implementation:

```bash
cd indexer && bash scripts/check-openapi.sh
```

---

## Standardized Error Response Examples (Issue #1252)

Every error routed through `errorHandler` (`indexer/src/api/errors.ts`) returns a sanitized JSON envelope with a machine-readable `code`, public `message`, operational `class`, `requestId` (echoed from `X-Request-Id` when `requestIdMiddleware` ran), and explicit retry guidance (`retryable`, plus `retryAfterSeconds` and the `Retry-After` HTTP header when retryable).

- **No internal leakage:** `errorHandler` never serializes stack traces, raw SQL queries, or Prisma internals. Both `message` and 4xx `details` pass through `redactString()` / `redact()` (`indexer/src/redact.ts`), and `details` is stripped on all 5xx responses.
- **Retry rules:** Branch on `error.code` and `error.retryable` (never on free-form `message` text). Never retry `retryable: false` without fixing the request.
- **Deep dive on 400 & 429 variants:** See [`indexer/docs/error-response-examples.md`](../../indexer/docs/error-response-examples.md) for exhaustive middleware captures (including legacy per-route token-bucket `429` payloads).

### Status family summary

| Family | HTTP | `error.code` | `error.class` | `retryable` | `Retry-After` / `retryAfterSeconds` | Aligned endpoint / source |
|---|---|---|---|---|---|---|
| Validation | `400` | `BAD_REQUEST` \| `QUERY_TOO_EXPENSIVE` | `CLIENT_ERROR` | `false` | — | `GET /listings` (OpenAPI aligned) |
| Authorization | `401` | `UNAUTHORIZED` | `CLIENT_ERROR` | `false` | — | `GET /admin/contracts` (OpenAPI aligned) |
| Forbidden (IP allowlist) | `403` | `FORBIDDEN` | `CLIENT_ERROR` | `false` | — | `GET /admin/contracts` (OpenAPI aligned) |
| Not Found | `404` | `NOT_FOUND` | `CLIENT_ERROR` | `false` | — | `GET /listings/{id}` (OpenAPI aligned) |
| Conflict | `409` | `CONFLICT` | `CLIENT_ERROR` | `false` | — | `errorHandler` (`conflict()` / Prisma `P2002` on routes forwarding `next(err)`) |
| Rate Limit | `429` | `RATE_LIMIT_EXCEEDED` | `CLIENT_ERROR` | `true` | `60` (honour `Retry-After`) | `GET /search` (OpenAPI aligned) |
| Timeout / Unavailable | `503` | `SERVICE_UNAVAILABLE` | `SERVER_ERROR` | `true` | `30` | `errorHandler` (`serviceUnavailable()` / Prisma `P1001`/`P1002`/`P1008`/`P1017` on routes forwarding `next(err)`) & `GET /events` capacity (OpenAPI aligned) |
| Internal Error | `500` | `INTERNAL_SERVER_ERROR` | `SERVER_ERROR` | `true` | `10` | `GET /listings` (`internalError` fallback, OpenAPI aligned) |

### Representative error bodies

#### Validation (`400 Bad Request`) — `GET /listings?limit=101`

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "limit: Too big: expected number to be <=100",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": false
  }
}
```

> Direct `ZodError` throws also include `details: { "fieldErrors": [{ "field": "…", "message": "…" }] }`; over-budget queries return `400` with `code: "QUERY_TOO_EXPENSIVE"` and `details: { estimatedCost, budget, breakdown }`.

#### Authorization (`401 Unauthorized` & `403 Forbidden`) — `GET /admin/contracts`

Missing or invalid `X-Operator-Token` (`401`):

```json
{
  "error": {
    "code": "UNAUTHORIZED",
    "message": "Invalid or missing operator token",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": false
  }
}
```

Valid token from an IP outside `OPERATOR_ALLOWLIST` (`403`):

```json
{
  "error": {
    "code": "FORBIDDEN",
    "message": "Operator access not allowed from this IP",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": false
  }
}
```

#### Not Found (`404 Not Found`) — `GET /listings/999999`

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Listing not found",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": false
  }
}
```

#### Conflict (`409 Conflict`) — `errorHandler` (`conflict()` / Prisma `P2002`)

Returned whenever a handler calls `next(conflict(...))` or forwards a Prisma `P2002` unique-constraint violation via `next(err)` (for example, on `POST /admin/snapshots/:id/verify` or `POST /admin/dead-letters/:id/replay`):

```json
{
  "error": {
    "code": "CONFLICT",
    "message": "A record with the provided values already exists",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": false
  }
}
```

> Do not retry blindly; inspect existing state or supply a distinct key. Note: `POST /admin/dead-letters/:id/remediate` and `POST /admin/dead-letters/:id/replay` currently return `{ "ok": false, "error": "…" }` directly for `409` state-transition conflicts, and `POST /admin/contracts` uses `upsert` rather than returning `409`.

#### Rate Limit (`429 Too Many Requests`) — `GET /search`

Response includes `Retry-After: 60` (wait at least `Retry-After` seconds before retrying):

```json
{
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "Too many requests to this endpoint, please try again later.",
    "class": "CLIENT_ERROR",
    "requestId": "req-example-0001",
    "retryable": true,
    "retryAfterSeconds": 60
  }
}
```

> Note: Per-route `express-rate-limit` middleware currently emits `{ "error": "…", "retryAfter": "1 minute", "limit": 100, "windowMs": 60000 }` with `Retry-After: 60`. Always key rate-limit backoff off HTTP `429` + the `Retry-After` header.

#### Timeout / Service Unavailable (`503 Service Unavailable`) — `errorHandler` (DB/Redis timeout) & `GET /events`

Prisma connection/timeout codes (`P1001`, `P1002`, `P1008`, `P1017`) forwarded via `next(err)` (for example on `GET /admin/snapshots` or `GET /admin/verify-events`) map to `503` without leaking database hostnames, SQL, or stack traces. Response includes `Retry-After: 30`:

```json
{
  "error": {
    "code": "SERVICE_UNAVAILABLE",
    "message": "Database temporarily unavailable — please retry",
    "class": "SERVER_ERROR",
    "requestId": "req-example-0001",
    "retryable": true,
    "retryAfterSeconds": 30
  }
}
```

> Note: `GET /events` also returns `503` when `MAX_SSE_CONNECTIONS` is reached (currently emitting `{"error":{"code":"SERVICE_UNAVAILABLE","message":"Too many SSE connections","class":"CLIENT_ERROR"}}` directly without `requestId`/`retryable`), while routes that catch errors into `next(internalError(...))` (such as `GET /listings`) return `500` instead of `503`.

#### Internal Server Error (`500 Internal Server Error`) — `GET /listings` (sanitized fallback)

Response includes `Retry-After: 10`; `details` and stack traces are never included:

```json
{
  "error": {
    "code": "INTERNAL_SERVER_ERROR",
    "message": "An unexpected error occurred",
    "class": "SERVER_ERROR",
    "requestId": "req-example-0001",
    "retryable": true,
    "retryAfterSeconds": 10
  }
}
```
