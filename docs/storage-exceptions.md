# Storage and Retention Exceptions

> **Effective date:** 2026-12-18  
> **Scope:** Database rows and archived IPFS content subject to active disputes, incidents, financial reconciliation, or legal holds

---

## 1. Purpose

Retention schedules (see `retention-archival.md`) automatically delete or archive rows after their defined windows. **Exceptions** temporarily suspend these schedules for data that must be retained longer due to:

- Active disputes or appeals
- Ongoing incidents or investigations
- Financial reconciliation requiring extended history
- Legal holds (regulatory, litigation, or compliance)

This document defines the operational process for creating, tracking, and expiring storage exceptions.

---

## 2. Exception Types

| Type | Trigger | Default Expiry | Owner |
|---|---|---|---|
| **dispute** | User appeal or admin-initiated dispute on ModerationCase | 90 days | Moderation team |
| **incident** | Active incident in `docs/runbooks/` tracking | Until incident closure sign-off | Incident commander |
| **financial_reconciliation** | Ongoing drift investigation or audit | 180 days | Finance/ops team |
| **legal_hold** | Regulatory request, litigation notice, or compliance mandate | Case-specific | Legal counsel |

---

## 3. Exception Ownership

### Requester

Any operator with `OPERATOR_TOKEN` access may request an exception when data would otherwise be deleted before its business or legal need is satisfied.

### Approver

| Exception Type | Approver Role | Escalation |
|---|---|---|
| dispute | Moderation Lead | CTO |
| incident | Incident Commander | Security lead |
| financial_reconciliation | Finance Ops Lead | CFO |
| legal_hold | General Counsel or designee | CEO |

> **Note:** For legal holds, an email chain or signed request from authorized counsel satisfies the approval requirement.

### Expiry Reviewer

Thirty days before expiry, the system emails the exception owner with:

- List of expiring exceptions
- Link to review/extend
- Confirmation that data will be deleted if no action is taken

---

## 4. Request Structure

Each exception is recorded in the `StorageException` table with:

| Field | Required | Description |
|---|---|---|
| `type` | ✅ | `dispute`, `incident`, `financial_reconciliation`, `legal_hold` |
| `requestorAddress` | ✅ | Wallet address of operator requesting the exception |
| `approverAddress` | ✅ | Wallet address of approver (or `legal_counsel` for legal holds) |
| `scopeType` | ✅ | `moderation_case_cid`, `marketplace_event_hash`, `financial_drift_id`, `legal_case_number` |
| `scopeId` | ✅ | Value of scopeType (e.g., `"bafybeig..."`, `"0xabc123..."`, `42`, `"LR-2026-001"`) |
| `requestedAt` | ✅ | ISO-8601 timestamp |
| `expiresAt` | ✅ | ISO-8601 timestamp (max 365 days from request) |
| `reason` | ✅ | Short description (max 1000 chars) |
| `auditEventId` | ✅ | Foreign key to `OperationalAudit.id` |
| `status` | ✅ | `active`, `expired`, `released_early`, `extended` |
| `extendedUntil` | ❌ | New expiry if exception was extended |

### Example request (JSON)

```json
{
  "type": "dispute",
  "requestorAddress": "GABCD...",
  "approverAddress": "GEFGH...",
  "scopeType": "moderation_case_cid",
  "scopeId": "bafybeig2zpsf5z7q6l7r5z4z3z2z1z0z",
  "requestedAt": "2026-12-18T10:00:00.000Z",
  "expiresAt": "2027-03-18T10:00:00.000Z",
  "reason": "Uploader appealed QUARANTINED artwork; pending internal review",
  "auditEventId": 12345
}
```

---

## 5. Scope Examples

### Moderation evidence (PENDING / QUARANTINED / REPORTED CIDs)

```sql
-- Find all active exceptions for moderation cases
SELECT se.*, mc."cid", mc."state"
FROM "StorageException" se
JOIN "ModerationCase" mc ON mc."cid" = se."scopeId"
WHERE se."type" = 'dispute'
  AND se."status" = 'active'
  AND mc."state" IN ('PENDING', 'QUARANTINED', 'REPORTED');
```

