import { collapseAndRankSearchResults, resolveSearchResultLang } from '@/utils/multilingual-search'

export interface PagefindInputOptions {
  searchLabel?: string
  placeholder?: string
}

export interface PagefindTranslations {
  one_result?: string
  many_results?: string
  total_one_result?: string
  total_many_results?: string
  [key: string]: string | undefined
}

export interface MountPagefindOptions extends PagefindInputOptions {
  element: string
  showImages?: boolean
  showSubResults?: boolean
  currentLang?: string
  defaultLocale?: string
  moreLocales?: readonly string[]
  basePath?: string
  translations?: PagefindTranslations
}

type PagefindWindow = Window & {
  PagefindUI?: new (config: {
    element: string
    showImages: boolean
    showSubResults: boolean
    translations?: PagefindTranslations
  }) => unknown
}

const STATUS_DEBOUNCE_MS = 250
const STATUS_REGION_ATTR = 'data-pagefind-status'
const MULTILINGUAL_BADGE_ATTR = 'data-multilingual-badge'
const MULTILINGUAL_COLLAPSED_ATTR = 'data-multilingual-collapsed'
const TRANSIENT_LOADING_PATTERNS = [
  /^(?:searching\b|loading\b|正在搜索|正在搜尋|検索中)/i,
  /を検索しています$/u,
]

interface PagefindController {
  cleanup: () => void
  statusRegion: HTMLElement
}

export interface PagefindReconcileSummary {
  visibleWinnerCount: number
  hiddenDuplicateCount: number
  hasLoadMoreButton: boolean
  hasLoadingItems: boolean
}

interface PagefindReconcileState {
  lastQuery: string
  lastResultsList: HTMLElement | null
  arrivalRanks: WeakMap<HTMLElement, number>
  nextArrivalRank: number
  lastRawMessage: string
  lastWrittenMessage: string | null
  lastSummary: PagefindReconcileSummary | null
}

const mountedControllers = new WeakMap<HTMLElement, PagefindController>()
const reconcileStates = new WeakMap<HTMLElement, PagefindReconcileState>()
const activeCleanups = new Set<() => void>()
let beforeSwapListenerBound = false

function getReconcileState(container: HTMLElement): PagefindReconcileState {
  let state = reconcileStates.get(container)
  if (!state) {
    state = {
      lastQuery: '',
      lastResultsList: null,
      arrivalRanks: new WeakMap<HTMLElement, number>(),
      nextArrivalRank: 0,
      lastRawMessage: '',
      lastWrittenMessage: null,
      lastSummary: null,
    }
    reconcileStates.set(container, state)
  }
  return state
}

function resetReconcileState(
  state: PagefindReconcileState,
  query: string,
  resultsList: HTMLElement | null,
) {
  state.lastQuery = query
  state.lastResultsList = resultsList
  state.arrivalRanks = new WeakMap<HTMLElement, number>()
  state.nextArrivalRank = 0
  state.lastRawMessage = ''
  state.lastWrittenMessage = null
  state.lastSummary = null
}

function cleanupAllPagefindControllers() {
  for (const cleanup of Array.from(activeCleanups)) {
    cleanup()
  }
}

function bindBeforeSwapCleanup() {
  if (beforeSwapListenerBound || typeof document === 'undefined') {
    return
  }
  beforeSwapListenerBound = true
  document.addEventListener('astro:before-swap', cleanupAllPagefindControllers)
}

function ensureStatusRegion(container: HTMLElement): HTMLElement {
  const existing = container.parentElement?.querySelector<HTMLElement>(`:scope > [${STATUS_REGION_ATTR}]`)
    ?? container.querySelector<HTMLElement>(`:scope > [${STATUS_REGION_ATTR}]`)
  if (existing) {
    existing.classList.add('sr-only')
    existing.setAttribute('role', 'status')
    existing.setAttribute('aria-live', 'polite')
    existing.setAttribute('aria-atomic', 'true')
    return existing
  }

  const statusRegion = document.createElement('div')
  statusRegion.className = 'sr-only'
  statusRegion.setAttribute('role', 'status')
  statusRegion.setAttribute('aria-live', 'polite')
  statusRegion.setAttribute('aria-atomic', 'true')
  statusRegion.setAttribute(STATUS_REGION_ATTR, '')

  if (container.parentElement) {
    container.insertAdjacentElement('afterend', statusRegion)
  }
  else {
    container.appendChild(statusRegion)
  }

  return statusRegion
}

