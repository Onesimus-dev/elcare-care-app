# Search Query Limits & Behavior Guide

> **Issue #1258** · **Audience:** API consumers, frontend developers, and indexer operators.  
> **Source of truth:** `indexer/src/api/query-schemas.ts` (`listingsQuerySchema`, `searchQuerySchema`), `indexer/src/api/routes.ts` (`GET /listings`, `GET /search`, `sanitiseTsQuery`), `indexer/src/api/query-cost.ts`, `indexer/src/api/rate-limit-middleware.ts`, `indexer/src/stellar-address.ts`, `indexer/prisma/migrations/20260725000000_add_full_text_search/migration.sql`, `indexer/src/__tests__/search.test.ts`, and `indexer/src/__tests__/query-validation.test.ts`.

Related: [API Quick Reference](./api-quick-reference.md) · [GET Pagination Defaults](../../indexer/docs/pagination-defaults.md) · [400 and 429 Response Examples](../../indexer/docs/error-response-examples.md)

---

## 1. Search endpoints at a glance

The indexer exposes two public search surfaces:

| Endpoint | Scope | Query param | Rate limit tier | HTTP cache |
|---|---|---|---|---|
| `GET /listings?search=…` | Listings only (combinable with price, status, collection, artist, owner, token, sort, pagination) | `search` (optional) | `light` (`RATE_LIMIT_LIGHT`, default `200`/min) | 10 s (`TTL.LISTINGS_LIST`) |
| `GET /search?q=…` | Cross-entity (`listings`, `auctions`, `collections`) | `q` (**required**, min 1 char) | `medium` (`RATE_LIMIT_MEDIUM`, default `100`/min) | None (`Vary: Accept-Encoding`) |

---

## 2. User-facing query limits & behavior

| Dimension | `GET /listings?search=…` | `GET /search?q=…` |
|---|---|---|
| **Minimum query length** | Optional. Empty `search=` is treated as no search filter. `1–2` chars use case-insensitive substring (`ILIKE`); **`≥ 3` chars** use PostgreSQL full-text search (`FTS`). | **1 character required** (`z.string().min(1)`). Missing or empty `q=` returns `400 BAD_REQUEST`. `1–2` chars use `ILIKE`; **`≥ 3` chars** use FTS on listings & collections (auctions always use `ILIKE`). |
| **Maximum query length** | No schema-level character cap (`z.string().optional()`). Bounded operationally by HTTP URL limits and query-cost / timeout budgets. | No schema-level character cap (`z.string().min(1)`). Bounded operationally by HTTP URL limits and query-cost / timeout budgets. |
| **Allowed characters & sanitization** | Any UTF-8 string is accepted and passed as a bound SQL parameter (`$1` or Prisma bind) — never interpolated into SQL. On FTS (`≥ 3` chars), `sanitiseTsQuery` replaces tsquery operator characters `[&\|!:<>()]` with spaces before calling `plainto_tsquery('english', $1)`. | Same sanitization pipeline (`sanitiseTsQuery` + bound `$1` for FTS; parameterized Prisma `contains` for `ILIKE`). |
| **Wildcards & operators** | **Not supported** as user syntax. On FTS (`≥ 3` chars), `plainto_tsquery('english', $1)` strips punctuation (`*`, `?`, `'`, `"`, `%`, `_`) and joins surviving stemmed lexemes with `AND` (`&`). Prefix matching (`:*`) and boolean `OR`/`NOT` are not exposed. | Same as `GET /listings`. Auctions always run `ILIKE` substring matching; do not rely on `%` or `_` as intentional wildcards. |
| **Entity type filter** | Listings only (`collection` filter accepts a single address or repeated `?collection=a&collection=b`). | `types`: comma-separated subset of `listings`, `auctions`, `collections` (default: all three). Unknown values return `400 BAD_REQUEST`. |
| **Pagination limit** | `limit`: integer `0–100`, default **`20`** (`> 100` or `< 0` → `400`). `offset`: integer `0–10_000`, default **`0`** (`> 10_000` or `< 0` → `400`). Cursor params: `cursor` (max 512 chars), `cursor_ledger` (`≥ 0`), `cursor_direction` (`desc` default \| `asc`). | `limit`: integer `0–50` **per entity type**, default **`10`** (`> 50` or `< 0` → `400`). No `offset` or cursor pagination; use `GET /listings?search=…` for multi-page listing searches. |
| **Sort fields** | `sort` enum: `newest` (default), `oldest`, `price-low`, `price-high`, `recently-sold` (implicitly scopes `status=Sold` when `status` is omitted). Unknown values → `400`. **When `search` ≥ 3 chars (FTS):** primary order is always relevance (`_rank DESC`), and `sort` acts as the secondary tie-breaker (`price ASC/DESC` for price sorts, `updatedAtLedger ASC/DESC` otherwise). Combining `cursor_ledger` with `sort=price-low` or `sort=price-high` is rejected with `400`. | Fixed (no `sort` param). FTS listings: `_rank DESC, updatedAtLedger DESC`. `ILIKE` listings: `updatedAtLedger DESC`. Auctions: `updatedAtLedger DESC`. FTS collections: `_rank DESC, deployedAtLedger DESC`. `ILIKE` collections: `deployedAtLedger DESC`. |
| **No-result behavior** | Returns **`200 OK`** with `{"listings": [], "total": 0}` and `X-Total-Count: 0`, `X-Next-Cursor: ""`. (Never `404`.) Queries consisting solely of stripped operators (e.g. `&&&`) or English stop words (e.g. `the`) also return `200 OK` with empty results. | Returns **`200 OK`** with `{"query": "<q>", …}` containing only the requested entity buckets, each as `{"items": [], "total": 0}`. (Never `404`.) |

