# Game Day Scenario: Redis Cache Outage

**Scenario Name:** "Cold Cache" — Redis Unavailable, Cache-Miss Fallback, and Recovery Validation  
**Severity:** MEDIUM — API latency degrades; SSE replay limited; abuse enforcement paused  
**Target RTO:** 20 minutes (Redis container restart path)  
**Target RPO:** N/A — Redis holds no source-of-truth data; PostgreSQL and Soroban contracts are unaffected  
**Duration:** 60–90 minutes (including debrief)  
**Frequency:** Quarterly  
**Environment:** Staging only — never run against production  

---

## Overview

This game day verifies that Redis cache degradation does not cause database overload or incorrect
API behavior. The indexer is designed to fail open on Redis unavailability — every Redis-dependent
surface has a documented fallback — but those code paths are rarely exercised in staging.

This exercise validates three things:

1. **API correctness**: Responses remain accurate from the DB during cache misses.
2. **Database guardrail**: DB connection pool stays within safe bounds under cache-miss load.
3. **Cache recovery**: After Redis returns, the cache warms up correctly and hit rates recover.

The scenario is structured around the four Redis failure modes documented in
[redis-failure-modes.md](./redis-failure-modes.md):

| Surface | Expected fallback |
|---|---|
| HTTP response cache | Direct DB reads — slower but correct |
| Thundering-herd lock | Per-process in-process coalescing (not cross-pod) |
| SSE fan-out | In-memory ring buffer (200 events), local pod delivery only |
| Abuse detection — quota / blocklist | Fail-open; in-memory rate limiter still active |

---

## Preconditions

### Infrastructure

- Staging environment is running and healthy (`GET /health` returns `"status": "ok"`)
- Redis is reachable: `redis-cli -u "$REDIS_URL" PING` returns `PONG`
- PostgreSQL is healthy: `psql "$DATABASE_URL" -c "SELECT 1"` succeeds
- Prometheus and Grafana (or equivalent) are scraping the indexer
- At least one SSE client is connected (or the team can open one before starting)
- DB connection pool baseline is captured (Step 1 below)

### Data Preparation

```bash
# 1. Confirm the indexer is not stalled
curl -s http://staging-indexer:4000/metrics | grep 'indexer_stalled'
# Expected: indexer_stalled 0

# 2. Warm the cache so hit counters have a non-zero baseline
for i in {1..5}; do
  curl -s http://staging-indexer:4000/listings > /dev/null
  curl -s http://staging-indexer:4000/auctions > /dev/null
done

# 3. Capture baseline metrics
curl -s http://staging-indexer:4000/metrics > /tmp/redis-gameday-baseline.prom
psql "$DATABASE_URL" -c "
  SELECT calls, mean_exec_time, query
  FROM pg_stat_statements
  WHERE calls > 5
  ORDER BY total_exec_time DESC
  LIMIT 10;
" > /tmp/redis-gameday-baseline-db.txt

echo "$(date -u +%FT%TZ) baseline captured" >> /tmp/redis-gameday-timeline.log
```

### Tooling

- `redis-cli` — direct Redis inspection
- `docker compose` — Redis container control
- `psql` — DB query monitoring
- `curl` or `httpie` — API probing
- `watch` — continuous metric polling

### Roles

| Role | Responsibility |
|---|---|
| **Incident Commander** | Timeline tracking, decision-making, debrief |
| **Backend Lead** | Monitors DB pool and API correctness |
| **DevOps Engineer** | Injects and clears the Redis failure |
| **Frontend Lead** | Monitors SSE behavior and client-side effects |
| **Scribe** | Logs all timestamped actions to `/tmp/redis-gameday-timeline.log` |

---

## Injected Failure

The Redis container is stopped to simulate a full outage. This is the most common real failure
mode (OOM kill, container crash) and exercises every fail-open code path simultaneously.

```bash
# INJECT FAILURE
docker compose stop redis
echo "$(date -u +%FT%TZ) Redis container stopped — failure injected" >> /tmp/redis-gameday-timeline.log
```

