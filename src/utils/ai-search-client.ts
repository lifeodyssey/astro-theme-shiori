import type { AiSearchResult } from '@/utils/ai-search'
import {
  AI_SEARCH_DEBOUNCE_MS,
  createSearchResultCache,
  DEFAULT_AI_SEARCH_MAX_RESULTS,
  DEFAULT_AI_SEARCH_TIMEOUT_MS,
  isNoiseSearchUrl,
  MIN_AI_SEARCH_TIMEOUT_MS,
  normalizeAiSearchResults,
  normalizeSearchQuery,
  raceWithAbort,
  stripMarkdownAndHtml,
  validateSafeHttpUrl,
} from '@/utils/ai-search'
import { collapseAndRankSearchResults, formatLanguageBadge } from '@/utils/multilingual-search'

export interface MountAiSearchOptions {
  endpoint: string
  maxResults: number
  timeoutMs: number
  fallbackToPagefind: boolean
  fallbackOnEmpty: boolean
  basePath: string
  siteOrigins?: string[]
  currentLang: string
  defaultLocale: string
  moreLocales: string[]
  placeholder: string
  searchLabel: string
  loadingLabel: string
  errorLabel: string
  noResultsLabel: string
  resultsFoundLabel: string
}

interface PagefindCoreResultData {
  url?: string
  excerpt?: string
  meta?: {
    title?: string
  }
}

interface PagefindCoreApi {
  init?: () => Promise<void>
  destroy?: () => Promise<void>
  search: (query: string) => Promise<{
    results: Array<{
      score?: number
      data: () => Promise<PagefindCoreResultData>
    }>
  }>
}

interface AiSearchController {
  focusInput: () => void
  abortPending: () => void
  cleanup: () => void
}

type SearchSource = 'ai-search' | 'pagefind'

interface CachedSearchEntry {
  items: AiSearchResult[]
  source: SearchSource
}

const MIN_PAGEFIND_FALLBACK_CANDIDATES = 24

const searchCache = createSearchResultCache<CachedSearchEntry>()
const mountedControllers = new WeakMap<HTMLElement, AiSearchController>()
const activeCleanups = new Set<() => void>()

let pagefindCorePromise: Promise<PagefindCoreApi> | null = null
let pagefindCoreKey = ''
let beforeSwapListenerBound = false

function cleanupAllAiSearchControllers() {
  for (const cleanup of Array.from(activeCleanups)) {
    cleanup()
  }
}

function bindBeforeSwapCleanup() {
  if (beforeSwapListenerBound || typeof document === 'undefined') {
    return
  }
  beforeSwapListenerBound = true
  document.addEventListener('astro:before-swap', cleanupAllAiSearchControllers)
}

function getDocumentLangKey(): string {
  if (typeof document === 'undefined') {
    return ''
  }
  return (document.documentElement.getAttribute('lang') || '').trim().toLowerCase()
}

function loadPagefindCore(basePath: string): Promise<PagefindCoreApi> {
  const normalizedBase = basePath.trim().replace(/\/+$/, '')
  const nextKey = `${normalizedBase}::${getDocumentLangKey()}`

  if (pagefindCorePromise && pagefindCoreKey === nextKey) {
    return pagefindCorePromise
  }

  const previousPromise = pagefindCorePromise
  const moduleUrl = `${normalizedBase}/pagefind/pagefind.js`

  const promise = (async () => {
    if (previousPromise) {
      try {
        const previous = await previousPromise
        await previous.destroy?.()
      }
      catch {
        // Ignore cleanup failure from an earlier language session.
      }
    }
    const mod = await (import(/* @vite-ignore */ moduleUrl) as Promise<PagefindCoreApi>)
    if (!mod || typeof mod.search !== 'function') {
      throw new Error('Invalid Pagefind module')
    }
    if (typeof mod.init === 'function') {
      await mod.init()
    }
    return mod
  })()

  pagefindCoreKey = nextKey
  pagefindCorePromise = promise
  promise.catch(() => {
    if (pagefindCorePromise === promise) {
      pagefindCorePromise = null
      pagefindCoreKey = ''
    }
  })
  return promise
}

function warmPagefindCore(
  options: Pick<MountAiSearchOptions, 'basePath' | 'fallbackToPagefind' | 'fallbackOnEmpty'>,
): void {
  if (!options.fallbackToPagefind && !options.fallbackOnEmpty) {
    return
  }
  void loadPagefindCore(options.basePath).catch(() => {
    // Swallow background warm-up errors until a fallback actually executes.
  })
}

