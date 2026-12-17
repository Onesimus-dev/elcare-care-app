# Gap Repair — Operational Summary

**Owner:** `@org/backend-lead-indexer`  
**Code:** `indexer/src/gap-repair.ts`, `indexer/src/backfill.ts`  
**Full runbook:** [`docs/runbooks/gap-repair.md`](../runbooks/gap-repair.md)  
**Related:** [Backfill job status](../runbooks/backfill-job-status.md), [Stalled ingestion](../runbooks/stalled-ingestion.md), [Re-organization](../runbooks/reorganization.md)

---

## What gap repair does

A **ledger gap** is a range of on-chain ledgers that the live poller skipped, lost to a re-org, or that an operator queued for explicit backfill. The gap repair worker (`gap-repair.ts`) claims an open gap, runs a `BackfillJob` over that ledger range against an archival RPC endpoint, writes the resulting events and domain projections (listings, auctions, offers, bids), then marks the gap `Repaired` or `Failed`.

Each gap passes through exactly this lifecycle:

```
Open  →  Repairing  →  Repaired
                 └──→  Failed
```

The claim step uses a compare-and-swap (`Open → Repairing`) so two workers cannot process the same gap at the same time.

---

## When to enable gap repair

Enable the embedded worker (`GAP_REPAIR_ENABLED=true`) when:

- The indexer is healthy and the poller is running normally (not halted for a re-org).
- An archival RPC is configured and confirmed to serve the ledger range being repaired — check the startup config report for the `archivalRpc` field.
- No other backfill or repair job is already running against the same range. Use `GET /sync/jobs?status=Running` to verify; `/backfill/status` only reports the current process and is insufficient on its own.
- The archival RPC is on the same Stellar network as the indexer. A mainnet indexer pointed at a testnet archival RPC will ingest wrong events silently.

Do not enable gap repair while a re-org is unresolved. Follow `reorganization.md` first, then enable repair once the poller is back on a stable chain tip.

---

## When to disable gap repair

Disable the worker (`GAP_REPAIR_ENABLED=false` and restart) when:

- You need to run a manual single-gap repair with `npm run cli -- gaps repair --gap=<id>`. The embedded worker and the CLI command both write to the same `LedgerGap` and `BackfillJob` rows; running them concurrently against the same gap can produce duplicate work and advisory-lock contention.
- The archival RPC is unavailable or rate-limited. Repair will retry up to `GAP_REPAIR_MAX_RETRIES` (default 3) times and then mark the gap `Failed`. Leaving the worker running against a broken RPC fills logs without making progress.
- Database write capacity is constrained. Each repair batch holds a write transaction; concurrent repair and live polling increases lock pressure.

---

## Ledger range limits

There is no hard ledger-count ceiling enforced by the code. In practice:

- The worker processes gaps in batches of `GAP_REPAIR_BATCH_SIZE` ledgers (default 5,000) per backfill step.
- Very large gaps (over ~500,000 ledgers) will run for hours. Schedule them off-peak and monitor `indexer_gap_repair_duration_seconds`.
- The archival RPC must hold history back to `fromLedger`. If it does not, the repair fails immediately. Confirm the RPC's history depth before starting.
- Overlapping open gaps are safe to repair sequentially — event inserts are idempotent (deduplicated by `eventHash`). Repairing them simultaneously wastes RPC calls.

---

## Dead-letter interactions

Batches inside a backfill job that fail processing are logged as `backfill: batch failed (will retry on resume)` but do **not** fail the job. The job completes, and the gap is marked `Repaired` even though some ledger windows were skipped. This is a known code defect tracked with `@org/backend-lead-indexer`.

After any repair, search the logs for `backfill: batch failed` with the relevant `jobId`. If that log line appears:

