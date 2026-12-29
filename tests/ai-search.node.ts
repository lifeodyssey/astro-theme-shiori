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
  extractRawChunks,
  isFilteredGaCrawlerUserAgent,
  isNoiseSearchUrl,
  normalizeAiSearchEndpoint,
  normalizeAiSearchResults,
  normalizeAskAiSources,
  normalizeDedupeUrl,
  normalizeSearchQuery,
  parseAskAiSseEventData,
  raceWithAbort,
  splitTextWithCitations,
  stripMarkdownAndHtml,
  validateSafeHttpUrl,
} from '../src/utils/ai-search.ts'
import {
  citationIndexMapsEqual,
  createIncrementalAnswerRenderer,
  renderAnswerParagraphs,
} from '../src/utils/ask-ai-client.ts'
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

  // Rejects non-http(s) protocols, query/hash (including bare `?` / `#`), and invalid providers
  for (const badEndpoint of [
    'javascript:alert(1)',
    'ftp://example.com',
    'https://search.zhenjia.dev?foo=bar',
    'https://search.zhenjia.dev/#section',
    'https://search.example.com?',
    'https://search.example.com#',
  ]) {
    assert.equal(
      ThemeConfigSchema.safeParse({
        ...defaults,
        search: { provider: 'ai-search', aiSearch: { endpoint: badEndpoint } },
      }).success,
      false,
      `search.aiSearch.endpoint must reject ${badEndpoint}`,
    )
    assert.equal(
      ThemeConfigSchema.safeParse({
        ...defaults,
        askAi: { enabled: true, endpoint: badEndpoint },
      }).success,
      false,
      `askAi.endpoint must reject ${badEndpoint}`,
    )
  }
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
  assert.equal(normalizeAiSearchEndpoint('https://search.zhenjia.dev?a=1'), '')
  assert.equal(normalizeAiSearchEndpoint('https://search.zhenjia.dev#hash'), '')
  assert.equal(normalizeAiSearchEndpoint('https://search.example.com?'), '')
  assert.equal(normalizeAiSearchEndpoint('https://search.example.com#'), '')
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

test('normalizeAiSearchResults collapses same-slug translations, ranks by pure relevance, and strips HTML/Markdown', () => {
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
        {
          id: 'en-only',
          score: 0.92,
          text: '## Security\nSanitize **bold** <script>alert(1)</script> safely.',
          item: {
            key: 'https://zhenjia.dev/en/posts/security-only',
            metadata: { title: '<b>Security Notes</b>' },
          },
        },
      ],
    },
  }

  const zhResults = normalizeAiSearchResults(payload, {
    query: 'coding agent',
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    maxResults: 8,
  })

  assert.equal(zhResults.length, 2, '3-language agent-cost must collapse to 1 card plus 1 distinct EN-only card')
  assert.equal(zhResults[0].locale, 'zh', 'Latin query on zh page picks zh variant for collapsed article')
  assert.equal(zhResults[0].score, 0.97, 'collapsed article keeps group max score across translations')
  assert.equal(zhResults[0].langBadge, null, 'same-locale card must not show badge')
  assert.ok(!zhResults[0].excerpt.includes('title: raw'), 'frontmatter must be stripped')
  assert.ok(!zhResults[0].excerpt.includes('[^1]'), 'footnote marker must be stripped')
  assert.ok(zhResults[0].excerpt.includes('缓存'), 'highest-scoring zh chunk excerpt must be kept')

  assert.equal(zhResults[1].locale, 'en')
  assert.equal(zhResults[1].langBadge, 'EN')
  assert.equal(zhResults[1].title, 'Security Notes', 'HTML tags in title must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('<script>'), 'script tags must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('alert(1)'), 'script content must be stripped')
  assert.ok(!zhResults[1].excerpt.includes('**'), 'markdown bold syntax must be stripped')

  // Switching currentLang to `en` selects the English variant of agent-cost with no badge
  const enResults = normalizeAiSearchResults(payload, {
    query: 'coding agent',
    currentLang: 'en',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })
  assert.equal(enResults.length, 2)
  assert.equal(enResults[0].locale, 'en')
  assert.equal(enResults[0].title, 'Agent Cost')
  assert.equal(enResults[0].langBadge, null)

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

