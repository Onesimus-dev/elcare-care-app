# Runbook: Chain Reorganization

**Owner:** Backend Lead · escalation → DevOps → CTO  
**Dependencies:** Stellar RPC endpoint, PostgreSQL (`SyncState`, `LedgerCheckpoint`, `MarketplaceEvent` tables), Redis  
**Triggers:** Log lines `Chain re-org detected` / `pollContract: reorg detected` / `Reorg: rolling back` / `CRITICAL: Re-org depth exceeds MAX_ROLLBACK_DEPTH — halting poller`; SSE frames `REORG` / `CRITICAL_REORG`; `indexer_ledger_gaps_created_total{source="reorg"}` increasing  
**Expected state:** No re-org log lines; `indexer_open_ledger_gaps{source="reorg"} == 0`; `SyncState.lastLedger` advancing monotonically  
**Recovery objective (RTO):** < 5 minutes for shallow (≤ 100 ledgers, auto-recovered); < 60 minutes for deep reorg requiring manual rollback

**Incident Type:** Stellar ledger reorg detected; indexer rolled back events  
**Severity:** MEDIUM for shallow (< 10 ledgers) / HIGH for deep (> 100 ledgers)

---

## Detection

### Automatic Signals
- Logs: `Chain re-org detected` (shared-cursor hash mismatch, logged with `ledger`, `dbHash`, `networkHash`)
- Logs: `pollContract: reorg detected` (per-contract cursor hash mismatch)
- Logs: `Reorg: rolling back` → `Reorg: rollback complete` (with `resumeFromLedger`, `durationSeconds`)
- Logs: `CRITICAL: Re-org depth exceeds MAX_ROLLBACK_DEPTH — halting poller` (deep reorg only)
- SSE: `REORG` / `REORG_ENTITY` frames (shallow rollback); `CRITICAL_REORG` (deep reorg halt)
- Prometheus: `indexer_ledger_gaps_created_total{source="reorg"}` increasing; `indexer_recovery_mode == 3` (`reorg_rollback`) or `== 4` (`halted`)
- Prometheus: `indexer_stalled` gauge == 1 (deep reorg halts ledger progress)

See [`reorg-confirmation-windows.md`](./reorg-confirmation-windows.md) for the
confirmation model, state classification, and the full metrics/records
verification set.

### Operator Diagnostic
```bash
# Check for active reorg signals in logs
docker compose logs --tail=200 indexer | grep -iE 'reorg|mismatch|rollback|hash'

# Query database for LedgerGap rows created by reorg
psql "$DATABASE_URL" -c "
  SELECT id, \"fromLedger\", \"toLedger\", source, status, \"createdAt\"
  FROM \"LedgerGap\"
  WHERE source = 'reorg'
  ORDER BY \"createdAt\" DESC
  LIMIT 20;
"

# Check whether poller is halted
curl http://localhost:4000/health/details \
  -H "Authorization: Bearer $HEALTH_DETAILS_TOKEN"
```

---

## Classifying the Reorg

| Depth | Auto-Recovery | Operator Action |
|---|---|---|
| 1–10 ledgers | ✅ Automatic | Monitor only |
| 11–100 ledgers | ✅ Automatic, may take extra cycles | Verify `LedgerGap` repaired |
| > 100 ledgers | ❌ Poller halts (`REORG_HALT_ON_DEEP=true`) | Manual recovery — see Section B |

---

## A. Shallow Reorg (1–100 Ledgers)

### Containment

**DO:**
- ✅ Allow auto-recovery to complete (typically resolves in < 60 seconds)
- ✅ Watch logs for `Reorg: rollback complete` (with `resumeFromLedger`)
- ✅ Monitor `indexer_recovery_mode` — returns to `0` (sync); open-gap gauges return to 0 after repair

**DO NOT:**
- ❌ Restart the indexer mid-rollback — risks partial rollback
- ❌ Delete database rows while the poller is running

