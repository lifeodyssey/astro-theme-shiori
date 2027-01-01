import process from 'node:process'
import { expect, test } from '@playwright/test'

const origin = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort())
})

for (const prefix of ['', '/en', '/ja']) {
  test(`${prefix || 'zh'} timeline dates and titles stay in separate aligned columns`, async ({ page }) => {
    for (const width of [320, 375, 1440]) {
      await page.setViewportSize({ width, height: 812 })
      await page.goto(`${origin}${prefix}/timeline`)
      const rows = await page.locator('[data-reading-list] a[data-reading-item]').evaluateAll(links => links.slice(0, 5).map((link) => {
        const date = link.querySelector('time')!.getBoundingClientRect()
        const title = link.querySelector('span')!.getBoundingClientRect()
        return { dateRight: date.right, titleLeft: title.left, titleWidth: title.width }
      }))
      expect(rows.length).toBeGreaterThan(0)
      for (const row of rows) {
        expect(row.titleLeft - row.dateRight).toBeGreaterThanOrEqual(7)
        expect(row.titleWidth).toBeGreaterThan(50)
        expect(Math.abs(row.titleLeft - rows[0].titleLeft)).toBeLessThan(1)
      }
    }
  })

  test(`${prefix || 'zh'} timeline reflows at 200 percent without narrowing titles to a word column`, async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 812 })
    await page.goto(`${origin}${prefix}/timeline`)
    await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
    const metrics = await page.locator('[data-reading-list] a[data-reading-item]').first().evaluate((link) => {
      const date = link.querySelector('time')!.getBoundingClientRect()
      const title = link.querySelector('span')!.getBoundingClientRect()
      return { dateBottom: date.bottom, titleTop: title.top, titleWidth: title.width, overflow: document.documentElement.scrollWidth - innerWidth }
    })
    expect(metrics.overflow).toBeLessThanOrEqual(1)
    expect(metrics.titleTop).toBeGreaterThanOrEqual(metrics.dateBottom)
    expect(metrics.titleWidth).toBeGreaterThan(240)
  })

  for (const source of ['/2', '/timeline']) {
    test(`${prefix || 'zh'} ${source} restores the clicked article and focus through Astro navigation`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 })
      const sourcePath = prefix + source
      await page.goto(origin + sourcePath)
      const links = page.locator('[data-reading-list] a[data-reading-item][href*="/posts/"]')
      expect(await links.count(), 'the real content fixture must contain multiple published articles').toBeGreaterThan(2)
      const link = links.nth(Math.floor(await links.count() / 2))
      await link.scrollIntoViewIfNeeded()
      const href = await link.getAttribute('href')
      const offset = (await link.boundingBox())!.y
      await link.click()
      await page.waitForURL(new URL(href!, origin).href)
      const back = page.locator('[data-reading-return]')
      await expect(back).toHaveAttribute('href', sourcePath)
      await back.click()
      await page.waitForURL(origin + sourcePath)
      const restored = page.locator(`a[data-reading-item][href="${href}"]`).first()
      await expect(restored).toBeFocused()
      await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - offset)).toBeLessThan(4)
      // Playwright may scroll the focused link while its entry animation settles.
      // The contract is to restore the position at the actual second click.
      let clickedOffset = Number.NaN
      await page.exposeFunction('recordReadingClick', (value: number) => {
        clickedOffset = value
      })
      await restored.evaluate((link) => {
        link.addEventListener('pointerdown', () => {
          const record = (window as unknown as { recordReadingClick: (value: number) => void }).recordReadingClick
          record(link.getBoundingClientRect().top)
        }, { once: true })
      })
      await restored.click()
      await page.waitForURL(new URL(href!, origin).href)
      expect(Number.isFinite(clickedOffset)).toBe(true)
      await page.goBack()
      await expect(restored).toBeFocused()
      await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - clickedOffset)).toBeLessThan(4)
    })
  }
}

for (const prefix of ['', '/en', '/ja']) {
  test(`${prefix || 'zh'} timeline survives leaving with browser Back before an article is opened`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 })
    const home = prefix || '/'
    const timeline = `${prefix}/timeline`
    await page.goto(origin + home)
    await page.locator(`a[href="${timeline}"]:visible`).first().click()
    await page.waitForURL(origin + timeline)
    await expect(page.locator('[data-reading-list="timeline"]')).toBeVisible()
    const links = page.locator('[data-reading-list] a[data-reading-item]')
    const link = links.nth(Math.floor(await links.count() / 2))
    const href = await link.getAttribute('href')
    await link.scrollIntoViewIfNeeded()
    const offset = (await link.boundingBox())!.y
    await page.goBack()
    await page.waitForURL(origin + home)
    // popstate updates the URL before Astro swaps the old timeline DOM.
    // Do not click that departing page's footer while claiming to be on home.
    await expect(page.locator('[data-reading-list="home"]')).toBeVisible()
    await page.locator(`a[href="${timeline}"]:visible`).first().click()
    await page.waitForURL(origin + timeline)
    const restored = page.locator(`a[data-reading-item][href="${href}"]`).first()
    await expect.poll(async () => Math.abs((await restored.boundingBox())!.y - offset)).toBeLessThan(4)
  })
}
