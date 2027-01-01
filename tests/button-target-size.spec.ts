import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'
const CONTROL_SELECTORS = ['#search-button', '#language-switcher', '[data-theme-toggle]:visible'] as const
const BACK_BUTTON_VIEWPORTS = [
  { label: '1024x768', width: 1024, height: 768 },
  { label: '1280x800', width: 1280, height: 800 },
  { label: '1366x768', width: 1366, height: 768 },
  { label: '1408x800', width: 1408, height: 800 },
  { label: '1440x900', width: 1440, height: 900 },
  { label: '1536x900', width: 1536, height: 900 },
] as const

test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url())
    return ['127.0.0.1', 'localhost'].includes(url.hostname) || ['data:', 'blob:'].includes(url.protocol) ? route.continue() : route.abort()
  })
})

interface RectBox {
  x: number
  y: number
  width: number
  height: number
}

function rectsIntersect(a: RectBox, b: RectBox): boolean {
  return (
    a.x < b.x + b.width - 0.5
    && a.x + a.width > b.x + 0.5
    && a.y < b.y + b.height - 0.5
    && a.y + a.height > b.y + 0.5
  )
}

async function resolveTocPostUrl(page: Page): Promise<string> {
  if (process.env.TOC_TEST_PATH) {
    return new URL(process.env.TOC_TEST_PATH, BASE_URL).toString()
  }

  await page.goto(BASE_URL)
  const firstPostHref = await page.locator('a[href*="/posts/"]').first().getAttribute('href')
  if (firstPostHref) {
    return new URL(firstPostHref, BASE_URL).toString()
  }

  return `${BASE_URL}/posts/binary-search`
}