### Event history for incident investigation

```sql
-- Retain all MarketplaceEvent rows with specific eventHashes
SELECT me.*
FROM "MarketplaceEvent" me
JOIN "StorageException" se ON se."scopeId" = me."eventHash"
WHERE se."type" = 'incident'
  AND se."status" = 'active'
  AND me."createdAt" < NOW() - INTERVAL '90 days';
```

### Financial reconciliation data

```sql
-- Keep financial drift records and related events
SELECT fd.*, se.*
FROM "FinancialDrift" fd
JOIN "StorageException" se ON se."scopeId" = fd."id"::TEXT
WHERE se."type" = 'financial_reconciliation'
  AND se."status" = 'active';
```

### Legal hold event hashes

```sql
-- Exclude events from archival when in scope of legal hold
SELECT me.*
FROM "MarketplaceEvent" me
JOIN "StorageException" se ON se."scopeId" = me."eventHash"
WHERE se."type" = 'legal_hold'
  AND se."status" = 'active';
```

---

## 6. Audit Event

Every exception creation, extension, and release is logged in `OperationalAudit`:

| Field | Value |
|---|---|
| `action` | `storage_exception_created`, `storage_exception_extended`, `storage_exception_released` |
| `actor` | Operator wallet address |
| `metadata` | JSON with `exceptionId`, `type`, `scopeType`, `scopeId`, `newExpiry` (if applicable) |
| `retentionClass` | `canonical` (never deleted) |

### Example audit entry

```json
{
  "action": "storage_exception_created",
  "actor": "GABCD...",
  "metadata": {
    "exceptionId": 501,
    "type": "dispute",
    "scopeType": "moderation_case_cid",
    "scopeId": "bafybeig2zpsf5z7q6l7r5z4z3z2z1z0z",
    "requestedAt": "2026-12-18T10:00:00.000Z",
    "expiresAt": "2027-03-18T10:00:00.000Z"
  },
  "retentionClass": "canonical"
}
```

---

## 7. Expiry Query

**Operational query** to identify expired exceptions for review:

```sql
-- Find all expired exceptions that have not been released or extended
SELECT se.*
FROM "StorageException" se
WHERE se."expiresAt" < NOW()
  AND se."status" = 'active'
ORDER BY se."expiresAt" ASC;
```

**Automation:** Run this query daily via a keeper-like process:

1. Identify expired exceptions
2. Emit metrics: `storage_exception_expired_total{type}`
3. If auto-release is enabled, update status to `expired` and trigger data deletion
4. Otherwise, notify owners via email

### Expiry automation sample (TypeScript)

```typescript
// indexer/src/jobs/storage-exception-expiry.ts
export async function processExpiredExceptions() {
  const expired = await prisma.storageException.findMany({
    where: {
      expiresAt: { lte: new Date() },
      status: 'active',
    },
  });

  for (const exc of expired) {
    await prisma.operationalAudit.create({
      data: {
        action: 'storage_exception_released',
        actor: 'system',
        metadata: {
          exceptionId: exc.id,
          type: exc.type,
          scopeType: exc.scopeType,
          scopeId: exc.scopeId,
          reason: 'Auto-released after expiry',
        },
        retentionClass: 'canonical',
      },
    });

    await prisma.storageException.update({
      where: { id: exc.id },
      data: { status: 'expired', releasedAt: new Date() },
    });

    metrics.increment('storage_exception_expired_total', { type: exc.type });
  }

  return expired.length;
}
```

---

## 8. Release Process

### 8.1 Manual release

An operator may release an exception early if the underlying dispute, incident, or hold is resolved:

```sql
UPDATE "StorageException"
SET status = 'released_early', "releasedAt" = NOW(), "releasedBy" = 'GOPERATOR...'
WHERE id = <exceptionId>;
```

### 8.2 Data deletion after release

Once status is `expired` or `released_early`:

