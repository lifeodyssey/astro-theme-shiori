export const DEFAULT_ARTICLE_COLLECTIONS = ['posts', 'notes', 'journals'] as const

const HIRAGANA_KATAKANA_REGEX = /[\u3040-\u309F\u30A0-\u30FF\uFF66-\uFF9F]/
const CJK_HANZI_REGEX = /[\u4E00-\u9FFF]/
const RELATIVE_URL_BASE = 'https://retypeset.local'
const RFC3986_UNRESERVED_ASCII = /^[\w.~-]$/

const LANGUAGE_BADGE_MAP: Record<string, string> = {
  'zh': '中',
  'zh-cn': '中',
  'zh-tw': '繁',
  'zh-hk': '繁',
  'en': 'EN',
  'ja': 'JA',
  'ko': 'KO',
  'de': 'DE',
  'es': 'ES',
  'fr': 'FR',
  'pl': 'PL',
  'pt': 'PT',
  'ru': 'RU',
}

const BCP47_LANGUAGE_MAP: Record<string, string> = {
  'zh': 'zh-CN',
  'zh-cn': 'zh-CN',
  'zh-tw': 'zh-TW',
  'zh-hk': 'zh-TW',
  'en': 'en',
  'ja': 'ja',
  'ko': 'ko',
  'de': 'de',
  'es': 'es',
  'fr': 'fr',
  'pl': 'pl',
  'pt': 'pt',
  'ru': 'ru',
}

export interface MultilingualSearchLocaleConfig {
  currentLang: string
  defaultLocale?: string
  moreLocales?: readonly string[]
  basePath?: string
  siteOrigins?: readonly string[]
  articleCollections?: readonly string[]
}

export interface CanonicalSearchUrl {
  canonicalPath: string | null
  groupKey: string
  variantUrlKey: string
  lang: string
  isExternal: boolean
}

export interface SearchResultCandidate {
  url: string
  score: number
  excerpt?: string
}

export interface CollapsedSearchResult<T extends SearchResultCandidate> {
  item: T
  canonicalPath: string | null
  groupKey: string
  groupScore: number
  lang: string
  langBadge: string | null
}

function canonicalizePathSegment(segment: string): string {
  if (!segment) {
    return ''
  }
  try {
    return encodeURIComponent(decodeURIComponent(segment))
  }
  catch {
    return segment.replace(/%[0-9a-f]{2}/gi, (escape) => {
      const code = Number.parseInt(escape.slice(1), 16)
      const ch = String.fromCharCode(code)
      return RFC3986_UNRESERVED_ASCII.test(ch) ? ch : escape.toUpperCase()
    })
  }
}

function canonicalizePathname(pathname: string): string {
  const segments = pathname.split('/')
  return segments.map(canonicalizePathSegment).join('/') || '/'
}

function stripHtmlAndTrailingSlash(pathname: string): string {
  let clean = canonicalizePathname(pathname).replace(/\/+$/, '') || '/'
  if (clean.endsWith('/index.html')) {
    clean = clean.slice(0, -'/index.html'.length) || '/'
  }
  else if (clean.length > 5 && clean.endsWith('.html')) {
    clean = clean.slice(0, -5) || '/'
  }
  return clean.replace(/\/+$/, '') || '/'
}

function parseUrlParts(rawUrl: string): { origin: string, pathname: string, search: string, isRelative: boolean } | null {
  const trimmed = rawUrl.trim()
  if (!trimmed) {
    return null
  }
  const isRelative = trimmed.startsWith('/') && !trimmed.startsWith('//')
  try {
    const parsed = isRelative ? new URL(trimmed, RELATIVE_URL_BASE) : new URL(trimmed)
    return {
      origin: isRelative ? '' : parsed.origin.toLowerCase(),
      pathname: parsed.pathname,
      search: parsed.search,
      isRelative,
    }
  }
  catch {
    return null
  }
}

export function normalizeSearchUrlKey(rawUrl: string): string {
  const parts = parseUrlParts(rawUrl)
  if (!parts) {
    return rawUrl.trim()
  }
  const pathname = stripHtmlAndTrailingSlash(parts.pathname)
  return `${parts.origin}${pathname}${parts.search}`
}

