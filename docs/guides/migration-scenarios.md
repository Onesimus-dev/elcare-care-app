# Prisma Migration Scenario Guide — Expand-Contract, Step by Step

> **Status:** Active  
> **Owner:** `@org/backend-lead-indexer` (schema), `@org/devops` (rollout)  
> **Authoritative sources:** [`docs/MIGRATION_GUIDE.md`](../MIGRATION_GUIDE.md) (zero-downtime rules, approved/banned SQL), [`indexer/.github/migration-safety.md`](../../indexer/.github/migration-safety.md) (Prisma commands, shadow DB, rollback procedure)  
> **Enforcement scripts:** [`scripts/migrations/lint-migration.sh`](../../scripts/migrations/lint-migration.sh), [`scripts/migrations/check-zero-downtime.sh`](../../scripts/migrations/check-zero-downtime.sh)

This guide converts the expand-contract migration guide into concrete, copy-paste scenarios for the five operations engineers most often need: add column, add index, rename, backfill, and remove column. Each scenario separates **schema-only changes** from **data-migration changes** and annotates preconditions, verification, rollback, and deploy order.

The rule that governs every scenario: the indexer ingests Stellar events continuously, so no migration may take a lock that stalls ingestion. Every scenario below is a multi-release plan, never a single reversible step.

---

## Table of Contents