### Monitoring Auto-Recovery
```bash
# Watch rollback progress
docker compose logs -f indexer | grep -E 'reorg|rollback|resuming'

# Expected log sequence (structured logger fields abbreviated):
# [warn] Chain re-org detected {ledger: 145020, dbHash: a1b2c3..., networkHash: d4e5f6...}
# [info] recovery-fsm: transition {from: "sync", to: "reorg_rollback"}
# [warn] Reorg: rolling back {safeAtLedger: 145015}
# [info] reorg: domain rollback complete {safeAtLedger, affectedListings, affectedAuctions, affectedOffers}
# [info] Reorg: rollback complete {resumeFromLedger: 145016, durationSeconds: 0.412}
# [info] reorg: emitting SSE correction event {safeLedger: 145015}
# [info] recovery-fsm: transition {from: "reorg_rollback", to: "sync"}
```

### Verify No Data Loss
```bash
# Confirm gap row moved to "Repaired" (if gap-repair is enabled)
psql "$DATABASE_URL" -c "
  SELECT status, COUNT(*) FROM \"LedgerGap\"
  WHERE source = 'reorg' GROUP BY status;
"
# Expected: All rows show "Repaired"

# Check MarketplaceEvent for gaps in ledger sequence
psql "$DATABASE_URL" -c "
  SELECT \"ledgerSequence\", COUNT(*) as events
  FROM \"MarketplaceEvent\"
  WHERE \"ledgerSequence\" > (
    SELECT MAX(\"lastLedger\") - 200 FROM \"SyncState\"
  )
  GROUP BY \"ledgerSequence\"
  ORDER BY \"ledgerSequence\";
"
```

**Verification:** `indexer_open_ledger_gaps` = 0; no further reorg messages in logs.

---

## B. Deep Reorg (> 100 Ledgers — Poller Halted)

### Containment and User Impact Assessment

**Data safety:** Events beyond the reorg point are provisional (`confirmed=false`) and will be rolled back. Users who received confirmed sale notifications may need to be re-notified. Funds in escrow remain safe — smart contract state is the source of truth.

**Safe actions:**
- ✅ Pause the smart contract to prevent new transactions during recovery
- ✅ Notify users that the marketplace is in maintenance mode
- ✅ Preserve current database state for audit (before rollback)

```bash
# Pause the contract while investigating (optional, precautionary)
stellar contract invoke \
  --id "$MARKETPLACE_CONTRACT_ID" \
  --source "$ADMIN_SECRET" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- admin_pause \
  --admin "$ADMIN_PUBLIC"
```

### Recovery Steps

**Step 1: Identify the fork point**
```bash
# Find the last ledger where indexer hash matches network hash
# Start from current SyncState lastLedger and walk back
CURRENT_LEDGER=$(psql "$DATABASE_URL" -tAc "SELECT \"lastLedger\" FROM \"SyncState\" WHERE id = 1")

# Test ledgers walking backwards
for LEDGER in $(seq $CURRENT_LEDGER -1 $((CURRENT_LEDGER - 200))); do
  STORED_HASH=$(psql "$DATABASE_URL" -tAc "
    SELECT \"ledgerHash\" FROM \"LedgerCheckpoint\"
    WHERE \"windowEnd\" = $LEDGER AND status = 'committed'
    LIMIT 1
  ")
  NETWORK_HASH=$(stellar rpc --rpc-url $STELLAR_RPC_URL getLedger --sequence $LEDGER | jq -r '.hash')
  if [ "$STORED_HASH" = "$NETWORK_HASH" ]; then
    echo "Safe checkpoint found at ledger $LEDGER"
    SAFE_LEDGER=$LEDGER
    SAFE_HASH=$NETWORK_HASH
    break
  fi
done
```

**Step 2: Backup and rollback database**
```bash
# Create snapshot BEFORE rollback (for audit)
pg_dump "$DATABASE_URL" -f "/tmp/pre-reorg-rollback-$(date +%Y%m%d-%H%M%S).sql"

# Rollback events and state beyond safe point
psql "$DATABASE_URL" -c "
BEGIN;

-- Hard-delete unconfirmed events past the safe ledger
DELETE FROM \"MarketplaceEvent\"
WHERE \"ledgerSequence\" > $SAFE_LEDGER
  AND confirmed = false;

-- Reset listings/auctions/offers if their updatedAtLedger is beyond safe point
-- (Only status changes — do NOT delete user-created records)
-- Verify each change manually before committing

-- Update SyncState cursor
UPDATE \"SyncState\"
SET \"lastLedger\" = $SAFE_LEDGER,
    \"lastLedgerHash\" = '$SAFE_HASH',
    \"updatedAt\" = NOW()
WHERE id = 1;

-- Update TrackedContract cursors
UPDATE \"TrackedContract\"
SET \"lastLedger\" = $SAFE_LEDGER,
    \"lastLedgerHash\" = '$SAFE_HASH',
    \"updatedAt\" = NOW()
WHERE \"lastLedger\" > $SAFE_LEDGER;

-- Mark checkpoints beyond safe point as failed
UPDATE \"LedgerCheckpoint\"
SET status = 'failed', error = 'deep_reorg_rollback'
WHERE \"windowEnd\" > $SAFE_LEDGER;

COMMIT;
"
```

