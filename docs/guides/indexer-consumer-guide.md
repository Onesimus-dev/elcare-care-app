# Indexer API Consumer Guide

How to build reliable clients against the ElcareHub indexer REST + SSE API. This guide complements [indexer/README.md](../../indexer/README.md) and the [OpenAPI spec](../../indexer/openapi.yaml).

**Reference implementation:** [`frontend/elcarehub-app/src/lib/indexer.ts`](../../frontend/elcarehub-app/src/lib/indexer.ts)

**Related:** [sse-protocol.md](../sse-protocol.md) · [payment-tokens.md](./payment-tokens.md) · [reorganization.md](../runbooks/reorganization.md)

---

## 1. Authentication & Security Matrix

> Issue #1251 · Audited against `indexer/src/api/auth-middleware.ts`, `indexer/src/index.ts`, `indexer/src/cors.ts`, `indexer/src/api/routes.ts`, `indexer/src/api/moderation-routes.ts`, `indexer/src/api/privacy-routes.ts`, `indexer/src/api/audit-routes.ts`, and `indexer/src/api/notification-routes.ts`. See also [`indexer/docs/endpoint-matrix.md`](../../indexer/docs/endpoint-matrix.md) and [`docs/guides/cors-validation.md`](../guides/cors-validation.md).

### 1.1 Route Policy Classes

| Policy | Middleware / Enforcement | Credential Mechanism |
|--------|--------------------------|----------------------|
| **Public** | `authMiddleware('public')` / no auth middleware | None required |
| **Actor-Authenticated** | `authMiddleware('authenticated')` (currently pass-through for public ledger views) or `requireWallet(req)` (`privacy-routes.ts`) | Optional `X-Wallet-Address` header or `?wallet=` query (mandatory 56-char Stellar SEP-23 `G...` address on privacy routes; `:address` path param on `/wallets/:address/*`) |
| **Operator** | `authMiddleware('operator')` | `X-Operator-Token` header (preferred) or `?operator_token=` query matching `OPERATOR_TOKEN` (fallback: `HEALTH_DETAILS_TOKEN`), plus optional `OPERATOR_ALLOWLIST` IP check (`403` if outside allowlist). `GET /health/details` additionally checks `X-Admin-Token` / `?token=` when `HEALTH_DETAILS_TOKEN` is set. **Fail-open warning:** if neither token env var is configured, operator routes allow access and log `auth.unconfigured`. |

Operator tokens are server-side secrets — never embed them in browser code and prefer `X-Operator-Token` over `?operator_token=` so credentials never appear in proxy/access logs. The frontend uses only public and actor-authenticated routes.

Example (server-side operator call):

```bash
curl -s -H "X-Operator-Token: $OPERATOR_TOKEN" \
  "$INDEXER_URL/reconciliation/status"
```

Unauthorized operator calls return `401` (`UNAUTHORIZED`) for missing/invalid tokens and `403` (`FORBIDDEN`) when `OPERATOR_ALLOWLIST` rejects the client IP, using the structured error envelope with `requestId`, `code`, and `class` fields (see §10). Note: `/health/details` is registered after `errorHandler` in `indexer/src/index.ts`, so its legacy `X-Admin-Token` check returns `401 {"error":"Unauthorized"}`.

### 1.2 API Route Authentication Matrix

Every route family — including all non-public (actor-authenticated and operator-only) endpoints — is classified below:

