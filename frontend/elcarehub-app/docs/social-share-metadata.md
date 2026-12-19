# Social Share Metadata

This document defines the metadata contract for social previews across listing, auction, artist, and collection routes. It is the source of truth for the dynamic Open Graph (OG) routes, the sitemap, `robots.txt`, and the `SocialShare` component.

## Scope

- Dynamic OG image routes (e.g. `/api/og/listing/[id]`, `/api/og/auction/[id]`, `/api/og/artist/[id]`, `/api/og/collection/[id]`)
- Page-level `<head>` metadata (`title`, `description`, `og:*`, `twitter:*`)
- `sitemap.xml` generation
- `robots.txt` generation
- `SocialShare` component (share links, copy-link, preview text)

## Metadata Matrix

| Route type | Title rule | Description rule | Image rule | Missing name fallback | Unavailable image fallback | Not-found entity |
| --- | --- | --- | --- | --- | --- | --- |
| **Listing** `/listings/[id]` | `{listing.title} · ElcareHub` | Listing description if present; otherwise `{listing.title} on ElcareHub — bid, buy, and collect.` | Primary listing image (`listing.images[0]`) via `/api/og/listing/[id]` | `Untitled listing · ElcareHub` | Default OG image `/og/default-listing.png` | 404 page with `Listing not found · ElcareHub`; OG image `/og/not-found.png`; `robots: noindex` |
| **Auction** `/auctions/[id]` | `{auction.title} · Auction · ElcareHub` | Auction description if present; otherwise `{auction.title} — live auction on ElcareHub.` | Primary auction image (`auction.images[0]`) via `/api/og/auction/[id]` | `Untitled auction · ElcareHub` | Default OG image `/og/default-auction.png` | 404 page with `Auction not found · ElcareHub`; OG image `/og/not-found.png`; `robots: noindex` |
| **Artist** `/artists/[handle]` | `{artist.displayName} · Artist · ElcareHub` | Artist bio if present; otherwise `Artworks and collections by {artist.displayName} on ElcareHub.` | Artist avatar/banner (`artist.avatarUrl ?? artist.bannerUrl`) via `/api/og/artist/[id]` | `Unknown artist · ElcareHub` | Default OG image `/og/default-artist.png` | 404 page with `Artist not found · ElcareHub`; OG image `/og/not-found.png`; `robots: noindex` |
| **Collection** `/collections/[id]` | `{collection.name} · Collection · ElcareHub` | Collection description if present; otherwise `{collection.name} — a curated collection on ElcareHub.` | Collection cover (`collection.coverImageUrl`) via `/api/og/collection/[id]` | `Untitled collection · ElcareHub` | Default OG image `/og/default-collection.png` | 404 page with `Collection not found · ElcareHub`; OG image `/og/not-found.png`; `robots: noindex` |

### Shared rules

- **Title length:** truncate to 60 characters with an ellipsis (`…`) before appending the site suffix.
- **Description length:** truncate to 160 characters with an ellipsis.
- **Image dimensions:** OG images are 1200×630 PNG. Dynamic OG routes must always return a valid image (never a 500 or empty body); on render failure they fall back to the route-type default image.
- **Image URL:** must be absolute (`https://…`) in `og:image` and `twitter:image`.
- **Twitter card:** `summary_large_image` when an image is available, otherwise `summary`.
- **Canonical URL:** always the absolute canonical route URL, never the OG image route.
- **Not-found entities:** return HTTP 404, render the not-found page, set `robots: noindex, nofollow`, and use `/og/not-found.png`. Do not leak entity data in the 404 response.

## Fallback Precedence

For every route type, resolve fields in this order:

1. **Title:** entity name → route-type "Untitled/Unknown" fallback → site default (`ElcareHub`).
2. **Description:** entity description → route-type generated description → site default (`Discover, bid, and collect on ElcareHub.`).
3. **Image:** entity image → route-type default OG image → global default OG image (`/og/default.png`).
4. **Entity lookup:** found → not-found handling (404 + noindex + `/og/not-found.png`).

Empty strings and whitespace-only values are treated as missing.

## Sitemap and Robots

- **Sitemap:** include only canonical, indexable routes for existing entities. Exclude not-found entities, drafts, and private/unlisted items. Each entry uses the canonical URL; `lastmod` uses the entity's `updatedAt` when available.
- **Robots:** `robots.txt` must allow crawling of public listing, auction, artist, and collection routes and disallow private/account routes. Not-found pages and OG image routes are not listed as disallowed (OG images must remain fetchable by crawlers), but not-found pages carry `noindex`.
- **Consistency:** sitemap inclusion and `noindex` must never conflict — a route in the sitemap must not be `noindex`.

## SocialShare Component

- Uses the same resolved title, description, and absolute image URL as the page `<head>` metadata.
- Share targets (X/Twitter, Facebook, LinkedIn, copy-link) receive the canonical URL and resolved title.
- If the resolved image is unavailable, the component omits the image preview rather than rendering a broken image.
- The component must not fetch or render metadata from untrusted sources.

## Escaping and Trust Expectations

- **No untrusted metadata is rendered into HTML without existing escaping.** All entity-derived values (titles, descriptions, names, bios) are treated as untrusted user content.
- **React/JSX rendering:** rely on React's built-in escaping; never use `dangerouslySetInnerHTML` for metadata or share text.
- **Dynamic OG image routes:** render text via the image library's text APIs (e.g. Satori/`next/og`), which escape text nodes; never interpolate raw HTML. Sanitize/escape any value passed into SVG/HTML templates.
- **Attribute values:** when building `og:*`/`twitter:*` meta tags or share URLs, encode values with the framework's metadata API or `encodeURIComponent` for query parameters.
- **URLs:** validate image and canonical URLs against an allowlist of trusted hosts/schemes (`https:`); reject `javascript:`, `data:`, and unknown origins, falling back to the default image.
- **Truncation:** apply length limits after escaping/encoding so truncation cannot split an escape sequence.
- **Sitemap/robots:** XML-escape URLs and values in `sitemap.xml`; never emit raw entity text into `robots.txt`.

## Acceptance Checklist

- [ ] Each route type (listing, auction, artist, collection) has explicit title, description, and image rules.
- [ ] Missing-name, unavailable-image, and not-found fallbacks are defined for every route type.
- [ ] OG routes always return a valid image with a default fallback.
- [ ] Sitemap and `noindex` rules are consistent.
- [ ] `SocialShare` uses the same resolved metadata as page `<head>`.
- [ ] All untrusted metadata is escaped via existing mechanisms; no raw HTML injection paths exist.