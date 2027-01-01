const UNSAFE_URI_SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i

const COLLECTION_BADGE_MAP: Record<string, string> = {
  posts: 'POST',
  notes: 'NOTE',
  journals: 'JOURNAL',
  site: 'SITE',
}

function resolveRootRelativeOgImage(
  pathValue: string,
  siteUrl: string,
  base: string,
): string | undefined {
  const normalizedBase = base && base !== '/' ? base.replace(/\/+$/, '') : ''
  const hasBasePrefix = Boolean(
    normalizedBase && (pathValue === normalizedBase || pathValue.startsWith(`${normalizedBase}/`)),
  )
  const pathWithBase = hasBasePrefix ? pathValue : `${normalizedBase}${pathValue}`
  try {
    return new URL(pathWithBase, siteUrl).href
  }
  catch {
    return undefined
  }
}

function resolveAbsoluteHttpOgImage(rawUrl: string): string | undefined {
  if (!UNSAFE_URI_SCHEME_RE.test(rawUrl)) {
    return undefined
  }
  try {
    const parsed = new URL(rawUrl)
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
      ? parsed.href
      : undefined
  }
  catch {
    return undefined
  }
}

/**
 * Validate and resolve an optional frontmatter `ogImage` override at the
 * boundary.
 *
 * Accepts:
 * - Root-relative paths starting with `/` (rejecting `//...` and backslashes),
 *   prefixed with `base` if not already prefixed and resolved against `siteUrl`.
 * - Absolute `http://` or `https://` URLs.
 *
 * Rejects empty values, relative paths without leading `/`, protocol-relative
 * URLs, and non-HTTP(S) schemes (`javascript:`, `data:`, `file:`, etc.).
 */
export function normalizeOgImageUrl(
  raw: string | undefined,
  siteUrl: string,
  base = '',
): string | undefined {
  if (typeof raw !== 'string') {
    return undefined
  }
  const trimmed = raw.trim()
  if (!trimmed || trimmed.includes('\\') || trimmed.startsWith('//')) {
    return undefined
  }

  return trimmed.startsWith('/')
    ? resolveRootRelativeOgImage(trimmed, siteUrl, base)
    : resolveAbsoluteHttpOgImage(trimmed)
}

/**
 * Format an ISO calendar date (`YYYY-MM-DD`) for OG card headers.
 */
export function formatOgIsoDate(value: Date | string | undefined): string {
  if (!value) {
    return ''
  }
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) {
    return ''
  }
  return date.toISOString().slice(0, 10)
}

/**
 * Format the right-spine monospace locale/type label (e.g. `ZH · POST`).
 */
export function formatOgLocaleBadge(lang: string, collection: string): string {
  const langCode = (lang || 'zh').trim().toUpperCase()
  const collectionKey = collection.trim().toLowerCase()
  const kindCode = COLLECTION_BADGE_MAP[collectionKey] ?? (collectionKey.toUpperCase() || 'POST')
  return `${langCode} · ${kindCode}`
}

/**
 * Format up to `maxTags` tags for the OG bottom-right metadata line while
 * keeping the string bounded so it never crowds `author · domain`.
 */
export function formatOgTagsLine(
  tags: readonly string[] | undefined,
  maxTags = 3,
  maxChars = 34,
): string {
  if (!tags || tags.length === 0) {
    return ''
  }
  const selected: string[] = []
  let totalLen = 0

  for (const rawTag of tags) {
    const tag = rawTag.trim()
    if (!tag) {
      continue
    }
    const separatorLen = selected.length > 0 ? 3 : 0
    if (selected.length > 0 && totalLen + separatorLen + tag.length > maxChars) {
      break
    }
    selected.push(tag)
    totalLen += separatorLen + tag.length
    if (selected.length >= maxTags) {
      break
    }
  }

  return selected.join(' · ')
}

/**
 * Extract a clean display hostname from a site URL (e.g. `zhenjia.dev`).
 */
export function formatOgDomain(siteUrl: string): string {
  try {
    return new URL(siteUrl).host
  }
  catch {
    return siteUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')
  }
}
