# Sync Lag Alert Thresholds — Reconciliation Reference

**Owner:** `indexer-team` (primary), on-call SRE (escalation)  
**Sources reconciled:**
- `indexer/prometheus-alerts.yml` — authoritative alert rule definitions
- `docs/runbooks/stalled-ingestion-severity.md` — severity classification model
- `docs/runbooks/stalled-ingestion.md` — operator diagnosis and recovery procedures
- `indexer/src/metrics.ts` — metric registration (names and types)

---

## Purpose

This document answers three questions an operator faces during an alert page:

1. **Which alert fired, and what does it mean?**
2. **What threshold was crossed, and why was that number chosen?**
3. **Which other runbook sections and metric names are involved?**

It is the single place where the alert YAML, the severity model, and the runbook procedures are
cross-referenced so that every threshold number appears in one table and traces back to its source.

---

## Network Timing Basis

Thresholds are derived from the Stellar network's observed polling cadence and ledger finality,
not arbitrary round numbers.

| Parameter | Value | Source |
|---|---|---|
| Ledger close time | ~5 seconds | Stellar network |
| Indexer poll interval | 5 000 ms default (`POLL_INTERVAL_MS`) | `indexer/.env` |
| Ledgers per minute | ~12 | 60 s ÷ 5 s |
| Ledgers per hour | ~720 | 12 × 60 |
| Confirmation depth | configurable; typically 3–5 ledgers | `CONFIRMATION_DEPTH` |

**What 100, 1 000, and 10-minute mean in network time:**

| Threshold | Approximate real time | Interpretation |
|---|---|---|
| 100 ledgers | ~8 minutes of lag | A brief outage or rate-limit burst; likely self-resolving |
| 1 000 ledgers | ~83 minutes of lag | The indexer has not caught up for over an hour — requires investigation |
| Sustained 10 min | > 1 000 ledgers × 10 min | Indexer is effectively stopped; all new activity invisible to users |
| 3 restarts / 10 min | — | Stall watchdog is in a crash loop; process exit is imminent |

---

## Alert Threshold Table

All five alerts belong to the `elcarehub_indexer` group in `indexer/prometheus-alerts.yml`
(`interval: 30s`). The table below is derived directly from the `expr:` and `for:` fields in
that file — if the YAML changes, this table must be updated in the same PR.

| Alert name | Expression | `for:` | Severity label | `ingestion_severity` | Fires when |
|---|---|---|---|---|---|
| `IndexerSyncLagHigh` | `elcarehub_sync_lag_ledgers > 100` | `2m` | `warning` | `mild` | Lag above 100 for 2+ continuous minutes |
| `IndexerSyncLagCritical` | `elcarehub_sync_lag_ledgers > 1000` | `1m` | `critical` | `degraded` | Lag above 1 000 for 1+ continuous minute |
| `IndexerSyncLagSustained` | `elcarehub_sync_lag_ledgers > 1000` | `10m` | `critical` | `down` | Lag above 1 000 for 10+ continuous minutes |
| `IndexerStalled` | `indexer_stalled == 1` | `3m` | `critical` | `degraded` | Stall gauge set for 3+ continuous minutes |
| `IndexerPollerRestartHigh` | `increase(elcarehub_poller_restart_total[10m]) >= 3` | `0m` | `critical` | `down` | 3+ automatic restarts in any 10-minute window |

**Note on `IndexerSyncLagCritical` vs `IndexerSyncLagSustained`:** Both use the same expression
(`> 1000`). `IndexerSyncLagCritical` fires first (after 1 minute) and maps to `degraded`.
`IndexerSyncLagSustained` fires later (after 10 minutes at the same threshold) and escalates to
`down`. An operator who resolves the root cause within the 1–10 minute window will prevent the
`down`-level page.

---

## Severity Levels and Required Actions

This section summarises `stalled-ingestion-severity.md` with explicit cross-references to alert
names so the two documents stay consistent.

### Mild

