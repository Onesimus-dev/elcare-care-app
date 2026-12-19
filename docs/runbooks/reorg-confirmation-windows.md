# Runbook: Reorg Confirmation Windows

> Issue #1212 — safe confirmation assumptions and operator actions for chain
> reorganizations. Companion to [`reorganization.md`](./reorganization.md),
> which owns the incident procedure itself. This document owns the *model*:
> what "confirmed" means, how reorg states are classified, and exactly which
> metrics and database records prove each state was entered and left.

**Owner:** Backend Lead · escalation → DevOps → CTO
**Dependencies:** Stellar RPC endpoint, PostgreSQL, Redis
**Applies to:** `indexer/src/poller.ts`, `indexer/src/reorg.ts`,
`indexer/src/recovery-state-machine.ts`, `indexer/src/checkpoint.ts`,
`indexer/src/cache-invalidation.ts`, `indexer/src/reconciler.ts`

---

## 1. Confirmation model (pre-reorg state)

Every ingested event is written with an identity and a confirmation flag:

- **Identity** — `MarketplaceEvent.eventHash`, the SHA-256 of
  `(contractId, ledgerSequence, txHash, eventIndex)` computed in
  `indexer/src/parser.ts`. A unique index on it makes every write idempotent;
  replays after a crash or rollback are no-ops.
- **Confirmation tier** — `MarketplaceEvent.confirmed`:
  - `false` (**provisional**): the event's ledger is shallower than
    `CONFIRMATION_DEPTH` ledgers below the network tip.
  - `true` (**confirmed**): promoted by `promoteConfirmedEvents(networkTip,
    confirmationDepth)` in `indexer/src/reorg.ts`, which bulk-updates events
    with `ledgerSequence <= networkTip - CONFIRMATION_DEPTH`.

Stellar reaches practical finality within 1–2 ledgers; the indexer's default
depth of 10 is a deliberate safety margin, not a chain property. Two invariants
follow, and they are the foundation for every reorg decision:

1. **Anything a reorg can delete was provisional.** The rollback window can
   never exceed `MAX_ROLLBACK_DEPTH` (default 100), while confirmation needs
   only 10 ledgers — so a reorg may touch provisional rows long before any of
   them were promoted to `confirmed`.
2. **Confirmed rows are never rollback candidates.** `revertLedgers()` deletes
   rows with `ledgerSequence > safeLedger`; a row older than the confirmation
   depth cannot sit past a safe point that is at most `MAX_ROLLBACK_DEPTH`
   behind the tip unless both knobs are misconfigured
   (`CONFIRMATION_DEPTH >= MAX_ROLLBACK_DEPTH`). Keep
   `CONFIRMATION_DEPTH < MAX_ROLLBACK_DEPTH` at all times.

Related pre-reorg state that a reorg consumes or resets:

| Record | Role |
|---|---|
| `SyncState` (`lastLedger`, `lastLedgerHash`) | Shared high-water cursor + continuity hash |
| `TrackedContract` (`lastLedger`, `lastLedgerHash`) | Per-contract cursor + hash; each contract is polled independently |
| `LedgerCheckpoint` (`windowStart/End`, `ledgerHash`, status) | Crash-safe window protocol: `fetched → applying → committed / failed`; startup replays incomplete windows idempotently |
| `Snapshot` (type `ReorgRollback`) | Audit rows recording rollback events |

## 2. Configuration

All confirmation/rollback knobs are environment-configurable with the
defaults below. There are **no network-specific hardcoded values** anywhere in
the codebase; per-network differences are expressed only through these env
vars at deploy time.

| Env var | Default | Source | Meaning |
|---|---|---|---|
| `CONFIRMATION_DEPTH` | `10` | `indexer/src/config.ts` | Ledgers that must accumulate above an event before it is `confirmed=true`. `0` promotes immediately (testnet-only convenience; disables the provisional tier). |
| `MAX_ROLLBACK_DEPTH` | `100` | `indexer/src/config.ts` | Deepest reorg the poller will roll back automatically. Deeper divergence halts the poller. |
| `REORG_HALT_ON_DEEP` | `true` | `indexer/src/config.ts` | When `false`, deep reorgs are rolled back anyway (destructive; not recommended). |
| `MAX_LEDGERS_PER_CYCLE` | `1000` | `indexer/src/config.ts` | Polling window bound. |
| `POLL_INTERVAL_MS` | `5000` | `indexer/src/config.ts` | Poll cadence. |

Operator guidance per network (values remain configurable, not hardcoded):

- **Mainnet** — keep `CONFIRMATION_DEPTH=10` and `REORG_HALT_ON_DEEP=true`.
  Finality is effectively immediate, so the depth is pure safety margin at
  negligible visibility cost.
- **Testnet** — `CONFIRMATION_DEPTH=10` by default; `0` is acceptable for
  demo environments that prefer instant confirmation over provisional labels.
- **Futurenet / ad-hoc networks** — leave both defaults; do not raise
  `MAX_ROLLBACK_DEPTH` to "absorb" an unstable RPC, use gap repair instead.