1. [Shared rules for every scenario](#1-shared-rules-for-every-scenario)
2. [Scenario A — Add a column](#2-scenario-a--add-a-column)
3. [Scenario B — Add an index](#3-scenario-b--add-an-index)
4. [Scenario C — Rename a column or table](#4-scenario-c--rename-a-column-or-table)
5. [Scenario D — Backfill data into a column](#5-scenario-d--backfill-data-into-a-column)
6. [Scenario E — Remove a column](#6-scenario-e--remove-a-column)
7. [Deploy-order summary](#7-deploy-order-summary)
8. [Rollback philosophy](#8-rollback-philosophy)

---

## 1. Shared rules for every scenario

These apply to all five scenarios. They are restated from [`docs/MIGRATION_GUIDE.md`](../MIGRATION_GUIDE.md) so this page can stand alone during review.

**Split schema changes from data changes.** A Prisma migration directory holds **DDL only**. Backfills, bulk updates, and archival jobs run as separate batched jobs (scenario D), never inline in `migration.sql`. `lint-migration.sh` fails the merge on bulk `UPDATE`/`DELETE` at top level in a migration file.

**Each phase ships as its own PR and deployment.** A rollback during any phase reverts only that phase and loses no data, because nothing has been deleted until the final contract phase.

**Every migration file carries a `-- rollback:` comment** describing how to undo it if a hot rollback is needed before the contract phase.

**Run the checks before opening the PR:**

```bash
bash scripts/migrations/lint-migration.sh --changed-only
bash scripts/migrations/check-zero-downtime.sh \
  indexer/prisma/migrations/<timestamp>_<name>/migration.sql
```

`lint-migration.sh` blocks banned patterns outright (`DROP TABLE`, `DROP COLUMN`, `RENAME`, `TRUNCATE`, bulk `DELETE`, `ALTER COLUMN … TYPE`, `ADD COLUMN NOT NULL` without `DEFAULT`). `check-zero-downtime.sh` emits an advisory report that the reviewer must read before approving.

**Test locally against a shadow database** before pushing, per [`indexer/.github/migration-safety.md`](../../indexer/.github/migration-safety.md):

```bash
cd indexer
npx prisma migrate dev          # generates + applies locally, creates the SQL file
npm run test                    # full suite
```

**Never assume a migration is instantly reversible.** Section 8 covers what "rollback" actually means here.

---

## 2. Scenario A — Add a column

Adding a nullable column (or one with a constant `DEFAULT`) is a pure **schema-only** expansion: PG 11+ records the change in the catalog without rewriting rows.

### Preconditions

- [ ] The new column is nullable, **or** has a constant `DEFAULT` that Prisma can store in the catalog (never a `DEFAULT random()` or function call).
- [ ] Application code that reads/writes the column is either already deployed tolerating `NULL`, or ships in the same release, dual-writing where the old column remains the source of truth.
- [ ] Shadow-database run of the migration succeeded (`npx prisma migrate dev`).

### Expansion migration (release N)

```sql
-- migration.sql (expand phase)
ALTER TABLE "Listing" ADD COLUMN IF NOT EXISTS "settlementToken" TEXT DEFAULT NULL;

-- rollback: ALTER TABLE "Listing" DROP COLUMN IF EXISTS "settlementToken";
```

Also update `indexer/prisma/schema.prisma` in the same PR so `prisma migrate dev` and the committed schema stay in sync.

### Verification

```sql
SELECT column_name, is_nullable, column_default
FROM information_schema.columns
WHERE table_name = 'Listing' AND column_name = 'settlementToken';
-- Expect: is_nullable = YES, column_default = NULL
```

Indexer health after deploy: `/health` returns ok, `elcarehub_sync_lag_ledgers` unchanged in Grafana.

### Rollback

Safe at any point before the contract phase: apply the `-- rollback:` statement. The column drops away; no row data has been touched because the column is nullable and no backfill has run yet.

### Deploy order

1. Merge expansion migration PR (schema-only).
2. Merge application PR that reads/writes the new column (tolerates `NULL`).
3. Later, separately: backfill (scenario D) and contract (scenario E) if the column eventually replaces an old one.

---

## 3. Scenario B — Add an index

Index creation is **schema-only**, but lock-sensitive: a plain `CREATE INDEX` takes a `ShareLock` that blocks writes for the whole build. The migration must use `CREATE INDEX CONCURRENTLY`, which cannot run inside a transaction block.

### Preconditions

- [ ] The migration directory uses Prisma's `-- migrate:disable_ddl_transaction` directive so the statements run outside a transaction.
- [ ] The table exists and is large enough that `CONCURRENTLY` matters (use it regardless — lint warns otherwise).
- [ ] Index name follows the existing convention `"<Table>_<Column>_idx"`.

### Expansion migration (release N)

```sql
-- migrate:disable_ddl_transaction
CREATE INDEX CONCURRENTLY IF NOT EXISTS "Listing_settlementToken_idx"
  ON "Listing" ("settlementToken");

-- rollback: DROP INDEX IF EXISTS "Listing_settlementToken_idx";
```

If a `NOT VALID` foreign key is being added alongside (approved pattern from `MIGRATION_GUIDE.md`), validate it in a **separate later transaction**, never in the same statement batch as the `CONCURRENTLY` build:

```sql
ALTER TABLE "Offer"
  ADD CONSTRAINT "Offer_settlementToken_fkey"
  FOREIGN KEY ("settlementToken") REFERENCES "WhitelistedToken"("address")
  NOT VALID;
-- Later, separate migration:
-- ALTER TABLE "Offer" VALIDATE CONSTRAINT "Offer_settlementToken_fkey";
```

### Verification

```sql
SELECT indexname FROM pg_indexes
WHERE tablename = 'Listing' AND indexname = 'Listing_settlementToken_idx';
```

If a `CONCURRENTLY` build fails it leaves an `INVALID` index behind — check and drop it before retrying:

```sql
SELECT indexrelid::regclass, indisvalid FROM pg_index
WHERE indexrelid::regclass::text = 'Listing_settlementToken_idx';
-- indisvalid = false → DROP INDEX CONCURRENTLY, then rebuild.
```

### Rollback

`DROP INDEX CONCURRENTLY IF EXISTS ...` (use `CONCURRENTLY` on the drop too, for the same lock reason). No data depends on an index, so rollback is trivially safe at any phase.

### Deploy order

1. Merge index migration PR (schema-only).
2. Verify index valid and query plans use it (`EXPLAIN` on the target query).

---

## 4. Scenario C — Rename a column or table

A rename is **never a single `ALTER ... RENAME`**. `lint-migration.sh` bans `RENAME` outright because every existing reader breaks at the instant it lands. Treat a rename as add-column (A) plus dual-write plus backfill (D) plus drop-old-column (E).

### Preconditions

- [ ] The new name exists as an additive column (scenario A) — same type, nullable initially.
- [ ] Application dual-write is possible: writes set both old and new columns, reads still use the old one.
- [ ] Backfill (scenario D) is planned and complete before the read switch.
- [ ] Any external consumers of the old column name (API responses, `rebuild-projections` tooling) are handled per the [API deprecation guide](api-deprecation-guide.md) if the rename is user-visible.

### Migration plan across releases

| Release | Change | Phase |
|---|---|---|
| N | Add `Listing.priceDecimal TEXT DEFAULT NULL` (schema-only) | Expand |
| N (same) or N+1 | Code writes both `price` and `priceDecimal`; reads stay on `price` | Dual-write |
| N+1 | Backfill `priceDecimal` from `price` (data job, scenario D) | Backfill |
| N+2 | Switch reads to `priceDecimal`; stop writing `price`; drop `price` (schema-only contract) | Contract |

For a **table rename**, the same shape applies with `CREATE TABLE new AS`-style additive creation, dual-write at the application layer, a row-count backfill job, a read switch, then a contract-phase drop after archival.

### Verification

After the read switch, verify row parity for a sample window:

```sql
SELECT COUNT(*) FROM "Listing"
WHERE "priceDecimal" IS DISTINCT FROM <transform of "price">;  -- must be 0
```

### Rollback

While dual-writing, rollback means reverting the application to read the old column — no schema change needed. After the contract phase drops the old column, rollback **requires the backfill to be reversed** (see §8): this is the reason the drop is gated to the last release.

### Deploy order

Add → dual-write → backfill → read-switch → drop. Never compress the drop into an earlier release.

---

## 5. Scenario D — Backfill data into a column

The backfill is the **data-migration** half of the plan and never lives inside `migration.sql`. Run it as a batched loop (from a migration script or one-off job) so it yields to ingestion between batches.

### Preconditions

- [ ] The target column exists and is nullable (scenario A shipped in an earlier or same release).
- [ ] The transform from the source column is deterministic and expressible in SQL for the loop below.
- [ ] The job runs during a low-traffic window if the table is very large.
- [ ] For projection-level rebuilds, prefer the observable `rebuild-projections` CLI (`indexer/src/rebuild-projections.ts`), which records a `ProjectionRebuildJob` row.

### Batched backfill job

```sql
DO $$
DECLARE
  updated INT;
BEGIN
  LOOP
    UPDATE "Listing"
    SET "settlementToken" = "currency"
    WHERE id IN (
      SELECT id FROM "Listing"
      WHERE "settlementToken" IS NULL
      LIMIT 10000
    );
    GET DIAGNOSTICS updated = ROW_COUNT;
    EXIT WHEN updated = 0;
    PERFORM pg_sleep(0.1);  -- yield to ingestion between batches
  END LOOP;
END $$;
```

### Verification — do not contract until this is zero, on production

```sql
SELECT COUNT(*) FROM "Listing" WHERE "settlementToken" IS NULL;  -- must be 0
```

For `ProjectionRebuildJob` progress:

```sql
SELECT id, status, "processedEntities", "totalEntities",
       ROUND(100.0 * "processedEntities" / NULLIF("totalEntities", 0), 1) AS pct
FROM "ProjectionRebuildJob"
ORDER BY "createdAt" DESC
LIMIT 5;
```

### Rollback

A backfill does not delete anything, so rollback means: stop the job, then either null out the partially populated column (`UPDATE ... SET "settlementToken" = NULL WHERE ...` in batches) or leave it and fix the transform before rerunning. Never restart the loop without first fixing the transform that caused the stop.

### Deploy order

Runs strictly between the dual-write release and the contract release. After it reports 100% on production, schedule the contract phase.

---

## 6. Scenario E — Remove a column

Removal is the **contract phase**. It is schema-only (`DROP COLUMN`), but it is banned by lint until it appears in its own contract-phase migration, after all application reads and writes of the column are gone.

### Preconditions

- [ ] No application code reads or writes the column (grep the repo; confirm with the API deprecation record if the column backs a deprecated API field).
- [ ] Backfill/migration to the replacement column is 100% complete on production (scenario D verification query returns 0).
- [ ] If the data must be kept for audit, rows were archived first (`INSERT INTO archive SELECT … FROM old`) — `DROP TABLE`/`DROP COLUMN` without archival is banned.

### Contract migration (release N+2)

```sql
-- migration.sql (contract phase — removal)
ALTER TABLE "Listing" DROP COLUMN IF EXISTS "price";

-- rollback: not automatic. Restoring requires re-adding the column (Scenario A)
--           and re-running the backfill from the archived copy or the new column.
-- rollback: ALTER TABLE "Listing" ADD COLUMN IF NOT EXISTS "price" TEXT DEFAULT NULL; -- then backfill
```

If a `NOT NULL` constraint is being finalized (the approved deferred pattern), the contract migration is also where `SET NOT NULL` lands:

```sql
ALTER TABLE "Listing" ALTER COLUMN "requiredField" SET NOT NULL;
```

### Verification

```sql
SELECT column_name FROM information_schema.columns
WHERE table_name = 'Listing' AND column_name = 'price';
-- Expect: no rows
```

Post-deploy monitoring per [`indexer/.github/migration-safety.md`](../../indexer/.github/migration-safety.md): first 5 minutes check `/readyz` and indexer logs; first hour sample `/api/listings` queries; first day cross-check indexed state against on-chain events.

### Rollback

This is the one phase where **rollback is not lossless**. Once `DROP COLUMN` has run, the data is gone from the live table; recovery means re-adding the column and restoring from the archived copy, the dual-written replacement column, or a pre-deploy `pg_dump`. This is precisely why the drop is the last release of the plan and why reviewers must see the archival/dual-write evidence in the PR.

### Deploy order

Last. Always after the read-switch deploy has soaked in production.

---

## 7. Deploy-order summary

Every scenario reduces to the same four-release skeleton:

```
Release N      Expand:    DDL-only migration (add column / CONCURRENTLY index / new table)
Release N      Dual-write: application writes both old and new shapes
Release N+1    Backfill:  batched data job outside migration.sql (100% before proceeding)
Release N+2    Contract:  read switch, stop old writes, drop old shape
```

| Scenario | Expand | Dual-write | Backfill | Contract |
|---|---|---|---|---|
| A — add column | `ADD COLUMN` nullable/default | optional | optional (scenario D) | only if replacing an old column (scenario E) |
| B — add index | `CREATE INDEX CONCURRENTLY` | n/a | n/a | `DROP INDEX CONCURRENTLY` (only when retiring the index) |
| C — rename | add new-named column | both names written | copy old → new | switch reads, drop old name |
| D — backfill | (column already added) | (already writing) | the batched loop itself | gated on backfill = 100% |
| E — remove column | (replacement added earlier) | (already stopped) | (already complete) | `DROP COLUMN` after archival |

---

## 8. Rollback philosophy

Reviewers should confirm for **every** migration PR that no migration is assumed to be instantly reversible. The honest statements are:

- **Expand-phase migrations are cheaply reversible.** A nullable column or a `CONCURRENTLY` index can be dropped with no data loss, per each scenario's rollback note.
- **Data-migration steps are stop-and-fix reversible.** A backfill can be halted, the transform corrected, and the loop resumed; it never deletes source data.
- **Contract-phase migrations are recoverable, not reversible.** Once `DROP COLUMN`/`DROP TABLE` lands, undoing it requires re-adding the shape and restoring data from the archived copy, the dual-written replacement, or a pre-deploy `pg_dump`. Prisma's `migrate resolve --rolled-back` plus `migrate deploy` (per [`indexer/.github/migration-safety.md`](../../indexer/.github/migration-safety.md)) reverts the *schema ledger entry*, not the data.

That asymmetry is the reason the contract phase is a separate, final release and why the `-- rollback:` comment in contract migrations must name the recovery source, not claim the drop undoes itself.
