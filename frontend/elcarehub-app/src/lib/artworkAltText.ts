export interface ArtworkAltMetadata {
  title?: string | null;
  name?: string | null;
  artist?: string | null;
  artistName?: string | null;
  creator?: string | null;
  fileName?: string | null;
  filename?: string | null;
  url?: string | null;
  src?: string | null;
  image?: string | null;
  isDecorative?: boolean | null;
  decorative?: boolean | null;
}

const DEFAULT_FALLBACK = 'Artwork';

const FILENAME_PATTERN =
  /\.(png|jpe?g|gif|webp|svg|bmp|avif|tiff?|heic|heif|ico|mp4|webm|mov|pdf)$/i;

const URL_PATTERN = /^(https?:)?\/\//i;

const DATA_URI_PATTERN = /^data:/i;

const PLACEHOLDER_PATTERN =
  /^(untitled|unknown|n\/?a|none|null|undefined|placeholder|image|img|artwork|art|file|blob|default|no[-_\s]?image|no[-_\s]?title|temp|tmp)([-_\s]?\d+)?$/i;

function clean(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim();
}

function looksLikeFilename(value: string): boolean {
  if (!value) return false;
  if (FILENAME_PATTERN.test(value)) return true;
  if (URL_PATTERN.test(value) || DATA_URI_PATTERN.test(value)) return true;
  // Bare path-like or hash-like strings (e.g. "abc123def456.png", "images/foo")
  if (/^[^\s]+\/[^\s]+$/.test(value) && !/\s/.test(value)) return true;
  if (/^[a-f0-9]{16,}$/i.test(value)) return true;
  return false;
}

function isPlaceholder(value: string): boolean {
  if (!value) return true;
  return PLACEHOLDER_PATTERN.test(value);
}

function sanitizeMetadataValue(value: unknown): string {
  const cleaned = clean(value);
  if (!cleaned) return '';
  if (looksLikeFilename(cleaned)) return '';
  if (isPlaceholder(cleaned)) return '';
  return cleaned;
}

/**
 * Returns true when the artwork should be treated as a purely decorative
 * placeholder. Callers should render it with `alt=""` and `aria-hidden="true"`.
 */
export function isDecorativeArtwork(
  metadata?: ArtworkAltMetadata | null,
  fallback?: string | null,
): boolean {
  if (!metadata) return false;
  if (metadata.isDecorative === true || metadata.decorative === true) return true;

  const title = sanitizeMetadataValue(metadata.title ?? metadata.name);
  const artist = sanitizeMetadataValue(
    metadata.artist ?? metadata.artistName ?? metadata.creator,
  );

  if (title || artist) return false;

  const fallbackValue = clean(fallback);
  if (fallbackValue && !isPlaceholder(fallbackValue) && !looksLikeFilename(fallbackValue)) {
    return false;
  }

  return true;
}

/**
 * Builds accessible alt text for an artwork image.
 *
 * Preference order:
 *  1. "Title by Artist"
 *  2. "Title"
 *  3. "Artwork by Artist"
 *  4. Provided fallback (if meaningful)
 *  5. Neutral descriptive string ("Artwork")
 *
 * Filenames, URLs, data URIs, and placeholder values are never returned when
 * meaningful metadata exists.
 */
export function getArtworkAltText(
  metadata?: ArtworkAltMetadata | null,
  fallback?: string | null,
): string {
  const title = sanitizeMetadataValue(metadata?.title ?? metadata?.name);
  const artist = sanitizeMetadataValue(
    metadata?.artist ?? metadata?.artistName ?? metadata?.creator,
  );

  if (title && artist) {
    return `${title} by ${artist}`;
  }
  if (title) {
    return title;
  }
  if (artist) {
    return `Artwork by ${artist}`;
  }

  const fallbackValue = clean(fallback);
  if (
    fallbackValue &&
    !looksLikeFilename(fallbackValue) &&
    !isPlaceholder(fallbackValue)
  ) {
    return fallbackValue;
  }

  return DEFAULT_FALLBACK;
}

export default getArtworkAltText;