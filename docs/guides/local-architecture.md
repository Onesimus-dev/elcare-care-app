# Local Architecture Guide

This guide provides a comprehensive overview of ElcareHub's system architecture for local development, detailing how individual components interact, where key business logic resides, and how to troubleshoot end-to-end issues across service boundaries.

---

## 1. System Overview

ElcareHub is a full-stack decentralized marketplace for African art built on the **Stellar Blockchain** using **Soroban Smart Contracts**. The local environment consists of three primary application tiers supported by infrastructure services.

### Service boundaries and ownership

```
┌──────────────────────────────────────────────────────────────────────────────┐
│                          BROWSER TIER                                        │
│              Next.js 14 App Router  (port 3000)                              │
│              env: NEXT_PUBLIC_* variables                                     │
│                                                                              │
│  ┌────────────────────┐  ┌──────────────────────────────────────────────┐   │
│  │  Wallet Adapters   │  │  Frontend Routes  (App Router)               │   │
│  │  Freighter ext.    │  │  /marketplace  /auctions  /launchpad         │   │
│  │  Magic.link SDK    │  │  /admin  /collections  /wallet               │   │
│  │  NEXT_PUBLIC_      │  │                                              │   │
│  │  MAGIC_API_KEY     │  │  Indexer client: src/lib/indexer.ts          │   │
│  └────────┬───────────┘  │  Contract client: src/lib/contract.ts       │   │
│           │ Signs WASM   │  Wallet context: context/WalletContext.tsx   │   │
│           │ transactions └──────────────┬───────────────────────────────┘   │
└───────────┼──────────────────────────── │ ──────────────────────────────────┘
            │                             │
            │  Stellar transactions        │  HTTP REST + SSE
            ▼                             ▼
┌─────────────────────────┐    ┌─────────────────────────────────────────────┐
│  BLOCKCHAIN TIER        │    │  INDEXER TIER                               │
│  Stellar Soroban RPC    │    │  Node.js + Express  (port 4000)             │
│  env: STELLAR_RPC_URL   │◄───│  env: DATABASE_URL, REDIS_URL,              │
│       STELLAR_NETWORK_  │RPC │       STELLAR_RPC_URL,                      │
│       PASSPHRASE        │poll│       STELLAR_NETWORK_PASSPHRASE,           │
│       MARKETPLACE_      │    │       OPERATOR_TOKEN,                       │
│       CONTRACT_ID       │    │       HEALTH_DETAILS_TOKEN                  │
│                         │    │                                             │
│  Soroban Smart          │    │  ┌─────────────────────────────────────┐   │
│  Contracts:             │    │  │  REST API  (indexer/src/api/)        │   │
│  • Marketplace          │    │  │  routes.ts — all endpoints          │   │
│  • Launchpad            │    │  │  cache-middleware.ts — HTTP cache    │   │
│  • NFT collections      │    │  │  etag-middleware.ts — 304 support   │   │
│    (ERC-721, ERC-1155)  │    │  │  abuse-detection.ts — rate limits   │   │
│                         │    │  │  auth-middleware.ts — operator auth │   │
└─────────────────────────┘    │  └─────────────────────────────────────┘   │
                               │                                             │
                               │  ┌─────────────────────────────────────┐   │
                               │  │  Ingestion pipeline                 │   │
                               │  │  poller.ts    — RPC event polling   │   │
                               │  │  event-sync.ts — XDR decoding       │   │
                               │  │  parser.ts    — event hashing       │   │
                               │  │  reorg.ts     — hash continuity     │   │
                               │  │  gap-repair.ts — gap detection      │   │
                               │  │  backfill.ts  — ledger replay CLI   │   │
                               │  └─────────────────────────────────────┘   │
                               │                                             │
                               │  ┌─────────────────────────────────────┐   │
                               │  │  Async / background                 │   │
                               │  │  keeper/   — TTL renewal, finalize  │   │
                               │  │  realtime/ — Redis Streams SSE hub  │   │
                               │  │  notification/ — delivery pipeline  │   │
                               │  │  financial-reconciler.ts            │   │
                               │  └─────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────────────────┘
            │                        │                     │
            ▼                        ▼                     ▼
┌──────────────────┐   ┌──────────────────────┐   ┌──────────────────────────┐
│  PostgreSQL      │   │  Redis 7.x           │   │  Pinata / IPFS           │
│  port 5432       │   │  port 6379           │   │  env: PINATA_JWT         │
│  env: DATABASE_  │   │  env: REDIS_URL      │   │       NEXT_PUBLIC_       │
│       URL        │   │                      │   │       PINATA_GATEWAY     │
│                  │   │  • HTTP response      │   │                          │
│  Prisma ORM      │   │    cache (TTL-based) │   │  NFT artwork images      │
│  prisma/         │   │  • Thundering-herd   │   │  Metadata JSON           │
│  schema.prisma   │   │    lock (NX PX)      │   │  (CID stored on-chain    │
│                  │   │  • SSE fan-out        │   │   and in DB)             │
│  Tables:         │   │    (Redis Streams)   │   │                          │
│  Listing         │   │  • Abuse quota +     │   │  Fallback gateways:      │
│  Auction + Bid   │   │    blocklist         │   │  cloudflare-ipfs.com     │
│  Offer           │   │                      │   │  ipfs.io                 │
│  Collection      │   │  redis-key-registry  │   │  dweb.link               │
│  MarketplaceEvent│   │  .md for key shapes  │   └──────────────────────────┘
│  SyncState       │   └──────────────────────┘
│  LedgerCheckpoint│
│  TrackedContract │
│  DeadLetterEvent │
└──────────────────┘
```

