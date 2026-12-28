import { collapseAndRankSearchResults } from './multilingual-search'

export const DEFAULT_AI_SEARCH_MAX_RESULTS = 8
export const DEFAULT_AI_SEARCH_TIMEOUT_MS = 5000
export const MIN_AI_SEARCH_TIMEOUT_MS = 500
export const MAX_AI_SEARCH_TIMEOUT_MS = 60_000
export const AI_SEARCH_DEBOUNCE_MS = 600
export const DEFAULT_ASK_AI_TIMEOUT_MS = 15000
export const MIN_ASK_AI_TIMEOUT_MS = 1000
export const MAX_ASK_AI_TIMEOUT_MS = 120_000
export const AI_SEARCH_CACHE_MAX_ENTRIES = 64
export const MAX_EXCERPT_LENGTH = 220

/**
 * Pattern source matching Cloudflare AI Search crawler and common headless
 * browser crawler user agents. Passed to the existing inline GA4 script in
 * `Head.astro` when `seo.filterGaCrawler` is enabled.
 */
export const GA_CRAWLER_UA_PATTERN_SOURCE = 'Cloudflare-AI-Search(?:-External)?|HeadlessChrome|PhantomJS|Puppeteer|Playwright'

const GA_CRAWLER_UA_REGEX = new RegExp(GA_CRAWLER_UA_PATTERN_SOURCE, 'i')

const NOISE_PATH_REGEX = /(?:^|\/)(?:atom\.xml|rss\.xml|sitemap[^/]*\.xml|llms[^/]*\.txt|robots\.txt)$/i

const HTML_ENTITY_MAP: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: '\'',
  nbsp: ' ',
}

export interface RawAiSearchChunk {
  id?: string
  type?: string
  score?: number
  text?: string
  url?: string
  title?: string
  description?: string
  item?: {
    key?: string
    timestamp?: number
    metadata?: {
      title?: string
      description?: string
      image?: string
    }
  }
}

export interface AiSearchResult {
  url: string
  title: string
  excerpt: string
  score: number
  locale: string
  langBadge?: string | null
}

export interface AskAiSource extends AiSearchResult {
  citationIndex: number
}

export interface AskAiNormalizedSources {
  sources: AskAiSource[]
  /** Maps every original 1-based chunk index to the canonical visible source citationIndex. */
  citationIndexMap: Map<number, number>
}

export interface NormalizeAiSearchOptions {
  currentLang: string
  query?: string
  defaultLocale?: string
  moreLocales?: readonly string[]
  basePath?: string
  siteOrigins?: readonly string[]
  maxResults?: number
}

export interface AskAiResponse {
  answer: string
  sources: AskAiSource[]
  citationIndexMap: Map<number, number>
}

export type AnswerSegment
  = | { type: 'text', text: string }
    | { type: 'cite', index: number }

export interface AskAiSseEvent {
  deltaText: string
  chunks?: RawAiSearchChunk[]
  done: boolean
}

export interface BoundedSearchCache<T> {
  get: (key: string) => T | undefined
  set: (key: string, value: T) => void
  clear: () => void
  readonly size: number
}

export function isFilteredGaCrawlerUserAgent(userAgent: string | undefined | null): boolean {
  if (!userAgent) {
    return false
  }
  return GA_CRAWLER_UA_REGEX.test(userAgent)
}

export function normalizeAiSearchEndpoint(raw: string | undefined | null): string {
  const trimmed = typeof raw === 'string' ? raw.trim() : ''
  if (!trimmed || /[?#]/.test(trimmed)) {
    return ''
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return ''
    }
    if (parsed.search || parsed.hash) {
      return ''
    }
    return trimmed.replace(/\/+$/, '')
  }
  catch {
    return ''
  }
}

export function normalizeSearchQuery(query: string): string {
  return query.trim().replace(/\s+/g, ' ').toLowerCase()
}

export function validateSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null
  }
  const trimmed = raw.trim()
  if (!trimmed) {
    return null
  }
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null
    }
    return parsed.href
  }
  catch {
    return null
  }
}

