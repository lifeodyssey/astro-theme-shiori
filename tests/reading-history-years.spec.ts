import type { Page, TestInfo } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const origin = process.env.PLAYWRIGHT_BASE_URL ?? process.env.READING_TEST_ORIGIN ?? 'http://127.0.0.1:4321'

declare global {
  interface Window {
    readingYearProbe: {
      readyPath: string
      documentId: string
      clickOffset: number
      events: Array<{ event: string, path: string, state: unknown, indexNaN: boolean, documentId: string, persisted?: boolean }>
      partialWrites: unknown[]
      historyGoCalls: Array<number | undefined>
    }
  }
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
  await context.addInitScript(() => {
    window.readingYearProbe = { readyPath: '', documentId: crypto.randomUUID(), clickOffset: 0, events: [], partialWrites: [], historyGoCalls: [] }
    const go = history.go.bind(history)
    history.go = (delta) => {
      window.readingYearProbe.historyGoCalls.push(delta)
      go(delta)
    }
    const record = (event: Event) => window.readingYearProbe.events.push({
      event: event.type,
      path: location.pathname + location.hash,
      state: history.state,
      indexNaN: Number.isNaN(history.state?.index),
      documentId: window.readingYearProbe.documentId,
      persisted: event instanceof PageTransitionEvent ? event.persisted : undefined,
    })
    for (const name of ['pageshow', 'popstate'])
      window.addEventListener(name, record)
    for (const name of ['astro:before-preparation', 'astro:page-load'])
      document.addEventListener(name, record)
    document.addEventListener('astro:page-load', () => {
      window.readingYearProbe.readyPath = location.pathname
    })
    document.addEventListener('pointerdown', (event) => {
      const anchor = event.target instanceof Element ? event.target.closest('a[data-reading-item]') : null
      if (anchor)
        window.readingYearProbe.clickOffset = anchor.getBoundingClientRect().top
    }, { capture: true })
    const replace = history.replaceState.bind(history)
    history.replaceState = (data, unused, url) => {
      if (history.state === null && data?.readingJourney)
        window.readingYearProbe.partialWrites.push({ path: location.pathname + location.hash, data })
      replace(data, unused, url)
    }
  })
})

async function settle(page: Page) {
  await page.waitForFunction(() => window.readingYearProbe.readyPath === location.pathname
    && document.fonts.status === 'loaded'
    && document.getAnimations().every(animation => animation.effect?.getTiming().iterations === Infinity
      || animation.playState === 'finished' || animation.playState === 'idle'), undefined, { timeout: 10000, polling: 50 })
}

async function snapshot(page: Page, step: string) {
  return page.evaluate(step => ({
    step,
    url: location.href,
    state: history.state,
    indexNaN: Number.isNaN(history.state?.index),
    validState: history.state === null || Number.isInteger(history.state.index),
    hasNavigation: 'navigation' in window,
    scrollY,
    activeHref: document.activeElement?.getAttribute('href'),
    returnHref: document.querySelector('[data-reading-return]')?.getAttribute('href'),
    probe: window.readingYearProbe,
  }), step)
}

async function attach(page: Page, testInfo: TestInfo, steps: unknown[]) {
  steps.push(await snapshot(page, 'final'))
  await testInfo.attach('year-history-journey', { body: JSON.stringify(steps, null, 2), contentType: 'application/json' })
}

