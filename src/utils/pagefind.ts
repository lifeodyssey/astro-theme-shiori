import { collapseAndRankSearchResults } from '@/utils/multilingual-search'

export interface PagefindInputOptions {
  searchLabel?: string
  placeholder?: string
}

export interface MountPagefindOptions extends PagefindInputOptions {
  element: string
  showImages?: boolean
  showSubResults?: boolean
  currentLang?: string
  defaultLocale?: string
  moreLocales?: readonly string[]
  basePath?: string
}

type PagefindWindow = Window & {
  PagefindUI?: new (config: {
    element: string
    showImages: boolean
    showSubResults: boolean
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

const mountedControllers = new WeakMap<HTMLElement, PagefindController>()
const activeCleanups = new Set<() => void>()
let beforeSwapListenerBound = false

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
    '.pagefind-ui__results, .pagefind-ui__result, .pagefind-ui__result-link',
    '.pagefind-ui__results',
    '.pagefind-ui__results, .pagefind-ui__result',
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
    if (existing.textContent !== badgeText) {
      existing.textContent = badgeText
    }
    return
  }
  const badge = document.createElement('span')
  badge.className = 'pagefind-ui__result-locale'
  badge.setAttribute(MULTILINGUAL_BADGE_ATTR, '')
  badge.textContent = badgeText
  titleEl.appendChild(badge)
}

export function reconcilePagefindResults(
  container: HTMLElement,
  options: MountPagefindOptions,
): void {
  const resultsList = container.querySelector<HTMLElement>('.pagefind-ui__results')
  if (!resultsList) {
    return
  }

  const rawItems = Array.from(resultsList.querySelectorAll<HTMLElement>(':scope > .pagefind-ui__result'))
  if (rawItems.length === 0) {
    return
  }

  const origin = typeof window !== 'undefined' && window.location?.origin ? window.location.origin : ''
  const resolved: Array<{
    url: string
    score: number
    excerpt: string
    element: HTMLElement
    titleEl: Element | null
  }> = []

  for (let i = 0; i < rawItems.length; i++) {
    const li = rawItems[i]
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
    resolved.push({
      url: resolvedUrl,
      score: rawItems.length - i,
      excerpt,
      element: li,
      titleEl,
    })
  }

  if (resolved.length === 0) {
    return
  }

  const query = container.querySelector<HTMLInputElement>('.pagefind-ui__search-input')?.value ?? ''
  const collapsed = collapseAndRankSearchResults(resolved, {
    query,
    currentLang: resolvePagefindCurrentLang(options),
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
      updatePagefindResultBadge(candidate.titleEl, winner.langBadge)
    }
    else {
      if (!candidate.element.hidden) {
        candidate.element.hidden = true
      }
      if (!candidate.element.hasAttribute(MULTILINGUAL_COLLAPSED_ATTR)) {
        candidate.element.setAttribute(MULTILINGUAL_COLLAPSED_ATTR, 'true')
      }
      updatePagefindResultBadge(candidate.titleEl, null)
    }
  }

  // Only adjust DOM order when collapsing promoted a lower-indexed variant
  // ahead of another visible card, so normal per-locale queries touch zero DOM order.
  const desiredVisibleOrder = collapsed.map(entry => entry.item.element)
  const currentVisibleOrder = resolved
    .map(entry => entry.element)
    .filter(el => winnerByElement.has(el))

  const needsReorder = desiredVisibleOrder.length === currentVisibleOrder.length
    && desiredVisibleOrder.some((el, idx) => currentVisibleOrder[idx] !== el)

  if (needsReorder) {
    const firstChild = resultsList.firstChild
    for (const el of desiredVisibleOrder) {
      resultsList.insertBefore(el, firstChild)
    }
  }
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

  function runResultReconciliation() {
    if (isReconciling || disposed || !container.isConnected) {
      return
    }
    isReconciling = true
    try {
      reconcilePagefindResults(container, options)
    }
    finally {
      isReconciling = false
    }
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

    if (hasMatchingMutation(records, nodeTouchesResults)) {
      runResultReconciliation()
    }

    if (hasMatchingMutation(records, nodeTouchesMessage)) {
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
  })

  applyPagefindInputAttributes(container, options)
  reconcilePagefindResults(container, options)

  return true
}
