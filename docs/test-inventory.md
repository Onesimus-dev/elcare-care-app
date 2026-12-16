# Test Inventory

This document categorizes every test suite in the repository so a maintainer can find the smallest
relevant test command for any change. Each entry lists purpose, command, prerequisites, typical
duration, and the CI job that runs it.

Tests that require Docker, live network access, or repository secrets are marked explicitly.

---

## Quick-Reference: Area → Command

| Change area | Smallest relevant command | CI job |
|---|---|---|
| Rust contract logic | `cargo test -p <package>` | `ci.yml / check` |
| Contract conformance / ERC compliance | `cargo test -p e2e-conformance` | `ci.yml / check` |
| Contract error codes | `node scripts/contract-errors/validate-error-coverage.mjs` | `ci.yml / contract-error-coverage` |
| Contract event schema | `node scripts/check-event-schemas.mjs` | `ci.yml / event-schema-lint` |
| Indexer unit (any `src/` file) | `cd indexer && npx vitest run` | `indexer-tests.yml / unit-tests` |
| Indexer cache layer | `cd indexer && npx vitest run src/__tests__/cache-service.test.ts` | `indexer-tests.yml / unit-tests` |
| Indexer integration (Postgres + Redis) | `cd indexer && npm run test:integration` | _(not in CI — run locally)_ |
| Auth / rate-limit / OpenAPI policy | `cd indexer && npx vitest run tests/auth-policy-matrix.test.ts tests/query-cost.test.ts tests/openapi-contract.test.ts` | `indexer-tests.yml / unit-tests` |
| DB migration files | `bash scripts/migrations/lint-migration.sh` | `ci.yml / migration-safety` |
| Shared config / env validation | `node scripts/validate-config.js` | `ci.yml / config-validation` |
| Frontend wallet flows | `cd frontend/elcarehub-app && npm run test:e2e:wallet-matrix` | `e2e-wallet-failure-matrix.yml` |
| Release artifact verifier | `bash scripts/release/verify-artifact.test.sh` | `release-verifier-tests.yml` |
| Load / throughput regression | `cd load-tests && npm run load-test` | `load-tests.yml` _(not a PR gate)_ |
| Mutation coverage (Rust) | `bash mutation-tests/run-mutation-tests.sh` | `mutation-tests.yml` _(nightly)_ |

---

## 1. Contracts (Rust / Soroban)

### 1a. Workspace Unit Tests

**Purpose:** Exercise all Rust contract logic (math, storage, escrow, error handling, edge cases)
using Soroban's native test harness. Each crate's `src/test.rs` runs entirely in-process without
a live network.

**Command:**
```bash
cargo test --workspace
```

**Run a single crate:**
```bash
cargo test -p soroban-marketplace
cargo test -p soroban-launchpad
cargo test -p collection-nft-erc721
cargo test -p collection-nft-erc1155
cargo test -p lazy-mint-erc721
cargo test -p lazy-mint-erc1155
```

**Prerequisites:** Rust stable toolchain, `wasm32v1-none` target (`rustup target add wasm32v1-none`)  
**Docker required:** No  
**Network required:** No  
**Typical duration:** 30–90 seconds  
**CI job:** `ci.yml` → `check` (`cargo test --workspace`)

---

### 1b. Collection Conformance Suite (`contracts/e2e-conformance`)