**What this triggers immediately:**

- `GET /health` → `"redis": { "status": "down" }`, overall status becomes `"degraded"` (not `"down"` — Redis is non-critical)
- `isRedisReady()` returns `false` in cache middleware → all requests bypass cache
- SSE hub sets `hub.degraded = true`; subsequent publishes go to in-memory ring
- Abuse detection fails open on every quota and blocklist check
- `elcarehub_sse_degraded_fallback_total` starts incrementing
- `elcarehub_abuse_detection_redis_failures_total` starts incrementing

---

## Expected Fallback Behavior

| Signal | Expected value during outage |
|---|---|
| `GET /health` → `checks.redis.status` | `"down"` |
| `GET /health` → `status` | `"degraded"` (not `"down"`) |
| `GET /listings` HTTP status | 200 — served from DB |
| `elcarehub_cache_hits_total` | Flat (stops incrementing) |
| `elcarehub_cache_misses_total` | Rising |
| `elcarehub_cache_bypass_total` | Rising |
| `elcarehub_sse_degraded_fallback_total` | Rising (each SSE publish) |
| `elcarehub_abuse_detection_redis_failures_total` | Rising on every protected request |
| `indexer_stalled` | 0 — indexer continues processing |
| API responses | Correct data from PostgreSQL |

---

## Database Guardrail

Cache misses mean every API request queries PostgreSQL directly. Under sustained load this can
saturate the DB connection pool. The guardrail is:

**DB pool connections used must remain below 8 out of 10.**

Monitor continuously during the outage:

```bash
watch -n 5 'curl -s http://staging-indexer:4000/metrics | grep indexer_db_pool_connections_used'
# Safe: value <= 7
# Warning: value >= 8  → throttle synthetic load immediately
# Critical: value == 10 → inject recovery (restart Redis) immediately
```

If the pool hits 10, the indexer begins dropping requests. Abort the scenario and start the
recovery step immediately.

**Synthetic load** (optional — apply only if the team wants to stress the fallback path):

```bash
# Generate realistic cache-miss load — 20 concurrent requests for 60 seconds
ab -n 1200 -c 20 -q http://staging-indexer:4000/listings > /tmp/redis-gameday-ab-results.txt &
AB_PID=$!
# Monitor pool in a separate terminal while load runs
```

---

## Scenario Phases

### Phase 1: Failure Detection (T+0 to T+5)

**Objective**: Confirm all automatic signals fire and the team can classify the degradation.

```bash
# T+0: Inject failure
docker compose stop redis
echo "$(date -u +%FT%TZ) T+0 failure injected" >> /tmp/redis-gameday-timeline.log

# T+1: Verify health endpoint reflects degraded state
curl -s http://staging-indexer:4000/health | jq '.checks.redis, .status'
# Expected:
#   { "status": "down" }
#   "degraded"

# T+2: Verify cache bypass counter is rising
curl -s http://staging-indexer:4000/metrics | grep elcarehub_cache_bypass_total
# Expected: non-zero and increasing on repeated calls

# T+3: Verify SSE degraded fallback is active
curl -s http://staging-indexer:4000/metrics | grep elcarehub_sse_degraded_fallback_total
# Expected: non-zero (if any SSE events have been published since failure)

# T+4: Verify abuse detection is failing open
curl -s http://staging-indexer:4000/metrics | grep elcarehub_abuse_detection_redis_failures_total
# Expected: non-zero

# T+5: Confirm indexer is not stalled (critical: Redis outage must NOT stall the poller)
curl -s http://staging-indexer:4000/metrics | grep 'indexer_stalled '
# Expected: indexer_stalled 0
```

**Evidence to capture:**