---

## 3. Operator-facing indexing, cost & complexity table

| Aspect | Implementation detail | Operational control / env var |
|---|---|---|
| **FTS threshold** | `FTS_MIN_LENGTH = 3` (`indexer/src/api/routes.ts`) | Compile-time constant |
| **Listing `searchVector` weights** | Trigger `listing_search_vector_trigger` on `Listing`: `title` (`english`, weight **A** `1.0`), `artistName` (`english`, weight **B** `0.4`), `description` (`english`, weight **C** `0.2`), `collection` (`simple`, weight **D** `0.1`). GIN index: `Listing_searchVector_idx`. Note: `artist` (`G…`) is **not** in `searchVector`. | PostgreSQL migration `20260725000000_add_full_text_search` |
| **Collection `searchVector` weights** | Trigger `collection_search_vector_trigger` on `Collection`: `name` (`english`, weight **A**), `symbol` (`simple`, weight **B**), `contractAddress` (`simple`, weight **D**). GIN index: `Collection_searchVector_idx`. Note: `creator` (`G…`) is **not** in `searchVector`. | Same migration |
| **Auction search path** | No `searchVector`. Always queries `creator` and `collection` via case-insensitive Prisma `contains` (`ILIKE`). | `GET /search` only |
| **Ranking formula** | `ts_rank_cd("searchVector", plainto_tsquery('english', $1), 1) AS "_rank"`. Cover-density ranking with normalization flag `1` divides by $1 + \log(\text{document length})$ to prevent long descriptions from dominating short titles. | Built into raw SQL queries |
| **Query cost guard** | Runs before DB execution via `queryCostGuard()` (`indexer/src/api/query-cost.ts`). Over-budget queries fail fast with **`400 QUERY_TOO_EXPENSIVE`**. Cache hits on `GET /listings` incur cost `0`. | `QUERY_COST_BUDGET_PUBLIC` (`60`), `QUERY_COST_BUDGET_OPERATOR` (`200`), `QUERY_COST_FTS_SEARCH` (`25`), `QUERY_COST_ILIKE_SEARCH` (`10`), `QUERY_COST_CROSS_ENTITY` (`15` per extra type beyond 1), `QUERY_COST_MEDIUM_PAGE` (`10` for `limit > 50`), `QUERY_COST_DEEP_OFFSET` (`15` for `offset > 1000`), `QUERY_COST_PRICE_RANGE` (`5`), `QUERY_COST_MULTI_FILTER` (`5` for `≥ 3` filters), `QUERY_COST_SORT` (`5`) |
| **Budget interaction note** | On `GET /search`, `queryCostGuard()` runs before `validateQuery(searchQuerySchema)`: omitting `types` evaluates `entityTypeCount = 1` (FTS cost `25`), whereas explicitly passing `types=listings,auctions,collections` evaluates `entityTypeCount = 3` (FTS cost `25 + 15 × 2 = 55`, still within the public budget of `60`). On `GET /listings`, combining FTS (`25`) + `limit=100` (`10`) + `offset=2000` (`15`) + `minPrice`/`maxPrice` (`5`) + `sort` (`5`) + 3 filters (`5`) = `65` → rejected with `400 QUERY_TOO_EXPENSIVE` unless the caller reduces `limit`, switches to cursor pagination, or narrows filters. | Inspect live weights at `GET /admin/query-cost` (operator token required) |
| **Rate limiting** | `GET /listings` uses `lightRateLimiter` (200/min); `GET /search` uses `mediumRateLimiter` (100/min); both are also subject to `globalRateLimiter` (500/min). Note: `ABUSE_QUOTA_SEARCH` (`60`/60 s) is defined in `abuse-detection.ts` but `abuseDetection('search')` is not currently mounted on `/search`. | `RATE_LIMIT_LIGHT`, `RATE_LIMIT_MEDIUM`, `RATE_LIMIT_GLOBAL`, `ABUSE_QUOTA_SEARCH` |
| **Moderation overlay** | `excludeModerated(await attachModerationState(rows))` filters out `QUARANTINED` and `REJECTED` listings after the SQL query. On FTS queries, `total` / `X-Total-Count` reflects the raw SQL `COUNT(*)` before moderation exclusion (an intentional approximation to avoid an extra scan). | `moderation-routes.ts` |
| **Time & space complexity** | `sanitiseTsQuery`: $O(L)$ time and $O(L)$ space for query length $L$. FTS GIN lookup: $O(\log V + M)$ index posting-list lookup plus $O(M \log M)$ ranking over $M$ matching rows; memory $O(k)$ for page size $k \le 100$ (or $k \le 50$ per bucket on `/search`). `ILIKE` fallback (`< 3` chars and all auctions): $O(N)$ sequential scan over table size $N$ unless narrowed by indexed filters, returning $O(k)$ rows. | Keep `limit` small and prefer `cursor` over deep `offset` |