for (const prefix of ['', '/en', '/ja']) {
  for (const noNavigation of [false, true]) {
    for (const returnMode of ['browser', 'footer']) {
      test(`${prefix || 'zh'} ${noNavigation ? 'no-api' : 'native-api'} ${returnMode}: native year, three articles, repeated Back/Forward`, async ({ page, context }, testInfo) => {
        if (noNavigation)
          await context.addInitScript(() => { Reflect.deleteProperty(window, 'navigation') })
        await page.setViewportSize({ width: 375, height: 812 })
        const listUrl = `${origin}${prefix}/timeline`
        const steps: unknown[] = []
        try {
          await page.goto(`${origin}${prefix}/about`)
          await page.goto(listUrl)
          await settle(page)
          expect(await page.evaluate(() => 'navigation' in window)).toBe(!noNavigation)
          await page.locator('[data-year-picker] select').selectOption('year-2024')
          await expect(page).toHaveURL(`${listUrl}#year-2024`)
          expect(await page.evaluate(() => history.state)).toBeNull()
          const articles = await page.locator('[data-reading-year] a[data-reading-item]').evaluateAll((links) => {
            const all = links.map(link => ({ href: link.getAttribute('href')!, year: link.closest('[data-reading-year]')!.id }))
            const selected = all.filter(article => article.year === 'year-2024').slice(0, 3)
            // The real Japanese corpus has only two 2024 translations. Use its
            // real adjacent-year article; never invent a third translation.
            for (const article of all) {
              if (selected.length === 3)
                break
              if (!selected.some(item => item.href === article.href))
                selected.push(article)
            }
            return selected
          })
          expect(new Set(articles.map(article => article.href)).size).toBe(3)
          steps.push(await snapshot(page, 'native-year'))
          for (let round = 0; round < 2; round++) {
            for (const [index, { href, year }] of articles.entries()) {
              if (new URL(page.url()).hash !== `#${year}`)
                await page.locator('[data-year-picker] select').selectOption(year)
              const sourceUrl = `${listUrl}#${year}`
              await expect(page).toHaveURL(sourceUrl)
              const anchor = page.locator(`a[data-reading-item][href="${href}"]`).first()
              await anchor.click()
              await page.waitForURL(origin + href)
              await settle(page)
              const offset = await page.evaluate(() => window.readingYearProbe.clickOffset)
              const article = await snapshot(page, `${round}-${index}-article`)
              steps.push(article)
              expect.soft(article.indexNaN, 'Astro index must never become NaN').toBe(false)
              expect.soft(article.validState, 'every rendered article retains complete numeric router identity').toBe(true)
              const back = page.locator('[data-reading-return]')
              expect(new URL((await back.getAttribute('href'))!, origin).pathname).toBe(`${prefix}/timeline`)
              // Exercise the same article through browser traversal before the selected return path.
              await page.goBack()
              await page.waitForURL(sourceUrl)
              await expect(page.locator('[data-reading-list="timeline"]')).toBeVisible()
              await settle(page)
              await expect(anchor).toBeFocused()
              await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - offset)).toBeLessThan(4)
              steps.push(await snapshot(page, `${round}-${index}-back`))
              await page.goForward()
              await page.waitForURL(origin + href)
              await settle(page)
              expect(new URL((await back.getAttribute('href'))!, origin).pathname).toBe(`${prefix}/timeline`)
              const beforeReturn = await page.evaluate(() => ({ length: history.length, calls: window.readingYearProbe.historyGoCalls.length }))
              if (noNavigation)
                await expect(back).toHaveAttribute('href', `${prefix}/timeline#${year}`)
              if (returnMode === 'browser')
                await page.goBack()
              else
                await back.click()
              await page.waitForURL(sourceUrl)
              await expect(page.locator('[data-reading-list="timeline"]')).toBeVisible()
              await settle(page)
              await expect(anchor).toBeFocused()
              await expect.poll(async () => Math.abs((await anchor.boundingBox())!.y - offset)).toBeLessThan(4)
              const returned = await snapshot(page, `${round}-${index}-${returnMode}-return`)
              steps.push(returned)
              expect.soft(returned.indexNaN).toBe(false)
              expect.soft(returned.validState, 'native hash state stays null; router state retains its numeric index').toBe(true)
              if (returnMode === 'footer') {
                expect(returned.probe.historyGoCalls.slice(beforeReturn.calls), 'footer never guesses a history.go distance').toEqual([])
                const expectedLength = beforeReturn.length + (noNavigation ? 1 : 0)
                expect(await page.evaluate(() => history.length), noNavigation ? 'fallback follows a normal link' : 'native traversal preserves the exact history slot').toBe(expectedLength)
              }
            }
          }
          expect(await page.evaluate(() => window.readingYearProbe.events.every(event => !event.indexNaN)), 'router index must remain valid in intermediate lifecycle events too').toBe(true)
          expect(await page.evaluate(() => window.readingYearProbe.partialWrites)).toEqual([])
        }
        finally {
          await attach(page, testInfo, steps)
        }
      })
    }
  }
}