**Alerts:** `IndexerSyncLagHigh`  
**Trigger:** `elcarehub_sync_lag_ledgers > 100` for ≥ 2 minutes  
**User impact:** Listings, bids, and sales from the last ~8 minutes may not appear yet. No data loss.  
**On-call page?** No.  
**Expected resolution:** Automatic. The poller catches up after the transient RPC hiccup clears.  
**Verification:** `elcarehub_sync_lag_ledgers` trending down within one poll cycle (~5 s).

```bash
# Confirm lag is decreasing (run twice, 30 seconds apart)
curl -s http://localhost:4000/metrics | grep elcarehub_sync_lag_ledgers
```

**Typical cause:** Transient RPC latency spike, brief HTTP 429 from the Stellar RPC provider, or
a momentary network hiccup. The poller falls behind but resumes without intervention.

---

### Degraded

**Alerts:** `IndexerSyncLagCritical`, `IndexerStalled`  
**Triggers:**
- `elcarehub_sync_lag_ledgers > 1000` for ≥ 1 minute, OR
- `indexer_stalled == 1` for ≥ 3 minutes

**User impact:** New transactions (listings, bids, purchases) are not reflected in the UI.
Frontend shows stale marketplace state.  
**On-call page?** Yes — investigate within 15 minutes.  
**Automatic recovery?** Partial. The stall watchdog attempts up to 3 automatic poller restarts.

```bash
# Step 1: Read the health endpoint to identify which dependency is unhealthy
curl http://localhost:4000/health | jq '.checks'

# Step 2: Route to the correct runbook section
# checks.stellar_rpc.status = "down" → stalled-ingestion.md §A (RPC Failures)
# checks.database.status = "down"    → stalled-ingestion.md §B (Database Connection Issues)
# checks.sync_lag.status = "down"    → stalled-ingestion.md §C (Re-org Loop)

# Step 3: Check watchdog restart count
curl -s http://localhost:4000/metrics | grep elcarehub_poller_restart_total
# If >= 2, the next restart will exit the process — treat as Down
```

---

### Down

**Alerts:** `IndexerSyncLagSustained`, `IndexerPollerRestartHigh`  
**Triggers:**
- `elcarehub_sync_lag_ledgers > 1000` for ≥ 10 minutes, OR
- `increase(elcarehub_poller_restart_total[10m]) >= 3`

**User impact:** Effectively no new on-chain activity visible to users. All live marketplace
data is stale. If `IndexerPollerRestartHigh` fired, the process is about to exit.  
**On-call page?** Yes — immediate response required.  
**Automatic recovery?** No. Requires operator intervention.

```bash
# Step 1: Check if the process has already exited
docker compose ps indexer
# or: kubectl get pods -l app=indexer

# Step 2: If exited, check the last log lines for root cause
docker compose logs --tail=50 indexer | grep -iE 'fatal|exit|stall|restarts'

# Step 3: Restart ONLY after identifying root cause
docker compose restart indexer

# Step 4: If poller was halted by a deep reorg (halted=true in /health/details):
#   Follow stalled-ingestion.md §C (Deep Reorg — Poller Halted)
curl http://localhost:4000/health/details \
  -H "Authorization: Bearer $HEALTH_DETAILS_TOKEN" | jq '.pollerStatus'
```

---

## Failure-Mode-Specific Thresholds

The single `elcarehub_sync_lag_ledgers` metric rises regardless of which underlying component
caused the stall. The following sub-rules distinguish between failure modes so operators can
classify an incident from metrics alone without reading logs first.

### RPC Outage

| Signal | Metric / check | Threshold indicating RPC cause |
|---|---|---|
| RPC retries exhausted | `indexer_rpc_retry_exhausted_total` | Any increase — fires `RpcRetryExhausted` immediately |
| RPC rate-limited | `indexer_rpc_rate_limited_total` | Rising rate alongside lag increase |
| Health endpoint | `checks.stellar_rpc.status` | `"down"` |
| Lag growth rate | `elcarehub_sync_lag_ledgers` | Rising at ~12 ledgers/min (one full polling interval missed per second) |

