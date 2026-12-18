#!/usr/bin/env bash
# compare-cache-vs-db.sh — READ-ONLY stale-cache diagnostic (Issue #1060, #1218)
#
# Compares the Redis-cached response for one listing or auction against the
# PostgreSQL row. Only the identifier, status, updatedAtLedger, and updatedAt
# are compared.
#
# This script is the evidence-preserving verification step of the cache
# invalidation incident checklist. Run it BEFORE any broad invalidation so the
# incident record captures the cache key, TTL, sync ledger, and both rows.
# See docs/runbooks/stale-cache-diagnostic.md for the full investigation flow,
# the Redis key patterns, and the resynchronization sequence.
#
# READ-ONLY GUARANTEES
#   Redis:      only GET, TTL, and EXISTS are issued.
#   PostgreSQL: the session runs with default_transaction_read_only=on, and
#               only a SELECT is issued.
#   HTTP:       none. The script reads Redis directly, so it does not prime
#               or refresh the cache.
#   Output:     ids, status, ledger numbers, and timestamps only. No wallet
#               addresses, metadata, or connection strings are printed.
#
# Usage:
#   REDIS_URL=redis://localhost:6379 \
#   DATABASE_URL=postgresql://... \
#   scripts/diagnostics/compare-cache-vs-db.sh listing 42
#
#   scripts/diagnostics/compare-cache-vs-db.sh auction 7
#
# Exit codes: 0 = match or no cache entry, 1 = mismatch (stale), 2 = usage/tool error
#
# References:
#   Runbook:     docs/runbooks/stale-cache-diagnostic.md
#   Key registry: docs/runbooks/stale-cache-diagnostic.md#redis-key-patterns
#   Tests:       indexer/src/__tests__/cache-invalidation.test.ts
=======

set -euo pipefail

usage() { echo "usage: $0 <listing|auction> <numeric id>" >&2; exit 2; }

KIND="${1:-}"; ID="${2:-}"
[[ "$ID" =~ ^[0-9]+$ ]] || usage
case "$KIND" in
  listing) PATH_SEG="listings"; TABLE='"Listing"'; ID_COL='"listingId"' ;;
  auction) PATH_SEG="auctions"; TABLE='"Auction"'; ID_COL='"auctionId"' ;;
  *) usage ;;
esac

for bin in redis-cli psql jq; do
  command -v "$bin" >/dev/null || { echo "missing required tool: $bin" >&2; exit 2; }
done
: "${REDIS_URL:?REDIS_URL must be set}"
: "${DATABASE_URL:?DATABASE_URL must be set}"

# Exact key written by cacheMiddleware for a query-string-free detail request,
# and the same key the poller invalidates (indexer/src/poller.ts).
# Key registry: docs/runbooks/stale-cache-diagnostic.md#redis-key-patterns
CACHE_KEY="cache:/${PATH_SEG}/${ID}"

# ── Redis (read-only) ─────────────────────────────────────────────────────────
EXISTS=$(redis-cli -u "$REDIS_URL" --no-auth-warning EXISTS "$CACHE_KEY")
if [[ "$EXISTS" != "1" ]]; then
  echo "cache_key=${CACHE_KEY} present=false"
  echo "RESULT: no cache entry. Reads go to PostgreSQL, so they cannot be stale."
  exit 0
fi
TTL=$(redis-cli -u "$REDIS_URL" --no-auth-warning TTL "$CACHE_KEY")
CACHED_JSON=$(redis-cli -u "$REDIS_URL" --no-auth-warning --raw GET "$CACHE_KEY")

ID_FIELD="${ID_COL//\"/}"
CACHE_ROW=$(jq -r --arg f "$ID_FIELD" \
  '[(.[$f]|tostring), .status, (.updatedAtLedger|tostring), .updatedAt] | @tsv' \
  <<<"$CACHED_JSON")

# ── PostgreSQL (read-only session) ────────────────────────────────────────────
DB_ROW=$(PGOPTIONS='-c default_transaction_read_only=on' \
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -At -F $'\t' -c \
  "SELECT ${ID_COL}::text, status::text, \"updatedAtLedger\"::text,
          to_char(\"updatedAt\", 'YYYY-MM-DD\"T\"HH24:MI:SS.MS\"Z\"')
     FROM ${TABLE} WHERE ${ID_COL} = ${ID};")

SYNC_LEDGER=$(PGOPTIONS='-c default_transaction_read_only=on' \
  psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -At -c \
  'SELECT "lastLedger" FROM "SyncState" WHERE id = 1;')

printf 'cache_key=%s present=true ttl_seconds=%s sync_last_ledger=%s\n' "$CACHE_KEY" "$TTL" "${SYNC_LEDGER:-unknown}"
printf '%-8s %-12s %-12s %-18s %s\n' source id status updatedAtLedger updatedAt
printf '%-8s %s\n' redis "$(tr '\t' ' ' <<<"$CACHE_ROW")"
printf '%-8s %s\n' postgres "$(tr '\t' ' ' <<<"${DB_ROW:-<row not found>}")"

if [[ "$CACHE_ROW" == "$DB_ROW" ]]; then
  echo "RESULT: MATCH"
  echo "CLASSIFICATION: cache and database agree. If the API still shows incorrect state, suspect RPC delay or a stale database projection upstream of this row."
  exit 0
fi

# Mismatch: distinguish stale cache from stale database projection / RPC delay.
CACHE_LEDGER=$(cut -f3 <<<"$CACHE_ROW")
DB_LEDGER=$(cut -f3 <<<"${DB_ROW:-}")
echo "RESULT: MISMATCH"
if [[ -n "$DB_LEDGER" && -n "$SYNC_LEDGER" && "$DB_LEDGER" =~ ^[0-9]+$ && "$SYNC_LEDGER" =~ ^[0-9]+$ && "$DB_LEDGER" -lt "$SYNC_LEDGER" ]]; then
  echo "CLASSIFICATION: stale database projection (db updatedAtLedger=${DB_LEDGER} < sync_last_ledger=${SYNC_LEDGER}). Do not invalidate the cache; wait for the indexer to catch up or resync per the runbook."
elif [[ -n "$CACHE_LEDGER" && -n "$DB_LEDGER" && "$CACHE_LEDGER" =~ ^[0-9]+$ && "$DB_LEDGER" =~ ^[0-9]+$ && "$CACHE_LEDGER" -lt "$DB_LEDGER" ]]; then
  echo "CLASSIFICATION: stale cache (cache updatedAtLedger=${CACHE_LEDGER} < db updatedAtLedger=${DB_LEDGER}). Cache is stale for up to ${TTL}s more. See docs/runbooks/stale-cache-diagnostic.md step 4."
else
  echo "CLASSIFICATION: indeterminate mismatch (cache updatedAtLedger=${CACHE_LEDGER:-unknown}, db updatedAtLedger=${DB_LEDGER:-unknown}, sync_last_ledger=${SYNC_LEDGER:-unknown}). Check for RPC delay before invalidating; see docs/runbooks/stale-cache-diagnostic.md."
fi
exit 1