| Route Family | Auth Mechanism | Actor Binding | Rate Limit (per 60 s) | Cache Eligibility | Audit Requirement |
|---|---|---|---|---|---|
| **Health & Meta (Public)**<br>`GET /health`, `/readyz`, `/version`, `/metrics`, `/openapi.json`, `/docs`, `/cors-test` (non-prod only) | Public (none) | None | `/health`, `/readyz`: skipped.<br>`/metrics`: global (500) only.<br>Others: global (500) + medium (100) | Not Redis-cached; no `etagMiddleware` (mounted outside `routes.ts`) | Standard `requestLogger` only |
| **Marketplace Public Reads**<br>`GET /listings*`, `/auctions*`, `/offers`, `/collections*`, `/creators/:address/collections`, `/artists/:address/metrics`, `/tokens*`, `/stats*`, `/search`, `/activity/recent`, `/ipfs/:cid`, `/config/auction` | Public (none) | None (public ledger projections; optional `X-Wallet-Address` / `?wallet=` only used as rate-limit key) | Global (500) + medium (100) + route tier (`light` 200 [capped at 100], `medium` 100, `heavy` 20 on `/listings/:id/history`) + `abuseDetection` on `tx-lookup` | Public cache eligible; Redis `cacheMiddleware` TTLs 5–300 s on selected routes (see §5) + `etagMiddleware` | Standard `requestLogger` only |
| **Public Realtime Streams & Summary**<br>`GET /events`, `GET /notifications/stream`, `GET /notifications/summary` | Public (none) | `/events`: none (filters by `?types=`, `?listingId=`, `Last-Event-ID`).<br>`/notifications/stream`: optional `?wallet=` filter.<br>`/notifications/summary`: required `?wallet=` (`G...` validated) | Global (500) + medium (100) + `sseConcurrencyGuard` (5 concurrent/key → `503`) on streams; `abuseDetection('sse')` on `/events`; `light` (eff. 100) on summary | Streams: never cached (`/events`: `etagMiddleware` sets `no-store`, handler overwrites `Cache-Control: no-cache`; `/notifications/stream`: `no-cache`; neither invokes `res.json()` on 200 so no ETag). Summary: no Redis cache | Standard `requestLogger` only |
| **Wallet-Scoped Reads (Actor-Authenticated)**<br>`GET /wallets/:address/activity`, `/royalty-stats`, `/royalty-breakdown`, `/notifications` | Classified `authenticated` in `ROUTE_POLICY_MATRIX` (pass-through; public on-chain wallet data, no PII) | Path `:address` validated as 56-char Stellar `G...` key (`isValidStellarAddress`). Optional `X-Wallet-Address` / `?wallet=` for rate-limit key | `heavy` (`strictRateLimiter`, 20) on `activity`, `royalty-stats` (+ `abuseDetection('wallet-activity')`), `notifications`; `light` (eff. 100) on `royalty-breakdown` | `royalty-breakdown`: Redis 60 s. Others: not Redis-cached. All `/wallets/*` receive `Cache-Control: no-cache` via `etagMiddleware` | Standard `requestLogger` only |
| **Moderation — Public**<br>`POST /moderation/reports`, `GET /moderation/cases/:cid` | Public (none) | Optional `reporterAddress` in `POST` body (deduped by `(cid, reporterAddress)`, never echoed in public responses) | `POST`: `heavy` (20).<br>`GET`: `light` (eff. 100) | `POST`: not cacheable.<br>`GET`: not Redis-cached; public-safe projection only (`toPublicCase`) | `POST` writes `ModerationReport` + auto-transition `ModerationDecision` |
| **Moderation — Actor Appeals**<br>`POST /moderation/cases/:cid/appeals` | `authMiddleware('authenticated')` (pass-through; no signature challenge) | `appellantAddress` in validated Zod body (`1–64` chars), stored on `ModerationAppeal` | `light` (eff. 100) | Not cacheable (`POST` mutation) | Writes `ModerationAppeal` row + `requestLogger` |
| **Moderation — Operator Triage & Decisions**<br>`GET /moderation/cases`, `GET /moderation/cases/:cid/full`, `POST /moderation/cases/:cid/decision`, `POST /moderation/appeals/:id/decision` | `authMiddleware('operator')` (`X-Operator-Token` / `?operator_token=` + optional `OPERATOR_ALLOWLIST`) | Operator credential + client IP; mutations also bind caller-supplied `actor` / `decidedBy` into DB audit rows | `operational` (10) | Not Redis-cached. **Warning:** `etagMiddleware` runs on `routes.ts` and sets default `public, max-age=30` on `GET` 2xx JSON unless overridden — proxies/CDNs **must not** cache `/moderation/cases*` | Mandatory: `auth.decision` log + `OperationalAudit` DB row via `authMiddleware('operator')`, plus `ModerationDecision` / `ModerationAppeal` records |
| **Privacy — Actor Data Export & Deletion** *(implemented in `privacy-routes.ts`, currently unmounted / not live)*<br>`POST /privacy/requests`, `GET /privacy/requests`, `GET /privacy/requests/:id` | `requireWallet(req)` — mandatory `X-Wallet-Address` header or `?wallet=` query validated as 56-char Stellar `G...` address (`401` missing, `400` invalid) | Strict wallet self-scoping: list filters `where: { walletAddress }`; detail enforces `record.walletAddress === walletAddress` (`403` mismatch) | `POST`: `heavy` (20).<br>`GET`: `light` (eff. 100) | Not Redis-cached; contains wallet-scoped export payloads — must not be cached in shared proxies | Persisted in `PrivacyRequest` (`verifiedAt`, `completedAt`, `auditNote`); deletions clear `exportPayload` while retaining auditable metadata |
| **Audit Log — Operator**<br>`GET /admin/audit` (JSON & `?export=csv`), `GET /admin/audit/:requestId`, `GET /admin/audit/stats` *(currently shadowed by `:requestId`)* | `authMiddleware('operator')` | Operator credential + client IP (`getClientIp`) | Global (500) + medium (100) (no per-route `operationalRateLimiter`) | Not Redis-cached; mounted on `app` outside `routes.ts` (no `etagMiddleware`) | Mandatory: `auth.decision` log + `OperationalAudit` DB row on every allow/deny |
| **Operator Diagnostics & Sync Reads**<br>`GET /health/details`, `/reconciliation/status`, `/backfill/status`, `/keeper/status`, `/sync/gaps*`, `/sync/jobs*`, `/admin/contracts`, `/admin/abuse/block*`, `/admin/deployment-fees`, `/admin/dead-letters*`, `/admin/snapshots*`, `/admin/query-cost`, `/admin/token-metadata`, `/admin/orphaned-offers`, `/admin/pending-offers`, `/admin/verify-events`, `/admin/rpc-pool-status` | `authMiddleware('operator')` (`GET /health/details` also enforces `X-Admin-Token` / `?token=` when `HEALTH_DETAILS_TOKEN` is set) | Operator credential + client IP | `operational` (10), except `/health/details` which uses global (500) + medium (100) | Not Redis-cached. `/health/details` has no `etagMiddleware`; routes on `routes.ts` inherit `etagMiddleware` default headers — never cache operator responses in shared proxies | Mandatory: `auth.decision` log + `OperationalAudit` DB row on every allow/deny |
| **Operator State Mutations**<br>`POST/DELETE /admin/contracts*`, `POST/DELETE /admin/abuse/block*`, `POST /admin/dead-letters/:id/{remediate,replay}`, `POST /admin/dead-letters/replay/batch`, `POST /admin/snapshots/:id/verify`, `POST /admin/token-metadata/:address/invalidate` *(plus matrix-reserved `/admin/poller/{resume,halt,revert}`, `/admin/gap-repair/trigger`)* | `authMiddleware('operator')` | Non-secret `operatorActorLabel(req)`: `operator:tok-<sha256(token)[0:12]>` (irreversible hash prefix) or `operator:ip-<ip>` | `operational` (10) | Never cached (`POST`/`DELETE` mutations) | Mandatory: `auth.decision` log + `OperationalAudit` DB row + domain audit rows (`DeadLetterReplayAttempt`, snapshot verification fields, blocklist reason/TTL) |

### 1.3 CORS & Cache Middleware Consistency

