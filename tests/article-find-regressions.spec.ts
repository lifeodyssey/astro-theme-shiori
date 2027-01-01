import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:4321'
const POST = '/posts/share-html-geo-webmcp-mcp-retrospective'

declare global {
  interface Window {
    articleFindEarly?: { opacity: string[], softNavigation: boolean, count: number }
  }
}

async function settled(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready
  })
  // A closed TOC transition can finish without settling its captured finished promise.
  await page.waitForFunction(() => document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .every(animation => animation.playState === 'finished' || animation.playState === 'idle'))
}

function inVisualViewport(element: Element) {
  const rect = element.getBoundingClientRect()
  const viewport = window.visualViewport
  const top = viewport?.offsetTop ?? 0
  const left = viewport?.offsetLeft ?? 0
  return rect.width > 0 && rect.height > 0
    && rect.bottom > top && rect.top < top + (viewport?.height ?? window.innerHeight)
    && rect.right > left && rect.left < left + (viewport?.width ?? window.innerWidth)
}

test.beforeEach(async ({ page }) => {
  await page.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol)
      ? route.continue()
      : route.abort()
  })
})

for (const locale of ['', '/en', '/ja']) {
  for (const [from, to] of [[375, 768], [768, 375], [375, 375], [768, 768], [1440, 1440]]) {
    test(`restores visible focus and retained results ${locale || 'zh'} ${from}-to-${to}`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width: from, height: 812 })
      await page.goto(`${BASE_URL}${locale}${POST}`, { waitUntil: 'domcontentloaded' })
      const opener = page.locator('.article-find-open')
      const reopen = page.locator('[data-article-find-reopen]')
      const input = page.locator('[data-find-input]')
      const dialog = page.locator('#article-find-dialog')
      const results = page.locator('[data-find-result]')
      await expect(opener).toBeVisible()
      await settled(page)
      await opener.click()
      await input.fill('MCP')
      const count = await results.count()
      expect(count).toBeGreaterThan(2)
      await input.dispatchEvent('compositionstart')
      await input.fill('MCP-no-match-typing')
      await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true, keyCode: 229 })
      await expect(dialog).toHaveAttribute('open', '')
      await expect(results).toHaveCount(count)
      await input.dispatchEvent('compositionend')
      await expect(results).toHaveCount(0)
      await input.fill('MCP')
      const chosen = results.nth(1)
      const chosenId = await chosen.getAttribute('data-find-result')
      await chosen.click()
      await expect(dialog).not.toHaveAttribute('open', '')
      const selectedParagraph = await page.evaluateHandle(() => document.activeElement as HTMLElement)
      const trigger = from === 375 ? reopen : opener
      await expect(trigger).toBeVisible()
      await trigger.click()
      await page.locator('[data-find-results] details summary').first().click()
      await page.setViewportSize({ width: to, height: 812 })
      const beforeEscape = await page.evaluate(() => window.scrollY)
      const closed = page.evaluate(() => new Promise<void>((resolve) => {
        document.querySelector('#article-find-dialog')!.addEventListener('close', () => resolve(), { once: true })
      }))
      await page.keyboard.press('Escape')
      await closed
      await expect(dialog).not.toHaveAttribute('open', '')
      if (from === 375 && to === 768) {
        // The original opener is offscreen; wait for the native close lifecycle
        // to restore the visible reading target before testing keyboard travel.
        expect(await opener.evaluate(inVisualViewport)).toBe(false)
        await expect.poll(() => selectedParagraph.evaluate(element => document.activeElement === element)).toBe(true)
        expect(await selectedParagraph.evaluate(element => element.tagName)).toBe('P')
        expect(await selectedParagraph.evaluate(inVisualViewport)).toBe(true)
        expect(await page.evaluate(() => window.scrollY)).toBe(beforeEscape)
        await testInfo.attach('visible-paragraph-focus', {
          body: JSON.stringify(await selectedParagraph.evaluate(element => ({
            tag: element.tagName,
            text: element.textContent,
            scrollY: window.scrollY,
            rect: element.getBoundingClientRect().toJSON(),
            viewport: { height: window.visualViewport?.height, offsetTop: window.visualViewport?.offsetTop },
          }))),
          contentType: 'application/json',
        })
        await page.keyboard.press('Tab')
        expect(await selectedParagraph.evaluate(element => document.activeElement === element)).toBe(false)
        const nextFocus = page.locator(':focus')
        await expect(nextFocus).toBeVisible()
        await expect(nextFocus).toBeEnabled()
        expect(await nextFocus.evaluate(element => element.matches('a[href],button,input,select,textarea,[tabindex]:not([tabindex="-1"])'))).toBe(true)
        await expect.poll(() => nextFocus.evaluate(inVisualViewport)).toBe(true)
        await page.keyboard.press('/')
        await expect(page.locator('#article-find-dialog')).toHaveJSProperty('open', true)
        await expect(input).toBeFocused()
      }
      else {
        const expectedFocus = from === 375 && to === 375 ? reopen : opener
        await expect(expectedFocus).toBeVisible()
        await expect(expectedFocus).toBeFocused()
        expect(await expectedFocus.evaluate(inVisualViewport)).toBe(true)
        expect(await page.evaluate(() => window.scrollY)).toBe(beforeEscape)
        await expectedFocus.click()
      }
      await expect(input).toHaveValue('MCP')
      await expect(results).toHaveCount(count)
      await expect(page.locator('[data-find-result][aria-current="true"]')).toHaveAttribute('data-find-result', chosenId!)
      await expect(page.locator('[data-find-results] details:not([open])')).toHaveCount(1)
    })
  }
}

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`early soft-navigation search keeps the introduction after entry ${reducedMotion}`, async ({ page }, testInfo) => {
    await page.emulateMedia({ reducedMotion })
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${BASE_URL}${POST}`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator('.article-find-open')).toBeVisible()
    await settled(page)
    await page.locator('.article-find-open').click()
    await page.locator('[data-find-input]').fill('今年 5')
    const expectedText = await page.locator('[data-find-result]').allTextContents()
    expect(expectedText).toHaveLength(1)
    expect(expectedText[0]).toContain('今年 5')

    await page.goto(`${BASE_URL}/`, { waitUntil: 'domcontentloaded' })
    await expect(page.locator(`a[href="${POST}"]`).first()).toBeVisible()
    await settled(page)
    await page.evaluate(() => {
      delete window.articleFindEarly
      document.addEventListener('astro:page-load', () => {
        // Run after all page-load initializers, before the next rendered animation frame.
        queueMicrotask(() => {
          const opener = document.querySelector<HTMLButtonElement>('.article-find-open')
          const input = document.querySelector<HTMLInputElement>('[data-find-input]')
          if (!opener || !input)
            return
          const blocks = Array.from(document.querySelector('[data-article-find-content]')!.children).slice(0, 7)
          opener.click()
          input.value = '今年'
          input.dispatchEvent(new Event('input', { bubbles: true }))
          window.articleFindEarly = {
            opacity: blocks.map(block => getComputedStyle(block).opacity),
            softNavigation: document.documentElement.hasAttribute('data-soft-nav'),
            count: document.querySelectorAll('[data-find-result]').length,
          }
        })
      }, { once: true })
    })
    await page.locator(`a[href="${POST}"]`).first().click()
    await page.waitForURL(`${BASE_URL}${POST}`)
    await page.waitForFunction(() => window.articleFindEarly !== undefined)
    const early = await page.evaluate(() => window.articleFindEarly!)
    await testInfo.attach('initial-index-state', { body: JSON.stringify(early), contentType: 'application/json' })
    if (reducedMotion === 'no-preference') {
      expect(early.softNavigation).toBe(true)
      expect(early.opacity).toContain('0')
    }
    else {
      expect(early.softNavigation).toBe(false)
      expect(early.opacity.every(opacity => opacity === '1')).toBe(true)
    }
    await settled(page)
    await page.locator('[data-find-input]').fill('今年 5')
    await expect(page.locator('[data-find-result]')).toHaveText(expectedText)
    await page.keyboard.press('Escape')
    await page.locator('.article-find-open').click()
    await expect(page.locator('[data-find-result]')).toHaveText(expectedText)
  })
}