test('F1: standalone Cloudflare SSE chunks bare JSON array is parsed without dropping sources', () => {
  const bareArray = [
    {
      id: 'c1',
      score: 0.94,
      text: 'English chunk body',
      item: { key: 'https://zhenjia.dev/en/posts/sse-first', metadata: { title: 'SSE First' } },
    },
    {
      id: 'c2',
      score: 0.86,
      text: '中文段落内容',
      item: { key: 'https://zhenjia.dev/posts/sse-second', metadata: { title: 'SSE Second' } },
    },
  ]

  assert.equal(extractRawChunks(bareArray).length, 2)

  const sseEvent = parseAskAiSseEventData(JSON.stringify(bareArray))
  assert.equal(sseEvent.done, false)
  assert.equal(sseEvent.deltaText, '')
  assert.equal(sseEvent.chunks?.length, 2)
  assert.equal(sseEvent.chunks?.[0]?.item?.key, 'https://zhenjia.dev/en/posts/sse-first')
  assert.equal(sseEvent.chunks?.[1]?.item?.key, 'https://zhenjia.dev/posts/sse-second')

  // Object-wrapped SSE payloads remain supported
  const wrapped = parseAskAiSseEventData(JSON.stringify({
    choices: [{ delta: { content: 'Delta text ' } }],
    chunks: [bareArray[0]],
  }))
  assert.equal(wrapped.deltaText, 'Delta text ')
  assert.equal(wrapped.chunks?.length, 1)
})

test('F2: Ask AI citation normalization preserves exact 1-based source identity across locales, middle noise, duplicates, and maxResults', () => {
  // EN-first [1], middle noise [2], ZH-second [3], duplicate of [1] as [4], over-limit [5]
  const rawChunks = [
    {
      id: '1',
      score: 0.9,
      text: 'English article first',
      item: { key: 'https://zhenjia.dev/en/posts/first', metadata: { title: 'First EN' } },
    },
    {
      id: '2-noise',
      score: 0.99,
      text: 'Atom feed noise',
      item: { key: 'https://zhenjia.dev/atom.xml', metadata: { title: 'Atom Feed' } },
    },
    {
      id: '3',
      score: 0.8,
      text: '中文文章在第三位',
      item: { key: 'https://zhenjia.dev/posts/second', metadata: { title: 'Second ZH' } },
    },
    {
      id: '4-dup',
      score: 0.95,
      text: 'Duplicate fragment of EN article',
      item: { key: 'https://zhenjia.dev/en/posts/first#sec-2', metadata: { title: 'First EN' } },
    },
    {
      id: '5-over',
      score: 0.7,
      text: 'Third unique article beyond maxResults=2',
      item: { key: 'https://zhenjia.dev/posts/third', metadata: { title: 'Third ZH' } },
    },
  ]

  const { sources, citationIndexMap } = normalizeAskAiSources(rawChunks, {
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    maxResults: 2,
  })

  // Original order preserved on zh page: EN [1] stays first, ZH [3] stays second
  assert.equal(sources.length, 2)
  assert.equal(sources[0].citationIndex, 1)
  assert.equal(sources[0].url, 'https://zhenjia.dev/en/posts/first')
  assert.equal(sources[1].citationIndex, 3)
  assert.equal(sources[1].url, 'https://zhenjia.dev/posts/second')

  // Mapping preserves identity without shifting
  assert.equal(citationIndexMap.get(1), 1)
  assert.equal(citationIndexMap.has(2), false, 'filtered middle noise must not map to another source')
  assert.equal(citationIndexMap.get(3), 3)
  assert.equal(citationIndexMap.get(4), 1, 'duplicate chunk must resolve to canonical source [1]')
  assert.equal(citationIndexMap.has(5), false, 'over-limit chunk must not map to another source')

  const segments = splitTextWithCitations('A [1], noise [2], B [3], dup [4], over [5].', citationIndexMap)
  assert.deepEqual(segments, [
    { type: 'text', text: 'A ' },
    { type: 'cite', index: 1 },
    { type: 'text', text: ', noise [2], B ' },
    { type: 'cite', index: 3 },
    { type: 'text', text: ', dup ' },
    { type: 'cite', index: 1 },
    { type: 'text', text: ', over [5].' },
  ])

  // JSON Ask AI response keeps EN-first [1] -> EN and ZH-second [2] -> ZH on zh page
  const askJson = extractAskAiJsonResponse(
    {
      choices: [{ message: { content: 'First [1] and second [2].' } }],
      chunks: [
        { score: 0.9, text: 'EN body', item: { key: 'https://zhenjia.dev/en/first', metadata: { title: 'EN First' } } },
        { score: 0.8, text: 'ZH body', item: { key: 'https://zhenjia.dev/second', metadata: { title: 'ZH Second' } } },
      ],
    },
    { currentLang: 'zh', defaultLocale: 'zh', moreLocales: ['en', 'ja'] },
  )
  assert.equal(askJson.sources[0].citationIndex, 1)
  assert.equal(askJson.sources[0].url, 'https://zhenjia.dev/en/first')
  assert.equal(askJson.sources[1].citationIndex, 2)
  assert.equal(askJson.sources[1].url, 'https://zhenjia.dev/second')
})

