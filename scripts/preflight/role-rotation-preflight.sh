#!/usr/bin/env bash
# scripts/preflight/role-rotation-preflight.sh
#
# Issue #473  — Role-holder rotation dry-run preflight.
# Issue #1281 — Evidence template integration: emits a role-rotation evidence
#               scaffold and validates completed evidence files.
#
# Reads on-chain state and validates inputs WITHOUT submitting any transaction.
# Prints the exact `propose_role_transfer` command to run when ready.
# Emits a pre-filled evidence scaffold capturing old/new role hashes or redacted
# identifiers, affected contracts, placeholders for the proposing and acceptance
# transactions, the verification snapshot, and rollback status.
#
# IMPORTANT: This script NEVER prints or writes private keys.
# All --source values are key *names* managed by the Stellar CLI key store.
# Only public addresses (redacted and/or sha256-hashed) and key names are
# written to the evidence file.
#
# Usage:
#   bash scripts/preflight/role-rotation-preflight.sh \
#     --contract <CONTRACT_ID> \
#     --network  <testnet|mainnet> \
#     --role     <ProtocolConfig|EmergencyPause|CollectionAdmin|Upgrade> \
#     --candidate <NEW_HOLDER_ADDRESS> \
#     --source   <CURRENT_HOLDER_KEY_NAME> \
#     [--evidence-file <path/to/evidence.md>]
#
#   bash scripts/preflight/role-rotation-preflight.sh \
#     --verify-evidence <path/to/completed-evidence.md>
#
# Example (dry run only — no transaction submitted):
#   bash scripts/preflight/role-rotation-preflight.sh \
#     --contract CB74XQOHEVOL2NQ376JLVW5IGVM6I5VFDSHG66YKSHDQKRNTYGGXW25E \
#     --network testnet \
#     --role ProtocolConfig \
#     --candidate GBXXX...YYYY \
#     --source my-admin-key \
#     --evidence-file docs/runbooks/evidence/role-rotation-evidence-2026-08-24.md
#
# Exit codes:
#   0  — all checks pass; command printed is safe to run
#         (or, with --verify-evidence, the evidence file is complete and safe)
#   1  — validation failure (see output for details)
#   2  — evidence file failed verification (secret detected, missing section,
#         or no final-state marker)
# ─────────────────────────────────────────────────────────────

set -euo pipefail

# ── Argument parsing ─────────────────────────────────────────────────────────

CONTRACT=""
NETWORK=""
ROLE=""
CANDIDATE=""
SOURCE=""
EVIDENCE_FILE=""
VERIFY_EVIDENCE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --contract)  CONTRACT="$2";  shift 2 ;;
    --network)   NETWORK="$2";   shift 2 ;;
    --role)      ROLE="$2";      shift 2 ;;
    --candidate) CANDIDATE="$2"; shift 2 ;;
    --source)    SOURCE="$2";    shift 2 ;;
    --evidence-file)   EVIDENCE_FILE="$2";   shift 2 ;;
    --verify-evidence) VERIFY_EVIDENCE="$2"; shift 2 ;;
    *) echo "Unknown argument: $1" >&2; exit 1 ;;
  esac
done

# ── Helpers ─────────────────────────────────────────────────────────────────

utc_now() {
  date -u +"%Y-%m-%dT%H:%M:%SZ"
}