export function isNoiseSearchUrl(href: string): boolean {
  try {
    const parsed = new URL(href)
    const pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    return NOISE_PATH_REGEX.test(pathname)
  }
  catch {
    return true
  }
}

export function normalizeDedupeUrl(href: string): string {
  try {
    const parsed = new URL(href)
    let pathname = parsed.pathname.replace(/\/+$/, '') || '/'
    if (pathname.length > 5 && pathname.endsWith('.html')) {
      pathname = pathname.slice(0, -5) || '/'
    }
    return `${parsed.origin}${pathname}${parsed.search}`
  }
  catch {
    return href
  }
}

export function detectUrlLocale(
  href: string,
  defaultLocale = 'zh',
  moreLocales: readonly string[] = ['en', 'ja'],
  basePath = '',
): string {
  try {
    const parsed = new URL(href)
    let pathname = parsed.pathname
    const normalizedBase = basePath.trim().replace(/\/+$/, '')
    if (normalizedBase && normalizedBase !== '/' && pathname.startsWith(`${normalizedBase}/`)) {
      pathname = pathname.slice(normalizedBase.length)
    }
    const firstSegment = pathname.replace(/^\/+/, '').split('/')[0]?.toLowerCase() ?? ''
    if (firstSegment && moreLocales.includes(firstSegment)) {
      return firstSegment
    }
    return defaultLocale
  }
  catch {
    return defaultLocale
  }
}

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (match, entity: string) => {
    const lower = entity.toLowerCase()
    if (Object.hasOwn(HTML_ENTITY_MAP, lower)) {
      return HTML_ENTITY_MAP[lower]
    }
    if (lower.startsWith('#x')) {
      const code = Number.parseInt(lower.slice(2), 16)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match
    }
    if (lower.startsWith('#')) {
      const code = Number.parseInt(lower.slice(1), 10)
      return Number.isFinite(code) && code > 0 && code <= 0x10FFFF ? String.fromCodePoint(code) : match
    }
    return match
  })
}

function stripTagsAndFences(input: string): string {
  let cleaned = input.replace(/\r\n?/g, '\n')
  // Remove leading YAML frontmatter block if Cloudflare indexed raw markdown.
  cleaned = cleaned.replace(/^---\n[\s\S]*?\n---\n?/, '')
  // Remove script/style blocks and HTML comments before stripping tags.
  cleaned = cleaned.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
  cleaned = cleaned.replace(/<!--[\s\S]*?-->/g, ' ')
  cleaned = cleaned.replace(/<[^>]+>/g, ' ')
  return decodeHtmlEntities(cleaned)
}

export function stripMarkdownAndHtml(raw: string | undefined | null): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return ''
  }

  let cleaned = stripTagsAndFences(raw)
  // Strip Markdown code fences, inline code, images, links, headings, emphasis, footnotes.
  cleaned = cleaned.replace(/```[^\n]*\n?/g, ' ')
  cleaned = cleaned.replace(/`([^`]+)`/g, '$1')
  cleaned = cleaned.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  cleaned = cleaned.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
  cleaned = cleaned.replace(/\[\^[^\]]+\]/g, '')
  cleaned = cleaned.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  cleaned = cleaned.replace(/^\s{0,3}>\s?/gm, '')
  cleaned = cleaned.replace(/^\s*[-*+]\s+/gm, '')
  cleaned = cleaned.replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
  cleaned = cleaned.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?;:]|$)/g, '$1$2')
  cleaned = cleaned.replace(/(^|[\s(])_([^_\n]+)_(?=[\s).,!?;:]|$)/g, '$1$2')

  return cleaned.replace(/\s+/g, ' ').trim()
}

