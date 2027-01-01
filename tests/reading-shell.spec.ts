import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const localOrigin = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'

test.beforeEach(async ({ context }) => {
  // Local layout verification must not send analytics or fetch remote content.
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)
      ? route.continue()
      : route.abort()
  })
})

async function openReadingPage(page: Page) {
  await page.goto(localOrigin, { waitUntil: 'domcontentloaded' })
  const post = process.env.TOC_TEST_PATH || await page.locator('a[href*="/posts/"]').first().getAttribute('href')
  expect(post, 'the local fixture must contain an article').toBeTruthy()
  await page.goto(new URL(post!, localOrigin).href, { waitUntil: 'domcontentloaded' })
  await expect(page.locator('#toc-links-list a').first()).toBeAttached()
}

test('mobile first screen exposes a 52px TOC dock and only the footer navigation', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openReadingPage(page)
  const dock = page.locator('#reading-toc-dock')
  await expect(dock).toBeVisible()
  const box = await dock.boundingBox()
  expect(box!.height).toBeCloseTo(52, 0)
  expect(box!.y + box!.height).toBeCloseTo(812, 0)
  await expect(page.locator('.site-rail nav')).toBeHidden()
  const nav = page.locator('body > footer nav')
  await expect(nav).toBeVisible()
  const rows = await nav.locator('a').evaluateAll(links => links.map(link => Math.round(link.getBoundingClientRect().top)))
  expect(rows).toHaveLength(7)
  expect(new Set(rows.slice(0, 3)).size).toBe(1)
  expect(new Set(rows.slice(3)).size).toBe(1)
  expect(rows[3]).toBeGreaterThan(rows[0])
})

test('native directory opens with keyboard, jumps to a real heading and returns focus on Escape', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await openReadingPage(page)
  const toggle = page.locator('#toc-toggle')
  const disclosure = page.locator('#toc-container')
  await toggle.focus()
  await page.keyboard.press('Enter')
  await expect(disclosure).toHaveAttribute('open', '')
  const links = page.locator('#toc-links-list a')
  const link = links.nth(Math.min(4, await links.count() - 1))
  const target = await link.getAttribute('href')
  await link.click()
  await expect(disclosure).not.toHaveAttribute('open', '')
  const targetId = decodeURIComponent(target!.slice(1))
  await expect.poll(() => page.evaluate(id => document.getElementById(id)!.getBoundingClientRect().top, targetId)).toBeLessThan(200)
  expect(await page.evaluate(id => document.getElementById(id)!.getBoundingClientRect().top, targetId)).toBeGreaterThanOrEqual(0)
  await toggle.click()
  await page.keyboard.press('Escape')
  await expect(disclosure).not.toHaveAttribute('open', '')
  await expect(toggle).toBeFocused()
  await page.evaluate(() => window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' }))
  const footerBox = await page.locator('body > footer').boundingBox()
  const dockBox = await page.locator('#reading-toc-dock').boundingBox()
  expect(footerBox!.y + footerBox!.height).toBeLessThanOrEqual(dockBox!.y)
})

test('no-JS mobile directory still opens and every section remains a normal anchor', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 320, height: 700 } })
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort())
  const page = await context.newPage()
  await openReadingPage(page)
  await expect(page.locator('#search-button')).toBeHidden()
  await expect(page.locator('#search-button')).toHaveCSS('display', 'none')
  await expect(page.locator('.article-find-open')).toHaveCSS('display', 'none')
  await expect(page.locator('#language-switcher')).toBeVisible()
  await page.locator('#toc-toggle').click()
  await expect(page.locator('#toc-links-list a').first()).toBeVisible()
  const href = await page.locator('#toc-links-list a').last().getAttribute('href')
  await page.locator('#toc-links-list a').last().click()
  expect(decodeURIComponent(new URL(page.url()).hash)).toBe(href)
  await context.close()
})