function normalizeSiteOrigins(siteOrigins?: readonly string[]): Set<string> {
  const result = new Set<string>()
  if (!siteOrigins) {
    return result
  }
  for (const raw of siteOrigins) {
    const trimmed = raw.trim()
    if (!trimmed) {
      continue
    }
    try {
      result.add(new URL(trimmed).origin.toLowerCase())
    }
    catch {
      // Ignore malformed origin entries.
    }
  }
  return result
}

function stripBasePath(pathname: string, basePath: string): string | null {
  const normalizedBase = basePath.trim().replace(/\/+$/, '')
  if (!normalizedBase || normalizedBase === '/') {
    return pathname
  }
  if (pathname === normalizedBase) {
    return '/'
  }
  if (pathname.startsWith(`${normalizedBase}/`)) {
    return pathname.slice(normalizedBase.length)
  }
  return null
}

function resolveArticleCanonicalPath(
  restSegments: readonly string[],
  collections: ReadonlySet<string>,
): string | null {
  if (restSegments.length === 1 && restSegments[0].toLowerCase() === 'about') {
    return '/about'
  }
  if (restSegments.length >= 2 && collections.has(restSegments[0].toLowerCase())) {
    const isPagination = restSegments.length === 3
      && restSegments[1].toLowerCase() === 'page'
      && /^\d+$/.test(restSegments[2])
    if (!isPagination) {
      return `/${restSegments.join('/')}`
    }
  }
  return null
}

export function parseCanonicalSearchUrl(
  rawUrl: string,
  options: Omit<MultilingualSearchLocaleConfig, 'currentLang'> = {},
): CanonicalSearchUrl {
  const {
    defaultLocale = 'zh',
    moreLocales = ['en', 'ja'],
    basePath = '',
    siteOrigins,
    articleCollections = DEFAULT_ARTICLE_COLLECTIONS,
  } = options

  const variantUrlKey = normalizeSearchUrlKey(rawUrl)
  const parts = parseUrlParts(rawUrl)
  if (!parts) {
    return {
      canonicalPath: null,
      groupKey: variantUrlKey,
      variantUrlKey,
      lang: '',
      isExternal: true,
    }
  }

  const allowedOrigins = normalizeSiteOrigins(siteOrigins)
  if (allowedOrigins.size > 0 && parts.origin && !allowedOrigins.has(parts.origin)) {
    return {
      canonicalPath: null,
      groupKey: variantUrlKey,
      variantUrlKey,
      lang: '',
      isExternal: true,
    }
  }

  const normalizedPathname = stripHtmlAndTrailingSlash(parts.pathname)
  const pathWithoutBase = stripBasePath(normalizedPathname, basePath)
  if (pathWithoutBase === null) {
    return {
      canonicalPath: null,
      groupKey: variantUrlKey,
      variantUrlKey,
      lang: '',
      isExternal: false,
    }
  }

  const secondaryLocaleMap = new Map<string, string>()
  for (const locale of moreLocales) {
    const trimmed = locale.trim()
    if (trimmed) {
      secondaryLocaleMap.set(trimmed.toLowerCase(), trimmed)
    }
  }

  const segments = pathWithoutBase.split('/').filter(Boolean)
  const firstSegmentLower = segments[0]?.toLowerCase() ?? ''
  const matchedSecondary = firstSegmentLower ? secondaryLocaleMap.get(firstSegmentLower) : undefined

  const lang = matchedSecondary ?? defaultLocale
  const restSegments = matchedSecondary ? segments.slice(1) : segments

  const collectionSet = new Set(articleCollections.map(name => name.toLowerCase()))
  const canonicalPath = resolveArticleCanonicalPath(restSegments, collectionSet)
  const groupKey = canonicalPath
    ? (parts.origin ? `${parts.origin}::${canonicalPath}` : canonicalPath)
    : variantUrlKey

  return {
    canonicalPath,
    groupKey,
    variantUrlKey,
    lang,
    isExternal: false,
  }
}