```bash
mkdir -p /tmp/redis-gameday-evidence/t5
curl -s http://staging-indexer:4000/health > /tmp/redis-gameday-evidence/t5/health.json
curl -s http://staging-indexer:4000/metrics > /tmp/redis-gameday-evidence/t5/metrics.prom
psql "$DATABASE_URL" -c "
  SELECT count(*) AS active_connections FROM pg_stat_activity WHERE state != 'idle';
" > /tmp/redis-gameday-evidence/t5/db-pool.txt
echo "$(date -u +%FT%TZ) T+5 evidence captured" >> /tmp/redis-gameday-timeline.log
```

**Pass criteria:** Health reports `"degraded"`, not `"down"`. API still returns 200. `indexer_stalled` is 0.

---

### Phase 2: Sustained Fallback Observation (T+5 to T+20)

**Objective**: Confirm the system operates correctly on DB fallback for a sustained period and
the DB guardrail holds.

```bash
# Probe API correctness — responses must match on-chain state
curl -s http://staging-indexer:4000/listings | jq '.[0].status'
# Note the status. It must be consistent across repeated calls.

# Check API latency has degraded (expected — cache misses are slower)
curl -w "   time_total: %{time_total}s\n" -s -o /dev/null http://staging-indexer:4000/listings
# Typical cached:   < 0.05 s
# Typical fallback: 0.05–0.5 s depending on DB query
# Concern if:       > 2 s sustained (DB overloaded)

# Monitor DB pool every 30 seconds
watch -n 30 'psql "$DATABASE_URL" -c "
  SELECT state, count(*) FROM pg_stat_activity GROUP BY state ORDER BY count DESC;
"'

# Monitor SSE delivery — connect a client and confirm events are still received
curl -N -s -H "Accept: text/event-stream" \
  http://staging-indexer:4000/events &
SSE_PID=$!
# Events should still arrive (via in-memory ring); observe for 60 seconds
sleep 60
kill $SSE_PID
```

**Evidence to capture at T+20:**

```bash
mkdir -p /tmp/redis-gameday-evidence/t20
curl -s http://staging-indexer:4000/health  > /tmp/redis-gameday-evidence/t20/health.json
curl -s http://staging-indexer:4000/metrics > /tmp/redis-gameday-evidence/t20/metrics.prom
psql "$DATABASE_URL" -c "
  SELECT calls, mean_exec_time, query
  FROM pg_stat_statements
  ORDER BY total_exec_time DESC
  LIMIT 10;
" > /tmp/redis-gameday-evidence/t20/slow-queries.txt
echo "$(date -u +%FT%TZ) T+20 evidence captured" >> /tmp/redis-gameday-timeline.log
```

**Pass criteria:**
- API returns 200 with correct data throughout the 15-minute window
- DB pool connections stay below 8
- SSE clients receive events (in-memory ring delivery)

---

### Phase 3: Recovery (T+20 to T+30)

**Objective**: Restart Redis and confirm automatic reconnection and cache warmup.

```bash
# T+20: Restart Redis
docker compose up -d redis
echo "$(date -u +%FT%TZ) T+20 Redis restarted" >> /tmp/redis-gameday-timeline.log

# T+21: Confirm Redis is healthy
redis-cli -u "$REDIS_URL" PING
# Expected: PONG

# T+22: Wait for indexer to reconnect (automatic — no restart needed)
docker compose logs indexer --tail=20 | grep -i redis
# Expected: "Redis reconnected" or no further "connection error" lines

# T+23: Confirm health endpoint shows Redis healthy
curl -s http://staging-indexer:4000/health | jq '.checks.redis, .status'
# Expected:
#   { "status": "ok" }
#   "ok"

# T+24: Verify cache hit rate recovering
# Hit counter must be incrementing (not flat) after a few API calls
for i in {1..5}; do curl -s http://staging-indexer:4000/listings > /dev/null; done
curl -s http://staging-indexer:4000/metrics | grep elcarehub_cache_hits_total
# Expected: incrementing

# T+25: Verify degraded fallback counter stopped growing
FALLBACK_BEFORE=$(curl -s http://staging-indexer:4000/metrics | grep elcarehub_sse_degraded_fallback_total | awk '{print $2}')
sleep 10
FALLBACK_AFTER=$(curl -s http://staging-indexer:4000/metrics | grep elcarehub_sse_degraded_fallback_total | awk '{print $2}')
if [[ "$FALLBACK_BEFORE" == "$FALLBACK_AFTER" ]]; then
  echo "PASS: SSE degraded fallback stopped growing"
else
  echo "WARN: SSE degraded fallback still growing — Redis reconnect may not be complete"
fi

# T+26: Verify abuse detection Redis failures stopped growing
ABUSE_BEFORE=$(curl -s http://staging-indexer:4000/metrics | grep elcarehub_abuse_detection_redis_failures_total | awk '{print $2}')
sleep 10
ABUSE_AFTER=$(curl -s http://staging-indexer:4000/metrics | grep elcarehub_abuse_detection_redis_failures_total | awk '{print $2}')
if [[ "$ABUSE_BEFORE" == "$ABUSE_AFTER" ]]; then
  echo "PASS: Abuse detection Redis failures stopped growing"
else
  echo "WARN: Abuse detection Redis failures still growing"
fi
```

