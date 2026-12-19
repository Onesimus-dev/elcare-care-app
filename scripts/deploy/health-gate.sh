#!/usr/bin/env bash
# ============================================================
# scripts/deploy/health-gate.sh
#
# Post-deploy health gate and smoke test.
# Validates that every component is reachable and internally
# consistent before traffic is shifted to a new deployment.
# Exits non-zero if any required gate fails.
#
# Required env vars:
#   INDEXER_URL              — Indexer base URL, e.g. https://indexer.example.com
#
# Optional env vars:
#   FRONTEND_URL             — Frontend base URL (default: derived from INDEXER_URL host)
#   HEALTH_DETAILS_TOKEN     — Bearer token for /health/details (auth-protected)
#   GATE_TIMEOUT_SECONDS     — Max seconds to wait for readiness (default: 120)
#   SMOKE_CONTRACT_ID        — Contract ID to use for read-only smoke query
#   SMOKE_NETWORK            — Expected network identity, e.g. mainnet / testnet
#   SMOKE_AUCTION_ID         — Auction ID for auction detail smoke check
#   SMOKE_COLLECTION_ID      — Collection ID for collection detail smoke check
#   SMOKE_TX_HASH            — Transaction hash for transaction lookup smoke check
#
# Route matrix:
#   This script implements the Post-Deploy Smoke Route Matrix documented in
#   DEPLOYMENT.md. Each gate below corresponds to a row in that matrix and
#   asserts both the expected HTTP status and the identity fields
#   (contract ID / network) returned by the endpoint.
#
# Authentication requirements:
#   - /health, /readyz, /openapi.json, /listings, /auctions/:id,
#     /collections/:id, /transactions/:hash — public, no auth required.
#   - /health/details — requires "Authorization: Bearer <HEALTH_DETAILS_TOKEN>".
#     When the token is unset the gate reports SKIP (not FAIL) but the
#     database/Redis checks are then unverified.
#   - Frontend /sitemap.xml and /robots.txt — public, no auth required.
#
# Exit codes:
#   0 — all required gates passed
#   1 — one or more required gates failed
#
# Rollback procedure on non-zero exit:
#   1. Do NOT shift traffic to the new revision.
#   2. Re-point the load balancer / CDN to the previous known-good revision.
#   3. Page the on-call operator with this script's output (captured as a
#      release artifact — see .github/workflows/post-deploy-smoke.yml).
#   4. Investigate the failed gate before retrying the deployment.
# ============================================================
set -euo pipefail

INDEXER_URL="${INDEXER_URL:?INDEXER_URL must be set}"
FRONTEND_URL="${FRONTEND_URL:-}"
HEALTH_DETAILS_TOKEN="${HEALTH_DETAILS_TOKEN:-}"
GATE_TIMEOUT_SECONDS="${GATE_TIMEOUT_SECONDS:-120}"
SMOKE_CONTRACT_ID="${SMOKE_CONTRACT_ID:-}"
SMOKE_NETWORK="${SMOKE_NETWORK:-}"
SMOKE_AUCTION_ID="${SMOKE_AUCTION_ID:-}"
SMOKE_COLLECTION_ID="${SMOKE_COLLECTION_ID:-}"
SMOKE_TX_HASH="${SMOKE_TX_HASH:-}"
MATRIX_REF="DEPLOYMENT.md#post-deploy-smoke-route-matrix"

CHECKS_PASSED=0
CHECKS_FAILED=0
REPORT_LINES=()

# Timestamp helper
ts() { date -u +%FT%TZ; }

log() { echo "[gate] $(ts) $*"; }
pass() {
  CHECKS_PASSED=$((CHECKS_PASSED + 1))
  REPORT_LINES+=("  PASS  $*")
  log "PASS  $*"
}
fail() {
  CHECKS_FAILED=$((CHECKS_FAILED + 1))
  REPORT_LINES+=("  FAIL  $*")
  log "FAIL  $*" >&2
}

# ── Helper: HTTP GET with timeout ─────────────────────────────────────────────
http_get() {
  local url="$1"
  local auth_header="${2:-}"
  local args=(-sS --max-time 15 -o /dev/null -w "%{http_code}")
  if [[ -n "$auth_header" ]]; then
    args+=(-H "$auth_header")
  fi
  curl "${args[@]}" "$url"
}