1. **Moderation cases:** Delete associated `ModerationReport` and `ModerationAppeal` rows (keep `ModerationCase` and `ModerationDecision`)
2. **Event history:** Allow archival job to proceed with normal deletion
3. **Financial drift:** Mark `FinancialDrift` as `resolved` with `resolution_notes: 'Exception expired'`
4. **Legal holds:** Update `LEGAL_HOLD_IDS` and `LEGAL_HOLD_EVENT_HASHES` environment variable if hardcoded; otherwise just update status

### 8.3 Backpressure for high-value data

If deletion would exceed 10,000 rows in a single batch, pause and notify the owner:

```typescript
if (rowsToDelete > 10_000) {
  await notifyOwner({
    type: 'high_volume_release',
    exceptionType: exc.type,
    rowCount: rowsToDelete,
    action: 'Manual review required before batch deletion',
  });
}
```

---

## 9. API Endpoints (proposed)

### POST `/api/storage-exceptions`

```json
{
  "type": "dispute",
  "requestorAddress": "GABCD...",
  "approverAddress": "GEFGH...",
  "scopeType": "moderation_case_cid",
  "scopeId": "bafybeig...",
  "expiresAt": "2027-03-18T10:00:00.000Z",
  "reason": "Uploader appealed QUARANTINED artwork"
}
```

**Response:** `201 Created` with `StorageException` object including `id` and `auditEventId`

### GET `/api/storage-exceptions/:id`

Returns full exception record with approver name and audit trail.

### GET `/api/storage-exceptions`

Query parameters:
- `status=active` — only current exceptions
- `type=dispute` — filter by type
- `scopeType=moderation_case_cid` — filter by scope
- `expiresBefore=2027-01-01` — find upcoming expiries

### PATCH `/api/storage-exceptions/:id/extend`

```json
{
  "newExpiry": "2027-06-18T10:00:00.000Z",
  "reason": "Dispute still under investigation"
}
```

---

## 10. Database Schema (Prisma)

```prisma
model StorageException {
  id              Int          @id @default(autoincrement())
  type            String       // dispute, incident, financial_reconciliation, legal_hold
  requestorAddress String
  approverAddress String
  scopeType       String       // moderation_case_cid, marketplace_event_hash, financial_drift_id, legal_case_number
  scopeId         String
  requestedAt     DateTime     @default(now())
  expiresAt       DateTime
  reason          String
  auditEventId    Int          @unique
  auditEvent      OperationalAudit @relation(fields: [auditEventId], references: [id])
  status          String       @default("active") // active, expired, released_early, extended
  extendedUntil   DateTime?
  releasedAt      DateTime?
  releasedBy      String?

  @@index([type, status])
  @@index([expiresAt, status])
  @@index([scopeType, scopeId])
}
```

---

## 11. Migration Steps

1. **Add `StorageException` table** via Prisma migration
2. **Create `auditEventId` foreign key** to `OperationalAudit`
3. **Update archival job** to exclude rows with active exceptions
4. **Update financial reconciliation** to retain drift records with active exceptions
5. **Add `/api/storage-exceptions` endpoints** in indexer
6. **Deploy to staging**, validate with test data
7. **Deploy to production** with zero-downtime migration

---

## 12. Monitoring and Alerts

| Metric | Alert threshold |
|---|---|
| `storage_exception_active_total{type}` | > 50 for any type (possible orphaned exceptions) |
| `storage_exception_expired_total{type}` | Spike indicates automation issue |
| `storage_exception_expiry_scheduled_30d` | Daily count > 20 (review workload) |

Grafana dashboard panel:

```sql
SELECT
  type,
  COUNT(*) FILTER (WHERE status = 'active') AS active,
  COUNT(*) FILTER (WHERE status = 'expired') AS expired,
  COUNT(*) FILTER (WHERE status = 'released_early') AS released_early
FROM "StorageException"
GROUP BY type;
```

---

## 13. Related Documentation

- [Database Retention and Archival Strategy](./retention-archival.md)
- [Financial Reconciliation Runbook](./financial-reconciliation-runbook.md)
- [Moderation Policy](./MODERATION_POLICY.md)
- [Incident Runbook](./INCIDENT_RUNBOOK.md)

---

*Last updated: 2026-12-18*