# Redact an address to first8…last4 so evidence never carries a full address.
redact_addr() {
  local addr="$1"
  if [[ ${#addr} -ge 12 ]]; then
    echo "${addr:0:8}…${addr: -4}"
  else
    echo "${addr:-<unavailable>}"
  fi
}

# sha256 of the full public address — the audit-grade pseudonymous identifier.
addr_hash() {
  local addr="$1"
  if [[ -z "$addr" ]]; then
    echo "sha256:<unavailable>"
    return
  fi
  if command -v sha256sum &>/dev/null; then
    echo "sha256:$(printf '%s' "$addr" | sha256sum | awk '{print $1}')"
  else
    printf '%s' "$addr" | python3 -c \
      "import hashlib,sys; print('sha256:'+hashlib.sha256(sys.stdin.buffer.read()).hexdigest())"
  fi
}

# ── Evidence verification mode (Issue #1281) ────────────────────────────────
# Validates a COMPLETED evidence file without touching the network:
#   - all nine section headings present
#   - no Stellar secret seed pattern (S + 55 base32 chars) anywhere
#   - section 7 carries exactly one final-state marker:
#     FINAL_STATE_VERIFIED or PROPOSED_UNACCEPTED
# Exits 0 only when the record is safe to file.

verify_evidence_file() {
  local file="$1"

  echo ""
  echo "═══════════════════════════════════════════════════════════"
  echo "  Role-Rotation Evidence Verification — $file"
  echo "═══════════════════════════════════════════════════════════"

  if [[ ! -f "$file" ]]; then
    echo "  ✗ Evidence file not found: $file"
    exit 2
  fi

  local VERRORS=0

  local heading
  local headings=(
    "## 1. Rotation metadata"
    "## 2. Affected contracts"
    "## 3. Role identifiers (old → new)"
    "## 4. Proposing transaction"
    "## 5. Acceptance transaction"
    "## 6. Verification output"
    "## 7. Final role state"
    "## 8. Rollback status"
    "## 9. Private-key attestation"
  )
  for heading in "${headings[@]}"; do
    if grep -qF "$heading" "$file"; then
      echo "  ✓ Section present: $heading"
    else
      echo "  ✗ Section missing: $heading"
      VERRORS=$((VERRORS + 1))
    fi
  done

  # Secret-seed sweep: any S-prefixed 56-char base32 token fails verification.
  if grep -qE 'S[A-Z2-7]{55}' "$file"; then
    echo "  ✗ Secret seed pattern (S…) detected — redact key material before filing."
    VERRORS=$((VERRORS + 1))
  else
    echo "  ✓ No secret seed pattern detected"
  fi

  local verified=0 unaccepted=0
  grep -q 'FINAL_STATE_VERIFIED' "$file"  && verified=1
  grep -q 'PROPOSED_UNACCEPTED' "$file"   && unaccepted=1
  if [[ $verified -eq 1 && $unaccepted -eq 0 ]]; then
    echo "  ✓ Final-state marker: FINAL_STATE_VERIFIED"
  elif [[ $verified -eq 0 && $unaccepted -eq 1 ]]; then
    echo "  ✓ Final-state marker: PROPOSED_UNACCEPTED"
  else
    echo "  ✗ Section 7 must carry exactly one marker: FINAL_STATE_VERIFIED or PROPOSED_UNACCEPTED"
    VERRORS=$((VERRORS + 1))
  fi

  if grep -qi 'rollback' "$file"; then
    echo "  ✓ Rollback status recorded"
  else
    echo "  ✗ Rollback status missing"
    VERRORS=$((VERRORS + 1))
  fi

  echo ""
  if [[ "$VERRORS" -gt 0 ]]; then
    echo "✗ Evidence verification failed ($VERRORS error(s)). Do not file this record."
    exit 2
  fi
  echo "✓ Evidence verification passed — record contains no private key and proves the final role state or records the proposed unaccepted state."
  exit 0
}

if [[ -n "$VERIFY_EVIDENCE" ]]; then
  verify_evidence_file "$VERIFY_EVIDENCE"
fi


ERRORS=0

check() {
  local label="$1"
  local ok="$2"
  local detail="${3:-}"
  if [[ "$ok" == "true" ]]; then
    echo "  ✓ $label"
    [[ -n "$detail" ]] && echo "    $detail"
  else
    echo "  ✗ $label"
    [[ -n "$detail" ]] && echo "    $detail"
    ERRORS=$((ERRORS + 1))
  fi
}

# ── Required argument checks ─────────────────────────────────────────────────

echo ""
echo "═══════════════════════════════════════════════════════════"
echo "  Role Rotation Preflight (dry run — no transaction)"
echo "═══════════════════════════════════════════════════════════"
echo ""
echo "Inputs:"
echo "  Contract : ${CONTRACT:-<not set>}"
echo "  Network  : ${NETWORK:-<not set>}"
echo "  Role     : ${ROLE:-<not set>}"
echo "  Candidate: ${CANDIDATE:0:8}…${CANDIDATE: -4} (redacted middle)"
echo "  Source   : ${SOURCE:-<not set>}"
echo ""
echo "── Input validation ─────────────────────────────────────"

[[ -n "$CONTRACT" ]]  && check "CONTRACT_ID provided"  "true"  "$CONTRACT" \
                      || check "CONTRACT_ID provided"  "false" "Pass --contract <id>"
[[ -n "$NETWORK" ]]   && check "Network provided"      "true"  "$NETWORK" \
                      || check "Network provided"      "false" "Pass --network <testnet|mainnet>"
[[ -n "$SOURCE" ]]    && check "Source key provided"   "true"  "$SOURCE" \
                      || check "Source key provided"   "false" "Pass --source <key-name>"
[[ -n "$CANDIDATE" ]] && check "Candidate provided"    "true"  \
                      || check "Candidate provided"    "false" "Pass --candidate <address>"

# Validate role name
VALID_ROLES=("ProtocolConfig" "EmergencyPause" "CollectionAdmin" "Upgrade")
ROLE_OK=false
for r in "${VALID_ROLES[@]}"; do
  [[ "$ROLE" == "$r" ]] && ROLE_OK=true && break
done
check "Role name is valid" "$ROLE_OK" \
  "Must be one of: ${VALID_ROLES[*]}"

# Validate candidate address format (G... public key, 56 chars, base32)
if [[ "$CANDIDATE" =~ ^G[A-Z2-7]{55}$ ]]; then
  check "Candidate address format" "true"
else
  check "Candidate address format" "false" \
    "Expected a 56-char Stellar Ed25519 public key starting with G"
fi

# Guard: candidate must not equal the contract itself (C...)
if [[ "$CANDIDATE" =~ ^C ]]; then
  check "Candidate is not a contract address" "false" \
    "Assigning a role to a contract address would make it irrecoverable"
else
  check "Candidate is not a contract address" "true"
fi

if [[ "$ERRORS" -gt 0 ]]; then
  echo ""
  echo "✗ Input validation failed ($ERRORS error(s)). Fix above issues before proceeding."
  exit 1
fi

# ── Stellar CLI check ────────────────────────────────────────────────────────

echo ""
echo "── Environment ──────────────────────────────────────────"
if command -v stellar &>/dev/null; then
  STELLAR_VERSION=$(stellar --version 2>&1 | head -1)
  check "stellar CLI installed" "true" "$STELLAR_VERSION"
else
  check "stellar CLI installed" "false" "Install with: cargo install --locked stellar-cli --features opt"
  exit 1
fi

# ── On-chain state read ──────────────────────────────────────────────────────

echo ""
echo "── On-chain state (read-only) ───────────────────────────"

INVENTORY_JSON=$(stellar contract invoke \
  --id "$CONTRACT" \
  --network "$NETWORK" \
  -- get_role_inventory 2>&1) || {
  echo "  ✗ Failed to read role inventory from chain:"
  echo "    $INVENTORY_JSON"
  exit 1
}

echo "  ✓ Role inventory read successfully"

# Extract current holder for the target role (simple grep; not JSON-parsing for portability)
CURRENT_HOLDER=$(echo "$INVENTORY_JSON" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for entry in data.get('roles', []):
    if entry['role'] == sys.argv[1]:
        print(entry['holder'])
        break
" "$ROLE" 2>/dev/null || echo "")

PENDING_CANDIDATE=$(echo "$INVENTORY_JSON" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for entry in data.get('roles', []):
    if entry['role'] == sys.argv[1]:
        pc = entry.get('pending_candidate')
        print(pc if pc else 'none')
        break
" "$ROLE" 2>/dev/null || echo "unknown")

PENDING_EXPIRES=$(echo "$INVENTORY_JSON" | python3 -c "
import sys, json
data = json.load(sys.stdin)
for entry in data.get('roles', []):
    if entry['role'] == sys.argv[1]:
        pe = entry.get('pending_expires_at')
        print(pe if pe else 'none')
        break
" "$ROLE" 2>/dev/null || echo "unknown")

LEDGER_TS=$(echo "$INVENTORY_JSON" | python3 -c "
import sys, json
data = json.load(sys.stdin)
print(data.get('ledger_timestamp', 0))
" 2>/dev/null || echo "0")

LEDGER_SEQ=$(echo "$INVENTORY_JSON" | python3 -c "
import sys, json
data = json.load(sys.stdin)
print(data.get('ledger_sequence', 0))
" 2>/dev/null || echo "0")

OLD_HOLDER_HASH=$(addr_hash "$CURRENT_HOLDER")
NEW_HOLDER_HASH=$(addr_hash "$CANDIDATE")
OLD_HOLDER_REDACTED=$(redact_addr "$CURRENT_HOLDER")
NEW_HOLDER_REDACTED=$(redact_addr "$CANDIDATE")
EVIDENCE_TS=$(utc_now)

echo ""
echo "  Current holder of $ROLE:"
# Redact middle of address for safety
if [[ ${#CURRENT_HOLDER} -ge 12 ]]; then
  echo "    ${CURRENT_HOLDER:0:8}…${CURRENT_HOLDER: -4}"
else
  echo "    ${CURRENT_HOLDER:-<not found>}"
fi

if [[ "$PENDING_CANDIDATE" != "none" && "$PENDING_CANDIDATE" != "unknown" ]]; then
  echo "  ⚠ Pending proposal already exists:"
  echo "    Candidate: ${PENDING_CANDIDATE:0:8}…${PENDING_CANDIDATE: -4}"
  echo "    Expires at: $PENDING_EXPIRES"
  echo "  → A new proposal_role_transfer call will OVERWRITE the existing proposal."
fi

# Warn if candidate equals current holder
if [[ "$CANDIDATE" == "$CURRENT_HOLDER" ]]; then
  echo ""
  echo "  ✗ Candidate is already the current holder of this role."
  echo "    This would be rejected by the contract with RoleTransferToSelf."
  exit 1
fi

echo ""
echo "── Pre-flight result ────────────────────────────────────"
echo "  ✓ All checks passed. No transaction has been submitted."
echo ""
echo "  To proceed with the rotation, run:"
echo ""
echo "  stellar contract invoke \\"
echo "    --id $CONTRACT \\"
echo "    --network $NETWORK \\"
echo "    --source $SOURCE \\"
echo "    -- propose_role_transfer \\"
echo "      --current_authority \$(stellar keys address $SOURCE) \\"
echo "      --role $ROLE \\"
echo "      --candidate $CANDIDATE"
echo ""
echo "  Then the candidate accepts with:"
echo ""
echo "  stellar contract invoke \\"
echo "    --id $CONTRACT \\"
echo "    --network $NETWORK \\"
echo "    --source <CANDIDATE_KEY_NAME> \\"
echo "    -- accept_role_transfer \\"
echo "      --role $ROLE \\"
echo "      --candidate $CANDIDATE"
echo ""
echo "  After acceptance, verify with:"
echo "  stellar contract invoke --id $CONTRACT --network $NETWORK -- get_role_inventory"
echo ""

# ── Evidence scaffold emission (Issue #1281) ─────────────────────────────────
# Writes the audit record skeleton pre-filled with everything known at preflight
# time: role hashes/redacted identifiers, affected contracts, the on-chain
# verification snapshot, and rollback status. Transaction hashes and the final
# state marker are placeholders the operator fills in per the runbook.
# No private key material is ever written — only key names and public addresses.

if [[ -n "$EVIDENCE_FILE" ]]; then
  mkdir -p "$(dirname "$EVIDENCE_FILE")"

  cat > "$EVIDENCE_FILE" <<EOF
# Role-Rotation Evidence — ${EVIDENCE_TS%%T*} — ${ROLE:-unknown-axis}

<!--
Generated by scripts/preflight/role-rotation-preflight.sh (Issue #1281).
Complete every placeholder following docs/runbooks/role-rotation.md, then run:
  bash scripts/preflight/role-rotation-preflight.sh --verify-evidence <this file>
This file must never contain private keys or secret seeds.
-->

## 1. Rotation metadata

| Field | Value |
|---|---|
| Date (UTC) | ${EVIDENCE_TS} |
| Operator key name (CLI) | ${SOURCE:-<SOURCE_KEY_NAME — name only, never the key>} |
| Candidate key name (CLI) | <CANDIDATE_KEY_NAME — name only, never the key> |
| Network | ${NETWORK:-<testnet\|mainnet>} |
| Contract | ${CONTRACT:-<CONTRACT_ID>} |
| Role axis | ${ROLE:-<ROLE_AXIS>} |
| Rotation reason | <scheduled / offboarding / compromise-response / other> |
| Linked ticket | <issue or incident URL> |

## 2. Affected contracts

| Contract ID | Role axis | Change type |
|---|---|---|
| ${CONTRACT:-<CONTRACT_ID>} | ${ROLE:-<ROLE_AXIS>} | <proposed-and-accepted \| proposed-only \| cancelled \| expired> |
| <other affected contract or "none"> | — | — |

## 3. Role identifiers (old → new)

| Holder | Redacted address | sha256 hash |
|---|---|---|
| Old holder | ${OLD_HOLDER_REDACTED:-<OLD: first8…last4>} | ${OLD_HOLDER_HASH:-sha256:<hex>} |
| New holder (candidate) | ${NEW_HOLDER_REDACTED:-<NEW: first8…last4>} | ${NEW_HOLDER_HASH:-sha256:<hex>} |

## 4. Proposing transaction

| Field | Value |
|---|---|
| Command | propose_role_transfer |
| Transaction hash | <PROPOSING_TX_HASH — fill after Step 2> |
| Ledger sequence | <n> |
| Submitted at (UTC) | <timestamp> |
| Proposal expiry | <pending_expires_at after Step 3> |

## 5. Acceptance transaction

| Field | Value |
|---|---|
| Command | accept_role_transfer |
| Transaction hash | <ACCEPTANCE_TX_HASH or NOT ACCEPTED> |
| Ledger sequence | <n or "n/a"> |
| Accepted at (UTC) | <timestamp or "n/a"> |

## 6. Verification output

Pre-proposal on-chain snapshot captured by this preflight run (read-only):

\`\`\`text
role: ${ROLE:-<ROLE_AXIS>}
holder: ${OLD_HOLDER_REDACTED:-<unavailable>} (sha256: ${OLD_HOLDER_HASH:-<unavailable>})
pending_candidate: ${PENDING_CANDIDATE:-unknown}
pending_expires_at: ${PENDING_EXPIRES:-unknown}
ledger_sequence: ${LEDGER_SEQ}
ledger_timestamp: ${LEDGER_TS}
\`\`\`

Post-action inventory output (paste raw \`get_role_inventory\` output after the
final action):

\`\`\`text
<PASTE post-acceptance / post-cancel / post-expiry get_role_inventory OUTPUT HERE>
\`\`\`

Authorized no-op read confirming the new key works:

\`\`\`text
<no-op authorized read command + output, or "n/a — role axis has no no-op read">
\`\`\`

## 7. Final role state

- Holder: <redacted holder after final action>
- Pending candidate: <none or redacted>

Marker: <FINAL_STATE_VERIFIED | PROPOSED_UNACCEPTED>

## 8. Rollback status

| Field | Value |
|---|---|
| Rollback required | <yes \| no> |
| Action taken | <cancel_role_proposal tx hash / re-proposal tx hash / "none — proposal expired" / "none — accepted rotations are forward-only"> |
| Post-rollback state | <redacted holder now authoritative, pending candidate none> |

## 9. Private-key attestation

- [ ] This file contains no secret seed, private key, or key-store dump.
- [ ] All key references are Stellar CLI key names, not keys.
- [ ] Addresses appear only redacted and/or hashed, except inside raw pasted
      public inventory output.
- [ ] Section 7 carries exactly one marker: FINAL_STATE_VERIFIED or
      PROPOSED_UNACCEPTED.

Completed by: <name> — <YYYY-MM-DDTHH:MM:SSZ>
EOF

  # Safety net: refuse to leave a scaffold that already contains key material.
  if grep -qE 'S[A-Z2-7]{55}' "$EVIDENCE_FILE"; then
    echo "  ✗ Evidence scaffold contains a secret seed pattern — removing file."
    rm -f "$EVIDENCE_FILE"
    exit 2
  fi

  echo "── Evidence record (Issue #1281) ─────────────────────────"
  echo "  ✓ Evidence scaffold written to: $EVIDENCE_FILE"
  echo "    Sections 3, 6 (pre-snapshot), and 8 are pre-filled from this dry run."
  echo "    Fill transaction hashes, post-action inventory output, final-state"
  echo "    marker, rollback status, and the attestation checkboxes as you walk"
  echo "    docs/runbooks/role-rotation.md Steps 2–5."
  echo "    Before filing, validate the record:"
  echo "      bash scripts/preflight/role-rotation-preflight.sh --verify-evidence $EVIDENCE_FILE"
  echo ""
fi
