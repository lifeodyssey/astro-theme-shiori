import process from 'node:process'
import { expect, test } from '@playwright/test'

const origin = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort())
})

async function settle(page: import('@playwright/test').Page) {
  await page.evaluate(() => document.fonts.ready)
  // Chromium can finish an animation without settling a previously captured
  // finished promise. Observe its real state without disabling normal motion.
  await page.waitForFunction(() => document.getAnimations().every(animation =>
    animation.effect?.getTiming().iterations === Infinity
    || animation.playState === 'finished' || animation.playState === 'idle'))
}

for (const prefix of ['', '/en', '/ja']) {
  for (const list of ['/2', '/timeline']) {
    test(`${prefix || 'zh'} ${list} footer returns to the owned entry without a history loop`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 })
      const sentinel = `${origin}${prefix}/about`
      const source = `${origin}${prefix}${list}`
      await page.goto(sentinel)
      await page.goto(source)
      await expect(page.locator('[data-reading-list]')).toBeVisible()
      await settle(page)
      // Keep a prior real in-site entry. A return must not merely replace the
      // article with another copy of the list and appear correct on screen.
      const before = await page.evaluate(() => history.length)
      const links = page.locator('[data-reading-list] a[data-reading-item][href*="/posts/"]')
      expect(await links.count()).toBeGreaterThan(2)
      const link = links.nth(Math.floor(await links.count() / 2))
      await link.scrollIntoViewIfNeeded()
      const href = (await link.getAttribute('href'))!
      const offset = (await link.boundingBox())!.y
      await page.evaluate(() => {
        (window as unknown as { readingSoftProbe: string }).readingSoftProbe = 'same-document'
      })
      await link.click()
      await page.waitForURL(origin + href)
      await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', prefix + list)
      expect(await page.evaluate(() => (window as unknown as { readingSoftProbe: string }).readingSoftProbe)).toBe('same-document')
      await page.setViewportSize({ width: 768, height: 812 })
      await page.locator('[data-reading-return]').click()
      await page.waitForURL(source)
      const restored = page.locator(`a[data-reading-item][href="${href}"]`).first()
      await expect(restored).toBeFocused()
      await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - offset)).toBeLessThan(4)
      expect(await page.evaluate(() => history.length), 'footer must traverse, not push a duplicate list entry').toBe(before + 1)
      await page.goBack()
      await page.waitForURL(sentinel)
      await page.goForward()
      await page.waitForURL(source)
      await expect(restored).toBeFocused()
      await page.goForward()
      await page.waitForURL(origin + href)
      await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', prefix + list)
      await page.locator('[data-reading-return]').click()
      await page.waitForURL(source)
      await expect(restored).toBeFocused()
      await settle(page)
      const next = links.first()
      const secondHref = (await next.getAttribute('href'))!
      await next.click()
      await page.waitForURL(origin + secondHref)
      await page.locator('[data-reading-return]').click()
      await page.waitForURL(source)
      await expect(page.locator(`a[data-reading-item][href="${secondHref}"]`).first()).toBeFocused()
      await page.goBack()
      await page.waitForURL(sentinel)
    })
  }
}