function resolveClientSiteOrigins(configured?: readonly string[]): string[] {
  const origins = new Set<string>()
  if (configured) {
    for (const origin of configured) {
      const trimmed = origin.trim()
      if (trimmed) {
        origins.add(trimmed)
      }
    }
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    origins.add(window.location.origin)
  }
  return Array.from(origins)
}

function createMagnifierIcon(): SVGSVGElement {
  const svgNs = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(svgNs, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('width', '14')
  svg.setAttribute('height', '14')
  svg.setAttribute('fill', 'none')
  svg.setAttribute('stroke', 'currentColor')
  svg.setAttribute('stroke-width', '1.75')
  svg.setAttribute('stroke-linecap', 'round')
  svg.setAttribute('stroke-linejoin', 'round')
  svg.setAttribute('aria-hidden', 'true')

  const circle = document.createElementNS(svgNs, 'circle')
  circle.setAttribute('cx', '11')
  circle.setAttribute('cy', '11')
  circle.setAttribute('r', '7')
  const path = document.createElementNS(svgNs, 'path')
  path.setAttribute('d', 'm20 20-3.5-3.5')

  svg.append(circle, path)
  return svg
}

function formatResultCountMessage(count: number, options: MountAiSearchOptions): string {
  if (count === 0) {
    return options.noResultsLabel
  }
  return `${count} ${options.resultsFoundLabel}`.trim()
}

function resolvePagefindUrl(rawUrl: string | undefined): string | null {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return null
  }
  try {
    const resolved = new URL(rawUrl, window.location.origin).href
    return validateSafeHttpUrl(resolved)
  }
  catch {
    return null
  }
}