**Step 3: Resume the poller**

> ⚠️ The poller code and halt messages reference `POST /admin/reorg-recovery`,
> but **no such route is registered in `indexer/src/api/routes.ts`** in this
> version — there is no API resume path. The halt flag lives in process memory
> only, so the supported resume procedure is:

1. Confirm the Step 2 transaction committed (`SyncState.lastLedger ==
   $SAFE_LEDGER`).
2. Restart the indexer process (deployment restart). On startup the poller
   replays any incomplete `LedgerCheckpoint` windows idempotently (eventHash
   uniqueness) and resumes polling from the reset cursors.
3. Do **not** restart before the rollback commits — a restart alone clears the
   halt flag without rolling anything back and the divergent history stays
   indexed.

Also purge derived caches for the affected range per
[`stale-cache-diagnostic.md`](./stale-cache-diagnostic.md) (the automatic
shallow-rollback cache purge does not run on the manual path), and record the
rollback in the incident ticket.

**Step 4: Re-index affected ledger range**
```bash
# If GAP_REPAIR_ENABLED=true, the gap worker handles this automatically
# Otherwise, run manual backfill
cd indexer
npm run backfill -- \
  --start=$SAFE_LEDGER \
  --end=$(stellar rpc --rpc-url $STELLAR_RPC_URL getLatestLedger | jq '.sequence') \
  --rpc=$STELLAR_RPC_URL
```

**Step 5: Unpause and verify**
```bash
# Only unpause after confirming sync state is healthy
stellar contract invoke \
  --id "$MARKETPLACE_CONTRACT_ID" \
  --source "$ADMIN_SECRET" \
  --rpc-url "$STELLAR_RPC_URL" \
  --network-passphrase "$STELLAR_NETWORK_PASSPHRASE" \
  -- admin_unpause \
  --admin "$ADMIN_PUBLIC"

# Verify readiness
curl http://localhost:4000/readyz
# Expected: 200 {"ready": true}
```

---

## Distinguishing Stale vs Reverted Data

| Data State | Description | User Visibility |
|---|---|---|
| **Confirmed** | `confirmed=true`, ledger depth >= `CONFIRMATION_DEPTH` | Shown normally |
| **Provisional** | `confirmed=false`, within confirmation window | Shown with "pending" label |
| **Reverted** | Deleted post-reorg | No longer shown |

To determine whether data is stale vs missing vs reverted:

```bash
# Is the listing visible to the indexer at all?
psql "$DATABASE_URL" -c "
  SELECT l.\"listingId\", l.status, l.\"updatedAtLedger\",
         me.\"ledgerSequence\", me.confirmed, me.\"eventType\"
  FROM \"Listing\" l
  LEFT JOIN \"MarketplaceEvent\" me ON me.\"listingId\" = l.\"listingId\"
  WHERE l.\"listingId\" = $LISTING_ID
  ORDER BY me.\"ledgerSequence\" DESC;
"

# Cross-check with on-chain state
stellar contract invoke \
  --id $MARKETPLACE_CONTRACT_ID \
  --rpc-url $STELLAR_RPC_URL \
  -- get_listing \
  --listing_id $LISTING_ID
```

---

## Re-org Recovery Verification Worksheet

This worksheet provides a repeatable, step-by-step checklist for on-call operators during and after a chain reorganization.
All pre- and post-recovery queries are strictly **read-only** (`[READ-ONLY]`) to avoid mutating database state during verification.

### Pre-Rollback Impact Assessment [READ-ONLY]