# ── Helper: wait for a URL to return 200 with bounded retries ─────────────────
wait_for_url() {
  local name="$1"
  local url="$2"
  local deadline=$((SECONDS + GATE_TIMEOUT_SECONDS))

  log "Waiting for ${name} at ${url} (timeout ${GATE_TIMEOUT_SECONDS}s)..."
  while [[ $SECONDS -lt $deadline ]]; do
    CODE=$(http_get "$url" 2>/dev/null || echo "000")
    if [[ "$CODE" == "200" ]]; then
      return 0
    fi
    sleep 3
  done
  return 1
}

# ── Helper: HTTP GET returning body + status code ─────────────────────────────
# Usage: http_get_body <url> [auth_header]
# Prints the response body to stdout and the HTTP status code to fd 3 via
# the global HTTP_STATUS variable.
HTTP_STATUS="000"
http_get_body() {
  local url="$1"
  local auth_header="${2:-}"
  local args=(-sS --max-time 15 -w "\n%{http_code}")
  if [[ -n "$auth_header" ]]; then
    args+=(-H "$auth_header")
  fi
  local raw
  raw=$(curl "${args[@]}" "$url" 2>/dev/null || printf '\n000')
  HTTP_STATUS="${raw##*$'\n'}"
  printf '%s' "${raw%$'\n'*}"
}