export function mountAiSearchUI(
  container: HTMLElement,
  options: MountAiSearchOptions,
): AiSearchController {
  const existing = mountedControllers.get(container)
  if (existing) {
    warmPagefindCore(options)
    return existing
  }

  bindBeforeSwapCleanup()
  container.textContent = ''

  const root = document.createElement('div')
  root.className = 'ai-search-ui'

  const form = document.createElement('form')
  form.className = 'ai-search-form'
  form.setAttribute('role', 'search')

  const iconWrap = document.createElement('span')
  iconWrap.className = 'ai-search-icon'
  iconWrap.setAttribute('aria-hidden', 'true')
  iconWrap.appendChild(createMagnifierIcon())

  const input = document.createElement('input')
  input.type = 'search'
  input.className = 'ai-search-input'
  input.autocomplete = 'off'
  input.spellcheck = false
  input.placeholder = options.placeholder
  input.setAttribute('aria-label', options.searchLabel || 'Search')

  form.append(iconWrap, input)

  const resultsArea = document.createElement('div')
  resultsArea.className = 'ai-search-results-area'
  resultsArea.hidden = true

  const messageEl = document.createElement('p')
  messageEl.className = 'ai-search-message'
  messageEl.hidden = true

  const resultsList = document.createElement('ol')
  resultsList.className = 'ai-search-results'

  resultsArea.append(messageEl, resultsList)
  root.append(form, resultsArea)
  container.appendChild(root)

  const statusRegion = document.createElement('div')
  statusRegion.className = 'sr-only'
  statusRegion.setAttribute('role', 'status')
  statusRegion.setAttribute('aria-live', 'polite')
  statusRegion.setAttribute('aria-atomic', 'true')
  statusRegion.setAttribute('data-ai-search-status', '')
  if (container.parentElement) {
    container.insertAdjacentElement('afterend', statusRegion)
  }
  else {
    container.appendChild(statusRegion)
  }

  const listenerController = new AbortController()
  const { signal } = listenerController

  let debounceTimerId: number | null = null
  let cancelActiveRequest: (() => void) | null = null
  let requestSeq = 0
  let isSearching = false
  let disposed = false

  const announce = (text: string) => {
    if (disposed || !statusRegion.isConnected) {
      return
    }
    statusRegion.textContent = ''
    window.requestAnimationFrame(() => {
      if (!disposed && statusRegion.isConnected) {
        statusRegion.textContent = text
      }
    })
  }

  const clearPendingWork = () => {
    if (debounceTimerId !== null) {
      window.clearTimeout(debounceTimerId)
      debounceTimerId = null
    }
    if (cancelActiveRequest) {
      const cancel = cancelActiveRequest
      cancelActiveRequest = null
      cancel()
    }
  }

  const clearResults = () => {
    isSearching = false
    resultsArea.hidden = true
    resultsArea.removeAttribute('data-search-source')
    messageEl.hidden = true
    messageEl.textContent = ''
    resultsList.textContent = ''
    statusRegion.textContent = ''
  }

  const renderMessage = (text: string, announceToSr = true) => {
    resultsArea.hidden = false
    resultsList.textContent = ''
    messageEl.hidden = false
    messageEl.textContent = text
    if (announceToSr) {
      announce(text)
    }
  }

  const renderResults = (items: AiSearchResult[], source: SearchSource) => {
    isSearching = false
    resultsArea.hidden = false
    resultsArea.dataset.searchSource = source
    resultsList.textContent = ''

    const summary = formatResultCountMessage(items.length, options)
    messageEl.hidden = false
    messageEl.textContent = summary
    announce(summary)

    for (const item of items) {
      const li = document.createElement('li')
      li.className = 'ai-search-result'

      const header = document.createElement('div')
      header.className = 'ai-search-result-header'

      const link = document.createElement('a')
      link.className = 'ai-search-result-link'
      link.href = item.url
      link.textContent = item.title
      header.appendChild(link)

      const badgeText = item.langBadge !== undefined
        ? item.langBadge
        : formatLanguageBadge(item.locale, options.currentLang)
      if (badgeText) {
        const badge = document.createElement('span')
        badge.className = 'ai-search-result-locale'
        badge.textContent = badgeText
        header.appendChild(badge)
      }

      li.appendChild(header)

      if (item.excerpt) {
        const excerpt = document.createElement('p')
        excerpt.className = 'ai-search-result-excerpt'
        excerpt.textContent = item.excerpt
        li.appendChild(excerpt)
      }

      resultsList.appendChild(li)
    }
  }

  const runPagefindFallback = async (query: string, seq: number, cacheKey: string | null) => {
    try {
      const pagefind = await loadPagefindCore(options.basePath)
      if (disposed || seq !== requestSeq) {
        return
      }

      const search = await pagefind.search(query)
      if (disposed || seq !== requestSeq) {
        return
      }

      const maxResults = Math.max(1, options.maxResults || DEFAULT_AI_SEARCH_MAX_RESULTS)
      const localeCount = 1 + options.moreLocales.length
      const fetchLimit = Math.max(maxResults * localeCount, MIN_PAGEFIND_FALLBACK_CANDIDATES)
      const rawEntries = search.results.slice(0, fetchLimit)
      const rawData = await Promise.all(
        rawEntries.map(async (entry, index) => ({
          data: await entry.data(),
          score: typeof entry.score === 'number' && Number.isFinite(entry.score)
            ? entry.score
            : (rawEntries.length - index),
        })),
      )
      if (disposed || seq !== requestSeq) {
        return
      }

      const candidates: AiSearchResult[] = []
      for (const { data, score } of rawData) {
        const safeUrl = resolvePagefindUrl(data.url)
        if (!safeUrl || isNoiseSearchUrl(safeUrl)) {
          continue
        }
        const title = stripMarkdownAndHtml(data.meta?.title) || safeUrl
        const excerpt = stripMarkdownAndHtml(data.excerpt)
        candidates.push({
          url: safeUrl,
          title,
          excerpt,
          score,
          locale: options.defaultLocale,
        })
      }

      const collapsed = collapseAndRankSearchResults(candidates, {
        query,
        currentLang: options.currentLang,
        defaultLocale: options.defaultLocale,
        moreLocales: options.moreLocales,
        basePath: options.basePath,
        siteOrigins: resolveClientSiteOrigins(options.siteOrigins),
        maxResults,
      })

      const items: AiSearchResult[] = collapsed.map(entry => ({
        ...entry.item,
        score: entry.groupScore,
        locale: entry.lang,
        langBadge: entry.langBadge,
      }))

      if (cacheKey) {
        searchCache.set(cacheKey, { items, source: 'pagefind' })
      }
      renderResults(items, 'pagefind')
    }
    catch (error) {
      console.error('[SearchModal] Silent Pagefind fallback failed:', error)
      if (!disposed && seq === requestSeq) {
        isSearching = false
        resultsArea.removeAttribute('data-search-source')
        renderMessage(options.errorLabel)
      }
    }
  }

  const runQuery = async (rawQuery: string) => {
    const trimmed = rawQuery.trim()
    clearPendingWork()
    const seq = ++requestSeq

    if (!trimmed) {
      clearResults()
      return
    }

    const normalizedKey = `${options.currentLang}::${normalizeSearchQuery(trimmed)}`
    const cached = searchCache.get(normalizedKey)
    if (cached) {
      renderResults(cached.items, cached.source)
      return
    }

    isSearching = true
    renderMessage(options.loadingLabel, false)
    resultsArea.removeAttribute('data-search-source')

    // Each request owns its own AbortController + timeout spanning BOTH headers
    // and full JSON body read; cleared only in this request's finally block.
    const controller = new AbortController()
    const timeoutMs = Math.max(MIN_AI_SEARCH_TIMEOUT_MS, options.timeoutMs || DEFAULT_AI_SEARCH_TIMEOUT_MS)
    const localTimerId = window.setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    const cancelThisRequest = () => {
      window.clearTimeout(localTimerId)
      controller.abort()
    }
    cancelActiveRequest = cancelThisRequest

    let payload: unknown
    let ok = false

    try {
      const response = await raceWithAbort(
        fetch(`${options.endpoint}/search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: trimmed }],
          }),
          signal: controller.signal,
        }),
        controller.signal,
      )

      if (disposed || seq !== requestSeq) {
        return
      }

      if (response.ok) {
        payload = await raceWithAbort(response.json() as Promise<unknown>, controller.signal)
        ok = true
      }
    }
    catch {
      ok = false
    }
    finally {
      window.clearTimeout(localTimerId)
      if (cancelActiveRequest === cancelThisRequest) {
        cancelActiveRequest = null
      }
    }

    if (disposed || seq !== requestSeq) {
      return
    }

    if (!ok) {
      if (options.fallbackToPagefind) {
        await runPagefindFallback(trimmed, seq, null)
      }
      else {
        isSearching = false
        renderMessage(options.errorLabel)
      }
      return
    }

    const results = normalizeAiSearchResults(payload, {
      query: trimmed,
      currentLang: options.currentLang,
      defaultLocale: options.defaultLocale,
      moreLocales: options.moreLocales,
      basePath: options.basePath,
      siteOrigins: resolveClientSiteOrigins(options.siteOrigins),
      maxResults: options.maxResults,
    })

    if (results.length > 0) {
      searchCache.set(normalizedKey, { items: results, source: 'ai-search' })
      renderResults(results, 'ai-search')
      return
    }

    if (options.fallbackOnEmpty) {
      await runPagefindFallback(trimmed, seq, normalizedKey)
    }
    else {
      renderResults([], 'ai-search')
    }
  }

  input.addEventListener('input', () => {
    requestSeq++
    clearPendingWork()
    const value = input.value.trim()
    if (!value) {
      clearResults()
      return
    }
    debounceTimerId = window.setTimeout(() => {
      debounceTimerId = null
      void runQuery(input.value)
    }, AI_SEARCH_DEBOUNCE_MS)
  }, { signal })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void runQuery(input.value)
  }, { signal })

  root.addEventListener('keydown', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') {
      return
    }
    const links = Array.from(resultsList.querySelectorAll<HTMLAnchorElement>('.ai-search-result-link'))
    if (links.length === 0) {
      return
    }
    const active = document.activeElement
    if (event.key === 'ArrowDown') {
      if (active === input) {
        event.preventDefault()
        links[0].focus()
        return
      }
      const idx = links.indexOf(active as HTMLAnchorElement)
      if (idx >= 0 && idx < links.length - 1) {
        event.preventDefault()
        links[idx + 1].focus()
      }
    }
    else if (event.key === 'ArrowUp') {
      const idx = links.indexOf(active as HTMLAnchorElement)
      if (idx === 0) {
        event.preventDefault()
        input.focus()
      }
      else if (idx > 0) {
        event.preventDefault()
        links[idx - 1].focus()
      }
    }
  }, { signal })

  const abortAndResetPending = () => {
    const wasSearching = isSearching
    requestSeq++
    clearPendingWork()
    if (wasSearching) {
      clearResults()
    }
  }

  const modal = container.closest('dialog')
  modal?.addEventListener('close', abortAndResetPending, { signal })

  const cleanup = () => {
    if (disposed) {
      return
    }
    disposed = true
    requestSeq++
    isSearching = false
    clearPendingWork()
    listenerController.abort()
    statusRegion.remove()
    mountedControllers.delete(container)
    activeCleanups.delete(cleanup)
  }

  const controller: AiSearchController = {
    focusInput: () => input.focus(),
    abortPending: abortAndResetPending,
    cleanup,
  }

  mountedControllers.set(container, controller)
  activeCleanups.add(cleanup)
  warmPagefindCore(options)
  return controller
}