1. **Verify Sync Tip and Chain Head [READ-ONLY]:**
   ```bash
   # Check current database sync cursor
   psql "$DATABASE_URL" -c "
     SELECT \"lastLedger\", \"lastLedgerHash\", \"updatedAt\"
     FROM \"SyncState\" LIMIT 1;
   "

   # Query Stellar RPC latest ledger sequence
   curl -s -X POST "$STELLAR_RPC_URL" \
     -H "Content-Type: application/json" \
     -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' | jq '.result.sequence'
   ```

2. **Audit Unconfirmed Events in Invalidation Window [READ-ONLY]:**
   ```bash
   # Count unconfirmed and provisional events above safe ledger checkpoint ($SAFE_LEDGER)
   psql "$DATABASE_URL" -c "
     SELECT \"ledgerSequence\", count(*), confirmed
     FROM \"MarketplaceEvent\"
     WHERE \"ledgerSequence\" > $SAFE_LEDGER
     GROUP BY \"ledgerSequence\", confirmed
     ORDER BY \"ledgerSequence\" DESC;
   "
   ```

3. **Check Open Ledger Gaps and Dead-Letter Backlog [READ-ONLY]:**
   ```bash
   # Verify ledger gaps flagged by reorg
   psql "$DATABASE_URL" -c "
     SELECT id, \"fromLedger\", \"toLedger\", source, status, \"createdAt\"
     FROM \"LedgerGap\"
     WHERE source = 'reorg'
     ORDER BY \"createdAt\" DESC LIMIT 10;
   "

   # Check if any dead letters occurred during the reorg event
   psql "$DATABASE_URL" -c "
     SELECT count(*), status
     FROM \"DeadLetterEvent\"
     WHERE \"ledgerSequence\" > $SAFE_LEDGER
     GROUP BY status;
   "
   ```

---

### Post-Rollback & Cache Invalidation Verification [READ-ONLY]

1. **Verify Ledger Cursor Rollback [READ-ONLY]:**
   ```bash
   # Verify lastLedger has rolled back to <= $SAFE_LEDGER
   psql "$DATABASE_URL" -c "
     SELECT \"lastLedger\", \"lastLedgerHash\", \"updatedAt\"
     FROM \"SyncState\" LIMIT 1;
   "
   ```

2. **Verify Purge of Invalidated Provisional Rows [READ-ONLY]:**
   ```bash
   # Ensure zero unconfirmed rows remain above the safe ledger
   psql "$DATABASE_URL" -c "
     SELECT count(*) AS orphaned_events
     FROM \"MarketplaceEvent\"
     WHERE \"ledgerSequence\" > $SAFE_LEDGER
       AND confirmed = false;
   "
   # Expected result: 0
   ```

3. **Verify Redis Cache Invalidation [READ-ONLY]:**
   ```bash
   # Inspect Redis keys for listings invalidated in the rollback window
   redis-cli -u "$REDIS_URL" KEYS "listing:*" | head -n 20

   # Verify TTL or check that cached records reflect current on-chain state
   redis-cli -u "$REDIS_URL" GET "listing:$LISTING_ID"
   ```

---

### Sync Resumption & Health Verification [READ-ONLY]

1. **Monitor Monotonic Sync Resumption [READ-ONLY]:**
   ```bash
   # Run twice with a 10s gap to verify lastLedger is advancing
   psql "$DATABASE_URL" -c "SELECT \"lastLedger\", \"updatedAt\" FROM \"SyncState\";"
   sleep 10
   psql "$DATABASE_URL" -c "SELECT \"lastLedger\", \"updatedAt\" FROM \"SyncState\";"
   ```

2. **Verify Prometheus Reorg & Stalled Metrics [READ-ONLY]:**
   ```bash
   curl -s http://localhost:4000/metrics | grep -E 'indexer_stalled|indexer_open_ledger_gaps|indexer_last_ledger_sequence'
   # Expected:
   # indexer_stalled 0
   # indexer_open_ledger_gaps{source="reorg"} 0
   ```

3. **Verify Indexer Health & Readiness [READ-ONLY]:**
   ```bash
   curl -s http://localhost:4000/health
   # Expected: {"status":"healthy"}

   curl -s http://localhost:4000/readyz
   # Expected: {"ready":true}
   ```

---

### Operator Verification Worksheet Table