Note: `poller.ts` also defines a module constant `MAX_REORG_DEPTH = 100` used
by `findReorgSafePoint()`'s walk-back bound. It mirrors `MAX_ROLLBACK_DEPTH`;
if you change one, change both (tracked as config-debt).

## 3. Detection events

Reorgs are detected by **ledger hash continuity**: the stored
`lastLedgerHash` (shared and per-contract) is compared against the hash the
RPC returns for the same ledger sequence. A mismatch means the stored chain
history diverged. A second signal is the network tip falling *below* the
stored cursor.

Canonical detection log lines (verbatim from `indexer/src/poller.ts` — the
same strings are asserted in `indexer/src/__tests__/redis-ops-docs.test.ts`):

| Log line | Emitter | Meaning |
|---|---|---|
| `Chain re-org detected` | `validateHashContinuity()` (shared cursor) | Hash mismatch at `SyncState.lastLedger` |
| `pollContract: reorg detected` | `pollContract()` (per-contract cursor) | Hash mismatch at a `TrackedContract` cursor |
| `Reorg: rolling back` | `revertLedgers()` | Rollback transaction starting, with `safeAtLedger` |
| `Reorg: rollback complete` | `revertLedgers()` | Includes `resumeFromLedger` and `durationSeconds` |
| `CRITICAL: Re-org depth exceeds MAX_ROLLBACK_DEPTH — halting poller` | halt path | Deep reorg; poller halted |

SSE frames broadcast to clients (`indexer/src/reorg.ts`, `poller.ts`):
`REORG` (shallow rollback completed; carry `safeLedger`), `REORG_ENTITY`
(per-entity retraction for affected listing/auction/offer ids), and
`CRITICAL_REORG` (poller halted). Client handling contract:
[`../sse-protocol.md`](../sse-protocol.md).

## 4. Reorg state classification

| State | Definition | Recovery FSM mode | SSE | Operator action |
|---|---|---|---|---|
| **Shallow** | Divergence depth ≤ `MAX_ROLLBACK_DEPTH` | `reorg_rollback` (3) → `sync` (0) | `REORG` + `REORG_ENTITY` | Monitor only |
| **Deep** | Depth > `MAX_ROLLBACK_DEPTH`; poller halted automatically | `halted` (4) | `CRITICAL_REORG` | Manual recovery — [`reorganization.md`](./reorganization.md) § B |
| **Unresolved** | Deep halt still pending operator action, or repeated shallow rollbacks that never reconverge (reorg loop) | stays `halted` (4) or oscillates `sync ↔ reorg_rollback` | `CRITICAL_REORG` persists / repeated `REORG` | Treat as an RPC/network fault, not a data fault — see § 7 |

FSM modes are exposed as `indexer_recovery_mode` gauge values:
`0=sync, 1=retry, 2=gap_repair, 3=reorg_rollback, 4=halted`. Transitions are
counted in `indexer_recovery_transitions_total{from,to}`.

**Important halt-flag caveat:** the halt is held in process memory only. It is
not visible in `/health` or `/readyz`; the `CRITICAL_REORG` SSE frame and the
`CRITICAL: Re-org depth exceeds MAX_ROLLBACK_DEPTH` log line are the
authoritative signals. A process restart clears the flag *without* rolling
anything back — only restart after the manual DB rollback in
[`reorganization.md`](./reorganization.md) § B has completed. The poller code
and older docs reference `POST /admin/reorg-recovery`; **no such route is
registered in `indexer/src/api/routes.ts`**, so the manual SQL procedure plus
restart is the only supported deep-reorg path today.

## 5. Rollback scope (what a shallow rollback touches)

`revertLedgers(safeLedger)` (poller.ts) inside one transaction deletes or
reverts everything recorded past the safe ledger:

- Deletes: `MarketplaceEvent`, `Bid`, `PriceHistory`, `ProtocolFee`,
  `RoyaltyPayment`, `DeploymentFee` rows with `ledgerSequence > safeLedger`;
  `Listing`/`Auction`/`Collection` rows *created* past it;
  `WhitelistedToken` rows *added* past it.
- Reverts: listings/auctions whose status changed past it back to `Active`;
  offers back to `Pending`; `WhitelistedToken` removals past it (restored to
  active).
- Resets: `SyncState.lastLedger = safeLedger` (hash cleared),
  `TrackedContract` cursors, staged pending offers
  (`revert_pending_offers(safeLedger)`).

`rollbackReorg()` (reorg.ts) then runs the domain-side completion steps:

