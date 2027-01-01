import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { chromium } from '@playwright/test'
import { initHeadTransitions } from '../src/utils/head-transitions.ts'

const REPO_ROOT = new URL('..', import.meta.url)

async function readRepoFile(relativePath: string): Promise<string> {
  return readFile(new URL(relativePath, REPO_ROOT), 'utf8')
}

function extractHeadInlineScript(headSource: string): string {
  const marker = '<!-- Theme Toggle -->'
  const markerIndex = headSource.indexOf(marker)
  assert.ok(markerIndex !== -1, 'Head.astro must contain <!-- Theme Toggle --> marker')

  const afterMarker = headSource.slice(markerIndex)
  const match = afterMarker.match(/<script\b[^>]*>([\s\S]*?)<\/script>/)
  assert.ok(match?.[1], 'Head.astro must contain an inline script after <!-- Theme Toggle -->')
  return match[1]
}

interface MockListener {
  handler: (event: any) => void
  once: boolean
}

class MockEventTarget {
  listeners = new Map<string, MockListener[]>()

  addEventListener(type: string, handler: (event: any) => void, options?: { once?: boolean }): void {
    const list = this.listeners.get(type) ?? []
    list.push({ handler, once: Boolean(options?.once) })
    this.listeners.set(type, list)
  }

  removeEventListener(type: string, handler: (event: any) => void): void {
    const list = this.listeners.get(type)
    if (!list) {
      return
    }
    this.listeners.set(type, list.filter(entry => entry.handler !== handler))
  }

  dispatch(type: string, event: any = {}): void {
    const list = [...(this.listeners.get(type) ?? [])]
    for (const entry of list) {
      if (entry.once) {
        this.removeEventListener(type, entry.handler)
      }
      entry.handler(event)
    }
  }
}

class MockElement extends MockEventTarget {
  classes = new Set<string>()
  attributes = new Map<string, string>()
  children: MockElement[] = []

  classList = {
    toggle: (token: string, force?: boolean) => {
      const shouldAdd = force === undefined ? !this.classes.has(token) : Boolean(force)
      if (shouldAdd) {
        this.classes.add(token)
      }
      else {
        this.classes.delete(token)
      }
      return shouldAdd
    },
    contains: (token: string) => this.classes.has(token),
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value)
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name)
  }

  hasAttribute(name: string): boolean {
    return this.attributes.has(name)
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null
  }

  querySelector(selector: string): MockElement | null {
    return selector === ':scope > [data-article-find-content]'
      ? this.children.find(child => child.hasAttribute('data-article-find-content')) ?? null
      : null
  }
}

function createMockDocument(options: { supportsViewTransitions?: boolean, postContentChildCount?: number | null } = {}) {
  const { supportsViewTransitions = true, postContentChildCount = null } = options
  const docTarget = new MockEventTarget()
  const documentElement = new MockElement()
  const metaThemeColor = new MockElement()
  let postContent: MockElement | null = null

  if (postContentChildCount !== null) {
    postContent = new MockElement()
    for (let i = 0; i < postContentChildCount; i++) {
      postContent.children.push(new MockElement())
    }
  }

  const doc: Record<string, any> = {
    documentElement,
    head: {
      querySelector: (selector: string) => (selector === 'meta[name="theme-color"]' ? metaThemeColor : null),
    },
    querySelectorAll: () => [],
    getElementById: (id: string) => (id === 'post-content' ? postContent : null),
    setPostContentChildren(count: number | null) {
      if (count === null) {
        postContent = null
        return
      }
      postContent = new MockElement()
      for (let i = 0; i < count; i++) {
        postContent.children.push(new MockElement())
      }
    },
    addEventListener: docTarget.addEventListener.bind(docTarget),
    removeEventListener: docTarget.removeEventListener.bind(docTarget),
    dispatch: docTarget.dispatch.bind(docTarget),
  }

  if (supportsViewTransitions) {
    doc.startViewTransition = () => ({})
  }

  return doc
}

