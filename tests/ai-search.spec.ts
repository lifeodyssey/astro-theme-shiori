import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { expect, test } from '@playwright/test'
import sirv from 'sirv'

const execFile = promisify(execFileCallback)
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const INTEGRATION_URL = new URL('../integration.ts', import.meta.url).href
const MOCK_AI_ENDPOINT = 'https://ai-search.test'

interface RectLike {
  left: number
  right: number
  top: number
  bottom: number
  width: number
  height: number
}

function rectsOverlap(a: RectLike, b: RectLike, tolerance = 0.5): boolean {
  if (a.width <= 0 || a.height <= 0 || b.width <= 0 || b.height <= 0) {
    return false
  }
  return !(
    a.right <= b.left + tolerance
    || b.right <= a.left + tolerance
    || a.bottom <= b.top + tolerance
    || b.bottom <= a.top + tolerance
  )
}

let tempDir = ''
let server: Server | null = null
let baseUrl = ''

test.describe.serial('Cloudflare AI Search + Ask AI v2 integration', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000)

    tempDir = await mkdtemp(join(tmpdir(), 'retypeset-pw-ai-search-'))
    const configPath = join(tempDir, 'retypeset.config.yaml')
    const astroConfigPath = join(tempDir, 'astro.config.mjs')
    const outDir = join(tempDir, 'dist')

    await writeFile(
      configPath,
      [
        'search:',
        '  provider: ai-search',
        '  aiSearch:',
        `    endpoint: ${MOCK_AI_ENDPOINT}/`,
        '    maxResults: 6',
        '    timeoutMs: 800',
        '    fallbackToPagefind: true',
        '    fallbackOnEmpty: true',
        '    mcpInLlmsTxt: true',
        'askAi:',
        '  enabled: true',
        '  timeoutMs: 3000',
        '',
      ].join('\n'),
      'utf8',
    )

    await writeFile(
      astroConfigPath,
      [
        `import retypeset from ${JSON.stringify(INTEGRATION_URL)}`,
        'export default {',
        `  outDir: ${JSON.stringify(outDir)},`,
        `  integrations: [retypeset({ config: ${JSON.stringify(configPath)}, ogCacheDir: false })],`,
        '}',
        '',
      ].join('\n'),
      'utf8',
    )

    await execFile(
      'pnpm',
      ['exec', 'astro', 'build', '--config', relative(REPO_ROOT, astroConfigPath)],
      { cwd: REPO_ROOT, maxBuffer: 20 * 1024 * 1024 },
    )

    const assets = sirv(outDir, { dev: false, etag: false })
    server = createServer((req, res) => {
      assets(req, res, () => {
        res.statusCode = 404
        res.end('Not found')
      })
    })

    await new Promise<void>((resolve) => {
      server!.listen(0, '127.0.0.1', () => resolve())
    })
    const addr = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${addr.port}`
  })

  test.afterAll(async () => {
    if (server) {
      await new Promise<void>(resolve => server!.close(() => resolve()))
      server = null
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  test('(a) AI Search hit with 600ms debounce, noise/XSS hardening, locale priority, and memory cache hit', async ({ page }) => {
    const requests: string[] = []
    await page.route(`${MOCK_AI_ENDPOINT}/search`, async (route) => {
      const body = route.request().postDataJSON() as { messages?: Array<{ content?: string }> }
      requests.push(body.messages?.[0]?.content ?? '')
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          result: {
            search_query: 'agent harness',
            chunks: [
              {
                id: 'noise',
                score: 0.99,
                text: 'Feed noise',
                item: { key: 'https://zhenjia.dev/atom.xml', metadata: { title: 'Atom Feed' } },
              },
              {
                id: 'xss',
                score: 0.99,
                text: 'Evil',
                item: { key: 'javascript:alert(1)', metadata: { title: 'Evil' } },
              },
              {
                id: 'en-1',
                score: 0.96,
                text: 'English chunk with <img src=x onerror=window.__xss=1> and **bold**.',
                item: { key: 'https://zhenjia.dev/en/posts/harness', metadata: { title: 'Agent Harness EN' } },
              },
              {
                id: 'zh-1',
                score: 0.88,
                text: '中文段落内容，介绍多模型路由与确定性测试护栏。',
                item: { key: 'https://zhenjia.dev/posts/harness', metadata: { title: 'Agent 外壳实践' } },
              },
            ],
          },
        }),
      })
    })

    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const input = modal.locator('.ai-search-input')
    await expect(modal).toHaveAttribute('open', '')
    await expect(input).toBeVisible()

    // Debounce check: typing does not fire immediately before 600ms
    await input.fill('Agent Harness')
    await page.waitForTimeout(250)
    expect(requests.length).toBe(0)

    // After 600ms debounce, request fires once and renders hardened results
    const resultsArea = modal.locator('.ai-search-results-area')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'ai-search', { timeout: 3000 })
    expect(requests).toEqual(['Agent Harness'])

    const links = modal.locator('.ai-search-result-link')
    await expect(links).toHaveCount(2)
    await expect(links.nth(0)).toHaveText('Agent 外壳实践')
    await expect(links.nth(1)).toHaveText('Agent Harness EN')

    // Verify XSS payload did not execute and was stripped to safe text
    const xssTriggered = await page.evaluate(() => Boolean((window as unknown as { __xss?: boolean }).__xss))
    expect(xssTriggered).toBe(false)

    // Memory cache hit: clearing and re-submitting normalized query makes 0 extra network requests
    await input.fill('')
    await expect(resultsArea).toBeHidden()
    await input.fill('  agent   harness ')
    await input.press('Enter')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'ai-search')
    await expect(links).toHaveCount(2)
    expect(requests.length).toBe(1)
  })

  test('(b) 429, timeout, and 0-usable-result responses silently fall back to Pagefind without error banner', async ({ page }) => {
    let mode: 'rate-limit' | 'timeout' | 'empty' = 'rate-limit'

    await page.route(`${MOCK_AI_ENDPOINT}/search`, async (route) => {
      if (mode === 'rate-limit') {
        await route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"rate limited"}' })
        return
      }
      if (mode === 'timeout') {
        await new Promise(resolve => setTimeout(resolve, 1600))
        await route.fulfill({ status: 200, contentType: 'application/json', body: '{"success":true,"result":{"chunks":[]}}' }).catch(() => undefined)
        return
      }
      // Empty after noise filtering
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          success: true,
          result: {
            chunks: [
              { id: 'only-noise', score: 0.95, text: 'Sitemap', item: { key: 'https://zhenjia.dev/sitemap-index.xml' } },
            ],
          },
        }),
      })
    })

    await page.goto(`${baseUrl}/en`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const input = modal.locator('.ai-search-input')
    const resultsArea = modal.locator('.ai-search-results-area')
    const modalStatus = modal.locator('#search-modal-status')

    await expect(input).toBeVisible()

    // 1. 429 silent fallback -> real Pagefind results for "About"
    mode = 'rate-limit'
    await input.fill('About')
    await input.press('Enter')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'pagefind', { timeout: 5000 })
    await expect(modal.locator('.ai-search-result-link').first()).toBeVisible()
    await expect(modalStatus).toBeHidden()

    // 2. Timeout silent fallback -> real Pagefind results
    await input.fill('')
    await expect(resultsArea).toBeHidden()
    mode = 'timeout'
    await input.fill('About')
    await input.press('Enter')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'pagefind', { timeout: 5000 })
    await expect(modal.locator('.ai-search-result-link').first()).toBeVisible()
    await expect(modalStatus).toBeHidden()

    // 3. Empty after noise filtering -> silent Pagefind fallback
    await input.fill('')
    await expect(resultsArea).toBeHidden()
    mode = 'empty'
    await input.fill('About')
    await input.press('Enter')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'pagefind', { timeout: 5000 })
    await expect(modal.locator('.ai-search-result-link').first()).toBeVisible()
    await expect(modalStatus).toBeHidden()
  })

  test('(c) AskAi desktop pill, popover with clickable citations, SSE support, and 429 graceful fallback', async ({ page }) => {
    let chatMode: 'json' | 'sse' | 'rate-limit' = 'json'

    await page.route(`${MOCK_AI_ENDPOINT}/chat/completions`, async (route) => {
      if (chatMode === 'rate-limit') {
        await route.fulfill({ status: 429, contentType: 'application/json', body: '{"error":"quota exceeded"}' })
        return
      }
      if (chatMode === 'sse') {
        const sseBody = [
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'Streamed reply ' } }], chunks: [{ score: 0.9, text: 'Body', item: { key: 'https://zhenjia.dev/posts/stream-ref', metadata: { title: 'Stream Source' } } }] })}`,
          '',
          `data: ${JSON.stringify({ choices: [{ delta: { content: 'with cite [1].' } }] })}`,
          '',
          'data: [DONE]',
          '',
        ].join('\n')
        await route.fulfill({ status: 200, contentType: 'text/event-stream', body: sseBody })
        return
      }

      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          choices: [
            {
              message: {
                content: '主要三条：日常读写走轻模型 [1]，并配好确定性测试护栏 [2]。',
              },
            },
          ],
          result: {
            chunks: [
              {
                id: 'c1',
                score: 0.95,
                text: '中文文章内容',
                item: { key: 'https://zhenjia.dev/posts/deepseek-harness', metadata: { title: 'The DeepSeek of DeepSeek Harness' } },
              },
              {
                id: 'c2',
                score: 0.91,
                text: 'English article content',
                item: { key: 'https://zhenjia.dev/en/posts/coding-agent-cost', metadata: { title: 'Coding Agent Cost Optimization' } },
              },
              {
                id: 'c-noise',
                score: 0.99,
                text: 'Filtered feed',
                item: { key: 'https://zhenjia.dev/llms.txt', metadata: { title: 'llms.txt' } },
              },
            ],
          },
        }),
      })
    })

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

    const fab = page.locator('#ask-ai-fab')
    const panel = page.locator('#ask-ai-panel')
    await expect(fab).toBeVisible()
    await expect(fab).toContainText('问博客')
    await expect(panel).toBeHidden()

    await fab.click()
    await expect(panel).toBeVisible()
    await expect(fab).toHaveAttribute('aria-expanded', 'true')

    // Submit question via input
    await page.locator('#ask-ai-input').fill('怎么给 Coding Agent 省钱？')
    await page.locator('#ask-ai-send').click()

    const citeChip1 = panel.locator('.ask-ai-cite-chip[data-cite="1"]')
    const sourceRow1 = panel.locator('.ask-ai-source-row[data-cite-row="1"]')
    const sourceRow2 = panel.locator('.ask-ai-source-row[data-cite-row="2"]')
    await expect(citeChip1).toBeVisible()
    await expect(panel.locator('.ask-ai-source-row')).toHaveCount(2)
    await expect(sourceRow1).toHaveAttribute('href', 'https://zhenjia.dev/posts/deepseek-harness')
    await expect(sourceRow2).toHaveAttribute('href', 'https://zhenjia.dev/en/posts/coding-agent-cost')

    // Clicking citation chip highlights matching source row
    await citeChip1.click()
    await expect(sourceRow1).toHaveClass(/\bis-cited\b/)

    // Reset & test SSE streaming response
    await page.locator('#ask-ai-reset').click()
    await expect(page.locator('#ask-ai-view-empty')).toBeVisible()
    chatMode = 'sse'
    await page.locator('#ask-ai-input').fill('测试流式回答')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-answer')).toContainText('Streamed reply with cite')
    await expect(panel.locator('.ask-ai-source-row[data-cite-row="1"]')).toHaveAttribute('href', 'https://zhenjia.dev/posts/stream-ref')

    // Test 429 rate-limit graceful fallback -> button opens Search modal
    chatMode = 'rate-limit'
    await page.locator('#ask-ai-input').fill('触发限流')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-view-limit')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await page.locator('#ask-ai-open-search').click()
    await expect(panel).toBeHidden()
    await expect(page.locator('#search-modal')).toHaveAttribute('open', '')
    await page.keyboard.press('Escape')

    // Escape closes open popover and restores focus to trigger
    await fab.click()
    await expect(panel).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(fab).toBeFocused()
  })

  test('(d) Mobile 320px/375px/414px 44x44 trigger, bottom sheet, 16px input, and zero horizontal overflow', async ({ page }) => {
    for (const vp of [
      { width: 320, height: 568 },
      { width: 375, height: 812 },
      { width: 414, height: 896 },
    ]) {
      await page.setViewportSize(vp)
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

      const fab = page.locator('#ask-ai-fab')
      await expect(fab).toBeVisible()
      const fabBox = await fab.boundingBox()
      expect(fabBox, `fab must be visible at ${vp.width}px`).not.toBeNull()
      expect(Math.round(fabBox!.width)).toBe(44)
      expect(Math.round(fabBox!.height)).toBe(44)
      expect(fabBox!.x + fabBox!.width).toBeLessThanOrEqual(vp.width)

      await fab.click()
      const panel = page.locator('#ask-ai-panel')
      await expect(panel).toBeVisible()
      await expect(page.locator('#ask-ai-scrim')).toBeVisible()

      const metrics = await page.evaluate(() => {
        const inputEl = document.getElementById('ask-ai-input')!
        const panelRect = document.getElementById('ask-ai-panel')!.getBoundingClientRect()
        return {
          fontSize: Number.parseFloat(getComputedStyle(inputEl).fontSize),
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
          panelLeft: panelRect.left,
          panelRight: panelRect.right,
          panelTop: panelRect.top,
          panelBottom: panelRect.bottom,
          innerHeight: window.innerHeight,
        }
      })

      expect(metrics.fontSize).toBeGreaterThanOrEqual(16)
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
      expect(metrics.panelLeft).toBeGreaterThanOrEqual(0)
      expect(metrics.panelRight).toBeLessThanOrEqual(metrics.innerWidth)
      expect(metrics.panelTop).toBeGreaterThanOrEqual(0)
      expect(metrics.panelBottom).toBeLessThanOrEqual(metrics.innerHeight)

      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
    }
  })

  test('(e) Zero overlap with fixed footer/rail across all viewports in light and dark modes', async ({ page }) => {
    const viewports = [
      { width: 320, height: 568, desktop: false },
      { width: 375, height: 812, desktop: false },
      { width: 414, height: 896, desktop: false },
      { width: 768, height: 1024, desktop: false },
      { width: 1024, height: 768, desktop: true },
      { width: 1024, height: 600, desktop: true },
      { width: 1280, height: 640, desktop: true },
      { width: 1440, height: 900, desktop: true },
    ]

    for (const theme of ['light', 'dark'] as const) {
      for (const vp of viewports) {
        await page.setViewportSize({ width: vp.width, height: vp.height })
        await page.addInitScript((mode) => {
          localStorage.setItem('theme', mode)
        }, theme)
        await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

        // On mobile/tablet, scroll to the very bottom so Footer is at its lowest position
        if (!vp.desktop) {
          await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
        }

        const geometry = await page.evaluate(() => {
          const toRect = (el: Element | null) => {
            if (!el)
              return null
            const r = el.getBoundingClientRect()
            return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height }
          }
          return {
            isDark: document.documentElement.classList.contains('dark'),
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            innerHeight: window.innerHeight,
            fab: toRect(document.getElementById('ask-ai-fab')),
            footer: toRect(document.querySelector('body > footer')),
            rail: toRect(document.querySelector('.site-rail')),
            actions: toRect(document.querySelector('.shell-actions')),
            main: toRect(document.getElementById('main-content')),
          }
        })

        expect(geometry.isDark, `${vp.width}x${vp.height} ${theme}`).toBe(theme === 'dark')
        expect(geometry.scrollWidth, `overflow at ${vp.width}x${vp.height} ${theme}`).toBeLessThanOrEqual(geometry.innerWidth)
        expect(geometry.fab, `fab rect at ${vp.width}x${vp.height}`).not.toBeNull()
        expect(geometry.footer, `footer rect at ${vp.width}x${vp.height}`).not.toBeNull()

        const fab = geometry.fab!
        const footer = geometry.footer!

        // Trigger must stay fully inside viewport
        expect(fab.left).toBeGreaterThanOrEqual(0)
        expect(fab.right).toBeLessThanOrEqual(geometry.innerWidth)
        expect(fab.top).toBeGreaterThanOrEqual(0)
        expect(fab.bottom).toBeLessThanOrEqual(geometry.innerHeight)

        // Zero overlap with Footer on every viewport
        expect(
          rectsOverlap(fab, footer),
          `AskAi fab overlapped Footer at ${vp.width}x${vp.height} (${theme}): fab=${JSON.stringify(fab)} footer=${JSON.stringify(footer)}`,
        ).toBe(false)

        if (vp.desktop) {
          // On desktop, trigger sits strictly below Footer and never touches rail/actions/main
          expect(fab.top, `Desktop fab must sit below Footer at ${vp.width}x${vp.height}`).toBeGreaterThan(footer.bottom)
          if (geometry.rail) {
            expect(rectsOverlap(fab, geometry.rail), `Desktop fab overlapped rail at ${vp.width}x${vp.height}`).toBe(false)
          }
          if (geometry.actions) {
            expect(rectsOverlap(fab, geometry.actions), `Desktop fab overlapped actions at ${vp.width}x${vp.height}`).toBe(false)
          }
          if (geometry.main) {
            expect(rectsOverlap(fab, geometry.main), `Desktop fab overlapped main at ${vp.width}x${vp.height}`).toBe(false)
          }
        }

        // Open panel and verify it stays fully within viewport without horizontal overflow
        await page.locator('#ask-ai-fab').click()
        const panelBox = await page.locator('#ask-ai-panel').boundingBox()
        expect(panelBox, `open panel at ${vp.width}x${vp.height}`).not.toBeNull()
        expect(panelBox!.x).toBeGreaterThanOrEqual(0)
        expect(panelBox!.y).toBeGreaterThanOrEqual(0)
        expect(panelBox!.x + panelBox!.width).toBeLessThanOrEqual(vp.width + 0.5)
        expect(panelBox!.y + panelBox!.height).toBeLessThanOrEqual(vp.height + 0.5)
        await page.keyboard.press('Escape')
      }
    }
  })
})
