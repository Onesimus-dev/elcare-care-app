# Database Backup Access Controls

> **Effective date:** 2026-12-18  
> **Scope:** PostgreSQL database backups created by `.github/workflows/db-backup.yml` and scripts in `scripts/backup/`

---

## 1. Overview

ElcareHub maintains encrypted PostgreSQL backups for disaster recovery. This document defines who may create and restore backups, who owns encryption key rotation, and the access controls governing backup storage.

### Key Principles

| Principle | Implementation |
|---|---|
| **Encryption at rest** | AES-256-CBC with PBKDF2 (600k iterations) |
| **Least privilege** | Backup/restore requires operator membership in designated groups |
| **Separation of duties** | Backup workflow runs unattended; restore requires manual approval |
| **Offsite retention** | Backups uploaded to GitHub artifact storage; DR offsite via S3-compatible endpoint |
| **No key material in docs** | `BACKUP_ENCRYPTION_KEY` stored exclusively in GitHub Secrets |

---

## 2. Access Control Matrix

| Action | Role | Authorization | Approval Required |
|---|---|---|---|
| **Trigger backup** | `ops-admin` or `devops` team member | GitHub Actions workflow dispatch | No (scheduled daily) |
| **Download backup artifact** | `ops-admin`, `devops`, `security` | GitHub artifact read access | No |
| **Restore backup (test)** | `ops-admin`, `devops` | Knowledge of `BACKUP_ENCRYPTION_KEY` | No (isolated DR drill env) |
| **Restore backup (production)** | `ops-admin` **only** | Knowledge of `BACKUP_ENCRYPTION_KEY` | Yes (CTO or delegate) |
| **Rotate encryption key** | `security` team lead | Knowledge of current key + access to secrets manager | No |
| **Access restore logs** | `ops-admin`, `devops`, `security` | Read access to GitHub Actions logs | No |

### GitHub Team Assignments

| Team | Access Level | Rationale |
|---|---|---|
| `@elcarehub/ops-admin` | Full (create, restore, key rotation) | On-call operations leadership |
| `@elcarehub/devops` | Read/restore (isolated environments only) | Infrastructure maintenance |
| `@elcarehub/security` | Read access, key rotation | Security audits and incident response |
| `@elcarehub/engineering` | Read-only (production restores blocked) | Post-incident analysis support |

---

## 3. Encryption at Rest

### Algorithm

```bash
openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt -pass env:BACKUP_ENCRYPTION_KEY
```

- **Cipher:** AES-256-CBC
- **Key derivation:** PBKDF2 with 600,000 iterations (NIST SP 800-132 compliant)
- **Salt:** 8-byte random per backup (prevents rainbow table attacks)
- **Key source:** `BACKUP_ENCRYPTION_KEY` from GitHub Secrets (never logged)

### Key Requirements

| Requirement | Minimum | Rationale |
|---|---|---|
| Entropy | 256 bits (32 bytes base64) | NIST SP 800-131A revision 2 |
| Storage | GitHub Secrets only | Never in files, logs, or CI variables |
| Rotation | Quarterly (90 days) | Balance between security and operational burden |
| Backup | HashiCorp Vault (encrypted) | Emergency access if GitHub Secrets unavailable |

### Key Generation (for reference)

```bash
# Generate and store in GitHub Secrets
openssl rand -base64 48 | tr -d '\n'
```

**DO NOT** commit the key to this document or any version-controlled file.

---

## 4. Storage Locations

### Primary: GitHub Actions Artifacts

- **Retention:** 90 days (configurable via `retention-days` in workflow)
- **Access control:** GitHub repository permissions apply
- **Encryption:** Artifact storage is encrypted at rest by GitHub

### Secondary: S3-Compatible (Optional)

To support offsite DR, extend the workflow to upload to S3:

```yaml
# Extend db-backup.yml with S3 upload
- name: Upload to S3 (DR)
  if: secrets.S3_BACKUP_BUCKET != ''
  env:
    AWS_ACCESS_KEY_ID: ${{ secrets.AWS_ACCESS_KEY_ID }}
    AWS_SECRET_ACCESS_KEY: ${{ secrets.AWS_SECRET_ACCESS_KEY }}
    S3_BUCKET: ${{ secrets.S3_BACKUP_BUCKET }}
    S3_PREFIX: elcarehub/backups/
  run: |
    aws s3 cp "${BACKUP_FILE}" "s3://${S3_BUCKET}${S3_PREFIX}"
    aws s3 cp "${CHECKSUM_FILE}" "s3://${S3_BUCKET}${S3_PREFIX}"
```

**Access control for S3:**
- IAM user with `s3:PutObject` only (least privilege)
- Bucket policy requires TLS and KMS encryption
- Access logs enabled for audit trail

---

## 5. Restore Authorization

### 5.1 DR Drill (Test Environment)

**Who:** `ops-admin` or `devops` team members  
**Approvals:** None required  
**Target:** Isolated database (`restore_test` schema or dedicated staging DB)

The `verify-restore` job in `db-backup.yml` automatically restores to a fresh PostgreSQL container on every backup run, providing continuous DR validation.

### 5.2 Production Restore

**Who:** `ops-admin` only  
**Approvals:** **Required** — email or Slack confirmation from CTO or delegate  
**Target:** Production database (explicitly set `RESTORE_TARGET_URL` to production connection string)

#### Production Restore Checklist

- [ ] CTO or delegate approval documented (email/Slack)
- [ ] `BACKUP_ENCRYPTION_KEY` retrieved from secrets manager
- [ ] Production write traffic suspended (if applicable)
- [ ] Full backup of current state taken before restore
- [ ] Restore executed during maintenance window
- [ ] Read checks pass post-restore
- [ ] All services restarted and health checks green