**Purpose:** Verifies that all four NFT implementation contracts (Normal 721, Normal 1155,
Lazy 721, Lazy 1155) satisfy the full ERC-721 / ERC-1155 interface contract —
mint, transfer, approve, burn, operator management, and royalty distribution. This suite is a
**required merge gate** (see `ci.yml` comment: "Do not remove or `#[ignore]` tests without
justification").

**Command:**
```bash
cargo test -p e2e-conformance
```

**Test files:**
- `contracts/e2e-conformance/tests/erc721.rs`
- `contracts/e2e-conformance/tests/erc1155.rs`
- `contracts/e2e-conformance/tests/lazy_mint_721.rs`
- `contracts/e2e-conformance/tests/lazy_mint_1155.rs`
- `contracts/e2e-conformance/tests/marketplace_integration.rs`
- `contracts/e2e-conformance/tests/common.rs` (shared helpers)

**Prerequisites:** Rust stable toolchain, `wasm32v1-none` target  
**Docker required:** No  
**Network required:** No  
**Typical duration:** 60–120 seconds  
**CI job:** `ci.yml` → `check` (named step "Collection conformance suite")

---

### 1c. Contract Error Catalog Coverage

**Purpose:** Fails when a Rust error variant has no client-side catalog mapping, when a mapping
has a stale error code, or when a non-retryable financial error lacks an operator action entry.
Ensures contract and SDK stay in sync.

**Command:**
```bash
node scripts/contract-errors/validate-error-coverage.mjs
```

**Prerequisites:** Node.js 20  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `contract-error-coverage`

---

### 1d. Event Schema Lint

**Purpose:** Blocks merge when a contract event struct carries a `schema_version` field but the
indexer's schema registry has no matching optional entry. Prevents the indexer from silently
skipping versioned events after a contract upgrade.

**Command:**
```bash
node scripts/check-event-schemas.mjs
```

**Prerequisites:** Node.js 20  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `event-schema-lint`

---

## 2. Indexer (TypeScript / Node.js)

All indexer tests use [Vitest](https://vitest.dev). The root command `npm test` in the `indexer/`
directory maps to `vitest run` and covers everything in `src/__tests__/**` and `tests/**` **except**
`src/__tests__/integration/**` (which has its own config).

### 2a. Full Unit Test Suite

**Purpose:** Exercises all indexer logic — event parsing, poller, reorg handling, reconciler,
keeper, cache, SSE, rate limiting, health, metrics, API routes, and more — using mocked
dependencies (no live Postgres or Redis).

**Command:**
```bash
cd indexer
npm test
# equivalent to: npx vitest run
```

**Config:** `indexer/vitest.config.mts`  
**Includes:** `src/__tests__/**/*.test.ts`, `tests/**/*.test.ts`  
**Excludes:** `src/__tests__/integration/**`

**Prerequisites:** Node.js 20, `npm ci` from workspace root (workspace links `@elcarehub/config`
and `@elcarehub/contract-abi`), `npx prisma generate`  
**Docker required:** No  
**Network required:** No  
**Secrets required:** No  
**Typical duration:** 60–180 seconds  
**CI job:** `indexer-tests.yml` → `unit-tests` (step "Run all unit tests")

---

### 2b. Unit Tests with Coverage

**Purpose:** Same suite as 2a with v8 coverage enabled. Fails CI when any metric drops below the
configured thresholds: statements 60%, branches 50%, functions 55%, lines 60%.

**Command:**
```bash
cd indexer
npx vitest run --coverage
```

**Prerequisites:** Same as 2a  
**Docker required:** No  
**Network required:** No  
**Typical duration:** 90–240 seconds (coverage instrumentation adds overhead)  
**CI job:** `indexer-tests.yml` → `unit-tests` (step "Run unit tests with coverage"); report
uploaded as artifact `indexer-coverage`

---

### 2c. Gate Tests (run individually in CI)

These tests are part of the full unit suite but are run separately in CI to surface failures
earlier with focused output. Each can be run in isolation during development.

| Test file | Purpose | Command |
|---|---|---|
| `tests/auth-policy-matrix.test.ts` | Fails when a new route is unclassified in `ROUTE_POLICY_MATRIX` or an operator route loses its security declaration | `npx vitest run tests/auth-policy-matrix.test.ts` |
| `tests/query-cost.test.ts` | Fails when over-budget queries are not rejected before DB access | `npx vitest run tests/query-cost.test.ts` |
| `tests/openapi-contract.test.ts` | Fails when a new route has no OpenAPI path entry | `npx vitest run tests/openapi-contract.test.ts` |
| `tests/openapi-runtime-contract.test.ts` | Fails when a route returns a shape not accepted by its OpenAPI schema | `npx vitest run tests/openapi-runtime-contract.test.ts` |
| `src/__tests__/cache-service.test.ts` | Fails when thundering-herd coalescing, timeout, or poisoning protection regresses | `npx vitest run src/__tests__/cache-service.test.ts` |

All commands run from the `indexer/` directory. No Docker required. Each takes < 10 seconds.  
**CI job:** `indexer-tests.yml` → `unit-tests` (individual named steps)

---

### 2d. Notable Unit Test Files by Topic

A maintainer changing a specific subsystem should run the matching test(s) directly:

| Subsystem | Test file(s) | Focus |
|---|---|---|
| Cache middleware | `src/__tests__/cache-middleware.test.ts`, `cache-service.test.ts`, `cache-invalidation.test.ts` | HTTP cache, thundering-herd lock, invalidation |
| Redis connection | `src/__tests__/redis.test.ts`, `redis-ops-docs.test.ts` | Connection lifecycle, reconnect, fail-open |
| Event parsing / XDR decode | `src/__tests__/parser.test.ts`, `event-decode.test.ts`, `event-parsing-test` (see `tests/`) | XDR decode, schema version, dead-letter routing |
| Poller / stall detection | `src/__tests__/poller.test.ts`, `stall.test.ts`, `last-poll-timestamp.test.ts` | Poll loop, stall gauge, watchdog restart |
| Reorg handling | `src/__tests__/reorg.test.ts`, `reorg-confirmation.test.ts`, `reorg-full-rollback.test.ts` | Shallow and deep reorg, rollback |
| Reconciler | `src/__tests__/reconciler.test.ts`, `financial-reconciler.test.ts` | On-chain drift detection, repair |
| Keeper | `src/__tests__/keeper-unit.test.ts`, `keeper-integration.test.ts` | Expire listings, finalize auctions, reclaim offers |
| Backfill / gap repair | `src/__tests__/backfill.test.ts`, `backfill-unit.test.ts`, `backfill-range-validation.test.ts`, `backfill-checkpoint-boundary.test.ts` | Gap creation, batch sizing, boundary conditions |
| SSE / realtime | `src/__tests__/sse.test.ts`, `realtime-hub.test.ts`, `realtime-stream-ids.test.ts` | Event fan-out, replay, degraded mode |
| Rate limiting / abuse detection | `src/__tests__/rate-limit.test.ts`, `abuse-detection.test.ts` | Per-route limits, quota, blocklist |
| Health / readiness | `src/__tests__/health.test.ts`, `readyz.test.ts`, `db-health.test.ts` | `/health`, `/readyz`, dependency checks |
| DB pool | `src/__tests__/db-pooling.test.ts`, `query-plan-regression.test.ts` | Pool sizing, slow-query detection |
| Auth / CORS | `src/__tests__/cors.test.ts`, `issue-443-api-sse-auth.test.ts` | CORS headers, SSE auth |
| Snapshots | `src/__tests__/snapshot.test.ts` | Ledger snapshot writes and RPC verification |
| Dead-letter queue | `src/__tests__/dead-letter.test.ts`, `dead-letter-admin.test.ts` | Routing, replay, admin API |
| Lease / leader election | `src/__tests__/lease.test.ts`, `fenced-lease.test.ts` | Advisory lock, fencing tokens |
| Logging / redaction | `src/__tests__/logger.test.ts`, `log-redaction.test.ts` | Structured JSON, PII redaction |
| Financial integrity | `src/__tests__/financial-integrity-constraints.test.ts` | Protocol fee / royalty accounting constraints |
| Metrics | `src/__tests__/metrics.test.ts`, `business-metrics.test.ts` | Prometheus counter/gauge/histogram registration |

---

### 2e. Integration Tests

**Purpose:** Verifies indexer behaviour against **real Postgres and Redis** containers spun up
via [Testcontainers](https://testcontainers.com). These tests prove end-to-end cache behaviour,
real parser output, real reorg detection, and real API responses.

**Command:**
```bash
cd indexer
npm run test:integration
# equivalent to: npx vitest run --config vitest.integration.config.mts
```

**Config:** `indexer/vitest.integration.config.mts`  
**Test files:**

| File | What it tests |
|---|---|
| `src/__tests__/integration/cache.integration.test.ts` | Cache middleware serves second request from Redis (not DB); proves cache population and TTL |
| `src/__tests__/integration/listings-api.integration.test.ts` | Full API response shape against a real DB |
| `src/__tests__/integration/parser.integration.test.ts` | XDR event parsing against real fixtures |
| `src/__tests__/integration/reorg.integration.test.ts` | Reorg detection and rollback with real DB state |

**Support files:** `globalSetup.ts` (starts Testcontainers), `helpers.ts`, `setup-env.ts`,
`deterministic-env.ts`

**Prerequisites:** Node.js 20, Docker (Testcontainers pulls `postgres:16` and `redis:7`)  
**Docker required:** **Yes**  
**Network required:** Docker image pull on first run (images cached locally thereafter)  
**Secrets required:** No  
**Typical duration:** 60–180 seconds (container startup dominates)  
**CI job:** Not in CI — run locally before merging cache, parser, or reorg changes.  
**Note:** `fileParallelism: false` — tests run serially to avoid container port conflicts.

---

### 2f. Additional Top-Level Tests (`indexer/tests/`)

These files live outside `src/__tests__/` but are included by `vitest.config.mts` and run as
part of `npm test`.

| File | Purpose |
|---|---|
| `tests/archive-retention.test.ts` | Retention / archival policy enforcement |
| `tests/auth-middleware.test.ts` | Auth middleware edge cases |
| `tests/auth-policy-matrix.test.ts` | Route → policy classification gate _(also run as CI gate — see 2c)_ |
| `tests/cache-service.test.ts` | Additional cache-service coverage |
| `tests/collection-conformance.test.ts` | TypeScript-side collection interface conformance |
| `tests/event-parsing.test.ts` | Event parsing helpers |
| `tests/event-schema-versioning.test.ts` | Schema version handling |
| `tests/multi-contract-cursor.test.ts` | Multi-contract cursor tracking |
| `tests/openapi-contract.test.ts` | OpenAPI static contract gate _(also run as CI gate)_ |
| `tests/openapi-runtime-contract.test.ts` | OpenAPI runtime contract gate _(also run as CI gate)_ |
| `tests/query-cost.test.ts` | Query cost model gate _(also run as CI gate)_ |
| `tests/rate-limit-middleware.test.ts` | Rate-limit middleware |
| `tests/rpc-pagination.test.ts` | RPC adaptive pagination |

---

## 3. Scripts / CI Gates

### 3a. Migration Safety Lint

**Purpose:** Detects destructive SQL patterns (`DROP TABLE`, `DROP COLUMN`, `ALTER COLUMN TYPE`,
`RENAME`, `TRUNCATE`, bulk `DELETE`) in migration files. Blocks merge on destructive patterns;
zero-downtime assessment is advisory only.

**Command:**
```bash
bash scripts/migrations/lint-migration.sh
```

**Prerequisites:** Bash  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `migration-safety`

---

### 3b. Configuration Validation

**Purpose:** Validates all required environment variables are present and conformant (network
passphrase, contract ID format, URL shapes, etc.) using safe non-secret placeholder values.

**Command:**
```bash
node scripts/validate-config.js
```

**Prerequisites:** Node.js 20, `npm ci` from workspace root (builds `packages/config`)  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `config-validation`

---

### 3c. Contract / Network Config Consistency

**Purpose:** Fails when contract IDs or Stellar network settings disagree across the frontend,
indexer, shared config package, or the deploy scripts' hardcoded `--network-passphrase`.

**Command:**
```bash
node scripts/check-contract-network-consistency.mjs
```

**Prerequisites:** Node.js 20  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `contract-network-consistency`

---

### 3d. Advisory Exceptions Register

**Purpose:** Fails when an exception in `docs/advisory-exceptions.md` is expired, lacks an owner,
or when a `.cargo/audit.toml` ignore entry has no documented exception row.

**Command:**
```bash
node scripts/check-advisory-exceptions.mjs
```

**Prerequisites:** Node.js 20  
**Docker required:** No  
**Network required:** No  
**Typical duration:** < 5 seconds  
**CI job:** `ci.yml` → `advisory-exceptions`

---

### 3e. Release Artifact Verifier Tests

**Purpose:** Offline test suite for `scripts/release/verify-artifact.sh`. Verifies identity
regexp binding, metacharacter escaping, tamper detection (modified artifacts, corrupted
checksums, missing signatures). All external tools replaced by in-test stubs — no network,
no real cosign or `gh` calls.

**Commands:**
```bash
# Identity and regexp tests
bash scripts/release/verify-artifact.test.sh

# Tamper-detection tests
bash scripts/release/verify-artifact-tamper.test.sh
```

**Prerequisites:** Bash  
**Docker required:** No  
**Network required:** No  
**Secrets required:** No  
**Typical duration:** < 10 seconds  
**CI job:** `release-verifier-tests.yml` → `verifier-tests`

---

## 4. Frontend (Next.js)

### 4a. Wallet Failure Matrix (E2E)

**Purpose:** Runs a Playwright matrix of wallet failure scenarios (rejected transaction, network
error, insufficient funds, timeout, etc.) against a mock-chain frontend dev server. No real
wallet, RPC endpoint, or indexer is contacted — failures are injected deterministically
in-process via `NEXT_PUBLIC_E2E_MOCK_CHAIN=true`.

**Command:**
```bash
cd frontend/elcarehub-app
npm run test:e2e:wallet-matrix
```

**Prerequisites:** Node.js 20, `npm ci` from workspace root, Playwright Chromium
(`npx playwright install --with-deps chromium`)  
**Docker required:** No  
**Network required:** No (mock chain, no external calls)  
**Secrets required:** No  
**Typical duration:** 2–5 minutes  
**CI job:** `e2e-wallet-failure-matrix.yml` → `wallet-failure-matrix`; report uploaded as
`wallet-failure-matrix-report`

---

## 5. Live E2E (Staging)

These tests require a fully running staging stack and are **not** run on every PR.

### 5a. Post-Deploy Smoke

**Purpose:** Health gate and smoke validation after each deployment. Runs the six gates in
`scripts/deploy/health-gate.sh` (liveness, readiness, DB+Redis health, OpenAPI schema,
frontend, `GET /listings`). Used in CI and can be run manually against any environment.

**Command:**
```bash
INDEXER_URL=https://staging-indexer.example.com \
HEALTH_DETAILS_TOKEN=$TOKEN \
./scripts/deploy/health-gate.sh
```

**Prerequisites:** `curl`, `python3`, running indexer  
**Docker required:** No  
**Network required:** Yes — live indexer  
**Secrets required:** `HEALTH_DETAILS_TOKEN` (optional for Gate 3)  
**Typical duration:** 30–120 seconds  
**CI job:** `.github/workflows/post-deploy-smoke.yml` (runs after each deployment)

---

### 5b. Disaster Recovery Game Day (Combined Infrastructure Failure)

**Purpose:** Live staging exercise simulating simultaneous indexer loss, database restore, RPC
provider change, and SSE reconnection. Tests actual recovery procedures with real
infrastructure.

**Command:** Follow `docs/runbooks/game-day-scenario-combined-failure.md` — no single
command; each phase is a manual sequence.

**Prerequisites:** Full staging environment, backup restore scripts, multiple RPC providers,
monitoring stack  
**Docker required:** Yes (staging stack)  
**Network required:** Yes (Stellar Testnet RPC)  
**Secrets required:** Yes (`STAGING_DB_URL`, `TEST_ENCRYPTION_KEY`, RPC credentials)  
**Typical duration:** 90–120 minutes  
**CI job:** None — run manually on the quarterly schedule in `docs/runbooks/tabletop-exercises.md`

---

### 5c. Redis Cache Game Day

**Purpose:** Validates that Redis cache degradation does not cause database overload or incorrect
API behavior. Exercises all Redis fail-open surfaces and verifies cache recovery.

**Command:** Follow `docs/runbooks/game-day-scenario-redis-outage.md` — manual phase sequence.

**Prerequisites:** Staging indexer with Prometheus scraping, Docker Compose stack, `redis-cli`  
**Docker required:** Yes (`docker compose stop redis`)  
**Network required:** No (uses local staging stack)  
**Secrets required:** No  
**Typical duration:** 60–90 minutes  
**CI job:** None — run quarterly

---

## 6. Load Testing

**Purpose:** Measures API throughput, latency at P50/P95/P99, SSE connection scaling, and
Redis cache hit rate under sustained concurrent load using [k6](https://k6.io). Compares
results against a stored baseline and fails if any threshold regresses.

**Not a PR gate** — results never block a merge. Runs automatically on pushes to `main` (short
mode) and nightly (soak mode).

**Commands:**
```bash
# Short run (~10 min) — API load + SSE load
cd load-tests
npm run load-test

# Soak run (~40 min) — sustained load
npm run load-test:soak

# Seed the load-test database before running
npm run seed
```

**k6 test scripts:**
- `load-tests/k6/api-load.js` — HTTP API load (listings, auctions, search, wallet activity)
- `load-tests/k6/sse-load.js` — SSE connection load (concurrent streams, reconnect latency)

**Prerequisites:** Docker (isolated Postgres + Redis at non-standard ports 5433/6380), `k6`
(`apt install k6` or `brew install k6`), Node.js 20  
**Docker required:** **Yes** (`load-tests/docker-compose.load-test.yml` starts the isolated stack)  
**Network required:** No (self-contained stack)  
**Secrets required:** No  
**Typical duration:** Short ~10–15 min, Soak ~40–50 min  
**CI job:** `load-tests.yml` → `load-test`; triggers on push to `main`, nightly cron, and
`workflow_dispatch`. Results uploaded as artifact `load-test-results-<run-id>` (retained 30 days).

---

## 7. Mutation Testing (Rust)

**Purpose:** Uses [cargo-mutants](https://mutants.rs) to systematically introduce mutations into
high-priority Rust contract modules and verify the existing test suite catches each one. Reports
a killed/survived ratio per module. A low score on `math.rs`, `contract.rs`, or `escrow.rs`
indicates test gaps in critical financial logic.

**Targeted modules:**
- `contracts/soroban-marketplace/src/math.rs`
- `contracts/soroban-marketplace/src/contract.rs`
- `contracts/soroban-marketplace/src/storage.rs`
- `contracts/soroban-marketplace/src/escrow.rs`
- `contracts/launchpad/src/contract.rs`

**Commands:**
```bash
# PR mode — changed files only
bash mutation-tests/run-mutation-tests.sh

# Full run — all modules
FULL=1 bash mutation-tests/run-mutation-tests.sh

# Single file
FILE=contracts/soroban-marketplace/src/math.rs bash mutation-tests/run-mutation-tests.sh
```

**Prerequisites:** Rust stable toolchain, `cargo install cargo-mutants --locked`  
**Docker required:** No  
**Network required:** No  
**Typical duration:** PR mode 15–30 min, full run 60–90 min  
**CI job:** `mutation-tests.yml`
- PR trigger: `mutation-pr` job, runs on PRs touching the five target files, 45-min timeout
- Nightly: `mutation-full` job at 02:00 UTC, 90-min timeout; posts trend summary comment on `main`
- Manual: `mutation-file` job for a single target file

Results uploaded as artifacts (14 days for PR/file runs, 30 days for full runs).

---

## CI Job Summary

| CI job (file → job name) | Trigger | Blocks PR merge? | Docker? | Network? | Secrets? |
|---|---|---|---|---|---|
| `ci.yml → check` | push / PR | **Yes** | No | No | No |
| `ci.yml → contract-error-coverage` | push / PR | **Yes** | No | No | No |
| `ci.yml → event-schema-lint` | push / PR | **Yes** | No | No | No |
| `ci.yml → migration-safety` | push / PR | **Yes** | No | No | No |
| `ci.yml → config-validation` | push / PR | **Yes** | No | No | No |
| `ci.yml → contract-network-consistency` | push / PR | **Yes** | No | No | No |
| `ci.yml → advisory-exceptions` | push / PR | **Yes** | No | No | No |
| `indexer-tests.yml → unit-tests` | push / PR (indexer paths) | **Yes** | No | No | No |
| `e2e-wallet-failure-matrix.yml → wallet-failure-matrix` | push / PR (frontend paths) | **Yes** | No | No | No |
| `release-verifier-tests.yml → verifier-tests` | push / PR (verifier paths) | **Yes** | No | No | No |
| `post-deploy-smoke.yml` | post-deployment | No (advisory) | No | **Yes** | Optional |
| `load-tests.yml → load-test` | push to main, nightly, manual | No | **Yes** | No | No |
| `mutation-tests.yml → mutation-pr` | PR (Rust contract paths) | No (advisory) | No | No | No |
| `mutation-tests.yml → mutation-full` | Nightly, manual | No | No | No | No |