function nodeTouchesSelector(
  node: Node | null,
  matchSelector: string,
  ancestorSelector: string,
  descendantSelector = matchSelector,
): boolean {
  if (!node) {
    return false
  }
  if (node instanceof Element) {
    return node.matches(matchSelector)
      || Boolean(node.closest(ancestorSelector))
      || Boolean(node.querySelector(descendantSelector))
  }
  return Boolean(node.parentElement?.closest(ancestorSelector))
}

function hasMatchingMutation(
  records: MutationRecord[],
  matcher: (node: Node | null) => boolean,
): boolean {
  for (const record of records) {
    if (matcher(record.target)) {
      return true
    }
    for (const node of Array.from(record.addedNodes)) {
      if (matcher(node)) {
        return true
      }
    }
    for (const node of Array.from(record.removedNodes)) {
      if (matcher(node)) {
        return true
      }
    }
  }
  return false
}

function nodeTouchesMessage(node: Node | null): boolean {
  return nodeTouchesSelector(node, '.pagefind-ui__message', '.pagefind-ui__message')
}

function nodeTouchesResults(node: Node | null): boolean {
  return nodeTouchesSelector(
    node,
    '.pagefind-ui__results, .pagefind-ui__result, .pagefind-ui__result-link, .pagefind-ui__button',
    '.pagefind-ui__results',
    '.pagefind-ui__results, .pagefind-ui__result, .pagefind-ui__button',
  )
}

export function isTransientPagefindMessage(messageEl: Element | null, text: string): boolean {
  const normalized = text.trim()
  if (!normalized) {
    return true
  }

  if (messageEl) {
    if (messageEl.classList.contains('pagefind-ui__loading')) {
      return true
    }
    const resultsArea = messageEl.closest('.pagefind-ui__results-area')
    if (resultsArea && !resultsArea.querySelector('.pagefind-ui__results')) {
      return true
    }
  }

  return TRANSIENT_LOADING_PATTERNS.some(pattern => pattern.test(normalized))
}

function resolvePagefindCurrentLang(options: MountPagefindOptions): string {
  if (options.currentLang?.trim()) {
    return options.currentLang.trim()
  }
  if (typeof document !== 'undefined') {
    const htmlLang = document.documentElement.getAttribute('lang')?.trim().toLowerCase() ?? ''
    if (htmlLang === 'zh-tw' || htmlLang === 'zh-hk') {
      return 'zh-tw'
    }
    if (htmlLang) {
      return htmlLang.split('-')[0]
    }
  }
  return options.defaultLocale?.trim() || 'zh'
}

function updatePagefindResultLang(element: HTMLElement, langAttr: string | null) {
  const current = element.getAttribute('lang')
  if (!langAttr) {
    if (current !== null) {
      element.removeAttribute('lang')
    }
    return
  }
  if (current !== langAttr) {
    element.setAttribute('lang', langAttr)
  }
}

function updatePagefindResultBadge(titleEl: Element | null, badgeText: string | null) {
  if (!titleEl) {
    return
  }
  const existing = titleEl.querySelector<HTMLElement>(`:scope > [${MULTILINGUAL_BADGE_ATTR}]`)
  if (!badgeText) {
    existing?.remove()
    return
  }
  if (existing) {
    if (existing.getAttribute('aria-hidden') !== 'true') {
      existing.setAttribute('aria-hidden', 'true')
    }
    if (existing.textContent !== badgeText) {
      existing.textContent = badgeText
    }
    return
  }
  const badge = document.createElement('span')
  badge.className = 'pagefind-ui__result-locale'
  badge.setAttribute(MULTILINGUAL_BADGE_ATTR, '')
  badge.setAttribute('aria-hidden', 'true')
  badge.textContent = badgeText
  titleEl.appendChild(badge)
}

function formatLocalizedNumber(value: number, lang: string): string {
  try {
    return new Intl.NumberFormat(lang || undefined).format(value)
  }
  catch {
    return String(value)
  }
}

interface ResultMessageTemplates {
  one_result: string
  many_results: string
  total_one_result: string
  total_many_results: string
}

