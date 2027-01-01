import type { TransitionBeforePreparationEvent } from 'astro:transitions/client'
import type { ReadingEntry, ReadingRecord, ReadingSource, ReadingVisit } from './reading-position'
import { navigate } from 'astro:transitions/client'
import { getRestoredScroll, putBounded, readCurrentHistoryEntry, readLedger, returnNavigationKey, visitMatches } from './reading-position'

interface NativeEntry { key: string, url: string }
interface ReadingNavigation extends EventTarget {
  currentEntry: NativeEntry | null
  entries: () => NativeEntry[]
  traverseTo: (key: string) => { finished: Promise<unknown> }
}
interface PageOwner { entry: ReadingEntry, path: string, lang: string }
interface ClickIntent {
  event: MouseEvent
  element: HTMLAnchorElement
  href: string
  visit: ReadingVisit | null
  restore: ReadingSource | null
  home: boolean
}
interface Arrival { intent: ClickIntent | null, href: string, signal: AbortSignal, navigationType: string }
interface EntryChange extends Event { navigationType?: string, from?: NativeEntry }

const STORAGE_KEY = 'reading-entry-ledger-v1'
const RESTORE_ANCHOR_TOP_PX = 80
const candidate = (window as Window & { navigation?: ReadingNavigation }).navigation
const navigation = candidate?.currentEntry?.key ? candidate : undefined
let records = new Map<string, ReadingRecord>()
const listPositions = new Map<string, ReadingSource>()
const defaultLinks = new WeakMap<HTMLAnchorElement, string>()
let active: ReadingEntry | null = null
let rendered: PageOwner | null = null
let transientSequence = 0
let pendingClick: ClickIntent | null = null
let arrival: Arrival | null = null
let bridge: { href: string } | null = null
let pendingTraversal: object | null = null
let restoring = false
let cleanupPage: (() => void) | undefined
let initialized = false

function path(url: string): string {
  const value = new URL(url)
  return value.pathname + value.search + value.hash
}

function pagePath(url: string): string {
  const value = new URL(url)
  return value.pathname + value.search
}

function nativeEntries(): ReadingEntry[] {
  return navigation?.entries().map(entry => ({ key: `nav:${entry.key}`, url: entry.url })) ?? []
}

function entryAtLocation(newTransient = false): ReadingEntry {
  const native = navigation?.currentEntry
  if (native)
    return { key: `nav:${native.key}`, url: location.href }
  const astro = readCurrentHistoryEntry(history.state, location.href)
  if (astro)
    return astro
  if (!newTransient && active?.key.startsWith('null:') && active.url === location.href)
    return active
  return { key: `null:${++transientSequence}`, url: location.href }
}

function persist(): void {
  if (!navigation)
    return
  const entries = nativeEntries()
  const reachable = new Map(entries.map(entry => [entry.key, entry.url]))
  for (const [key, value] of records) {
    if (key.startsWith('nav:') && reachable.get(key) !== value.url)
      records.delete(key)
  }
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(records)))
  }
  catch {
    // The in-document ledger remains usable when session storage is blocked.
  }
}

function remember(entry: ReadingEntry, update: Partial<ReadingRecord>): void {
  const previous = records.get(entry.key)
  const record: ReadingRecord = {
    url: entry.url,
    lang: document.documentElement.lang,
    position: null,
    visit: null,
    ...previous,
    ...update,
  }
  record.url = entry.url
  putBounded(records, entry.key, record)
  persist()
}

function ownedVisit(): ReadingVisit | null {
  if (!active || !rendered || pagePath(active.url) !== pagePath(rendered.entry.url))
    return null
  const visit = records.get(active.key)?.visit ?? null
  return visitMatches(visit, active.url, document.documentElement.lang) ? visit : null
}

function syncFooter(): void {
  const back = document.querySelector<HTMLAnchorElement>('[data-reading-return]')
  if (!back)
    return
  if (!defaultLinks.has(back))
    defaultLinks.set(back, back.getAttribute('href')!)
  const visit = ownedVisit()
  back.href = visit?.source.path ?? defaultLinks.get(back)!
  const label = visit?.source.kind === 'timeline' ? back.dataset.timelineLabel : back.dataset.homeLabel
  const text = back.querySelector('[data-reading-return-label]')
  if (text && label)
    text.textContent = label
}

function listAnchor(link?: HTMLAnchorElement): HTMLAnchorElement | undefined {
  const links = Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-reading-list] a[data-reading-item]'))
  const focused = links.find(item => item === document.activeElement
    && item.getBoundingClientRect().bottom > RESTORE_ANCHOR_TOP_PX && item.getBoundingClientRect().top < window.innerHeight)
  return link ?? focused ?? links.find(item => item.getBoundingClientRect().bottom > RESTORE_ANCHOR_TOP_PX) ?? links[0]
}

