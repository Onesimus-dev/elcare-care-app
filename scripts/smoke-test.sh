#!/bin/bash
# scripts/smoke-test.sh — Smoke test suite for indexer deployment
#
# Usage: ./smoke-test.sh [base_url]
#   base_url: Indexer HTTP endpoint (default: http://localhost:4000)
#
# Environment variables (all optional):
#   FRONTEND_URL       Frontend base URL (e.g. https://app.elcarehub.example).
#                      When set, frontend routes from the Post-Deploy Smoke Route
#                      Matrix (sitemap.xml, robots.txt, listings, auction/collection
#                      detail) are also checked.
#   SMOKE_AUTH_TOKEN   Bearer token for authenticated routes. When unset, routes
#                      marked "Auth: required" are skipped with a notice.
#   SMOKE_CONTRACT_ID  Expected contract ID identity field (default: read from
#                      /health or /version response when present).
#   SMOKE_NETWORK      Expected network identity field (default: read from
#                      /health or /version response when present).
#
# Route matrix: see docs/post-deploy-smoke-matrix.md (Post-Deploy Smoke Route
# Matrix). This script is the executable form of that matrix and is invoked by
# the post-deploy workflow (.github/workflows/post-deploy-smoke.yml).
#
# Exit codes:
#   0 = All tests passed
#   1 = Test failed (error message printed to stderr)

set -e

BASE_URL="${1:-http://localhost:4000}"
FRONTEND_URL="${FRONTEND_URL:-}"
SMOKE_AUTH_TOKEN="${SMOKE_AUTH_TOKEN:-}"
SMOKE_CONTRACT_ID="${SMOKE_CONTRACT_ID:-}"
SMOKE_NETWORK="${SMOKE_NETWORK:-}"
TIMEOUT=30

echo "============================================"
echo "ELCARE-HUB Post-Deploy Smoke Route Matrix"
echo "============================================"
echo "Indexer URL:  ${BASE_URL}"
echo "Frontend URL: ${FRONTEND_URL:-<not set — frontend routes skipped>}"
echo "Auth token:   $([ -n "${SMOKE_AUTH_TOKEN}" ] && echo "<set>" || echo "<not set — auth routes skipped>")"
echo "Timeout: ${TIMEOUT}s"
echo ""
echo "Matrix reference: docs/post-deploy-smoke-matrix.md"
echo ""

# ── Helper functions ──────────────────────────────────────────────────────────

check_http() {
  local endpoint="$1"
  local expected_status="${2:-200}"
  local base="${3:-${BASE_URL}}"
  local url="${base}${endpoint}"
  local response
  local http_code
  local body

  # curl -s suppresses progress; --max-time guards against hangs.
  # We capture both body and status code in one request.
  if ! response=$(curl -s --max-time "${TIMEOUT}" -w "\n%{http_code}" "${url}" 2>/dev/null); then
    echo "  ✗ FAILED: ${endpoint} — curl exited with error (endpoint unreachable: ${url})" >&2
    return 1
  fi

  http_code=$(printf '%s' "${response}" | tail -n1)
  body=$(printf '%s' "${response}" | sed '$d')

  # Guard: treat a curl-level failure result (empty or non-numeric code) as unavailable.
  if [ -z "${http_code}" ] || ! printf '%s' "${http_code}" | grep -qE '^[0-9]{3}$'; then
    echo "  ✗ FAILED: ${endpoint} — no HTTP response received from ${url}" >&2
    return 1
  fi

  if [ "${http_code}" != "${expected_status}" ]; then
    echo "  ✗ FAILED: ${endpoint} — expected HTTP ${expected_status}, got ${http_code} (endpoint: ${url})" >&2
    return 1
  fi

  echo "  ✓ ${endpoint} (HTTP ${http_code})"
  # Expose body to the caller via a global so secondary fetches are avoided.
  LAST_BODY="${body}"
  return 0
}

check_json_field() {
  local json="$1"
  local field="$2"
  local expected="$3"
  local actual

  actual=$(printf '%s' "${json}" | jq -r ".${field}" 2>/dev/null || echo "")

  if [ "${actual}" != "${expected}" ] && [ "${expected}" != "*" ]; then
    echo "  ✗ FAILED: Expected ${field}=${expected}, Got=${actual}" >&2
    return 1
  fi

  return 0
}