export function sanitizeAskAnswerText(raw: string | undefined | null): string {
  if (typeof raw !== 'string' || !raw.trim()) {
    return ''
  }

  let cleaned = stripTagsAndFences(raw)
  cleaned = cleaned.replace(/```[^\n]*\n?/g, '')
  cleaned = cleaned.replace(/`([^`]+)`/g, '$1')
  cleaned = cleaned.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
  cleaned = cleaned.replace(/\[([^\]]+)\]\((?:https?:\/\/|\/)[^)]*\)/g, '$1')
  cleaned = cleaned.replace(/^\s{0,3}#{1,6}\s+/gm, '')
  cleaned = cleaned.replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
  cleaned = cleaned.replace(/[ \t]+\n/g, '\n')
  cleaned = cleaned.replace(/\n{3,}/g, '\n\n')
  return cleaned.trim()
}

export function buildExcerpt(
  text: string | undefined,
  description: string | undefined,
  maxLength = MAX_EXCERPT_LENGTH,
): string {
  const cleanText = stripMarkdownAndHtml(text)
  const cleanDesc = stripMarkdownAndHtml(description)
  const chosen = cleanText.length >= 20 ? cleanText : (cleanDesc || cleanText)
  if (!chosen || chosen.length <= maxLength) {
    return chosen
  }
  return `${chosen.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`
}

function fallbackTitleFromUrl(href: string): string {
  try {
    const parsed = new URL(href)
    const segments = parsed.pathname.split('/').filter(Boolean)
    const last = segments.at(-1)
    if (!last) {
      return parsed.hostname
    }
    try {
      return decodeURIComponent(last).replace(/[-_]+/g, ' ')
    }
    catch {
      return last
    }
  }
  catch {
    return href
  }
}

export function extractRawChunks(payload: unknown): RawAiSearchChunk[] {
  // Cloudflare AI Search SSE `event: chunks` emits a standalone bare JSON array.
  if (Array.isArray(payload)) {
    return payload.filter((item): item is RawAiSearchChunk => Boolean(item) && typeof item === 'object')
  }
  if (!payload || typeof payload !== 'object') {
    return []
  }
  const obj = payload as Record<string, unknown>
  if (obj.success === false) {
    return []
  }

  if (obj.result && typeof obj.result === 'object') {
    const result = obj.result as Record<string, unknown>
    if (Array.isArray(result.chunks)) {
      return result.chunks as RawAiSearchChunk[]
    }
    if (Array.isArray(result.data)) {
      return result.data as RawAiSearchChunk[]
    }
  }

  if (Array.isArray(obj.chunks)) {
    return obj.chunks as RawAiSearchChunk[]
  }
  if (Array.isArray(obj.sources)) {
    return obj.sources as RawAiSearchChunk[]
  }
  if (Array.isArray(obj.data)) {
    return obj.data as RawAiSearchChunk[]
  }
  return []
}

function normalizeChunk(
  chunk: RawAiSearchChunk,
  defaultLocale: string,
  moreLocales: readonly string[],
  basePath: string,
): { dedupeKey: string, result: AiSearchResult } | null {
  if (!chunk || typeof chunk !== 'object') {
    return null
  }
  const rawUrl = chunk.item?.key ?? chunk.url
  const safeUrl = validateSafeHttpUrl(rawUrl)
  if (!safeUrl || isNoiseSearchUrl(safeUrl)) {
    return null
  }

  const score = typeof chunk.score === 'number' && Number.isFinite(chunk.score) ? chunk.score : 0
  const rawTitle = chunk.item?.metadata?.title ?? chunk.title
  const title = stripMarkdownAndHtml(rawTitle) || fallbackTitleFromUrl(safeUrl)
  const excerpt = buildExcerpt(chunk.text, chunk.item?.metadata?.description ?? chunk.description)
  const locale = detectUrlLocale(safeUrl, defaultLocale, moreLocales, basePath)

  return {
    dedupeKey: normalizeDedupeUrl(safeUrl),
    result: {
      url: safeUrl,
      title,
      excerpt,
      score,
      locale,
    },
  }
}

function extractPayloadSearchQuery(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ''
  }
  const obj = payload as Record<string, unknown>
  if (obj.result && typeof obj.result === 'object') {
    const result = obj.result as Record<string, unknown>
    if (typeof result.search_query === 'string') {
      return result.search_query
    }
  }
  if (typeof obj.search_query === 'string') {
    return obj.search_query
  }
  return ''
}