function saveList(link?: HTMLAnchorElement): ReadingSource | null {
  const anchor = listAnchor(link)
  const list = anchor?.closest<HTMLElement>('[data-reading-list]')
  if (!anchor || !list || !rendered)
    return null
  const source: ReadingSource = {
    path: rendered.path,
    lang: rendered.lang,
    target: new URL(anchor.href).pathname,
    href: new URL(anchor.href).pathname,
    offset: anchor.getBoundingClientRect().top,
    kind: list.dataset.readingList === 'timeline' ? 'timeline' : 'home',
    year: anchor.closest('[data-reading-year]')?.id ?? '',
  }
  remember(rendered.entry, { position: source })
  putBounded(listPositions, `${source.lang}:${source.path}`, source)
  return source
}

function clearListPosition(entry: ReadingEntry | null, lang: string, targetPath: string): void {
  listPositions.delete(`${lang}:${targetPath}`)
  if (entry)
    remember(entry, { position: null })
}

function inheritHash(from: ReadingEntry | null, to: ReadingEntry, traversal: boolean): void {
  if (!from || traversal || from.key === to.key)
    return
  if (from.url === to.url || pagePath(from.url) !== pagePath(to.url))
    return
  const visit = records.get(from.key)?.visit
  if (visit)
    remember(to, { visit })
}

function observeEntry(event?: EntryChange, traversal = false): void {
  const next = entryAtLocation(traversal && !navigation)
  const from = event?.from ? { key: `nav:${event.from.key}`, url: event.from.url } : active
  if (!traversal && next.key.startsWith('astro:') && from?.key !== next.key)
    records.delete(next.key)
  inheritHash(from, next, traversal)
  if (active?.key.startsWith('null:') && active.key !== next.key)
    records.delete(active.key)
  active = next
  if (rendered && pagePath(rendered.entry.url) === pagePath(next.url)) {
    rendered = { ...rendered, entry: next, path: path(next.url) }
    syncFooter()
  }
}

function restorePosition(position: ReadingSource): void {
  const anchor = Array.from(document.querySelectorAll<HTMLAnchorElement>('a[data-reading-item]'))
    .find(item => new URL(item.href).pathname === position.href)
  const target = anchor ?? document.getElementById(position.year)
  if (!target)
    return
  const top = getRestoredScroll(window.scrollY, target.getBoundingClientRect().top, anchor ? position.offset : RESTORE_ANCHOR_TOP_PX)
  window.scrollTo({ top, behavior: 'instant' })
  anchor?.focus({ preventScroll: true })
}

function scheduleRestore(position: ReadingSource | null, home: boolean): void {
  cleanupPage?.()
  if (!position && !home)
    return
  restoring = true
  const abort = new AbortController()
  const cancel = () => {
    restoring = false
    abort.abort()
  }
  for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown'])
    document.addEventListener(type, cancel, { passive: true, signal: abort.signal })
  let frame = requestAnimationFrame(() => {
    frame = requestAnimationFrame(() => {
      if (!abort.signal.aborted) {
        if (home)
          window.scrollTo({ top: 0, behavior: 'instant' })
        else if (position)
          restorePosition(position)
      }
      abort.abort()
      frame = requestAnimationFrame(() => {
        restoring = false
      })
    })
  })
  cleanupPage = () => {
    restoring = false
    abort.abort()
    cancelAnimationFrame(frame)
  }
}

function takeArrival(): Arrival | null {
  const pending = arrival
  arrival = null
  if (!pending || pending.signal.aborted || pending.href !== location.href)
    return null
  return pending
}

function savedListPosition(entry: ReadingEntry, lang: string, currentPath: string): ReadingSource | null {
  const saved = records.get(entry.key)?.position
  if (saved)
    return saved
  if (location.hash && !entry.key.startsWith('null:'))
    return null
  return listPositions.get(`${lang}:${currentPath}`) ?? null
}

function positionForPage(intent: ClickIntent | null): ReadingSource | null {
  if (!rendered || intent?.home || !document.querySelector('[data-reading-list]'))
    return null
  const position = intent?.restore ?? savedListPosition(rendered.entry, rendered.lang, rendered.path)
  return position?.path === rendered.path && position.lang === rendered.lang ? position : null
}

function applyArrival(pending: Arrival | null, entry: ReadingEntry, lang: string): ClickIntent | null {
  const intent = pending?.intent ?? null
  if (pending && pending.navigationType !== 'traverse' && entry.key.startsWith('astro:'))
    records.delete(entry.key)
  if (intent?.visit && visitMatches(intent.visit, location.href, lang))
    remember(entry, { visit: intent.visit })
  return intent
}

function setupPage(): void {
  cleanupPage?.()
  active = entryAtLocation()
  rendered = { entry: active, path: path(location.href), lang: document.documentElement.lang }
  const intent = applyArrival(takeArrival(), active, rendered.lang)
  syncFooter()
  const position = positionForPage(intent)
  if (position)
    remember(active, { position })
  if (intent?.home)
    clearListPosition(active, rendered.lang, rendered.path)
  scheduleRestore(position, intent?.home ?? false)
}

