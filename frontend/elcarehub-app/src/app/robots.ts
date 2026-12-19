import { MetadataRoute } from 'next'
import { config } from '@/lib/config'

/**
 * Metadata matrix — crawlability rules for social-share / SEO routes:
 *
 * | Route type            | Example path                  | Crawlable | Notes                                              |
 * |-----------------------|-------------------------------|-----------|----------------------------------------------------|
 * | Listing               | /listings/[id]                | Yes       | Public; title/image fallbacks handled in metadata  |
 * | Auction               | /auctions/[id]                | Yes       | Public; same fallback rules as listings            |
 * | Artist                | /artists/[address]            | Yes       | Public; missing-name fallback handled in metadata  |
 * | Collection            | /collections/[id]             | Yes       | Public; unavailable-image fallback in metadata     |
 * | Sitemap               | /sitemap.xml                  | Yes       | Referenced below via `sitemap`                     |
 * | Robots                | /robots.txt                   | Yes       | This file                                          |
 * | Admin                 | /admin/*                      | No        | Private                                            |
 * | API                   | /api/*                        | No        | Private                                            |
 * | Dashboard             | /dashboard                    | No        | Private (authenticated)                            |
 * | Profile               | /profile                      | No        | Private (authenticated)                            |
 *
 * Public listing, auction, artist, and collection routes are intentionally NOT
 * disallowed so their social previews can be crawled and shared. Only private
 * and authenticated areas are excluded.
 */
export default function robots(): MetadataRoute.Robots {
  const baseUrl = config.baseUrl.replace(/\/+$/, '')

  return {
    rules: [
      {
        userAgent: '*',
        allow: [
          '/',
          '/listings/',
          '/auctions/',
          '/artists/',
          '/collections/',
        ],
        disallow: [
          '/admin/',
          '/api/',
          '/dashboard',
          '/profile',
        ],
      },
      {
        userAgent: 'GPTBot',
        disallow: '/',
      },
      {
        userAgent: 'ChatGPT-User',
        disallow: '/',
      },
      {
        userAgent: 'CCBot',
        disallow: '/',
      },
      {
        userAgent: 'anthropic-ai',
        disallow: '/',
      },
      {
        userAgent: 'Claude-Web',
        disallow: '/',
      },
    ],
    sitemap: `${baseUrl}/sitemap.xml`,
    host: baseUrl,
  }
}