function isChineseLocale(lang: string): boolean {
  const lower = lang.trim().toLowerCase()
  return lower === 'zh' || lower === 'zh-tw' || lower.startsWith('zh-')
}

function pushUniqueLocale(target: string[], locale: string | undefined) {
  const trimmed = locale?.trim()
  if (!trimmed) {
    return
  }
  const lower = trimmed.toLowerCase()
  if (!target.some(existing => existing.toLowerCase() === lower)) {
    target.push(trimmed)
  }
}

export function resolvePreferredLangOrder(
  query: string,
  options: Pick<MultilingualSearchLocaleConfig, 'currentLang' | 'defaultLocale' | 'moreLocales'>,
): string[] {
  const {
    currentLang,
    defaultLocale = 'zh',
    moreLocales = ['en', 'ja'],
  } = options

  const configuredLocales: string[] = []
  pushUniqueLocale(configuredLocales, defaultLocale)
  for (const locale of moreLocales) {
    pushUniqueLocale(configuredLocales, locale)
  }

  const order: string[] = []
  const trimmedQuery = query.trim()

  if (HIRAGANA_KATAKANA_REGEX.test(trimmedQuery)) {
    const jaLocale = configuredLocales.find(locale => locale.toLowerCase() === 'ja')
    if (jaLocale) {
      pushUniqueLocale(order, jaLocale)
    }
  }
  else if (CJK_HANZI_REGEX.test(trimmedQuery) && !isChineseLocale(currentLang)) {
    for (const locale of configuredLocales) {
      if (isChineseLocale(locale)) {
        pushUniqueLocale(order, locale)
      }
    }
  }

  pushUniqueLocale(order, currentLang)
  pushUniqueLocale(order, defaultLocale)
  return order
}

export function formatLanguageBadge(lang: string, currentLang: string): string | null {
  const trimmedLang = lang.trim()
  if (!trimmedLang) {
    return null
  }
  const lowerLang = trimmedLang.toLowerCase()
  if (lowerLang === currentLang.trim().toLowerCase()) {
    return null
  }
  return LANGUAGE_BADGE_MAP[lowerLang] ?? trimmedLang.toUpperCase()
}

function normalizeBcp47LanguageTag(raw: string): string | null {
  const lower = raw.trim().toLowerCase()
  if (!lower) {
    return null
  }
  if (Object.hasOwn(BCP47_LANGUAGE_MAP, lower)) {
    return BCP47_LANGUAGE_MAP[lower]
  }
  const primary = lower.split('-')[0] ?? ''
  if (primary && primary !== 'zh' && Object.hasOwn(BCP47_LANGUAGE_MAP, primary)) {
    return BCP47_LANGUAGE_MAP[primary]
  }
  return null
}

/**
 * Resolve the canonical BCP 47 `lang` attribute value for a search result item.
 * Returns `null` when the locale is empty, unknown, or matches `currentLang`
 * so same-language results inherit the document `lang` without redundant overrides.
 */
export function resolveSearchResultLang(lang: string, currentLang: string): string | null {
  const resolvedLang = normalizeBcp47LanguageTag(lang)
  if (!resolvedLang) {
    return null
  }
  const resolvedCurrent = normalizeBcp47LanguageTag(currentLang)
  if (resolvedCurrent && resolvedLang === resolvedCurrent) {
    return null
  }
  return resolvedLang
}

interface VariantEntry<T extends SearchResultCandidate> {
  item: T
  lang: string
  score: number
  excerptLength: number
  firstIndex: number
}

interface SearchResultGroup<T extends SearchResultCandidate> {
  canonicalPath: string | null
  groupKey: string
  groupScore: number
  firstIndex: number
  variants: Map<string, VariantEntry<T>>
}

function isBetterVariant<T extends SearchResultCandidate>(
  next: VariantEntry<T>,
  current: VariantEntry<T>,
): boolean {
  if (next.score !== current.score) {
    return next.score > current.score
  }
  if (next.excerptLength !== current.excerptLength) {
    return next.excerptLength > current.excerptLength
  }
  return next.firstIndex < current.firstIndex
}

