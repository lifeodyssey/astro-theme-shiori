import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { Buffer } from 'node:buffer'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'
import sirv from 'sirv'

const execFile = promisify(execFileCallback)
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const INTEGRATION_URL = new URL('../integration.ts', import.meta.url).href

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

function readRequestBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = []
    req.on('data', chunk => chunks.push(Buffer.from(chunk)))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
  })
}

type MockApiHandler = (req: IncomingMessage, res: ServerResponse, body: string) => void | Promise<void>

let tempDir = ''
let siteServer: Server | null = null
let apiServer: Server | null = null
let baseUrl = ''
let mockApiEndpoint = ''
let activeApiHandler: MockApiHandler | null = null
const openMockResponses = new Set<ServerResponse>()

test.describe.serial('Cloudflare AI Search + Ask AI v2 integration', () => {
  test.beforeAll(async () => {
    test.setTimeout(180_000)

    // Real local HTTP server for mocking streaming/stalling Cloudflare endpoints with CORS
    apiServer = createServer(async (req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*')
      res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS')
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type')
      if (req.method === 'OPTIONS') {
        res.statusCode = 204
        res.end()
        return
      }
      openMockResponses.add(res)
      res.on('close', () => openMockResponses.delete(res))
      const body = await readRequestBody(req)
      if (!activeApiHandler) {
        res.statusCode = 500
        res.end('No mock handler configured')
        return
      }
      await activeApiHandler(req, res, body)
    })
    await new Promise<void>(resolve => apiServer!.listen(0, '127.0.0.1', () => resolve()))
    const apiAddr = apiServer.address() as AddressInfo
    mockApiEndpoint = `http://127.0.0.1:${apiAddr.port}`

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
        `    endpoint: ${mockApiEndpoint}/`,
        '    maxResults: 3',
        '    timeoutMs: 600',
        '    fallbackToPagefind: true',
        '    fallbackOnEmpty: true',
        '    mcpInLlmsTxt: true',
        'askAi:',
        '  enabled: true',
        '  timeoutMs: 1100',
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
    siteServer = createServer((req, res) => {
      assets(req, res, () => {
        res.statusCode = 404
        res.end('Not found')
      })
    })

    await new Promise<void>(resolve => siteServer!.listen(0, '127.0.0.1', () => resolve()))
    const siteAddr = siteServer.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${siteAddr.port}`
  })

  test.afterEach(() => {
    activeApiHandler = null
    for (const res of openMockResponses) {
      res.destroy()
    }
    openMockResponses.clear()
  })

  test.afterAll(async () => {
    if (siteServer) {
      await new Promise<void>(resolve => siteServer!.close(() => resolve()))
      siteServer = null
    }
    if (apiServer) {
      await new Promise<void>(resolve => apiServer!.close(() => resolve()))
      apiServer = null
    }
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  test('(a) AI Search hit with 600ms debounce, noise/XSS hardening, same-slug collapse, pure relevance, and memory cache hit', async ({ page }) => {
    const requests: string[] = []
    activeApiHandler = (req, res, body) => {
      if (req.url !== '/search') {
        res.statusCode = 404
        res.end()
        return
      }
      const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> }
      requests.push(parsed.messages?.[0]?.content ?? '')
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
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
              text: 'English chunk for harness.',
              item: { key: 'https://zhenjia.dev/en/posts/harness', metadata: { title: 'Agent Harness EN' } },
            },
            {
              id: 'zh-1',
              score: 0.88,
              text: '中文段落内容，介绍多模型路由与确定性测试护栏。',
              item: { key: 'https://zhenjia.dev/posts/harness', metadata: { title: 'Agent 外壳实践' } },
            },
            {
              id: 'ja-1',
              score: 0.84,
              text: '日本語版ハーネス実践ガイド。',
              item: { key: 'https://zhenjia.dev/ja/posts/harness', metadata: { title: 'Agent ハーネス実践' } },
            },
            {
              id: 'en-only',
              score: 0.91,
              text: 'English-only chunk with <img src=x onerror=window.__xss=1> and **bold**.',
              item: { key: 'https://zhenjia.dev/en/posts/english-only-note', metadata: { title: 'English Only Note' } },
            },
          ],
        },
      }))
    }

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

    // After 600ms debounce, request fires once and renders collapsed + hardened results
    const resultsArea = modal.locator('.ai-search-results-area')
    await expect(resultsArea).toHaveAttribute('data-search-source', 'ai-search', { timeout: 3000 })
    expect(requests).toEqual(['Agent Harness'])

    const rows = modal.locator('.ai-search-result')
    const links = modal.locator('.ai-search-result-link')
    await expect(links).toHaveCount(2)
    await expect(links.nth(0)).toHaveText('Agent 外壳实践')
    await expect(rows.nth(0).locator('.ai-search-result-locale')).toHaveCount(0)
    await expect(links.nth(1)).toHaveText('English Only Note')
    await expect(rows.nth(1).locator('.ai-search-result-locale')).toHaveText('EN')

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

  test('(b) 429, timeout before headers, hung JSON body after 200 headers, and empty-result responses silently fall back to Pagefind', async ({ page }) => {
    let mode: 'rate-limit' | 'timeout-headers' | 'hung-body' | 'empty' = 'rate-limit'

    activeApiHandler = (_req, res) => {
      if (mode === 'rate-limit') {
        res.writeHead(429, { 'Content-Type': 'application/json' })
        res.end('{"error":"rate limited"}')
        return
      }
      if (mode === 'timeout-headers') {
        // Hold response before sending headers until aborted
        return
      }
      if (mode === 'hung-body') {
        // F3 regression: send 200 headers immediately, then stall mid-JSON body
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.write('{"success":true,"result":')
        return
      }
      // Empty after noise filtering
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        success: true,
        result: {
          chunks: [
            { id: 'only-noise', score: 0.95, text: 'Sitemap', item: { key: 'https://zhenjia.dev/sitemap-index.xml' } },
          ],
        },
      }))
    }

    await page.goto(`${baseUrl}/en`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const input = modal.locator('.ai-search-input')
    const resultsArea = modal.locator('.ai-search-results-area')
    const modalStatus = modal.locator('#search-modal-status')
    await expect(input).toBeVisible()

    for (const nextMode of ['rate-limit', 'timeout-headers', 'hung-body', 'empty'] as const) {
      mode = nextMode
      await input.fill('')
      await expect(resultsArea).toBeHidden()
      await input.fill('About')
      await input.press('Enter')
      await expect(resultsArea, `fallback mode=${nextMode}`).toHaveAttribute('data-search-source', 'pagefind', { timeout: 5000 })
      await expect(modal.locator('.ai-search-result-link').first(), `results visible mode=${nextMode}`).toBeVisible()
      await expect(modalStatus).toBeHidden()
    }
  })

  test('(c) F1/F2/F3: standalone SSE chunks bare JSON array split across network writes, exact citation URL mapping, hung SSE timeout, and 429 fallback', async ({ page }) => {
    let chatMode: 'sse-split' | 'json-order' | 'sse-hung' | 'rate-limit' = 'sse-split'
    const capturedBodies: Array<{ stream?: boolean, messages?: Array<{ content?: string }> }> = []

    activeApiHandler = async (req, res, body) => {
      if (req.url !== '/chat/completions') {
        res.statusCode = 404
        res.end()
        return
      }
      capturedBodies.push(JSON.parse(body) as { stream?: boolean, messages?: Array<{ content?: string }> })

      if (chatMode === 'rate-limit') {
        res.writeHead(429, { 'Content-Type': 'application/json' })
        res.end('{"error":"quota exceeded"}')
        return
      }

      if (chatMode === 'sse-hung') {
        // F3 regression: 200 SSE headers arrive immediately, stream stalls before finishing
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        res.write(': keepalive\n\n')
        return
      }

      if (chatMode === 'sse-split') {
        // F1 + F2 regression: Cloudflare standalone `event: chunks` bare JSON array
        // split across multiple network chunks, with EN-first [1], noise [2], ZH [3], dup-of-1 [4], over-limit [5]
        res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' })
        const chunksJson = JSON.stringify([
          {
            id: '1-en',
            score: 0.9,
            text: 'English article first',
            item: { key: 'https://zhenjia.dev/en/posts/first-en', metadata: { title: 'First EN Post' } },
          },
          {
            id: '2-noise',
            score: 0.99,
            text: 'Atom feed noise',
            item: { key: 'https://zhenjia.dev/atom.xml', metadata: { title: 'Atom Feed' } },
          },
          {
            id: '3-zh',
            score: 0.8,
            text: '中文文章在第三位',
            item: { key: 'https://zhenjia.dev/posts/third-zh', metadata: { title: '第三篇中文文章' } },
          },
          {
            id: '4-dup',
            score: 0.95,
            text: 'Duplicate of first EN article',
            item: { key: 'https://zhenjia.dev/en/posts/first-en#section-2', metadata: { title: 'First EN Post' } },
          },
          {
            id: '5-extra',
            score: 0.75,
            text: 'Fourth unique post',
            item: { key: 'https://zhenjia.dev/posts/fourth-zh', metadata: { title: '第四篇中文文章' } },
          },
          {
            id: '6-over-limit',
            score: 0.7,
            text: 'Over maxResults=3 limit',
            item: { key: 'https://zhenjia.dev/posts/over-limit', metadata: { title: 'Over Limit Post' } },
          },
        ])
        const mid = Math.floor(chunksJson.length / 2)
        res.write(`event: chunks\ndata: ${chunksJson.slice(0, mid)}`)
        await new Promise(resolve => setTimeout(resolve, 40))
        res.write(`${chunksJson.slice(mid)}\n\n`)
        await new Promise(resolve => setTimeout(resolve, 30))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '先看英文 [1]，忽略噪声 [2]，' } }] })}\n\n`)
        await new Promise(resolve => setTimeout(resolve, 30))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '再看中文 [3]、重复引用 [4] 和超限 [6]。' } }] })}\n\n`)
        res.write('data: [DONE]\n\n')
        res.end()
        return
      }

      // JSON mode: EN-first [1], ZH-second [2] on zh page
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { content: '英文优先 [1]，中文其次 [2]。' } }],
        result: {
          chunks: [
            {
              id: 'en-1',
              score: 0.9,
              text: 'English article',
              item: { key: 'https://zhenjia.dev/en/posts/coding-agent-cost', metadata: { title: 'Coding Agent Cost' } },
            },
            {
              id: 'zh-2',
              score: 0.85,
              text: '中文文章',
              item: { key: 'https://zhenjia.dev/posts/deepseek-harness', metadata: { title: 'DeepSeek Harness' } },
            },
          ],
        },
      }))
    }

    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

    const fab = page.locator('#ask-ai-fab')
    const panel = page.locator('#ask-ai-panel')
    await expect(fab).toBeVisible()
    await expect(fab).toContainText('问博客')
    await fab.click()
    await expect(panel).toBeVisible()

    // 1. Standalone SSE `event: chunks` bare JSON array + exact citation mapping
    chatMode = 'sse-split'
    await page.locator('#ask-ai-input').fill('测试独立 SSE chunks 和引用映射')
    await page.locator('#ask-ai-send').click()

    const sourceRow1 = panel.locator('.ask-ai-source-row[data-cite-row="1"]')
    const sourceRow3 = panel.locator('.ask-ai-source-row[data-cite-row="3"]')
    const sourceRow5 = panel.locator('.ask-ai-source-row[data-cite-row="5"]')
    await expect(sourceRow1).toHaveAttribute('href', 'https://zhenjia.dev/en/posts/first-en')
    await expect(sourceRow3).toHaveAttribute('href', 'https://zhenjia.dev/posts/third-zh')
    await expect(sourceRow5).toHaveAttribute('href', 'https://zhenjia.dev/posts/fourth-zh')
    await expect(panel.locator('.ask-ai-source-row')).toHaveCount(3)
    expect(capturedBodies[0]?.stream).toBe(true)

    // [1] and duplicate [4] both map to [1]; [3] maps to [3]; noise [2] and over-limit [6] are NOT clickable chips
    await expect(panel.locator('.ask-ai-cite-chip[data-cite="1"]')).toHaveCount(2)
    await expect(panel.locator('.ask-ai-cite-chip[data-cite="3"]')).toHaveCount(1)
    await expect(panel.locator('.ask-ai-cite-chip[data-cite="2"]')).toHaveCount(0)
    await expect(panel.locator('.ask-ai-cite-chip[data-cite="6"]')).toHaveCount(0)

    await panel.locator('.ask-ai-cite-chip[data-cite="3"]').click()
    await expect(sourceRow3).toHaveClass(/\bis-cited\b/)

    // 2. JSON response on zh page preserves EN-first [1] and ZH-second [2]
    await page.locator('#ask-ai-reset').click()
    chatMode = 'json-order'
    await page.locator('#ask-ai-input').fill('测试 JSON 引用顺序')
    await page.locator('#ask-ai-send').click()
    await expect(panel.locator('.ask-ai-source-row[data-cite-row="1"]')).toHaveAttribute('href', 'https://zhenjia.dev/en/posts/coding-agent-cost')
    await expect(panel.locator('.ask-ai-source-row[data-cite-row="2"]')).toHaveAttribute('href', 'https://zhenjia.dev/posts/deepseek-harness')

    // V1: verify open answer popover right edge matches pill right edge pixel-for-pixel on 1440x900 & 1024x768
    for (const vp of [{ width: 1440, height: 900 }, { width: 1024, height: 768 }]) {
      await page.setViewportSize(vp)
      const rightEdgeDelta = await page.evaluate(() => {
        const panelRect = document.getElementById('ask-ai-panel')!.getBoundingClientRect()
        const fabRect = document.getElementById('ask-ai-fab')!.getBoundingClientRect()
        return Math.abs(panelRect.right - fabRect.right)
      })
      expect(rightEdgeDelta, `V1 answer popover right-edge delta at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1)
    }
    await page.setViewportSize({ width: 1440, height: 900 })

    // 3. F3 regression: hung SSE stream after 200 headers times out, unlocks input, and shows error card
    await page.locator('#ask-ai-reset').click()
    chatMode = 'sse-hung'
    await page.locator('#ask-ai-input').fill('测试 SSE 卡住超时')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-view-limit')).toBeVisible({ timeout: 4000 })
    await expect(page.locator('#ask-ai-input')).toBeEnabled()
    await expect(page.locator('#ask-ai-retry')).toBeVisible()

    // 4. 429 graceful fallback -> button opens Search modal
    chatMode = 'rate-limit'
    await page.locator('#ask-ai-input').fill('触发限流')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-view-limit')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await page.locator('#ask-ai-open-search').click()
    await expect(panel).toBeHidden()
    await expect(page.locator('#search-modal')).toHaveAttribute('open', '')
    await page.keyboard.press('Escape')
  })

  test('(d) V2: Mobile 320px/375px/414px 44x44 trigger balanced insets, symmetric bottom sheet margins, 16px input, and zero overflow', async ({ page }) => {
    for (const vp of [
      { width: 320, height: 568 },
      { width: 375, height: 812 },
      { width: 414, height: 896 },
    ]) {
      await page.setViewportSize(vp)
      await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })

      const fab = page.locator('#ask-ai-fab')
      await expect(fab).toBeVisible()
      const fabMetrics = await page.evaluate(() => {
        const r = document.getElementById('ask-ai-fab')!.getBoundingClientRect()
        return {
          width: r.width,
          height: r.height,
          rightInset: window.innerWidth - r.right,
          bottomInset: window.innerHeight - r.bottom,
        }
      })
      expect(Math.round(fabMetrics.width)).toBe(44)
      expect(Math.round(fabMetrics.height)).toBe(44)
      expect(Math.abs(fabMetrics.rightInset - fabMetrics.bottomInset), `balanced FAB insets at ${vp.width}px`).toBeLessThanOrEqual(2)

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
          innerHeight: window.innerHeight,
          leftMargin: panelRect.left,
          rightMargin: window.innerWidth - panelRect.right,
          panelTop: panelRect.top,
          panelBottom: panelRect.bottom,
        }
      })

      expect(metrics.fontSize).toBeGreaterThanOrEqual(16)
      expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth)
      expect(Math.abs(metrics.leftMargin - metrics.rightMargin), `symmetric bottom sheet margins at ${vp.width}px`).toBeLessThanOrEqual(2)
      expect(metrics.panelTop).toBeGreaterThanOrEqual(0)
      expect(metrics.panelBottom).toBeLessThanOrEqual(metrics.innerHeight)

      await page.keyboard.press('Escape')
      await expect(panel).toBeHidden()
    }
  })

  test('(e) V1 + zero overlap across all viewports in light & dark mode, flush desktop right alignment, no nav slicing, and >= 3:1 dark icon contrast', async ({ page }) => {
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
            nav: toRect(document.querySelector('.site-rail nav')),
            navLinks: Array.from(document.querySelectorAll('.site-rail nav a')).map(a => ({
              text: a.textContent?.trim() ?? '',
              rect: toRect(a)!,
            })),
            actions: toRect(document.querySelector('.shell-actions')),
            main: toRect(document.getElementById('main-content')),
          }
        })

        expect(geometry.isDark, `${vp.width}x${vp.height} ${theme}`).toBe(theme === 'dark')
        expect(geometry.scrollWidth, `overflow at ${vp.width}x${vp.height} ${theme}`).toBeLessThanOrEqual(geometry.innerWidth)
        expect(geometry.fab).not.toBeNull()
        expect(geometry.footer).not.toBeNull()

        const fab = geometry.fab!
        const footer = geometry.footer!

        expect(fab.left).toBeGreaterThanOrEqual(0)
        expect(fab.right).toBeLessThanOrEqual(geometry.innerWidth)
        expect(fab.top).toBeGreaterThanOrEqual(0)
        expect(fab.bottom).toBeLessThanOrEqual(geometry.innerHeight)
        expect(rectsOverlap(fab, footer), `AskAi fab overlapped Footer at ${vp.width}x${vp.height} (${theme})`).toBe(false)

        if (vp.desktop) {
          expect(fab.top, `Desktop fab must sit below Footer at ${vp.width}x${vp.height}`).toBeGreaterThan(footer.bottom)
          if (geometry.rail) {
            expect(rectsOverlap(fab, geometry.rail)).toBe(false)
          }
          if (geometry.actions) {
            expect(rectsOverlap(fab, geometry.actions)).toBe(false)
          }
          if (geometry.main) {
            expect(rectsOverlap(fab, geometry.main)).toBe(false)
          }
        }

        // Open panel and check V1/V2 geometry + contrast
        await page.locator('#ask-ai-fab').click()
        const panelMetrics = await page.evaluate(() => {
          const panelEl = document.getElementById('ask-ai-panel')!
          const closeEl = document.getElementById('ask-ai-close')!
          const r = panelEl.getBoundingClientRect()
          return {
            rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height },
            panelBg: getComputedStyle(panelEl).backgroundColor,
            closeColor: getComputedStyle(closeEl).color,
          }
        })

        const p = panelMetrics.rect
        expect(p.left).toBeGreaterThanOrEqual(0)
        expect(p.top).toBeGreaterThanOrEqual(0)
        expect(p.right).toBeLessThanOrEqual(vp.width + 0.5)
        expect(p.bottom).toBeLessThanOrEqual(vp.height + 0.5)

        if (vp.desktop) {
          // V1: panel right edge flush with trigger pill & right rail edge
          expect(Math.abs(p.right - fab.right), `V1 flush right alignment at ${vp.width}x${vp.height}`).toBeLessThanOrEqual(1)

          // V1: panel top edge never slices awkwardly through the middle of any nav link at 1440x900 or 1024x768
          if ((vp.width === 1440 && vp.height === 900) || (vp.width === 1024 && vp.height === 768)) {
            for (const link of geometry.navLinks) {
              const slicesMidline = p.top > link.rect.top + 6 && p.top < link.rect.bottom - 6
              expect(
                slicesMidline,
                `V1 panel top (${p.top}) sliced nav link "${link.text}" (${link.rect.top}-${link.rect.bottom}) at ${vp.width}x${vp.height}`,
              ).toBe(false)
            }
            if (vp.width === 1440 && vp.height === 900) {
              expect(p.height, 'At 1440x900 open panel has generous height so sources fit cleanly').toBeGreaterThanOrEqual(380)
            }
          }
        }

        // Verify dark-mode header icon contrast >= 3:1 (WCAG 2.2 SC 1.4.11)
        if (theme === 'dark' && vp.width === 1440 && vp.height === 900) {
          const contrast = await page.evaluate(() => {
            const toRgb = (cssColor: string) => {
              const canvas = document.createElement('canvas')
              canvas.width = 1
              canvas.height = 1
              const ctx = canvas.getContext('2d')!
              ctx.fillStyle = cssColor
              ctx.fillRect(0, 0, 1, 1)
              const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data
              return [r, g, b]
            }
            const relLum = ([r, g, b]: number[]) => {
              const lin = [r, g, b].map((c) => {
                const s = c / 255
                return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
              })
              return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
            }
            const panelBg = relLum(toRgb(getComputedStyle(document.getElementById('ask-ai-panel')!).backgroundColor))
            const iconFg = relLum(toRgb(getComputedStyle(document.getElementById('ask-ai-close')!).color))
            const [hi, lo] = panelBg > iconFg ? [panelBg, iconFg] : [iconFg, panelBg]
            return (hi + 0.05) / (lo + 0.05)
          })
          expect(contrast, 'dark-mode header icon contrast ratio').toBeGreaterThanOrEqual(3.0)
        }

        await page.keyboard.press('Escape')
      }
    }
  })

  test('(f) PR #101 alignment: 200% text resize (1024x768 @ 200%) and 720x450 reflow cleanly to mobile 44x44 FAB and bottom sheet', async ({ page }) => {
    // 1. 1024x768 with `html { font-size: 32px }` (200% text resize)
    await page.setViewportSize({ width: 1024, height: 768 })
    await page.addInitScript(() => {
      const inject = () => {
        if (document.getElementById('test-ask-ai-resize-200')) {
          return
        }
        const style = document.createElement('style')
        style.id = 'test-ask-ai-resize-200'
        style.textContent = 'html { font-size: 32px !important; }'
        ;(document.head || document.documentElement).appendChild(style)
      }
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', inject, { once: true })
      }
      else {
        inject()
      }
      inject()
    })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))

    const closedMetrics = await page.evaluate(() => {
      const fab = document.getElementById('ask-ai-fab')!.getBoundingClientRect()
      const footer = document.querySelector('body > footer')!.getBoundingClientRect()
      const rail = document.querySelector('.site-rail')!
      const label = document.querySelector('.ask-ai-fab-label')!
      return {
        rootFontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
        railPosition: getComputedStyle(rail).position,
        labelDisplay: getComputedStyle(label).display,
        fab: { left: fab.left, right: fab.right, top: fab.top, bottom: fab.bottom, width: fab.width, height: fab.height },
        footer: { left: footer.left, right: footer.right, top: footer.top, bottom: footer.bottom, width: footer.width, height: footer.height },
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }
    })

    expect(closedMetrics.rootFontSize).toBeCloseTo(32, 0)
    expect(closedMetrics.railPosition).not.toBe('fixed')
    expect(closedMetrics.labelDisplay).toBe('none')
    expect(Math.round(closedMetrics.fab.width)).toBe(44)
    expect(Math.round(closedMetrics.fab.height)).toBe(44)
    expect(closedMetrics.scrollWidth).toBeLessThanOrEqual(closedMetrics.innerWidth + 1)
    expect(rectsOverlap(closedMetrics.fab, closedMetrics.footer), 'FAB must not overlap footer at 1024x768 @ 200%').toBe(false)

    // Open bottom sheet under 200% text resize
    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await expect(page.locator('#ask-ai-scrim')).toBeVisible()

    const openMetrics = await page.evaluate(() => {
      const panel = document.getElementById('ask-ai-panel')!.getBoundingClientRect()
      const input = document.getElementById('ask-ai-input')!
      // Measure against the root container box (`page-shell`) so the reserved
      // classic scrollbar gutter on >=64em viewports is excluded symmetrically.
      const containerWidth = document.documentElement.getBoundingClientRect().width
      return {
        leftMargin: panel.left,
        rightMargin: containerWidth - panel.right,
        top: panel.top,
        bottom: panel.bottom,
        innerHeight: window.innerHeight,
        innerWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth,
        inputFontSize: Number.parseFloat(getComputedStyle(input).fontSize),
      }
    })

    expect(openMetrics.inputFontSize).toBeGreaterThanOrEqual(16)
    expect(Math.abs(openMetrics.leftMargin - openMetrics.rightMargin), 'symmetric bottom sheet at 1024x768 @ 200%').toBeLessThanOrEqual(2)
    expect(openMetrics.top).toBeGreaterThanOrEqual(0)
    expect(openMetrics.bottom).toBeLessThanOrEqual(openMetrics.innerHeight)
    expect(openMetrics.scrollWidth).toBeLessThanOrEqual(openMetrics.innerWidth + 1)

    await page.keyboard.press('Escape')
    await expect(page.locator('#ask-ai-panel')).toBeHidden()

    // 2. 720x450 viewport (1440x900 @ 200% browser zoom) without root font override
    const freshPage = await page.context().newPage()
    try {
      await freshPage.setViewportSize({ width: 720, height: 450 })
      await freshPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
      const fabBox = await freshPage.locator('#ask-ai-fab').boundingBox()
      expect(fabBox).not.toBeNull()
      expect(Math.round(fabBox!.width)).toBe(44)
      expect(Math.round(fabBox!.height)).toBe(44)

      await freshPage.locator('#ask-ai-fab').click()
      await expect(freshPage.locator('#ask-ai-panel')).toBeVisible()
      await expect(freshPage.locator('#ask-ai-scrim')).toBeVisible()
      const zoomMetrics = await freshPage.evaluate(() => {
        const panel = document.getElementById('ask-ai-panel')!.getBoundingClientRect()
        return {
          leftMargin: panel.left,
          rightMargin: window.innerWidth - panel.right,
          top: panel.top,
          bottom: panel.bottom,
          innerHeight: window.innerHeight,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }
      })
      expect(Math.abs(zoomMetrics.leftMargin - zoomMetrics.rightMargin)).toBeLessThanOrEqual(2)
      expect(zoomMetrics.top).toBeGreaterThanOrEqual(0)
      expect(zoomMetrics.bottom).toBeLessThanOrEqual(zoomMetrics.innerHeight)
      expect(zoomMetrics.scrollWidth).toBeLessThanOrEqual(zoomMetrics.innerWidth + 1)
    }
    finally {
      await freshPage.close()
    }
  })

  test('(g) R3-F1 boundary: 1268x768 (20px root) and 2036x900 (32px root) preserve page-shell clientWidth and mobile sheet mode across open/close', async ({ page }) => {
    const boundaryCases = [
      { label: '1268x768 @ 20px', width: 1268, height: 768, rootFontPx: 20, thresholdPx: 64 * 20 - 20 },
      { label: '2036x900 @ 32px', width: 2036, height: 900, rootFontPx: 32, thresholdPx: 64 * 32 - 20 },
    ] as const

    for (const tc of boundaryCases) {
      const testPage = await page.context().newPage()
      try {
        await testPage.setViewportSize({ width: tc.width, height: tc.height })
        await testPage.addInitScript((fontPx) => {
          const inject = () => {
            if (document.getElementById('test-r3-f1-boundary')) {
              return
            }
            const style = document.createElement('style')
            style.id = 'test-r3-f1-boundary'
            style.textContent = `html { font-size: ${fontPx}px !important; }`
            ;(document.head || document.documentElement).appendChild(style)
          }
          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', inject, { once: true })
          }
          else {
            inject()
          }
          inject()
        }, tc.rootFontPx)

        await testPage.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
        // Ensure page is vertically scrollable so wheel lock & unlock are genuinely observable
        await testPage.evaluate(() => {
          document.body.style.minHeight = '2600px'
          window.scrollTo(0, 0)
        })

        const before = await testPage.evaluate(() => {
          const fab = document.getElementById('ask-ai-fab')!.getBoundingClientRect()
          const label = document.querySelector('.ask-ai-fab-label')!
          return {
            clientWidth: document.documentElement.clientWidth,
            containerWidth: document.documentElement.getBoundingClientRect().width,
            fabWidth: Math.round(fab.width),
            fabHeight: Math.round(fab.height),
            labelDisplay: getComputedStyle(label).display,
            scrollY: window.scrollY,
          }
        })

        expect(before.containerWidth, `${tc.label}: container sits just below calc(64rem - 20px)`).toBeLessThan(tc.thresholdPx)
        expect(before.fabWidth, `${tc.label}: mobile 44px FAB before open`).toBe(44)
        expect(before.fabHeight, `${tc.label}: mobile 44px FAB before open`).toBe(44)
        expect(before.labelDisplay, `${tc.label}: FAB label hidden before open`).toBe('none')
        expect(before.scrollY).toBe(0)

        // Open mobile sheet
        await testPage.locator('#ask-ai-fab').click()
        await expect(testPage.locator('#ask-ai-panel')).toBeVisible()

        const afterOpen = await testPage.evaluate(() => {
          const scrim = document.getElementById('ask-ai-scrim')!
          const panel = document.getElementById('ask-ai-panel')!.getBoundingClientRect()
          return {
            clientWidth: document.documentElement.clientWidth,
            containerWidth: document.documentElement.getBoundingClientRect().width,
            scrimDisplay: getComputedStyle(scrim).display,
            panelWidth: panel.width,
          }
        })

        // R3-F1 core invariant: opening sheet MUST NOT change html.clientWidth / page-shell width or flip to desktop popover
        expect(afterOpen.clientWidth, `${tc.label}: html.clientWidth unchanged on open`).toBe(before.clientWidth)
        expect(afterOpen.containerWidth, `${tc.label}: page-shell width unchanged on open`).toBe(before.containerWidth)
        expect(afterOpen.scrimDisplay, `${tc.label}: scrim remains visible (mobile sheet mode)`).toBe('block')
        expect(afterOpen.panelWidth, `${tc.label}: full-width mobile bottom sheet, not 316px desktop popover`).toBeGreaterThan(afterOpen.containerWidth - 32)

        // Wheel scroll outside the bottom sheet must keep window.scrollY === 0
        await testPage.mouse.move(100, 100)
        await testPage.mouse.wheel(0, 400)
        await testPage.waitForTimeout(100)
        const scrollWhileOpen = await testPage.evaluate(() => window.scrollY)
        expect(scrollWhileOpen, `${tc.label}: background scroll locked while sheet open`).toBe(0)

        // Close mobile sheet via Escape -> clientWidth stays unchanged and wheel scrolling unlocks
        await testPage.keyboard.press('Escape')
        await expect(testPage.locator('#ask-ai-panel')).toBeHidden()

        const afterClose = await testPage.evaluate(() => ({
          clientWidth: document.documentElement.clientWidth,
          containerWidth: document.documentElement.getBoundingClientRect().width,
        }))
        expect(afterClose.clientWidth, `${tc.label}: html.clientWidth unchanged on close`).toBe(before.clientWidth)
        expect(afterClose.containerWidth, `${tc.label}: page-shell width unchanged on close`).toBe(before.containerWidth)

        await testPage.mouse.move(100, 100)
        await testPage.mouse.wheel(0, 400)
        await testPage.waitForTimeout(150)
        const scrollAfterClose = await testPage.evaluate(() => window.scrollY)
        expect(scrollAfterClose, `${tc.label}: background scroll unlocked after close`).toBeGreaterThan(0)
      }
      finally {
        await testPage.close()
      }
    }
  })

  test('(h) R4-F1 & R4-F2: mobile sheet keyboard guard blocks PageUp/PageDown in input and buttons while preserving typing and native Space button activation', async ({ page }) => {
    let chatCalls = 0
    activeApiHandler = async (req, res) => {
      if (req.url === '/chat/completions') {
        chatCalls++
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Answer from mock [1].' } }],
          chunks: [
            {
              score: 0.95,
              text: 'Mock snippet.',
              item: { key: 'https://example.com/en/about/', metadata: { title: 'About' } },
            },
          ],
        }))
        return
      }
      res.statusCode = 404
      res.end()
    }

    await page.setViewportSize({ width: 720, height: 700 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    await page.evaluate(() => {
      document.body.style.minHeight = '2600px'
      window.scrollTo(0, 0)
    })

    // Open mobile sheet and wait for requestAnimationFrame autofocus to settle on input
    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await expect(page.locator('#ask-ai-scrim')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeFocused()

    // 1. Real typing with Space inside .ask-ai-input succeeds without scrolling background
    await page.keyboard.type('hello world')
    await expect(page.locator('#ask-ai-input')).toHaveValue('hello world')
    expect(await page.evaluate(() => window.scrollY), 'typing in input keeps scrollY === 0').toBe(0)

    // 2. R4-F1: Real PageDown / PageUp while focused in single-line .ask-ai-input does NOT scroll background
    await page.keyboard.press('PageDown')
    await page.waitForTimeout(80)
    expect(await page.evaluate(() => window.scrollY), 'PageDown in input keeps scrollY === 0').toBe(0)
    await page.keyboard.press('PageUp')
    await page.waitForTimeout(80)
    expect(await page.evaluate(() => window.scrollY), 'PageUp in input keeps scrollY === 0').toBe(0)

    // 3. R4-F2: Focus send button and press real Space -> triggers 1 /chat/completions call, scrollY === 0
    await page.locator('#ask-ai-send').focus()
    await expect(page.locator('#ask-ai-send')).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.locator('#ask-ai-answer')).toContainText('Answer from mock')
    expect(chatCalls, 'Space on send button sends exactly 1 /chat/completions request').toBe(1)
    expect(await page.evaluate(() => window.scrollY), 'Space on send button keeps scrollY === 0').toBe(0)

    // 4. R4-F2: Focus close button and press real Space -> closes sheet, scrollY === 0
    await page.locator('#ask-ai-close').focus()
    await expect(page.locator('#ask-ai-close')).toBeFocused()
    await page.keyboard.press('Space')
    await expect(page.locator('#ask-ai-panel')).toBeHidden()
    await expect(page.locator('#ask-ai-root')).toHaveAttribute('data-open', 'false')
    await expect(page.locator('#ask-ai-fab')).toHaveAttribute('aria-expanded', 'false')
    expect(await page.evaluate(() => window.scrollY), 'Space on close button keeps scrollY === 0').toBe(0)

    // 5. Re-open, focus close button and press real PageDown -> background scroll remains locked
    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeFocused()
    await page.locator('#ask-ai-close').focus()
    await expect(page.locator('#ask-ai-close')).toBeFocused()
    await page.keyboard.press('PageDown')
    await page.waitForTimeout(80)
    expect(await page.evaluate(() => window.scrollY), 'PageDown on close button keeps scrollY === 0').toBe(0)

    // Close, scroll down to 300px, re-open, and verify PageUp in input does not scroll up either
    await page.keyboard.press('Space')
    await expect(page.locator('#ask-ai-panel')).toBeHidden()
    await page.evaluate(() => window.scrollTo(0, 300))
    const scrolledStart = await page.evaluate(() => window.scrollY)
    expect(scrolledStart).toBeGreaterThanOrEqual(250)

    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeFocused()
    await page.keyboard.press('PageUp')
    await page.waitForTimeout(80)
    expect(await page.evaluate(() => window.scrollY), 'PageUp in input from non-zero scrollY keeps background fixed').toBe(scrolledStart)

    // R5-F1: From non-zero scrollY (300), Home/End & Shift+Home/Shift+End move caret/selection without scrolling background
    await page.keyboard.press('Escape')
    await expect(page.locator('#ask-ai-panel')).toBeHidden()
    await page.evaluate(() => window.scrollTo(0, 300))
    expect(await page.evaluate(() => window.scrollY)).toBe(300)

    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeFocused()

    await page.locator('#ask-ai-input').fill('')
    await page.keyboard.type('hello world')
    await expect(page.locator('#ask-ai-input')).toHaveValue('hello world')

    const setInputCaret = async (offset: number) => {
      await page.evaluate((pos) => {
        const el = document.getElementById('ask-ai-input') as HTMLInputElement
        el.focus()
        el.setSelectionRange(pos, pos)
      }, offset)
    }
    const readInputState = async () => page.evaluate(() => {
      const el = document.getElementById('ask-ai-input') as HTMLInputElement
      return {
        scrollY: window.scrollY,
        selectionStart: el.selectionStart,
        selectionEnd: el.selectionEnd,
      }
    })

    // 1. Plain Home from offset 5 -> caret at 0, scrollY === 300
    await setInputCaret(5)
    await page.keyboard.press('Home')
    await page.waitForTimeout(60)
    expect(await readInputState(), 'Home in input moves caret to 0 and keeps scrollY === 300').toEqual({
      scrollY: 300,
      selectionStart: 0,
      selectionEnd: 0,
    })

    // 2. Plain End -> caret at 11, scrollY === 300
    await page.keyboard.press('End')
    await page.waitForTimeout(60)
    expect(await readInputState(), 'End in input moves caret to 11 and keeps scrollY === 300').toEqual({
      scrollY: 300,
      selectionStart: 11,
      selectionEnd: 11,
    })

    // 3a. Shift+Home from offset 5 -> selection [0, 5], scrollY === 300
    await setInputCaret(5)
    await page.keyboard.press('Shift+Home')
    await page.waitForTimeout(60)
    expect(await readInputState(), 'Shift+Home in input selects [0, 5] and keeps scrollY === 300').toEqual({
      scrollY: 300,
      selectionStart: 0,
      selectionEnd: 5,
    })

    // 3b. Shift+End from offset 5 -> selection [5, 11], scrollY === 300
    await setInputCaret(5)
    await page.keyboard.press('Shift+End')
    await page.waitForTimeout(60)
    expect(await readInputState(), 'Shift+End in input selects [5, 11] and keeps scrollY === 300').toEqual({
      scrollY: 300,
      selectionStart: 5,
      selectionEnd: 11,
    })

    // 4. R5-N1: Focus close button and press Shift+Space -> closes sheet and keeps scrollY === 300
    await page.locator('#ask-ai-close').focus()
    await expect(page.locator('#ask-ai-close')).toBeFocused()
    await page.keyboard.press('Shift+Space')
    await expect(page.locator('#ask-ai-panel')).toBeHidden()
    await expect(page.locator('#ask-ai-root')).toHaveAttribute('data-open', 'false')
    expect(await page.evaluate(() => window.scrollY), 'Shift+Space on close button closes sheet and keeps scrollY === 300').toBe(300)
  })

  test('(i) Codex PR review regressions: input edits invalidate stale search requests, and closing an unfinished Ask AI request resets loading state', async ({ page }) => {
    let searchCalls = 0
    activeApiHandler = async (req, res, body) => {
      if (req.url === '/search') {
        searchCalls++
        const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> }
        const query = parsed.messages?.[0]?.content ?? ''
        if (query === 'About') {
          // Hang first request until client aborts on subsequent input edit
          return
        }
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify({
          success: true,
          result: {
            chunks: [
              {
                score: 0.99,
                text: 'Fresh result for updated query.',
                item: {
                  key: 'https://example.com/posts/updated-query/',
                  metadata: { title: 'Updated Query Hit' },
                },
              },
            ],
          },
        }))
        return
      }
      if (req.url === '/chat/completions') {
        // Leave response pending so closing mid-flight aborts before any answer arrives
        return
      }
      res.statusCode = 404
      res.end()
    }

    await page.setViewportSize({ width: 1280, height: 800 })
    await page.goto(`${baseUrl}/en/`, { waitUntil: 'networkidle' })

    // 1. SearchModal: start slow AI query "About" (which exists in Pagefind!), then edit input while pending
    await page.locator('#search-button').click()
    const modal = page.locator('#search-modal')
    const searchInput = modal.locator('.ai-search-input')
    const resultsArea = modal.locator('.ai-search-results-area')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeVisible()
    await searchInput.fill('About')
    await searchInput.press('Enter')
    await expect.poll(() => searchCalls).toBe(1)

    // Edit input to a new non-empty query before first request resolves -> must NOT render stale Pagefind "About" fallback
    await searchInput.fill('updated')
    await page.waitForTimeout(250)
    await expect(resultsArea).not.toContainText('About')

    // After debounce completes for "updated", fresh AI result renders cleanly
    await expect(resultsArea).toContainText('Updated Query Hit', { timeout: 3000 })

    // 1b. SearchModal: start pending search, close dialog mid-flight, reopen -> must NOT stay stuck loading
    await searchInput.fill('About')
    await searchInput.press('Enter')
    await expect(resultsArea).toBeVisible()
    await page.locator('#close-search-modal').click()
    await expect(modal).not.toHaveAttribute('open', '')

    await page.locator('#search-button').click()
    await expect(modal).toHaveAttribute('open', '')
    await expect(resultsArea).toBeHidden()
    await page.locator('#close-search-modal').click()
    await expect(modal).not.toHaveAttribute('open', '')

    // 2. Ask AI: submit pending question, close before answer arrives, reopen -> must not stay stuck loading
    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()
    await page.locator('#ask-ai-input').fill('Pending question before close')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-loading')).toBeVisible()

    // Close mid-flight and reopen
    await page.locator('#ask-ai-close').click()
    await expect(page.locator('#ask-ai-panel')).toBeHidden()
    await page.locator('#ask-ai-fab').click()
    await expect(page.locator('#ask-ai-panel')).toBeVisible()

    await expect(page.locator('#ask-ai-loading')).toBeHidden()
    await expect(page.locator('#ask-ai-view-empty')).toBeVisible()
    await expect(page.locator('#ask-ai-view-answer')).toBeHidden()
    await expect(page.locator('#ask-ai-input')).toBeEnabled()
  })

  test('(j) Multilingual search modal cards collapse 3 translations to 1, show cross-language badges only when lang !== currentLang, and never overflow at 320/375/1440px in light & dark mode', async ({ page }) => {
    activeApiHandler = (req, res, body) => {
      if (req.url !== '/search') {
        res.statusCode = 404
        res.end()
        return
      }
      const parsed = JSON.parse(body) as { messages?: Array<{ content?: string }> }
      const q = parsed.messages?.[0]?.content ?? ''
      res.writeHead(200, { 'Content-Type': 'application/json' })

      if (q === 'coding agent cost') {
        res.end(JSON.stringify({
          success: true,
          result: {
            chunks: [
              {
                id: 'en-only-top',
                score: 0.95,
                text: 'Monolingual English article about KV cache economics and long-context pricing.',
                item: { key: 'https://zhenjia.dev/en/posts/kv-cache-economics', metadata: { title: 'KV Cache Economics Deep Dive' } },
              },
              {
                id: 'en-trans',
                score: 0.88,
                text: 'English translation of coding agent cost control.',
                item: { key: 'https://zhenjia.dev/en/posts/coding-agent-cost', metadata: { title: 'Coding Agent Cost Control' } },
              },
              {
                id: 'zh-trans',
                score: 0.82,
                text: '中文版 Coding Agent 成本控制实践与缓存策略。',
                item: { key: 'https://zhenjia.dev/posts/coding-agent-cost', metadata: { title: 'Coding Agent 成本控制实践' } },
              },
              {
                id: 'ja-trans',
                score: 0.79,
                text: '日本語版コーディングエージェントコスト最適化。',
                item: { key: 'https://zhenjia.dev/ja/posts/coding-agent-cost', metadata: { title: 'コーディングエージェント最適化' } },
              },
            ],
          },
        }))
        return
      }

      if (q === 'プロンプト') {
        res.end(JSON.stringify({
          success: true,
          result: {
            chunks: [
              {
                id: 'zh-p',
                score: 0.92,
                text: '中文提示词缓存实践。',
                item: { key: 'https://zhenjia.dev/posts/prompt-cache', metadata: { title: '提示词缓存实践' } },
              },
              {
                id: 'ja-p',
                score: 0.89,
                text: 'プロンプトキャッシュの実践ガイド。',
                item: { key: 'https://zhenjia.dev/ja/posts/prompt-cache', metadata: { title: 'プロンプトキャッシュ実践' } },
              },
            ],
          },
        }))
        return
      }

      // Chinese query on /en page
      res.end(JSON.stringify({
        success: true,
        result: {
          chunks: [
            {
              id: 'en-c',
              score: 0.90,
              text: 'English prompt cache guide.',
              item: { key: 'https://zhenjia.dev/en/posts/prompt-cache', metadata: { title: 'Prompt Cache Guide' } },
            },
            {
              id: 'zh-c',
              score: 0.86,
              text: '中文提示词缓存详解。',
              item: { key: 'https://zhenjia.dev/posts/prompt-cache', metadata: { title: '提示词缓存详解' } },
            },
          ],
        },
      }))
    }

    // 1. On / (zh): 3 translations collapse to 1 card (NO badge), and higher-relevance monolingual EN ranks first with EN badge
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const input = modal.locator('.ai-search-input')
    const rows = modal.locator('.ai-search-result')

    await input.fill('coding agent cost')
    await input.press('Enter')
    await expect(rows).toHaveCount(2, { timeout: 3000 })

    // Card 0: high-relevance monolingual EN (0.95) outranks collapsed ZH (0.88) -> EN badge shown
    await expect(rows.nth(0).locator('.ai-search-result-link')).toHaveText('KV Cache Economics Deep Dive')
    await expect(rows.nth(0).locator('.ai-search-result-locale')).toHaveText('EN')

    // Card 1: 3-language collapsed article picks ZH on zh page -> NO badge
    await expect(rows.nth(1).locator('.ai-search-result-link')).toHaveText('Coding Agent 成本控制实践')
    await expect(rows.nth(1).locator('.ai-search-result-locale')).toHaveCount(0)

    // 2. Japanese kana query on / (zh) -> picks JA variant with JA badge
    await input.fill('プロンプト')
    await input.press('Enter')
    await expect(rows).toHaveCount(1, { timeout: 3000 })
    await expect(rows.nth(0).locator('.ai-search-result-link')).toHaveText('プロンプトキャッシュ実践')
    await expect(rows.nth(0).locator('.ai-search-result-locale')).toHaveText('JA')

    // 3. Zero horizontal overflow at 320px, 375px, 1440px in light & dark mode with rendered cards + badge
    for (const theme of ['light', 'dark'] as const) {
      for (const vp of [
        { width: 320, height: 568 },
        { width: 375, height: 812 },
        { width: 1440, height: 900 },
      ]) {
        await page.setViewportSize(vp)
        await page.evaluate((mode) => {
          document.documentElement.classList.toggle('dark', mode === 'dark')
        }, theme)

        await input.fill('coding agent cost')
        await input.press('Enter')
        await expect(rows).toHaveCount(2, { timeout: 3000 })

        const overflow = await page.evaluate(() => {
          const dialog = document.getElementById('search-modal')!
          const list = dialog.querySelector('.ai-search-results')!
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            dialogScrollWidth: dialog.scrollWidth,
            dialogClientWidth: dialog.clientWidth,
            listScrollWidth: list.scrollWidth,
            listClientWidth: list.clientWidth,
          }
        })

        expect(overflow.docScrollWidth, `doc overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.innerWidth)
        expect(overflow.dialogScrollWidth, `dialog overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.dialogClientWidth + 1)
        expect(overflow.listScrollWidth, `results list overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.listClientWidth + 1)
      }
    }

    // 4. Chinese query on /en -> picks ZH variant with 中 badge
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${baseUrl}/en`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()
    await modal.locator('.ai-search-input').fill('提示词缓存')
    await modal.locator('.ai-search-input').press('Enter')
    await expect(rows).toHaveCount(1, { timeout: 3000 })
    await expect(rows.nth(0).locator('.ai-search-result-link')).toHaveText('提示词缓存详解')
    await expect(rows.nth(0).locator('.ai-search-result-locale')).toHaveText('中')
  })

  test('(k) AskAi dialog accessibility: aria-modal, Tab/Shift+Tab focus trap, mobile inert sync/restore, submission & fallback focus preservation, and keyboard-scrollable answer body', async ({ page }) => {
    let responseMode: 'hold' | 'long-answer' | 'rate-limit' = 'long-answer'
    const heldResolvers: Array<() => void> = []
    const releaseHeldResponse = () => {
      for (const resolve of heldResolvers.splice(0)) {
        resolve()
      }
    }

    const longAnswer = Array.from(
      { length: 18 },
      (_, idx) => `Paragraph ${idx + 1}: This is a detailed blog answer explaining architecture, focus management, keyboard scrolling, and accessibility behavior [1].`,
    ).join('\n\n')

    activeApiHandler = async (req, res) => {
      if (req.url !== '/chat/completions') {
        res.statusCode = 404
        res.end()
        return
      }
      if (responseMode === 'hold') {
        await new Promise<void>((resolve) => {
          heldResolvers.push(resolve)
        })
        if (res.writableEnded || res.destroyed) {
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({
          choices: [{ message: { content: 'Held response resolved [1].' } }],
          chunks: [
            {
              score: 0.95,
              text: 'Held snippet.',
              item: { key: 'https://zhenjia.dev/en/posts/held', metadata: { title: 'Held Post' } },
            },
          ],
        }))
        return
      }
      if (responseMode === 'rate-limit') {
        res.writeHead(429, { 'Content-Type': 'application/json' })
        res.end('{"error":"rate limited"}')
        return
      }
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { content: longAnswer } }],
        chunks: [
          {
            score: 0.98,
            text: 'Long answer source.',
            item: { key: 'https://zhenjia.dev/en/posts/long-answer', metadata: { title: 'Long Answer Source' } },
          },
        ],
      }))
    }

    // 1. Mobile 390x844: aria-modal, region semantics, background inert, pre-existing inert preservation, Tab/Shift+Tab trap, resize sync
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto(`${baseUrl}/en`, { waitUntil: 'networkidle' })

    const panel = page.locator('#ask-ai-panel')
    const bodyEl = panel.locator('.ask-ai-body')
    const fab = page.locator('#ask-ai-fab')

    await expect(panel).toHaveAttribute('role', 'dialog')
    await expect(panel).toHaveAttribute('aria-modal', 'true')
    await expect(bodyEl).toHaveAttribute('tabindex', '0')
    await expect(bodyEl).toHaveAttribute('role', 'region')
    await expect(bodyEl).toHaveAttribute('aria-label', 'Ask Blog content')

    // Inject an unrelated pre-inert sibling to verify close/resize never un-inerts it
    await page.evaluate(() => {
      const sentinel = document.createElement('div')
      sentinel.id = 'pre-inert-sentinel'
      sentinel.inert = true
      document.body.appendChild(sentinel)
    })

    await fab.click()
    await expect(panel).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeFocused()

    // Background siblings of #ask-ai-root are inert on mobile; #ask-ai-root itself is not
    const mobileInertWhileOpen = await page.evaluate(() => {
      const root = document.getElementById('ask-ai-root')!
      const mainWrapper = document.getElementById('main-content')!.parentElement!
      const sentinel = document.getElementById('pre-inert-sentinel')!
      return {
        rootInert: root.inert,
        mainWrapperInert: mainWrapper.inert,
        sentinelInert: sentinel.inert,
      }
    })
    expect(mobileInertWhileOpen).toEqual({
      rootInert: false,
      mainWrapperInert: true,
      sentinelInert: true,
    })

    // Shift+Tab from first focusable element (#ask-ai-close) wraps to last (#ask-ai-send) without escaping to background
    await page.locator('#ask-ai-close').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(page.locator('#ask-ai-send')).toBeFocused()

    // Tab from last focusable element (#ask-ai-send) wraps back to first (#ask-ai-close)
    await page.keyboard.press('Tab')
    await expect(page.locator('#ask-ai-close')).toBeFocused()

    // Tabbing forward through the entire dialog always stays inside #ask-ai-panel and visits .ask-ai-body
    let visitedBody = false
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab')
      const focusState = await page.evaluate(() => {
        const panelEl = document.getElementById('ask-ai-panel')!
        const active = document.activeElement
        return {
          insidePanel: Boolean(active && panelEl.contains(active)),
          isBody: Boolean(active?.classList.contains('ask-ai-body')),
        }
      })
      expect(focusState.insidePanel, `mobile Tab step ${i} stays inside #ask-ai-panel`).toBe(true)
      if (focusState.isBody) {
        visitedBody = true
      }
    }
    expect(visitedBody, '.ask-ai-body receives Tab focus').toBe(true)

    // Resize across 64em desktop threshold while open -> clears background inert while keeping pre-inert sentinel inert
    await page.setViewportSize({ width: 1440, height: 900 })
    await expect.poll(async () => page.evaluate(() => document.getElementById('main-content')!.parentElement!.inert)).toBe(false)
    expect(await page.evaluate(() => document.getElementById('pre-inert-sentinel')!.inert)).toBe(true)

    // Desktop 1440x900: Tab and Shift+Tab still wrap inside #ask-ai-panel
    await page.locator('#ask-ai-close').focus()
    await page.keyboard.press('Shift+Tab')
    await expect(page.locator('#ask-ai-send')).toBeFocused()
    await page.keyboard.press('Tab')
    await expect(page.locator('#ask-ai-close')).toBeFocused()

    // Resize back to mobile 390x844 -> re-applies background inert, and Escape restores original inert states + returns focus to FAB
    await page.setViewportSize({ width: 390, height: 844 })
    await expect.poll(async () => page.evaluate(() => document.getElementById('main-content')!.parentElement!.inert)).toBe(true)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await expect(fab).toBeFocused()
    const inertAfterClose = await page.evaluate(() => ({
      mainWrapperInert: document.getElementById('main-content')!.parentElement!.inert,
      sentinelInert: document.getElementById('pre-inert-sentinel')!.inert,
    }))
    expect(inertAfterClose).toEqual({
      mainWrapperInert: false,
      sentinelInert: true,
    })

    // 2. Focus preservation during submission via #ask-ai-input (Enter), #ask-ai-send, and starter button
    await fab.click()
    await expect(panel).toBeVisible()

    // 2a. Submit via #ask-ai-input (Enter) while response is pending (composer disabled)
    responseMode = 'hold'
    await page.locator('#ask-ai-input').fill('Question via Enter')
    await page.locator('#ask-ai-input').press('Enter')
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await expect(bodyEl).toBeFocused()
    releaseHeldResponse()
    await expect(page.locator('#ask-ai-answer')).toContainText('Held response resolved')

    // 2b. Submit via #ask-ai-send click while response is pending
    await page.locator('#ask-ai-input').fill('Question via Send button')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await expect(bodyEl).toBeFocused()
    releaseHeldResponse()
    await expect(page.locator('#ask-ai-answer')).toContainText('Held response resolved')

    // 2c. Submit via starter button (hides #ask-ai-view-empty and disables composer)
    await page.locator('#ask-ai-reset').click()
    await expect(page.locator('#ask-ai-view-empty')).toBeVisible()
    const firstStarter = page.locator('.ask-ai-starter-btn').first()
    await firstStarter.focus()
    await firstStarter.click()
    await expect(page.locator('#ask-ai-view-empty')).toBeHidden()
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await expect(bodyEl).toBeFocused()
    releaseHeldResponse()
    await expect(page.locator('#ask-ai-answer')).toContainText('Held response resolved')

    // 3. Keyboard-scrollable overflowing answer body + axe-core scrollable-region-focusable
    responseMode = 'long-answer'
    await page.locator('#ask-ai-input').fill('Long overflowing answer')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-answer')).toContainText('Paragraph 18')

    const scrollDims = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.ask-ai-body')!
      el.scrollTop = 0
      return { scrollHeight: el.scrollHeight, clientHeight: el.clientHeight }
    })
    expect(scrollDims.scrollHeight, 'answer body should overflow vertically').toBeGreaterThan(scrollDims.clientHeight)

    await bodyEl.focus()
    await expect(bodyEl).toBeFocused()
    await page.keyboard.press('ArrowDown')
    await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.ask-ai-body')!.scrollTop)).toBeGreaterThan(0)
    const afterArrowDown = await page.evaluate(() => document.querySelector<HTMLElement>('.ask-ai-body')!.scrollTop)
    await page.keyboard.press('PageDown')
    await expect.poll(async () => page.evaluate(() => document.querySelector<HTMLElement>('.ask-ai-body')!.scrollTop)).toBeGreaterThan(afterArrowDown)

    const axeResults = await new AxeBuilder({ page })
      .include('#ask-ai-panel')
      .withRules(['scrollable-region-focusable'])
      .analyze()
    expect(axeResults.violations).toEqual([])

    // 4. Rate-limit (429) fallback preserves focus inside #ask-ai-panel, reopening while rate-limited focuses enabled control,
    //    and #ask-ai-open-search synchronously clears inert before opening #search-modal
    responseMode = 'rate-limit'
    await page.locator('#ask-ai-input').fill('Trigger 429 rate limit')
    await page.locator('#ask-ai-send').click()
    await expect(page.locator('#ask-ai-view-limit')).toBeVisible()
    await expect(page.locator('#ask-ai-input')).toBeDisabled()
    await expect(page.locator('#ask-ai-open-search')).toBeFocused()

    // Close and reopen while rate-limited -> focus moves into #ask-ai-panel on an enabled control (not dropped to body)
    await page.keyboard.press('Escape')
    await expect(panel).toBeHidden()
    await fab.click()
    await expect(panel).toBeVisible()
    await expect(page.locator('#ask-ai-open-search')).toBeFocused()

    // Clicking #ask-ai-open-search clears inert synchronously before opening #search-modal
    await page.locator('#ask-ai-open-search').click()
    await expect(panel).toBeHidden()
    await expect(page.locator('#search-modal')).toHaveAttribute('open', '')
    const searchModalInert = await page.evaluate(() => document.getElementById('search-modal')!.inert)
    expect(searchModalInert).toBe(false)
    await page.keyboard.press('Escape')
  })
})