The CORS middleware in `indexer/src/cors.ts` (`buildCorsOptions`, mounted globally in `indexer/src/index.ts`) interacts directly with authentication, rate-limit headers, and conditional GETs:

- **Origin matching:** Exact string match against comma-separated `CORS_ORIGIN` (no wildcards or subdomain matching). When `CORS_ORIGIN` is empty, development mode reflects any `Origin` — **never** deploy staging or production with empty `CORS_ORIGIN`. Requests without an `Origin` header (server-to-server, `curl`) are always allowed.
- **Credentials & preflight:** `Access-Control-Allow-Credentials: true`, `Access-Control-Max-Age: 86400`, preflight returns `204`.
- **Allowed request headers (`allowedHeaders`):** Only `Content-Type`, `Authorization`, `X-API-Key`, and `Last-Event-ID`.
  - `X-Operator-Token` and `X-Admin-Token` are **intentionally excluded**, preventing browser cross-origin preflight acceptance for operator endpoints (operator calls must be server-to-server).
  - `X-Wallet-Address` and `If-None-Match` are also **not** in `allowedHeaders`; cross-origin browser `fetch()` calls sending them will fail CORS preflight unless added to `cors.ts` (use `?wallet=` query param or same-origin Next.js API proxy routes for cross-origin browser calls).
- **Exposed response headers (`exposedHeaders`):** Only `X-Request-Id`. Non-CORS-safelisted response headers (`ETag`, `Retry-After`, `RateLimit-*`, `X-API-Version`, `X-Total-Count`, `X-Next-Cursor`) are readable by same-origin and server-to-server clients, but **hidden from cross-origin browser JavaScript** until explicitly added to `exposedHeaders` in `cors.ts`.
- **Shared-cache isolation:** Never place a shared CDN/reverse-proxy cache in front of `/admin/*`, `/moderation/cases*`, `/sync/*`, `/reconciliation/*`, `/backfill/*`, `/keeper/*`, `/health/details`, or `/privacy/*` routes; configure ingress/CDN rules to bypass caching on all operator and private route prefixes.

---

## 2. Version negotiation

Every response includes:

```
X-API-Version: 1.0.0
```

Compare against your client's supported range at startup. The OpenAPI `info.version` and `versions.toml` → `components.indexer.api_version` must match (CI: `scripts/validate-compatibility.sh`).

**Client rule:** Log version mismatches; degrade gracefully — do not assume undocumented fields exist on older servers.

---

## 3. Pagination & cursors

> Issue #1253 · Full specification, route matrix, cache-key rules, and empty/final page examples live in [`docs/guides/cursor-pagination.md`](./cursor-pagination.md).

Forward cursor pagination uses opaque, HMAC-SHA-256 signed base64url tokens returned in the `X-Next-Cursor` response header (`""` signals the final or empty page) alongside `X-Total-Count`:

```bash
curl -i "$INDEXER_URL/auctions?limit=20&cursor_direction=desc"
# Pass the opaque X-Next-Cursor value verbatim on the next request:
curl -i "$INDEXER_URL/auctions?limit=20&cursor_direction=desc&cursor=<X-Next-Cursor>"
```

- **Opaque contract:** Cursors are **not** user-editable identifiers and are bound to a single endpoint tag (`lst`, `auc`, `off`, `col`, `crc`, `wac`); tampering or reusing a cursor on another endpoint returns `400 BAD_REQUEST`.
- **Supported forward-cursor routes:** `GET /listings`, `GET /auctions`, `GET /offers`, `GET /collections`, `GET /creators/:address/collections`, and `GET /wallets/:address/activity`. (Offset-only routes: `/collections/:address/tokens`, `/wallets/:address/royalty-breakdown`, `/sync/gaps`, `/search`; price-sorted `/listings` also requires `offset`.)
- **Bounds & exclusivity:** `limit` is `0–100` (default `20`, or `0–200` default `50` on wallet activity), `offset` is `0–10000` and is ignored when `cursor` (or legacy `cursor_ledger`) is present. Strip `offset` when sending `cursor` to keep Redis cache keys (`cache:${originalUrl}`) clean.
- For large backfills prefer incremental polling by `lastIndexedLedger` from `/health` rather than deep pagination.

---

## 4. Rate Limits, Headers & Retry-After

> Issue #1256 · Audited against `indexer/src/api/rate-limit-middleware.ts`, `indexer/src/api/abuse-detection.ts`, `indexer/src/index.ts`, `frontend/elcarehub-app/src/lib/indexer.ts`, `frontend/elcarehub-app/src/lib/pageState.ts`, `frontend/elcarehub-app/src/hooks/useTxLifecycle.ts`, and `frontend/elcarehub-app/src/lib/indexer-consumer-example.ts`. See also [`indexer/docs/error-response-examples.md`](../../indexer/docs/error-response-examples.md).

### 4.1 Limits by Route Family

Rate limits are keyed per caller in precedence order: `wallet:<X-Wallet-Address>` → `wallet:<?wallet=>` → normalized `ip:<clientIp>` (`ipKeyGenerator`). Every non-exempt request passes through **two app-wide limiters** in `indexer/src/index.ts` (`globalRateLimiter` at 500/60 s and `rateLimiter` = medium at 100/60 s) before any route-specific limiter.

