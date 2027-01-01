import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const origin = process.env.PLAYWRIGHT_BASE_URL ?? process.env.READING_TEST_ORIGIN ?? 'http://127.0.0.1:4321'
const articlePath = '/posts/share-html-geo-webmcp-mcp-retrospective'

interface NativeNavigation {
  currentEntry: { key: string }
  traverseTo: (key: string) => unknown
}

declare global {
  interface Window {
    readingEntryProbe: {
      readyPath: string
      goCalls: Array<number | undefined>
      traverseCalls: string[]
      events: Array<{ type: string, url: string, index: unknown, nativeKey: string | null }>
    }
  }
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(() => {
    window.readingEntryProbe = { readyPath: '', goCalls: [], traverseCalls: [], events: [] }
    const go = history.go.bind(history)
    history.go = (delta) => {
      window.readingEntryProbe.goCalls.push(delta)
      go(delta)
    }
    const nav = (window as unknown as { navigation?: NativeNavigation }).navigation
    if (nav) {
      const traverse = nav.traverseTo.bind(nav)
      nav.traverseTo = (key) => {
        window.readingEntryProbe.traverseCalls.push(key)
        return traverse(key)
      }
    }
    const record = (event: Event) => {
      const current = (window as unknown as { navigation?: NativeNavigation }).navigation
      window.readingEntryProbe.events.push({ type: event.type, url: location.href, index: history.state?.index, nativeKey: current?.currentEntry.key ?? null })
    }
    window.addEventListener('popstate', record)
    window.addEventListener('hashchange', record)
    document.addEventListener('astro:page-load', (event) => {
      window.readingEntryProbe.readyPath = location.pathname
      record(event)
    })
  })
})

async function settle(page: Page) {
  await page.waitForFunction(() => window.readingEntryProbe.readyPath === location.pathname
    && document.fonts.status === 'loaded'
    && document.getAnimations().every(animation => animation.effect?.getTiming().iterations === Infinity
      || animation.playState === 'finished' || animation.playState === 'idle'))
}

async function snapshot(page: Page) {
  return page.evaluate(() => {
    const nav = (window as unknown as { navigation?: NativeNavigation }).navigation
    return {
      url: location.href,
      index: history.state?.index,
      nativeKey: nav?.currentEntry.key ?? null,
      length: history.length,
      scrollY,
      returnHref: document.querySelector('[data-reading-return]')?.getAttribute('href'),
      focusHref: document.activeElement?.getAttribute('href'),
      probe: window.readingEntryProbe,
    }
  })
}

for (const prefix of ['', '/en', '/ja']) {
  for (const noNavigation of [false, true]) {
    test(`${prefix || 'zh'} ${noNavigation ? 'plain-link' : 'native-key'}: an earlier visit to the same article owns its source`, async ({ page, context }, testInfo) => {
      if (noNavigation)
        await context.addInitScript(() => { Reflect.deleteProperty(window, 'navigation') })
      await page.setViewportSize({ width: 375, height: 812 })
      const path = prefix + articlePath
      const listUrl = `${origin}${prefix}/timeline`
      const steps: unknown[] = []
      const errors: string[] = []
      page.on('pageerror', error => errors.push(error.message))
      try {
        await page.goto(origin + path)
        await settle(page)
        await expect(page.locator('[data-reading-return]'), 'a direct entry keeps the real same-language default').toHaveAttribute('href', prefix || '/')
        await page.goto(listUrl)
        await settle(page)
        expect(await page.evaluate(() => 'navigation' in window)).toBe(!noNavigation)
        const source = await snapshot(page)
        const sourceLink = page.locator(`a[data-reading-item][href="${path}"]`).first()
        await sourceLink.scrollIntoViewIfNeeded()
        const sourceOffset = (await sourceLink.boundingBox())!.y
        await sourceLink.click()
        await page.waitForURL(origin + path)
        await settle(page)
        const first = await snapshot(page)
        steps.push({ phase: 'first-article', ...first })
        await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', `${prefix}/timeline`)

        await page.locator('[data-reading-home]').first().click()
        await page.waitForURL(`${origin}${prefix || '/'}`)
        await settle(page)
        await page.locator(`a[data-reading-item][href="${path}"]`).first().click()
        await page.waitForURL(origin + path)
        await settle(page)
        const second = await snapshot(page)
        steps.push({ phase: 'second-article', ...second })
        expect(second.index).not.toBe(first.index)
        await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', prefix || '/')
        await page.locator('#toc-toggle').click()
        await page.locator('#toc-links-list a').first().click()
        await expect.poll(() => new URL(page.url()).hash).not.toBe('')
        await settle(page)
        steps.push({ phase: 'second-article-chapter', ...await snapshot(page) })

        // Model choosing the earlier article in the browser's history menu.
        // This explicit test action is distinct from the product footer handler.
        await page.evaluate(() => history.go(-3))
        await expect.poll(async () => (await snapshot(page)).index).toBe(first.index)
        await settle(page)
        const jumped = await snapshot(page)
        steps.push({ phase: 'earlier-article', ...jumped })
        if (!noNavigation)
          expect(jumped.nativeKey).toBe(first.nativeKey)
        const back = page.locator('[data-reading-return]')
        await expect.soft(back, 'same pathname must not reuse the later visit source').toHaveAttribute('href', `${prefix}/timeline`)
        const beforeFooter = await snapshot(page)
        await back.click()
        await expect(page).toHaveURL(listUrl)
        await settle(page)
        await expect(sourceLink).toBeFocused()
        await expect.poll(async () => Math.abs((await sourceLink.boundingBox())!.y - sourceOffset)).toBeLessThan(4)
        const returned = await snapshot(page)
        steps.push({ phase: 'footer-return', ...returned })
        expect(returned.probe.goCalls.slice(beforeFooter.probe.goCalls.length), 'footer must never guess a traversal distance').toEqual([])
        if (noNavigation) {
          expect(returned.probe.traverseCalls).toEqual([])
          expect(returned.index, 'plain navigation creates the next router entry and discards the obsolete forward branch').toBe(first.index + 1)
          await page.goBack()
          await page.waitForURL(origin + path)
          await settle(page)
          await expect(back).toHaveAttribute('href', `${prefix}/timeline`)
        }
        else {
          expect(returned.probe.traverseCalls.slice(beforeFooter.probe.traverseCalls.length)).toEqual([source.nativeKey])
          expect(returned.nativeKey, 'native return selects the original source slot').toBe(source.nativeKey)
          expect(returned.length).toBe(beforeFooter.length)
          await page.goForward()
          await page.waitForURL(origin + path)
          await settle(page)
          await expect(back).toHaveAttribute('href', `${prefix}/timeline`)
        }
        expect(errors).toEqual([])
      }
      finally {
        steps.push({ phase: 'final', ...await snapshot(page), errors })
        await testInfo.attach('same-path-entry-journey', { body: JSON.stringify(steps, null, 2), contentType: 'application/json' })
      }
    })
  }
}