// Exact Pagefind 1.5.2 templates for all theme-supported locales so collapsed
// counts use single-pass placeholder interpolation instead of guessing field
// positions inside an already-interpolated string.
const PAGEFIND_RESULT_TEMPLATES: Record<string, ResultMessageTemplates> = {
  'de': {
    one_result: '[COUNT] Ergebnis für [SEARCH_TERM]',
    many_results: '[COUNT] Ergebnisse für [SEARCH_TERM]',
    total_one_result: '[COUNT] Ergebnis',
    total_many_results: '[COUNT] Ergebnisse',
  },
  'en': {
    one_result: '[COUNT] result for [SEARCH_TERM]',
    many_results: '[COUNT] results for [SEARCH_TERM]',
    total_one_result: '[COUNT] result',
    total_many_results: '[COUNT] results',
  },
  'es': {
    one_result: '[COUNT] resultado encontrado para [SEARCH_TERM]',
    many_results: '[COUNT] resultados encontrados para [SEARCH_TERM]',
    total_one_result: '[COUNT] resultado',
    total_many_results: '[COUNT] resultados',
  },
  'fr': {
    one_result: '[COUNT] résultat pour [SEARCH_TERM]',
    many_results: '[COUNT] résultats pour [SEARCH_TERM]',
    total_one_result: '[COUNT] résultat',
    total_many_results: '[COUNT] résultats',
  },
  'ja': {
    one_result: '[SEARCH_TERM]の[COUNT]件の検索結果',
    many_results: '[SEARCH_TERM]の[COUNT]件の検索結果',
    total_one_result: '[COUNT]件の結果',
    total_many_results: '[COUNT]件の結果',
  },
  'ko': {
    one_result: '[SEARCH_TERM]에 대한 결과 [COUNT]건',
    many_results: '[SEARCH_TERM]에 대한 결과 [COUNT]건',
    total_one_result: '결과 [COUNT]건',
    total_many_results: '결과 [COUNT]건',
  },
  'pl': {
    one_result: '[COUNT] wynik dla [SEARCH_TERM]',
    many_results: '[COUNT] wyników dla [SEARCH_TERM]',
    total_one_result: '[COUNT] wynik',
    total_many_results: '[COUNT] wyników',
  },
  'pt': {
    one_result: '[COUNT] resultado encontrado para [SEARCH_TERM]',
    many_results: '[COUNT] resultados encontrados para [SEARCH_TERM]',
    total_one_result: '[COUNT] resultado',
    total_many_results: '[COUNT] resultados',
  },
  'ru': {
    one_result: '[COUNT] результат по запросу: [SEARCH_TERM]',
    many_results: '[COUNT] результатов по запросу: [SEARCH_TERM]',
    total_one_result: '[COUNT] результат',
    total_many_results: '[COUNT] результатов',
  },
  'zh': {
    one_result: '找到 [COUNT] 个 [SEARCH_TERM] 的相关结果',
    many_results: '找到 [COUNT] 个 [SEARCH_TERM] 的相关结果',
    total_one_result: '[COUNT] 个结果',
    total_many_results: '[COUNT] 个结果',
  },
  'zh-cn': {
    one_result: '找到 [COUNT] 个 [SEARCH_TERM] 的相关结果',
    many_results: '找到 [COUNT] 个 [SEARCH_TERM] 的相关结果',
    total_one_result: '[COUNT] 个结果',
    total_many_results: '[COUNT] 个结果',
  },
  'zh-tw': {
    one_result: '找到 [COUNT] 個 [SEARCH_TERM] 的相關結果',
    many_results: '找到 [COUNT] 個 [SEARCH_TERM] 的相關結果',
    total_one_result: '[COUNT] 個結果',
    total_many_results: '[COUNT] 個結果',
  },
  'zh-hk': {
    one_result: '找到 [COUNT] 個 [SEARCH_TERM] 的相關結果',
    many_results: '找到 [COUNT] 個 [SEARCH_TERM] 的相關結果',
    total_one_result: '[COUNT] 個結果',
    total_many_results: '[COUNT] 個結果',
  },
}

function resolveResultTemplates(
  currentLang: string,
  translations?: PagefindTranslations,
): Partial<ResultMessageTemplates> | null {
  const lower = currentLang.trim().toLowerCase()
  const primary = lower.split('-')[0] ?? ''
  const builtIn = PAGEFIND_RESULT_TEMPLATES[lower] ?? PAGEFIND_RESULT_TEMPLATES[primary]
  if (!builtIn && !translations) {
    return null
  }
  return {
    ...(builtIn ?? {}),
    ...(translations?.one_result ? { one_result: translations.one_result } : {}),
    ...(translations?.many_results ? { many_results: translations.many_results } : {}),
    ...(translations?.total_one_result ? { total_one_result: translations.total_one_result } : {}),
    ...(translations?.total_many_results ? { total_many_results: translations.total_many_results } : {}),
  }
}