test('a timeline year and article hash jumps retain the exact source entry', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`${origin}/about`)
  await page.goto(`${origin}/timeline`)
  const select = page.locator('[data-year-picker] select')
  await expect(select).toBeVisible()
  const years = await select.locator('option').evaluateAll(options => options.map(option => (option as HTMLOptionElement).value))
  expect(years.length).toBeGreaterThan(1)
  await select.selectOption(years[1])
  await expect(page).toHaveURL(`${origin}/timeline#${years[1]}`)
  await settle(page)
  const link = page.locator(`[id="${years[1]}"] a[data-reading-item][href*="/posts/"]`).first()
  await link.scrollIntoViewIfNeeded()
  const href = (await link.getAttribute('href'))!
  const offset = (await link.boundingBox())!.y
  const source = page.url()
  const before = await page.evaluate(() => history.length)
  await link.click()
  await page.waitForURL(origin + href)
  await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', new URL(source).pathname + new URL(source).hash)
  await settle(page)
  const toc = page.locator('.toc-link')
  expect(await toc.count(), 'real selected article must expose a heading').toBeGreaterThan(1)
  await page.setViewportSize({ width: 1440, height: 900 })
  await toc.nth(0).click()
  const firstHash = new URL(page.url()).hash
  expect(firstHash).not.toBe('')
  await toc.nth(1).click()
  const secondHash = new URL(page.url()).hash
  expect(secondHash).not.toBe(firstHash)
  await page.locator('[data-reading-return]').click()
  await page.waitForURL(source)
  await expect(page.locator(`a[data-reading-item][href="${href}"]`).first()).toBeFocused()
  await expect.poll(async () => Math.abs((await page.locator(`a[data-reading-item][href="${href}"]`).first().boundingBox())!.y - offset)).toBeLessThan(4)
  expect(await page.evaluate(() => history.length)).toBe(before + 3)
  // The preceding yearless timeline remains a legitimate separate history entry.
  await page.goBack()
  await page.waitForURL(`${origin}/timeline`)
  await page.goBack()
  await page.waitForURL(`${origin}/about`)
  await page.goForward()
  await page.waitForURL(`${origin}/timeline`)
  await page.goForward()
  await page.waitForURL(source)
  await page.goForward()
  await page.waitForURL(origin + href)
  await page.goForward()
  await page.waitForURL(origin + href + firstHash)
  await page.goForward()
  await page.waitForURL(origin + href + secondHash)
  await page.locator('[data-reading-return]').click()
  await page.waitForURL(source)
})

test('direct and modifier-click article entries use normal same-language fallback', async ({ page, context }) => {
  await page.goto(`${origin}/en/2`)
  const link = page.locator('[data-reading-list] a[data-reading-item][href*="/posts/"]').first()
  await expect(link).toBeVisible()
  const href = (await link.getAttribute('href'))!
  const popupPromise = context.waitForEvent('page')
  await link.click({ modifiers: ['ControlOrMeta'] })
  const popup = await popupPromise
  await popup.waitForLoadState('domcontentloaded')
  await expect(popup.locator('[data-reading-return]')).toHaveAttribute('href', '/en')
  await expect(page).toHaveURL(`${origin}/en/2`)
  await popup.close()
  await page.goto(origin + href)
  await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', '/en')
  await page.locator('[data-reading-return]').click()
  await page.waitForURL(`${origin}/en`)
  await page.goBack()
  await page.waitForURL(origin + href)
})

test('a copied stale history state cannot claim a new direct article visit', async ({ page }) => {
  await page.goto(`${origin}/en/2`)
  const link = page.locator('[data-reading-list] a[data-reading-item][href*="/posts/"]').first()
  const href = (await link.getAttribute('href'))!
  await link.click()
  await page.waitForURL(origin + href)
  await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', '/en/2')
  expect(await page.evaluate(() => history.state)).not.toHaveProperty('readingJourney')
  // Old releases wrote this namespace into router state. It is untrusted input,
  // not evidence that a direct entry belongs to an earlier reading visit.
  const stale = {
    visit: {
      source: { path: '/en/2', lang: 'en', target: href, href, offset: 120, kind: 'home', year: '' },
      entry: { key: 'stale-entry', index: 0, url: `${origin}/en/2` },
      articleKey: 'stale-article',
    },
  }
  await page.goto(`${origin}/en/about`)
  await page.goto(origin + href)
  await page.evaluate((readingJourney) => {
    history.replaceState({ ...history.state, readingJourney }, '')
  }, stale)
  await page.reload()
  await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', '/en')
  await page.locator('[data-reading-return]').click()
  await page.waitForURL(`${origin}/en`)
  await page.goBack()
  await page.waitForURL(origin + href)
})
