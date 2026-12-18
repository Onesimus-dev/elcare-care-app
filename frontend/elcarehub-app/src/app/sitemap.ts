import { MetadataRoute } from 'next'
import { config } from '@/lib/config'

export default async function sitemap(): Promise<MetadataRoute.Sitemap> {
  const baseUrl = config.baseUrl

  // Static pages
  const staticPages = [
    {
      url: baseUrl,
      lastModified: new Date(),
      changeFrequency: 'daily' as const,
      priority: 1,
    },
    {
      url: `${baseUrl}/explore`,
      lastModified: new Date(),
      changeFrequency: 'daily' as const,
      priority: 0.9,
    },
    {
      url: `${baseUrl}/dashboard`,
      lastModified: new Date(),
      changeFrequency: 'weekly' as const,
      priority: 0.8,
    },
    {
      url: `${baseUrl}/launchpad`,
      lastModified: new Date(),
      changeFrequency: 'daily' as const,
      priority: 0.9,
    },
    {
      url: `${baseUrl}/auctions`,
      lastModified: new Date(),
      changeFrequency: 'daily' as const,
      priority: 0.9,
    },
  ]

  const indexerUrl = process.env.NEXT_PUBLIC_INDEXER_URL || 'http://localhost:4000'

  // Helper: only accept non-empty string identifiers so we never emit placeholder URLs
  const isValidId = (value: unknown): value is string =>
    typeof value === 'string' && value.trim().length > 0

  // Helper: safely convert a ledger sequence / timestamp into a valid Date
  const toValidDate = (value: unknown): Date => {
    const date = new Date(typeof value === 'number' ? value * 1000 : (value as string))
    return Number.isNaN(date.getTime()) ? new Date() : date
  }

  // Fetch active listings from indexer
  let listings: any[] = []
  try {
    const response = await fetch(`${indexerUrl}/listings`, {
      next: { revalidate: 3600 } // Revalidate every hour
    })
    if (response.ok) {
      const data = await response.json()
      listings = Array.isArray(data) ? data : []
    }
  } catch (error) {
    console.error('Failed to fetch listings for sitemap:', error)
  }

  // Add listing pages (only valid listing IDs)
  const listingPages = listings
    .filter((listing: any) => isValidId(listing?.listingId))
    .map((listing: any) => ({
      url: `${baseUrl}/listings/${encodeURIComponent(listing.listingId)}`,
      lastModified: toValidDate(listing.updatedAtLedger), // Convert ledger sequence to approximate timestamp
      changeFrequency: 'weekly' as const,
      priority: 0.7,
    }))

  // Fetch auctions from indexer
  let auctions: any[] = []
  try {
    const response = await fetch(`${indexerUrl}/auctions`, {
      next: { revalidate: 3600 }
    })
    if (response.ok) {
      const data = await response.json()
      auctions = Array.isArray(data) ? data : []
    }
  } catch (error) {
    console.error('Failed to fetch auctions for sitemap:', error)
  }

  // Add auction pages (only valid auction IDs)
  const auctionPages = auctions
    .filter((auction: any) => isValidId(auction?.auctionId))
    .map((auction: any) => ({
      url: `${baseUrl}/auctions/${encodeURIComponent(auction.auctionId)}`,
      lastModified: toValidDate(auction.updatedAtLedger ?? auction.createdAt),
      changeFrequency: 'daily' as const,
      priority: 0.7,
    }))

  // Fetch collections from indexer
  let collections: any[] = []
  try {
    const response = await fetch(`${indexerUrl}/collections`, {
      next: { revalidate: 3600 }
    })
    if (response.ok) {
      const data = await response.json()
      collections = Array.isArray(data) ? data : []
    }
  } catch (error) {
    console.error('Failed to fetch collections for sitemap:', error)
  }

  // Add collection pages (only valid contract addresses)
  const collectionPages = collections
    .filter((collection: any) => isValidId(collection?.contractAddress))
    .map((collection: any) => ({
      url: `${baseUrl}/launchpad/collections/${encodeURIComponent(collection.contractAddress)}`,
      lastModified: toValidDate(collection.createdAt),
      changeFrequency: 'weekly' as const,
      priority: 0.6,
    }))

  // Derive unique artist addresses from active listings for profile pages (#213)
  const artistAddresses: string[] = Array.from(
    new Set(
      listings
        .map((l: any) => l.artist as string | undefined)
        .filter((a): a is string => isValidId(a))
    )
  )

  const profilePages = artistAddresses.map((address) => ({
    url: `${baseUrl}/profile/${encodeURIComponent(address)}`,
    lastModified: new Date(),
    changeFrequency: 'weekly' as const,
    priority: 0.8,
  }))

  return [...staticPages, ...listingPages, ...auctionPages, ...collectionPages, ...profilePages]
}