---

## 4. Safe query examples

All commands below are **read-only** (`GET` only, no credentials).

### 4.1 Apostrophes and punctuation

Apostrophes are safe in both URL-encoded and raw forms: input is always bound as a SQL parameter (`$1`), never string-concatenated. PostgreSQL's `english` text-search parser strips possessive punctuation and stems the root lexeme (for example, `King's` → `'king'`, `Omo's` → `'omo'`).

```bash
# Apostrophe in artwork title or artist name (URL-encoded %27)
curl -s "http://localhost:4000/listings?search=King%27s+Bronze&limit=10"

# Cross-entity search with apostrophe and multiple words (matched with AND)
curl -s "http://localhost:4000/search?q=Omo%27s+Sculpture&types=listings,collections&limit=5"

# tsquery operator characters (&, |, !, :, <, >, (, )) are stripped to spaces
curl -s "http://localhost:4000/listings?search=benin%26bronze%7Cmask"
```

### 4.2 Stellar addresses (`G…` accounts and `C…` contracts)

Per Stellar StrKey (SEP-23), both account public keys (`G…`) and Soroban contract IDs (`C…`) are 56-character RFC 4648 Base32 strings (`A–Z`, `2–7`). Because `Listing.searchVector` and `Collection.searchVector` index contract addresses (`collection` / `contractAddress`) with the `'simple'` dictionary as single whole-token lexemes — and do **not** index `artist` (`G…`) or `creator` (`G…`) — use the table below to pick the right parameter:

| Lookup goal | Recommended query | Why |
|---|---|---|
| Listings by artist account (`G…`) | `GET /listings?artist=GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F` | `artist` is not in `Listing.searchVector`; exact filter uses the B-tree index. |
| Listings by owner account (`G…`) | `GET /listings?owner=GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F` | Exact indexed filter. |
| Listings in a collection (`C…`) | `GET /listings?collection=CCOLLECTION…` or `GET /listings?search=CCOLLECTION…` (full 56 chars) | `?collection=` is exact & lowest cost; full 56-char `C…` also matches `searchVector` (weight D, `'simple'`). |
| Collections by contract (`C…`) or creator (`G…`) | `GET /search?q=<56-char C-addr>&types=collections` or `GET /collections?creator=<56-char G-addr>` | `contractAddress` is in `Collection.searchVector`; `creator` requires `/collections?creator=`. |
| Auctions by creator (`G…`) or collection (`C…`) | `GET /search?q=GBFUNHEQ&types=auctions` | Auctions have no `searchVector` and always run `ILIKE`, so both full and partial addresses match. |

