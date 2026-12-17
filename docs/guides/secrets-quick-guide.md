# Secrets Quick Guide — Create, Rotate, Redact

> **Status:** Active  
> **Owner:** Security Team (ops@elcarehub.xyz)  
> **Authoritative sources:** [`docs/secret-inventory.md`](../secret-inventory.md) (full inventory, classification, rotation steps), [`SECURITY_SCANNING_TRIAGE.md`](../../SECURITY_SCANNING_TRIAGE.md) (finding triage and escalation)  
> **Scanning:** [`.gitleaks.toml`](../../.gitleaks.toml), run by [`.github/workflows/secret-scan.yml`](../../.github/workflows/secret-scan.yml)

This is the short rule set for day-to-day secret handling. The [inventory](../secret-inventory.md) is the source of truth for classification tables, per-secret owners, and full rotation procedures; go there when you need the details behind a rule stated here. This guide contains **no real credential of any kind** — every value shown is a placeholder that the scanner's allowlist or its format makes safe.

---

## Table of Contents

1. [The five rules](#1-the-five-rules)
2. [Secret sources and classes](#2-secret-sources-and-classes)
3. [Prohibited storage locations](#3-prohibited-storage-locations)
4. [Environment-variable naming](#4-environment-variable-naming)
5. [Creating a new secret](#5-creating-a-new-secret)
6. [Local vs CI handling](#6-local-vs-ci-handling)
7. [Log redaction](#7-log-redaction)
8. [Incident escalation](#8-incident-escalation)
9. [Safe and prohibited examples](#9-safe-and-prohibited-examples)

---

## 1. The five rules

1. **Classify before you name it.** Every new variable goes through the classification checklist in the [inventory](../secret-inventory.md#secret-classification-checklist): CRITICAL, SENSITIVE, OPERATIONAL, or PUBLIC.
2. **Never commit a secret value.** Not in `.env`, not in a comment, not in a test fixture, not "temporarily". `.env.example` may contain only blank or obviously-placeholder values.
3. **`NEXT_PUBLIC_*` is public by construction.** Anything under that prefix ships in the client bundle. A Stellar secret key (`S…`) in a `NEXT_PUBLIC_*` variable is a build-failing, potentially fund-losing error.
4. **Rotate on schedule and on suspicion.** CRITICAL 90 days, SENSITIVE 180 days, OPERATIONAL 365 days, all classes immediately on suspected exposure.
5. **When in doubt, treat it as SENSITIVE** and store it in the secrets manager or platform env vars — never in version control.

---

## 2. Secret sources and classes

The [inventory](../secret-inventory.md) enumerates every secret; the four classes below are the vocabulary used everywhere else.

| Class | What qualifies | Storage | Rotation |
|---|---|---|---|
| **CRITICAL** | Admin control over funds, contract state, or user data (Stellar secret keys) | Secrets manager only (Vault / cloud KMS / hardware wallet) | 90 days |
| **SENSITIVE** | Write-capable API keys, DB credentials, CI deploy tokens | Secrets manager or platform-encrypted env vars | 180 days |
| **OPERATIONAL** | Read-only credentials, non-sensitive config URLs | Deployment platform env vars | 365 days |
| **PUBLIC** | Identifiers and write-only public tokens safe to expose client-side | Committed `.env.example` | Never |

Where the secrets physically come from:

- **Indexer runtime:** `DATABASE_URL`, `REDIS_URL`, `KEEPER_SECRET`, `HEALTH_DETAILS_TOKEN` — injected by Kubernetes Secret / Railway env.
- **Frontend runtime:** `NEXT_PUBLIC_*` public values plus the server-side-only `PINATA_JWT` and `SENTRY_AUTH_TOKEN` — injected by Vercel env vars.
- **CI/CD:** `STELLAR_SECRET_KEY`, `VERCEL_TOKEN`, `DOCKER_HUB_TOKEN`, `KUBECONFIG`, `GITLEAKS_LICENSE` — GitHub Secrets only.
- **On-chain admin keys:** `ADMIN_SECRET` — hardware wallet / Vault, never on a runner at runtime.

---

## 3. Prohibited storage locations

Regardless of class, a CRITICAL or SENSITIVE value must never appear in:

- Any `.env` file, even one listed in `.gitignore`.
- Git history, commit messages, or PR descriptions.
- CI job logs — mask values with `::add-mask::` where a workflow echoes anything derived from a secret.
- Docker image layers — the indexer image gets secrets via runtime injection, and the `gitleaks-docker-context` CI job exists specifically to catch violations before the image is built.
- Sentry events or breadcrumbs — scrub patterns in Sentry's data scrubbing settings.
- Chat, tickets, or runbooks — document **locations and rotation steps**, never values.

`KUBECONFIG` files, `.pem` private keys, and JWTs pasted into code comments are all caught by gitleaks' built-in rules; do not rely on that as the control — rely on never putting them there.

---

## 4. Environment-variable naming

- Prefix anything the browser may consume with `NEXT_PUBLIC_`, and ensure the value is genuinely PUBLIC before doing so. The frontend build fails (`scripts/validate-env-boundary.js`) if a `NEXT_PUBLIC_*` value matches a Stellar `S…` seed or a JWT shape.
- Server-only frontend secrets (`PINATA_JWT`, `SENTRY_AUTH_TOKEN`) deliberately carry **no** `NEXT_PUBLIC_` prefix. They live only in Next.js API routes (`/api/ipfs/*`) or the build step.
- Indexer variables use their inventory names exactly (`KEEPER_SECRET`, `ADMIN_SECRET`, `DATABASE_URL`). The indexer's startup validation (`indexer/src/startup-validation.ts`) checks presence and format for these names, so renaming one silently breaks deployment.
- New variables must be added to the [inventory](../secret-inventory.md) tables and, where a scan rule should catch them, to the reconciliation table in the same document in the same change.

---

## 5. Creating a new secret

1. Classify it with the [inventory checklist](../secret-inventory.md#secret-classification-checklist).
2. Generate the value out-of-band (provider console, `stellar keygen`, secrets-manager UI). Never generate a real credential inside a repo script or test.
3. Store it in the location its class requires (§2) and record **name, class, owner, purpose, storage, rotation interval** in the [inventory](../secret-inventory.md).
4. Reference it in code by env var name only — `process.env.PINATA_JWT` — never inline.
5. Add the variable, blank or placeholder, to the relevant `.env.example` file if it is part of local setup. Placeholder format: empty or `<describe-here>` (see §9).
6. If the value has a recognizable shape (Stellar seed, connection string, JWT), confirm a [`.gitleaks.toml`](../../.gitleaks.toml) rule matches it or add the keyword to the `generic-bearer-or-api-token` rule, and record it in the inventory's reconciliation table.
7. Add a redaction pattern if runtime code could ever embed it in a log line (§7).

---

## 6. Local vs CI handling

**Local development.**

- Copy `.env.example` to `.env` and fill in your own local values (e.g. local docker-compose Postgres). `.env` is gitignored; still treat it as untitled sensitive data and never paste from it.
- The local-only docker-compose credentials (`postgres:postgres@postgres:5432`, `ltuser:ltpass@lt-db:5432`) are disposable values tied to an isolated compose network. They are allowlisted in [`.gitleaks.toml`](../../.gitleaks.toml) **only as those exact values** — do not invent similar-looking local passwords in new files, or the scan will fail the PR.
- Install the gitleaks pre-commit hook per the [inventory](../secret-inventory.md#pre-commit-hook-gitleaks) so `gitleaks protect --staged` runs before every commit.

**CI (GitHub Actions).**

- Secrets live in GitHub org/repo Secrets; workflows reference `${{ secrets.NAME }}` only.
- Never `echo` a secret; where a workflow must handle a secret-derived value, precede it with `echo "::add-mask::<value>"` per the [inventory's CI-log procedure](../secret-inventory.md#secret-logged-to-ci).
- The `secret-scan.yml` workflow runs gitleaks on every PR and weekly over full history, plus a filesystem (`--no-git`, `--redact`) scan of `indexer/` as the Docker build context. Any non-allowlisted finding **blocks merge**.
- Test fixtures that need a secret-shaped value must use the exact allowlisted synthetic values already present in `.gitleaks.toml` (the repeated-`A` Stellar test key, the `pj_test_secret` / `e2e-test-pinata-jwt` Pinata placeholders). If a new fixture needs a new synthetic value, add it to the allowlist **as the exact value** with a documented reason — never broaden to a path unless the file is a template or vendored code by construction.

**How these differ:** local secrets are yours, disposable, and validated by the pre-commit hook; CI secrets are shared, encrypted by GitHub, and enforced by a required workflow. A value that is acceptable locally (a compose password) is still unacceptable to commit outside its specific compose file unless it matches an allowlisted exact value.

---

## 7. Log redaction

Runtime redaction is defense-in-depth: `indexer/src/redact.ts` (used by `logger.ts` and `api/errors.ts`) masks secret shapes that end up embedded in strings, covered by `indexer/src/__tests__/log-redaction.test.ts`. Follow-up rules for humans writing logs:

| Secret type | Pattern to avoid printing | Redacted form |
|---|---|---|
| Stellar secret key | `S[A-Z0-9]{55}` | `S***` |
| JWT | `eyJ….….` | `eyJ***` |
| Database URL | `postgresql://user:password@host/db` | `postgresql://user:***@host/db` |
| Redis URL | `redis://user:password@host` | `redis://user:***@host` |
| Generic API key | long high-entropy token | `***` (first 4 chars) |

Practical rules: never log full connection strings — log the host and database name instead. Never log request bodies that may carry auth headers. If a log line must reference a secret, reference its **variable name**, not its value. Sentry-side, add matching scrubbing patterns as shown in the [inventory's incident-response section](../secret-inventory.md#secret-logged-to-sentry).

---

## 8. Incident escalation

The moment you suspect a real secret was exposed (committed, logged, pasted anywhere shared):

1. **Rotate immediately — before writing any fix or comment.** Rotation steps per service are in the [inventory](../secret-inventory.md#rotation-procedures-by-service): Pinata dashboard, Sentry auth tokens, DB provider console; Stellar admin keys rotate via the two-step admin transfer runbook (`docs/runbooks/compromised-admin-key.md`).
2. **Do not push a "fix" commit to the branch containing the secret.** Triage rules in [`SECURITY_SCANNING_TRIAGE.md`](../../SECURITY_SCANNING_TRIAGE.md) are explicit: rotate first, then contact repository administrators.
3. **Contain per vector:** git-history leaks follow the `git filter-repo` procedure in the inventory; CI-log leaks follow cancel-run → rotate → add masking → purge run logs; Sentry leaks follow event deletion plus scrubbing rules.
4. **Escalate ambiguous or unresolved findings to @admin** (the triage document's escalation path). Security-driven emergencies loop in the Security Team and CTO.
5. **Document the incident** with the inventory's post-incident review template, and update the inventory and reconciliation table with anything the incident revealed.

False positives (a synthetic fixture the scanner doesn't recognize) are handled differently: add the exact fake value or a narrow allowlist entry to `.gitleaks.toml` with a documented reason, and take it through normal PR review.

---

## 9. Safe and prohibited examples

**Safe placeholders** — these are safe because they are blank, obviously non-credential text, or exact allowlisted synthetic fixtures:

```bash
# .env.example — safe
DATABASE_URL=            # blank; fill locally with your own compose creds
NEXT_PUBLIC_STELLAR_NETWORK=testnet
NEXT_PUBLIC_INDEXER_URL=
SENTRY_ORG=elcarehub     # slugs are operational identifiers, not secrets
```

```typescript
// fixture — safe: exact synthetic values allowlisted in .gitleaks.toml
const keeperSecret = 'SAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA3';
const pinataJwt = 'pj_test_secret';
```

**Prohibited real-looking values** — these formats will trip scanning rules and, if they happen to be real, are incidents:

```bash
# prohibited in any committed file or chat log
DATABASE_URL=postgresql://app:s0m3RealPw@db.internal:5432/elcare   # real-looking embedded password
KEEPER_SECRET=SCZ7XZZ4PZ4...            # any plausible 56-char base32 seed
PINATA_JWT=eyJhbGciOiJIUzI1NiIs...      # real-shaped JWT
API_KEY="AbCdEf1234567890AbCdEf1234567890"  # high-entropy assigned token
```

Also prohibited: "harmless-looking" near-misses in committed fixtures (e.g. `SBBBB…` seeds or freshly invented JWT-like strings) — they force a triage and an allowlist change. Use the existing allowlisted synthetic values instead, or add a new exact-value entry with a comment.

The one-line test before committing anything secret-shaped: **would it still be useless if pasted into an attacker's terminal?** If the answer is no, it does not belong in the repo; classify, store, and inventory it per this guide.
