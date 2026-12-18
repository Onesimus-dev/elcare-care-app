# ELCARE-HUB Rolling Deployment Guide

This guide documents the tested rolling deployment sequence for the indexer service, ensuring:
- Public reads remain available during deployment
- No duplicate polling occurs
- SSE clients reconnect gracefully
- Database and cursor state remain compatible

## Prerequisites

- Kubernetes cluster with Helm 3+ or Docker Compose stack
- PostgreSQL with point-in-time recovery enabled
- Prometheus/Grafana for deployment monitoring
- Access to deployment credentials (not included here)

## Architecture Overview

```
┌─────────────┐     ┌─────────────┐     ┌─────────────┐
│  Indexer 1  │     │  Indexer 2  │     │  Indexer N  │
│  (Leader)   │────▶│  (Worker)   │────▶│  (Worker)   │
└─────────────┘     └─────────────┘     └─────────────┘
      │                   │                   │
      ▼                   ▼                   ▼
┌──────────────────────────────────────────────────┐
│              PostgreSQL (Shared DB)              │
│  - TrackedContract cursors (leader/worker state) │
│  - Lease table (coordination)                    │
│  - LedgerGap jobs (work distribution)            │
└──────────────────────────────────────────────────┘
```

## Compatibility Gate

Before you deploy, confirm the release follows the
[API & Event-Schema Versioning and Deprecation Policy](docs/api-versioning-policy.md):

- For a new event `schema_version`, **deploy the indexer (decoder) before the contract**.
- No REST/SSE contract is removed before its deprecation window ends.
- [`COMPATIBILITY.md`](COMPATIBILITY.md) has a row for the combination being deployed.
- `CORS_ORIGIN` is set (non-empty) for the target environment. See
  [CORS Configuration Validation](docs/guides/cors-validation.md).

## Rolling Deployment Sequence

### Phase 1: Pre-Deployment Checks

**Goal**: Verify system health before starting deployment

```bash
# Validate configuration (new - shared config module)
node scripts/validate-config.js

# Check indexer health
curl -s http://indexer:4000/health | jq .

# Verify no active migration is running
kubectl rollout status deployment/indexer -n elcarehub --timeout=10s
```

**Readiness gates**:
- All instances healthy (HTTP 200 on `/health`)
- No pending ledger gaps > 1 hour old
- Database connection pool utilization < 80%
- SSE connections < 80 per instance (for HPA target)

### Phase 2: Drain phase (Old Version)

**Goal**: Stop accepting new work while draining existing work

```bash
# 1. Scale down to 1 instance (min available)
kubectl scale deployment/indexer -n elcarehub --replicas=1

# 2. Wait for instance to become unready (graceful shutdown)
kubectl rollout status deployment/indexer -n elcarehub --timeout=60s

# 3. Verify poller has caught up (no new gaps)
curl -s http://indexer:4000/metrics | grep indexer_open_gaps_count
```

**Termination handling**:
- `SIGTERM` sent to indexer pod
- Graceful shutdown hook (`gracefulShutdown()` in `poller.ts`) executes:
  - Stops poller loop (saves cursor state)
  - Closes SSE clients (send `server-shutdown` event)
  - Disconnects from Redis
  - Disconnects from PostgreSQL
  - Runs registered shutdown hooks
- Process exits with code 0 (not 137/143 OOM/kill signals)

**Metrics to monitor**:
- `indexer_stalled` should be 0 before shutdown
- `indexer_sse_active_connections` should trend toward 0
- `elcarehub_lease_held` should be 1 for leader

### Phase 3: Migration

**Goal**: Apply database migrations with minimal downtime

```bash
# 1. Run migration (pre-deploy job)
kubectl apply -f k8s/migration-job.yaml

# 2. Wait for migration to complete
kubectl wait --for=condition=complete job/migration -n elcarehub --timeout=300s

# 3. Verify migration version
kubectl exec -n elcarehub deploy/indexer -- node -e "console.log(process.env.DB_MIGRATION_VERSION)"
```

**Migration preflight checks**:
- No active indexer instances running
- Database backup exists (within 24 hours)
- Schema compatibility matrix allows upgrade

### Phase 4: Rollout (New Version)

**Goal**: Deploy new version with zero-downtime reads

```bash
# 1. Deploy new version (rolling update)
kubectl rollout update deployment/indexer -n elcarehub \
  --set image=elcarehub/indexer:latest

# 2. Monitor rollout progress
kubectl rollout status deployment/indexer -n elcarehub --timeout=300s

# 3. Verify new instances are healthy
for i in $(seq 0 $((REPLICAS-1))); do
  curl -s http://indexer-${i}.indexer:4000/health | jq .
done
```

**Rollout strategy**:
- `maxUnavailable: 1` — Only one instance unavailable at a time
- `maxSurge: 1` — One extra instance allowed during rollout
- `progressDeadlineSeconds: 600` — 10-minute deadline

### Phase 5: Post-Deployment Verification

**Goal**: Verify new version is functioning correctly

```bash
# 1. Verify no duplicate polling
kubectl logs -n elcarehub deploy/indexer | grep "Duplicate ledger" | wc -l

# 2. Verify sync lag is acceptable
curl -s http://indexer:4000/metrics | grep indexer_ledger_lag

# 3. Verify SSE clients reconnect (read-only; see docs/sse-protocol.md#browser-reconnection-checklist)
curl -s http://indexer:4000/health | jq .status
curl -sN --max-time 5 -D - http://indexer:4000/events | head -n 12

# 4. Run smoke test (see Post-Deploy Smoke Route Matrix below)
curl -s http://indexer:4000/api/marketplace/listings | jq '.data | length'
```