test('wide chapter rail reflows to an in-flow directory at 200% text size', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await openReadingPage(page)
  const content = page.locator('.reading-column')
  const column = await content.boundingBox()
  expect(column!.width).toBeCloseTo(672, 0)
  expect(column!.x).toBeCloseTo(328, 0)
  await expect(page.locator('#toc-container')).toHaveAttribute('open', '')
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  await expect.poll(() => page.locator('.site-rail').evaluate(el => getComputedStyle(el).position)).toBe('static')
  await expect.poll(() => page.locator('#toc-container').evaluate(el => getComputedStyle(el).position)).toBe('static')
  const dimensions = await page.evaluate(() => ({ width: window.innerWidth, scroll: document.documentElement.scrollWidth }))
  expect(dimensions.scroll).toBeLessThanOrEqual(dimensions.width + 1)
})

test('narrow reading paragraphs do not stretch word spaces with justification', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await openReadingPage(page)
  await expect(page.locator('#post-content p').first()).toHaveCSS('text-align', 'start')
})

test('320px at 200% text size moves actions below the full site name', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await openReadingPage(page)
  await page.addStyleTag({ content: 'html { font-size: 200% !important; }' })
  const title = await page.locator('#site-title-link').boundingBox()
  const actions = await page.locator('.shell-actions').boundingBox()
  expect(title!.y + title!.height).toBeLessThanOrEqual(actions!.y)
  expect(title!.x).toBeGreaterThanOrEqual(0)
  expect(title!.x + title!.width).toBeLessThanOrEqual(320)
})

for (const width of [375, 1440]) {
  test(`initializing search controls preserves reading geometry at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 })
    await page.emulateMedia({ reducedMotion: 'reduce' })
    let releaseScripts = () => {}
    const scriptsReady = new Promise<void>((resolve) => {
      releaseScripts = resolve
    })
    await page.route('**/*.js', async (route) => {
      if (!['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname))
        return route.abort()
      await scriptsReady
      await route.continue()
    })
    const post = process.env.TOC_TEST_PATH || '/posts/share-html-geo-webmcp-mcp-retrospective'
    const geometry = () => page.evaluate(() => {
      const box = (selector: string) => {
        const element = document.querySelector<HTMLElement>(selector)!
        const rect = element.getBoundingClientRect()
        return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
      }
      const actions = box('.shell-actions')
      const rail = box('.site-rail')
      const search = box('#search-button')
      return {
        date: box('#post-date'),
        find: box('.article-find-open'),
        actionsToRail: {
          x: actions.x,
          width: actions.width,
          height: actions.height,
          bottomGap: rail.y + rail.height - actions.y - actions.height,
        },
        searchWithinActions: { ...search, x: search.x - actions.x, y: search.y - actions.y },
      }
    })
    let before: Awaited<ReturnType<typeof geometry>>
    try {
      await page.goto(new URL(post, localOrigin).href, { waitUntil: 'commit' })
      await page.waitForFunction(() => {
        const control = document.querySelector('.article-find-open')
        return control && getComputedStyle(control).minHeight === '44px'
      })
      expect(await page.evaluate(() => matchMedia('(scripting: enabled)').matches)).toBe(true)
      await expect(page.locator('#search-button')).toHaveAttribute('hidden', '')
      await expect(page.locator('.article-find-open')).toHaveAttribute('hidden', '')
      await expect(page.locator('#search-button')).toBeHidden()
      await expect(page.locator('.article-find-open')).toBeHidden()
      const focusable = await page.evaluate(() => ['#search-button', '.article-find-open'].some((selector) => {
        const control = document.querySelector<HTMLElement>(selector)!
        control.focus()
        return document.activeElement === control
      }))
      expect(focusable).toBe(false)
      before = await geometry()
    }
    finally {
      releaseScripts()
    }
    await expect(page.locator('#search-button')).toBeVisible()
    await expect(page.locator('.article-find-open')).toBeVisible()
    await page.waitForLoadState('networkidle')
    const after = await geometry()
    expect(before.find.height).toBeGreaterThanOrEqual(44)
    expect(before.searchWithinActions.height).toBeGreaterThanOrEqual(44)
    expect(after.date).toEqual(before.date)
    expect(after.actionsToRail).toEqual(before.actionsToRail)
    expect(after.find).toEqual(before.find)
    expect(after.searchWithinActions).toEqual(before.searchWithinActions)
  })
}
