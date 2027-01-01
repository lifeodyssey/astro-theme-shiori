import type { Page } from '@playwright/test'
import process from 'node:process'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
  })
})

async function openArticle(page: Page) {
  await page.goto(BASE_URL)
  const href = process.env.TOC_TEST_PATH || await page.locator('a[href*="/posts/"]').first().getAttribute('href')
  expect(href, 'local test content must include an article').toBeTruthy()
  const url = new URL(href!, BASE_URL).href
  await page.goto(url)
  expect(await page.locator('#toc-links-list a').count()).toBeGreaterThan(0)
  return url
}

test('mobile native disclosure skips collapsed chapters and supports Enter, Space and focus rings', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openArticle(page)
  const details = page.locator('#toc-container')
  const toggle = page.locator('#toc-toggle')
  await expect(details).not.toHaveAttribute('open', '')
  await toggle.focus()
  await page.keyboard.press('Tab')
  expect(await page.evaluate(() => !!document.activeElement?.closest('#toc-links-list'))).toBe(false)
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(details).toHaveAttribute('open', '')
  await page.keyboard.press('Tab')
  await expect(page.locator('#toc-links-list a').first()).toBeFocused()
  await toggle.focus()
  await page.keyboard.press('Space')
  await expect(details).not.toHaveAttribute('open', '')
  const focus = await toggle.evaluate(el => ({ visible: el.matches(':focus-visible'), width: Number.parseFloat(getComputedStyle(el).outlineWidth) }))
  expect(focus.visible).toBe(true)
  expect(focus.width).toBeGreaterThan(0)
})

test('desktop starts expanded, and resizing through inline and dock modes resets the disclosure', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openArticle(page)
  const details = page.locator('#toc-container')
  await expect(details).toHaveAttribute('open', '')
  await page.locator('#toc-toggle').focus()
  await page.keyboard.press('Enter')
  await expect(details).not.toHaveAttribute('open', '')
  await page.keyboard.press('Space')
  await expect(details).toHaveAttribute('open', '')
  await page.setViewportSize({ width: 768, height: 1024 })
  await expect(details).not.toHaveAttribute('open', '')
  await expect(page.locator('#reading-toc-dock')).toHaveCSS('position', 'static')
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(page.locator('#reading-toc-dock')).toHaveCSS('position', 'fixed')
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(details).toHaveAttribute('open', '')
})

test('Escape closes the phone directory and restores focus without scrolling the article', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openArticle(page)
  await page.evaluate(() => window.scrollTo({ top: 400, behavior: 'instant' }))
  const before = await page.evaluate(() => window.scrollY)
  await page.locator('#toc-toggle').click()
  await page.locator('#toc-links-list a').first().focus()
  await page.keyboard.press('Escape')
  await expect(page.locator('#toc-container')).not.toHaveAttribute('open', '')
  await expect(page.locator('#toc-toggle')).toBeFocused()
  expect(await page.evaluate(() => window.scrollY)).toBe(before)
})

test('Astro navigation cleans up page listeners so a single toggle still opens exactly once', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const url = await openArticle(page)
  await page.locator('#site-title-link').click()
  await page.waitForURL(new URL('/', BASE_URL).href)
  await page.goBack()
  await page.waitForURL(url)
  await page.locator('#toc-toggle').click()
  await expect(page.locator('#toc-container')).toHaveAttribute('open', '')
  await page.keyboard.press('Escape')
  await expect(page.locator('#toc-container')).not.toHaveAttribute('open', '')
})

test('desktop and mobile chapter targets retain keyboard and axe target-size access', async ({ page }) => {
  for (const width of [1440, 375]) {
    await page.setViewportSize({ width, height: 900 })
    await openArticle(page)
    if (width === 375) {
      await page.locator('#toc-toggle').click()
    }
    const heights = await page.locator('#toc-links-list a').evaluateAll(links => links.map(link => link.getBoundingClientRect().height))
    expect(heights.every(height => height >= (width === 375 ? 44 : 24))).toBe(true)
    const result = await new AxeBuilder({ page }).include('#toc-container').withRules(['target-size']).analyze()
    expect(result.violations).toEqual([])
  }
})

test('reduced motion removes disclosure decoration transitions', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.setViewportSize({ width: 375, height: 812 })
  await openArticle(page)
  await expect(page.locator('.toc-chevron')).toHaveCSS('transition-duration', '0s')
  await page.locator('#toc-toggle').click()
  await expect(page.locator('#toc-links-list a').first()).toHaveCSS('transition-duration', '0s')
})