/**
 * Normalize and rank `/search` chunks: filters noise & unsafe URLs, collapses
 * same-slug translations via canonicalPath, picks the preferred language
 * variant (with query-script override only for explicit non-Latin scripts),
 * and sorts strictly by pure group relevance score (NO soft boost).
 */
export function normalizeAiSearchResults(
  payload: unknown,
  options: NormalizeAiSearchOptions,
): AiSearchResult[] {
  const {
    currentLang,
    query,
    defaultLocale = 'zh',
    moreLocales = ['en', 'ja'],
    basePath = '',
    siteOrigins,
    maxResults = DEFAULT_AI_SEARCH_MAX_RESULTS,
  } = options

  const chunks = extractRawChunks(payload)
  const normalizedChunks: AiSearchResult[] = []

  for (const chunk of chunks) {
    const normalized = normalizeChunk(chunk, defaultLocale, moreLocales, basePath)
    if (normalized) {
      normalizedChunks.push(normalized.result)
    }
  }

  const effectiveQuery = query !== undefined ? query : extractPayloadSearchQuery(payload)
  const collapsed = collapseAndRankSearchResults(normalizedChunks, {
    query: effectiveQuery,
    currentLang,
    defaultLocale,
    moreLocales,
    basePath,
    siteOrigins,
    maxResults,
  })

  return collapsed.map(entry => ({
    ...entry.item,
    score: entry.groupScore,
    locale: entry.lang,
    langBadge: entry.langBadge,
  }))
}

/**
 * Normalize Ask AI sources while strictly preserving each source's original
 * 1-based citation identity (NO locale/score re-ranking).
 *
 * - Filtered middle noise/unsafe chunks leave their original index unmapped so
 *   subsequent citations never shift onto the wrong article.
 * - Duplicate normalized URLs map their later index to the canonical source's
 *   `citationIndex`.
 * - Sources beyond `maxResults` remain unmapped so no citation chip points to
 *   a missing or wrong row.
 */
export function normalizeAskAiSources(
  payload: unknown,
  options: NormalizeAiSearchOptions,
): AskAiNormalizedSources {
  const {
    defaultLocale = 'zh',
    moreLocales = ['en', 'ja'],
    basePath = '',
    maxResults = DEFAULT_AI_SEARCH_MAX_RESULTS,
  } = options

  const chunks = extractRawChunks(payload)
  const limit = Math.max(1, maxResults)
  const sources: AskAiSource[] = []
  const byDedupeKey = new Map<string, AskAiSource>()
  const citationIndexMap = new Map<number, number>()

  for (let i = 0; i < chunks.length; i++) {
    const rawCitationIndex = i + 1
    const normalized = normalizeChunk(chunks[i], defaultLocale, moreLocales, basePath)
    if (!normalized) {
      continue
    }

    const existing = byDedupeKey.get(normalized.dedupeKey)
    if (existing) {
      citationIndexMap.set(rawCitationIndex, existing.citationIndex)
      if (
        normalized.result.score > existing.score
        || (normalized.result.score === existing.score && normalized.result.excerpt.length > existing.excerpt.length)
      ) {
        existing.score = normalized.result.score
        if (normalized.result.excerpt) {
          existing.excerpt = normalized.result.excerpt
        }
      }
      continue
    }

    if (sources.length >= limit) {
      continue
    }

    const entry: AskAiSource = {
      ...normalized.result,
      citationIndex: rawCitationIndex,
    }
    sources.push(entry)
    byDedupeKey.set(normalized.dedupeKey, entry)
    citationIndexMap.set(rawCitationIndex, rawCitationIndex)
  }

  return { sources, citationIndexMap }
}

