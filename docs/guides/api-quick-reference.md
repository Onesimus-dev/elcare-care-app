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

Schemas for `Listing`, `Auction`, `Offer`, `Collection`, `RoyaltyStats`, error envelopes, and pagination shapes are in [`indexer/openapi.yaml`](../../indexer/openapi.yaml).  
Validate the spec is in sync with the implementation:

```bash
cd indexer && bash scripts/check-openapi.sh
```