function interpolateResultTemplate(
  template: string,
  countText: string,
  query: string,
): string {
  return template.replace(/\[COUNT\]|\[SEARCH_TERM\]/g, (token) => {
    return token === '[COUNT]' ? countText : query
  })
}

function replaceCountInUnknownLocale(
  rawMessage: string,
  query: string,
  count: number,
  rawCount: number,
  currentLang: string,
): string | null {
  // Never guess count vs query positions in an unknown third-party template
  // when the query contains digits (avoiding R2-F1 numeric-query ambiguity).
  if (/\d/.test(query)) {
    return null
  }
  const rawCountText = formatLocalizedNumber(rawCount, currentLang)
  const countText = formatLocalizedNumber(count, currentLang)
  const firstIdx = rawMessage.indexOf(rawCountText)
  if (firstIdx >= 0 && !rawMessage.includes(rawCountText, firstIdx + rawCountText.length)) {
    return `${rawMessage.slice(0, firstIdx)}${countText}${rawMessage.slice(firstIdx + rawCountText.length)}`
  }
  return null
}

function formatPartialCollapsedMessage(
  visibleCount: number,
  query: string,
  currentLang: string,
): string {
  const countText = formatLocalizedNumber(visibleCount, currentLang)
  const lower = currentLang.trim().toLowerCase()
  const trimmedQuery = query.trim()

  if (lower === 'zh-tw' || lower === 'zh-hk') {
    return trimmedQuery
      ? `已顯示 ${countText} 個 ${trimmedQuery} 的去重結果（更多待載入）`
      : `已顯示 ${countText} 個去重結果（更多待載入）`
  }
  if (lower === 'zh' || lower.startsWith('zh-')) {
    return trimmedQuery
      ? `已显示 ${countText} 个 ${trimmedQuery} 的去重结果（更多待加载）`
      : `已显示 ${countText} 个去重结果（更多待加载）`
  }
  if (lower === 'ja' || lower.startsWith('ja-')) {
    return trimmedQuery
      ? `${trimmedQuery}の重複除外済み結果 ${countText} 件を表示中（さらに読み込み可能）`
      : `重複除外済み結果 ${countText} 件を表示中（さらに読み込み可能）`
  }
  const noun = visibleCount === 1 ? 'result' : 'results'
  return trimmedQuery
    ? `Showing ${countText} unique ${noun} for ${trimmedQuery} (more available)`
    : `Showing ${countText} unique ${noun} (more available)`
}

export function formatCollapsedPagefindMessage(
  rawMessage: string,
  query: string,
  summary: PagefindReconcileSummary,
  currentLang: string,
  translations?: PagefindTranslations,
): string {
  if (summary.hiddenDuplicateCount <= 0) {
    return rawMessage
  }
  if (summary.hasLoadMoreButton) {
    return formatPartialCollapsedMessage(summary.visibleWinnerCount, query, currentLang)
  }

  const trimmedQuery = query.trim()
  const countText = formatLocalizedNumber(summary.visibleWinnerCount, currentLang)
  const isSingle = summary.visibleWinnerCount === 1
  const templates = resolveResultTemplates(currentLang, translations)
  const template = trimmedQuery
    ? (isSingle ? templates?.one_result : templates?.many_results)
    : (isSingle ? templates?.total_one_result : templates?.total_many_results)

  if (template) {
    return interpolateResultTemplate(template, countText, trimmedQuery)
  }

  const rawCount = summary.visibleWinnerCount + summary.hiddenDuplicateCount
  const adjusted = replaceCountInUnknownLocale(rawMessage, trimmedQuery, summary.visibleWinnerCount, rawCount, currentLang)
  if (adjusted) {
    return adjusted
  }

  const fallback = PAGEFIND_RESULT_TEMPLATES.en
  const fallbackTemplate = trimmedQuery
    ? (isSingle ? fallback.one_result : fallback.many_results)
    : (isSingle ? fallback.total_one_result : fallback.total_many_results)
  return interpolateResultTemplate(fallbackTemplate, countText, trimmedQuery)
}