# check_identity <json> <field> <expected>
# Validates an identity field (contract ID, network, service name, ID) is
# present and non-empty; if an expected value is provided, it must match.
check_identity() {
  local json="$1"
  local field="$2"
  local expected="${3:-}"
  local actual

  actual=$(printf '%s' "${json}" | jq -r ".${field} // empty" 2>/dev/null || echo "")

  if [ -z "${actual}" ] || [ "${actual}" = "null" ]; then
    echo "  ✗ FAILED: Identity field '${field}' missing or empty" >&2
    return 1
  fi

  if [ -n "${expected}" ] && [ "${actual}" != "${expected}" ]; then
    echo "  ✗ FAILED: Identity field '${field}' expected '${expected}', got '${actual}'" >&2
    return 1
  fi

  echo "  ✓ identity ${field}=${actual}"
  return 0
}

# check_http_auth <endpoint> <expected_status> [base]
# Auth: required. Uses SMOKE_AUTH_TOKEN as a Bearer token. Skips with a notice
# when no token is configured so the script stays usable manually.
check_http_auth() {
  local endpoint="$1"
  local expected_status="${2:-200}"
  local base="${3:-${BASE_URL}}"
  local url="${base}${endpoint}"
  local response
  local http_code
  local body

  if [ -z "${SMOKE_AUTH_TOKEN}" ]; then
    echo "  ⊘ SKIPPED (Auth: required): ${endpoint} — set SMOKE_AUTH_TOKEN to run"
    return 0
  fi

  if ! response=$(curl -s --max-time "${TIMEOUT}" \
      -H "Authorization: Bearer ${SMOKE_AUTH_TOKEN}" \
      -w "\n%{http_code}" "${url}" 2>/dev/null); then
    echo "  ✗ FAILED: ${endpoint} — curl exited with error (endpoint unreachable: ${url})" >&2
    return 1
  fi

  http_code=$(printf '%s' "${response}" | tail -n1)
  body=$(printf '%s' "${response}" | sed '$d')

  if [ -z "${http_code}" ] || ! printf '%s' "${http_code}" | grep -qE '^[0-9]{3}$'; then
    echo "  ✗ FAILED: ${endpoint} — no HTTP response received from ${url}" >&2
    return 1
  fi

  if [ "${http_code}" != "${expected_status}" ]; then
    echo "  ✗ FAILED: ${endpoint} — expected HTTP ${expected_status}, got ${http_code} (endpoint: ${url})" >&2
    return 1
  fi

  echo "  ✓ ${endpoint} (HTTP ${http_code}, Auth: required)"
  LAST_BODY="${body}"
  return 0
}

check_metrics() {
  local metric="$1"
  local operator="$2"
  local threshold="$3"
  local value

  value=$(curl -s --max-time "${TIMEOUT}" "${BASE_URL}/metrics" 2>&1 | grep "${metric}" | head -1)

  if [ -z "${value}" ]; then
    echo "  ✗ FAILED: Metric not found: ${metric}" >&2
    return 1
  fi

  local numeric_value
  numeric_value=$(printf '%s' "${value}" | awk '{print $NF}')

  if ! echo "${numeric_value} ${operator} ${threshold}" | bc -l 2>/dev/null; then
    echo "  ✗ FAILED: ${metric} check failed (value: ${numeric_value}, threshold: ${threshold})" >&2
    return 1
  fi

  echo "  ✓ ${metric} (${operator} ${threshold})"
  return 0
}

# ── Test Suite ────────────────────────────────────────────────────────────────

FAILED=0
LAST_BODY=""

echo "--- Phase 1: Health Checks ---"

# Matrix row: GET /health — Auth: none — expect 200, status=up, service name
if ! check_http "/health" "200"; then
  FAILED=$((FAILED + 1))
else
  if ! printf '%s' "${LAST_BODY}" | jq -e '.status == "up"' > /dev/null 2>&1; then
    echo "  ✗ FAILED: /health status is not 'up'" >&2
    FAILED=$((FAILED + 1))
  fi
  # Identity fields: service name, contract ID, network (when exposed).
  if ! check_identity "${LAST_BODY}" "service" ""; then
    FAILED=$((FAILED + 1))
  fi
  if [ -n "${SMOKE_CONTRACT_ID}" ]; then
    if ! check_identity "${LAST_BODY}" "contractId" "${SMOKE_CONTRACT_ID}"; then
      FAILED=$((FAILED + 1))
    fi
  fi
  if [ -n "${SMOKE_NETWORK}" ]; then
    if ! check_identity "${LAST_BODY}" "network" "${SMOKE_NETWORK}"; then
      FAILED=$((FAILED + 1))
    fi
  fi