function runHeadScriptHarness(
  scriptSource: string,
  options: {
    reduceMotion?: boolean
    prefersReducedMotion?: boolean
    supportsViewTransitions?: boolean
    postContentChildCount?: number | null
  } = {},
) {
  const {
    reduceMotion = false,
    prefersReducedMotion = false,
    supportsViewTransitions = true,
    postContentChildCount = 10,
  } = options

  const doc = createMockDocument({ supportsViewTransitions, postContentChildCount })
  const timers = new Map<number, { fn: () => void, ms: number }>()
  let nextTimerId = 1

  const win: Record<string, any> = {
    matchMedia: (query: string) => ({
      matches: query === '(prefers-reduced-motion: reduce)' ? prefersReducedMotion : false,
    }),
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextTimerId++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout: (id: number) => {
      timers.delete(id)
    },
  }

  const context = vm.createContext({
    window: win,
    document: doc,
    localStorage: {
      getItem: () => null,
    },
    defaultMode: 'light',
    lightMode: '#ffffff',
    darkMode: '#111111',
    reduceMotion,
  })

  vm.runInContext(scriptSource, context)
  initHeadTransitions(win as unknown as Window, doc as unknown as Document)

  return {
    doc,
    win,
    timers,
    flushTimers() {
      const pending = [...timers.entries()]
      timers.clear()
      for (const [, timer] of pending) {
        timer.fn()
      }
    },
  }
}

test('rendered motion animates seven real content blocks in both structures and respects reduced motion', async () => {
  const browser = await chromium.launch({ headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
    const css = await readRepoFile('src/styles/transition.css')
    const blocks = Array.from({ length: 9 }, (_, index) => `<p>Paragraph ${index + 1}</p>`).join('')
    for (const wrapped of [false, true]) {
      await page.setContent(`<html data-soft-nav><body><div id="post-content">${wrapped ? `<div data-article-find-content>${blocks}</div><aside>Copyright</aside>` : blocks}</div><details id="toc-container"><summary>Contents</summary><ul id="toc-links-list"><li>One</li><li>Two</li></ul></details></body></html>`)
      await page.addStyleTag({ content: css })
      const styles = await page.evaluate(() => {
        const container = document.querySelector('[data-article-find-content]') || document.querySelector('#post-content')!
        return Array.from(container.children).map(el => ({ name: getComputedStyle(el).animationName, delay: getComputedStyle(el).animationDelay }))
      })
      assert.deepEqual(styles.slice(0, 7), ['0.15s', '0.2s', '0.25s', '0.3s', '0.35s', '0.4s', '0.45s'].map(delay => ({ name: 'fadeInUp', delay })))
      assert.ok(styles.slice(7).every(style => style.name === 'none'))
      if (wrapped)
        assert.equal(await page.locator('[data-article-find-content]').evaluate(el => getComputedStyle(el).animationName), 'none')
      await page.evaluate(() => document.documentElement.removeAttribute('data-soft-nav'))
      assert.equal(await page.locator('#post-content p').first().evaluate(el => getComputedStyle(el).animationName), 'none')
      await page.setViewportSize({ width: 1600, height: 900 })
      assert.equal(await page.locator('#toc-links-list li').first().evaluate(el => getComputedStyle(el).animationName), 'fadeInUp')
      assert.equal(await page.locator('#toc-links-list li').nth(1).evaluate(el => getComputedStyle(el).animationDelay), '0.2s')
      for (const width of [375, 1440, 1600]) {
        await page.setViewportSize({ width, height: 900 })
        await page.evaluate(() => {
          document.documentElement.classList.add('reduce-motion')
          document.documentElement.setAttribute('data-soft-nav', '')
        })
        const reduced = await page.locator('#toc-container, #toc-links-list > *, #post-content p').evaluateAll(elements => elements.map(el => ({ name: getComputedStyle(el).animationName, opacity: getComputedStyle(el).opacity })))
        assert.ok(reduced.every(style => style.name === 'none' && style.opacity === '1'), `No moving or hidden content at ${width}px with reduced motion`)
      }
    }
  }
  finally {
    await browser.close()
  }
})

test('wrapped article cleanup waits for the seventh real block, not wrapper or metadata, and retains fallback', async () => {
  const script = extractHeadInlineScript(await readRepoFile('src/layouts/Head.astro'))
  const harness = runHeadScriptHarness(script, { postContentChildCount: 3 })
  const outer = harness.doc.getElementById('post-content')!
  const wrapper = new MockElement()
  wrapper.setAttribute('data-article-find-content', '')
  wrapper.children = Array.from({ length: 12 }, () => new MockElement())
  outer.children[0] = wrapper
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.dispatch('astro:after-swap')
  assert.equal(harness.timers.size, 1)
  assert.equal(Array.from(harness.timers.values())[0].ms, 1200)
  outer.children[2].dispatch('animationend', { target: outer.children[2], animationName: 'fadeInUp' })
  wrapper.dispatch('animationend', { target: wrapper, animationName: 'fadeInUp' })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), true, 'Metadata and wrapper must not stop real body animation')
  const seventh = wrapper.children[6]
  seventh.dispatch('animationend', { target: seventh, animationName: 'fadeInUp' })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)
  assert.equal(harness.timers.size, 0)
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.dispatch('astro:after-swap')
  harness.flushTimers()
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)
})

