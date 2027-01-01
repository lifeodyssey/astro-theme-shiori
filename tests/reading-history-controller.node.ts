import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { stripTypeScriptTypes } from 'node:module'
import { test } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { createContext, SourceTextModule, SyntheticModule } from 'node:vm'

const article = '/en/posts/one'
const router = (index: number) => ({ index, sequence: 'unit-router', scrollX: 0, scrollY: 0 })

interface Entry { key: string, index: number, url: string }
interface HarnessOptions {
  path?: string
  state?: unknown
  native?: boolean
  lang?: string
  entryKey?: string
  storage?: Map<string, string>
  entries?: Entry[]
  onNavigate?: (reenter: () => void) => Promise<void> | void
  onTraverse?: () => Promise<unknown>
  storageBlocked?: boolean
  captureCheckpoint?: boolean
}

function fire(target: EventTarget, name: string, properties: Record<string, unknown> = {}) {
  const event = new Event(name, { cancelable: true })
  for (const [key, value] of Object.entries(properties))
    Object.defineProperty(event, key, { value })
  target.dispatchEvent(event)
  return event
}

async function harness(options: HarnessOptions = {}) {
  const location = new URL(options.path ?? '/en/timeline', 'https://example.test')
  const document = Object.assign(new EventTarget(), {
    documentElement: { lang: options.lang ?? 'en' },
    activeElement: null as unknown,
  })
  const window = Object.assign(new EventTarget(), {
    innerHeight: 812,
    scrollY: 0,
    scrollTo({ top }: { top: number }) { this.scrollY = top },
  })
  const writes: unknown[] = []
  const navigations: { href?: string, go?: number, traverse?: string }[] = []
  const frames: (() => void)[] = []
  const storage = options.storage ?? new Map<string, string>()
  const sessionStorage = {
    getItem: (key: string) => {
      if (options.storageBlocked)
        throw new Error('Storage unavailable')
      return storage.get(key) ?? null
    },
    setItem: (key: string, value: string) => {
      if (options.storageBlocked)
        throw new Error('Storage unavailable')
      return storage.set(key, value)
    },
  }
  Object.assign(window, { sessionStorage })
  const list = { dataset: { readingList: 'timeline' } }
  const label = { textContent: 'Return to posts' }
  function createBack(lang: string) {
    let attribute = lang.startsWith('zh') ? '/' : lang.startsWith('ja') ? '/ja' : '/en'
    const element = {
      get href() { return new URL(attribute, location.origin).href },
      set href(value: string) { attribute = value },
      getAttribute: (name: string) => name === 'href' ? attribute : null,
      target: '',
      dataset: { timelineLabel: 'Return to timeline', homeLabel: 'Return to posts' },
      querySelector: () => label,
      hasAttribute: (name: string) => name === 'data-reading-return',
      closest: (): unknown => element,
    }
    return element
  }
  let back = createBack(document.documentElement.lang)
  let linkTop = 120
  let clickPhase = 0
  const link = {
    href: new URL(article, location.origin).href,
    target: '',
    getBoundingClientRect: () => ({ top: linkTop, bottom: linkTop + 30 }),
    hasAttribute: (name: string) => name === 'data-reading-item',
    closest: (selector: string): unknown => selector === '[data-reading-list]' ? list : selector === '[data-reading-year]' ? { id: 'year-2024' } : link,
    focus: () => { document.activeElement = link },
  }
  function click(properties: Record<string, unknown> = {}) {
    clickPhase = 1
    const event = fire(document, 'click', { target: link, button: 0, ...properties })
    Object.defineProperty(event, 'eventPhase', { get: () => clickPhase })
    if (!options.captureCheckpoint)
      queueMicrotask(() => { clickPhase = 0 })
    return event
  }
  let isList = !location.pathname.includes('/posts/')
  Object.assign(document, {
    querySelectorAll: () => isList ? [link] : [],
    querySelector: (selector: string) => selector === '[data-reading-return]' ? (isList ? null : back) : (isList ? list : null),
    getElementById: () => null,
  })
  const history: { state: unknown, replaceState: (next: unknown) => void, pushState: (next: unknown) => void, go: (delta: number) => void } = {
    state: options.state === undefined ? router(0) : options.state,
    replaceState(next: unknown) {
      writes.push(next)
      this.state = next
    },
    pushState(next: unknown) {
      writes.push(next)
      this.state = next
    },
    go(delta: number) { navigations.push({ go: delta }) },
  }
  const first = { key: options.entryKey ?? 'entry-0', index: 0, url: location.href }
  const entries = options.entries ?? [first]
  const navigation = Object.assign(new EventTarget(), {
    currentEntry: first,
    entries: () => entries,
    traverseTo(key: string) {
      navigations.push({ traverse: key })
      return { committed: Promise.resolve(), finished: options.onTraverse?.() ?? Promise.resolve() }
    },
  })
  if (options.native)
    Object.assign(window, { navigation })
  const context = createContext({ window, document, history, location, sessionStorage, URL, AbortController, queueMicrotask, requestAnimationFrame: (fn: () => void) => frames.push(fn), cancelAnimationFrame: () => {} })
  const modelUrl = new URL('../src/utils/reading-position.ts', import.meta.url)
  const historyUrl = new URL('../src/utils/reading-history.ts', import.meta.url)
  const model = new SourceTextModule(stripTypeScriptTypes(await readFile(modelUrl, 'utf8')), { context, identifier: modelUrl.href })
  const routing = new SyntheticModule(['navigate'], function () {
    this.setExport('navigate', async (href: string) => {
      navigations.push({ href })
      await options.onNavigate?.(() => fire(window, 'popstate', { state: history.state }))
    })
  }, { context })
  const controller = new SourceTextModule(stripTypeScriptTypes(await readFile(historyUrl, 'utf8')), { context, identifier: historyUrl.href })
  await controller.link(specifier => specifier === 'astro:transitions/client' ? routing : model)
  await controller.evaluate()
  const initialize: unknown = Reflect.get(controller.namespace, 'initReadingHistory')
  assert.equal(typeof initialize, 'function')
  if (typeof initialize === 'function')
    initialize()
  function move(to: string, index: number | null, navigationType = 'push') {
    const from = navigation.currentEntry
    location.href = new URL(to, location.origin).href
    history.state = index === null ? null : router(index)
    if (options.native) {
      const key = `entry-${index}`
      let entry = entries.find(item => item.key === key)
      if (!entry) {
        entry = { key, index: index ?? entries.length, url: location.href }
        entries.push(entry)
      }
      navigation.currentEntry = entry
      fire(navigation, 'currententrychange', { from, navigationType })
    }
  }
  return {
    writes,
    navigations,
    history,
    location,
    get back() { return back },
    flushFrames() {
      while (frames.length)
        frames.shift()?.()
    },
    link,
    document,
    window,
    storage,
    entries,
    navigation,
    label,
    setLinkTop(value: number) { linkTop = value },
    click,
    footer() {
      const footer = { ...back, href: new URL(back.href, location.origin).href, closest: () => footer }
      return click({ target: footer })
    },
    prepare(to = article, properties: Record<string, unknown> = {}) {
      if (clickPhase !== 0)
        clickPhase = 3
      const event = fire(document, 'astro:before-preparation', { to: new URL(to, location.origin), sourceElement: link, navigationType: 'push', signal: new AbortController().signal, ...properties })
      clickPhase = 0
      return event
    },
    move,
    page(to: string, index: number | null, lang = 'en') {
      move(to, index)
      isList = !location.pathname.includes('/posts/')
      list.dataset.readingList = location.pathname.endsWith('/timeline') ? 'timeline' : 'home'
      document.documentElement.lang = lang
      back = createBack(lang)
      fire(document, 'astro:page-load')
      while (frames.length)
        frames.shift()?.()
    },
    pop(to: string, index: number | null) {
      move(to, index, 'traverse')
      fire(window, 'popstate', { state: history.state })
    },
    hash(to: string, index: number | null) {
      move(to, index)
      fire(window, 'hashchange')
    },
  }
}

