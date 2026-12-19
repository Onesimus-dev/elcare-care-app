# ElcareHub Documentation Index

This index is the single entry point for every contributor role.
Two links from here reach any guide, runbook, or policy in the repository.

---

## Which document should I read?

| I want to… | Start here |
|---|---|
| Set up the project for the first time | [Getting Started](#getting-started) |
| Understand how the services fit together | [Architecture](#architecture) |
| Write or run tests | [Development & Testing](#development--testing) |
| Deploy a new version | [Operations & Deployment](#operations--deployment) |
| Respond to an active incident | [Incident Response](#incident-response) |
| Review or report a security issue | [Security & Privacy](#security--privacy) |
| Check accessibility compliance | [Accessibility](#accessibility) |
| Look up an API or event schema | [Reference](#reference) |

---

## Getting Started

| Document | What it covers |
|---|---|
| [README.md](../README.md) | Project overview, quick-start commands, tech stack, environment variables |
| [CONTRIBUTING.md](../CONTRIBUTING.md) | Branch workflow, test matrix, coverage thresholds, adding new tests |
| [CHANGELOG.md](../CHANGELOG.md) | Release history and version changes |
| [docs/guides/local-architecture.md](guides/local-architecture.md) | Full local setup, service communication, and end-to-end diagnostic flow |
| [docs/guides/database-migrations.md](guides/database-migrations.md) | Prisma schema updates, rollback resolution, zero-downtime rules |

---

## Architecture

| Document | What it covers |
|---|---|
| [docs/guides/local-architecture.md](guides/local-architecture.md) | Service boundaries, ports, data flow, and troubleshooting decision tree |
| [docs/guides/indexer-ingestion.md](guides/indexer-ingestion.md) | RPC polling, re-org detection, stall recovery, ledger gap backfilling |
| [docs/guides/event-parsing.md](guides/event-parsing.md) | Soroban XDR event decoding, Zod schemas, topic resolution |
| [docs/guides/indexer-consumer-guide.md](guides/indexer-consumer-guide.md) | REST and SSE consumer integration guide |
| [docs/sse-protocol.md](sse-protocol.md) | Server-Sent Events wire protocol specification |
| [docs/event-schema-reference.md](event-schema-reference.md) | Canonical event type schemas and field definitions |
| [docs/api-versioning-policy.md](api-versioning-policy.md) | API versioning rules and compatibility guarantees |
| [docs/guides/storage-retention.md](guides/storage-retention.md) | Soroban persistent storage TTLs and bounded cleanup |
| [docs/retention-archival.md](retention-archival.md) | Event history tiered retention and archival |

---

## Development & Testing

| Document | What it covers |
|---|---|
| [docs/guides/contract-testing.md](guides/contract-testing.md) | Building WASM, Rust unit tests, debugging contract errors |
| [docs/guides/frontend-transaction-debugging.md](guides/frontend-transaction-debugging.md) | Wallet connection, transaction lifecycle, error mapping, E2E testing |
| [docs/guides/event-deduplication.md](guides/event-deduplication.md) | Idempotency guarantees and duplicate-event handling |
| [docs/test-inventory.md](test-inventory.md) | Authoritative list of every test suite, what it covers, and CI location |
| [docs/COVERAGE_POLICY.md](COVERAGE_POLICY.md) | Coverage thresholds per layer and enforcement rules |
| [docs/guides/database-migrations.md](guides/database-migrations.md) | Schema migration workflow and rollback procedures |
| [docs/guides/cors-validation.md](guides/cors-validation.md) | CORS policy and validation test procedures |

---

## Operations & Deployment

| Document | What it covers |
|---|---|
| [DEPLOYMENT.md](../DEPLOYMENT.md) | Rolling deployment sequence for the indexer service |
| [docs/guides/deployment.md](guides/deployment.md) | Contract deployment, indexer containers, readiness probes, Next.js builds |
| [docs/RELEASE_VERIFICATION.md](RELEASE_VERIFICATION.md) | How to verify contract WASM, frontend, and indexer image release artifacts |
| [docs/guides/docker-hardening.md](guides/docker-hardening.md) | Container hardening rules and test procedures |
| [docs/guides/docker-hardening-test-procedures.md](guides/docker-hardening-test-procedures.md) | Step-by-step container security test procedures |
| [docs/LOGGING_POLICY.md](LOGGING_POLICY.md) | Log levels, redaction rules, retention |
| [docs/contract-network-config-checklist.md](contract-network-config-checklist.md) | Contract IDs and Stellar network settings that must match across services |
| [docs/reliability/README.md](reliability/README.md) | Reliability program: domain owners, quarterly cadence, backlog, decision records |
| [docs/reliability/quarterly-review-process.md](reliability/quarterly-review-process.md) | Participants, inputs, scoring, and version alignment for quarterly reviews |
| [docs/reliability/backlog.md](reliability/backlog.md) | Scored open reliability items with domain owners and milestones |
| [docs/SBOM.md](SBOM.md) | CycloneDX SBOM per release artifact with sha256 provenance |
| [docs/advisory-exceptions.md](advisory-exceptions.md) | Time-bound register of accepted cargo/npm audit findings |
| [docs/guides/operational-audit.md](guides/operational-audit.md) | Operational audit checklist and evidence collection |
| [docs/guides/gap-repair-operational-summary.md](guides/gap-repair-operational-summary.md) | Ledger gap repair operational summary |

---

## Incident Response

| Document | What it covers |
|---|---|
| [docs/INCIDENT_RUNBOOK.md](INCIDENT_RUNBOOK.md) | Emergency contract pause, admin key rotation, re-org recovery, secret rotation |
| [docs/runbooks/README.md](runbooks/README.md) | Full runbook index with severity levels and first-response quick reference |
| [docs/runbooks/contract-pause.md](runbooks/contract-pause.md) | Emergency pause / unpause procedure — CRITICAL |
| [docs/runbooks/compromised-admin-key.md](runbooks/compromised-admin-key.md) | Compromised admin key response — CRITICAL |
| [docs/runbooks/database-outage.md](runbooks/database-outage.md) | PostgreSQL unavailable — CRITICAL |
| [docs/runbooks/stalled-ingestion.md](runbooks/stalled-ingestion.md) | Indexer stops processing new ledgers — HIGH |
| [docs/runbooks/reorganization.md](runbooks/reorganization.md) | Stellar chain reorg detected — MEDIUM–HIGH |
| [docs/runbooks/redis-outage.md](runbooks/redis-outage.md) | Redis cache unavailable — MEDIUM |
| [docs/runbooks/wallet-incompatibility.md](runbooks/wallet-incompatibility.md) | Freighter or Magic.link failures — HIGH |
| [docs/runbooks/pinata-outage.md](runbooks/pinata-outage.md) | Pinata / IPFS unavailable — MEDIUM |
| [docs/runbooks/incorrect-deployment-config.md](runbooks/incorrect-deployment-config.md) | Wrong contract ID, network, or secrets — HIGH |
| [docs/runbooks/observability-alerts.md](runbooks/observability-alerts.md) | Prometheus alert interpretations and responses |
| [docs/runbooks/role-rotation.md](runbooks/role-rotation.md) | Role-holder rotation procedure |
| [docs/runbooks/gap-repair.md](runbooks/gap-repair.md) | Ledger gap repair: read-only review vs. mutating repair |
| [docs/INCIDENT_SCORECARD.md](INCIDENT_SCORECARD.md) | Incident severity scoring rubric |
| [docs/incidents/README.md](incidents/README.md) | Archive of completed post-incident reviews |

---

## Security & Privacy

| Document | What it covers |
|---|---|
| [SECURITY.md](../SECURITY.md) | Vulnerability disclosure process, response SLA, in-scope surface |
| [docs/THREAT_MODEL.md](THREAT_MODEL.md) | Attack surface analysis for contract, indexer, and frontend |
| [docs/THREAT_MODEL_TX_SUBSTITUTION.md](THREAT_MODEL_TX_SUBSTITUTION.md) | Transaction substitution threat model |
| [docs/PRIVACY_POLICY.md](PRIVACY_POLICY.md) | User data handling, retention, and privacy rights |
| [docs/secret-inventory.md](secret-inventory.md) | Every secret classified with storage location, owner, and rotation schedule |
| [docs/guides/security-triage.md](guides/security-triage.md) | Cargo Audit, npm Audit, Gitleaks, and safe redaction guidelines |
| [docs/ABUSE_DETECTION.md](ABUSE_DETECTION.md) | Abuse signal definitions and detection thresholds |
| [docs/MODERATION_POLICY.md](MODERATION_POLICY.md) | Content moderation rules and escalation paths |
| [docs/financial-reconciliation-architecture.md](financial-reconciliation-architecture.md) | Financial reconciliation system design |
| [docs/financial-reconciliation-runbook.md](financial-reconciliation-runbook.md) | Financial reconciliation operational runbook |
| [docs/guides/accounting-reconciliation.md](guides/accounting-reconciliation.md) | Accounting reconciliation guide |

---

## Accessibility

| Document | What it covers |
|---|---|
| [docs/accessibility/ACCESSIBILITY.md](accessibility/ACCESSIBILITY.md) | WCAG compliance targets, testing approach, and known gaps |

---

## Reference

| Document | What it covers |
|---|---|
| [docs/event-schema-reference.md](event-schema-reference.md) | Canonical on-chain event type schemas |
| [docs/sse-protocol.md](sse-protocol.md) | SSE wire protocol, connection guide, `RealtimeHub`, stream IDs, and reconnect behavior |
| [docs/guides/search-query-limits.md](guides/search-query-limits.md) | Search query limits, sanitization, ranking, pagination, and safe examples |
| [docs/guides/cursor-pagination.md](guides/cursor-pagination.md) | Opaque cursor pagination rules, encoding, sort direction, limit bounds, cache keys, and route matrix |
| [docs/guides/price-and-decimal-display.md](guides/price-and-decimal-display.md) | Standardized XLM & whitelisted token precision, symbol, grouping, dust, and `i128` display rules |
| [docs/api-versioning-policy.md](api-versioning-policy.md) | REST API versioning contract |
| [docs/payment-tokens.md](payment-tokens.md) | Whitelisted payment token addresses per network |
| [docs/guides/payment-tokens.md](guides/payment-tokens.md) | Payment token onboarding and removal guide |
| [docs/MIGRATION_GUIDE.md](MIGRATION_GUIDE.md) | Upgrade migration steps between major versions |
| [docs/COVERAGE_POLICY.md](COVERAGE_POLICY.md) | Coverage thresholds per test layer |
| [docs/test-inventory.md](test-inventory.md) | Test suite inventory and CI mapping |
| [docs/ci-artifacts.md](ci-artifacts.md) | CI artifact types, retention, and download procedures |
| [docs/SBOM.md](SBOM.md) | CycloneDX SBOM and dependency provenance records |
| [docs/guides/collection-metadata-schema.md](guides/collection-metadata-schema.md) | NFT collection metadata JSON schema |
| [docs/guides/error-catalog-coverage.md](guides/error-catalog-coverage.md) | Error catalog entries and coverage requirements |
| [docs/guides/support-triage.md](guides/support-triage.md) | Safe diagnostic collection, severity classification, escalation |

---

> **Keeping this index accurate:** when you add or rename a document, update the relevant section above and verify the link resolves. The repository's Markdown link validation command checks all links in `docs/`.
