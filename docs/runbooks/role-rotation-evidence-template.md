# Role-Rotation Evidence Record — Template

**Issue:** [#1281](https://github.com/Elcare-care/elcare-care-app/issues/1281)  
**Applies to:** every role or admin rotation performed via
`docs/runbooks/role-rotation.md` (proposal submitted, accepted, cancelled, or
expired-without-acceptance).  
**Purpose:** a completed copy of this file is the audit record for one rotation.
It must be sufficient for later audit and incident review without exposing any
secret.

---

## Rules for every completed evidence file

1. **No private key material, ever.** Record Stellar CLI key *names* only
   (e.g. `my-admin-key`). A completed file must never contain a raw secret
   seed (`S…`, 56 chars) or the contents of any key store, env var, or `.env`.
2. **Addresses are stored redacted and/or hashed.** Use either
   `ABCD1234…WXYZ` (first 8 / last 4) or `sha256:<64 hex chars>` of the full
   address. Both forms are produced automatically by
   `scripts/preflight/role-rotation-preflight.sh`.
3. **Final state must be proven or explicitly declared unaccepted.** Section 7
   must end in exactly one of:
   - `FINAL_STATE_VERIFIED` — acceptance happened and on-chain inventory
     proves the new holder, **or**
   - `PROPOSED_UNACCEPTED` — the proposal was never accepted; record why
     (expired / cancelled / superseded) and the on-chain state that proves the
     old holder still holds the role.
4. **Rollback status is mandatory**, even when it is "not required".
5. Store completed records under `docs/incidents/` next to the related
   post-incident review, or in the rotation ticket when no incident exists.

---

## Blank template

Copy everything between the markers below into a new file named
`role-rotation-evidence-<YYYY-MM-DD>-<ROLE>-<short-tx-hash>.md`.

<!-- BEGIN TEMPLATE -->

# Role-Rotation Evidence — <YYYY-MM-DD> — <ROLE_AXIS>

## 1. Rotation metadata

| Field | Value |
|---|---|
| Date (UTC) | `<YYYY-MM-DDTHH:MM:SSZ>` |
| Operator (proposer side) | `<operator name / role>` |
| Operator key name (CLI) | `<SOURCE_KEY_NAME — name only, never the key>` |
| Candidate operator | `<operator name / role>` |
| Candidate key name (CLI) | `<CANDIDATE_KEY_NAME — name only, never the key>` |
| Network | `testnet \| mainnet` |
| Contract | `<CONTRACT_ID>` |
| Role axis | `ProtocolConfig \| EmergencyPause \| CollectionAdmin \| Upgrade \| Admin` |
| Rotation reason | `<scheduled / offboarding / compromise-response / other>` |
| Linked ticket | `<issue or incident URL>` |

## 2. Affected contracts

List every contract whose role state changed or was proposed to change,
including the marketplace contract and any sibling contracts sharing the role.

| Contract ID | Role axis | Change type |
|---|---|---|
| `<CONTRACT_ID>` | `<ROLE_AXIS>` | `proposed-and-accepted \| proposed-only \| cancelled \| expired` |
| `<other contract or "none">` | — | — |

## 3. Role identifiers (old → new)

Store each holder both redacted and hashed. The hash is `sha256` of the full
StrKey address; it lets auditors match full addresses later without the
evidence file itself containing them.

| Holder | Redacted address | sha256 hash |
|---|---|---|
| Old holder | `<OLD: first8…last4>` | `sha256:<hex>` |
| New holder (candidate) | `<NEW: first8…last4>` | `sha256:<hex>` |

For **Admin-axis** rotations, apply the same row format to
`old admin` and `new admin` instead of role holders.

## 4. Proposing transaction

| Field | Value |
|---|---|
| Command | `propose_role_transfer` (or `transfer_admin` for the Admin axis) |
| Transaction hash | `<PROPOSING_TX_HASH>` |
| Ledger sequence | `<n>` |
| Submitted at (UTC) | `<timestamp>` |
| Proposal expiry (`pending_expires_at`) | `<timestamp or "n/a">` |

If the proposal was never submitted, write `NOT SUBMITTED` and stop after
section 7; sections 4–5 stay `NOT SUBMITTED`.

## 5. Acceptance transaction

| Field | Value |
|---|---|
| Command | `accept_role_transfer` (or `accept_admin` for the Admin axis) |
| Transaction hash | `<ACCEPTANCE_TX_HASH>` or `NOT ACCEPTED` |
| Ledger sequence | `<n or "n/a">` |
| Accepted at (UTC) | `<timestamp or "n/a">` |

## 6. Verification output

Paste the raw, unmodified output of `get_role_inventory` captured **after**
the final action (acceptance, cancellation, or confirmed expiry). Full public
addresses inside pasted CLI output are acceptable; never paste key material.

```text
<paste of: stellar contract invoke --id <CONTRACT_ID> --network <NETWORK> -- get_role_inventory>
```

Also record the no-op authorized read used to confirm the new key works
(e.g. `get_protocol_fee_bps` for ProtocolConfig, `is_paused` for
EmergencyPause) and its output:

```text
<no-op authorized read command + output, or "n/a — role axis has no no-op read">
```

## 7. Final role state

State, in one line each, what the chain now shows for this role axis:

- Holder: `<redacted new holder>` / pending candidate: `<none or redacted>`
- Pending expiry: `<none or timestamp>`

Then end this section with exactly one marker:

- `FINAL_STATE_VERIFIED` — accepted; inventory output in section 6 shows the
  new holder and no pending candidate.
- `PROPOSED_UNACCEPTED` — proposal expired / was cancelled / was superseded;
  section 6 shows the old holder still authoritative and the pending candidate
  cleared or expired.

Marker: `<FINAL_STATE_VERIFIED | PROPOSED_UNACCEPTED>`

## 8. Rollback status

| Field | Value |
|---|---|
| Rollback required | `yes \| no` |
| Action taken | `<cancel_role_proposal tx hash / re-proposal tx hash / "none — proposal expired">` |
| Post-rollback state | `<redacted holder now authoritative, pending candidate none>` |

Accepted rotations record `no — accepted rotations are forward-only;
re-rotate via a new proposal if needed`.

## 9. Private-key attestation

The operator completing this record attests, by checking every box:

- [ ] This file contains no secret seed, private key, or key-store dump.
- [ ] All `--source` / key references are Stellar CLI key **names**, not keys.
- [ ] Addresses appear only redacted and/or sha256-hashed, except inside raw
      pasted public inventory output.
- [ ] Section 7 carries exactly one marker: `FINAL_STATE_VERIFIED` or
      `PROPOSED_UNACCEPTED`.

Completed by: `<name>` — `<YYYY-MM-DDTHH:MM:SSZ>`

<!-- END TEMPLATE -->

---

## Completed example (acceptance path, redacted)

```markdown
# Role-Rotation Evidence — 2026-08-24 — ProtocolConfig

## 1. Rotation metadata

| Field | Value |
|---|---|
| Date (UTC) | 2026-08-24T14:03:11Z |
| Operator (proposer side) | Security Lead |
| Operator key name (CLI) | ops-protoconfig-holder |
| Candidate operator | Backend Lead |
| Candidate key name (CLI) | ops-protoconfig-new |
| Network | mainnet |
| Contract | CB74…25E |
| Role axis | ProtocolConfig |
| Rotation reason | scheduled |
| Linked ticket | #1281 |

## 2. Affected contracts

| Contract ID | Role axis | Change type |
|---|---|---|
| CB74…25E | ProtocolConfig | proposed-and-accepted |

## 3. Role identifiers (old → new)

| Holder | Redacted address | sha256 hash |
|---|---|---|
| Old holder | GA5DRQ7E…K9WE | sha256:3f9c1d…d41b |
| New holder | GB2XHSJ1…QQ7Z | sha256:9ab4e0…77c2 |

## 4. Proposing transaction

| Field | Value |
|---|---|
| Command | propose_role_transfer |
| Transaction hash | 4f1b2c…9e0d |
| Ledger sequence | 61203341 |
| Submitted at (UTC) | 2026-08-24T14:02:44Z |
| Proposal expiry | 2026-08-31T14:02:44Z |

## 5. Acceptance transaction

| Field | Value |
|---|---|
| Command | accept_role_transfer |
| Transaction hash | c07de5…21aa |
| Ledger sequence | 61203358 |
| Accepted at (UTC) | 2026-08-24T14:03:02Z |

## 6. Verification output

<raw get_role_inventory output showing holder GB2XHSJ1…QQ7Z,
pending_candidate null for ProtocolConfig, ledger_sequence 61203360>

<get_protocol_fee_bps output: 250>

## 7. Final role state

- Holder: GB2XHSJ1…QQ7Z / pending candidate: none
- Pending expiry: none

Marker: FINAL_STATE_VERIFIED

## 8. Rollback status

| Field | Value |
|---|---|
| Rollback required | no |
| Action taken | none — accepted rotations are forward-only |
| Post-rollback state | n/a |

## 9. Private-key attestation

- [x] This file contains no secret seed, private key, or key-store dump.
- [x] All key references are Stellar CLI key names, not keys.
- [x] Addresses appear only redacted and/or hashed, except inside pasted
      public inventory output.
- [x] Section 7 carries exactly one marker.

Completed by: Security Lead — 2026-08-24T14:03:11Z
```

## Completed example (proposed-unaccepted path)

Use the same skeleton; the differences are:

- Section 5 acceptance transaction hash: `NOT ACCEPTED`, accepted-at `n/a`.
- Section 6 verification output shows the **old** holder still authoritative
  and either an expired pending proposal or none.
- Section 7 marker: `PROPOSED_UNACCEPTED`, with the reason (expired /
  cancelled with `cancel_role_proposal` tx hash / superseded).
- Section 8 rollback status records the cancel or expiry evidence.

---

## Machine validation

`scripts/preflight/role-rotation-preflight.sh --verify-evidence <file>`
checks a completed record for:

- presence of all nine section headings,
- absence of secret-seed patterns (`S…`, 56 chars),
- exactly one final-state marker in section 7
  (`FINAL_STATE_VERIFIED` or `PROPOSED_UNACCEPTED`).

Run it before filing the record; it exits `0` only when the file is safe to
store.