1. The gap status shows `Repaired` but coverage is incomplete.
2. Create a fresh backfill over the failed ledger window using `npm run backfill -- --start=<fromLedger> --end=<toLedger>`. Inserts are idempotent, so running the range again is safe.
3. Confirm coverage by running the event-coverage query in [backfill-job-status.md §5](../runbooks/backfill-job-status.md#5-read-only-diagnostic-queries).

Events that fail processing are not moved to a separate dead-letter store — there is no dead-letter queue for gap repair batches. The only recovery path is re-running the backfill over the affected range.

---

## Backfill safety

Backfill writes are safe to replay:

- Event rows are deduplicated by `eventHash` — inserting the same event twice is a no-op.
- Domain projections (listings, auctions, offers) are derived from events using the same idempotent event-processing logic as the live poller.
- `SyncState` is advanced only when the backfill cursor is **ahead** of the live cursor. If the gap falls entirely below the current ledger tip, `SyncState` is left untouched.
- Each batch's events and checkpoint commit together in a single database transaction. Stopping the process (SIGTERM) between batches leaves no partial state — the next run picks up from the last successful checkpoint.

Backfill does **not** emit SSE frames for the events it writes. Connected clients only see the result of a repair after their next REST poll.

---

## Metrics to watch during repair

| Metric | What it tells you |
|---|---|
| `indexer_gap_repair_started_total` | Increments once per gap when a claim succeeds |
| `indexer_gap_repair_completed_total` | Increments when a gap transitions to `Repaired` |
| `indexer_gap_repair_failed_total` | Increments when a gap transitions to `Failed` |
| `indexer_gap_repair_duration_seconds` | Histogram of wall-clock time per gap repair |
| `indexer_open_ledger_gaps` / `indexer_open_gaps_count` | Should fall as gaps are repaired; refreshed each worker cycle |
| `indexer_backfill_jobs_total{status}` | Tracks the underlying `BackfillJob` state |
| `indexer_recovery_mode` | Moves to `gap_repair` during repair and back to normal after |
| `indexer_backfill_lock_contentions_total` | Increments if two workers compete for the same advisory lock |

A repair that runs for more than a few minutes without incrementing `indexer_gap_repair_completed_total` or `indexer_gap_repair_failed_total` may be stuck. Check for advisory lock contention and confirm the archival RPC is responding.

Read metrics with:

```bash
curl -s "$INDEXER_URL/metrics" | grep -E '^indexer_(gap_repair|open_ledger_gaps|open_gaps|backfill)'
```

---

## Escalation

Escalate to the Security Lead when:

- A `Failed` gap covers a ledger range that includes financial events (sales, auction settlements, royalty claims) and the cause is not a simple RPC outage.
- `ArithmeticOverflow`, `RoyaltyExceedsLimit`, or `TokenAlreadyEscrowed` errors appear in the events processed during repair.
- The gap was created by a re-org and the full re-org depth is not yet confirmed.

For non-financial gaps (metadata updates, collection deployments), escalation to the Security Lead is not required.

---

## Rollback

Gap repair does not have a one-command undo. The write operations and their reversibility are:

| Operation | Reversible? | How |
|---|---|---|
| `MarketplaceEvent` rows inserted | No (by this tool) | These are real on-chain events. Removing them is a re-org rollback procedure (`reorganization.md`), not a manual `DELETE`. |
| Domain projections (listings, auctions, offers) | No (by this tool) | Derived from events. Use the reconciler for drift correction, not manual SQL. |
| `SyncState` advancement | Manual, with a change ticket | Only advanced when the backfill cursor is ahead of the live tip. Do not roll it back by hand; let the poller continue from the advanced position. |
| `LedgerGap.status` reset | Yes, with SQL and a change ticket | `UPDATE "LedgerGap" SET status='Open', error=NULL WHERE id=<id> AND status='Failed';` — requires a change ticket. |
| `BackfillJob.status` reset | Yes, per backfill-job-status §4 | Follow the procedure in `backfill-job-status.md` for stuck `Running` jobs. |

Stopping the repair process mid-run (SIGTERM) is safe. The in-flight batch rolls back atomically; the gap stays in `Repairing`. The next operator action is either to resume with `gaps repair --gap=<id>` or to reset the status to `Open` with the SQL above and a ticket.

The runbook itself (`docs/runbooks/gap-repair.md`) is documentation only. Revert documentation changes with `git revert`; this does not affect system behavior.
