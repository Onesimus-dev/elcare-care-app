# Frontend Route Coverage Matrix

> **Status:** Active  
> **Owner:** `@org/frontend-lead`  
> **Scope:** every route directory under `frontend/elcarehub-app/src/app`  
> **Companion guide:** [`frontend-transaction-debugging.md`](frontend-transaction-debugging.md) (wallet/transaction behavior behind the wallet-required routes)

This matrix inventories every page route and API route in the Next.js App Router tree and classifies each by authentication needs, expected API dependencies, loading/error capability, and the E2E fixture/spec that covers it. Use it when planning manual test passes or new E2E specs: pick a route, read its row, and you know the session state, mocks, and viewport the test needs.

**Conventions used in the matrix**

- **Auth class** — `public` (renders signed-out), `wallet-required` (renders but write actions need a connected wallet; unauthenticated state shows connect-prompt UI, not a hard block), `admin-gated` (admin session required for meaningful content).
- **Loading/Error** — whether the route directory ships its own `loading.tsx` / `error.tsx`. A route-level `error.tsx` also falls back to the root error boundary (`RootErrorBoundary`).
- **API deps** — indexer REST endpoints (`NEXT_PUBLIC_INDEXER_URL`), indexer SSE streams, Soroban contract calls via wallet, and frontend-owned `/api/*` routes.
- **Primary E2E fixture** — the Playwright spec/helper in `frontend/elcarehub-app/tests/e2e/` (mock-chain mode, `NEXT_PUBLIC_E2E_MOCK_CHAIN=true`, driven by `src/components/E2eMockChainInit.tsx`, `src/hooks/useE2eWallet.ts`, `src/lib/e2e-chain-mock.ts` and the helpers under `tests/e2e/helpers/`: `marketplace-mocks.ts`, `freighter-mock.ts`, `wallet.ts`, `failure-mode.ts`). Where only component/unit coverage exists today, the row says so explicitly — treat those as E2E gaps, not covered routes.

---

## 1. Page routes

