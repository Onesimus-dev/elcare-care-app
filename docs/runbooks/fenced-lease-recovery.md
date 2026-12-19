# Fenced Lease Recovery Runbook

This runbook explains how the indexer coordinates a single active writer using a fenced lease, how to identify the current lease owner, how to determine whether a process has been fenced, and how to safely recover from a stale or split lease without deleting unrelated state.

It is based on `fenced-lease.ts`, `coordination/lease.ts`, and the existing lease/coordination tests.

---

## 1. Background: How the Fenced Lease Works

### 1.1 Lease acquisition

The indexer uses a lease stored in Redis (see `coordination/lease.ts`) to elect a single active writer.

- A process attempts to acquire the lease by performing an atomic Redis operation (typically `SET key value NX PX <ttl>` or an equivalent Lua script) so that only one instance can hold the lease at a time.
- The lease value contains an owner identifier (instance/host/process ID) and a monotonically increasing **fencing token**.
- Acquisition succeeds only if the lease is absent or expired. If another instance holds a valid lease, acquisition fails and the process must not write.
- On successful acquisition, the process records its ownership (owner ID + token) and begins renewing the lease.

### 1.2 Fencing token behavior

The fencing token is the core safety mechanism (see `fenced-lease.ts`):

- Every new lease acquisition increments the token. Tokens are strictly increasing.
- All writes performed by the active writer must be accompanied by its current token.
- Downstream stores (PostgreSQL `WorkerLease` rows, and any write path guarded by fencing) reject writes whose token is **older** than the token already recorded for that lease.
- A rejected write raises a **`StaleWriterError`** (fenced rejection). This is the signal that a process has lost ownership and must stop writing.
- Because tokens only increase, a paused/partitioned old owner that wakes up with an old token cannot overwrite state written by the newer owner — this is what prevents split-brain corruption.

### 1.3 Expiration and renewal

- The lease has a TTL. The active writer must renew it before expiry (heartbeat/renew loop in `coordination/lease.ts`).
- Renewal is conditional: it succeeds only if the caller still owns the lease with the expected token. If renewal fails (lease expired or taken over), the process is fenced and must stop.
- If the active writer crashes or is partitioned, the lease expires after the TTL, allowing another instance to acquire it with a **higher** token.
- Renewal failures and lost leases should be treated as fatal for the writer role: stop writing, log, and exit or re-enter standby.

### 1.4 Split-brain risk

Split-brain occurs when two instances both believe they are the active writer. Causes include:

- Clock skew or long GC pauses causing a lease to expire while the old owner still thinks it is valid.
- Network partitions between the indexer and Redis.
- Manual intervention (e.g., deleting the lease key while an old writer is still running).

The fencing token is the defense: even if two processes briefly believe they are active, only the one with the highest token can commit writes. The older writer will receive `StaleWriterError` and must halt. **Never disable fencing or bypass token checks during recovery.**

---

## 2. Safe Read-Only Checks

All checks below are **read-only**. Do not delete or modify lease keys or `WorkerLease` rows until you have completed the diagnosis in Section 3.

### 2.1 Redis: identify the current lease owner and token

Use read-only commands. Replace `<lease-key>` with the configured lease key (see configuration / startup report).

```bash
# Inspect the lease value (owner + token) and remaining TTL
redis-cli GET <lease-key>
redis-cli PTTL <lease-key>

# If the lease is stored as a hash, inspect fields instead:
redis-cli HGETALL <lease-key>
redis-cli PTTL <lease-key>
```

Interpretation:

- `GET` returns the serialized lease (owner ID and fencing token). Record the **token**.
- `PTTL` returns remaining milliseconds. `-1` means no expiry (unexpected — investigate), `-2` means the key does not exist (no active lease).
- If the key is absent, no instance currently holds the lease; the next instance to start will acquire it.

> Do **not** run `DEL`, `UNLINK`, or `SET` on the lease key during diagnosis. Deleting the key while an old writer is alive is a common cause of split-brain.

### 2.2 PostgreSQL: inspect `WorkerLease` rows

The database records the authoritative fencing state. Query read-only:

```sql
-- List all worker lease rows with owner and token
SELECT *
FROM "WorkerLease"
ORDER BY "updatedAt" DESC;

-- Focus on the columns that matter for fencing
SELECT id, "ownerId", "fencingToken", "expiresAt", "updatedAt"
FROM "WorkerLease"
ORDER BY "fencingToken" DESC;
```

(Adjust column names to match your schema/migration; the key fields are the owner identifier, the fencing token, and the expiry/updated timestamps.)

Interpretation:

- The row with the **highest `fencingToken`** is the current authoritative writer.
- Compare this token with the token in Redis (`GET <lease-key>`). They should match for a healthy single writer.
- If the DB token is **higher** than the Redis token, a newer owner has already committed writes; any process holding the lower Redis token is stale and must be fenced.
- If the Redis token is **higher** than the DB token, the new owner has acquired the lease but has not yet committed; this is normal during handover.

### 2.3 Determine whether a process is fenced

A process is fenced if any of the following are true:

