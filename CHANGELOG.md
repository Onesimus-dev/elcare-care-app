# Changelog

All notable changes to ElcareHub are documented here. Each release entry lists component versions, required migrations, rollback notes, and compatibility constraints.

## [Unreleased]

### Added

- **Reorg confirmation-windows runbook (Issue #1212).** New `docs/runbooks/reorg-confirmation-windows.md` documents the confirmation model (`CONFIRMATION_DEPTH` provisional→confirmed promotion, `MarketplaceEvent.eventHash` idempotent identity), the shallow / deep / unresolved reorg state classification mapped to recovery-FSM modes and SSE frames, the rollback scope of `revertLedgers()`/`rollbackReorg()`, post-reorg cache invalidation and reconciliation, and the exact metrics and database records (`SyncState`, `TrackedContract`, `LedgerGap{source="reorg"}`, `LedgerCheckpoint`, `ReconciliationRun`/`Discrepancy`, reorg metrics) used for post-reorg verification. Network guidance stays configurable-only via env vars.

### Changed

- **Reorg docs aligned with the code (Issue #1212).** `docs/runbooks/reorganization.md`, `docs/runbooks/stalled-ingestion.md`, and `docs/guides/indexer-ingestion.md` previously quoted log lines (`Re-org detected at ledger X`, `Rolling back events from ledger A to B`) that the poller never emits; they now quote the verbatim lines (`Chain re-org detected`, `Reorg: rolling back`, `Reorg: rollback complete`, `CRITICAL: Re-org depth exceeds MAX_ROLLBACK_DEPTH — halting poller`). The non-existent `POST /admin/reorg-recovery` endpoint was removed from operator procedures and replaced with the supported manual rollback + process-restart resume path (the halt flag is process-memory only); `docs/sse-protocol.md`'s `CRITICAL_REORG` client guidance was updated accordingly. Runbook index and ownership tables registered the new guide.

- **`set_collection_protocol_fee` on the launchpad (Issue #849).** The launchpad admin can now configure the marketplace's per-collection protocol fee override for any collection the launchpad deployed: `set_marketplace_address` points the launchpad at its marketplace, and the new entry point forwards to the marketplace's `set_collection_fee_bps` (which is what enforces the `ProtocolConfig` role on the marketplace side) and emits a launchpad-side `fee_cfg` audit event. Guard rails: `MarketplaceNotConfigured` when no marketplace is set, `CollectionNotOurs` for addresses this launchpad did not deploy, `InvalidFeeBps` above 10 000 bps. The marketplace's storage helpers and its own `collection_fee_set` / `collection_fee_cleared` events are unchanged.

## [Release 1] - 2026-07-26

### Components

| Component | Version |
|-----------|---------|
| Marketplace Contract | 0.1.0 (storage: 1.1.0) |
| Launchpad Contract | 0.1.0 |
| Indexer | 1.0.0 |
| Frontend | 0.1.0 |
| Event Schema | 1 |
| OpenAPI Spec | 1.0.0 |
| Database Migration | 20260724000000 |

### Migrations Required

- **Database**: Run `npx prisma migrate deploy` to apply all migrations through `20260724000000` (offer expiry column).
- **Contract (marketplace)**: If upgrading from a pre-1.1.0 version, invoke `migrate(admin)` to transform legacy monolithic `Vec<u64>` indices into paged storage. Use `migrate_step(admin, max_items)` for large state.
- **Contract (launchpad)**: No storage migration needed. Call `set_wasm_hashes(...)` if deploying new collection WASM.

### Rollback Notes

- **Frontend**: Can roll back to any version that supports indexer API ≥ 1.0.0. No database or contract dependencies.
- **Indexer**: Database migrations are additive-only. To roll back, stop the indexer, revert to the previous Docker image, and manually roll back the migration with `npx prisma migrate resolve --rolled-back <migration_name>`.
- **Contracts**: Contracts are immutable once deployed. Rollback requires redeploying the previous WASM version and re-initializing. On-chain state is preserved if storage layout is backward-compatible.

### Compatibility

- Marketplace contract requires indexer ≥ 1.0.0 (event schema v1).
- Launchpad contract requires indexer ≥ 1.0.0.
- Frontend requires indexer API ≥ 1.0.0.
- Event schema v1 is the baseline; no prior versions exist.

### Breaking Changes

- None (initial release).

### Known Limitations

- Contract WASM hashes are not yet tracked in `deployed_versions.json` (added in deploy script update).
- Launchpad contract does not expose a `version()` string view (uses `wasm_version()` integer counter).