**Expected recovery timeline:**

| Elapsed after Redis restart | Expected state |
|---|---|
| 0–5 s | Indexer client reconnects (exponential backoff, 50 ms base, cap 3 s) |
| 5–15 s | Health endpoint reports `"redis": "ok"` |
| 1–5 min | Cache warms via normal traffic; hit rate rises |
| 5–10 min | Full cache warmup; latency returns to baseline |

---

### Phase 4: Post-Recovery Verification (T+30 to T+40)

**Objective**: Confirm all surfaces have recovered and no stale data was served.

```bash
# 1. Full health check
curl -s http://staging-indexer:4000/health | jq '.'
# Expected: status "ok", all checks green

# 2. API latency returned to baseline
curl -w "   time_total: %{time_total}s\n" -s -o /dev/null http://staging-indexer:4000/listings
# Expected: < 0.05 s (warm cache)

# 3. Spot-check data correctness — compare DB state to API response
DB_COUNT=$(psql "$DATABASE_URL" -tAc "SELECT count(*) FROM \"Listing\" WHERE status='Active'")
API_COUNT=$(curl -s "http://staging-indexer:4000/listings?limit=1000" | jq 'length')
echo "DB active listings: $DB_COUNT | API count: $API_COUNT"
# Expected: equal (or API count ≤ DB if pagination applies)

# 4. Verify DB pool returned to normal
psql "$DATABASE_URL" -c "
  SELECT state, count(*) FROM pg_stat_activity GROUP BY state ORDER BY count DESC;
"
# Expected: idle count similar to baseline

# 5. Verify no duplicate cache keys (stale data risk after cold start)
redis-cli -u "$REDIS_URL" KEYS "cache:*" | head -20
# Expected: keys present and TTLs are positive
redis-cli -u "$REDIS_URL" TTL "cache:/listings"
# Expected: positive integer (key was written fresh, not stale)

# 6. Final metrics snapshot
mkdir -p /tmp/redis-gameday-evidence/post-recovery
curl -s http://staging-indexer:4000/metrics > /tmp/redis-gameday-evidence/post-recovery/metrics.prom
echo "$(date -u +%FT%TZ) post-recovery evidence captured" >> /tmp/redis-gameday-timeline.log
```

---

## Evidence to Capture

The following artifacts must be saved before the debrief:

| Artifact | Path | Notes |
|---|---|---|
| Baseline metrics | `/tmp/redis-gameday-baseline.prom` | Captured before failure injection |
| T+5 health + metrics | `/tmp/redis-gameday-evidence/t5/` | Immediately after failure confirmed |
| T+20 metrics + slow queries | `/tmp/redis-gameday-evidence/t20/` | End of sustained fallback window |
| Post-recovery metrics | `/tmp/redis-gameday-evidence/post-recovery/` | After cache warmup |
| Timeline log | `/tmp/redis-gameday-timeline.log` | All timestamped actions |
| DB pool readings | Captured in each evidence snapshot | For guardrail validation |
| Load test results (if run) | `/tmp/redis-gameday-ab-results.txt` | Optional synthetic load |

