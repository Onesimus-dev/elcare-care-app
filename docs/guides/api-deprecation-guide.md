# API Deprecation and Migration Guide

> **Status:** Active  
> **Owner:** `@org/backend-lead-indexer`  
> **Policy source:** [`docs/api-versioning-policy.md`](../api-versioning-policy.md)  
> **OpenAPI validation:** `npm run check-openapi` (CI job `openapi-check`)  
> **Related:** [`COMPATIBILITY.md`](../../COMPATIBILITY.md), [`CHANGELOG.md`](../../CHANGELOG.md), [`docs/sse-protocol.md`](../sse-protocol.md)

This guide translates the versioning policy into a step-by-step process for the engineer making a deprecating change. It also provides a canonical record template for each deprecated item and an example migration timeline.

---

## Table of Contents

1. [When to use this guide](#1-when-to-use-this-guide)
2. [Deprecation phases](#2-deprecation-phases)
3. [Step-by-step checklist](#3-step-by-step-checklist)
4. [Warning behavior and runtime signals](#4-warning-behavior-and-runtime-signals)
5. [Telemetry and removal criteria](#5-telemetry-and-removal-criteria)
6. [Removal approval](#6-removal-approval)
7. [Deprecated-item record template](#7-deprecated-item-record-template)
8. [Example migration timeline](#8-example-migration-timeline)

---

## 1. When to use this guide

Use this guide whenever a change to the HTTP API, SSE streams, or on-chain event schemas meets the **breaking-change definition** in [§2 of the versioning policy](../api-versioning-policy.md#2-what-counts-as-breaking) but the removal will be deferred rather than deployed immediately alongside the replacement.

Typical triggers:

- Removing or renaming a REST endpoint, field, or query parameter
- Changing a field's type, format, or units (e.g. stroops → decimal string)
- Changing SSE frame naming or replay semantics
- Removing or renaming an on-chain event topic or field

Changes that are purely additive (new optional field, new endpoint, new nullable column) do not need a deprecation record, but should be noted in `CHANGELOG.md` under `Added`.

---

## 2. Deprecation phases

Every deprecation moves through four phases. Each phase maps to one or more releases in the release train ([`versions.toml`](../../versions.toml)).

| Phase | What happens | Who drives it |
|---|---|---|
| **1 — Announce** | Record the deprecated item, set a removal date, update `CHANGELOG.md` and OpenAPI. | PR author + primary owner |
| **2 — Signal** | Wire `Deprecation` / `Sunset` headers and `meta.deprecated` / `meta.sunset` into every response from the deprecated item. No behavior changes yet. | PR author |
| **3 — Monitor** | Watch traffic metrics for the deprecated route/field. Communicate with known consumers. Hold the line until traffic reaches zero or the minimum window passes. | Primary owner |
| **4 — Remove** | Delete the deprecated code path in a PR that the primary owner approves. Update `COMPATIBILITY.md` with a new minimum-version row. | PR author + primary owner |

Minimum windows before removal (from [§4 of the policy](../api-versioning-policy.md#4-deprecation-windows)):

| Surface | Minimum notice window | Additional condition |
|---|---|---|
| REST endpoint / field / parameter | **90 days** | At least **two** frontend releases must have shipped with the replacement |
| SSE frame format / semantics | **60 days** | — |
| On-chain event schema version (live decode path) | **90 days** after the contract stops emitting the old version on mainnet | Old decoder must remain available for backfill indefinitely |
| Security-driven breaking change | May be shortened by primary owner + `@org/security-lead` | Reason must be recorded in `CHANGELOG.md` |

---

## 3. Step-by-step checklist

Copy this list into the PR description for every deprecating change.

### Phase 1 — Announce (same PR as the replacement, or immediately before removal if no replacement exists)

- [ ] Confirm the change is breaking under [§2 of the policy](../api-versioning-policy.md#2-what-counts-as-breaking). Record which row applies.
- [ ] Fill out a [deprecated-item record](#7-deprecated-item-record-template) and add it to the [`docs/guides/deprecation-registry.md`](deprecation-registry.md) file (create the file if it does not exist).
- [ ] Add a `Deprecated` entry to `CHANGELOG.md`. Include the item name, the removal date, and a link to the replacement.
- [ ] Mark the deprecated endpoint or field as `deprecated: true` in `openapi.json` / `openapi.yaml`. Add an `x-sunset` extension field with the RFC 7231 date.
- [ ] Regenerate the OpenAPI spec: `npm run generate-openapi`. Confirm `npm run check-openapi` passes.
- [ ] Update `COMPATIBILITY.md` if a new API major version is introduced alongside the deprecated one.
- [ ] Request review from the primary owner listed in [§1 of the policy](../api-versioning-policy.md#1-owners) for the affected surface.

### Phase 2 — Signal (same PR as Phase 1, or a fast-follow PR)

- [ ] In the route handler, replace a bare `res.json(data)` or `ok(res, data)` call with:
  ```typescript
  import { ok } from '../versioning';

  ok(res, data, {
    deprecated: true,
    sunset: 'Thu, 01 May 2027 00:00:00 GMT',  // RFC 7231 date = removal date
  });
  ```
  This sets `Deprecation: true`, `Sunset: <date>`, `meta.deprecated: true`, and `meta.sunset` on every response.
- [ ] Verify the headers appear in a local `curl` or integration test:
  ```bash
  curl -si http://localhost:3000/api/v1/listings | grep -i 'deprecation\|sunset'
  ```
- [ ] For SSE streams, add a `meta` field to the stream's initial handshake frame if the stream format is deprecated.
- [ ] For event schema deprecation: deploy the **indexer decoder update first**, then the contract. Confirm `npm run check-event-schemas` passes.

### Phase 3 — Monitor (ongoing, no code change required)

- [ ] Add the deprecated item to the team's sprint board with a target removal date.
- [ ] Notify known API consumers (internal teams, documented third-party integrators) via Slack and by opening a tracking issue.
- [ ] Check `apiRequestDurationHistogram{route="<deprecated route>"}` weekly in Grafana to confirm traffic is declining.
- [ ] Do not remove the item while any **supported** frontend release version (see `COMPATIBILITY.md`) still calls it.

### Phase 4 — Remove (separate PR, after the window closes and traffic is zero)

- [ ] Confirm the removal date has passed and no supported frontend release depends on the deprecated item.
- [ ] Confirm traffic from the Grafana metric has been at or near zero for at least two weeks.
- [ ] Get written approval from the primary owner as a PR review (not just a comment). See [§6](#6-removal-approval).
- [ ] Delete the deprecated route handler, field, Zod schema property, or SSE code path.
- [ ] Run `npm run generate-openapi` to remove the deprecated item from the spec.
- [ ] Remove the entry from `deprecation-registry.md` and move it to a `Removed` section with the removal date.
- [ ] Add a `Removed` entry to `CHANGELOG.md`.
- [ ] Add a new row to the `[compatibility]` table in `versions.toml` reflecting the new minimum versions.

---

## 4. Warning behavior and runtime signals

The `ok()` envelope helper in [`indexer/src/api/versioning.ts`](../../indexer/src/api/versioning.ts) is the single point for signaling deprecation to consumers. When called with `{ deprecated: true, sunset: '<date>' }` it produces:

**Response headers:**
```
Deprecation: true
Sunset: Thu, 01 May 2027 00:00:00 GMT
X-API-Version: 1
```

**Response body (meta section):**
```json
{
  "data": { ... },
  "meta": {
    "version": 1,
    "deprecated": true,
    "sunset": "Thu, 01 May 2027 00:00:00 GMT"
  }
}
```

The `Deprecation` header follows [RFC 8594](https://www.rfc-editor.org/rfc/rfc8594). The `Sunset` header follows [RFC 8594 §3](https://www.rfc-editor.org/rfc/rfc8594#section-3). Clients that inspect headers can automate removal of calls to deprecated endpoints by watching for the `Sunset` date.

**What consumers should do when they see these headers:**

1. Log a warning in their application containing the route name and the sunset date.
2. Open a task to migrate before the sunset date.
3. Never treat a deprecated endpoint as permanently available — the sunset date is a hard deadline, not a suggestion.

---

## 5. Telemetry and removal criteria

Before removing a deprecated item, all three of the following conditions must be true:

| Condition | How to verify |
|---|---|
| **Window has closed** | The current date is on or after the removal date recorded in `deprecation-registry.md`. |
| **Traffic is zero (or negligible)** | `apiRequestDurationHistogram{route="<deprecated path>"}` in Grafana shows no requests for the past 14 days. For SSE, check the equivalent `sse_connection_total` or `sse_message_sent_total` label. |
| **No supported release depends on it** | The minimum supported frontend version (`min_frontend` in `versions.toml`) is higher than the last frontend version that called the deprecated item. This is confirmed by checking `COMPATIBILITY.md`. |

If traffic is still present but the window has closed, the primary owner may:

- Extend the removal date by up to 30 days once, with a note in `deprecation-registry.md`.
- After that extension, force-remove and treat any remaining callers as broken — do not extend indefinitely.

---

## 6. Removal approval

Removal requires an explicit approving review from the primary owner of the affected surface (see [§1 of the policy](../api-versioning-policy.md#1-owners)). A PR comment is not sufficient; use GitHub's formal review approval.

The approving review should confirm:

1. The removal date has passed.
2. The telemetry criteria in §5 are satisfied.
3. The PR diff removes all deprecated code, not just the route registration.
4. `CHANGELOG.md`, `COMPATIBILITY.md`, and `versions.toml` are updated in the same PR.

If the primary owner is unavailable, their secondary reviewer from the §1 table may approve after confirming with `@org/backend-lead-indexer` via async message.

---

## 7. Deprecated-item record template

Add one record per deprecated item to [`docs/guides/deprecation-registry.md`](deprecation-registry.md). Do not abbreviate or skip fields — an incomplete record is not a valid record.

```markdown
## [ITEM NAME] — [Surface type]

| Field | Value |
|---|---|
| **Item** | Exact name: endpoint path, field name, SSE event type, or event schema version |
| **Surface** | REST endpoint / REST field / REST query parameter / SSE frame / Event schema version |
| **Owner** | GitHub handle of primary owner (from §1 of the versioning policy) |
| **Breaking-change row** | Which row in §2 of the versioning policy applies |
| **Announced in** | PR number and release ID (`versions.toml` release_id) |
| **Announcement date** | YYYY-MM-DD |
| **Removal date** | YYYY-MM-DD (must respect the minimum window in §4 of the policy) |
| **Replacement** | Link to new endpoint / field / schema version, or "No replacement" |
| **Migration path** | One-paragraph description of what consumers must change |
| **CHANGELOG.md entry** | Link to the `Deprecated` entry |
| **OpenAPI** | Confirm `deprecated: true` and `x-sunset` are set in the spec |
| **Runtime signals** | Confirm `Deprecation` / `Sunset` headers are served (link to route handler line) |
| **Telemetry label** | Grafana metric label used to track remaining traffic |
| **Removal PR** | PR number (fill in when removal is merged) |
| **Status** | `announced` → `monitoring` → `removed` |
```

---

## 8. Example migration timeline

This example follows the deprecation of the `GET /api/v1/listings/:id/price` endpoint, which returns `price` as a raw integer (stroops). It is being replaced by `GET /api/v1/listings/:id` which includes `price` (stroops) and the new `priceDecimal` (formatted decimal string) field. The raw stroops endpoint is redundant and will be removed.

**Day 0 — PR #1105: Announce and signal**

- `GET /api/v1/listings/:id/price` is marked `deprecated: true` in `openapi.json`.
- Route handler updated to call `ok(res, data, { deprecated: true, sunset: 'Fri, 01 May 2027 00:00:00 GMT' })`.
- `CHANGELOG.md` updated: `Deprecated GET /api/v1/listings/:id/price — use the priceDecimal field on GET /api/v1/listings/:id. Removal: 2027-05-01.`
- Record added to `deprecation-registry.md`.
- `@org/frontend-lead` and known third-party integrators notified via issue #1106.

**Day 7 — Frontend PR #1107: Migrate internal caller**

- `frontend/elcarehub-app` updated to read `priceDecimal` from `GET /api/v1/listings/:id` instead of calling `GET /api/v1/listings/:id/price`.
- Deployed as release_id 2 (frontend 0.2.0).

**Day 14 — Confirm external consumers are migrating**

- One known third-party integration (the mobile app team) confirms they will migrate by day 60.
- Grafana shows ~200 req/day still hitting the deprecated route (the mobile app).

**Day 65 — Traffic confirmed zero**

- Mobile app release shipped. Grafana shows 0 requests to `GET /api/v1/listings/:id/price` for 14 days.
- Both release conditions satisfied: window (90 days from announcement) has not yet passed, but primary owner elects to wait for the window anyway.

**Day 91 — PR #1134: Remove**

- `GET /api/v1/listings/:id/price` route handler deleted.
- `ListingPriceResponseV1` Zod schema removed from `versioning.ts`.
- `openapi.json` regenerated; `check-openapi` passes.
- `COMPATIBILITY.md` updated: `min_frontend = "0.2.0"` (the first version without a call to the deprecated endpoint).
- `versions.toml` release_id bumped to 3.
- `CHANGELOG.md` updated: `Removed GET /api/v1/listings/:id/price (deprecated 2026-12-17, removed 2027-03-18).`
- Deprecation record in `deprecation-registry.md` moved to `Removed` section with removal date.
- Primary owner `@org/backend-lead-indexer` approves as formal GitHub review.

**Summary timeline:**

```
Day 0   Announce + signal headers       PR #1105
Day 7   Internal consumer migrated      PR #1107
Day 65  External consumer migrated      (tracked via issue #1106)
Day 79  Traffic zero for 14 days        (Grafana confirmed)
Day 91  Removal                         PR #1134
        (window: 91 days > 90-day minimum ✓)
        (releases with replacement: 2 frontend releases ✓)
```