function pickPreferredVariant<T extends SearchResultCandidate>(
  group: SearchResultGroup<T>,
  preferredLangOrder: readonly string[],
): VariantEntry<T> {
  const allVariants = Array.from(group.variants.values())

  for (const preferred of preferredLangOrder) {
    const preferredLower = preferred.toLowerCase()
    let bestForLang: VariantEntry<T> | null = null
    for (const variant of allVariants) {
      if (variant.lang.toLowerCase() !== preferredLower) {
        continue
      }
      if (!bestForLang || isBetterVariant(variant, bestForLang)) {
        bestForLang = variant
      }
    }
    if (bestForLang) {
      return bestForLang
    }
  }

  let highest = allVariants[0]
  for (let i = 1; i < allVariants.length; i++) {
    if (isBetterVariant(allVariants[i], highest)) {
      highest = allVariants[i]
    }
  }
  return highest
}

export function collapseAndRankSearchResults<T extends SearchResultCandidate>(
  candidates: readonly T[],
  options: MultilingualSearchLocaleConfig & {
    query?: string
    maxResults?: number
  },
): Array<CollapsedSearchResult<T>> {
  const {
    query = '',
    currentLang,
    defaultLocale = 'zh',
    moreLocales = ['en', 'ja'],
    basePath = '',
    siteOrigins,
    articleCollections = DEFAULT_ARTICLE_COLLECTIONS,
    maxResults,
  } = options

  const groups = new Map<string, SearchResultGroup<T>>()

  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i]
    const parsed = parseCanonicalSearchUrl(candidate.url, {
      defaultLocale,
      moreLocales,
      basePath,
      siteOrigins,
      articleCollections,
    })

    const score = typeof candidate.score === 'number' && Number.isFinite(candidate.score)
      ? candidate.score
      : 0
    const variantKey = parsed.canonicalPath
      ? (parsed.lang.toLowerCase() || parsed.variantUrlKey)
      : parsed.variantUrlKey
    const variant: VariantEntry<T> = {
      item: candidate,
      lang: parsed.lang,
      score,
      excerptLength: candidate.excerpt?.length ?? 0,
      firstIndex: i,
    }

    const existingGroup = groups.get(parsed.groupKey)
    if (!existingGroup) {
      groups.set(parsed.groupKey, {
        canonicalPath: parsed.canonicalPath,
        groupKey: parsed.groupKey,
        groupScore: score,
        firstIndex: i,
        variants: new Map([[variantKey, variant]]),
      })
      continue
    }

    if (score > existingGroup.groupScore) {
      existingGroup.groupScore = score
    }

    const existingVariant = existingGroup.variants.get(variantKey)
    if (!existingVariant || isBetterVariant(variant, existingVariant)) {
      existingGroup.variants.set(variantKey, variant)
    }
  }

  const preferredLangOrder = resolvePreferredLangOrder(query, {
    currentLang,
    defaultLocale,
    moreLocales,
  })
  const currentLangLower = currentLang.trim().toLowerCase()

  const ranked = Array.from(groups.values()).map((group) => {
    const displayed = pickPreferredVariant(group, preferredLangOrder)
    return {
      item: displayed.item,
      canonicalPath: group.canonicalPath,
      groupKey: group.groupKey,
      groupScore: group.groupScore,
      lang: displayed.lang,
      langBadge: formatLanguageBadge(displayed.lang, currentLang),
      firstIndex: group.firstIndex,
    }
  })

  ranked.sort((a, b) => {
    // Pure relevance sorting: NO soft boost.
    if (b.groupScore !== a.groupScore) {
      return b.groupScore - a.groupScore
    }
    // Break exact ties only by preferring currentLang, then deterministic order.
    const aCurrent = a.lang.toLowerCase() === currentLangLower ? 0 : 1
    const bCurrent = b.lang.toLowerCase() === currentLangLower ? 0 : 1
    if (aCurrent !== bCurrent) {
      return aCurrent - bCurrent
    }
    return a.firstIndex - b.firstIndex
  })

  const sliced = maxResults !== undefined ? ranked.slice(0, Math.max(1, maxResults)) : ranked
  return sliced.map(({ firstIndex: _firstIndex, ...entry }) => entry)
}