# ── Helper: assert identity fields in a JSON body ─────────────────────────────
# Usage: assert_identity <label> <json_body> <contract_id> <network>
# Fails the gate when a configured expected value does not match the response.
assert_identity() {
  local label="$1"
  local body="$2"
  local expected_contract="$3"
  local expected_network="$4"
  local ok=0

  if [[ -n "$expected_contract" ]]; then
    local actual_contract
    actual_contract=$(printf '%s' "$body" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    print('')
    sys.exit(0)
def find(o):
    if isinstance(o, dict):
        for k in ('contractId', 'contract_id', 'contract'):
            if k in o and isinstance(o[k], str):
                return o[k]
        for v in o.values():
            r = find(v)
            if r:
                return r
    elif isinstance(o, list):
        for v in o:
            r = find(v)
            if r:
                return r
    return ''
print(find(d))
" 2>/dev/null || echo "")
    if [[ "$actual_contract" == "$expected_contract" ]]; then
      pass "${label}: contractId identity matches (${expected_contract})"
    else
      fail "${label}: contractId mismatch — expected '${expected_contract}', got '${actual_contract:-<missing>}' (see ${MATRIX_REF})"
      ok=1
    fi
  fi

  if [[ -n "$expected_network" ]]; then
    local actual_network
    actual_network=$(printf '%s' "$body" | python3 -c "
import sys, json
try:
    d = json.load(sys.stdin)
except Exception:
    print('')
    sys.exit(0)
def find(o):
    if isinstance(o, dict):
        for k in ('network', 'chain', 'chainId'):
            if k in o and isinstance(o[k], str):
                return o[k]
        for v in o.values():
            r = find(v)
            if r:
                return r
    elif isinstance(o, list):
        for v in o:
            r = find(v)
            if r:
                return r
    return ''
print(find(d))
" 2>/dev/null || echo "")
    if [[ "$actual_network" == "$expected_network" ]]; then
      pass "${label}: network identity matches (${expected_network})"
    else
      fail "${label}: network mismatch — expected '${expected_network}', got '${actual_network:-<missing>}' (see ${MATRIX_REF})"
      ok=1
    fi
  fi

  return $ok
}

echo ""
log "========================================================"
log "  ELCARE-HUB Deployment Health Gate"
log "  Indexer : ${INDEXER_URL}"
log "  Frontend: ${FRONTEND_URL:-<not set>}"
log "  Matrix  : ${MATRIX_REF}"
log "========================================================"
echo ""

# ── Gate 1: Indexer liveness ──────────────────────────────────────────────────
log "Gate 1/6: Indexer liveness (/health)"
if wait_for_url "indexer" "${INDEXER_URL}/health"; then
  pass "Indexer /health returned 200"
else
  fail "Indexer /health did not return 200 within ${GATE_TIMEOUT_SECONDS}s"
fi

# ── Gate 2: Indexer readiness (database + sync lag) ──────────────────────────
log "Gate 2/6: Indexer readiness (/readyz)"
CODE=$(http_get "${INDEXER_URL}/readyz" 2>/dev/null || echo "000")
if [[ "$CODE" == "200" ]]; then
  pass "Indexer /readyz returned 200 (database and sync lag OK)"
else
  fail "Indexer /readyz returned ${CODE} (database or sync lag not ready)"
fi

# ── Gate 3: Database + Redis health (via /health details) ────────────────────
# Matrix row: GET /health/details — expected 200 (auth: Bearer token required).
log "Gate 3/6: Database and Redis health (via /health/details)"
AUTH_HEADER=""
if [[ -n "$HEALTH_DETAILS_TOKEN" ]]; then
  AUTH_HEADER="Authorization: Bearer ${HEALTH_DETAILS_TOKEN}"
fi
HEALTH_BODY=$(curl -sS --max-time 15 \
  ${AUTH_HEADER:+-H "$AUTH_HEADER"} \
  "${INDEXER_URL}/health/details" 2>/dev/null || echo "{}")

DB_STATUS=$(echo "$HEALTH_BODY" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('checks',{}).get('database',{}).get('status','unknown'))" 2>/dev/null || echo "unknown")
REDIS_STATUS=$(echo "$HEALTH_BODY" | python3 -c "import sys,json; d=json.load(sys.stdin); print(d.get('checks',{}).get('redis',{}).get('status','unknown'))" 2>/dev/null || echo "unknown")

if [[ "$DB_STATUS" == "ok" ]]; then
  pass "Database health: ok"
else
  fail "Database health: ${DB_STATUS} (check /health/details; auth required — see ${MATRIX_REF})"
fi

if [[ "$REDIS_STATUS" == "ok" ]]; then
  pass "Redis health: ok"
else
  fail "Redis health: ${REDIS_STATUS} (check /health/details; auth required — see ${MATRIX_REF})"
fi

# ── Gate 4: Indexer API schema reachable ─────────────────────────────────────
log "Gate 4/6: Indexer OpenAPI schema (/openapi.json)"
CODE=$(http_get "${INDEXER_URL}/openapi.json" 2>/dev/null || echo "000")
if [[ "$CODE" == "200" ]]; then
  pass "Indexer OpenAPI schema reachable"
else
  fail "Indexer OpenAPI schema returned ${CODE}"
fi

# ── Gate 5: Frontend startup ──────────────────────────────────────────────────
# Matrix rows: GET / (expected 200), GET /sitemap.xml (expected 200),
#              GET /robots.txt (expected 200) — all public, no auth.
log "Gate 5/6: Frontend startup"
if [[ -n "$FRONTEND_URL" ]]; then
  CODE=$(http_get "${FRONTEND_URL}" 2>/dev/null || echo "000")
  if [[ "$CODE" == "200" ]]; then
    pass "Frontend / returned 200"
  else
    fail "Frontend / returned ${CODE} (see ${MATRIX_REF})"
  fi

  CODE=$(http_get "${FRONTEND_URL}/sitemap.xml" 2>/dev/null || echo "000")
  if [[ "$CODE" == "200" ]]; then
    pass "Frontend /sitemap.xml returned 200"
  else
    fail "Frontend /sitemap.xml returned ${CODE} (see ${MATRIX_REF})"
  fi

  CODE=$(http_get "${FRONTEND_URL}/robots.txt" 2>/dev/null || echo "000")
  if [[ "$CODE" == "200" ]]; then
    pass "Frontend /robots.txt returned 200"
  else
    fail "Frontend /robots.txt returned ${CODE} (see ${MATRIX_REF})"
  fi
else
  log "  SKIP  FRONTEND_URL not set — skipping frontend gate"
  REPORT_LINES+=("  SKIP  Frontend (FRONTEND_URL not set)")
fi

# ── Gate 6: Smoke — read listings API ────────────────────────────────────────
# Matrix row: GET /listings — expected 200, identity: contractId + network.
log "Gate 6/6: API smoke test (GET /listings)"
LISTINGS_URL="${INDEXER_URL}/listings?limit=1"
if [[ -n "$SMOKE_CONTRACT_ID" ]]; then
  LISTINGS_URL="${LISTINGS_URL}&contractId=${SMOKE_CONTRACT_ID}"
fi
LISTINGS_BODY=$(http_get_body "$LISTINGS_URL")
CODE="$HTTP_STATUS"
if [[ "$CODE" == "200" ]]; then
  pass "GET /listings returned 200"
  assert_identity "GET /listings" "$LISTINGS_BODY" "$SMOKE_CONTRACT_ID" "$SMOKE_NETWORK" || true
else
  fail "GET /listings returned ${CODE} (see ${MATRIX_REF})"
fi

# ── Gate 7: Smoke — auction detail ────────────────────────────────────────────
# Matrix row: GET /auctions/:id — expected 200, identity: contractId + network.
log "Gate 7/9: API smoke test (GET /auctions/:id)"
if [[ -n "$SMOKE_AUCTION_ID" ]]; then
  AUCTION_BODY=$(http_get_body "${INDEXER_URL}/auctions/${SMOKE_AUCTION_ID}")
  CODE="$HTTP_STATUS"
  if [[ "$CODE" == "200" ]]; then
    pass "GET /auctions/${SMOKE_AUCTION_ID} returned 200"
    assert_identity "GET /auctions/:id" "$AUCTION_BODY" "$SMOKE_CONTRACT_ID" "$SMOKE_NETWORK" || true
  else
    fail "GET /auctions/${SMOKE_AUCTION_ID} returned ${CODE} (see ${MATRIX_REF})"
  fi
else
  log "  SKIP  SMOKE_AUCTION_ID not set — skipping auction detail gate"
  REPORT_LINES+=("  SKIP  Auction detail (SMOKE_AUCTION_ID not set)")
fi

# ── Gate 8: Smoke — collection detail ─────────────────────────────────────────
# Matrix row: GET /collections/:id — expected 200, identity: contractId + network.
log "Gate 8/9: API smoke test (GET /collections/:id)"
if [[ -n "$SMOKE_COLLECTION_ID" ]]; then
  COLLECTION_BODY=$(http_get_body "${INDEXER_URL}/collections/${SMOKE_COLLECTION_ID}")
  CODE="$HTTP_STATUS"
  if [[ "$CODE" == "200" ]]; then
    pass "GET /collections/${SMOKE_COLLECTION_ID} returned 200"
    assert_identity "GET /collections/:id" "$COLLECTION_BODY" "$SMOKE_CONTRACT_ID" "$SMOKE_NETWORK" || true
  else
    fail "GET /collections/${SMOKE_COLLECTION_ID} returned ${CODE} (see ${MATRIX_REF})"
  fi
else
  log "  SKIP  SMOKE_COLLECTION_ID not set — skipping collection detail gate"
  REPORT_LINES+=("  SKIP  Collection detail (SMOKE_COLLECTION_ID not set)")
fi

# ── Gate 9: Smoke — transaction lookup ────────────────────────────────────────
# Matrix row: GET /transactions/:hash — expected 200, identity: contractId + network.
log "Gate 9/9: API smoke test (GET /transactions/:hash)"
if [[ -n "$SMOKE_TX_HASH" ]]; then
  TX_BODY=$(http_get_body "${INDEXER_URL}/transactions/${SMOKE_TX_HASH}")
  CODE="$HTTP_STATUS"
  if [[ "$CODE" == "200" ]]; then
    pass "GET /transactions/${SMOKE_TX_HASH} returned 200"
    assert_identity "GET /transactions/:hash" "$TX_BODY" "$SMOKE_CONTRACT_ID" "$SMOKE_NETWORK" || true
  else
    fail "GET /transactions/${SMOKE_TX_HASH} returned ${CODE} (see ${MATRIX_REF})"
  fi
else
  log "  SKIP  SMOKE_TX_HASH not set — skipping transaction lookup gate"
  REPORT_LINES+=("  SKIP  Transaction lookup (SMOKE_TX_HASH not set)")
fi

# ── Summary ───────────────────────────────────────────────────────────────────
echo ""
log "========================================================"
log "  Health Gate Report — $(ts)"
log "  Matrix: ${MATRIX_REF}"
log "  Passed: ${CHECKS_PASSED}  Failed: ${CHECKS_FAILED}"
log "========================================================"
for line in "${REPORT_LINES[@]}"; do
  echo "$line"
done
echo ""

if [[ $CHECKS_FAILED -gt 0 ]]; then
  log "DEPLOYMENT BLOCKED — ${CHECKS_FAILED} gate(s) failed. See rollback procedure in this script and the Post-Deploy Smoke Route Matrix (${MATRIX_REF})."
  exit 1
fi

log "All gates passed. Deployment may proceed."
exit 0