function primaryAnchor(event: MouseEvent): HTMLAnchorElement | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
    return null
  const link = (event.target as Element)?.closest<HTMLAnchorElement>('a[href]')
  if (!link || link.hasAttribute('download') || (link.target && link.target !== '_self'))
    return null
  return new URL(link.href).origin === location.origin ? link : null
}

function traverseFooter(event: MouseEvent, link: HTMLAnchorElement): boolean {
  if (!navigation || !link.hasAttribute('data-reading-return'))
    return false
  const visit = ownedVisit()
  const key = visit && returnNavigationKey(visit, nativeEntries(), location.origin)
  if (!key)
    return false
  event.preventDefault()
  const owner = {}
  pendingTraversal = owner
  void navigation.traverseTo(key).finished.catch(() => {
    if (pendingTraversal === owner) {
      pendingTraversal = null
      return navigate(link.href)
    }
  })
  return true
}

function clickIntent(link: HTMLAnchorElement, event: MouseEvent): ClickIntent {
  const source = link.hasAttribute('data-reading-item') ? saveList(link) : null
  const visit = source ? { source, sourceNavKey: navigation?.currentEntry?.key ?? null } : null
  return {
    event,
    element: link,
    href: link.href,
    visit,
    restore: link.hasAttribute('data-reading-return') ? ownedVisit()?.source ?? null : null,
    home: link.hasAttribute('data-reading-home'),
  }
}

function onClick(event: MouseEvent): void {
  pendingTraversal = null
  pendingClick = null
  const link = primaryAnchor(event)
  if (!link || traverseFooter(event, link))
    return
  saveList()
  pendingClick = clickIntent(link, event)
  if (pendingClick.home && pagePath(link.href) === pagePath(location.href)) {
    event.preventDefault()
    clearListPosition(active, document.documentElement.lang, pagePath(link.href))
    pendingClick = null
    window.scrollTo({ top: 0, behavior: 'instant' })
  }
}

function afterClick(): void {
  // Window bubbling follows the router's document listener. A capture-phase
  // microtask runs too early: browsers checkpoint between event listeners.
  pendingClick = null
  observeEntry()
}

function onPreparation(event: Event): void {
  pendingTraversal = null
  const transition = event as TransitionBeforePreparationEvent
  const click = pendingClick
  pendingClick = null
  const matches = click && click.event.eventPhase !== 0 && transition.navigationType !== 'traverse'
    && transition.sourceElement === click.element && transition.to.href === click.href
  if (!matches || !click.visit)
    saveList()
  arrival = { intent: matches ? click : null, href: transition.to.href, signal: transition.signal, navigationType: transition.navigationType }
}

function renderNativeDestination(): void {
  if (history.state !== null || !rendered || pagePath(rendered.entry.url) === pagePath(location.href))
    return
  if (bridge?.href === location.href)
    return
  const owner = { href: location.href }
  bridge = owner
  // Astro ignores null-state native entries. Render the already-current URL;
  // the router owns its own state and does not need an invented index.
  void navigate(owner.href).finally(() => {
    if (bridge === owner)
      bridge = null
  })
}

function onPopState(event: PopStateEvent): void {
  if (event.state === null && history.state !== null)
    return
  if (bridge?.href === location.href)
    return
  pendingTraversal = null
  pendingClick = null
  observeEntry(undefined, true)
  renderNativeDestination()
  syncFooter()
  if (rendered && pagePath(rendered.entry.url) === pagePath(location.href))
    scheduleRestore(positionForPage(null), false)
}

function leavingViaItem(): boolean {
  return Boolean(pendingClick?.visit || (arrival?.intent?.visit && !arrival.signal.aborted))
}

function onNativeEntry(event: Event): void {
  pendingTraversal = null
  if (!leavingViaItem())
    saveList()
  const change = event as EntryChange
  observeEntry(change, change.navigationType === 'traverse')
}

function onScroll(): void {
  if (!restoring && !leavingViaItem() && rendered?.entry.key === active?.key)
    saveList()
}

export function initReadingHistory(): void {
  if (initialized)
    return
  initialized = true
  if (navigation) {
    try {
      records = readLedger(window.sessionStorage.getItem(STORAGE_KEY), nativeEntries())
    }
    catch {
      records = new Map()
    }
  }
  navigation?.addEventListener('currententrychange', onNativeEntry)
  window.addEventListener('popstate', onPopState)
  window.addEventListener('hashchange', () => observeEntry())
  window.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('pagehide', () => saveList())
  window.addEventListener('click', afterClick)
  document.addEventListener('click', onClick, { capture: true })
  document.addEventListener('astro:before-preparation', onPreparation)
  document.addEventListener('astro:before-swap', () => cleanupPage?.())
  document.addEventListener('astro:page-load', setupPage)
  setupPage()
}