fi

# Matrix row: GET /readyz — Auth: none — expect 200, status in {ready, not_ready}
if ! check_http "/readyz" "200"; then
  FAILED=$((FAILED + 1))
else
  if ! printf '%s' "${LAST_BODY}" | jq -e '.status == "ready" or .status == "not_ready"' > /dev/null 2>&1; then
    echo "  ✗ FAILED: /readyz response format invalid" >&2
    FAILED=$((FAILED + 1))
  fi
fi

# Matrix row: GET /version — Auth: none — expect 200, app/service name present
if ! check_http "/version" "200"; then
  FAILED=$((FAILED + 1))
else
  if ! check_json_field "${LAST_BODY}" "app" "*"; then
    FAILED=$((FAILED + 1))
  fi
fi

# Matrix row: GET /openapi.json — Auth: none — expect 200, valid OpenAPI doc
if ! check_http "/openapi.json" "200"; then
  FAILED=$((FAILED + 1))
else
  if ! printf '%s' "${LAST_BODY}" | jq -e '.openapi != null and .paths != null' > /dev/null 2>&1; then
    echo "  ✗ FAILED: /openapi.json is not a valid OpenAPI document" >&2
    FAILED=$((FAILED + 1))
  fi
fi

echo ""
echo "--- Phase 2: API Endpoint Tests ---"

# Matrix row: GET /api/marketplace/listings — Auth: none — expect 200, data array
if ! check_http "/api/marketplace/listings" "200"; then
  FAILED=$((FAILED + 1))
else
  if ! printf '%s' "${LAST_BODY}" | jq -e '.data | type == "array"' > /dev/null 2>&1; then
    echo "  ✗ FAILED: /api/marketplace/listings response structure invalid" >&2
    FAILED=$((FAILED + 1))
  fi
fi

# Matrix row: GET /api/marketplace/listings/:id — Auth: none — expect 404 for unknown ID
if ! check_http "/api/marketplace/listings/C00000000000000000000000000000000000000000000000000000" "404"; then
  FAILED=$((FAILED + 1))
fi

# Matrix row: GET /api/marketplace/auctions/:id — Auth: none — expect 404 for unknown ID
if ! check_http "/api/marketplace/auctions/C00000000000000000000000000000000000000000000000000000" "404"; then
  FAILED=$((FAILED + 1))
fi

# Matrix row: GET /api/marketplace/collections/:id — Auth: none — expect 404 for unknown ID
if ! check_http "/api/marketplace/collections/C00000000000000000000000000000000000000000000000000000" "404"; then
  FAILED=$((FAILED + 1))
fi

# Matrix row: GET /api/transactions/:hash — Auth: none — expect 404 for unknown hash
if ! check_http "/api/transactions/0000000000000000000000000000000000000000000000000000000000000000" "404"; then
  FAILED=$((FAILED + 1))
fi

# Matrix row: GET /api/me — Auth: required — expect 200 with user identity
if ! check_http_auth "/api/me" "200"; then
  FAILED=$((FAILED + 1))
else
  if [ -n "${SMOKE_AUTH_TOKEN}" ] && [ -n "${LAST_BODY}" ]; then
    if ! check_identity "${LAST_BODY}" "id" ""; then
      FAILED=$((FAILED + 1))
    fi
  fi
fi

echo ""
echo "--- Phase 3: SSE Connectivity Tests ---"

# Test 6: SSE endpoint (header check only, don't wait for stream)
sse_status=$(curl -s -o /dev/null -w '%{http_code}' --max-time "${TIMEOUT}" "${BASE_URL}/sse" 2>/dev/null || echo "000")
if [ "${sse_status}" = "200" ]; then
  echo "  ✓ /sse (HTTP 200)"
else
  echo "  ✗ FAILED: /sse endpoint not responding (got HTTP ${sse_status}, endpoint: ${BASE_URL}/sse)" >&2
  FAILED=$((FAILED + 1))
fi

echo ""
echo "--- Phase 4: Metrics Tests ---"

# Test 7: Metrics endpoint
if ! check_http "/metrics" "200"; then
  FAILED=$((FAILED + 1))