| Route | Auth class | Loading/Error files | API deps | Primary E2E fixture |
|---|---|---|---|---|
| `/` (home, `page.tsx`) | public | none (skeleton components in-tree) | Indexer REST: featured listings/feed | `smoke.spec.ts` (entry render), `HomePage.test.tsx` unit coverage |
| `/activity` | public (feed of on-chain/user activity) | none | Indexer REST activity endpoints; optional SSE activity stream | `navigation.spec.ts` for route reachability; `useActivityFeed.test.tsx` / `useUserActivity.test.tsx` unit coverage — **E2E gap for data states** |
| `/admin` | admin-gated | `loading.tsx`, `error.tsx` | Frontend `/api/moderation/admin/*`, `/api/privacy/requests`; admin session (`useAdmin` / `useAdminSession`) | No admin E2E spec — covered by `useAdmin.test.tsx`, `useAdminSession.test.tsx`, `AdminTable.a11y.test.tsx`, `AdminConfirmationModal.a11y.test.tsx` — **E2E gap** |
| `/auctions` | public | `loading.tsx`, `error.tsx` | Indexer REST auction list; SSE for live bid updates | `auction-flow.spec.ts`, plus `ExploreAuctions.empty-state.test.tsx` unit coverage for empty state |
| `/auctions/[id]` | public read; wallet-required to bid | `loading.tsx`, `error.tsx` | Indexer REST auction detail; `/api/auctions/[id]/bids` (POST, wallet-signed); wallet signing for bids | `auction-flow.spec.ts` (mock chain); `AuctionDetailPage.test.tsx`, `BiddingPanel.test.tsx`, `auctionDetailStale.test.tsx` unit coverage |
| `/dashboard` | wallet-required (session view) | `loading.tsx`, `error.tsx` | Indexer REST for owned listings/offers/bids; wallet address for identity | `marketplace-journey.spec.ts` signed-in leg; `MetricsDashboard.test.tsx` unit coverage — dedicated dashboard E2E is a **gap** |
| `/explore` | public | `loading.tsx`, `error.tsx` | Indexer REST listings search/filter/pagination | `listings.spec.ts` / `listing-flow.spec.ts`; `ExplorePage.pagination.test.tsx`, `ExplorePage.empty-state.test.tsx`, `filterReducer.test.ts` unit coverage |
| `/help` | public | `loading.tsx`, `error.tsx` | Static content; support ticket submission via `/api/support` | `support-center.spec.ts` |
| `/launchpad` | public landing | `loading.tsx`, `error.tsx` | Indexer REST launchpad collections (launchpad client) | `navigation.spec.ts` reachability; `launchpad-client.test.ts` unit coverage — **E2E gap for content states** |
| `/launchpad/admin` | admin-gated (launchpad registry admin) | `loading.tsx`, `error.tsx` | Launchpad contract admin ops (wallet-signed); launchpad registry REST | `LaunchpadAdmin.test.tsx` unit coverage — **E2E gap** |
| `/launchpad/collections` | public | none | Indexer REST launchpad collections list | `navigation.spec.ts` reachability; `CollectionOnboarding.test.tsx` unit coverage — **E2E gap** |
| `/launchpad/collections/[address]` | public | `loading.tsx`, `error.tsx` | Indexer REST collection detail (`/api/collections/[address]` vouchers) | `CollectionDetailPage.test.tsx` unit coverage — **E2E gap** |
| `/launchpad/collections/[address]/mint` | wallet-required (mint = write op) | `loading.tsx`, `error.tsx` | Launchpad contract mint call (wallet-signed); IPFS metadata via `/api/ipfs/*` | `CollectionMintPage.test.tsx`, `CollectionForm.test.tsx` unit coverage — **E2E gap for the mint happy path** |
| `/launchpad/create` | wallet-required (deploys collection contract) | `loading.tsx`, `error.tsx` | Launchpad deploy (wallet-signed); `/api/ipfs/upload-metadata`, `/api/ipfs/upload-image` | `ListingForm`/`ListingWizard` analogues covered by `listing-flow.spec.ts`; collection-create E2E is a **gap** |
| `/launchpad/my-collections` | wallet-required | none | Indexer REST collections filtered by connected address | `MyCollectionsPage.test.tsx` unit coverage — **E2E gap** |
| `/listings/[id]` | public read; wallet-required to buy/offer | `loading.tsx`, `error.tsx` | Indexer REST listing detail; `/api/auctions`/bid paths; wallet-signed buy transaction | `listing-flow.spec.ts`, `purchase-flow.spec.ts`, `core-purchase-flow.spec.ts`; `ListingDetailPage.test.tsx`, `CheckoutModal.test.tsx`, `OfferPanel.a11y.test.tsx` unit coverage |
| `/offers` | wallet-required (own offers) | `loading.tsx`, `error.tsx` | Indexer REST offers by wallet address | `offers-flow.spec.ts`; `OffersPage.test.tsx`, `offerStates.test.ts` unit coverage |
| `/offers/incoming` | wallet-required | `loading.tsx`, `error.tsx` | Indexer REST incoming offers; wallet-signed accept/reject | `offers-flow.spec.ts`; `IncomingOffersPage.test.tsx`, `offerWithdrawReason.test.tsx` unit coverage |
| `/privacy` | public | none | Static policy; privacy request status via `/api/privacy/requests` | `privacy.test.ts` unit coverage — **E2E gap** |
| `/profile` | wallet-required (redirects to own profile) | `loading.tsx`, `error.tsx` | Indexer REST profile by address | `navigation.spec.ts` reachability; `ProfileClient.test.tsx`, `EditProfileModal.test.tsx`, `profileInvalidAddress.test.tsx` unit coverage |
| `/profile/[address]` | public (any address) | `loading.tsx`, `error.tsx` | Indexer REST profile/listings by address | `navigation.spec.ts` reachability; unit tests above cover data states — **E2E gap for detail content** |
| `/settings` | wallet-required (wallet/network preferences) | `loading.tsx`, `error.tsx` | Wallet/network selection client-side; `/api/support` for contact | `wallet-network.spec.ts`, `wallet-connection.spec.ts`; `NetworkSwitchPanel.test.tsx`, `wallet-preferences.test.ts` unit coverage |
| `/support` | public | none | `/api/support` ticket submission | `support-center.spec.ts`, `support.test.ts` / `token-support.test.ts` unit coverage |
| `/tx/[hash]` | public | none (inline TxErrorPanel/states) | Indexer REST tx lookup (`txLookup`), wallet tx intent status | `TxStatusPage.test.tsx`, `txLookup.test.ts`, `tx-intent.test.ts`, `TxErrorPanel.test.tsx` unit coverage — **E2E gap for the live status page** |

**App-level files, not routes but listed for completeness:** `layout.tsx` (root layout, wallet provider, navbar — covered by `Navbar.mobile.test.tsx`, `e2e/navbar-320px.spec.ts`, `RouteChangeAnnouncer.test.tsx`), `robots.ts` and `sitemap.ts` (SEO metadata; `metadata-a11y.test.ts` unit coverage), `globals.css`.