1. `bumpConfirmedVersion()` — invalidates ETag-derived HTTP caches.
2. Targeted Redis invalidation per affected listing/auction/offer/collection,
   then broad `invalidateStats()` + `invalidateAllActivity()` (over-invalidation
   is safe; under-invalidation is not — see
   [`stale-cache-diagnostic.md`](./stale-cache-diagnostic.md) and the Issue
   #1218 evidence checklist in `indexer/src/cache-invalidation.ts`).
3. Per-entity `REORG_ENTITY` SSE retractions and the global `REORG` frame.
4. Fire-and-forget `rebuildProjectionsForRange(safeLedger)` — re-derives
   `Listing`/`Auction`/`Offer` projections from the surviving canonical
   `MarketplaceEvent` log.
5. Recovery FSM returns to `sync`; re-ingestion resumes from
   `safeLedger + 1` with `eventHash` idempotency making replays harmless.

## 6. Reconciliation after a reorg

Rollback restores internal consistency, not agreement with the chain. Two
reconciliation layers close that gap:

- **Projection rebuild** (automatic): `rebuildProjectionsForRange()` reruns
  immediately after every rollback.
- **Chain reconciler** (`indexer/src/reconciler.ts`): samples Active
  listings/auctions and Pending offers plus collection fee overrides, compares
  DB fields (status, price/amount, owner, highest bid/bidder, end time)
  against on-chain entries read via `chain-state.ts`, and records
  `ReconciliationRun` / `Discrepancy` / `ReconciliationRepair` rows. It is
  **dry-run by default** (`RECONCILER_AUTO_REPAIR=false`,
  `RECONCILER_BUDGET_PER_RUN=200`); after any reorg, review the newest
  `Discrepancy` rows and either accept the repairs as DryRun records or enable
  auto-repair for a bounded window. High drift raises the
  `ReconcilerDriftHigh` alert (`indexer_reconciler_drift_records > 100`).

## 7. Post-reorg verification — exact metrics and records

Run after **every** reorg, shallow or deep. The detailed read-only worksheet
with SQL lives in [`reorganization.md`](./reorganization.md); the minimal set:

**Metrics (from `GET /metrics`):**

| Metric | Expected |
|---|---|
| `indexer_recovery_mode` | `0` (sync) once recovery finished |
| `indexer_reorg_rollback_total` | +1 per rollback, no further increase |
| `indexer_reorg_rollback_depth` | ≤ `MAX_ROLLBACK_DEPTH` buckets for shallow; halt otherwise |
| `indexer_reorg_rollback_duration_seconds` | single observation, no retry loop |
| `indexer_ledger_gaps_created_total{source="reorg"}` | may +1; gap then repaired |
| `indexer_open_ledger_gaps` / open-gap-ledger totals | back to `0` after gap repair |
| `indexer_reconciler_drift_records` | falls to `0` after the next reconciler run |
| `elcarehub_sync_lag_ledgers` | converges to `0` |

**Database records:**

| Record | Check |
|---|---|
| `SyncState` | `lastLedger` ≤ safe ledger, then advancing monotonically |
| `TrackedContract` | every active contract cursor ≥ safe ledger and advancing |
| `MarketplaceEvent` | zero rows with `ledgerSequence > safeLedger AND confirmed = false`; new events appear above the safe ledger |
| `LedgerGap{source="reorg"}` | status reaches `Repaired` (worker path) |
| `LedgerCheckpoint` | no lingering `fetched`/`applying` windows past the safe ledger |
| `ReconciliationRun` / `Discrepancy` | newest run shows 0 unresolved discrepancies (or reviewed DryRun repairs) |
| `Snapshot` type `ReorgRollback` / audit rows | present for the incident timeline |

**Reorg-loop signature (unresolved):** `Chain re-org detected` +
`Reorg: rolling back` repeating every few poll cycles with sync lag oscillating
means the RPC is serving a divergent branch (or the passphrase/network
mismatched). Stop chasing rollbacks: verify `STELLAR_RPC_URL` /
`STELLAR_NETWORK_PASSPHRASE` consistency, then follow
[`rpc-fallback-activation.md`](./rpc-fallback-activation.md) or
[`stalled-ingestion.md`](./stalled-ingestion.md) § C before touching data.

## 8. Test coverage map

The behavior documented here is pinned by these suites (all under
`indexer/src/__tests__/`): `reorg.test.ts` (deep halt + `CRITICAL_REORG` +
resume criteria), `reorg-full-rollback.test.ts` (14-point rollback pipeline
including cache invalidation, SSE retraction, projection rebuild trigger),
`reorg-confirmation.test.ts` (`CONFIRMATION_DEPTH` promotion + SSE shape),
`recovery-state-machine.test.ts` and `recovery-pipeline.test.ts` (FSM
lifecycle incl. `halted → operatorResume → sync`),
`e2e-disaster-recovery-gameday.test.ts` (critical-reorg DR path),
`metrics.test.ts` (reorg metric assertions), `cache-invalidation.test.ts`,
`reconciler.test.ts`, and the checkpoint/backfill boundary suites. When
changing rollback or confirmation semantics, update this map and the
acceptance lists inside those files together.

---

**Cross-references:** [`reorganization.md`](./reorganization.md) (incident
procedure) · [`stalled-ingestion.md`](./stalled-ingestion.md) § C (reorg loop)
· [`gap-repair.md`](./gap-repair.md) (post-reorg re-indexing) ·
[`poller-health-checklist.md`](./poller-health-checklist.md) (halt-flag caveat)
· [`../sse-protocol.md`](../sse-protocol.md) (client reorg frame handling) ·
[`../guides/event-deduplication.md`](../guides/event-deduplication.md)
(replay idempotency).