test('F3: raceWithAbort rejects stalled promises when AbortController aborts', async () => {
  const controller = new AbortController()
  const neverResolves = new Promise<string>(() => {})
  const timer = setTimeout(() => controller.abort(), 25)
  try {
    await assert.rejects(
      () => raceWithAbort(neverResolves, controller.signal),
      (err: unknown) => err instanceof DOMException && err.name === 'AbortError',
    )
  }
  finally {
    clearTimeout(timer)
  }
})

test('helpers handle URL deduplication, locale detection, markdown stripping, SSE [DONE], and LRU cache', () => {
  assert.equal(normalizeDedupeUrl('https://zhenjia.dev/posts/foo/'), 'https://zhenjia.dev/posts/foo')
  assert.equal(normalizeDedupeUrl('https://zhenjia.dev/posts/foo.html#top'), 'https://zhenjia.dev/posts/foo')
  assert.equal(detectUrlLocale('https://zhenjia.dev/en/posts/foo', 'zh', ['en', 'ja']), 'en')
  assert.equal(detectUrlLocale('https://zhenjia.dev/blog/ja/posts/foo', 'zh', ['en', 'ja'], '/blog'), 'ja')
  assert.equal(detectUrlLocale('https://zhenjia.dev/posts/foo', 'zh', ['en', 'ja']), 'zh')

  assert.equal(normalizeSearchQuery('  DeepSeek   Harness  '), 'deepseek harness')
  assert.equal(stripMarkdownAndHtml('<!-- note --><p>Hello &amp; **world**</p>'), 'Hello & world')
  assert.equal(buildExcerpt('short', 'A longer fallback description from metadata.'), 'A longer fallback description from metadata.')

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
  assert.equal(formatLlmsMcpResourceLine('https://search.example.com?', true), null)
  assert.equal(formatLlmsMcpResourceLine('https://search.example.com#', true), null)
  assert.equal(
    formatLlmsMcpResourceLine('https://search.zhenjia.dev/', true),
    '- [MCP Server](https://search.zhenjia.dev/mcp): Model Context Protocol endpoint for AI search across this site',
  )
})

