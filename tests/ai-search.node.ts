import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { execFile as execFileCallback } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import vm from 'node:vm'
import { parse } from 'node-html-parser'
import { parse as parseYaml } from 'yaml'
import { ThemeConfigSchema } from '../src/config-schema.ts'
import {
  buildExcerpt,
  createSearchResultCache,
  detectUrlLocale,
  extractAskAiJsonResponse,
  isFilteredGaCrawlerUserAgent,
  isNoiseSearchUrl,
  normalizeAiSearchEndpoint,
  normalizeAiSearchResults,
  normalizeDedupeUrl,
  normalizeSearchQuery,
  parseAskAiSseEventData,
  splitTextWithCitations,
  stripMarkdownAndHtml,
  validateSafeHttpUrl,
} from '../src/utils/ai-search.ts'
import { formatLlmsMcpResourceLine } from '../src/utils/llms-helpers.ts'

const execFile = promisify(execFileCallback)
const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url))
const INTEGRATION_URL = new URL('../integration.ts', import.meta.url).href

async function buildThemeWithConfig(t: TestContext, configYaml: string) {
  const tempDir = await mkdtemp(join(tmpdir(), 'retypeset-ai-search-'))
  t.after(() => rm(tempDir, { recursive: true, force: true }))

  const configPath = join(tempDir, 'retypeset.config.yaml')
  const astroConfigPath = join(tempDir, 'astro.config.mjs')
  const outDir = join(tempDir, 'dist')

  await writeFile(configPath, configYaml, 'utf8')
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
    { cwd: REPO_ROOT, maxBuffer: 15 * 1024 * 1024 },
  )

  return { outDir }
}

test('config schema defaults and normalizes search.aiSearch, askAi, and seo.filterGaCrawler', async () => {
  const defaultsYaml = await readFile(new URL('../default-config.yaml', import.meta.url), 'utf8')
  const defaults = parseYaml(defaultsYaml) as Record<string, unknown>
  const parsed = ThemeConfigSchema.parse(defaults)

  assert.equal(parsed.search.provider, 'pagefind')
  assert.equal(parsed.search.aiSearch.endpoint, '')
  assert.equal(parsed.search.aiSearch.maxResults, 8)
  assert.equal(parsed.search.aiSearch.timeoutMs, 5000)
  assert.equal(parsed.search.aiSearch.fallbackToPagefind, true)
  assert.equal(parsed.search.aiSearch.fallbackOnEmpty, true)
  assert.equal(parsed.search.aiSearch.mcpInLlmsTxt, false)
  assert.equal(parsed.askAi.enabled, false)
  assert.equal(parsed.askAi.endpoint, '')
  assert.equal(parsed.askAi.timeoutMs, 15000)
  assert.equal(parsed.seo.filterGaCrawler, false)

  // Strips trailing slashes from endpoint URLs
  const custom = ThemeConfigSchema.parse({
    ...defaults,
    search: {
      provider: 'ai-search',
      aiSearch: {
        endpoint: ' https://search.zhenjia.dev/// ',
        maxResults: 6,
        timeoutMs: 4000,
        fallbackToPagefind: true,
        fallbackOnEmpty: true,
        mcpInLlmsTxt: true,
      },
    },
    askAi: {
      enabled: true,
      endpoint: 'https://ask.zhenjia.dev/',
      timeoutMs: 12000,
    },
    seo: {
      filterGaCrawler: true,
    },
  })
  assert.equal(custom.search.provider, 'ai-search')
  assert.equal(custom.search.aiSearch.endpoint, 'https://search.zhenjia.dev')
  assert.equal(custom.search.aiSearch.maxResults, 6)
  assert.equal(custom.search.aiSearch.mcpInLlmsTxt, true)
  assert.equal(custom.askAi.enabled, true)
  assert.equal(custom.askAi.endpoint, 'https://ask.zhenjia.dev')
  assert.equal(custom.seo.filterGaCrawler, true)

  // Rejects non-http(s) endpoint protocols and invalid providers
  assert.equal(
    ThemeConfigSchema.safeParse({
      ...defaults,
      search: { provider: 'ai-search', aiSearch: { endpoint: 'javascript:alert(1)' } },
    }).success,
    false,
  )
  assert.equal(
    ThemeConfigSchema.safeParse({
      ...defaults,
      askAi: { enabled: true, endpoint: 'ftp://example.com' },
    }).success,
    false,
  )
  assert.equal(
    ThemeConfigSchema.safeParse({
      ...defaults,
      search: { provider: 'invalid-provider' },
    }).success,
    false,
  )
})