function setMessageTextPreservingNode(messageEl: Element, text: string): boolean {
  if ((messageEl.textContent ?? '') === text) {
    return false
  }
  if (messageEl.childNodes.length === 1 && messageEl.firstChild?.nodeType === Node.TEXT_NODE) {
    messageEl.firstChild.nodeValue = text
  }
  else {
    messageEl.textContent = text
  }
  return true
}

function syncPagefindMessage(
  container: HTMLElement,
  options: MountPagefindOptions,
  state: PagefindReconcileState,
  summary: PagefindReconcileSummary | null,
): boolean {
  const messageEl = container.querySelector('.pagefind-ui__message')
  if (!messageEl) {
    state.lastRawMessage = ''
    state.lastWrittenMessage = null
    return false
  }

  const currentText = messageEl.textContent?.trim() ?? ''
  if (isTransientPagefindMessage(messageEl, currentText)) {
    return false
  }

  if (currentText !== state.lastWrittenMessage) {
    state.lastRawMessage = currentText
    state.lastWrittenMessage = null
  }

  if (!summary || summary.hasLoadingItems) {
    return false
  }

  if (summary.hiddenDuplicateCount === 0) {
    const restored = state.lastRawMessage
    if (state.lastWrittenMessage !== null && restored && currentText !== restored) {
      state.lastWrittenMessage = null
      return setMessageTextPreservingNode(messageEl, restored)
    }
    return false
  }

  const query = container.querySelector<HTMLInputElement>('.pagefind-ui__search-input')?.value.trim() ?? ''
  const currentLang = resolvePagefindCurrentLang(options)
  const target = formatCollapsedPagefindMessage(state.lastRawMessage, query, summary, currentLang, options.translations)
  if (!target) {
    return false
  }

  state.lastWrittenMessage = target
  return setMessageTextPreservingNode(messageEl, target)
}