**Template:**

```markdown
## Production Restore Request — [Date]

**Requested by:** [name]  
**Approved by:** [CTO name]  
**Backup artifact:** `pg_backup_YYYYMMDD_HHMMSS.dump.enc`  
**Reason:** [incident description]

**Pre-restore:**
- [ ] Production writes paused
- [ ] Current state backed up
- [ ] Team notified via [channel]

**Post-restore:**
- [ ] Read checks passed
- [ ] Services healthy
- [ ] Users notified of restoration complete
```

---

## 6. Key Ownership and Rotation

### Owner

| Key Type | Owner | Escalation |
|---|---|---|
| `BACKUP_ENCRYPTION_KEY` | Security Team Lead | CISO |
| GitHub Secrets access | DevOps Lead | CTO |

### Rotation Cadence

| Frequency | Action | Who |
|---|---|---|
| **90 days** | Rotate `BACKUP_ENCRYPTION_KEY` | Security Team Lead |
| **365 days** | Audit backup/restore access logs | Security Team |
| **After compromise** | Immediate rotation | Security Team + CTO |

### Rotation Procedure

1. **Generate new key:**
   ```bash
   openssl rand -base64 48 | tr -d '\n' > /tmp/new-key.txt
   ```

2. **Update GitHub Secrets:**
   - Navigate to Repository Settings → Secrets and variables → Actions
   - Edit `BACKUP_ENCRYPTION_KEY` → paste new value → Save

3. **Update secrets manager (Vault/KMS):**
   ```bash
   vault kv put secret/elcarehub/backup-key value="$(cat /tmp/new-key.txt)"
   ```

4. **Encrypt new key with old key (emergency access):**
   ```bash
   # Create a recovery bundle
   echo "NEW_KEY=$(cat /tmp/new-key.txt)" | \
     openssl enc -aes-256-cbc -pbkdf2 -iter 600000 -salt \
       -pass "env:BACKUP_ENCRYPTION_KEY" \
       -out /tmp/backup-key-recovery.enc
   ```

5. **Verify new key with a test backup:**
   ```bash
   BACKUP_ENCRYPTION_KEY=<new_key> scripts/backup/backup.sh
   BACKUP_ENCRYPTION_KEY=<new_key> scripts/backup/restore.sh
   ```

6. **Destroy old key:**
   ```bash
   shred -u /tmp/new-key.txt
   ```

---

## 7. Audit Events

Every backup and restore operation logs to GitHub Actions (workflow runs) and optionally to Prometheus:

### Metrics Pushed (No PII)

| Metric | Type | Purpose |
|---|---|---|
| `backup_age_seconds` | Gauge | Alert on missed backups (>25h) |
| `backup_restore_duration_seconds` | Gauge | Monitor restore performance |
| `backup_artifact_size_bytes` | Gauge | Track backup growth |
| `backup_restore_success` | Gauge | DR drill pass rate |

### Log Fields (Safe for Sharing)

- `artifact_name`: `pg_backup_20261218_020000.dump.enc`
- `backup_age_seconds`: `7200`
- `artifact_size_bytes`: `104857600`
- `encryption_check`: `ok`
- `checksum_verification`: `ok`
- `pg_restore_duration_seconds`: `45`
- `read_checks`: `passed`

**Never logged:**
- `BACKUP_ENCRYPTION_KEY`
- `DATABASE_URL`
- `RESTORE_TARGET_URL`
- Row counts with PII

---

## 8. Monitoring and Alerts

### Alert Thresholds

| Alert | Condition | Severity |
|---|---|---|
| Backup failure | Workflow run fails | Critical |
| Restore verification failure | `verify-restore` job fails | High |
| Backup age > 25h | Most recent backup older than expected | Medium |
| Artifact size anomaly | >200% of typical size | Low (investigate) |

### Grafana Dashboard Panel

```sql
-- Backup success rate (last 30 days)
SELECT
  date_trunc('day', to_timestamp(run_timestamp/1000)) AS day,
  count(*) FILTER (WHERE status = 'success')::float / count(*) * 100 AS success_rate
FROM github_actions_runs
WHERE workflow = 'Database Backup'
  AND run_timestamp > EXTRACT(EPOCH FROM now() - interval '30 days') * 1000
GROUP BY 1
ORDER BY 1;
```

---

## 9. Related Documentation

| Document | Purpose |
|---|---|
| [secret-inventory.md](./secret-inventory.md) | All secrets with ownership and rotation schedule |
| [db-backup.yml](../.github/workflows/db-backup.yml) | Workflow definition with encryption details |
| [backup.sh](../scripts/backup/backup.sh) | Backup script (encryption at rest) |
| [restore.sh](../scripts/backup/restore.sh) | Restore verification script |
| [INCIDENT_RUNBOOK.md](./INCIDENT_RUNBOOK.md) | Disaster recovery procedures |

---

## 10. Emergency Access

### If GitHub Secrets are Unavailable

1. Retrieve `backup-key-recovery.enc` from HashiCorp Vault
2. Use the **emergency access** passphrase (stored in hardware wallet / secure vault)
3. Decrypt the recovery bundle:
   ```bash
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 600000 \
     -pass "pass:EMERGENCY_PASSPHRASE" \
     -in backup-key-recovery.enc
   ```
4. Proceed with restore using the recovered key

### Contact Chain

| Situation | First Contact | Escalation |
|---|---|---|
| Lost encryption key | Security Team Lead | CTO |
| Restore failure during incident | Incident Commander | Security + DevOps leads |
| Production restore requested | ops-admin | CTO approval |

---

*Last updated: 2026-12-18*