**Alert that fires:** `RpcRetryExhausted` (immediate, no `for:`) + `IndexerSyncLagHigh` (2 min) → `IndexerSyncLagCritical` (1 min after crossing 1 000).  
**Runbook:** [stalled-ingestion.md §A](./stalled-ingestion.md)

---

### Single-Contract Stall

A contract-specific decode failure or schema version mismatch does not stall the entire poller —
the event is routed to dead-letter storage. The following metrics indicate a contract-scoped
problem distinct from a full ingestion stall:

| Signal | Metric | Threshold |
|---|---|---|
| Decode errors rising | `indexer_decode_errors_total` | `rate > 0.1/s` for 5 min → `HighDecodeErrorRate` |
| Unknown schema version | `indexer_unsupported_schema_version_total` | Any increase → `UnsupportedSchemaVersionSeen` (immediate) |
| Dead-letter growing | `indexer_dead_letter_pending` | `> 50` for 10 min → `DeadLetterQueueGrowing` |
| Dead-letter oldest event | `indexer_dead_letter_oldest_age_seconds` | `> 3600` → `DeadLetterOldestEventStale` (immediate) |

**Key distinction:** `indexer_stalled` will be **0** during a single-contract stall. Lag does
not rise. If `indexer_stalled == 0` and `IndexerSyncLagHigh` has not fired but dead-letter
metrics are rising, the problem is contract-scoped, not a full ingestion stall.

---

### Database Blockage

| Signal | Metric / check | Threshold |
|---|---|---|
| DB pool saturated | `indexer_db_pool_connections_used` | `> 8` for 5 min → `DbPoolConnectionsHigh` |
| Health endpoint | `checks.database.status` | `"down"` |
| Stall gauge | `indexer_stalled` | Rises to 1 within 1–2 poll cycles of DB connection failure |
| RPC errors | `indexer_rpc_retry_exhausted_total` | Remains 0 (distinguishes DB cause from RPC cause) |

**Alert sequence:** `DbPoolConnectionsHigh` (warning, 5 min) precedes `IndexerStalled` (3 min)
if pool saturation is the root cause. If `DbPoolConnectionsHigh` fired before `IndexerStalled`,
the DB is the likely culprit.  
**Runbook:** [stalled-ingestion.md §B](./stalled-ingestion.md)

---

### Reorganization Backlog

A chain reorg does not raise `elcarehub_sync_lag_ledgers` in the same pattern as an RPC outage.
Instead, the lag gauge *oscillates* as the poller rolls back and re-indexes.

| Signal | Metric | Threshold indicating reorg cause |
|---|---|---|
| Lag oscillating | `elcarehub_sync_lag_ledgers` | Spikes and drops repeatedly rather than rising monotonically |
| Poller restarts | `elcarehub_poller_restart_total` | Rising if reorg is deep (> `MAX_ROLLBACK_DEPTH`) |
| Stall gauge | `indexer_stalled` | May be 0 (shallow reorg auto-resolves) or 1 (deep reorg halts poller) |
| Health details | `pollerStatus.halted` | `true` on deep reorg halt |

**Shallow reorg (≤ 100 ledgers):** Auto-resolves within 2–3 poll cycles. `IndexerSyncLagHigh`
may fire transiently but clears before `IndexerSyncLagCritical`.

**Deep reorg (> `MAX_ROLLBACK_DEPTH`):** Poller halts. `IndexerStalled` fires within 3 minutes.
`IndexerPollerRestartHigh` fires after 3 restarts.  
**Runbook:** [stalled-ingestion.md §C](./stalled-ingestion.md)

---

## Metric Name Reference

All metric names below are confirmed present in `indexer/src/metrics.ts`. The table maps from
the name used in alert expressions to the exported constant and registration line.

