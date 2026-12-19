# Role-Holder Rotation Runbook

**Issue:** [#473](https://github.com/Elcare-care/elcare-care-app/issues/473)  
**Evidence record:** [#1281](https://github.com/Elcare-care/elcare-care-app/issues/1281) — every rotation
produces a completed evidence file from
[role-rotation-evidence-template.md](./role-rotation-evidence-template.md).  
**Severity:** HIGH — a rotation mistake can lock the system or leave teams unsure
which key is authoritative.  
**Prerequisites:** Stellar CLI installed, access to the current role holder's
signing key.

---

## Role inventory

The marketplace contract has five governance axes:

| Axis | Role key | Default fallback | Controls |
|------|----------|-----------------|---------|
| Admin | — (special) | — | Contract init, transfer_admin, migrate, pause/unpause global |
| ProtocolConfig | `RoleType::ProtocolConfig` | Admin | Price bounds, treasury, fees, bid/auction config |
| EmergencyPause | `RoleType::EmergencyPause` | Admin | Global/collection/function circuit breakers |
| CollectionAdmin | `RoleType::CollectionAdmin` | Admin | Artist revocation, reinstatement, collection listing cleanup |
| Upgrade | `RoleType::Upgrade` | Admin | Storage migrations |

When no explicit holder has been assigned for a role via `propose_role_transfer` /
`accept_role_transfer`, the **Admin** key is the fallback holder.

---

## Step 0 — Read the current inventory (dry run, no transaction)

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  -- get_role_inventory
```

This returns a `RoleInventory` JSON object with:
- `admin` — current admin address
- `pending_admin_candidate` / `pending_admin_expires_at` — pending admin rotation if any
- `roles` — array of `{role, holder, pending_candidate, pending_expires_at}` for each axis
- `ledger_sequence`, `ledger_timestamp` — snapshot time

**Verify:** the `holder` field for the target role matches your records before
proceeding. If `pending_candidate` is already set, decide whether to let it expire
or call `cancel_role_proposal` first.

---

## Step 1 — Rehearse without submitting (dry run)

Use the preflight script to verify inputs and estimate fees. Pass
`--evidence-file` so the script also writes the audit-record scaffold for this
rotation (Issue #1281):

```bash
bash scripts/preflight/role-rotation-preflight.sh \
  --contract <CONTRACT_ID> \
  --network <testnet|mainnet> \
  --role <ProtocolConfig|EmergencyPause|CollectionAdmin|Upgrade> \
  --candidate <NEW_HOLDER_ADDRESS> \
  --source <CURRENT_HOLDER_KEY_NAME> \
  --evidence-file docs/runbooks/evidence/role-rotation-evidence-<YYYY-MM-DD>-<ROLE>.md
```

The script prints:
- Current holder (read-only, no transaction)
- Whether the candidate address looks valid
- Whether a proposal is already pending
- The `propose_role_transfer` command to submit (not executed)

The evidence scaffold it writes is pre-filled with:
- Old and new holder identifiers — both the redacted address
  (`first8…last4`) and `sha256:<hash of the full address>` for audit matching
- The affected contract(s) and role axis
- The read-only pre-proposal inventory snapshot (holder, pending candidate,
  ledger sequence/timestamp)
- Placeholders for the proposing transaction, acceptance transaction,
  post-action verification output, rollback status, and the final-state marker

**Never** record private keys or seed strings in the evidence file; key
references are Stellar CLI key names only.

Record the preflight redacted identifiers in the evidence file's section 3
before submitting anything on chain.

---

## Step 2 — Submit the proposal

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  --source <CURRENT_HOLDER_KEY_NAME> \
  -- propose_role_transfer \
     --current_authority <CURRENT_HOLDER_ADDRESS> \
     --role <ROLE_TYPE> \
     --candidate <CANDIDATE_ADDRESS>
```

The proposal is valid for **7 days** (604 800 seconds). After that it expires
and must be re-issued.

**Evidence (section 4):** record the proposing transaction hash, its ledger
sequence, submission timestamp, and the `pending_expires_at` value from Step 3
in the evidence file.

---

## Step 3 — Verify the proposal was recorded

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  -- get_role_inventory
```

Confirm `pending_candidate` matches `<CANDIDATE_ADDRESS>` for the correct role,
and `pending_expires_at` is in the future.

**Evidence (section 4):** paste this `get_role_inventory` output into the
evidence file as proof the proposal was recorded on chain.

---

## Step 4 — Candidate accepts the role

The candidate (new key holder) signs and submits:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  --source <CANDIDATE_KEY_NAME> \
  -- accept_role_transfer \
     --role <ROLE_TYPE> \
     --candidate <CANDIDATE_ADDRESS>
```

**Evidence (section 5):** record the acceptance transaction hash, ledger
sequence, and timestamp. If the candidate never accepts — the proposal expired,
was cancelled, or was superseded — write `NOT ACCEPTED` instead of a hash and
continue with the evidence steps below.

---

## Step 5 — Post-acceptance verification

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  -- get_role_inventory
```

Verify:
- `holder` for the role now equals `<CANDIDATE_ADDRESS>`
- `pending_candidate` is `null` (proposal cleared)

Test a no-op call that requires the role to confirm the new key works:

```bash
# ProtocolConfig — read current fee
stellar contract invoke \
  --id <CONTRACT_ID> --network <testnet|mainnet> \
  -- get_protocol_fee_bps

# EmergencyPause — read pause state
stellar contract invoke \
  --id <CONTRACT_ID> --network <testnet|mainnet> \
  -- is_paused
```

**Evidence (sections 6 and 7):** paste the post-acceptance
`get_role_inventory` output and the no-op authorized read output into the
evidence file, then set the section 7 marker to `FINAL_STATE_VERIFIED`.

---

## Evidence record (Issue #1281)

Every rotation attempt — accepted, cancelled, expired, or superseded — ends
with a completed evidence file based on
[role-rotation-evidence-template.md](./role-rotation-evidence-template.md).
The file is the audit record for later review; without it the rotation is not
done.

A completed evidence file must contain, at minimum:

| Section | Required content |
|---|---|
| 1–2. Metadata / affected contracts | Contract ID(s), network, role axis, key **names** (never keys), rotation reason, linked ticket |
| 3. Role identifiers | Old and new holder as redacted addresses and/or `sha256` hashes of the full addresses |
| 4. Proposing transaction | `propose_role_transfer` (or `transfer_admin`) transaction hash, ledger sequence, timestamps, proposal expiry — or `NOT SUBMITTED` |
| 5. Acceptance transaction | `accept_role_transfer` (or `accept_admin`) transaction hash — or an explicit `NOT ACCEPTED` |
| 6. Verification output | Raw `get_role_inventory` output captured after the final action, plus the authorized no-op read |
| 7. Final role state | Exactly one marker: `FINAL_STATE_VERIFIED` (acceptance proven) or `PROPOSED_UNACCEPTED` (old holder still authoritative, reason recorded) |
| 8. Rollback status | Required or not; the cancel/re-proposal/expiry evidence when it was |
| 9. Private-key attestation | All four checkboxes checked, confirming no key material is present |

Validate the completed record before filing:

```bash
bash scripts/preflight/role-rotation-preflight.sh \
  --verify-evidence docs/runbooks/evidence/<evidence-file>.md
```

The check exits `0` only when the file contains no secret-seed pattern, has all
nine sections, and proves the final role state or explicitly records the
proposed unaccepted state. Store verified records in `docs/incidents/` next to
the related post-incident review, or attach them to the rotation ticket.

---

## Recovery — expired or misdirected proposal

Every recovery path below ends by updating evidence sections 5, 6, 7, and 8:
the acceptance stays `NOT ACCEPTED`, the post-action inventory output proves
the old holder is still authoritative, the section 7 marker is
`PROPOSED_UNACCEPTED` with the reason, and section 8 records the
cancel/re-proposal/expiry evidence.

### Proposal expired before acceptance

The proposal is automatically invalidated after `expires_at`. The current holder
simply re-issues the proposal (Step 2). The previous expired proposal is overwritten.

### Wrong candidate proposed

The current holder can overwrite the proposal by calling `propose_role_transfer`
again with the correct candidate — **no cancel step needed**. The contract emits
`role_proposal_overwritten` so the indexer marks the old one as superseded.

To explicitly cancel before re-issuing:

```bash
stellar contract invoke \
  --id <CONTRACT_ID> \
  --network <testnet|mainnet> \
  --source <CURRENT_HOLDER_KEY_NAME> \
  -- cancel_role_proposal \
     --current_authority <CURRENT_HOLDER_ADDRESS> \
     --role <ROLE_TYPE>
```

### Candidate lost their key before accepting

Cancel the proposal (above) and re-issue with the correct key.

### Current holder key compromised

Follow [compromised-admin-key.md](./compromised-admin-key.md) first to pause the
contract. Then coordinate with another role holder (or admin) to issue an emergency
rotation.

---

## Admin rotation (special axis)

The admin role uses a separate two-step flow:

```bash
# Step 1 — current admin proposes
stellar contract invoke \
  --id <CONTRACT_ID> --network <testnet|mainnet> \
  --source <ADMIN_KEY_NAME> \
  -- transfer_admin \
     --admin <CURRENT_ADMIN_ADDRESS> \
     --new_admin <CANDIDATE_ADDRESS>

# Step 2 — candidate accepts
stellar contract invoke \
  --id <CONTRACT_ID> --network <testnet|mainnet> \
  --source <CANDIDATE_KEY_NAME> \
  -- accept_admin \
     --new_admin <CANDIDATE_ADDRESS>
```

For admin rotations, complete the same evidence file with `transfer_admin` /
`accept_admin` in sections 4 and 5, the old and new admin identifiers
(redacted and hashed) in section 3, and the post-acceptance inventory
`admin` field proving the final state in section 7.

---

## Reference

| Contract entry point | When to use |
|---|---|
| `get_role_inventory` | Read all role holders and pending proposals (no auth) |
| `get_role` | Read a single role holder (no auth) |
| `get_pending_role` | Read pending proposal for a role (no auth) |
| `propose_role_transfer` | Current holder proposes a new holder |
| `accept_role_transfer` | Candidate accepts |
| `cancel_role_proposal` | Current holder cancels a pending proposal |

See also:
- [role-rotation-evidence-template.md](./role-rotation-evidence-template.md) — mandatory evidence record for every rotation (Issue #1281)
- [contract-upgrade-runbook.md](contract-upgrade-runbook.md) — post-upgrade role verification
- [compromised-admin-key.md](../runbooks/compromised-admin-key.md) — key compromise emergency procedure
- `scripts/preflight/role-rotation-preflight.sh` — dry-run preflight script; also emits the evidence scaffold (`--evidence-file`) and validates completed records (`--verify-evidence`)