test.describe('Header/rail icon button target size and keyboard accessibility (WCAG 2.2 SC 2.5.8)', () => {
  for (const { label, viewport } of [
    { label: 'narrow mobile (375x812)', viewport: { width: 375, height: 812 } },
    { label: 'mobile (390x844)', viewport: { width: 390, height: 844 } },
    { label: 'desktop (1440x900)', viewport: { width: 1440, height: 900 } },
  ]) {
    test(`icon controls meet >= 24x24px bounding box on ${label}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await page.goto(BASE_URL)

      for (const selector of CONTROL_SELECTORS) {
        const control = page.locator(selector)
        await expect(control).toBeVisible()

        const box = await control.boundingBox()
        expect(box, `${selector} should have a bounding box`).not.toBeNull()
        expect(box!.width, `${selector} width must be >= 24px`).toBeGreaterThanOrEqual(24)
        expect(box!.height, `${selector} height must be >= 24px`).toBeGreaterThanOrEqual(24)

        // Language is a direct text link; the two icon controls use the approved 20px size.
        if (selector !== '#language-switcher') {
          const svgBox = await control.locator('svg').boundingBox()
          expect(svgBox, `${selector} svg should have a bounding box`).not.toBeNull()
          expect(Math.round(svgBox!.width)).toBe(20)
          expect(Math.round(svgBox!.height)).toBe(20)
        }
      }

      if (viewport.width < 1024) {
        const titleBox = await page.locator('#site-title-link').boundingBox()
        const searchBox = await page.locator('#search-button').boundingBox()
        const languageBox = await page.locator('#language-switcher').boundingBox()

        expect(titleBox).not.toBeNull()
        expect(searchBox).not.toBeNull()
        expect(languageBox).not.toBeNull()

        // No horizontal overlap with site title on mobile
        expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(searchBox!.x)
        expect(titleBox!.x + titleBox!.width).toBeLessThanOrEqual(languageBox!.x)
        // Rightmost button leaves room for :focus-visible outline inside the viewport
        expect(searchBox!.x + searchBox!.width + 4).toBeLessThanOrEqual(viewport.width)
      }
    })
  }

  test('theme toggle synchronizes aria-pressed and shows visible keyboard focus', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(BASE_URL)

    const themeBtn = page.locator('#footer-theme-toggle-button')
    await expect(themeBtn).toBeVisible()

    const initialPressed = await themeBtn.getAttribute('aria-pressed')
    expect(['true', 'false']).toContain(initialPressed)

    // The mobile theme action follows footer navigation in the keyboard order.
    await page.locator('body > footer nav a').last().focus()
    await page.keyboard.press('Tab')
    await expect(themeBtn).toBeFocused()

    const focusStyle = await themeBtn.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        matchesFocusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
      }
    })
    expect(focusStyle.matchesFocusVisible).toBe(true)
    expect(focusStyle.outlineStyle).not.toBe('none')
    expect(focusStyle.outlineWidth).toBeGreaterThan(0)

    await page.keyboard.press('Enter')
    const nextPressed = initialPressed === 'true' ? 'false' : 'true'
    await expect(themeBtn).toHaveAttribute('aria-pressed', nextPressed)
  })
})

test.describe('Article back button target size and TOC gutter clearance (WCAG 2.2 SC 2.5.8)', () => {
  for (const vp of BACK_BUTTON_VIEWPORTS) {
    test(`#back-button is >= 24x24px, clears TOC, and is hit-testable at ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const postUrl = await resolveTocPostUrl(page)
      await page.goto(postUrl, { waitUntil: 'networkidle' })

      const backButton = page.locator('#back-button')
      const tocToggle = page.locator('#toc-toggle')
      const tocContainer = page.locator('#toc-container')

      await expect(backButton).toBeVisible()
      await expect(tocToggle).toBeVisible()
      await expect(tocContainer).toBeVisible()

      // Wait for fadeInLeft animation to settle at translateX(0) without clipping
      await expect.poll(async () => backButton.evaluate((el) => {
        const style = getComputedStyle(el)
        return Number.parseFloat(style.opacity) === 1
          && (style.transform === 'none' || style.transform === 'matrix(1, 0, 0, 1, 0, 0)')
      })).toBe(true)

      const backBox = await backButton.boundingBox()
      const svgBox = await backButton.locator('svg').boundingBox()
      const toggleBox = await tocToggle.boundingBox()
      const containerBox = await tocContainer.boundingBox()

      expect(backBox, `#back-button should have a bounding box at ${vp.label}`).not.toBeNull()
      expect(svgBox, `#back-button svg should have a bounding box at ${vp.label}`).not.toBeNull()
      expect(toggleBox, `#toc-toggle should have a bounding box at ${vp.label}`).not.toBeNull()
      expect(containerBox, `#toc-container should have a bounding box at ${vp.label}`).not.toBeNull()

      expect(backBox!.width, `#back-button width must be >= 24px at ${vp.label}`).toBeGreaterThanOrEqual(24)
      expect(backBox!.height, `#back-button height must be >= 24px at ${vp.label}`).toBeGreaterThanOrEqual(24)
      expect(Math.round(svgBox!.width), `#back-button icon width stays 18px at ${vp.label}`).toBe(18)
      expect(Math.round(svgBox!.height), `#back-button icon height stays 18px at ${vp.label}`).toBe(18)

      expect(
        rectsIntersect(backBox!, toggleBox!),
        `#back-button must not intersect #toc-toggle at ${vp.label}`,
      ).toBe(false)
      expect(
        rectsIntersect(backBox!, containerBox!),
        `#back-button must not intersect #toc-container at ${vp.label}`,
      ).toBe(false)

      // Verify left, center, and right edges of #back-button resolve to #back-button
      const hitResults = await backButton.evaluate((el) => {
        const rect = el.getBoundingClientRect()
        const cy = rect.top + rect.height / 2
        const points = [
          { edge: 'left', x: rect.left + 1, y: cy },
          { edge: 'center', x: rect.left + rect.width / 2, y: cy },
          { edge: 'right', x: rect.right - 1, y: cy },
        ]
        return points.map(({ edge, x, y }) => {
          const hit = document.elementFromPoint(x, y)
          return {
            edge,
            hitsBackButton: Boolean(hit && (hit === el || el.contains(hit))),
            hitId: hit?.id ?? hit?.tagName ?? null,
          }
        })
      })

      for (const result of hitResults) {
        expect(
          result.hitsBackButton,
          `elementFromPoint at ${result.edge} edge of #back-button hit ${result.hitId} at ${vp.label}`,
        ).toBe(true)
      }
    })
  }
})