| Prometheus metric name | TypeScript export | Used in alert(s) |
|---|---|---|
| `elcarehub_sync_lag_ledgers` | `syncLagLedgersGauge` | `IndexerSyncLagHigh`, `IndexerSyncLagCritical`, `IndexerSyncLagSustained` |
| `indexer_stalled` | `stalledGauge` | `IndexerStalled` |
| `elcarehub_poller_restart_total` | `pollerRestartTotal` | `IndexerPollerRestartHigh` |
| `indexer_sync_latency_ledgers` | `syncLatencyGauge` | Grafana dashboard only (legacy alias; prefer `elcarehub_sync_lag_ledgers`) |
| `indexer_latest_ledger_processed` | `latestLedgerProcessedGauge` | Grafana dashboard only |
| `indexer_rpc_retry_exhausted_total` | `rpcRetryExhaustedCounter` | `RpcRetryExhausted` |
| `indexer_rpc_rate_limited_total` | `rpcRateLimitedTotal` | No dedicated alert; monitor manually |
| `indexer_dead_letter_pending` | `deadLetterPendingGauge` | `DeadLetterQueueGrowing` |
| `indexer_dead_letter_oldest_age_seconds` | `deadLetterOldestAgeSeconds` | `DeadLetterOldestEventStale` |
| `indexer_decode_errors_total` | `decodeErrorsCounter` | `HighDecodeErrorRate` |
| `indexer_unsupported_schema_version_total` | `unsupportedSchemaVersionCounter` | `UnsupportedSchemaVersionSeen` |
| `indexer_db_pool_connections_used` | `dbPoolConnectionsUsedGauge` | `DbPoolConnectionsHigh` |
| `indexer_ledger_lag` | `ledgerLagGauge` | `IndexerLedgerLagRising`, `IndexerLedgerLagCritical` (autoscaling alerts) |

> **Legacy alias:** `indexer_sync_latency_ledgers` exists on older indexer builds. Both names are
> registered. Alert rules target the canonical `elcarehub_sync_lag_ledgers`. If a Grafana panel
> shows no data for `elcarehub_sync_lag_ledgers`, check whether the running build predates the
> alias.

---

## Escalation Thresholds by Alert Name

Operators can use this table to classify and escalate an incident from metric values alone,
without reading logs.

| `ingestion_severity` label | Alert that sets it | PagerDuty page? | Action within |
|---|---|---|---|
| `mild` | `IndexerSyncLagHigh` | No | Monitor; expect auto-resolution |
| `degraded` | `IndexerSyncLagCritical` | Yes | 15 minutes |
| `degraded` | `IndexerStalled` | Yes | 15 minutes |
| `down` | `IndexerSyncLagSustained` | Yes | Immediate |
| `down` | `IndexerPollerRestartHigh` | Yes | Immediate |

---

## Consistency Checklist

When any threshold is changed, update **all four** of the following in the same PR:

- [ ] `indexer/prometheus-alerts.yml` — `expr:` and `for:` fields
- [ ] `docs/runbooks/stalled-ingestion-severity.md` — Thresholds Summary table
- [ ] `docs/runbooks/stalled-ingestion.md` — Prevention § alert thresholds
- [ ] This document — Alert Threshold Table

Reviewers: reject PRs that change a threshold in one place but not the others.

---

## Related Documents

| Document | Relationship |
|---|---|
| [stalled-ingestion.md](./stalled-ingestion.md) | Full diagnosis and recovery procedures (Sections A, B, C) |
| [stalled-ingestion-severity.md](./stalled-ingestion-severity.md) | Severity model with operator decision tree |
| [observability-alerts.md](./observability-alerts.md) | Per-alert response procedures for all 14+ alerts |
| [rpc-fallback-activation.md](./rpc-fallback-activation.md) | Switching to a backup RPC endpoint |
| [reorganization.md](./reorganization.md) | Deep reorg recovery (Section C of stalled-ingestion.md links here) |
| `indexer/prometheus-alerts.yml` | Authoritative alert rule definitions |
| `indexer/src/metrics.ts` | Metric name and type registrations |