---

## 2. API routes (frontend-owned `route.ts` handlers)

These are Node/Vercel server routes, not wallet pages. Authentication is per-handler (session/admin token checks where noted); they are exercised in E2E indirectly through the pages that call them.

| Route | Auth | API deps / purpose | Primary E2E fixture |
|---|---|---|---|
| `/api/auctions/[id]/bids` | wallet session; wallet-signed bid payload | Forwards bid intent to indexer/chain pipeline | `auction-flow.spec.ts` (via auction detail page) |
| `/api/collections/[address]/vouchers` | public read | Launchpad voucher lookup for collection detail | `launchpad-client.test.ts`, `CollectionDetailPage.test.tsx` unit coverage — **E2E gap** |
| `/api/csp-report` | public POST (browser) | Collects Content-Security-Policy violation reports | Covered only via CSP config tests — **E2E gap** |
| `/api/health` | public | Frontend liveness/dependency probe | Not exercised in E2E by design (deploy smoke territory) |
| `/api/ipfs/upload-image`, `/api/ipfs/upload-metadata` | wallet session | Pinata uploads using server-side-only `PINATA_JWT` | `ipfs.test.ts`, `validateIpfsCid.test.ts` unit coverage; launchpad/listing create specs hit it via the UI |
| `/api/moderation/queue` | admin-gated | Moderation queue listing | `ModerationQueue.test.tsx` unit coverage — **E2E gap** |
| `/api/moderation/report` | public POST (abuse reports) | Files a moderation case | `ModerationQueue.test.tsx` adjacent unit coverage — **E2E gap** |
| `/api/moderation/admin/cases`, `/api/moderation/admin/cases/[cid]`, `/api/moderation/admin/cases/[cid]/decision` | admin-gated | Case list/detail/decision | `AdminTable.a11y.test.tsx`, `AdminConfirmationModal.a11y.test.tsx` unit coverage — **E2E gap** |
| `/api/moderation/admin/appeals/[id]/decision` | admin-gated | Appeal decision recording | Same as above — **E2E gap** |
| `/api/og/artist/[address]`, `/api/og/listing/[id]` | public GET | Server-rendered OpenGraph images | `og-artist-route.test.tsx`, `og-listing-route.test.tsx` unit coverage |
| `/api/privacy/requests`, `/api/privacy/requests/[id]` | public submit / owner read | GDPR-style data request lifecycle | `privacy.test.ts` unit coverage — **E2E gap** |
| `/api/support` | public POST | Support ticket intake | `support-center.spec.ts` (via `/help` and `/support` pages) |

---

## 3. Session and viewport cases to plan per route

When turning a row above into a manual pass or a new spec, cover the applicable combinations:

- **Signed-out / signed-in:** every `public` route must render fully signed-out with a visible connect-wallet entry point (`WalletGuard` return-path behavior — see `WalletGuard.return-path.test.tsx`); every `wallet-required` route must show a guarded prompt signed-out and real content signed-in (`useWallet` / `WalletContext` state).
- **Desktop / mobile:** responsive assertions live in `viewport-responsive.spec.ts`, `mobile-responsive.spec.ts`, and `navbar-320px.spec.ts`. Routes with dense tables (`/admin`, `/launchpad/admin`) and dashboards (`/dashboard`, `/offers/incoming`) are the priority set at 320px width.
- **Loading / error:** routes that ship `loading.tsx` should assert the skeleton renders during a delayed fixture response (`Skeletons.test.tsx`, `PageStates.test.tsx` unit coverage); routes with `error.tsx` should assert the boundary renders on a mocked 500 (`errorPages.test.tsx`, `RootErrorBoundary.test.tsx` unit coverage).
- **Mock chain / live chain:** default E2E runs under `NEXT_PUBLIC_E2E_MOCK_CHAIN=true` with `marketplace-mocks.ts` + `freighter-mock.ts`; wallet failure variants come from `failure-mode.ts` (`wallet-failure-matrix.spec.ts`, `wallet-not-installed.spec.ts`). Live-chain coverage is the single `tests/live-e2e/listing-to-purchase.live.spec.ts` (real signer helper) — extend it for flows this matrix flags as gaps only when a mock cannot prove the behavior.

## 4. Coverage gaps called out by this matrix

Rows marked **E2E gap** above share a pattern: admin/moderation surfaces, launchpad write flows (create collection, mint), privacy-request lifecycle, tx status page, and activity feed have unit/component coverage but no Playwright spec. Prioritize new specs in that order when expanding the E2E suite, reusing the existing helpers rather than introducing new mock plumbing.
