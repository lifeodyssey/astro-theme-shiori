import type { Page } from '@playwright/test'
import { expect, test } from '@playwright/test'

const BASE_URL = 'http://localhost:4321'

const CODE_COPY_FIXTURE_HTML = `
  <section id="code-copy-header-fixture">
    <p>Sample prose before the TypeScript code block.</p>
    <div class="code-block-wrapper" data-test-block="ts">
      <div class="code-block-header">
        <span class="code-block-lang">ts</span>
        <button class="code-copy-button" type="button" aria-label="Copy code">
          <svg class="icon-copy" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6.9.8v18h14.5V.8zm12.8 16h-11v-14h11z"></path>
            <path d="M4.3 21.2V5.6l-1.7.5v17.1h14.3l.6-2z"></path>
          </svg>
          <svg class="icon-check" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="m23.1 6.4-1.3-1.3L9.4 16.6l-6.3-5.4-1.2 1.2L9.4 20z"></path>
          </svg>
        </button>
      </div>
      <pre class="astro-code astro-code-themes github-light-high-contrast github-dark-high-contrast" style="background-color:#ffffff;--shiki-dark-bg:#0a0c10;color:#0e1116;--shiki-dark:#f0f3f6;overflow-x:auto" tabindex="0" data-language="ts"><code><span class="line"><span>// src/pages/llms.txt.ts - a prerendered endpoint modeled on robots.txt with a long first line</span></span>
<span class="line"><span>export const greeting = 'hello world'</span></span></code></pre>
    </div>
    <div class="code-block-wrapper" data-test-block="plain">
      <div class="code-block-header">
        <button class="code-copy-button" type="button" aria-label="Copy code">
          <svg class="icon-copy" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M6.9.8v18h14.5V.8zm12.8 16h-11v-14h11z"></path>
            <path d="M4.3 21.2V5.6l-1.7.5v17.1h14.3l.6-2z"></path>
          </svg>
          <svg class="icon-check" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="m23.1 6.4-1.3-1.3L9.4 16.6l-6.3-5.4-1.2 1.2L9.4 20z"></path>
          </svg>
        </button>
      </div>
      <pre class="astro-code astro-code-themes github-light-high-contrast github-dark-high-contrast" style="background-color:#ffffff;--shiki-dark-bg:#0a0c10;color:#0e1116;--shiki-dark:#f0f3f6;overflow-x:auto" tabindex="0" data-language="plaintext"><code><span class="line"><span>plain text output line 1 that extends across the full width of the code container</span></span></code></pre>
    </div>
  </section>
`

interface Box {
  x: number
  y: number
  width: number
  height: number
}

function boxesOverlap(a: Box, b: Box): boolean {
  return a.x < b.x + b.width
    && a.x + a.width > b.x
    && a.y < b.y + b.height
    && a.y + a.height > b.y
}

async function mountCodeCopyFixture(page: Page) {
  await page.route('**/en/about', async (route) => {
    const response = await route.fetch()
    const html = await response.text()
    const injected = html.replace(
      /<div\s+class=(?:"heti"|heti)(?:\s[^>]*)?>/,
      match => `${match}${CODE_COPY_FIXTURE_HTML}`,
    )
    await route.fulfill({ response, body: injected })
  })
  await page.goto(`${BASE_URL}/en/about`, { waitUntil: 'networkidle' })
}

test.describe('Code copy button integrated header bar (WCAG 2.2 SC 1.4.13 & SC 2.5.8)', () => {
  for (const { label, viewport } of [
    { label: 'mobile (375x812)', viewport: { width: 375, height: 812 } },
    { label: 'desktop (1280x800)', viewport: { width: 1280, height: 800 } },
  ]) {
    test(`renders visible 32x32px button in header with zero code overlap on ${label}`, async ({ page }) => {
      await page.setViewportSize(viewport)
      await mountCodeCopyFixture(page)

      const wrappers = page.locator('#code-copy-header-fixture .code-block-wrapper')
      await expect(wrappers).toHaveCount(2)

      for (const blockKey of ['ts', 'plain']) {
        const wrapper = page.locator(`[data-test-block="${blockKey}"]`)
        const header = wrapper.locator('.code-block-header')
        const button = wrapper.locator('.code-copy-button')
        const pre = wrapper.locator('pre')
        const lines = wrapper.locator('pre code span.line')

        // Visible at rest without hover or focus
        await expect(button).toBeVisible()
        const restOpacity = await button.evaluate(el => getComputedStyle(el).opacity)
        expect(Number.parseFloat(restOpacity)).toBe(1)

        // 32x32px target size (WCAG 2.2 SC 2.5.8)
        const buttonBox = await button.boundingBox()
        const headerBox = await header.boundingBox()
        const preBox = await pre.boundingBox()
        expect(buttonBox).not.toBeNull()
        expect(headerBox).not.toBeNull()
        expect(preBox).not.toBeNull()
        expect(Math.round(buttonBox!.width)).toBe(32)
        expect(Math.round(buttonBox!.height)).toBe(32)

        // Button stays inside header above <pre>
        expect(buttonBox!.y + buttonBox!.height).toBeLessThanOrEqual(preBox!.y + 1)

        // Right-aligned inside header even when language label is omitted
        const rightGap = (headerBox!.x + headerBox!.width) - (buttonBox!.x + buttonBox!.width)
        expect(rightGap).toBeLessThanOrEqual(24)
        expect(rightGap).toBeGreaterThanOrEqual(8)

        if (blockKey === 'ts') {
          const lang = wrapper.locator('.code-block-lang')
          await expect(lang).toHaveText('ts')
          const langBox = await lang.boundingBox()
          expect(langBox).not.toBeNull()
          expect(langBox!.x + langBox!.width).toBeLessThanOrEqual(buttonBox!.x)
        }
        else {
          await expect(wrapper.locator('.code-block-lang')).toHaveCount(0)
        }

        // Zero bounding-box overlap with every code line
        const lineCount = await lines.count()
        expect(lineCount).toBeGreaterThan(0)
        for (let i = 0; i < lineCount; i++) {
          const lineBox = await lines.nth(i).boundingBox()
          expect(lineBox).not.toBeNull()
          expect(
            boxesOverlap(buttonBox!, lineBox!),
            `${blockKey} line ${i + 1} must not overlap .code-copy-button`,
          ).toBe(false)
        }
      }
    })
  }

  test('copies matching code block text and announces clipboard feedback', async ({ page }) => {
    await page.addInitScript(() => {
      const writes: string[] = []
      ;(window as any).__copiedWrites = writes
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            writes.push(text)
          },
        },
      })
    })

    await page.setViewportSize({ width: 1280, height: 800 })
    await mountCodeCopyFixture(page)

    const tsButton = page.locator('[data-test-block="ts"] .code-copy-button')
    const status = page.locator('#code-copy-status')

    await tsButton.click()

    await expect(tsButton).toHaveClass(/\bcopied\b/)
    await expect(tsButton).toHaveAttribute('aria-label', 'Code copied to clipboard')
    await expect(status).toHaveText('Code copied to clipboard')

    const writes = await page.evaluate(() => (window as any).__copiedWrites as string[])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toContain('src/pages/llms.txt.ts')
    expect(writes[0]).toContain('export const greeting = \'hello world\'')

    await expect(tsButton).not.toHaveClass(/\bcopied\b/, { timeout: 3000 })
    await expect(tsButton).toHaveAttribute('aria-label', 'Copy code')
  })
})
