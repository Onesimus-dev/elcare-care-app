# Metrics Cardinality Rules

> **Issue #1265.** **Applies to:** [`indexer/src/metrics.ts`](../indexer/src/metrics.ts),
> [`indexer/src/contract-registry-metrics.ts`](../indexer/src/contract-registry-metrics.ts),
> and [`indexer/src/recovery-metrics.ts`](../indexer/src/recovery-metrics.ts).

Prometheus metrics must use **strictly bounded** label values to prevent time-series explosion and preserve dashboard comparability across releases.

## 1. Allowed label matrix

| Label | Source / Pattern | Example values | Bounded? | Metric module |
|---|---|---|---|---|
| `deployment` | `DEPLOYMENT_ENV` | `production`, `staging`, `development` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `release` | `RELEASE_VERSION` | `1.4.2` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `network` | `STELLAR_NETWORK` | `mainnet`, `testnet`, `futurenet` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `contract` | `CONTRACT_ID` | Configured contract id (one per deployment) | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `contract_id` | Registry config | Tracked Soroban `C…` contract address | Yes (small finite config set) | `contract-registry-metrics.ts` |
| `label` | Registry config | `marketplace`, `launchpad` | Yes | `contract-registry-metrics.ts` |
| `contract_type` | Registry enum | `marketplace`, `launchpad` | Yes | `contract-registry-metrics.ts` |
| `provider` | `RPC_PROVIDER` | `stellar-rpc` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `lease_role` | `WORKER_LEASE_ROLE` | `indexer` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `instance` | `INDEXER_INSTANCE_ID` | `indexer-0` | Yes | `metrics.ts` (`DASHBOARD_LABELS`) |
| `route` | Express route template | `/listings`, `/listings/:id`, `/search` | Yes (never raw URL with IDs) | `metrics.ts` |
| `status` | HTTP status code / class | `200`, `400`, `429`, `500` | Yes | `metrics.ts` |
| `event_type` | `TOPIC_MAP` enum | `listing_created`, `auction_bid` | Yes | `metrics.ts` |
| `schema_version` | Event version int | `0`, `1` | Yes | `metrics.ts` |
| `from` / `to` | Recovery FSM states | `sync`, `retry`, `gap_repair`, `reorg_rollback`, `halted` | Yes | `recovery-metrics.ts` |
| `operation` | RPC operation name | `getLatestLedger`, `getEvents` | Yes | `metrics.ts` |

## 2. Forbidden labels (never allow)

- Wallet addresses (`G…`) or user IDs
- Transaction hashes or ledger sequence numbers
- Raw URLs, query strings, or unnormalized paths (e.g. `/listings/12345`)
- Client IP addresses (use bounded `key_type` buckets in abuse-detection metrics)
- Free-form error messages or stack traces

## 3. Approval process for new labels

1. Propose the new label name, finite value set, and estimated cardinality in the PR description.
2. Confirm the label does not appear in Section 2 (Forbidden labels).
3. Update this document and add/update unit assertions in `indexer/src/__tests__/metrics.test.ts`.
4. Obtain review from `@org/backend-lead-indexer`.