| Tier / Layer | Default Limit | Window | Env Override | Applied Route Families |
|---|---|---|---|---|
| **Global baseline** (`globalRateLimiter`) | 500 req | 60 s | `RATE_LIMIT_GLOBAL` | All routes except `/health` and `/readyz` (includes `/metrics`) |
| **App-wide fallback** (`rateLimiter` = `medium`) | 100 req | 60 s | `RATE_LIMIT_MEDIUM` | All routes mounted after `/metrics` (effectively caps `light` routes at **100/min** per key; sole per-route limit on `/activity/recent`, `/collections/:address/vouchers`, `/config/auction`, `/admin/audit*`, `/health/details`, `/version`, `/openapi.json`, `/docs`) |
| **Light** (`lightRateLimiter`) | 200 req *(eff. 100)* | 60 s | `RATE_LIMIT_LIGHT` | `/listings`, `/listings/:id`, `/listings/:id/price-history`, `/auctions`, `/auctions/:id`, `/auctions/:id/blocked-bidders`, `/offers`, `/collections`, `/collections/:address`, `/collections/:address/{tokens,fee,royalty-defaults,succession}`, `/creators/:address/collections`, `/artists/:address/metrics`, `/tokens*`, `/stats*`, `/wallets/:address/royalty-breakdown`, `/notifications/summary`, `GET /moderation/cases/:cid`, `POST /moderation/cases/:cid/appeals` |
| **Medium** (`mediumRateLimiter`) | 100 req | 60 s | `RATE_LIMIT_MEDIUM` | `/search`, `/ipfs/:cid` |
| **Heavy / Strict** (`heavyRateLimiter` / `strictRateLimiter`) | 20 req | 60 s | `RATE_LIMIT_HEAVY` | `/listings/:id/history`, `/wallets/:address/activity`, `/wallets/:address/royalty-stats`, `/wallets/:address/notifications`, `POST /moderation/reports`, `POST /privacy/requests` *(unmounted)* |
| **Operational** (`operationalRateLimiter`) | 10 req | 60 s | `RATE_LIMIT_OPERATIONAL` | All `/admin/*` on `routes.ts`, `/reconciliation/status`, `/backfill/status`, `/keeper/status`, `/sync/gaps*`, `/sync/jobs*`, operator `/moderation/*` routes *(not applied to `/admin/audit*` or `/health/details`)* |
| **Abuse Detection — `search`** (`abuseDetection`) | 60 req | 60 s | `ABUSE_QUOTA_SEARCH` | Configured in `FAMILY_BUDGETS` (fail-open if Redis is down); **not currently mounted** on `GET /search` in `routes.ts` |
| **Abuse Detection — `sse`** (`abuseDetection`) | 30 req | 60 s | `ABUSE_QUOTA_SSE` | `GET /events` (Redis rolling quota + blocklist) |
| **Abuse Detection — `wallet-activity`** (`abuseDetection`) | 40 req | 60 s | `ABUSE_QUOTA_WALLET_ACTIVITY` | `GET /wallets/:address/royalty-stats` |
| **Abuse Detection — `tx-lookup`** (`abuseDetection`) | 40 req | 60 s | `ABUSE_QUOTA_TX_LOOKUP` | `GET /listings/:id/history`, `GET /tokens/:address/history` |
| **SSE Concurrency Guard** (`sseConcurrencyGuard`) | 5 open streams | Concurrent | `SSE_CONCURRENT_PER_KEY` | `GET /events`, `GET /notifications/stream` (returns **503**, not 429) |

### 4.2 Standard Rate-Limit Headers (`draft-6` + RFC 6585)

The token-bucket limiters use `express-rate-limit` with `standardHeaders: 'draft-6'` and `legacyHeaders: false` (no `X-RateLimit-*` headers).

| Header | Format | Meaning |
|---|---|---|
| `RateLimit-Policy` | `<limit>;w=60` | Quota policy and window duration in seconds (IETF draft-6) |
| `RateLimit-Limit` | Integer (e.g. `100`) | Maximum requests permitted in the current 60 s window |
| `RateLimit-Remaining` | Integer (e.g. `42`) | Requests remaining in the current window (`0` when exhausted) |
| `RateLimit-Reset` | **Delta-seconds** integer (e.g. `47`, **not** Unix epoch) | Seconds remaining until the current window resets (per IETF draft-6) |
| `Retry-After` | **Delta-seconds** integer (e.g. `60` or `42`) | Set explicitly on every `429` (RFC 6585) and SSE `503` response; authoritative wait delay before retrying |

### 4.3 Concrete 429 Response Examples

The indexer emits **two** `429` body shapes depending on which middleware rejected the request. Clients MUST branch on HTTP status `429` and the `Retry-After` header rather than assuming a single JSON body shape.

**Example A — Token-bucket rate limiter (`rate-limit-middleware.ts`, e.g. `GET /listings/42/history`):**

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 60
RateLimit-Policy: 20;w=60
RateLimit-Limit: 20
RateLimit-Remaining: 0
RateLimit-Reset: 60
X-Request-Id: req_0192837465
Content-Type: application/json

{
  "error": "Heavy endpoint rate limit exceeded, please retry later.",
  "retryAfter": "1 minute",
  "limit": 20,
  "windowMs": 60000
}
```

**Example B — Abuse-detection quota or temporary blocklist (`abuse-detection.ts`, e.g. `GET /listings/42/history` or blocklisted key):**

```http
HTTP/1.1 429 Too Many Requests
Retry-After: 42
Content-Type: application/json