test('transition.css retains cold-load and motion gating alongside the rendered seven-block contract', async () => {
  const css = await readRepoFile('src/styles/transition.css')
  assert.ok(!/(?:^|\n)\s*#post-content\s*>\s*\*\s*\{/.test(css), 'Cold loads must not receive an unscoped opacity rule')
  assert.match(css, /html\[data-soft-nav\]:not\(\.reduce-motion\):not\(\[data-theme-changing\]\)/)
  assert.match(css, /html\.reduce-motion\s*\{[\s\S]*#post-content\s*>\s*\*,[\s\S]*opacity:\s*1;[\s\S]*animation:\s*none;/)
  assert.match(css, /#post-date\s*\{/)
  assert.match(css, /#back-button\s*\{/)
})

test('Head.astro omits data-soft-nav on cold loads and sets it on astro:before-swap only when motion is enabled', async () => {
  const headSource = await readRepoFile('src/layouts/Head.astro')
  const scriptSource = extractHeadInlineScript(headSource)

  assert.equal(scriptSource.includes('astro:before-swap'), false, 'Head.astro inline script must not embed View Transition listeners')
  assert.equal(scriptSource.includes('scheduleSoftNavCleanup'), false, 'Head.astro inline script must not embed soft-nav cleanup')
  assert.equal(scriptSource.includes('dataLayer'), false, 'Head.astro inline script must not embed GA4 setup')
  assert.ok(headSource.includes('initHeadTransitions'), 'Head.astro must invoke externalized initHeadTransitions')

  // 1. Cold load with motion enabled: no data-soft-nav
  const normal = runHeadScriptHarness(scriptSource, {
    reduceMotion: false,
    prefersReducedMotion: false,
    supportsViewTransitions: true,
  })
  assert.equal(typeof normal.win.__shioriHead?.initTheme, 'function', 'Inline script must expose initTheme on window.__shioriHead')
  assert.equal(typeof normal.win.__shioriHead?.initMotionPref, 'function', 'Inline script must expose initMotionPref on window.__shioriHead')
  assert.equal(typeof normal.win.__shioriHead?.activateAsyncStylesheets, 'function', 'Inline script must expose activateAsyncStylesheets on window.__shioriHead')
  assert.equal(normal.doc.documentElement.hasAttribute('data-soft-nav'), false, 'Cold load must omit data-soft-nav')
  assert.equal(normal.doc.documentElement.classList.contains('reduce-motion'), false)

  // Soft navigation when motion is enabled -> sets data-soft-nav on newDocument
  const incomingNormal = createMockDocument({ supportsViewTransitions: true })
  normal.doc.dispatch('astro:before-swap', { newDocument: incomingNormal })
  assert.equal(incomingNormal.documentElement.hasAttribute('data-soft-nav'), true, 'astro:before-swap must set data-soft-nav when reduce-motion is false')

  // Soft navigation while theme is changing -> omits/removes data-soft-nav
  normal.doc.documentElement.setAttribute('data-theme-changing', '')
  const incomingDuringTheme = createMockDocument({ supportsViewTransitions: true })
  incomingDuringTheme.documentElement.setAttribute('data-soft-nav', '')
  normal.doc.dispatch('astro:before-swap', { newDocument: incomingDuringTheme })
  assert.equal(incomingDuringTheme.documentElement.hasAttribute('data-soft-nav'), false, 'Theme switching must not enable data-soft-nav')
  normal.doc.documentElement.removeAttribute('data-theme-changing')

  // 2. Theme config reduceMotion = true -> never sets data-soft-nav
  const configReduced = runHeadScriptHarness(scriptSource, { reduceMotion: true })
  const incomingConfigReduced = createMockDocument({ supportsViewTransitions: true })
  configReduced.doc.dispatch('astro:before-swap', { newDocument: incomingConfigReduced })
  assert.equal(incomingConfigReduced.documentElement.classList.contains('reduce-motion'), true)
  assert.equal(incomingConfigReduced.documentElement.hasAttribute('data-soft-nav'), false)

  // 3. OS prefers-reduced-motion: reduce -> never sets data-soft-nav
  const osReduced = runHeadScriptHarness(scriptSource, { prefersReducedMotion: true })
  const incomingOsReduced = createMockDocument({ supportsViewTransitions: true })
  osReduced.doc.dispatch('astro:before-swap', { newDocument: incomingOsReduced })
  assert.equal(incomingOsReduced.documentElement.classList.contains('reduce-motion'), true)
  assert.equal(incomingOsReduced.documentElement.hasAttribute('data-soft-nav'), false)

  // 4. Browser without startViewTransition -> never sets data-soft-nav
  const noVt = runHeadScriptHarness(scriptSource, { supportsViewTransitions: false })
  const incomingNoVt = createMockDocument({ supportsViewTransitions: false })
  noVt.doc.dispatch('astro:before-swap', { newDocument: incomingNoVt })
  assert.equal(incomingNoVt.documentElement.classList.contains('reduce-motion'), true)
  assert.equal(incomingNoVt.documentElement.hasAttribute('data-soft-nav'), false)
})

test('Head.astro clears data-soft-nav when capped animation completes, aborts, or falls back', async () => {
  const headSource = await readRepoFile('src/layouts/Head.astro')
  const scriptSource = extractHeadInlineScript(headSource)
  const harness = runHeadScriptHarness(scriptSource, { postContentChildCount: 12 })

  // Case A: 12 children -> waits for 7th child fadeInUp animationend
  const incomingA = createMockDocument({ supportsViewTransitions: true })
  harness.doc.dispatch('astro:before-swap', { newDocument: incomingA })
  assert.equal(incomingA.documentElement.hasAttribute('data-soft-nav'), true)
  // Simulate Astro copying root attribute onto document
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.setPostContentChildren(12)
  harness.doc.dispatch('astro:after-swap')

  const postContentA = harness.doc.getElementById('post-content')!
  const seventhChild = postContentA.children[6]

  // Unrelated animationName on 7th child must not clear early
  seventhChild.dispatch('animationend', { target: seventhChild, animationName: 'otherAnim' })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), true)

  // fadeInUp animationend on 7th child clears data-soft-nav
  seventhChild.dispatch('animationend', { target: seventhChild, animationName: 'fadeInUp' })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)
  assert.equal(harness.timers.size, 0, 'Fallback timer must be cleared when animationend fires')

  // Case B: 3 children -> waits for 3rd child, clears on animationcancel
  const incomingB = createMockDocument({ supportsViewTransitions: true })
  harness.doc.dispatch('astro:before-swap', { newDocument: incomingB })
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.setPostContentChildren(3)
  harness.doc.dispatch('astro:after-swap')

  const thirdChild = harness.doc.getElementById('post-content')!.children[2]
  thirdChild.dispatch('animationcancel', { target: thirdChild, animationName: 'fadeInUp' })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)

  // Case C: Non-article page without #post-content -> clears immediately on astro:after-swap
  const incomingC = createMockDocument({ supportsViewTransitions: true })
  harness.doc.dispatch('astro:before-swap', { newDocument: incomingC })
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.setPostContentChildren(null)
  harness.doc.dispatch('astro:after-swap')
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)

  // Case D: Fallback timer clears data-soft-nav if animationend never fires
  const incomingD = createMockDocument({ supportsViewTransitions: true })
  harness.doc.dispatch('astro:before-swap', { newDocument: incomingD })
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.setPostContentChildren(10)
  harness.doc.dispatch('astro:after-swap')
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), true)
  assert.equal(harness.timers.size, 1)
  harness.flushTimers()
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)

  // Case E: Aborted preparation clears stale data-soft-nav
  const abortTarget = new MockEventTarget()
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  harness.doc.dispatch('astro:before-preparation', { signal: abortTarget })
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  abortTarget.dispatch('abort')
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)

  // Case F: Rejected viewTransition.ready clears data-soft-nav
  const incomingF = createMockDocument({ supportsViewTransitions: true })
  let rejectReady!: (reason?: unknown) => void
  const ready = new Promise<void>((_, reject) => {
    rejectReady = reject
  })
  harness.doc.dispatch('astro:before-swap', { newDocument: incomingF, viewTransition: { ready } })
  harness.doc.documentElement.setAttribute('data-soft-nav', '')
  rejectReady(new Error('skipped'))
  await Promise.resolve()
  await Promise.resolve()
  assert.equal(harness.doc.documentElement.hasAttribute('data-soft-nav'), false)
})