> **Post-deploy workflow citation:** `.github/workflows/post-deploy-smoke.yml` executes the
> [Post-Deploy Smoke Route Matrix](#post-deploy-smoke-route-matrix) via
> `scripts/deploy/health-gate.sh` and `scripts/smoke-test.sh`. Any change to routes, expected
> statuses, or identity fields must be reflected in both the matrix and those scripts.

### Phase 6: Rollout Complete

**Goal**: Confirm deployment success and cleanup

```bash
# 1. Scale to desired replicas
kubectl scale deployment/indexer -n elcarehub --replicas=3

# 2. Verify all instances are healthy
kubectl get pods -n elcarehub -l app=indexer -w

# 3. Check final metrics
curl -s http://indexer:4000/metrics > metrics-deployment-complete.prom
```

## Rollback Criteria

Define rollback trigger conditions before deployment:

| Condition | Action |
|-----------|--------|
| `indexer_stalled == 1` for > 5 min | Immediate rollback |
| `indexer_open_gaps_count > 20` for > 10 min | Immediate rollback |
| `indexer_sse_active_connections == 0` for > 30 min | Alert, monitor |
| API p99 latency > 5s for > 5 min | Alert, monitor |
| Database connection pool > 95% for > 2 min | Alert, monitor |

**Rollback procedure**:
```bash
# 1. Identify current version
kubectl describe deployment indexer -n elcarehub | grep Image:

# 2. Rollback to previous version
kubectl rollout undo deployment/indexer -n elcarehub

# 3. Verify rollback succeeded
kubectl rollout status deployment/indexer -n elcarehub
```

## Release Rollback Decision Template

Use this template to decide between **full rollback**, **partial rollback**, and **forward-fix** based on the failure scope. It builds on the [deployment guide](docs/guides/deployment.md), the release workflow ([`.github/workflows/release.yml`](.github/workflows/release.yml)), and artifact verification ([`scripts/release/verify-artifact.sh`](scripts/release/verify-artifact.sh)).

### Pre-Decision Evidence

Before choosing a path, confirm the release artifact and current state:

```bash
# 1. Verify the promoted artifact (run before any promotion)
./scripts/release/verify-artifact.sh <artifact-path>

# 2. Confirm the release workflow run for the candidate version
#    See .github/workflows/release.yml (run id / commit SHA)

# 3. Capture current version and health
kubectl describe deployment indexer -n elcarehub | grep Image:
curl -s http://indexer:4000/health | jq .
```

### Decision Table

| Scope | Trigger condition | Decision | Owner | Expected output | Escalation path |
|-------|-------------------|----------|-------|-----------------|-----------------|
| Frontend | Broken UI/API contract after release; error rate > 5% for > 10 min | **Partial rollback** (frontend only) | Frontend on-call | Previous frontend image restored; error rate back to baseline | Frontend lead → Release manager |
| Indexer | `indexer_stalled == 1` for > 5 min, or `indexer_open_gaps_count > 20` for > 10 min | **Full rollback** | Indexer on-call | `kubectl rollout undo` complete; gaps draining; no duplicate polling | Indexer lead → Release manager → Incident commander |
| Indexer | Sync lag elevated but reads healthy; no data loss | **Forward-fix** | Indexer on-call | Patch release with fix; lag trending down | Indexer lead → Release manager |
| Contract | Contract address/ABI mismatch or failed artifact verification | **Full rollback** (halt promotion) | Release manager | Promotion halted; previous contract config restored | Release manager → Security lead |
| Contract | Non-breaking config drift detected post-promotion | **Forward-fix** | Release manager | Corrected config deployed; verification re-run | Release manager → Contract owner |
| Cross-cutting | Artifact verification fails (`verify-artifact.sh` non-zero) | **Full rollback** (block promotion) | Release manager | Promotion blocked; artifact rebuilt | Release manager → Security lead |

### Rollback vs. Forward-Fix Rules

- **Full rollback** when the indexer or contract scope is affected, or artifact verification fails.
- **Partial rollback** when the failure is isolated to the frontend and the indexer/contract state is healthy.
- **Forward-fix** only when reads remain available, no data loss occurred, and a patch can ship within the alert window.

### Post-Decision Record

Record the outcome in the issue file:

- **Owner**: named on-call/lead from the table above
- **Trigger**: the condition that fired
- **Expected output**: restored version or patch release
- **Rollback/escalation**: path taken and final state

Credentials (operator token, registry auth) are referenced as placeholders only — never commit live values:

```bash
export OPERATOR_TOKEN="<operator-token>"
export REGISTRY_AUTH="<registry-credentials>"
```

## Configuration Changes

### Version Metadata
=======

Version metadata is embedded at build time and passed as environment variables:

```dockerfile
ARG BUILD_SHA=unknown
ARG BUILD_TIME=unknown
ARG INDEXER_VERSION=1.0.0
ARG API_VERSION=1.0.0
ARG EVENT_SCHEMA_VERSION=1
ARG DB_MIGRATION_VERSION=20260724000000

ENV INDEXER_VERSION="${INDEXER_VERSION}"
ENV API_VERSION="${API_VERSION}"
ENV EVENT_SCHEMA_VERSION="${EVENT_SCHEMA_VERSION}"
ENV DB_MIGRATION_VERSION="${DB_MIGRATION_VERSION}"
ENV BUILD_SHA="${BUILD_SHA}"
ENV BUILD_TIME="${BUILD_TIME}"
```

### Health Endpoint

The `/health/details` endpoint requires operator token:

```bash
# Health check (no auth required)
curl http://indexer:4000/health

# Full diagnostics (operator auth required)
curl -H "X-Admin-Token: ${OPERATOR_TOKEN}" http://indexer:4000/health/details
```

## SSE Client Reconnection

### Behavior During Deployment

1. **Graceful shutdown**: Old instance sends `server-shutdown` SSE event
2. **Client action**: Clients disconnect and attempt reconnection
3. **New instance**: New instance has same Redis stream (same replay window)
4. **Replay**: Clients resume from lastEventId (same id space)

### Client Implementation Pattern

```javascript
const eventSource = new EventSource('/sse');

eventSource.onmessage = (event) => {
  if (event.type === 'server-shutdown') {
    // Graceful shutdown initiated — reconnect with lastEventId
    const lastId = eventSource.lastEventId;
    eventSource.close();
    
    // Reconnect with lastEventId to resume where we left off
    reconnectWithLastId(lastId);
  }
};

function reconnectWithLastId(lastEventId) {
  const url = lastEventId 
    ? `/sse?lastEventId=${lastEventId}` 
    : '/sse';
  
  const reconnected = new EventSource(url);
  reconnected.onmessage = handleEvent;
}
```

### Metrics for Monitoring

| Metric | Target | Description |
|--------|--------|-------------|
| `indexer_sse_active_connections` | Stable | No sudden drops during deployment |
| `indexer_sse_replay_requests_total` | Low rate | Clients resuming from lastEventId |
| `indexer_sse_events_dropped_total` | 0 | No client queue overflow |

## Database Migration Order

### Migration Types

1. **Safe (no downtime)**:
   - New columns with defaults
   - New indexes
   - Non-null constraints (with default)

2. **Unsafe (requires downtime)**:
   - Column type changes
   - Table renames
   - Data transformations

### Migration Sequence

```bash
# 1. Pre-migration check (validate config)
node scripts/validate-config.js

# 2. Run migrations
npx prisma migrate deploy

# 3. Verify migration version
npx prisma migrate status

# 4. Run compatibility check
node scripts/validate-migration.js
```

## Post-Deploy Smoke Route Matrix

This is the single authoritative table for post-deploy smoke checks across the frontend and the
indexer. It is executable **manually** (copy the `curl` column) or **scripted** via
`scripts/smoke-test.sh` and `scripts/deploy/health-gate.sh` (called by
`.github/workflows/post-deploy-smoke.yml`).

**Identity fields** are the values that must be present and match the release being verified
(contract ID, network, service name, version, listing/auction/collection IDs, transaction hash).
A check passes only when the HTTP status matches **and** every listed identity field is present
and consistent with the deployed configuration.

| Service | Method | Path | Auth | Expected status | Expected identity fields |
|---------|--------|------|------|-----------------|--------------------------|
| Indexer | GET | `/health` | None | 200 | `status == "up"`, `service`, `version` |
| Indexer | GET | `/readyz` | None | 200 | `status == "ready"`, `network`, `migration_version` |
| Indexer | GET | `/livez` | None | 200 | `status == "ok"` |
| Indexer | GET | `/health/details` | `X-Admin-Token` (operator) | 200 | `version`, `network`, `db.migration_version`, `dependencies` |
| Indexer | GET | `/version` | None | 200 | `app` (matches `INDEXER_VERSION`), `api_version`, `build_sha` |
| Indexer | GET | `/openapi.json` | None | 200 | `info.title`, `info.version` (matches `API_VERSION`) |
| Indexer | GET | `/api/marketplace/listings` | None | 200 | `data[]` items with `listing_id`, `contract_id`, `network` |
| Indexer | GET | `/api/marketplace/listings/:listingId` | None | 200 (404 if unknown) | `listing_id`, `contract_id`, `collection_id`, `seller` |
| Indexer | GET | `/api/marketplace/auctions/:auctionId` | None | 200 (404 if unknown) | `auction_id`, `contract_id`, `collection_id`, `status` |
| Indexer | GET | `/api/collections/:collectionId` | None | 200 (404 if unknown) | `collection_id`, `contract_id`, `network`, `standard` |
| Indexer | GET | `/api/transactions/:txHash` | None | 200 (404 if unknown) | `tx_hash`, `ledger`, `contract_id`, `status` |
| Indexer | GET | `/metrics` | None | 200 | `indexer_latest_ledger_processed`, `indexer_ledger_lag` |
| Indexer | GET | `/sse?lastEventId=0` | None | 200 (`text/event-stream`) | `id:` / `event:` frames; `server-shutdown` on drain |
| Frontend | GET | `/` | None | 200 | Rendered page references configured `NEXT_PUBLIC_CONTRACT_ID` |
| Frontend | GET | `/sitemap.xml` | None | 200 | `<loc>` entries use the deployed `network` host |
| Frontend | GET | `/robots.txt` | None | 200 | `Sitemap:` line points at the deployed host |
| Frontend | GET | `/listings` | None | 200 | Listing cards carry `listing_id` and `contract_id` |
| Frontend | GET | `/auctions/:auctionId` | None | 200 (404 if unknown) | `auction_id`, `contract_id` |
| Frontend | GET | `/collections/:collectionId` | None | 200 (404 if unknown) | `collection_id`, `contract_id` |
| Frontend | GET | `/tx/:txHash` | None | 200 (404 if unknown) | `tx_hash`, `ledger` |

**Authentication notes:**
- Only `/health/details` requires authentication (`X-Admin-Token` / `HEALTH_DETAILS_TOKEN`).
  All other smoke routes are public reads and must succeed without credentials.
- Never embed live tokens in the matrix or in committed scripts; pass them via environment.

**Manual execution example:**

```bash
BASE_URL="${INDEXER_URL:-http://localhost:4000}"
curl -s -o /dev/null -w '%{http_code}\n' "${BASE_URL}/readyz"
curl -s "${BASE_URL}/api/marketplace/listings" | jq -e '.data | length >= 0'
curl -s "${BASE_URL}/openapi.json" | jq -e '.info.version'
```

**Scripted execution:** `scripts/smoke-test.sh` runs the indexer rows; `scripts/deploy/health-gate.sh`
runs the gated subset (liveness, readiness, DB+Redis, OpenAPI, frontend, listings) and is the
authoritative gate invoked by `.github/workflows/post-deploy-smoke.yml`.

## Smoke Test Suite

Run after each deployment to verify core functionality (see the [Post-Deploy Smoke Route Matrix](#post-deploy-smoke-route-matrix) for the authoritative route list):

```bash
#!/bin/bash
# scripts/smoke-test.sh

set -e

BASE_URL="${1:-http://localhost:4000}"

echo "Running smoke tests..."

# Test 1: Health endpoint
echo "✓ Testing /health..."
curl -s "${BASE_URL}/health" | jq -e '.status == "up"'

# Test 2: Read endpoint
echo "✓ Testing /api/marketplace/listings..."
curl -s "${BASE_URL}/api/marketplace/listings" | jq -e '.data | length >= 0'

# Test 3: SSE connectivity
echo "✓ Testing SSE connectivity..."
curl -s "${BASE_URL}/sse?lastEventId=0" -H "Accept: text/event-stream" | head -c 100

# Test 4: Metrics endpoint
echo "✓ Testing /metrics..."
curl -s "${BASE_URL}/metrics" | grep -q "indexer_latest_ledger_processed"

# Test 5: Version info
echo "✓ Testing /version..."
curl -s "${BASE_URL}/version" | jq -e '.app == process.env.INDEXER_VERSION'

echo "All smoke tests passed!"
```

## Deployment Scripts

### Kubernetes

```yaml
# k8s/indexer-deployment.yaml
apiVersion: apps/v1
kind: Deployment
metadata:
  name: indexer
  labels:
    app: indexer
spec:
  replicas: 3
  revisionHistoryLimit: 5
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 1
      maxSurge: 1
  template:
    metadata:
      labels:
        app: indexer
    spec:
      terminationGracePeriodSeconds: 60
      containers:
      - name: indexer
        image: elcarehub/indexer:latest
        ports:
        - containerPort: 4000
        env:
        - name: DATABASE_URL
          valueFrom:
            secretKeyRef:
              name: indexer-secrets
              key: database-url
        # ... other env vars
        readinessProbe:
          httpGet:
            path: /readyz
            port: 4000
          initialDelaySeconds: 30
          periodSeconds: 10
        livenessProbe:
          httpGet:
            path: /health
            port: 4000
          initialDelaySeconds: 60
          periodSeconds: 15
```

### Docker Compose

```yaml
# docker-compose.prod.yml
version: '3.8'

services:
  indexer:
    image: elcarehub/indexer:latest
    scale: 3
    deploy:
      replicas: 3
      update_config:
        parallelism: 1
        delay: 30s
        failure_action: rollback
        monitor: 60s
    healthcheck:
      test: ["CMD", "curl", "-f", "http://localhost:4000/health"]
      interval: 15s
      timeout: 5s
      retries: 3
    volumes:
      - ./scripts:/scripts:ro
    command: ["sh", "-c", "node scripts/validate-config.js && npx prisma migrate deploy && node dist/index.js"]
```

## Kubernetes Readiness Probe Review

This section documents the health signals exposed by the indexer and database, the probe timing and dependencies, and the release checklist that must be followed whenever probe configuration or health endpoints change.

### Health Endpoints

The source of truth for probe behavior is `indexer/src/health.ts` (HTTP handlers and status aggregation) and `indexer/src/db-health.ts` (database connectivity and migration-state checks). Any change to probe semantics must be made there first, then reflected in the manifests below.

| Endpoint | Purpose | Auth | Used by |
|----------|---------|------|---------|
| `/livez` | Liveness — process is running and event loop responsive | None | `livenessProbe` |
| `/readyz` | Readiness — safe to receive traffic (DB reachable, migrations applied, sync lag within bounds) | None | `readinessProbe` |
| `/health` | Aggregate health summary (status, version, uptime) | None | Smoke tests, dashboards |
| `/health/details` | Full diagnostics (pool stats, migration version, dependency status) | `X-Admin-Token` | Operators, incident triage |

### Probe Timing

| Probe | Path | initialDelaySeconds | periodSeconds | timeoutSeconds | failureThreshold | successThreshold |
|-------|------|---------------------|---------------|----------------|------------------|------------------|
| Liveness | `/livez` | 60 | 15 | 5 | 3 | 1 |
| Readiness | `/readyz` | 30 | 10 | 3 | 3 | 1 |
| Startup | `/livez` | 10 | 10 | 3 | 30 | 1 |

Notes:
- The startup probe gives the process up to ~5 minutes to boot before liveness checks begin, preventing restart loops during slow cold starts.
- Readiness `initialDelaySeconds` is intentionally shorter than liveness so a pod is only marked ready after `/readyz` passes its dependency checks.
- `terminationGracePeriodSeconds: 60` must remain greater than the readiness `periodSeconds * failureThreshold` window so in-flight SSE clients drain before the pod is removed from endpoints.

### Probe Dependencies

`/readyz` returns non-200 (unready) when any of the following fail. Each dependency is evaluated in `indexer/src/health.ts` using helpers from `indexer/src/db-health.ts`:

| Dependency | Check | Failure behavior |
|------------|-------|------------------|
| PostgreSQL connection | `SELECT 1` within timeout | Unready; pod removed from endpoints |
| Prisma migrations | `_prisma_migrations` latest applied matches `DB_MIGRATION_VERSION` | Unready; **no traffic until migrations complete** |
| Sync lag | `indexer_ledger_lag` below configured threshold | Unready if lag exceeds threshold for `failureThreshold` periods |
| Redis | `PING` succeeds | Unready; SSE replay unavailable |
| Stellar RPC | Recent successful poll within `RPC_STALE_THRESHOLD` | Unready if RPC unreachable beyond threshold |

### Traffic Gating on Migrations

Pods **must not receive traffic before Prisma migrations complete**. The readiness probe enforces this:

1. The migration job (`k8s/migration-job.yaml`) runs `npx prisma migrate deploy` and completes before the rollout proceeds.
2. `/readyz` compares the applied migration version against `DB_MIGRATION_VERSION`; a mismatch returns 503.
3. The Deployment's `readinessProbe` keeps new pods out of the Service endpoints until `/readyz` returns 200.
4. `maxUnavailable: 1` combined with readiness gating ensures at least one healthy, migration-compatible pod serves traffic at all times.

Do not weaken or bypass the migration check in `/readyz` to "speed up" a rollout — it is the primary guard against serving traffic against an incompatible schema.

### Release Checklist for Probe Changes

**Owner**: DevOps Engineer

**Trigger**: Any change to probe configuration (paths, timing, thresholds) in `k8s/indexer-deployment.yaml`, `docker-compose.prod.yml`, or any change to the behavior of `/livez`, `/readyz`, `/health`, or `/health/details` in `indexer/src/health.ts` or `indexer/src/db-health.ts`.

**Expected output**: All gates pass in `scripts/deploy/health-gate.sh` (exit code 0), and the deployment reaches `kubectl rollout status` success with all pods Ready.

- [ ] Change reviewed against `indexer/src/health.ts` and `indexer/src/db-health.ts` (source of truth)
- [ ] Probe timing verified: `terminationGracePeriodSeconds` > readiness `periodSeconds * failureThreshold`
- [ ] Migration gating confirmed: `/readyz` still returns 503 on migration version mismatch
- [ ] Dependency checks (DB, Redis, Stellar RPC, sync lag) still covered by `/readyz`
- [ ] `scripts/deploy/health-gate.sh` run locally against a staging-equivalent target and passes
- [ ] Rollback plan documented in the change/PR

**Rollback / escalation**:
1. If `health-gate.sh` fails or pods do not become Ready: **do not shift traffic** to the new version.
2. Revert the probe configuration change (`kubectl rollout undo deployment/indexer -n elcarehub` or `git revert` of the manifest change).
3. Re-run `scripts/deploy/health-gate.sh` to confirm the previous configuration is healthy.
4. If the previous configuration also fails the gate, **page the on-call engineer** and follow the Rollback Criteria table above.

## Prometheus Alert Ownership

Every production alert must have a named domain owner, a runbook link, and a first diagnostic
query. This table is reconciled against the Grafana alert JSON (`observability/grafana/alerts/*.json`)
and the observability documentation (`docs/observability/`). No production alert may ship without
an owner or runbook link.

| Alert | Domain owner | Severity | Runbook | First diagnostic query | Expected escalation time | Safe suppression conditions |
|-------|--------------|----------|---------|------------------------|--------------------------|-----------------------------|
| `IndexerStalled` | Indexer on-call | critical | [docs/runbooks/indexer-stalled.md](docs/runbooks/indexer-stalled.md) | `indexer_stalled == 1` | Page immediately (0 min) | Only during a named incident or maintenance window |
| `IndexerOpenGapsHigh` | Indexer on-call | warning | [docs/runbooks/indexer-gaps.md](docs/runbooks/indexer-gaps.md) | `indexer_open_gaps_count` | 15 min | Only during a named incident or maintenance window |
| `IndexerLedgerLagHigh` | Indexer on-call | warning | [docs/runbooks/indexer-lag.md](docs/runbooks/indexer-lag.md) | `indexer_ledger_lag` | 15 min | Only during a named incident or maintenance window |
| `IndexerSSEConnectionsZero` | Indexer on-call | warning | [docs/runbooks/sse-reconnection.md](docs/runbooks/sse-reconnection.md) | `indexer_sse_active_connections` | 30 min | Only during a named incident or maintenance window |
| `IndexerDBPoolSaturated` | Platform on-call | critical | [docs/runbooks/db-pool.md](docs/runbooks/db-pool.md) | `indexer_db_pool_connections_used` | Page immediately (0 min) | Only during a named incident or maintenance window |
| `IndexerRPCUnreachable` | Indexer on-call | critical | [docs/runbooks/rpc-outage.md](docs/runbooks/rpc-outage.md) | `up{job="indexer"}` / RPC probe | Page immediately (0 min) | Only during a named incident or maintenance window |
| `IndexerLeaseLost` | Indexer on-call | warning | [docs/runbooks/lease-coordination.md](docs/runbooks/lease-coordination.md) | `elcarehub_lease_held` | 15 min | Only during a named incident or maintenance window |
| `DeploymentRollback` | Release manager | warning | [docs/runbooks/rollback.md](docs/runbooks/rollback.md) | `increase(kubernetes_deployment_rollback_total[1h])` | 30 min | Only during a named incident or maintenance window |
| `CacheStaleAfterReorg` | Indexer on-call | warning | [docs/runbooks/stale-cache.md](docs/runbooks/stale-cache.md) | `indexer_cache_invalidation_total` | 15 min | Only during a named incident or maintenance window |

**Suppression rule:** Suppression is permitted **only** when a named incident (with an incident ID)
or a scheduled maintenance window (with a change ticket) is open. Ad-hoc or indefinite silences
are not allowed; every silence must reference the incident/maintenance ID and an expiry.

## Grafana Dashboard Label Guidance

Dashboard panels must use stable, bounded labels so metrics remain comparable across releases and
can be filtered to one indexer instance or all instances without editing queries.

### Required label matrix

| Label | Required | Example values | Bounded? | Notes |
|-------|----------|----------------|----------|-------|
| `release` | Yes | `1.4.2`, `1.4.3` | Yes (per release) | Set from `INDEXER_VERSION` / `BUILD_SHA` |
| `network` | Yes | `testnet`, `mainnet` | Yes (enum) | Never use free-form network strings |
| `contract` | Yes | `CB74XQ...` | Yes (deployed IDs) | Contract ID of the indexed contract |
| `indexer` | Yes | `indexer-0`, `indexer-1` | Yes (pod/instance) | Instance dimension; drives the `instance` variable |
| `provider` | Optional | `stellar-rpc`, `horizon` | Yes (enum) | External provider dimension |
| `lease` | Optional | `leader`, `worker` | Yes (enum) | Lease role dimension |

### Dimension examples

- **Release:** `indexer_ledger_lag{release="1.4.3",network="testnet"}`
- **Network:** `indexer_open_gaps_count{network="mainnet"}`
- **Provider:** `indexer_rpc_requests_total{provider="stellar-rpc"}`
- **Lease:** `elcarehub_lease_held{lease="leader"}`

### Bounded dimensions

Do **not** add unbounded labels (e.g. `tx_hash`, `listing_id`, `user_address`, `request_id`) to
Prometheus metrics — they cause cardinality explosions. Keep high-cardinality identifiers in logs
and traces, not metric labels.

### Instance variable

Define a single dashboard variable so panels can filter to one instance or all instances without
changing queries:

```
Name:       instance
Type:       query
Query:      label_values(indexer_ledger_lag{network="$network"}, indexer)
Include All: true
Multi-value: true
```

Every panel query must reference `indexer=~"$instance"` so selecting one instance or `All` works
without editing the query.

## Monitoring Dashboard

Key metrics to monitor during deployment:

| Panel | Query | Warning | Critical |
|-------|-------|---------|----------|
| Active Instances | `count(up{job="indexer"})` | < replicas - 1 | < replicas - 2 |
| Sync Lag | `indexer_ledger_lag` | > 100 | > 500 |
| Open Gaps | `indexer_open_gaps_count` | > 5 | > 20 |
| SSE Connections | `indexer_sse_active_connections` | < 10 (all down) | < 5 (all down) |
| DB Pool Usage | `indexer_db_pool_connections_used` | > 8 | > 9.5 |
| Rollback Events | `increase(kubernetes_deployment_rollback_total[1h])` | > 0 | > 1 |

## Troubleshooting

### Common Issues

**Issue**: Duplicate polling detected
- **Symptom**: `Duplicate ledger` log entries
- **Cause**: Lease acquisition failed, multiple instances polling same contract
- **Fix**: Check lease table, restart indexer with fresh lease

**Issue**: SSE clients not reconnecting
- **Symptom**: `indexer_sse_active_connections == 0` persistently
- **Cause**: Redis stream window too small, lastEventId expired
- **Fix**: Increase `SSE_STREAM_MAXLEN`, client-side retry with longer window

**Issue**: Database migration conflict
- **Symptom**: `deadlock detected` in migration logs
- **Cause**: Multiple migration jobs running simultaneously
- **Fix**: Ensure only one migration job runs, use advisory locks

### Cache Invalidation Incident Checklist

Use this checklist when stale-while-reorg events may be showing incorrect marketplace state. It
extends the stale-cache diagnostic runbook ([docs/runbooks/stale-cache.md](docs/runbooks/stale-cache.md))
and links to the cache invalidation tests (`indexer/test/cache-invalidation.test.ts`) and the key
registry (`docs/runbooks/cache-key-registry.md`).

**1. Signals**

- `CacheStaleAfterReorg` alert firing, or `indexer_cache_invalidation_total` spiking.
- Users report listings/auctions that no longer exist or show wrong owner/price.
- Recent reorg or ledger rollback in indexer logs (`Reorg detected`).

**2. Distinguish the cause before acting**

| Symptom | Likely cause | Confirmation |
|---------|--------------|--------------|
| API returns data that differs from DB | **Stale cache** | Compare API response to direct DB query; cache hit ratio high |
| DB row itself is wrong/outdated | **Stale database projection** | Query DB directly; check last processed ledger vs chain |
| DB and cache agree but lag chain head | **RPC delay** | Check `indexer_ledger_lag` and RPC provider health |

**3. Evidence-preserving verification (required before broad invalidation)**

- Capture the affected API response, the direct DB row, and the current ledger/cursor **before**
  deleting any cache keys. Save them to the incident record.
- Confirm the discrepancy is reproducible and record the exact keys/IDs involved.

**4. Invalidation scope and Redis key patterns**

- Invalidate the **narrowest** scope first (single listing/auction/collection), then widen only if
  the discrepancy persists. See the key registry for exact patterns:
  - `listing:{listing_id}`, `auction:{auction_id}`, `collection:{collection_id}`
  - `listings:page:*`, `marketplace:snapshot:*`
- Never run a broad `FLUSHDB`/`FLUSHALL` in production.

**5. Database confirmation**

- After invalidation, re-query the DB and confirm the projection matches chain state at the
  current cursor before declaring resolution.

**6. Resynchronization sequence**

1. Pause/confirm the affected indexer instance is not mid-reorg.
2. Invalidate the narrowest cache keys identified in step 4.
3. Re-run the affected read path and confirm the API now matches the DB.
4. If the DB projection itself is stale, trigger a targeted resync from the last good ledger.
5. Verify `indexer_ledger_lag` returns to baseline and the alert clears.
6. Record the incident, scope invalidated, and evidence captured.

### Rollback Checklist

- [ ] Configuration validated with `node scripts/validate-config.js`
- [ ] Database backup exists and is restorable
- [ ] Rollback image version documented and tested
- [ ] Service mesh (if any) routes restored to previous version
- [ ] Prometheus alerts re-enabled for previous version metrics

---

## Script Usage Reference

This section documents every script in `scripts/deploy/` and `scripts/preflight/`. Each entry
covers purpose, required prerequisites, side effects, network assumptions, required environment
variables, and the safe rehearsal command to use before touching a real network.

Scripts marked **internal helper** have no standalone usage — they are called by other scripts.

---

### `scripts/deploy/fund_account.sh`

**Purpose:** Generates a new Stellar Ed25519 keypair and funds it on Testnet via Friendbot. Saves
credentials to `scripts/deploy/.env.deploy` for use by all subsequent deploy scripts.

**Run order:** Step 1 of 3 — must be run before `deploy_contract.sh`.

**Usage:**

```bash
./scripts/deploy/fund_account.sh [--dry-run] [--help]
```

| Flag | Effect |
|---|---|
| _(none)_ | Generates keypair, calls Friendbot, writes `scripts/deploy/.env.deploy` |
| `--dry-run` | Prints what would happen; makes no network calls and writes no files |
| `--help` | Prints usage text and exits |

**Safe rehearsal command:**

```bash
./scripts/deploy/fund_account.sh --dry-run
```

**Prerequisites:** `stellar` CLI, `curl`, `jq`

**Environment variables required:** None — all outputs are written to `.env.deploy`.

**Side effects:**
- Writes `scripts/deploy/.env.deploy` (contains a plaintext secret key — never commit this file)
- Calls `https://friendbot.stellar.org` to fund the account on Testnet

**Idempotency:** Skips key generation if `.env.deploy` exists and the saved public key is already
funded on Horizon. Delete `.env.deploy` to force regeneration.

**Network assumption:** Testnet only. For mainnet, use a hardware wallet or secrets manager — do
not use this script.

---

### `scripts/deploy/deploy_contract.sh`

**Purpose:** Builds, optimises (via `stellar contract optimize`), and deploys the Soroban
marketplace contract (`soroban-marketplace`) to Stellar Testnet. Writes the resulting contract ID
to `scripts/deploy/deployed_ids.env` and updates `frontend/elcarehub-app/.env.local`.

**Run order:** Step 2 of 3 — requires `fund_account.sh` to have been run first.

**Usage:**

```bash
./scripts/deploy/deploy_contract.sh [--dry-run] [--skip-verification] [--help]
```

| Flag | Effect |
|---|---|
| _(none)_ | Builds WASM, uploads to network, deploys contract instance, writes IDs |
| `--dry-run` | Validates prerequisites and prints what would happen; no on-chain changes |
| `--skip-verification` | Skips release artifact verification gate. **Unsafe — local/dev only.** Refused when `DEPLOY_ENV=production`. |
| `--help` | Prints usage text and exits |

**Safe rehearsal command:**

```bash
./scripts/deploy/deploy_contract.sh --dry-run
```

**Prerequisites:** `stellar` CLI, `cargo`, `jq`; `scripts/deploy/.env.deploy` written by `fund_account.sh`

**Environment variables (read from `.env.deploy`):**

| Variable | Description |
|---|---|
| `STELLAR_SECRET` | Deployer account secret key |
| `STELLAR_PUBLIC` | Deployer account public key |
| `RPC_URL` | Stellar RPC endpoint |
| `NETWORK` | Network name (`testnet`) |

**Optional environment variables:**

| Variable | Effect when set |
|---|---|
| `RELEASE_ARTIFACTS_DIR` | Path to a downloaded, signed GitHub Release. Runs `scripts/release/verify-artifact.sh` before deploying. Required when `DEPLOY_ENV=production`. |
| `DEPLOY_ENV=production` | Requires `RELEASE_ARTIFACTS_DIR` and a clean verification pass. Rejects `--skip-verification`. |
| `PRODUCTION=true` | Equivalent to `DEPLOY_ENV=production`. |

**Side effects:**
- Submits two transactions to Testnet: `stellar contract install` (WASM upload) and `stellar contract deploy` (instance creation)
- Writes / updates `scripts/deploy/deployed_ids.env`
- Writes / updates `scripts/deploy/deployed_versions.json`
- Creates or updates `frontend/elcarehub-app/.env.local` with `NEXT_PUBLIC_CONTRACT_ID`

**Network assumption:** Testnet by default. Production deployments require `DEPLOY_ENV=production` and `RELEASE_ARTIFACTS_DIR`.

---

### `scripts/deploy/deploy_launchpad.sh`

**Purpose:** Builds, optimises, and deploys the Soroban Launchpad factory contract plus all four
NFT implementation contracts (`collection-nft-erc721`, `collection-nft-erc1155`,
`lazy-mint-erc721`, `lazy-mint-erc1155`). Initialises the Launchpad with the four WASM hashes
and updates the frontend env.

**Run order:** Step 3 of 3 — requires both `fund_account.sh` and `deploy_contract.sh` to have
been run first.

**Usage:**

```bash
./scripts/deploy/deploy_launchpad.sh [--dry-run] [--help]
```

| Flag | Effect |
|---|---|
| _(none)_ | Builds and deploys all five contracts, initialises Launchpad, writes IDs |
| `--dry-run` | Validates prerequisites and prints what would happen; no on-chain changes |
| `--help` | Prints usage text and exits |

**Safe rehearsal command:**

```bash
./scripts/deploy/deploy_launchpad.sh --dry-run
```

**Prerequisites:** `stellar` CLI, `cargo`, `jq`; `scripts/deploy/.env.deploy` written by `fund_account.sh`

**Environment variables (read from `.env.deploy`):** Same four as `deploy_contract.sh`.

**Side effects:**
- Submits 10+ transactions: five `install` (WASM uploads) + one `deploy` (Launchpad instance) + two `invoke` calls (`initialize` and `set_wasm_hashes`)
- Appends or updates keys in `scripts/deploy/deployed_ids.env`
- Updates `frontend/elcarehub-app/.env.local` with `NEXT_PUBLIC_LAUNCHPAD_CONTRACT_ID`

**Network assumption:** Testnet only.

---

### `scripts/deploy/health-gate.sh`

**Purpose:** Post-deploy health gate and smoke test. Runs six sequential checks (liveness,
readiness, database+Redis health, OpenAPI schema, frontend, and a read-only `GET /listings`
smoke query). Exits non-zero if any required gate fails; the caller must not shift traffic on
failure.

**Usage:**

```bash
INDEXER_URL=https://staging-indexer.example.com \
  ./scripts/deploy/health-gate.sh
```

| Variable | Required | Default | Description |
|---|---|---|---|
| `INDEXER_URL` | **Yes** | — | Indexer base URL |
| `FRONTEND_URL` | No | — | Frontend URL; Gate 5 is skipped if unset |
| `HEALTH_DETAILS_TOKEN` | No | — | Bearer token for `/health/details`; Gate 3 skips detailed checks if unset |
| `GATE_TIMEOUT_SECONDS` | No | `120` | Maximum seconds to wait for each readiness gate |
| `SMOKE_CONTRACT_ID` | No | — | Contract ID appended to the listings smoke query |

**Safe rehearsal command:** Point `INDEXER_URL` at a running staging instance:

```bash
INDEXER_URL=http://localhost:4000 ./scripts/deploy/health-gate.sh
```

**Prerequisites:** `curl`, `python3` (for JSON parsing in Gate 3)

**Side effects:** None — read-only HTTP calls only.

**Exit codes:**
- `0` — all required gates passed; deployment may proceed
- `1` — one or more gates failed; do not shift traffic; see rollback procedure in the script header

**CI integration:** Called by `.github/workflows/post-deploy-smoke.yml`. Output is captured as a
release artifact.

---

### `scripts/deploy/rehearsal.sh`

**Purpose:** Simulates a full rolling deployment sequence (pre-checks, drain, migration, rollout,
post-verification) without changing any container images. Used to validate deployment procedures
before production and to train new operators. Reads live metrics from a running indexer to
surface real warnings; all destructive steps are printed as `[OK] Would ...` messages.

**Usage:**

```bash
INDEXER_URL=http://localhost:4000 ./scripts/deploy/rehearsal.sh [full|quick]
```

| Argument | Effect |
|---|---|
| `full` (default) | Runs all six phases, prints next-steps summary |
| `quick` | Runs basic checks only, skips phase commentary |

**Safe rehearsal command:** This script _is_ the rehearsal — it makes no changes.

```bash
INDEXER_URL=http://localhost:4000 ./scripts/deploy/rehearsal.sh full
```

**Prerequisites:** A running indexer reachable at `INDEXER_URL`; `curl`, `jq`

**Environment variables:**

| Variable | Required | Default |
|---|---|---|
| `INDEXER_URL` | No | `http://localhost:4000` |

**Side effects:** None — read-only metric queries and printed simulation output only.

---

### `scripts/deploy/deploy_test_collections.sh`

**Internal helper** — not intended for standalone use in a deployment workflow.

Deploys four test NFT collections (Normal 721, Normal 1155, Lazy 721, Lazy 1155) through a
pre-deployed Launchpad and mints sample tokens into each. Contains hardcoded testnet contract
addresses and a hardcoded creator public key hex. Used for local development and integration
test seeding only.

**Prerequisites:** `scripts/deploy/.env.deploy`, `stellar` CLI, a deployed Launchpad at the
hardcoded address.

**Side effects:** Submits 8+ on-chain transactions. Hardcoded addresses mean this script cannot
be used against a freshly-deployed Launchpad without editing the file.

---

### `scripts/deploy/test_list_nft.sh`

**Internal helper** — not intended for standalone use in a deployment workflow.

Approves a marketplace contract to transfer a specific NFT token, then calls `create_listing` on
the marketplace contract. Contains hardcoded contract addresses and token IDs. Used for
one-off manual smoke testing of listing creation after a fresh testnet deployment.

**Prerequisites:** `scripts/deploy/.env.deploy`, `stellar` CLI, deployed marketplace and NFT
collection at hardcoded addresses.

**Side effects:** Submits two on-chain transactions (`approve` + `create_listing`).

---

### `scripts/preflight/contract-upgrade-rehearsal.sh`

**Purpose:** End-to-end contract upgrade test on a disposable network. Verifies the full upgrade
path: WASM size preflight → upload → install into contract → contract version query →
migration simulation. Designed to be run before any production contract upgrade to confirm the
WASM artifact and admin key are ready.

**Usage:**

```bash
bash scripts/preflight/contract-upgrade-rehearsal.sh \
  --contract soroban-marketplace \
  --network testnet \
  --wasm target/wasm32v1-none/release/soroban_marketplace.wasm \
  [--admin-key admin]
```

| Flag | Required | Description |
|---|---|---|
| `--contract` | Yes | Contract name (used for display only) |
| `--network` | Yes | Stellar network name (`testnet` or `mainnet`) |
| `--wasm` | Yes | Path to the compiled `.wasm` file |
| `--admin-key` | No | Stellar CLI key name for the admin account (default: `admin`) |
| `--help` | No | Prints usage and exits |

**Safe rehearsal command:** Use a testnet network and the built WASM; the migration step is
explicitly dry-run (prints the command to run, does not execute it):

```bash
bash scripts/preflight/contract-upgrade-rehearsal.sh \
  --contract soroban-marketplace \
  --network testnet \
  --wasm target/wasm32v1-none/release/soroban_marketplace.wasm
```

**Prerequisites:** `stellar` CLI, a compiled `.wasm` file, an admin key in the Stellar CLI key
store for the target network

**Side effects:**
- Submits a `stellar contract upload` transaction (WASM upload to network)
- Submits a `stellar contract install` transaction (installs WASM into contract)
- **Does not** execute `migrate()` — that step is printed as a manual follow-up command

**Network assumption:** Any Stellar network; pass `--network testnet` or `--network mainnet`.

---

### `scripts/preflight/role-rotation-preflight.sh`

**Purpose:** Dry-run preflight for role-holder rotation. Reads on-chain role inventory and
validates all inputs (address format, role name, self-transfer guard) **without submitting any
transaction**. Prints the exact `propose_role_transfer` and `accept_role_transfer` commands to
run when ready.

**Usage:**

```bash
bash scripts/preflight/role-rotation-preflight.sh \
  --contract <CONTRACT_ID> \
  --network  <testnet|mainnet> \
  --role     <ProtocolConfig|EmergencyPause|CollectionAdmin|Upgrade> \
  --candidate <NEW_HOLDER_G_ADDRESS> \
  --source   <CURRENT_HOLDER_KEY_NAME>
```

| Flag | Required | Description |
|---|---|---|
| `--contract` | Yes | Marketplace contract ID (`C...` address) |
| `--network` | Yes | Stellar network name |
| `--role` | Yes | One of: `ProtocolConfig`, `EmergencyPause`, `CollectionAdmin`, `Upgrade` |
| `--candidate` | Yes | New role holder's public key (`G...`) |
| `--source` | Yes | Stellar CLI key **name** (not the secret key) for the current holder |

**Safe rehearsal command:** This script _is_ the rehearsal — it makes no on-chain writes.
Run it, review the printed output, then execute the printed commands separately:

```bash
bash scripts/preflight/role-rotation-preflight.sh \
  --contract CB74XQOHEVOL2NQ376JLVW5IGVM6I5VFDSHG66YKSHDQKRNTYGGXW25E \
  --network testnet \
  --role ProtocolConfig \
  --candidate GBXXX...YYYY \
  --source my-admin-key
```

**Prerequisites:** `stellar` CLI; `python3` (for JSON parsing of on-chain role inventory)

**Side effects:** None — reads on-chain state via `get_role_inventory`, prints commands only.

**Security note:** The script never prints private keys. All `--source` values are CLI key
_names_, not raw secret keys.

---

### `scripts/preflight/token-onboarding.sh`

**Purpose:** Pre-flight checks before whitelisting a new payment token. Validates address format,
decimal configuration, frontend token metadata (`tokens.ts`), indexer token-metadata module, and
optionally queries the on-chain whitelist to confirm the token is not already registered.

**Usage:**

```bash
bash scripts/preflight/token-onboarding.sh \
  --address <CONTRACT_ADDRESS> \
  --symbol  <SYMBOL> \
  [--decimals 7] \
  [--network testnet] \
  [--marketplace <CONTRACT_ID>]
```

| Flag | Required | Default | Description |
|---|---|---|---|
| `--address` | Yes | — | Stellar contract address of the token (`C...`) |
| `--symbol` | Yes | — | Token symbol (e.g. `USDC`) |
| `--decimals` | No | `7` | Decimal precision; non-7 values require engineering sign-off |
| `--network` | No | — | Stellar network; enables on-chain whitelist query when combined with `--marketplace` |
| `--marketplace` | No | — | Marketplace contract ID; required for on-chain whitelist check |
| `--help` | No | — | Prints usage and exits |

**Safe rehearsal command:** Omit `--network` and `--marketplace` to run purely as a local
filesystem check with no on-chain queries:

```bash
bash scripts/preflight/token-onboarding.sh \
  --address CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC \
  --symbol XLM
```

**Prerequisites:** `jq`; `stellar` CLI only if `--network` and `--marketplace` are both provided

**Side effects:** None — read-only filesystem and optional read-only on-chain query.

**Exit codes:**
- `0` — all checks pass; proceed with operator review checklist in `docs/runbooks/token-onboarding.md §4`
- `1` — one or more blocking errors; fix before submitting whitelist transaction

---

## Full Deployment Run Order

For a complete fresh testnet deployment from a clean working tree:

```bash
cd scripts/deploy

# 1. Fund deployer account (skipped if already funded)
./fund_account.sh

# 2. Deploy marketplace contract
./deploy_contract.sh

# 3. Deploy Launchpad + NFT contracts
./deploy_launchpad.sh

# 4. Wire up indexer
source deployed_ids.env
echo "MARKETPLACE_CONTRACT_ID=$MARKETPLACE_CONTRACT_ID" >> ../../indexer/.env
echo "LAUNCHPAD_CONTRACT_ID=$LAUNCHPAD_CONTRACT_ID"     >> ../../indexer/.env

# 5. Run post-deploy health gate
INDEXER_URL=http://localhost:4000 ./health-gate.sh
```

To rehearse the whole sequence without touching the network:

```bash
./fund_account.sh    --dry-run
./deploy_contract.sh --dry-run
./deploy_launchpad.sh --dry-run
INDEXER_URL=http://localhost:4000 ./rehearsal.sh full
```