test('URL safety validation and noise URL filtering block feeds, indexes, and unsafe schemes', () => {
  assert.equal(normalizeAiSearchEndpoint('https://search.zhenjia.dev/'), 'https://search.zhenjia.dev')
  assert.equal(normalizeAiSearchEndpoint('javascript:alert(1)'), '')
  assert.equal(normalizeAiSearchEndpoint('not-a-url'), '')

  assert.equal(validateSafeHttpUrl('https://zhenjia.dev/posts/hello'), 'https://zhenjia.dev/posts/hello')
  assert.equal(validateSafeHttpUrl('http://localhost:4321/posts/hello'), 'http://localhost:4321/posts/hello')
  assert.equal(validateSafeHttpUrl('javascript:alert(1)'), null)
  assert.equal(validateSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null)
  assert.equal(validateSafeHttpUrl('/relative/path'), null)
  assert.equal(validateSafeHttpUrl(123), null)

  const noiseUrls = [
    'https://zhenjia.dev/atom.xml',
    'https://zhenjia.dev/en/atom.xml',
    'https://zhenjia.dev/rss.xml',
    'https://zhenjia.dev/ja/rss.xml',
    'https://zhenjia.dev/sitemap.xml',
    'https://zhenjia.dev/sitemap-index.xml',
    'https://zhenjia.dev/sitemap-0.xml',
    'https://zhenjia.dev/llms.txt',
    'https://zhenjia.dev/en/llms.txt',
    'https://zhenjia.dev/llms-full.txt',
    'https://zhenjia.dev/ja/llms-full.txt',
    'https://zhenjia.dev/robots.txt',
  ]
  for (const url of noiseUrls) {
    assert.equal(isNoiseSearchUrl(url), true, `Expected noise URL to be filtered: ${url}`)
  }

  const validArticleUrls = [
    'https://zhenjia.dev/posts/how-llms-work',
    'https://zhenjia.dev/en/posts/robots-txt-guide',
    'https://zhenjia.dev/ja/notes/rss-reader',
    'https://zhenjia.dev/about',
  ]
  for (const url of validArticleUrls) {
    assert.equal(isNoiseSearchUrl(url), false, `Expected article URL to be kept: ${url}`)
  }
})