test('default build omits AskAi DOM/CSS/JS, omits AI Search CSS/JS, and omits MCP from llms.txt', async () => {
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
  assert.equal(
    astroFiles.some(file => /ai-search-modal/i.test(file)),
    false,
    'default Pagefind build must not emit ai-search-modal CSS',
  )

  for (const file of astroFiles.filter(f => /^Layout\.[^/]+\.css$/.test(f))) {
    const css = await readFile(new URL(`../dist/_astro/${file}`, import.meta.url), 'utf8')
    assert.equal(css.includes('.ask-ai-'), false, `${file} must not include .ask-ai-* rules when disabled`)
    assert.equal(css.includes('.ai-search-'), false, `${file} must not include .ai-search-* rules when disabled`)
  }

  for (const file of astroFiles.filter(f => /^search-modal\.[^/]+\.css$/.test(f))) {
    const css = await readFile(new URL(`../dist/_astro/${file}`, import.meta.url), 'utf8')
    assert.equal(css.includes('.ai-search-'), false, `${file} must remain Pagefind-only with 0 AI Search CSS bytes`)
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

  // AskAi DOM & scoped AI Search modal CSS emitted when enabled
  assert.ok(doc.querySelector('#ask-ai-root'), 'enabled askAi must render #ask-ai-root')
  assert.ok(doc.querySelector('#ask-ai-fab'), 'enabled askAi must render #ask-ai-fab')
  assert.ok(doc.querySelector('#ask-ai-panel'), 'enabled askAi must render #ask-ai-panel')
  const enabledAssets = await readdir(join(enabled.outDir, '_astro'))
  assert.ok(
    enabledAssets.some(file => /ai-search-modal.*\.css$/i.test(file)),
    'ai-search build must emit scoped ai-search-modal CSS',
  )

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

test('AskAi incremental paragraph renderer freezes completed paragraphs, skips per-chip listeners, and handles late citation map updates', () => {
  const createdByTag = new Map<string, number>()
  let chipListenerCount = 0

  interface MockNode {
    tag: string
    children: MockNode[]
    dataset: Record<string, string>
    className: string
    type: string
    attrs: Record<string, string>
    text?: string
    ownerDocument: unknown
    parentNode: MockNode | null
    textContent: string
    appendChild: (child: MockNode) => MockNode
    remove: () => void
    setAttribute: (k: string, v: string) => void
    addEventListener: () => void
  }

  const mockDoc: {
    createElement: (tag: string) => MockNode
    createTextNode: (text: string) => MockNode
  } = {
    createElement: tag => createMockNode(tag),
    createTextNode: (text: string) => ({
      tag: '#text',
      text,
      children: [],
      dataset: {},
      className: '',
      type: '',
      attrs: {},
      ownerDocument: null,
      parentNode: null,
      textContent: text,
      appendChild(c: MockNode) { return c },
      remove() {},
      setAttribute() {},
      addEventListener() {},
    }),
  }

  function createMockNode(tag: string): MockNode {
    createdByTag.set(tag, (createdByTag.get(tag) ?? 0) + 1)
    let textVal = ''
    const node: MockNode = {
      tag,
      children: [],
      dataset: {},
      className: '',
      type: '',
      attrs: {},
      ownerDocument: null,
      parentNode: null,
      get textContent() {
        if (this.children.length > 0) {
          return this.children.map(c => c.tag === '#text' ? (c.text ?? '') : c.textContent).join('')
        }
        return textVal
      },
      set textContent(value: string) {
        textVal = value
        this.children = []
      },
      appendChild(child: MockNode) {
        child.parentNode = this
        this.children.push(child)
        return child
      },
      remove() {
        if (this.parentNode) {
          const idx = this.parentNode.children.indexOf(this)
          if (idx >= 0) {
            this.parentNode.children.splice(idx, 1)
          }
          this.parentNode = null
        }
      },
      setAttribute(k: string, v: string) {
        this.attrs[k] = v
      },
      addEventListener() {
        chipListenerCount++
      },
    }
    node.ownerDocument = mockDoc
    return node
  }

  const container = createMockNode('div')
  createdByTag.clear()

  const renderer = createIncrementalAnswerRenderer(container as unknown as HTMLElement, 'View source {index}')
  const initialMap = new Map<number, number>([[1, 1]])

  // Stream paragraph 1 across multiple updates
  renderer.update('First para ', initialMap)
  assert.equal(container.children.length, 1)
  const firstParaNode = container.children[0]
  renderer.update('First para with [1] and [2].', initialMap)
  assert.equal(container.children[0], firstParaNode, 'active paragraph should update in place')

  // Blank line freezes paragraph 1 and starts paragraph 2
  renderer.update('First para with [1] and [2].\n\nSecond para ', initialMap)
  assert.equal(container.children.length, 2)
  assert.equal(container.children[0], firstParaNode, 'completed paragraph 1 must keep its exact DOM node')
  const secondParaNode = container.children[1]

  // Streaming more tokens into paragraph 2 and starting paragraph 3 must not touch paragraph 1 or 2
  renderer.update('First para with [1] and [2].\n\nSecond para complete [1].\n\nThird para streaming', initialMap)
  assert.equal(container.children.length, 3)
  assert.equal(container.children[0], firstParaNode, 'paragraph 1 node must remain frozen')
  assert.equal(container.children[1], secondParaNode, 'paragraph 2 node must remain frozen')
  assert.equal(createdByTag.get('p'), 3, 'incremental renderer must create exactly 1 <p> per paragraph, not O(T*P)')
  assert.equal(chipListenerCount, 0, 'citation chips must not attach per-button click listeners')

  // Verify citation chip attributes for [1] while [2] remains plain text
  const p1Chips = container.children[0].children.filter(c => c.tag === 'button')
  assert.equal(p1Chips.length, 1)
  assert.equal(p1Chips[0].className, 'ask-ai-cite-chip')
  assert.equal(p1Chips[0].type, 'button')
  assert.equal(p1Chips[0].dataset.cite, '1')
  assert.equal(p1Chips[0].attrs['aria-label'], 'View source 1')

  // Late citationIndexMap change invalidates and re-renders previously frozen paragraphs
  const updatedMap = new Map<number, number>([[1, 1], [2, 2]])
  assert.equal(citationIndexMapsEqual(initialMap, new Map([[1, 1]])), true)
  assert.equal(citationIndexMapsEqual(initialMap, updatedMap), false)
  renderer.reset()
  renderer.update('First para with [1] and [2].\n\nSecond para complete [1].\n\nThird para streaming', updatedMap)
  assert.equal(container.children.length, 3)
  const p1UpdatedChips = container.children[0].children.filter(c => c.tag === 'button')
  assert.equal(p1UpdatedChips.length, 2, 'reset + update must upgrade late citation [2] into a chip')
  assert.equal(p1UpdatedChips[1].dataset.cite, '2')
  assert.equal(chipListenerCount, 0, 're-rendered chips must still attach zero per-button listeners')

  // Final renderAnswerParagraphs also attaches zero per-button listeners
  renderAnswerParagraphs(
    container as unknown as HTMLElement,
    'Final [1]\n\nSecond [2]',
    updatedMap,
    'View source {index}',
  )
  assert.equal(container.children.length, 2)
  assert.equal(chipListenerCount, 0)
})