```bash
# Safe full 56-char Stellar C-address search on collections (placeholder ID — replace with a real contract ID)
curl -s "http://localhost:4000/search?q=CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA&types=listings,collections"

# Safe exact artist G-address lookup on listings (preferred over ?search=)
curl -s "http://localhost:4000/listings?artist=GBFUNHEQOVN35LFEKP7SZXFYJPMJ3WLXLX4PQZGBK737NTLRHOKVES3F&limit=20"
```

### 4.3 Partial names and stemming

Behavior changes at the **3-character** boundary (`FTS_MIN_LENGTH = 3`):

- **1–2 characters (`ILIKE` fallback):** Matches any case-insensitive substring of `title`, `artistName`, `artist`, or `collection` (listings) and `name`, `symbol`, `contractAddress`, or `creator` (collections).
  ```bash
  # Matches "Benin Bronze", "Benin Art Gallery", symbol "BE", etc.
  curl -s "http://localhost:4000/listings?search=Be&limit=10"
  curl -s "http://localhost:4000/search?q=ba&limit=5"
  ```
- **≥ 3 characters (FTS whole-word stemming):** Matches stemmed whole words via `plainto_tsquery('english', $1)` — **not** arbitrary mid-word prefixes.
  - `search=bronzes` matches `"Benin Bronze"` (both stem to `'bronz'`).
  - `search=benin` matches `"Benin Bronze"`.
  - `search=ben` does **not** match `"Benin Bronze"` (no `:*` prefix wildcard is appended).
  ```bash
  # Matches stemmed whole words across title, artistName, and description
  curl -s "http://localhost:4000/listings?search=bronzes&sort=price-low&limit=20&offset=0"
  ```

### 4.4 No-result and validation error examples

```bash
# No matches → 200 OK with empty array (never 404)
curl -s "http://localhost:4000/search?q=zzznomatch&types=listings"
# {"query":"zzznomatch","listings":{"items":[],"total":0}}

# Missing q on /search → 400 BAD_REQUEST
curl -s "http://localhost:4000/search"
# {"error":{"code":"BAD_REQUEST","message":"q: Invalid input: expected string, received undefined","class":"CLIENT_ERROR","requestId":"…","retryable":false}}

# limit > 50 on /search → 400 BAD_REQUEST
curl -s "http://localhost:4000/search?q=benin&limit=51"
# {"error":{"code":"BAD_REQUEST","message":"limit: Too big: expected number to be <=50","class":"CLIENT_ERROR","requestId":"…","retryable":false}}
```

---

## 5. Operator Guidance: Rejected Expensive Queries

> **Issue #1263.** Source of truth: [`indexer/src/api/query-cost.ts`](../../indexer/src/api/query-cost.ts) and [`indexer/tests/query-cost.test.ts`](../../indexer/tests/query-cost.test.ts).

When a caller receives `400 QUERY_TOO_EXPENSIVE`, the request exceeded the configured cost budget before reaching PostgreSQL:

| Budget / Factor | Default | Mitigation to advise caller |
|---|---|---|
| Public budget (`QUERY_COST_BUDGET_PUBLIC`) | `60` | Narrow filters, lower `limit`, or switch to cursor pagination. |
| Operator budget (`QUERY_COST_BUDGET_OPERATOR`) | `200` | Authenticate with an operator token only for approved admin/analytics workflows. |
| FTS search (`QUERY_COST_FTS_SEARCH`) | `25` | Remove unnecessary extra filters when combining with `search` / `q`. |
| Deep offset (`QUERY_COST_DEEP_OFFSET`, `offset > 1000`) | `15` | Replace `offset` pagination with `cursor` + `cursor_ledger`. |
| Large page (`QUERY_COST_MEDIUM_PAGE`, `limit > 50`) | `10` | Page through results with `limit=20` or `limit=50`. |
| Cross-entity search (`QUERY_COST_CROSS_ENTITY`) | `15` per extra type | Specify a single `types=` bucket on `GET /search`, or use `GET /listings` directly for listing-only queries. |

### Recommended routes for large result sets

- **Listings:** Use `GET /listings` with `cursor` / `cursor_ledger` instead of deep `offset`.
- **Artist / owner / collection lookups:** Use exact indexed filters (`?artist=`, `?owner=`, `?collection=`) instead of `?search=`.
- **Live cost inspection:** Operators can query `GET /admin/query-cost` to verify active weights and budgets.