test('normalizeAiSearchResults deduplicates URLs keeping highest score, prioritizes current locale, and strips HTML/Markdown', () => {
  const payload = {
    success: true,
    result: {
      search_query: 'coding agent',
      chunks: [
        {
          id: 'noise-1',
          score: 0.99,
          text: 'Atom feed dump',
          item: { key: 'https://zhenjia.dev/atom.xml', metadata: { title: 'Atom Feed' } },
        },
        {
          id: 'unsafe-1',
          score: 0.99,
          text: 'XSS payload',
          item: { key: 'javascript:alert(1)', metadata: { title: 'Bad' } },
        },
        {
          id: 'en-top',
          score: 0.97,
          text: '## Cost Guide\nUse **light models** <script>alert(1)</script> and [tests](https://example.com).',
          item: {
            key: 'https://zhenjia.dev/en/posts/agent-cost',
            metadata: { title: '<b>Agent Cost</b>' },
          },
        },
        {
          id: 'zh-lower-dup',
          score: 0.72,
          text: 'Older chunk text',
          item: {
            key: 'https://zhenjia.dev/posts/agent-cost/',
            metadata: { title: 'Agent 成本优化' },
          },
        },
        {
          id: 'zh-higher-dup',
          score: 0.89,
          text: '---\ntitle: raw\n---\n# 标题\n通过 `缓存` 和确定性测试降低开销[^1]。',
          item: {
            key: 'https://zhenjia.dev/posts/agent-cost#section-2',
            metadata: { title: 'Agent 成本优化' },
          },
        },
        {
          id: 'ja-mid',
          score: 0.85,
          text: '日本語の記事本文サンプル。',
          item: {
            key: 'https://zhenjia.dev/ja/posts/agent-cost',
            metadata: { title: 'エージェント最適化' },
          },
        },
      ],
    },
  }

  const zhResults = normalizeAiSearchResults(payload, {
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    maxResults: 8,
  })

  assert.equal(zhResults.length, 3)
  assert.equal(zhResults[0].locale, 'zh', 'current locale zh must be prioritized first')
  assert.equal(zhResults[0].score, 0.89, 'deduplication must keep the highest-scored chunk')
  assert.ok(!zhResults[0].excerpt.includes('title: raw'), 'frontmatter must be stripped')
  assert.ok(!zhResults[0].excerpt.includes('[^1]'), 'footnote marker must be stripped')
  assert.ok(zhResults[0].excerpt.includes('缓存'), 'inline code text must be preserved cleanly')

  assert.equal(zhResults[1].locale, 'en')
  assert.equal(zhResults[1].title, 'Agent Cost', 'HTML tags in title must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('<script>'), 'script tags must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('alert(1)'), 'script content must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('**'), 'markdown bold syntax must be stripped')

  // Switching currentLang to `en` puts English first
  const enResults = normalizeAiSearchResults(payload, {
    currentLang: 'en',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })
  assert.equal(enResults[0].locale, 'en')

  // Bare `{ chunks: [...] }` payload is also supported defensively
  const bare = normalizeAiSearchResults(
    { chunks: [{ score: 0.5, text: 'Bare chunk content here.', item: { key: 'https://zhenjia.dev/posts/bare' } }] },
    { currentLang: 'zh' },
  )
  assert.equal(bare.length, 1)
  assert.equal(bare[0].url, 'https://zhenjia.dev/posts/bare')

  // Explicit `success: false` returns empty
  assert.deepEqual(
    normalizeAiSearchResults({ success: false, result: { chunks: [{ item: { key: 'https://zhenjia.dev/posts/x' } }] } }, { currentLang: 'zh' }),
    [],
  )
})

test('helpers handle URL deduplication, locale detection, markdown stripping, citations, SSE, and LRU cache', () => {
  assert.equal(normalizeDedupeUrl('https://zhenjia.dev/posts/foo/'), 'https://zhenjia.dev/posts/foo')
  assert.equal(normalizeDedupeUrl('https://zhenjia.dev/posts/foo.html#top'), 'https://zhenjia.dev/posts/foo')
  assert.equal(detectUrlLocale('https://zhenjia.dev/en/posts/foo', 'zh', ['en', 'ja']), 'en')
  assert.equal(detectUrlLocale('https://zhenjia.dev/blog/ja/posts/foo', 'zh', ['en', 'ja'], '/blog'), 'ja')
  assert.equal(detectUrlLocale('https://zhenjia.dev/posts/foo', 'zh', ['en', 'ja']), 'zh')

  assert.equal(normalizeSearchQuery('  DeepSeek   Harness  '), 'deepseek harness')
  assert.equal(stripMarkdownAndHtml('<!-- note --><p>Hello &amp; **world**</p>'), 'Hello & world')
  assert.equal(buildExcerpt('short', 'A longer fallback description from metadata.'), 'A longer fallback description from metadata.')

  // Ask AI JSON response & citation splitting
  const askJson = extractAskAiJsonResponse(
    {
      choices: [{ message: { content: 'First point [1] and second [2] and out-of-range [9].' } }],
      chunks: [
        { score: 0.9, text: 'Source one', item: { key: 'https://zhenjia.dev/posts/one', metadata: { title: 'Post One' } } },
        { score: 0.8, text: 'Source two', item: { key: 'https://zhenjia.dev/en/posts/two', metadata: { title: 'Post Two' } } },
        { score: 0.99, text: 'Noise', item: { key: 'https://zhenjia.dev/rss.xml', metadata: { title: 'RSS' } } },
      ],
    },
    { currentLang: 'zh' },
  )
  assert.equal(askJson.sources.length, 2)
  assert.deepEqual(splitTextWithCitations(askJson.answer, askJson.sources.length), [
    { type: 'text', text: 'First point ' },
    { type: 'cite', index: 1 },
    { type: 'text', text: ' and second ' },
    { type: 'cite', index: 2 },
    { type: 'text', text: ' and out-of-range [9].' },
  ])

  // SSE parsing
  assert.deepEqual(parseAskAiSseEventData('{"choices":[{"delta":{"content":"Hello "}}]}'), {
    deltaText: 'Hello ',
    done: false,
  })
  assert.deepEqual(parseAskAiSseEventData('[DONE]'), { deltaText: '', done: true })

  // LRU cache eviction
  const cache = createSearchResultCache<string>(2)
  cache.set('a', '1')
  cache.set('b', '2')
  assert.equal(cache.get('a'), '1')
  cache.set('c', '3')
  assert.equal(cache.get('b'), undefined)
  assert.equal(cache.get('a'), '1')
  assert.equal(cache.get('c'), '3')

  // Crawler UA matcher
  assert.equal(isFilteredGaCrawlerUserAgent('Mozilla/5.0 (compatible; Cloudflare-AI-Search-External/1.0)'), true)
  assert.equal(isFilteredGaCrawlerUserAgent('Mozilla/5.0 HeadlessChrome/131.0.0.0'), true)
  assert.equal(isFilteredGaCrawlerUserAgent('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36'), false)
  assert.equal(isFilteredGaCrawlerUserAgent(''), false)

  // MCP line formatter
  assert.equal(formatLlmsMcpResourceLine('https://search.zhenjia.dev/', false), null)
  assert.equal(formatLlmsMcpResourceLine('', true), null)
  assert.equal(
    formatLlmsMcpResourceLine('https://search.zhenjia.dev/', true),
    '- [MCP Server](https://search.zhenjia.dev/mcp): Model Context Protocol endpoint for AI search across this site',
  )
})

test('default build omits AskAi DOM/CSS/JS and omits MCP from llms.txt', async () => {
  const indexHtml = await readFile(new URL('../dist/index.html', import.meta.url), 'utf8')
  const doc = parse(indexHtml)

  assert.equal(doc.querySelector('#ask-ai-root'), null, 'disabled askAi must emit zero #ask-ai-root DOM')
  assert.equal(doc.querySelector('#ask-ai-fab'), null, 'disabled askAi must emit zero trigger button')
  assert.equal(doc.querySelector('#ask-ai-panel'), null, 'disabled askAi must emit zero dialog panel')

  const astroFiles = await readdir(new URL('../dist/_astro', import.meta.url))
  assert.equal(
    astroFiles.some(file => /ask[-_]?ai/i.test(file)),
    false,
    `disabled askAi must emit zero ask-ai assets, found: ${astroFiles.filter(f => /ask[-_]?ai/i.test(f)).join(', ')}`,
  )

  for (const file of astroFiles.filter(f => /^Layout\.[^/]+\.css$/.test(f))) {
    const css = await readFile(new URL(`../dist/_astro/${file}`, import.meta.url), 'utf8')
    assert.equal(css.includes('.ask-ai-'), false, `${file} must not include .ask-ai-* rules when disabled`)
  }

  for (const llmsFile of ['dist/llms.txt', 'dist/en/llms.txt', 'dist/ja/llms.txt']) {
    const content = await readFile(new URL(`../${llmsFile}`, import.meta.url), 'utf8')
    assert.equal(content.includes('/mcp'), false, `${llmsFile} must omit MCP endpoint when mcpInLlmsTxt is false`)
  }
})

test('build with mcpInLlmsTxt, askAi.enabled, and filterGaCrawler preserves CSP and filters crawler GA4', async (t) => {
  // Baseline build with GA4 enabled and filterGaCrawler: false to verify identical inline script count
  const baseline = await buildThemeWithConfig(
    t,
    [
      'seo:',
      '  googleAnalyticsID: G-FILTER1234',
      '  filterGaCrawler: false',
      '',
    ].join('\n'),
  )
  const baselineHtml = await readFile(join(baseline.outDir, 'index.html'), 'utf8')
  const baselineDoc = parse(baselineHtml)
  const baselineInlineScriptCount = baselineDoc.querySelectorAll('script:not([src])').length

  // Full feature build
  const enabled = await buildThemeWithConfig(
    t,
    [
      'search:',
      '  provider: ai-search',
      '  aiSearch:',
      '    endpoint: https://search.zhenjia.dev/',
      '    mcpInLlmsTxt: true',
      'askAi:',
      '  enabled: true',
      'seo:',
      '  googleAnalyticsID: G-FILTER1234',
      '  filterGaCrawler: true',
      '',
    ].join('\n'),
  )

  const html = await readFile(join(enabled.outDir, 'index.html'), 'utf8')
  const doc = parse(html)

  // Strict CSP check: zero new inline <script> tags, zero on*= event handler attributes
  const enabledInlineScriptCount = doc.querySelectorAll('script:not([src])').length
  assert.equal(
    enabledInlineScriptCount,
    baselineInlineScriptCount,
    `Expected exact same inline <script> count (${baselineInlineScriptCount}), got ${enabledInlineScriptCount}`,
  )
  assert.doesNotMatch(
    html,
    /\son(?:click|load|error|submit|input|keydown|change|focus|blur)=/i,
    'built HTML must not introduce inline on*= event handler attributes',
  )

  // AskAi DOM & CSS present when enabled
  assert.ok(doc.querySelector('#ask-ai-root'), 'enabled askAi must render #ask-ai-root')
  assert.ok(doc.querySelector('#ask-ai-fab'), 'enabled askAi must render #ask-ai-fab')
  assert.ok(doc.querySelector('#ask-ai-panel'), 'enabled askAi must render #ask-ai-panel')

  // MCP appended to /llms.txt and localized /en/llms.txt, /ja/llms.txt without reader UI jargon
  for (const rel of ['llms.txt', 'en/llms.txt', 'ja/llms.txt']) {
    const llms = await readFile(join(enabled.outDir, rel), 'utf8')
    assert.ok(
      llms.includes('https://search.zhenjia.dev/mcp'),
      `${rel} must include normalized MCP endpoint when mcpInLlmsTxt is true`,
    )
  }
  assert.equal(
    doc.querySelector('#ask-ai-root')?.textContent.toLowerCase().includes('mcp'),
    false,
    'reader-facing AskAi UI must not contain MCP jargon',
  )

  // Execute existing inline GA4 script in node:vm under crawler UA vs real browser UA
  const gaInit = doc
    .querySelectorAll('head script:not([src])')
    .find(s => s.textContent.includes('dataLayer') && s.textContent.includes('gtag'))
  assert.ok(gaInit, 'must keep inline GA4 script in <head>')

  const runGaWithUa = (userAgent: string) => {
    const listeners: Record<string, Array<() => void>> = {}
    const mockWindow: Record<string, unknown> = {
      URL,
      navigator: { userAgent },
      location: { href: 'https://zhenjia.dev/', pathname: '/', search: '' },
      document: {
        title: 'Home',
        addEventListener(event: string, listener: () => void) {
          listeners[event] ??= []
          listeners[event].push(listener)
        },
      },
    }
    mockWindow.window = mockWindow
    vm.runInContext(gaInit.textContent, vm.createContext(mockWindow))
    for (const fn of listeners['astro:page-load'] ?? []) {
      fn()
    }
    return {
      hasDataLayer: Array.isArray(mockWindow.dataLayer),
      dataLayerCount: Array.isArray(mockWindow.dataLayer) ? mockWindow.dataLayer.length : 0,
      listenerCount: listeners['astro:page-load']?.length ?? 0,
    }
  }

  const cfCrawler = runGaWithUa('Mozilla/5.0 (compatible; Cloudflare-AI-Search-External/1.0; +https://developers.cloudflare.com)')
  assert.equal(cfCrawler.hasDataLayer, false, 'Cloudflare AI Search crawler must skip GA4 initialization')
  assert.equal(cfCrawler.listenerCount, 0, 'Cloudflare AI Search crawler must not register GA4 page_view listener')

  const headlessCrawler = runGaWithUa('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 HeadlessChrome/131.0.0.0 Safari/537.36')
  assert.equal(headlessCrawler.hasDataLayer, false, 'HeadlessChrome crawler must skip GA4 initialization')

  const humanBrowser = runGaWithUa('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36')
  assert.equal(humanBrowser.hasDataLayer, true, 'Normal browser must initialize GA4')
  assert.equal(humanBrowser.dataLayerCount, 3, 'Normal browser must queue js, config, and page_view')
  assert.equal(humanBrowser.listenerCount, 1, 'Normal browser must register astro:page-load listener')
})