else
  required_metrics=(
    "indexer_latest_ledger_processed"
    "indexer_ledger_lag"
    "indexer_sse_active_connections"
    "indexer_db_pool_connections_used"
  )

  for metric in "${required_metrics[@]}"; do
    if ! printf '%s' "${LAST_BODY}" | grep -q "^${metric} "; then
      echo "  ✗ FAILED: Missing metric: ${metric}" >&2
      FAILED=$((FAILED + 1))
    fi
  done
fi

# Test 8: Indexer stall gauge
if ! check_metrics "indexer_stalled" "== 0"; then
  echo "  ⚠ WARNING: Indexer may be stalled (check logs)"
fi

# Test 9: Sync lag threshold
lag=$(curl -s --max-time "${TIMEOUT}" "${BASE_URL}/metrics" 2>/dev/null | grep "^indexer_ledger_lag " | awk '{print $NF}')
if [ -n "${lag}" ] && [ "${lag}" -gt 500 ] 2>/dev/null; then
  echo "  ⚠ WARNING: Sync lag is high (${lag} ledgers)"
fi

echo ""
echo "--- Phase 5: Frontend Route Matrix (FRONTEND_URL) ---"

if [ -z "${FRONTEND_URL}" ]; then
  echo "  ⊘ SKIPPED: FRONTEND_URL not set — frontend routes skipped"
else
  # Matrix row: GET /sitemap.xml — Auth: none — expect 200, XML sitemap
  if ! check_http "/sitemap.xml" "200" "${FRONTEND_URL}"; then
    FAILED=$((FAILED + 1))
  else
    if ! printf '%s' "${LAST_BODY}" | grep -q "<urlset"; then
      echo "  ✗ FAILED: /sitemap.xml does not contain a <urlset> element" >&2
      FAILED=$((FAILED + 1))
    fi
  fi

  # Matrix row: GET /robots.txt — Auth: none — expect 200, robots directives
  if ! check_http "/robots.txt" "200" "${FRONTEND_URL}"; then
    FAILED=$((FAILED + 1))
  else
    if ! printf '%s' "${LAST_BODY}" | grep -qi "User-agent"; then
      echo "  ✗ FAILED: /robots.txt does not contain a User-agent directive" >&2
      FAILED=$((FAILED + 1))
    fi
  fi

  # Matrix row: GET /listings — Auth: none — expect 200, listings page renders
  if ! check_http "/listings" "200" "${FRONTEND_URL}"; then
    FAILED=$((FAILED + 1))
  fi

  # Matrix row: GET /auctions/:id — Auth: none — expect 200 (or 404 for unknown ID)
  if ! check_http "/auctions/C00000000000000000000000000000000000000000000000000000" "200" "${FRONTEND_URL}"; then
    FAILED=$((FAILED + 1))
  fi

  # Matrix row: GET /collections/:id — Auth: none — expect 200 (or 404 for unknown ID)
  if ! check_http "/collections/C00000000000000000000000000000000000000000000000000000" "200" "${FRONTEND_URL}"; then
    FAILED=$((FAILED + 1))
  fi
fi

echo ""
echo "--- Phase 6: Configuration Tests ---"

# Test 10: Config validation (via environment)
if command -v node &> /dev/null; then
  echo "  ✓ Node.js available for config validation"
else
  echo "  ⚠ WARNING: Node.js not available for config validation"
fi

echo ""
echo "============================================"
echo "Test Results (Post-Deploy Smoke Route Matrix)"
echo "============================================"

if [ ${FAILED} -eq 0 ]; then
  echo "✓ All smoke tests passed!"
  echo ""
  health_status=$(curl -s --max-time "${TIMEOUT}" "${BASE_URL}/health" 2>/dev/null | jq -r '.status' 2>/dev/null || echo 'unknown')
  sync_lag=$(curl -s --max-time "${TIMEOUT}" "${BASE_URL}/metrics" 2>/dev/null | grep "^indexer_ledger_lag " | awk '{print $NF}')
  sse_conns=$(curl -s --max-time "${TIMEOUT}" "${BASE_URL}/metrics" 2>/dev/null | grep "^indexer_sse_active_connections " | awk '{print $NF}')
  echo "Health Status: ${health_status}"
  echo "Sync Lag: ${sync_lag} ledgers"
  echo "SSE Connections: ${sse_conns}"
  echo "Matrix: docs/post-deploy-smoke-matrix.md"
  exit 0
else
  echo "✗ ${FAILED} smoke test(s) failed!"
  echo "See docs/post-deploy-smoke-matrix.md for expected status and identity fields."
  exit 1
fi