{
  "error": {
    "code": "RATE_LIMIT_EXCEEDED",
    "message": "Too many tx-lookup requests from this client. Please slow down and retry after the window resets.",
    "class": "CLIENT_ERROR",
    "details": {
      "retryAfterSeconds": 42
    }
  }
}
```

### 4.4 Retry Timing & Frontend Handling

**Do NOT retry immediately on `429`.** Retrying immediately resets or extends abuse windows and wastes budget. Clients MUST wait **at least** the delay returned in `Retry-After` (in seconds) plus small randomized jitter (e.g. `+ 0–2 s`) before issuing the next request.

1. **Wait for `Retry-After`:** Parse `Retry-After` as delta-seconds (`parseInt(header, 10)`); if absent (e.g. cross-origin browser where `Retry-After` is not in `CORS` `exposedHeaders`), fall back to `error.details.retryAfterSeconds` if present, or wait the full 60 s window with exponential backoff (`500 ms → 1 s → 2 s`, capped at `30 s` for transient 5xx only).
2. **Idempotent reads only:** Auto-retry only idempotent `GET`/`HEAD` requests. Never auto-retry non-idempotent `POST`/`DELETE` mutations without an explicit `idempotencyKey`.
3. **Current frontend behavior:**
   - `frontend/elcarehub-app/src/lib/indexer.ts` (`isTransientAxiosError`) only auto-retries network timeouts and `5xx` responses — it **intentionally does not** auto-retry `429`, avoiding tight retry storms against the indexer.
   - `frontend/elcarehub-app/src/lib/pageState.ts` (`categorizePageError`) maps HTTP `429` to `{ category: 'unavailable', retryable: true, message: 'Too many requests right now. Please wait a moment and try again.' }` so the UI prompts the user to retry after waiting.
   - `frontend/elcarehub-app/src/hooks/useTxLifecycle.ts` detects `429` on Stellar/Soroban RPC calls and surfaces user-facing retry-after-delay guidance.
   - `frontend/elcarehub-app/src/lib/indexer-consumer-example.ts` (`retryGet`) demonstrates server/script client backoff honoring `Retry-After` in seconds.

### 4.5 SSE & Polling Exceptions

- **Health & readiness probes:** `GET /health` and `GET /readyz` are explicitly skipped by `globalRateLimiter` and all `baseOptions()` limiters so Kubernetes liveness/readiness probes and frontend health polling (`lib/indexerStatus.ts`) are never throttled.
- **Metrics scrape:** `GET /metrics` is registered before the app-wide medium `rateLimiter` (bypassing the 100/min fallback) but still passes through `globalRateLimiter` (500/min).
- **SSE streams (`GET /events`, `GET /notifications/stream`):**
  - Long-lived streams are governed by `sseConcurrencyGuard` (default `5` simultaneous connections per wallet/IP key). Exceeding the concurrency cap returns **`HTTP 503 Service Unavailable`** (not `429`) with `Retry-After: 30` and `error.code: "RATE_LIMIT_EXCEEDED"`.
  - `GET /events` additionally applies `abuseDetection('sse')` (30 connection attempts/60 s → `429` with `Retry-After: <ttlSeconds>`).
  - `GET /notifications/stream` enforces a global hub capacity limit (`MAX_NOTIFICATION_STREAM_CONNECTIONS`, default `200` → `503`).
  - Clients opening SSE streams should **not** reconnect in a tight loop on `503` or `429` — wait at least `Retry-After` seconds (`30 s` default) or fall back to polling `GET /notifications/summary` / REST endpoints with conditional GETs.

### 4.6 Operator Override Mechanisms

Operators can tune limits or intervene during incidents without code changes:

- **Environment variables (require process restart):**
  - Token-bucket tiers: `RATE_LIMIT_GLOBAL` (500), `RATE_LIMIT_LIGHT` (200), `RATE_LIMIT_MEDIUM` (100), `RATE_LIMIT_HEAVY` (20), `RATE_LIMIT_OPERATIONAL` (10).
  - SSE caps: `SSE_CONCURRENT_PER_KEY` (5), `MAX_SSE_CONNECTIONS` (500), `MAX_NOTIFICATION_STREAM_CONNECTIONS` (200).
  - Abuse detection: `ABUSE_DETECTION_ENABLED` (`true` / `false` kill-switch), `ABUSE_QUOTA_SEARCH` (60), `ABUSE_QUOTA_SSE` (30), `ABUSE_QUOTA_WALLET_ACTIVITY` (40), `ABUSE_QUOTA_TX_LOOKUP` (40), `ABUSE_BLOCK_DURATION_SECONDS` (900).
- **Runtime blocklist endpoints (immediate, Redis-backed, require `X-Operator-Token`):**
  - `POST /admin/abuse/block` — temporarily block a `wallet:<G...>` or `ip:<sha256[0:16]>` key for a custom TTL and reason (returns `429` with remaining block TTL as `Retry-After`).
  - `DELETE /admin/abuse/block/:key` — immediately unblock a falsely flagged client key.
  - `GET /admin/abuse/blocklist` and `GET /admin/abuse/block/:key` — inspect active blocks and remaining TTLs.

See `indexer/src/api/rate-limit-middleware.ts`, `indexer/src/api/abuse-detection.ts`, and tests in [`indexer/tests/rate-limit-middleware.test.ts`](../../indexer/tests/rate-limit-middleware.test.ts), [`indexer/src/__tests__/rate-limit.test.ts`](../../indexer/src/__tests__/rate-limit.test.ts), [`indexer/src/__tests__/abuse-detection.test.ts`](../../indexer/src/__tests__/abuse-detection.test.ts), and [`indexer/src/__tests__/e2e-rate-limit-sse-exhaustion.test.ts`](../../indexer/src/__tests__/e2e-rate-limit-sse-exhaustion.test.ts).

---

## 5. Conditional GET & ETag Behavior

> Issue #1254 · Audited against `indexer/src/api/etag-middleware.ts`, `indexer/src/api/cache-middleware.ts`, `indexer/src/cache-warmer.ts`, `indexer/src/cache-invalidation.ts`, `indexer/src/reorg.ts`, and `indexer/src/api/routes.ts`. See also [`docs/runbooks/cache-ttl-reference.md`](../runbooks/cache-ttl-reference.md).

### 5.1 ETag Computation & Confirmation Versioning

`etagMiddleware` is mounted router-wide on `indexer/src/api/routes.ts` (before all marketplace, notification, moderation, and operator routes on that router). For every `2xx` JSON response on a non-streaming route, it computes a **strong ETag** (RFC 9110 §8.8.3) using the first 32 hex characters of SHA-256:

```text
ETag = "<sha256(`${confirmedVersion}:${req.originalUrl}:${JSON.stringify(body)}`).slice(0, 32)>"
```

Three inputs guarantee representation accuracy:
1. **`confirmedVersion` counter:** An in-process integer bumped via `bumpConfirmedVersion()` in `indexer/src/reorg.ts` whenever provisional events are promoted to confirmed or a chain reorg rolls back ledgers. Even if raw payload bytes happen to match, clients automatically receive a fresh `200 OK` after reorg or confirmation transitions.
2. **`req.originalUrl` (path + query string):** Two requests with different pagination or filter parameters produce distinct ETags.
3. **Serialized JSON body:** Any data mutation changes the digest immediately.

### 5.2 `304 Not Modified` vs `200 OK` Semantics

Conditional GET evaluation operates across **two layers** depending on whether the route uses Redis `cacheMiddleware`:

1. **Fast path — Redis cache HIT (`cacheMiddleware` in `cache-middleware.ts`):** When Redis has a cached JSON string for `cache:<originalUrl>` and the client sends `If-None-Match`, `cacheMiddleware` computes `computeETag(cachedData, fullUrl)` immediately.
   - **Exact match → `304 Not Modified`:** Sets `ETag`, strips `Content-Type` and `Content-Length`, and ends the response **without executing the route handler or querying PostgreSQL**.
   - **Mismatch or absent → `200 OK`:** Returns the cached JSON through `res.json()`, which passes through `etagMiddleware` to attach the current `ETag` and `Cache-Control` headers.
2. **Standard path — Cache MISS or uncached route (`etagMiddleware` in `etag-middleware.ts`):** The route handler executes, builds the JSON response, and `etagMiddleware` intercepts `res.json()` for `2xx` status codes.
   - **Exact match (`req.get('If-None-Match') === etag`) → `304 Not Modified`:** Sets `ETag` and `Cache-Control`, removes `Content-Type` and `Content-Length`, and sends an empty body (saves network bandwidth; DB query already ran).
   - **Mismatch, absent, or non-2xx → `200 OK` (or error status):** Sends the full JSON response body along with the new `ETag` and `Cache-Control` headers (non-2xx error responses never receive an `ETag`).

| Client Request Condition | Server Response | Response Body | DB Executed? | Client Action |
|---|---|---|---|---|
| First request (no `If-None-Match`) | `200 OK` + `ETag` + `Cache-Control` | Full JSON | Only on Redis miss | Store payload + `ETag` keyed by full URL |
| Matching `If-None-Match` on Redis-cached route (cache hit) | `304 Not Modified` + `ETag` | Empty (no `Content-Type`/`Content-Length`) | **No** (short-circuited) | Reuse locally cached payload |
| Matching `If-None-Match` on uncached route or Redis miss | `304 Not Modified` + `ETag` + `Cache-Control` | Empty | Yes | Reuse locally cached payload |
| Stale/mismatched `If-None-Match` (data changed, query changed, or `bumpConfirmedVersion()` fired after reorg/confirmation) | `200 OK` + new `ETag` + `Cache-Control` | Updated JSON | On Redis miss / invalidated key | Replace cached payload and `ETag` |
| Streaming SSE route (`/events`, `/notifications/stream`) | `200 OK` (`text/event-stream`), **no `ETag`** | Event stream | N/A | Resume via `Last-Event-ID`, never `If-None-Match` |

```bash
# First fetch — capture strong ETag
ETAG=$(curl -sI "$INDEXER_URL/listings/42" | grep -i '^etag:' | awk '{print $2}' | tr -d '\r')