| Check # | Verification Item | Target Command / Metric | Expected Outcome | Operator Sign-Off |
|---|---|---|---|---|
| **1** | Safe Ledger Boundary | `SyncState.lastLedger` vs Network Tip | `lastLedger <= $SAFE_LEDGER` | `[  ]` Passed |
| **2** | Orphan Event Cleanup | `SELECT count(*) WHERE ledger > safe AND confirmed = false` | Exactly `0` | `[  ]` Passed |
| **3** | Ledger Gap Status | `SELECT count(*) FROM "LedgerGap" WHERE status != 'Repaired'` | Exactly `0` | `[  ]` Passed |
| **4** | Redis Cache Invalidation | `redis-cli GET "listing:$ID"` | Cache purged or re-warmed | `[  ]` Passed |
| **5** | Poller Resumption | Check successive `SyncState.lastLedger` | Advancing monotonically | `[  ]` Passed |
| **6** | Metrics Normalization | `indexer_stalled` gauge | Equals `0` | `[  ]` Passed |
| **7** | Service Readiness | `GET /readyz` | HTTP 200 `{"ready":true}` | `[  ]` Passed |

---

### Operator Notes: Review and Revert Procedures

#### Review Procedure
1. Confirm that all 7 items in the Verification Worksheet Table have been verified and signed off.
2. Confirm no raw credentials, private keys, or PII are logged in the incident record.
3. Attach the read-only command output to the incident post-mortem ticket.

#### Revert Procedure
If post-rollback sync fails or points to an invalid fork:
1. Stop the indexer poller:
   ```bash
   docker compose stop indexer
   ```
2. Reset `SyncState` back to an earlier verified checkpoint:
   ```sql
   UPDATE "SyncState"
   SET "lastLedger" = $CHECKPOINT_LEDGER,
       "lastLedgerHash" = '$CHECKPOINT_HASH',
       "updatedAt" = NOW();
   ```
3. Flush transient Redis read caches:
   ```bash
   redis-cli -u "$REDIS_URL" FLUSHDB
   ```
4. Restart indexer in read-only audit mode or resume poller:
   ```bash
   docker compose start indexer
   ```

---

## Communication

### During Recovery
```
[Status Page Update]
ElcareHub is undergoing maintenance due to a Stellar network reorganization.
No user funds are at risk. The marketplace is temporarily paused to ensure
data consistency. We expect to restore service within 30-60 minutes.
```

### After Recovery
```
[Status Page Update]
Service has been restored. All data is synchronized with the Stellar network.
If you submitted a transaction during the maintenance window, please verify its
status in your wallet. Contact support@elcarehub.xyz if you see discrepancies.
```

---

## Prohibited Actions During Recovery

- ❌ **Do not run `migrate`** or apply database schema changes during reorg recovery
- ❌ **Do not delete confirmed events** (confirmed=true) — they represent valid historical state
- ❌ **Do not restart the indexer without completing the cursor reset** — will replay from wrong state
- ❌ **Do not update SyncState.lastLedger forward** — only backward to safe checkpoint

---

## Post-Incident Review Template

```markdown
## Incident: Chain Reorg — [Date]

**Depth:** [N] ledgers  
**Duration:** [start] to [resolution]
**Affected items:** [X] events rolled back, [Y] listings/auctions affected

**Timeline:**
- T+0: Re-org detected at ledger N
- T+Xm: Depth confirmed as [shallow/deep]
- T+Ym: Safe checkpoint identified at ledger M
- T+Zm: Database rolled back; poller restarted

**User Impact:** [N] users may have seen provisional data that was reverted

**Action Items:**
- [ ] Notify affected users of any confirmed transactions that changed status
- [ ] Enable gap-repair worker (GAP_REPAIR_ENABLED=true)
- [ ] Consider reducing CONFIRMATION_DEPTH from 10 to lower value
```

---

## Owner & Contacts

| Role | Contact | Escalation |
|---|---|---|
| **Primary:** Backend Lead | backend-lead@elcarehub.xyz | Slack #incidents |
| **Secondary:** DevOps | ops@elcarehub.xyz | Phone (urgent) |
| **Escalation:** CTO | cto@elcarehub.xyz | After 60min unresolved |

---

## Related Runbooks

- [Stalled Ingestion](./stalled-ingestion.md)
- [Database Outage](./database-outage.md)