export function reconcilePagefindResults(
  container: HTMLElement,
  options: MountPagefindOptions,
): PagefindReconcileSummary | null {
  const state = getReconcileState(container)
  const query = container.querySelector<HTMLInputElement>('.pagefind-ui__search-input')?.value ?? ''
  const resultsList = container.querySelector<HTMLElement>('.pagefind-ui__results')

  if (!resultsList) {
    resetReconcileState(state, query, null)
    return null
  }

  const rawItems = Array.from(resultsList.querySelectorAll<HTMLElement>(':scope > .pagefind-ui__result'))
  if (rawItems.length === 0) {
    resetReconcileState(state, query, resultsList)
    return null
  }

  if (query !== state.lastQuery || resultsList !== state.lastResultsList) {
    resetReconcileState(state, query, resultsList)
  }

  // Assign immutable arrival ranks once per element in Svelte arrival order
  // (including loading placeholders) so DOM reordering never corrupts scores.
  for (const li of rawItems) {
    if (!state.arrivalRanks.has(li)) {
      state.arrivalRanks.set(li, state.nextArrivalRank++)
    }
  }

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : ''
  const resolved: Array<{
    url: string
    score: number
    excerpt: string
    element: HTMLElement
    titleEl: Element | null
  }> = []

  for (const li of rawItems) {
    if (li.querySelector('.pagefind-ui__loading')) {
      continue
    }
    const titleEl = li.querySelector('.pagefind-ui__result-title')
    const link = titleEl?.querySelector<HTMLAnchorElement>('.pagefind-ui__result-link')
      ?? li.querySelector<HTMLAnchorElement>('.pagefind-ui__result-link')
    const rawHref = link?.getAttribute('href')?.trim()
    if (!rawHref) {
      continue
    }

    let resolvedUrl = rawHref
    if (origin) {
      try {
        resolvedUrl = new URL(rawHref, origin).href
      }
      catch {
        resolvedUrl = rawHref
      }
    }

    const excerpt = li.querySelector('.pagefind-ui__result-excerpt')?.textContent?.trim() ?? ''
    const arrivalRank = state.arrivalRanks.get(li) ?? state.nextArrivalRank++
    resolved.push({
      url: resolvedUrl,
      score: -arrivalRank,
      excerpt,
      element: li,
      titleEl,
    })
  }

  const hasLoadMoreButton = Boolean(container.querySelector('.pagefind-ui__button'))
  const hasLoadingItems = resolved.length < rawItems.length

  if (resolved.length === 0) {
    const emptySummary: PagefindReconcileSummary = {
      visibleWinnerCount: 0,
      hiddenDuplicateCount: 0,
      hasLoadMoreButton,
      hasLoadingItems: true,
    }
    state.lastSummary = emptySummary
    return emptySummary
  }

  const currentLang = resolvePagefindCurrentLang(options)
  const collapsed = collapseAndRankSearchResults(resolved, {
    query,
    currentLang,
    defaultLocale: options.defaultLocale ?? 'zh',
    moreLocales: options.moreLocales ?? ['en', 'ja'],
    basePath: options.basePath ?? '',
    siteOrigins: origin ? [origin] : undefined,
  })

  const winnerByElement = new Map(collapsed.map(entry => [entry.item.element, entry]))
  for (const candidate of resolved) {
    const winner = winnerByElement.get(candidate.element)
    if (winner) {
      if (candidate.element.hidden) {
        candidate.element.hidden = false
      }
      if (candidate.element.hasAttribute(MULTILINGUAL_COLLAPSED_ATTR)) {
        candidate.element.removeAttribute(MULTILINGUAL_COLLAPSED_ATTR)
      }
      updatePagefindResultLang(candidate.element, resolveSearchResultLang(winner.lang, currentLang))
      updatePagefindResultBadge(candidate.titleEl, winner.langBadge)
    }
    else {
      if (!candidate.element.hidden) {
        candidate.element.hidden = true
      }
      if (!candidate.element.hasAttribute(MULTILINGUAL_COLLAPSED_ATTR)) {
        candidate.element.setAttribute(MULTILINGUAL_COLLAPSED_ATTR, 'true')
      }
      updatePagefindResultLang(candidate.element, null)
      updatePagefindResultBadge(candidate.titleEl, null)
    }
  }

  // Only adjust DOM order when collapsing promoted a lower-indexed variant
  // ahead of another visible card, so normal per-locale queries touch zero DOM order.
  const orderedWinners = collapsed.map(entry => entry.item.element)
  const currentVisibleOrder = resolved
    .map(entry => entry.element)
    .filter(el => winnerByElement.has(el))

  const needsReorder = orderedWinners.length === currentVisibleOrder.length
    && orderedWinners.some((el, idx) => currentVisibleOrder[idx] !== el)

  if (needsReorder) {
    // Idempotent cursor insertion loop: advancing cursor when a winner is
    // already in place avoids moving earlier winners behind later ones across
    // Load more batches and Svelte text anchors.
    let cursor: ChildNode | null = resultsList.firstChild
    for (const winner of orderedWinners) {
      if (winner === cursor) {
        cursor = cursor.nextSibling
      }
      else {
        resultsList.insertBefore(winner, cursor)
      }
    }
  }

  const summary: PagefindReconcileSummary = {
    visibleWinnerCount: collapsed.length,
    hiddenDuplicateCount: resolved.length - collapsed.length,
    hasLoadMoreButton,
    hasLoadingItems,
  }
  state.lastSummary = summary
  syncPagefindMessage(container, options, state, summary)
  return summary
}

export function applyPagefindInputAttributes(
  container: HTMLElement,
  options: PagefindInputOptions,
): HTMLInputElement | null {
  const input = container.querySelector<HTMLInputElement>('.pagefind-ui__search-input')
  if (!input) {
    return null
  }

  const label = options.searchLabel?.trim() || 'Search'
  input.setAttribute('aria-label', label)
  if (options.placeholder) {
    input.placeholder = options.placeholder
  }

  return input
}