test('built dist output omits data-soft-nav on cold HTML and ships capped soft-nav CSS', async (t) => {
  const distDir = new URL('dist/', REPO_ROOT)
  if (!existsSync(distDir)) {
    t.skip('dist/ has not been built yet')
    return
  }

  const indexHtml = await readFile(new URL('index.html', distDir), 'utf8')
  assert.ok(!indexHtml.includes('data-soft-nav='), 'Built cold HTML must not set data-soft-nav')

  const astroDir = path.join(fileURLToPath(distDir), '_astro')
  if (!existsSync(astroDir)) {
    t.skip('dist/_astro/ does not exist')
    return
  }

  const cssFiles = (await readdir(astroDir)).filter(file => file.endsWith('.css'))
  assert.ok(cssFiles.length > 0, 'Expected built CSS files in dist/_astro/')

  const allCss = (await Promise.all(cssFiles.map(file => readFile(path.join(astroDir, file), 'utf8')))).join('\n')
  assert.match(
    allCss,
    /html\[data-soft-nav\]:not\(\.reduce-motion\):not\(\[data-theme-changing\]\)\s+#post-content(?::not\(:has\(>\s*\[data-article-find-content\]\)\))?\s*>\s*\*?:nth-child\(-n\+7\)/,
    'Built CSS must contain the soft-nav gated 7-block cap selector',
  )
  assert.ok(
    !/#post-content\s*>\s*\*?:nth-child\((?:8|9|10|11|12|13|14|15|n\+16|n\+8)\)/.test(allCss),
    'Built CSS must not contain delay rules beyond child 7 or mobile-only nth-child(n+8) cap',
  )
  assert.ok(
    !/(?:^|[},])\s*#post-content\s*>\s*\*\s*\{[^}]*opacity:\s*0/.test(allCss),
    'Built CSS must not contain an unscoped #post-content > * opacity: 0 rule',
  )
})