function extractAnswerString(payload: unknown): string {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return ''
  }
  const obj = payload as Record<string, unknown>

  if (Array.isArray(obj.choices) && obj.choices.length > 0) {
    const first = obj.choices[0] as Record<string, unknown> | undefined
    const message = first?.message as Record<string, unknown> | undefined
    if (typeof message?.content === 'string') {
      return message.content
    }
    const delta = first?.delta as Record<string, unknown> | undefined
    if (typeof delta?.content === 'string') {
      return delta.content
    }
  }

  if (obj.result && typeof obj.result === 'object') {
    const result = obj.result as Record<string, unknown>
    if (typeof result.response === 'string') {
      return result.response
    }
    if (typeof result.answer === 'string') {
      return result.answer
    }
  }

  if (typeof obj.response === 'string') {
    return obj.response
  }
  if (typeof obj.answer === 'string') {
    return obj.answer
  }

  return ''
}

export function extractAskAiJsonResponse(
  payload: unknown,
  options: NormalizeAiSearchOptions,
): AskAiResponse {
  const answer = sanitizeAskAnswerText(extractAnswerString(payload))
  const { sources, citationIndexMap } = normalizeAskAiSources(payload, options)
  return { answer, sources, citationIndexMap }
}

export function parseAskAiSseEventData(rawData: string): AskAiSseEvent {
  const trimmed = rawData.trim()
  if (!trimmed) {
    return { deltaText: '', done: false }
  }
  if (trimmed === '[DONE]') {
    return { deltaText: '', done: true }
  }

  try {
    const parsed = JSON.parse(trimmed) as unknown
    const deltaText = extractAnswerString(parsed)
    const chunks = extractRawChunks(parsed)
    return {
      deltaText,
      ...(chunks.length > 0 ? { chunks } : {}),
      done: false,
    }
  }
  catch {
    return { deltaText: '', done: false }
  }
}

export function splitTextWithCitations(
  text: string,
  citationLookup: ReadonlyMap<number, number> | number,
): AnswerSegment[] {
  if (!text) {
    return []
  }

  const resolveCitation = (rawNum: number): number | null => {
    if (typeof citationLookup === 'number') {
      return rawNum >= 1 && rawNum <= citationLookup ? rawNum : null
    }
    return citationLookup.get(rawNum) ?? null
  }

  const segments: AnswerSegment[] = []
  const pattern = /\[(\d+)\]/g
  let lastIndex = 0

  for (const match of text.matchAll(pattern)) {
    const matchIndex = match.index ?? 0
    const rawNum = Number.parseInt(match[1], 10)
    if (!Number.isInteger(rawNum) || rawNum < 1) {
      continue
    }
    const targetIndex = resolveCitation(rawNum)
    if (targetIndex === null) {
      continue
    }

    if (matchIndex > lastIndex) {
      segments.push({ type: 'text', text: text.slice(lastIndex, matchIndex) })
    }
    segments.push({ type: 'cite', index: targetIndex })
    lastIndex = matchIndex + match[0].length
  }

  if (lastIndex < text.length) {
    segments.push({ type: 'text', text: text.slice(lastIndex) })
  }

  return segments
}

export function raceWithAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) {
    return Promise.reject(new DOMException('The operation was aborted.', 'AbortError'))
  }

  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException('The operation was aborted.', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        resolve(value)
      },
      (error) => {
        signal.removeEventListener('abort', onAbort)
        reject(error)
      },
    )
  })
}

export function createSearchResultCache<T>(
  maxEntries = AI_SEARCH_CACHE_MAX_ENTRIES,
): BoundedSearchCache<T> {
  const store = new Map<string, T>()

  return {
    get(key: string): T | undefined {
      if (!store.has(key)) {
        return undefined
      }
      const value = store.get(key) as T
      // Refresh insertion order for LRU eviction.
      store.delete(key)
      store.set(key, value)
      return value
    },
    set(key: string, value: T): void {
      if (store.has(key)) {
        store.delete(key)
      }
      store.set(key, value)
      while (store.size > maxEntries) {
        const oldestKey = store.keys().next().value
        if (oldestKey === undefined) {
          break
        }
        store.delete(oldestKey)
      }
    },
    clear(): void {
      store.clear()
    },
    get size(): number {
      return store.size
    },
  }
}