### Request-flow legend

| Symbol | Meaning |
|---|---|
| `───►` | Synchronous HTTP / RPC request |
| `RPC poll` | Periodic polling (default every 5 s, `POLL_INTERVAL_MS`) |
| Dashed arrow | Asynchronous / fire-and-forget |
| Labelled box | Service boundary (separate process or container) |
| `env:` annotation | Environment variable or config source |

---

## 2. Asynchronous paths

```
┌───────────────┐
│  Poller       │──── polls Stellar RPC every POLL_INTERVAL_MS (5 s)
│  poller.ts    │
└──────┬────────┘
       │ ingests ledger window
       ▼
┌───────────────┐     ┌──────────────────┐     ┌───────────────────┐
│  Parser       │────►│  PostgreSQL       │────►│  cache-            │
│  parser.ts    │     │  (MarketplaceEvent│     │  invalidation.ts   │
│  event-sync.ts│     │   Listing, etc.)  │     │  (pattern delete)  │
└───────────────┘     └──────────────────┘     └───────────────────┘
                                │
                                │ emitSSEEvent()
                                ▼
                      ┌──────────────────┐     ┌───────────────────┐
                      │  realtime/hub.ts  │────►│  Redis Streams    │
                      │  (SSE fan-out)   │     │  sse:events       │
                      └──────────────────┘     └───────────────────┘
                                │                        │
                                │ PUBLISH                │ XRANGE replay
                                ▼                        ▼
                      ┌──────────────────┐     ┌───────────────────┐
                      │  Browser SSE     │◄────│  Reconnecting     │
                      │  clients         │     │  clients (Last-   │
                      │  GET /events     │     │  Event-ID header) │
                      └──────────────────┘     └───────────────────┘
```

**Backfill** (`backfill.ts`): CLI command replays a ledger range. Triggered manually or by the gap-repair worker (`GAP_REPAIR_ENABLED=true`). Writes to the same DB tables as the poller.

**Cache warming** (`cache-warmer.ts`): On indexer startup, pre-populates the first page of active listings, auctions, and recent activity in Redis. Keys are identical to what `cacheMiddleware` writes so subsequent requests hit cache immediately.

**Notification delivery** (`notification/`): Post-event pipeline triggered after DB write. Sends user notifications asynchronously; does not block ingestion.

**Keeper** (`keeper/`): Permissionless contract calls (`expire_listing`, `finalize_auction`, `reclaim_offer`). Runs on a configurable interval; controlled by `KEEPER_ENABLED` env var.

---

## 3. External dependencies

| Dependency | Config source | Failure mode |
|---|---|---|
| Stellar RPC | `STELLAR_RPC_URL` | Ingestion stalls; fallback via [rpc-fallback-activation.md](../runbooks/rpc-fallback-activation.md) |
| Stellar network passphrase | `STELLAR_NETWORK_PASSPHRASE` | All transactions fail with `tx_bad_auth` if mismatched |
| Marketplace contract | `MARKETPLACE_CONTRACT_ID` | Contract calls fail; indexer events not parseable |
| PostgreSQL | `DATABASE_URL` | Full outage; see [database-outage.md](../runbooks/database-outage.md) |
| Redis | `REDIS_URL` | Degraded (cache misses, SSE falls back to in-memory ring); see [redis-outage.md](../runbooks/redis-outage.md) |
| Pinata / IPFS | `PINATA_JWT`, `NEXT_PUBLIC_PINATA_GATEWAY` | New listing creation blocked; existing images unloadable; see [pinata-outage.md](../runbooks/pinata-outage.md) |
| Freighter extension | `NEXT_PUBLIC_STELLAR_NETWORK_PASSPHRASE` | Users cannot sign transactions; see [wallet-incompatibility.md](../runbooks/wallet-incompatibility.md) |
| Magic.link | `NEXT_PUBLIC_MAGIC_API_KEY` | Email/passkey login unavailable; Freighter still works |

---

## 4. Owning Files & Repository Structure