---

## Success Criteria

The exercise passes when all of the following are true:

| Criterion | Measurement | Pass condition |
|---|---|---|
| Health response stable | `GET /health → status` during outage | `"degraded"` (not `"down"`) |
| API correctness | `GET /listings` HTTP status during outage | 200 throughout |
| API data correct | Spot-check response vs DB | Equal |
| Indexer not stalled | `indexer_stalled` during outage | 0 throughout |
| DB guardrail held | `indexer_db_pool_connections_used` during outage | ≤ 7 at all times |
| SSE events delivered | SSE client received events during outage | Yes (in-memory ring) |
| Redis reconnect | Time from container start to `checks.redis = "ok"` | ≤ 30 seconds |
| Cache warmup | `elcarehub_cache_hits_total` incrementing | Within 5 min of recovery |
| SSE degraded fallback stopped | Counter flat after recovery | Yes |
| Abuse detection restored | Redis failure counter flat after recovery | Yes |

---

## Debrief Template

```markdown
## Redis Cache Game Day — [Date]

**Duration:** [start] to [end]
**Participants:** [names and roles]

### Scenario outcome
[ ] PASS  [ ] FAIL (see findings)

### Actual RTO (Redis restart to full recovery)
- Redis restarted at: ___
- Health reported ok at: ___
- Cache warmup complete at: ___
- Elapsed: ___ minutes

### Database guardrail
- Peak DB pool connections during outage: ___/10
- Any pool saturation events? [ ] No  [ ] Yes — describe: ___

### Findings and action items
| Priority | Finding | Owner | Due |
|---|---|---|---|
| HIGH | | | |
| MEDIUM | | | |
| LOW | | | |

### Runbook gaps identified
- [ ] Any step in this document was unclear or incorrect
- [ ] Any expected metric or signal was absent
- [ ] Recovery took longer than expected — reason: ___
```

---

## Rollback Procedure

If the DB pool saturates (10/10 connections) at any point:

```bash
# Immediately restart Redis to restore cache layer
docker compose up -d redis
echo "$(date -u +%FT%TZ) ABORT: pool saturated — Redis restarted early" >> /tmp/redis-gameday-timeline.log
```

If the indexer process itself crashes during the scenario:

```bash
docker compose restart indexer
# Wait for health check to pass before continuing the debrief
watch -n 5 'curl -s http://staging-indexer:4000/health | jq .status'
```

---

## Linked Resources

| Resource | Purpose |
|---|---|
| [redis-outage.md](./redis-outage.md) | Incident runbook (production recovery steps) |
| [redis-failure-modes.md](./redis-failure-modes.md) | Surface-by-surface fail-open matrix with metric names |
| [redis-key-registry.md](./redis-key-registry.md) | Redis key shapes and TTLs |
| [cache-ttl-reference.md](./cache-ttl-reference.md) | Per-route TTL table |
| [stale-cache-diagnostic.md](./stale-cache-diagnostic.md) | Diagnosing stale-data complaints |
| [tabletop-exercises.md](./tabletop-exercises.md) | Exercise schedule and completed tabletop record |
| `indexer/src/__tests__/cache-service.test.ts` | Unit tests: thundering-herd, Redis outage degradation |
| `indexer/src/__tests__/integration/cache.integration.test.ts` | Integration test: cache serves second request from Redis |
| `indexer/src/__tests__/redis.test.ts` | Unit tests: connection, reconnect, fail-open behavior |
| `indexer/prometheus-alerts.yml` | Alert definitions (no Redis-outage-specific alert — degradation is captured by `ApiHighP99Latency`) |

---

**Document Owner:** DevOps Engineer / Backend Lead  
**Last Updated:** 2026-12-16  
**Next Review:** 2027-03-16 (Quarterly)  
**Version:** 1.0