function attachPagefindController(
  container: HTMLElement,
  options: MountPagefindOptions,
  statusRegion: HTMLElement,
): PagefindController {
  bindBeforeSwapCleanup()

  let inputConfigured = Boolean(applyPagefindInputAttributes(container, options))
  let debounceTimerId: number | null = null
  let announceRafId: number | null = null
  let inputRafId: number | null = null
  let isReconciling = false
  let disposed = false

  function runResultReconciliation(): boolean {
    if (isReconciling || disposed || !container.isConnected) {
      return false
    }
    isReconciling = true
    const beforeMessage = container.querySelector('.pagefind-ui__message')?.textContent ?? ''
    try {
      reconcilePagefindResults(container, options)
    }
    finally {
      isReconciling = false
    }
    const afterMessage = container.querySelector('.pagefind-ui__message')?.textContent ?? ''
    return afterMessage !== beforeMessage
  }

  function clearPendingAnnouncement() {
    if (debounceTimerId !== null) {
      window.clearTimeout(debounceTimerId)
      debounceTimerId = null
    }
    if (announceRafId !== null) {
      window.cancelAnimationFrame(announceRafId)
      announceRafId = null
    }
  }

  function announceStatus(message: string) {
    if (announceRafId !== null) {
      window.cancelAnimationFrame(announceRafId)
      announceRafId = null
    }

    statusRegion.textContent = ''

    announceRafId = window.requestAnimationFrame(() => {
      if (!disposed && statusRegion.isConnected) {
        statusRegion.textContent = message
      }
      announceRafId = null
    })
  }

  function scheduleStatusAnnouncement() {
    clearPendingAnnouncement()

    debounceTimerId = window.setTimeout(() => {
      debounceTimerId = null
      if (disposed || !container.isConnected || !statusRegion.isConnected) {
        cleanup()
        return
      }

      runResultReconciliation()

      const messageEl = container.querySelector('.pagefind-ui__message')
      if (!messageEl) {
        statusRegion.textContent = ''
        return
      }

      const text = messageEl.textContent?.trim() ?? ''
      if (isTransientPagefindMessage(messageEl, text)) {
        return
      }

      announceStatus(text)
    }, STATUS_DEBOUNCE_MS)
  }

  const contentObserver = new MutationObserver((records) => {
    if (disposed || !container.isConnected) {
      cleanup()
      return
    }
    if (isReconciling) {
      return
    }

    if (!inputConfigured && applyPagefindInputAttributes(container, options)) {
      inputConfigured = true
    }

    const messageMutated = hasMatchingMutation(records, nodeTouchesMessage)
    const resultsMutated = hasMatchingMutation(records, nodeTouchesResults)
    let reconciledMessageChanged = false

    if (resultsMutated || messageMutated) {
      reconciledMessageChanged = runResultReconciliation()
    }

    if (messageMutated || reconciledMessageChanged) {
      scheduleStatusAnnouncement()
    }
  })

  contentObserver.observe(container, {
    childList: true,
    subtree: true,
    characterData: true,
  })

  const parentElement = container.parentElement
  const removalObserver = parentElement
    ? new MutationObserver(() => {
        if (!container.isConnected) {
          cleanup()
        }
      })
    : null

  if (removalObserver && parentElement) {
    removalObserver.observe(parentElement, { childList: true })
  }

  if (!inputConfigured) {
    inputRafId = window.requestAnimationFrame(() => {
      inputRafId = null
      if (!disposed && container.isConnected && applyPagefindInputAttributes(container, options)) {
        inputConfigured = true
      }
    })
  }

  function cleanup() {
    if (disposed) {
      return
    }
    disposed = true
    contentObserver.disconnect()
    removalObserver?.disconnect()
    clearPendingAnnouncement()
    if (inputRafId !== null) {
      window.cancelAnimationFrame(inputRafId)
      inputRafId = null
    }
    mountedControllers.delete(container)
    reconcileStates.delete(container)
    activeCleanups.delete(cleanup)
  }

  const controller: PagefindController = {
    cleanup,
    statusRegion,
  }
  mountedControllers.set(container, controller)
  activeCleanups.add(cleanup)
  return controller
}

export function mountPagefindUI(
  container: HTMLElement,
  options: MountPagefindOptions,
): boolean {
  const existingController = mountedControllers.get(container)
  if (existingController) {
    applyPagefindInputAttributes(container, options)
    return true
  }

  if (container.childElementCount > 0) {
    const statusRegion = ensureStatusRegion(container)
    attachPagefindController(container, options, statusRegion)
    return true
  }

  const PagefindUI = (window as PagefindWindow).PagefindUI
  if (typeof PagefindUI === 'undefined') {
    return false
  }

  const statusRegion = ensureStatusRegion(container)
  attachPagefindController(container, options, statusRegion)

  // eslint-disable-next-line no-new
  new PagefindUI({
    element: options.element,
    showImages: options.showImages ?? false,
    showSubResults: options.showSubResults ?? true,
    ...(options.translations ? { translations: options.translations } : {}),
  })

  applyPagefindInputAttributes(container, options)
  reconcilePagefindResults(container, options)

  return true
}