test('same article visits retain distinct sources across a same-document history jump', async () => {
  for (const native of [true, false]) {
    const h = await harness({ native })
    h.click()
    h.prepare()
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en/timeline')
    h.prepare('/en', { sourceElement: undefined })
    h.page('/en', 2)
    h.click()
    h.prepare()
    h.page(article, 3)
    assert.equal(h.back.getAttribute('href'), '/en')
    h.hash(`${article}#chapter`, 4)
    h.pop(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en/timeline', `entry 1 must not inherit entry 3's source (${native})`)
    const click = h.footer()
    assert.equal(click.defaultPrevented, native)
    assert.deepEqual(h.navigations, native ? [{ traverse: 'entry-0' }] : [])
    assert.equal(h.writes.length, 0)
  }
})

test('the source snapshot uses the departing list entry when location changes before DOM', async () => {
  const h = await harness({ native: true })
  h.click()
  h.prepare()
  h.move(article, 1)
  h.page(article, 1)
  h.pop('/en/timeline', 0)
  h.page('/en/timeline', 0)
  assert.equal(h.document.activeElement, h.link)
  assert.equal(h.writes.length, 0)
})

test('a real native entry survives document reconstruction but a direct new entry cannot borrow it', async () => {
  const h = await harness({ native: true })
  h.click()
  h.prepare()
  h.page(article, 1)
  const restored = await harness({ native: true, path: article, entryKey: 'entry-1', storage: h.storage, entries: h.entries })
  assert.equal(restored.back.getAttribute('href'), '/en/timeline')
  const direct = await harness({ native: true, path: article, entryKey: 'direct-key', storage: h.storage, entries: [...h.entries, { key: 'direct-key', url: new URL(article, h.location.origin).href, index: 9 }] })
  assert.equal(direct.back.getAttribute('href'), '/en')
  assert.equal(restored.writes.length, 0)
})

test('null-state clicks bind only their arriving article and remain plain links', async () => {
  const h = await harness({ path: '/en/timeline#year-2024', state: null })
  h.click()
  h.prepare()
  h.page(article, null)
  assert.equal(h.back.getAttribute('href'), '/en/timeline#year-2024')
  assert.equal(h.footer().defaultPrevented, false)
  assert.equal(h.writes.length, 0)
  assert.deepEqual(h.navigations, [])
})

test('modified, new-tab, cancelled, unrelated, traversal and language transitions cannot borrow a pending source', async () => {
  for (const properties of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }, { altKey: true }, { button: 1 }, { defaultPrevented: true }]) {
    const h = await harness()
    h.click(properties)
    h.prepare()
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en')
  }
  for (const properties of [{ sourceElement: undefined }, { sourceElement: {} }, { navigationType: 'traverse' }, { signal: AbortSignal.abort() }]) {
    const h = await harness()
    h.click()
    h.prepare(article, properties)
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en')
  }
  const language = await harness()
  language.click()
  language.prepare('/ja/posts/one')
  language.page('/ja/posts/one', 1, 'ja')
  assert.equal(language.back.getAttribute('href'), '/ja')
  const tab = await harness()
  tab.link.target = '_blank'
  tab.click()
  tab.prepare()
  tab.page(article, 1)
  assert.equal(tab.back.getAttribute('href'), '/en')
})

test('native null-state rendering owns synchronous router callbacks without state writes', async () => {
  let reentered = false
  const h = await harness({
    path: article,
    state: router(1),
    onNavigate(reenter) {
      if (!reentered) {
        reentered = true
        reenter()
      }
    },
  })
  h.pop('/en/timeline#year-2024', null)
  assert.deepEqual(h.navigations, [{ href: 'https://example.test/en/timeline#year-2024' }])
  assert.equal(h.writes.length, 0)
  await setImmediate()
})

test('direct localized articles retain the SSR fallback with real BCP47 document tags', async () => {
  for (const [lang, path, expected] of [['zh-CN', '/posts/one', '/'], ['ja-JP', '/ja/posts/one', '/ja'], ['en', article, '/en']]) {
    const h = await harness({ path, lang })
    assert.equal(h.back.getAttribute('href'), expected)
    assert.equal(h.writes.length, 0)
  }
})

test('a rejected footer traversal cannot pull the reader back after another navigation starts', async () => {
  let reject = (_error: Error) => {}
  const h = await harness({
    native: true,
    onTraverse: () => new Promise((_resolve, fail) => { reject = fail }),
  })
  h.click()
  h.prepare()
  h.page(article, 1)
  h.footer()
  h.prepare('/en/about', { sourceElement: undefined })
  reject(new Error('The traversal was superseded'))
  await setImmediate()
  assert.deepEqual(h.navigations, [{ traverse: 'entry-0' }])
})

test('missing anchors, downloads and external links cannot create a pending article source', async () => {
  const targets = [null, { closest: () => null }]
  for (const target of targets) {
    const h = await harness()
    h.click({ target })
    h.prepare()
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en')
  }
  for (const download of [true, false]) {
    const h = await harness()
    const element = {
      ...h.link,
      href: download ? h.link.href : 'https://other.test/en/posts/one',
      hasAttribute: (name: string) => download && name === 'download',
      closest: (): unknown => element,
    }
    h.click({ target: element })
    h.prepare(article, { sourceElement: element })
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en')
  }
})

test('an unclaimed click expires at the end of dispatch instead of being reused later', async () => {
  const h = await harness()
  h.click()
  await setImmediate()
  h.prepare()
  h.page(article, 1)
  assert.equal(h.back.getAttribute('href'), '/en')
})

test('plain-link footer navigation restores its exact clicked snapshot without traversal', async () => {
  const h = await harness()
  h.click()
  h.prepare()
  h.page(article, 1)
  const click = h.footer()
  assert.equal(click.defaultPrevented, false)
  h.prepare('/en/timeline', { sourceElement: click.target })
  h.setLinkTop(220)
  h.page('/en/timeline', 2)
  assert.equal(h.window.scrollY, 100)
  assert.equal(h.document.activeElement, h.link)
  assert.deepEqual(h.navigations, [])
  assert.equal(h.writes.length, 0)
})

test('a missing native source entry degrades to the known ordinary source link', async () => {
  const h = await harness({ native: true })
  h.click()
  h.prepare()
  h.page(article, 1)
  h.entries.splice(0, 1)
  assert.equal(h.footer().defaultPrevented, false)
  assert.equal(h.back.getAttribute('href'), '/en/timeline')
  assert.deepEqual(h.navigations, [])
})

test('storage failure retains in-document entry identity without writing router state', async () => {
  const h = await harness({ native: true, storageBlocked: true })
  h.click()
  h.prepare()
  h.page(article, 1)
  assert.equal(h.back.getAttribute('href'), '/en/timeline')
  assert.equal(h.footer().defaultPrevented, true)
  assert.deepEqual(h.navigations, [{ traverse: 'entry-0' }])
  assert.equal(h.writes.length, 0)
})

test('scroll snapshots persist against the actual native list entry across document reconstruction', async () => {
  const h = await harness({ native: true })
  h.setLinkTop(43)
  fire(h.window, 'scroll')
  const restored = await harness({ native: true, storage: h.storage, entries: h.entries })
  restored.flushFrames()
  assert.equal(restored.window.scrollY, 77)
  assert.equal(restored.document.activeElement, restored.link)
})

test('home navigation deliberately scrolls to the top and never borrows the previous list snapshot', async () => {
  const h = await harness()
  const home = {
    ...h.link,
    href: 'https://example.test/en/timeline',
    hasAttribute: (name: string) => name === 'data-reading-home',
    closest: (): unknown => home,
  }
  h.window.scrollY = 400
  assert.equal(h.click({ target: home }).defaultPrevented, true)
  assert.equal(h.window.scrollY, 0)
  home.href = 'https://example.test/en'
  h.click({ target: home })
  h.prepare('/en', { sourceElement: home })
  h.window.scrollY = 400
  h.page('/en', 1)
  assert.equal(h.window.scrollY, 0)
})

test('a failed native traversal falls back only while its original attempt still owns navigation', async () => {
  const h = await harness({ native: true, onTraverse: () => Promise.reject(new Error('Entry became unreachable')) })
  h.click()
  h.prepare()
  h.page(article, 1)
  h.footer()
  await setImmediate()
  assert.deepEqual(h.navigations, [{ traverse: 'entry-0' }, { href: 'https://example.test/en/timeline' }])
})

test('a browser microtask checkpoint between capture and router bubble does not discard this click', async () => {
  for (const native of [true, false]) {
    const h = await harness({ native, captureCheckpoint: true })
    const click = h.click()
    await Promise.resolve()
    assert.equal(click.eventPhase, 1, 'the native click is still in its capture phase')
    h.prepare()
    h.page(article, 1)
    assert.equal(h.back.getAttribute('href'), '/en/timeline')
  }
})

test('a new no-API push cannot reuse a discarded forward entry source with the same Astro index', async () => {
  const h = await harness()
  h.click()
  h.prepare()
  h.page(article, 1)
  assert.equal(h.back.getAttribute('href'), '/en/timeline')
  h.pop('/en/timeline', 0)
  h.page('/en/timeline', 0)
  h.prepare(article, { sourceElement: undefined })
  h.page(article, 1)
  assert.equal(h.back.getAttribute('href'), '/en')
})

test('a no-API hash push reusing a discarded forward index inherits only the entry just left', async () => {
  const h = await harness()
  h.click()
  h.prepare()
  h.page(article, 1)
  h.prepare('/en', { sourceElement: undefined })
  h.page('/en', 2)
  h.click()
  h.prepare()
  h.page(article, 3)
  h.pop(article, 1)
  h.hash(`${article}#new-branch`, 2)
  assert.equal(h.back.getAttribute('href'), '/en/timeline')
  assert.equal(h.footer().defaultPrevented, false)
  assert.equal(h.writes.length, 0)
})

test('leaving a timeline with browser Back and re-entering via a new link resumes its scroll position', async () => {
  const h = await harness({ native: true, path: '/en' })
  h.prepare('/en/timeline', { sourceElement: undefined })
  h.page('/en/timeline', 1)
  h.setLinkTop(260)
  fire(h.window, 'scroll')
  h.pop('/en', 0)
  h.page('/en', 0)
  h.window.scrollY = 0
  h.setLinkTop(900)
  h.prepare('/en/timeline', { sourceElement: undefined })
  h.page('/en/timeline', 2)
  assert.equal(h.window.scrollY, 640)
  assert.equal(h.document.activeElement, h.link)
  assert.equal(h.writes.length, 0)
})

test('clicking a near-top list item keeps its exact saved position across preparation, entry change, and restore scroll', async () => {
  const h = await harness({ native: true, path: '/en/2' })
  const other = {
    href: 'https://example.test/en/posts/other',
    target: '',
    getBoundingClientRect: () => ({ top: 240, bottom: 270 }),
    hasAttribute: (name: string) => name === 'data-reading-item',
    closest: (selector: string): unknown => selector === '[data-reading-list]' ? { dataset: { readingList: 'home' } } : other,
    focus: () => { h.document.activeElement = other },
  }
  const originalAll = Reflect.get(h.document, 'querySelectorAll') as () => unknown[]
  Object.assign(h.document, {
    querySelectorAll: () => originalAll().length ? [h.link, other] : [],
  })
  // Click the primary link while it sits near the top edge (bottom <= 80px).
  h.setLinkTop(10)
  h.click()
  h.prepare()
  // Trailing scroll event dispatched by the browser while Astro fetches the article.
  fire(h.window, 'scroll')
  h.move(article, 1)
  h.page(article, 1)
  h.setLinkTop(510)
  h.pop('/en/2', 0)
  h.page('/en/2', 0)
  assert.equal(h.document.activeElement, h.link, 'preparation, trailing scroll, and currententrychange must not overwrite the clicked link with a lower link')
  assert.equal(h.window.scrollY, 500)
  assert.equal(h.writes.length, 0)
})