1. Its in-memory token is **lower** than the highest `fencingToken` in `WorkerLease`.
2. It is receiving `StaleWriterError` / fenced rejections on write attempts.
3. Its lease renewal is failing (lease expired or owned by another instance).
4. The Redis lease value shows a different owner/token than the process believes it holds.

Check metrics and logs:

- **Fenced rejection metric**: look for the counter incremented on `StaleWriterError` (e.g., `indexer_writer_fenced_total` / `stale_writer_rejections_total` — use the exact metric name from your metrics registry). A rising value indicates a process is being fenced.
- **Lease renewal failures**: metric/log for failed renewals (e.g., `indexer_lease_renew_failures_total`).
- **Lease ownership gauge**: metric indicating whether this instance currently holds the lease (e.g., `indexer_lease_held` = 1/0).
- **Logs**: search for `StaleWriterError`, "fenced", "lease lost", "renew failed".

Check the **startup report** fields emitted by the indexer at boot, which typically include:

- `instanceId` / `ownerId`
- `leaseKey`
- `fencingToken` (initial token observed/acquired)
- `leaseAcquired` (boolean)
- `role` (active writer vs standby)

Use these to correlate a running process with the owner/token seen in Redis and PostgreSQL.

---

## 3. Recovery Procedure: Restore Exactly One Active Writer

Goal: end with **exactly one** active writer holding the highest fencing token, with no unrelated state deleted.

### Step 1 — Identify all candidate writers

- List running indexer instances (deployment/pods/processes).
- For each, capture its startup report (`instanceId`, `fencingToken`, `leaseAcquired`) and current logs/metrics.
- Record the Redis lease owner/token (Section 2.1) and the highest `WorkerLease` token (Section 2.2).

### Step 2 — Confirm the authoritative owner

- The authoritative writer is the one whose token matches the **highest `fencingToken`** in `WorkerLease` and the current Redis lease value.
- If Redis and PostgreSQL agree on a single owner/token, and that process is healthy and renewing, **no recovery is needed** — stop here.

### Step 3 — Fence stale writers

For any process whose token is lower than the authoritative token, or that is logging `StaleWriterError` / renewal failures:

- Confirm it is fenced (Section 2.3). It should already be refusing writes.
- If it is still attempting writes, **stop that process** (scale down / terminate the specific instance). Do not delete shared state.
- Do **not** delete the Redis lease key to "force" a takeover — let the lease expire naturally or let the authoritative owner renew it.

### Step 4 — Handle a stale/expired lease

If no healthy owner exists (e.g., the previous owner crashed and the lease is stale):

1. Confirm the Redis lease is expired or absent (`PTTL` returns `-2`, or the owner process is confirmed dead).
2. Confirm no process is actively writing with the old token (check `StaleWriterError` metrics and logs; ensure old instances are stopped).
3. Allow a single standby instance to acquire the lease. It will receive a **higher** fencing token automatically.
4. Verify the new owner:
   - Redis `GET <lease-key>` shows the new owner and higher token.
   - `WorkerLease` shows the same higher token.
   - The new instance's startup report / metrics show `leaseAcquired = true` and `indexer_lease_held = 1`.

> Only if the lease is stuck (e.g., a dead owner's key with a very long TTL and no renewal) should you consider waiting for TTL expiry. As a last resort, an operator may delete **only** the specific lease key after confirming the old owner is dead — never delete `WorkerLease` rows or other state. Prefer letting TTL expire.

### Step 5 — Verify single active writer

- Exactly one instance reports `leaseAcquired = true` / `indexer_lease_held = 1`.
- Redis lease token == highest `WorkerLease` token == the active instance's token.
- Fenced rejection metric (`StaleWriterError`) is flat (no new rejections).
- Lease renewal is succeeding (no renewal-failure metric increase).
- Writes are progressing (indexer lag/throughput metrics normal).

### Step 6 — Clean up

- Scale down any remaining standby or stale instances that are not the active writer.
- Do **not** delete unrelated Redis keys, `WorkerLease` history, or indexer state.
- Record the incident: old token, new token, owner IDs, and timeline.

---

## 4. Quick Reference

| Check | Command / Signal | Healthy Value |
|---|---|---|
| Lease owner & token (Redis) | `redis-cli GET <lease-key>` | Matches active owner |
| Lease TTL (Redis) | `redis-cli PTTL <lease-key>` | Positive, being renewed |
| Authoritative token (DB) | `SELECT ... FROM "WorkerLease" ORDER BY "fencingToken" DESC` | Matches Redis token |
| Fenced rejections | `StaleWriterError` metric / logs | Flat / zero |
| Lease held | `indexer_lease_held` gauge | `1` on exactly one instance |
| Renewal failures | renewal-failure metric / logs | Zero |
| Startup report | `instanceId`, `fencingToken`, `leaseAcquired`, `role` | One active writer |

**Golden rules:**

- Never disable fencing or bypass token checks.
- Never delete the Redis lease key while an old writer may still be alive.
- Never delete `WorkerLease` rows or unrelated state during recovery.
- The highest fencing token always wins; lower-token writers must stop.