# Conditional fetch — returns 304 when unchanged, 200 with new body + ETag when changed
curl -s -o /dev/null -w "%{http_code}\n" \
  -H "If-None-Match: $ETAG" \
  "$INDEXER_URL/listings/42"
```

### 5.3 Route Eligibility Table (Public Stable, Public Dynamic, Private & Operator)

| Route / Family | Data Classification | ETag Support | Redis Cache TTL | `Cache-Control` & Revalidation Behavior | Invalidation Triggers |
|---|---|---|---|---|---|
| `GET /ipfs/:cid` | Public stable (content-addressed immutable) | Yes (`etagMiddleware` + `cacheMiddleware` 304 fast-path) | 300 s | `public, max-age=30, must-revalidate` (HTTP caches may serve fresh up to 30 s, then revalidate via `If-None-Match`) | TTL expiry (CID is immutable) |
| `GET /listings/:id`, `/listings/:id/price-history`, `/collections`, `/collections/:address`, `/collections/:address/royalty-defaults`, `/artists/:address/metrics`, `/tokens/:collection/:tokenId`, `/config/auction` | Public stable (confirmed reads) | Yes (304 fast-path on Redis hit) | 60 s (`TTL.LISTING_DETAIL`, `TTL.COLLECTIONS`, or literal `60`) | `public, max-age=30, must-revalidate` | Event-driven invalidation (`invalidateListingRelated`, `invalidateCollection`, `invalidateConfig`) + `bumpConfirmedVersion()` on reorg/promotion |
| `GET /listings`, `GET /auctions` | Public dynamic (frequently updated catalogues) | Yes (304 fast-path on Redis hit) | 10 s (`TTL.LISTINGS_LIST`, `TTL.AUCTIONS_LIST`) | `public, max-age=30, must-revalidate` *(Note: Redis TTL is 10 s while HTTP `max-age=30`; clients needing sub-30 s freshness should invalidate on SSE events or send `Cache-Control: no-cache`)* | `invalidateListingRelated` / `invalidateAuctionRelated` + `bumpConfirmedVersion()` |
| `GET /auctions/:id` | Public dynamic (live bidding) | Yes (304 fast-path on Redis hit) | 5 s (`TTL.AUCTION_DETAIL`) | `public, max-age=30, must-revalidate` *(invalidate local ETag immediately on SSE `BID_PLACED` / `AUCTION_EXTENDED` / `AUCTION_RESOLVED`)* | `invalidateAuctionRelated` + `bumpConfirmedVersion()` |
| `GET /activity/recent` | Public dynamic / provisional | Yes (304 fast-path on Redis hit + `getCached` 30 s) | 30 s (`TTL.ACTIVITY_RECENT`) | **`no-cache`** (provisional prefix `/activity` — client may store ETag but **must revalidate** on every request per RFC 9111) | `invalidateAllActivity()` on reorg/promotion + `bumpConfirmedVersion()` |
| `GET /offers`, `/search`, `/stats*`, `/tokens`, `/tokens/:address/history`, `/listings/:id/history`, `/auctions/:id/blocked-bidders`, `/collections/:address/{tokens,fee,succession,vouchers}`, `/creators/:address/collections`, `GET /moderation/cases/:cid`, `/notifications/summary` | Public dynamic (uncached in Redis middleware; `/collections/:address/fee` uses `getCached` 30 s) | Yes (`etagMiddleware` post-handler 304) | None (DB read; `fee` 30 s in `getCached`) | `public, max-age=30, must-revalidate` | Direct DB read; `bumpConfirmedVersion()` invalidates client ETags on reorg |
| `GET /wallets/:address/activity`, `/wallets/:address/royalty-stats`, `/wallets/:address/notifications` | Wallet-scoped / private-context reads (P1) | Yes (`etagMiddleware` post-handler 304) | None | **`no-cache`** (provisional prefix `/wallets/` — always revalidate before reuse; `/wallets/:address/activity` also sets `Vary: Accept-Encoding`) | Direct DB read + `bumpConfirmedVersion()` |
| `GET /wallets/:address/royalty-breakdown` | Wallet-scoped / private-context read (P1) | Yes (304 fast-path on Redis hit) | 60 s | **`no-cache`** (matches `/wallets/` prefix in `etagMiddleware` — forces revalidation on every request) | `invalidateWalletActivity` + TTL 60 s + `bumpConfirmedVersion()` |
| `GET /events`, `GET /notifications/stream` | Public / wallet-filtered SSE streams | **No** (`/events` skipped by `etagMiddleware`; `/notifications/stream` streams via `flushHeaders()`/`write()`, never calling `res.json()` on `200`) | None | `/events`: `etagMiddleware` sets `no-store`, then handler overwrites `Cache-Control: no-cache`. `/notifications/stream`: `no-cache`. Never cached; use `Last-Event-ID` | Real-time stream; emits `event: reorg` / `event: reset` |
| `GET /admin/*`, `/reconciliation/status`, `/backfill/status`, `/keeper/status`, `/sync/gaps*`, `/sync/jobs*`, `GET /moderation/cases`, `GET /moderation/cases/:cid/full` | Operator-only / internal & sensitive (P2/P3) | Mounted on `routes.ts`: `etagMiddleware` runs on 2xx JSON.<br>`/admin/audit*` & `/health/details`: **No** (outside `routes.ts`) | None | **Must not be stored in shared caches.** Because `etagMiddleware` defaults non-`/activity`/non-`/wallets/` paths to `public, max-age=30`, ingress/CDN rules MUST bypass caching on all operator paths | Direct DB/runtime read (never Redis-cached) |
| `GET /privacy/requests*` *(unmounted / not live)* | Private user data (P3) | Not mounted | None | **Must not be cached in shared proxies** (if mounted, require `Cache-Control: private, no-store`) | Direct DB read |
| `GET /health`, `/readyz`, `/version`, `/metrics`, `/openapi.json`, `/docs` | Public infra / metadata (mounted outside `routes.ts`) | **No** (no `etagMiddleware`; Express default weak ETag on static/JSON responses only) | None | No `etagMiddleware` header; probes should never be cached | Live probe / in-memory spec |

**Client rules:**
- Store `ETag` per full URL (path + query string) and send `If-None-Match` on polling loops to benefit from `304` responses.
- Because `If-None-Match` is not in `cors.ts` `allowedHeaders` and `ETag` is not in `exposedHeaders`, cross-origin browser clients should use same-origin proxy routes or rely on SSE invalidation; server-to-server and same-origin clients get full conditional GET support.
- After any SSE mutation event (`LISTING_UPDATED`, `BID_PLACED`, `ARTWORK_SOLD`, etc.) or `reorg` / `CRITICAL_REORG`, discard local ETags for affected resources and refetch.

**Integration & unit tests:**
- [`indexer/src/__tests__/conditional-get.test.ts`](../../indexer/src/__tests__/conditional-get.test.ts) — ETag generation, query-param sensitivity, `304` vs `200`, `bumpConfirmedVersion()` on reorg & provisional→confirmed promotion, `Cache-Control` policies (`no-cache` / `no-store` / `public, max-age=30, must-revalidate`), and `cacheMiddleware` Redis-hit `304` short-circuit.
- [`indexer/src/__tests__/compression-etag.test.ts`](../../indexer/src/__tests__/compression-etag.test.ts) — `compression` + `etagMiddleware` end-to-end `304` / `200` on `/listings`.
- [`indexer/src/__tests__/cache-middleware.test.ts`](../../indexer/src/__tests__/cache-middleware.test.ts) — Redis hit/miss, `originalUrl` keying, graceful Redis degradation.
- [`indexer/src/__tests__/cache-invalidation.test.ts`](../../indexer/src/__tests__/cache-invalidation.test.ts) — event-driven Redis key invalidation.
- [`indexer/src/__tests__/redis-ops-docs.test.ts`](../../indexer/src/__tests__/redis-ops-docs.test.ts) — static verification keeping cached routes and TTLs synchronized with code.
- [`indexer/tests/openapi-runtime-contract.test.ts`](../../indexer/tests/openapi-runtime-contract.test.ts) — runtime HTTP contract checks.

---

## 6. BigInt strings & decimal fields

JSON cannot safely represent i128 values. All large integers serialize as **decimal strings**:

```json
{
  "listingId": "42",
  "price": "100000000",
  "priceDecimal": "10.0000000",
  "endTime": "1710000000000"
}
```

**Rules:**

- Parse money IDs with `BigInt(value)` or decimal-string libraries — never `parseFloat` on base-unit fields.
- Display user-facing amounts from `*Decimal` siblings or compute with token decimals ([payment-tokens.md](./payment-tokens.md)).
- `price` in OpenAPI examples may show human form in some schemas; trust the live API's raw + `Decimal` pair from `/listings/:id`.

---

## 7. SSE connection & reconnection

Endpoint: `GET /events` (`text/event-stream`)

Wire format: [sse-protocol.md](../sse-protocol.md)

### Initial connect

```typescript
const es = new EventSource(`${INDEXER_URL}/events`);
es.onmessage = (e) => { /* parse e.data */ };
```

### Resume with cursor

Pass the last seen id on reconnect:

```typescript
// Browser EventSource replays Last-Event-ID automatically when set on prior connection
const es = new EventSource(`${INDEXER_URL}/events`, {
  /* Note: standard EventSource sets Last-Event-ID from last message */
});
```

Or explicitly (fetch-based clients):

```bash
curl -N -H "Last-Event-ID: 1042" "$INDEXER_URL/events"
```

### Reset events

When the ring buffer (default 200 events) cannot replay your cursor:

```
event: reset
data: {"reason":"cursor_too_old","since":"42"}
```

**Client action:** Treat as hard reset — refetch all subscribed state from REST. Do not attempt to merge partial SSE history.

Reference: `subscribeToMarketplaceEvents()` in `lib/indexer.ts` — exponential backoff reconnect, `Last-Event-ID` tracking, reset handling.

### Heartbeats

Comment frames `: heartbeat` every 30 s — ignore for UI, use as keep-alive.

---

## 8. Reorg & CRITICAL_REORG flows

When the poller detects a ledger hash mismatch, it rolls back affected rows and may emit:

```
event: CRITICAL_REORG
data: {"depth":N,"safeLedger":L}
```

**Client action:**

1. Refetch all visible listings/auctions/offers from REST.
2. Clear provisional/optimistic UI state ([useReconciliation.ts](../../frontend/elcarehub-app/src/hooks/useReconciliation.ts)).
3. Show non-blocking reorg notice ([ReorgNotifier.tsx](../../frontend/elcarehub-app/src/components/ReorgNotifier.tsx)).

Deep reorgs: see [reorganization.md](../runbooks/reorganization.md).

---

## 9. Provisional events & confirmation semantics

The indexer reflects **confirmed** ledger state only. There is no mempool stream.

**Frontend provisional pattern** (Issue #302): After a wallet submits a tx, UI enters provisional state until SSE/REST shows the matching event.

| Phase | Source | Consumer behavior |
|-------|--------|-------------------|
| Submitted | Wallet | Show pending spinner; do not treat as confirmed |
| Indexed | SSE `LISTING_CREATED`, etc. | Merge into canonical state |
| Reorged | `CRITICAL_REORG` / rollback | Revert provisional; refetch |

SSE events are ordered and deduplicated server-side (`indexer/src/__tests__/issue-443-api-sse-auth.test.ts`).

**Freshness metadata:** The frontend attaches `FreshnessMetadata` (`lastIndexedLedger`, `fetchedAt`, `indexerUpdatedAt`) and uses `isDataStale()` before sensitive actions (purchase, bid).

---

## 10. Error handling

Error JSON shape:

```json
{
  "error": {
    "code": "NOT_FOUND",
    "message": "Listing not found",
    "class": "client",
    "requestId": "req_abc123"
  }
}
```

Log `requestId` with user reports. Classify:

- `class: client` — do not retry without fixing input
- `class: server` — retry with backoff
- `429` — honor Retry-After

---

## 11. Failure scenarios (quick reference)

| Scenario | HTTP / SSE signal | Client response |
|----------|-------------------|-----------------|
| Stale listing price | `isDataStale()` true | Refetch `/listings/:id` before checkout |
| Indexer down | Connection error | Show stale banner; block settlement |
| Rate limited | 429 + Retry-After | Backoff and retry GETs only |
| SSE cursor too old | `event: reset` | Full REST resync |
| Chain reorg | `CRITICAL_REORG` | Refetch + clear provisional state |
| Unsupported payment token | Listing has token not in `/tokens` | Disable purchase; show unsupported message |

---

## 12. Examples (no real credentials)

```bash
export INDEXER_URL=http://localhost:4000

# Health + version
curl -s "$INDEXER_URL/health" | jq '{status, lastIndexedLedger}'
curl -sI "$INDEXER_URL/listings" | grep -i x-api-version

# Paginated listings with decimal amounts
curl -s "$INDEXER_URL/listings?limit=5" | jq '.[0] | {listingId, price, priceDecimal, token}'

# Conditional GET
ETAG=$(curl -sI "$INDEXER_URL/listings/1" | grep -i etag | awk '{print $2}' | tr -d '\r')
curl -s -H "If-None-Match: $ETAG" -w "\nHTTP %{http_code}\n" "$INDEXER_URL/listings/1"

# SSE (5 s sample)
curl -N -m 5 -H "Accept: text/event-stream" "$INDEXER_URL/events"
```

Integration test fixtures: `indexer/tests/openapi-runtime-contract.test.ts`, `indexer/src/__tests__/api.test.ts`.

---

## 13. CI & compatibility

Before releasing a client:

```bash
bash scripts/validate-compatibility.sh
bash scripts/check-openapi.sh
npm run test:indexer
```

Ensure your client version appears in `COMPATIBILITY.md` valid combinations.