| Component | Responsible Directory / File | Description |
|---|---|---|
| **Smart Contracts** | [`contracts/soroban-marketplace/src/contract.rs`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/contracts/soroban-marketplace/src/contract.rs) | Marketplace core logic (listings, auctions, offers, royalties) |
| | [`contracts/soroban-marketplace/src/types.rs`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/contracts/soroban-marketplace/src/types.rs) | Contract data types and error codes (`MarketplaceError`) |
| | [`contracts/soroban-marketplace/src/storage.rs`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/contracts/soroban-marketplace/src/storage.rs) | Soroban persistent & instance storage helpers — see [Storage Retention & TTL Maintenance](file:///Users/sam/Desktop/Grantfox/elcare-care-app/docs/guides/storage-retention.md) for the retention policy and bounded cleanup entry points |
| | [`contracts/launchpad/src/lib.rs`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/contracts/launchpad/src/lib.rs) | NFT Collection deployer factory contract |
| **Indexer** | [`indexer/src/poller.ts`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/indexer/src/poller.ts) | Soroban RPC polling engine & transaction management |
| | [`indexer/src/event-sync.ts`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/indexer/src/event-sync.ts) | Event extraction and batch application |
| | [`indexer/src/parser.ts`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/indexer/src/parser.ts) | XDR topic decoding & event hashing (`computeEventHash`) |
| | [`indexer/prisma/schema.prisma`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/indexer/prisma/schema.prisma) | PostgreSQL database schema definition |
| **Frontend** | [`frontend/elcarehub-app/src/lib/contract.ts`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/frontend/elcarehub-app/src/lib/contract.ts) | Soroban SDK client wrapper for invoke operations |
| | [`frontend/elcarehub-app/src/lib/indexer.ts`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/frontend/elcarehub-app/src/lib/indexer.ts) | Client fetching data from indexer REST endpoints |
| | [`frontend/elcarehub-app/src/context/WalletContext.tsx`](file:///Users/sam/Desktop/Grantfox/elcare-care-app/frontend/elcarehub-app/src/context/WalletContext.tsx) | Wallet connection & signing context provider |

---

## 5. Core Local Commands

### 1. Start Infrastructure (PostgreSQL & Redis)
```bash
cd indexer
docker compose up -d db redis
```
*Expected output:* `Container indexer-db-1  Started`, `Container indexer-redis-1  Started`

### 2. Run Database Migrations
```bash
cd indexer
npx prisma migrate dev
```
*Expected output:* `Already in sync` or `The following migration(s) have been applied`

### 3. Start Indexer Dev Server
```bash
cd indexer
npm run dev
```
*Expected output:* `[info] Indexer listening on port 4000`

### 4. Start Frontend Dev Server
```bash
cd frontend/elcarehub-app
npm run dev
```
*Expected output:* `Ready in 1.5s` on `http://localhost:3000`

### 5. Execute Smart Contract Tests
```bash
cargo test
```
*Expected output:* `test result: ok. X passed; 0 failed`

---

## 6. End-to-End Decision Tree & Diagnostic Steps

When an issue occurs locally (e.g. user purchases an artwork but UI doesn't update), follow this decision tree to isolate the boundary:

```
                  [ Issue Reported / UI Out of Sync ]
                                  │
                                  ▼
               Check Browser Console & Network Tab
                                  │
         ┌────────────────────────┴────────────────────────┐
         ▼                                                 ▼
[ Transaction Failed / Signing Error ]          [ REST/SSE Response Outdated ]
         │                                                 │
         ▼                                                 ▼
   Go to Guide:                                  Check Indexer Health
   Frontend Transaction Debugging                `GET http://localhost:4000/healthz`
                                                           │
                                           ┌───────────────┴───────────────┐
                                           ▼                               ▼
                                    [ Health OK ]                  [ Health Failing ]
                                           │                               │
                                           ▼                               ▼
                                 Check Indexer Logs              Check Infrastructure
                                 `stalled` or RPC errors?       PostgreSQL / Redis running?
                                           │                               │
                                   ┌───────┴───────┐                       ▼
                                   ▼               ▼             Go to Guide: Database
                             Go to Guide:     Go to Guide:       Migrations & Indexer Ingestion
                             Indexer Ingest   Event Parsing
```

---

## 7. Safe Redaction Guidance

> [!WARNING]
> When collecting logs or reporting architecture issues, **NEVER** expose sensitive keys or secret values.

* **Never share or log:**
  * Secret keys / Private keys starting with `S...` (e.g. `SD...`)
  * Wallet seed phrases / Mnemonic words (12 or 24 words)
  * Database passwords or full `DATABASE_URL` strings containing passwords
  * IPFS API Secrets or Pinata JWT tokens
* **Always redact before sharing logs:**
  ```text
  # BAD:
  DATABASE_URL="postgresql://postgres:MySecretPass123@localhost:5432/elcarehub"
  SECRET_KEY="SBXXXXXXXXXXXXX..."

  # GOOD:
  DATABASE_URL="postgresql://postgres:[REDACTED]@localhost:5432/elcarehub"
  SECRET_KEY="[REDACTED_STELLAR_SECRET_KEY]"
  ```
