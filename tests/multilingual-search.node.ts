import assert from 'node:assert/strict'
import { test } from 'node:test'
import { normalizeAiSearchResults, normalizeAskAiSources } from '../src/utils/ai-search.ts'
import {
  collapseAndRankSearchResults,
  formatLanguageBadge,
  parseCanonicalSearchUrl,
  resolvePreferredLangOrder,
  resolveSearchResultLang,
} from '../src/utils/multilingual-search.ts'
import { formatCollapsedPagefindMessage } from '../src/utils/pagefind.ts'

test('parseCanonicalSearchUrl maps localized article routes to shared canonicalPath and isolates external/non-article URLs', () => {
  const opts = {
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    siteOrigins: ['https://zhenjia.dev'],
  }

  // Posts across zh, en, ja with trailing slashes, .html, query strings, and hashes
  const zhPost = parseCanonicalSearchUrl('https://zhenjia.dev/posts/agent-cost/', opts)
  const enPost = parseCanonicalSearchUrl('https://zhenjia.dev/en/posts/agent-cost.html?utm_source=x#top', opts)
  const jaPost = parseCanonicalSearchUrl('https://zhenjia.dev/ja/posts/agent-cost', opts)

  assert.equal(zhPost.canonicalPath, '/posts/agent-cost')
  assert.equal(zhPost.lang, 'zh')
  assert.equal(enPost.canonicalPath, '/posts/agent-cost')
  assert.equal(enPost.lang, 'en')
  assert.equal(jaPost.canonicalPath, '/posts/agent-cost')
  assert.equal(jaPost.lang, 'ja')
  assert.equal(zhPost.groupKey, enPost.groupKey)
  assert.equal(zhPost.groupKey, jaPost.groupKey)

  // Notes, journals, and about across locales
  assert.equal(
    parseCanonicalSearchUrl('https://zhenjia.dev/notes/quick-tip', opts).groupKey,
    parseCanonicalSearchUrl('https://zhenjia.dev/en/notes/quick-tip/', opts).groupKey,
  )
  assert.equal(
    parseCanonicalSearchUrl('https://zhenjia.dev/journals/2026-12', opts).groupKey,
    parseCanonicalSearchUrl('https://zhenjia.dev/ja/journals/2026-12.html', opts).groupKey,
  )
  assert.equal(
    parseCanonicalSearchUrl('https://zhenjia.dev/about', opts).groupKey,
    parseCanonicalSearchUrl('https://zhenjia.dev/en/about/', opts).groupKey,
  )
  assert.equal(
    parseCanonicalSearchUrl('https://zhenjia.dev/about', opts).groupKey,
    parseCanonicalSearchUrl('https://zhenjia.dev/ja/about.html', opts).groupKey,
  )

  // Base path support
  const baseOpts = { ...opts, basePath: '/blog' }
  const blogZh = parseCanonicalSearchUrl('https://zhenjia.dev/blog/posts/cache', baseOpts)
  const blogEn = parseCanonicalSearchUrl('https://zhenjia.dev/blog/en/posts/cache/', baseOpts)
  assert.equal(blogZh.canonicalPath, '/posts/cache')
  assert.equal(blogEn.canonicalPath, '/posts/cache')
  assert.equal(blogZh.groupKey, blogEn.groupKey)

  // Different collections with the same slug must never collide
  assert.notEqual(
    parseCanonicalSearchUrl('https://zhenjia.dev/posts/same-slug', opts).groupKey,
    parseCanonicalSearchUrl('https://zhenjia.dev/notes/same-slug', opts).groupKey,
  )

  // Non-article paths must keep normalized URL and never merge across locales or queries
  const tagZh = parseCanonicalSearchUrl('https://zhenjia.dev/tags/ai', opts)
  const tagEn = parseCanonicalSearchUrl('https://zhenjia.dev/en/tags/ai', opts)
  assert.equal(tagZh.canonicalPath, null)
  assert.equal(tagEn.canonicalPath, null)
  assert.notEqual(tagZh.groupKey, tagEn.groupKey)

  const pageZh = parseCanonicalSearchUrl('https://zhenjia.dev/notes/page/2', opts)
  const pageEn = parseCanonicalSearchUrl('https://zhenjia.dev/en/notes/page/2', opts)
  assert.equal(pageZh.canonicalPath, null)
  assert.notEqual(pageZh.groupKey, pageEn.groupKey)

  const searchA = parseCanonicalSearchUrl('https://zhenjia.dev/search?q=alpha', opts)
  const searchB = parseCanonicalSearchUrl('https://zhenjia.dev/search?q=beta', opts)
  assert.notEqual(searchA.groupKey, searchB.groupKey)

  // External URLs must never merge with site articles or with each other's locale-like paths
  const extRoot = parseCanonicalSearchUrl('https://other.example.com/posts/agent-cost', opts)
  const extEn = parseCanonicalSearchUrl('https://other.example.com/en/posts/agent-cost', opts)
  assert.equal(extRoot.isExternal, true)
  assert.equal(extRoot.canonicalPath, null)
  assert.equal(extRoot.lang, '')
  assert.notEqual(extRoot.groupKey, zhPost.groupKey)
  assert.notEqual(extRoot.groupKey, extEn.groupKey)
})

test('resolvePreferredLangOrder keeps Latin tech queries on currentLang and applies explicit script overrides only', () => {
  const locales = { defaultLocale: 'zh', moreLocales: ['en', 'ja'] }

  // Pure Latin/ASCII tech queries stay on currentLang
  assert.deepEqual(
    resolvePreferredLangOrder('coding agent cost', { ...locales, currentLang: 'zh' }),
    ['zh'],
  )
  assert.deepEqual(
    resolvePreferredLangOrder('deepseek', { ...locales, currentLang: 'zh' }),
    ['zh'],
  )
  assert.deepEqual(
    resolvePreferredLangOrder('Prompt Cache', { ...locales, currentLang: 'ja' }),
    ['ja', 'zh'],
  )
  assert.deepEqual(
    resolvePreferredLangOrder('Prompt Cache', { ...locales, currentLang: 'en' }),
    ['en', 'zh'],
  )

  // Hiragana / Katakana overrides to ja first
  assert.deepEqual(
    resolvePreferredLangOrder('エージェントのコスト', { ...locales, currentLang: 'zh' }),
    ['ja', 'zh'],
  )
  assert.deepEqual(
    resolvePreferredLangOrder('ひらがな検索', { ...locales, currentLang: 'en' }),
    ['ja', 'en', 'zh'],
  )

  // Hanzi without kana on non-Chinese page overrides to configured Chinese locale
  assert.deepEqual(
    resolvePreferredLangOrder('提示词缓存', { ...locales, currentLang: 'en' }),
    ['zh', 'en'],
  )
  assert.deepEqual(
    resolvePreferredLangOrder('缓存优化', { ...locales, currentLang: 'ja' }),
    ['zh', 'ja'],
  )

  // Configured zh-tw site
  assert.deepEqual(
    resolvePreferredLangOrder('提示詞快取', { currentLang: 'en', defaultLocale: 'en', moreLocales: ['zh-tw', 'ja'] }),
    ['zh-tw', 'en'],
  )
  // On zh-tw page typing Hanzi stays on zh-tw first
  assert.deepEqual(
    resolvePreferredLangOrder('提示詞快取', { currentLang: 'zh-tw', defaultLocale: 'zh', moreLocales: ['zh-tw', 'en'] }),
    ['zh-tw', 'zh'],
  )
})

test('formatLanguageBadge returns muted tag only when displayed lang differs from currentLang', () => {
  assert.equal(formatLanguageBadge('zh', 'zh'), null)
  assert.equal(formatLanguageBadge('en', 'en'), null)
  assert.equal(formatLanguageBadge('ja', 'ja'), null)
  assert.equal(formatLanguageBadge('en', 'zh'), 'EN')
  assert.equal(formatLanguageBadge('zh', 'en'), '中')
  assert.equal(formatLanguageBadge('ja', 'zh'), 'JA')
  assert.equal(formatLanguageBadge('zh-tw', 'en'), '繁')
  assert.equal(formatLanguageBadge('', 'zh'), null)
})

test('resolveSearchResultLang maps configured locales to canonical BCP 47 tags and suppresses same-language or unknown inputs', () => {
  // Canonical BCP 47 conversions across all configured locales
  assert.equal(resolveSearchResultLang('zh', 'en'), 'zh-CN')
  assert.equal(resolveSearchResultLang('zh-cn', 'en'), 'zh-CN')
  assert.equal(resolveSearchResultLang('zh-tw', 'en'), 'zh-TW')
  assert.equal(resolveSearchResultLang('zh-hk', 'en'), 'zh-TW')
  assert.equal(resolveSearchResultLang('en', 'zh'), 'en')
  assert.equal(resolveSearchResultLang('ja', 'zh'), 'ja')
  assert.equal(resolveSearchResultLang('ko', 'zh'), 'ko')
  assert.equal(resolveSearchResultLang('de', 'zh'), 'de')
  assert.equal(resolveSearchResultLang('es', 'zh'), 'es')
  assert.equal(resolveSearchResultLang('fr', 'zh'), 'fr')
  assert.equal(resolveSearchResultLang('pl', 'zh'), 'pl')
  assert.equal(resolveSearchResultLang('pt', 'zh'), 'pt')
  assert.equal(resolveSearchResultLang('ru', 'zh'), 'ru')

  // Case-insensitive and whitespace-trimmed inputs, plus region subtags
  assert.equal(resolveSearchResultLang('  EN  ', 'zh'), 'en')
  assert.equal(resolveSearchResultLang('ZH-TW', 'zh'), 'zh-TW')
  assert.equal(resolveSearchResultLang('zh', 'zh-tw'), 'zh-CN')
  assert.equal(resolveSearchResultLang('en-US', 'zh'), 'en')
  assert.equal(resolveSearchResultLang('ja-JP', 'zh'), 'ja')

  // Same-language suppression (including canonicalized equivalents)
  assert.equal(resolveSearchResultLang('zh', 'zh'), null)
  assert.equal(resolveSearchResultLang('zh', 'zh-CN'), null)
  assert.equal(resolveSearchResultLang('zh-cn', 'zh'), null)
  assert.equal(resolveSearchResultLang('zh-tw', 'zh-tw'), null)
  assert.equal(resolveSearchResultLang('zh-hk', 'zh-TW'), null)
  assert.equal(resolveSearchResultLang('en', 'en'), null)
  assert.equal(resolveSearchResultLang('en', 'en-US'), null)
  assert.equal(resolveSearchResultLang('ja', 'ja'), null)

  // Empty or unknown locales return null rather than guessing
  assert.equal(resolveSearchResultLang('', 'zh'), null)
  assert.equal(resolveSearchResultLang('   ', 'en'), null)
  assert.equal(resolveSearchResultLang('xx', 'zh'), null)
  assert.equal(resolveSearchResultLang('unknown', 'en'), null)
})

test('3-language same-slug collapse picks currentLang for Latin tech query on zh page with NO badge', () => {
  const payload = {
    success: true,
    result: {
      chunks: [
        {
          id: 'en-1',
          score: 0.96,
          text: 'English guide to coding agent cost control.',
          item: { key: 'https://zhenjia.dev/en/posts/agent-cost', metadata: { title: 'Coding Agent Cost' } },
        },
        {
          id: 'zh-low',
          score: 0.71,
          text: '较早的中文片段，得分较低。',
          item: { key: 'https://zhenjia.dev/posts/agent-cost/', metadata: { title: 'Coding Agent 成本控制' } },
        },
        {
          id: 'zh-high',
          score: 0.88,
          text: '最佳中文段落：通过 Prompt Cache 与轻量路由显著降低 Agent 成本。',
          item: { key: 'https://zhenjia.dev/posts/agent-cost#cache', metadata: { title: 'Coding Agent 成本控制' } },
        },
        {
          id: 'ja-1',
          score: 0.84,
          text: 'コーディングエージェントのコスト最適化ガイド。',
          item: { key: 'https://zhenjia.dev/ja/posts/agent-cost', metadata: { title: 'エージェントのコスト最適化' } },
        },
      ],
    },
  }

  const results = normalizeAiSearchResults(payload, {
    query: 'coding agent cost',
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })

  assert.equal(results.length, 1, 'zh + en + ja same-slug translations must collapse into 1 card')
  assert.equal(results[0].locale, 'zh')
  assert.equal(results[0].title, 'Coding Agent 成本控制')
  assert.equal(results[0].score, 0.96, 'groupScore must be max score across all variants')
  assert.ok(results[0].excerpt.includes('最佳中文段落'), 'must keep highest-scoring chunk excerpt for chosen variant')
  assert.equal(results[0].langBadge, null, 'same-language result must show NO badge')
})

test('Chinese query on en page picks zh variant with 中 badge, and Japanese kana query on zh page picks ja variant with JA badge', () => {
  const payload = {
    chunks: [
      {
        score: 0.91,
        text: 'English article on prompt caching.',
        item: { key: 'https://zhenjia.dev/en/posts/prompt-cache', metadata: { title: 'Prompt Cache' } },
      },
      {
        score: 0.87,
        text: '中文深度解析提示词缓存机制。',
        item: { key: 'https://zhenjia.dev/posts/prompt-cache', metadata: { title: '提示词缓存详解' } },
      },
      {
        score: 0.83,
        text: 'プロンプトキャッシュの仕組みを解説。',
        item: { key: 'https://zhenjia.dev/ja/posts/prompt-cache', metadata: { title: 'プロンプトキャッシュ解説' } },
      },
    ],
  }

  const zhOnEn = normalizeAiSearchResults(payload, {
    query: '提示词缓存',
    currentLang: 'en',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })
  assert.equal(zhOnEn.length, 1)
  assert.equal(zhOnEn[0].locale, 'zh')
  assert.equal(zhOnEn[0].title, '提示词缓存详解')
  assert.equal(zhOnEn[0].langBadge, '中')

  const jaOnZh = normalizeAiSearchResults(payload, {
    query: 'プロンプトキャッシュ',
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })
  assert.equal(jaOnZh.length, 1)
  assert.equal(jaOnZh[0].locale, 'ja')
  assert.equal(jaOnZh[0].title, 'プロンプトキャッシュ解説')
  assert.equal(jaOnZh[0].langBadge, 'JA')
})

test('pure relevance ranking (NO soft boost): high-relevance monolingual EN (0.95) outranks lower-relevance ZH (0.70) on zh page with EN badge', () => {
  const payload = {
    chunks: [
      {
        score: 0.70,
        text: '一篇中文普通文章，与查询相关性较低。',
        item: { key: 'https://zhenjia.dev/posts/local-note', metadata: { title: '中文文章' } },
      },
      {
        score: 0.95,
        text: 'Deep dive into KV cache economics, English-only post.',
        item: { key: 'https://zhenjia.dev/en/posts/en-only-kv', metadata: { title: 'KV Cache Economics' } },
      },
    ],
  }

  const results = normalizeAiSearchResults(payload, {
    query: 'KV cache',
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
  })

  assert.equal(results.length, 2)
  assert.equal(results[0].url, 'https://zhenjia.dev/en/posts/en-only-kv')
  assert.equal(results[0].score, 0.95)
  assert.equal(results[0].langBadge, 'EN')
  assert.equal(results[1].url, 'https://zhenjia.dev/posts/local-note')
  assert.equal(results[1].score, 0.70)
  assert.equal(results[1].langBadge, null)
})

test('exact score tie breaks in favor of currentLang, then deterministic first-seen order', () => {
  const collapsed = collapseAndRankSearchResults(
    [
      { url: 'https://zhenjia.dev/en/posts/en-first', score: 0.85, excerpt: 'EN first' },
      { url: 'https://zhenjia.dev/ja/posts/ja-second', score: 0.85, excerpt: 'JA second' },
      { url: 'https://zhenjia.dev/posts/zh-third', score: 0.85, excerpt: 'ZH third' },
      { url: 'https://zhenjia.dev/posts/zh-fourth', score: 0.85, excerpt: 'ZH fourth' },
    ],
    {
      query: 'tie test',
      currentLang: 'zh',
      defaultLocale: 'zh',
      moreLocales: ['en', 'ja'],
    },
  )

  assert.deepEqual(
    collapsed.map(entry => entry.item.url),
    [
      'https://zhenjia.dev/posts/zh-third',
      'https://zhenjia.dev/posts/zh-fourth',
      'https://zhenjia.dev/en/posts/en-first',
      'https://zhenjia.dev/ja/posts/ja-second',
    ],
  )
})

test('unrelated URLs and non-article paths never collide during collapse', () => {
  const collapsed = collapseAndRankSearchResults(
    [
      { url: 'https://zhenjia.dev/posts/slug-a', score: 0.90, excerpt: 'Post A' },
      { url: 'https://zhenjia.dev/notes/slug-a', score: 0.88, excerpt: 'Note A' },
      { url: 'https://zhenjia.dev/tags/slug-a', score: 0.86, excerpt: 'Tag ZH' },
      { url: 'https://zhenjia.dev/en/tags/slug-a', score: 0.85, excerpt: 'Tag EN' },
      { url: 'https://external.example.com/posts/slug-a', score: 0.84, excerpt: 'External A' },
      { url: 'https://external.example.com/en/posts/slug-a', score: 0.83, excerpt: 'External EN A' },
    ],
    {
      query: 'slug',
      currentLang: 'zh',
      defaultLocale: 'zh',
      moreLocales: ['en', 'ja'],
      siteOrigins: ['https://zhenjia.dev'],
    },
  )

  assert.equal(collapsed.length, 6)
})

test('Ask AI citation mapping (normalizeAskAiSources) stays 100% untouched and decoupled from same-slug collapsing', () => {
  const rawChunks = [
    {
      id: '1-en',
      score: 0.96,
      text: 'English translation of harness',
      item: { key: 'https://zhenjia.dev/en/posts/harness', metadata: { title: 'Harness EN' } },
    },
    {
      id: '2-zh',
      score: 0.88,
      text: '中文版 harness 文章',
      item: { key: 'https://zhenjia.dev/posts/harness', metadata: { title: 'Harness ZH' } },
    },
    {
      id: '3-ja',
      score: 0.82,
      text: '日本語版 harness 記事',
      item: { key: 'https://zhenjia.dev/ja/posts/harness', metadata: { title: 'Harness JA' } },
    },
  ]

  const { sources, citationIndexMap } = normalizeAskAiSources(rawChunks, {
    currentLang: 'zh',
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    maxResults: 8,
  })

  // Must NOT collapse EN/ZH/JA or re-rank by locale/score
  assert.equal(sources.length, 3)
  assert.equal(sources[0].citationIndex, 1)
  assert.equal(sources[0].url, 'https://zhenjia.dev/en/posts/harness')
  assert.equal(sources[1].citationIndex, 2)
  assert.equal(sources[1].url, 'https://zhenjia.dev/posts/harness')
  assert.equal(sources[2].citationIndex, 3)
  assert.equal(sources[2].url, 'https://zhenjia.dev/ja/posts/harness')
  assert.equal(citationIndexMap.get(1), 1)
  assert.equal(citationIndexMap.get(2), 2)
  assert.equal(citationIndexMap.get(3), 3)
})

test('parseCanonicalSearchUrl canonicalizes percent-encoding per segment without throwing or collapsing %2F boundaries', () => {
  const opts = {
    defaultLocale: 'zh',
    moreLocales: ['en', 'ja'],
    siteOrigins: ['https://zhenjia.dev'],
  }

  // Unicode raw slug vs lowercase UTF-8 percent-encoded slug
  const unicodeZh = parseCanonicalSearchUrl('https://zhenjia.dev/posts/測試', opts)
  const encodedJa = parseCanonicalSearchUrl('https://zhenjia.dev/ja/posts/%e6%b8%ac%e8%a9%a6', opts)
  assert.equal(unicodeZh.canonicalPath, encodedJa.canonicalPath)
  assert.equal(unicodeZh.groupKey, encodedJa.groupKey)
  assert.equal(encodedJa.lang, 'ja')

  // Unreserved ASCII char vs percent-encoded ASCII char
  const plainA = parseCanonicalSearchUrl('https://zhenjia.dev/posts/a', opts)
  const encodedA = parseCanonicalSearchUrl('https://zhenjia.dev/ja/posts/%61', opts)
  assert.equal(plainA.canonicalPath, '/posts/a')
  assert.equal(encodedA.canonicalPath, '/posts/a')
  assert.equal(plainA.groupKey, encodedA.groupKey)

  // Malformed percent-encoding must not throw
  const malformed = parseCanonicalSearchUrl('https://zhenjia.dev/posts/%E0%A4%A', opts)
  assert.equal(malformed.canonicalPath, '/posts/%E0%A4%A')
  assert.equal(malformed.lang, 'zh')

  // Literal %2F must not collapse path segment boundaries
  const encodedSlash = parseCanonicalSearchUrl('https://zhenjia.dev/posts/a%2Fb', opts)
  const encodedLowerSlash = parseCanonicalSearchUrl('https://zhenjia.dev/ja/posts/a%2fb', opts)
  const twoSegments = parseCanonicalSearchUrl('https://zhenjia.dev/posts/a/b', opts)
  assert.equal(encodedSlash.groupKey, encodedLowerSlash.groupKey)
  assert.notEqual(encodedSlash.groupKey, twoSegments.groupKey)
})

test('halfwidth Katakana query prefers ja when ja is configured', () => {
  assert.deepEqual(
    resolvePreferredLangOrder('ｶﾀｶﾅ', {
      currentLang: 'zh',
      defaultLocale: 'zh',
      moreLocales: ['en', 'ja'],
    }),
    ['ja', 'zh'],
  )

  const results = normalizeAiSearchResults(
    {
      chunks: [
        {
          score: 0.92,
          text: '中文文章',
          item: { key: 'https://zhenjia.dev/posts/katakana-guide', metadata: { title: '片假名指南' } },
        },
        {
          score: 0.88,
          text: 'ｶﾀｶﾅ検索ガイド',
          item: { key: 'https://zhenjia.dev/ja/posts/katakana-guide', metadata: { title: 'カタカナガイド' } },
        },
      ],
    },
    {
      query: 'ｶﾀｶﾅ',
      currentLang: 'zh',
      defaultLocale: 'zh',
      moreLocales: ['en', 'ja'],
    },
  )

  assert.equal(results.length, 1)
  assert.equal(results[0].locale, 'ja')
  assert.equal(results[0].langBadge, 'JA')
})

test('formatCollapsedPagefindMessage preserves localized phrasing for full loads and reports honest loaded count when Load more remains', () => {
  // No duplicates collapsed -> preserves original message verbatim
  assert.equal(
    formatCollapsedPagefindMessage(
      '找到 2 个 next 的相关结果',
      'next',
      { visibleWinnerCount: 2, hiddenDuplicateCount: 0, hasLoadMoreButton: false, hasLoadingItems: false },
      'zh',
    ),
    '找到 2 个 next 的相关结果',
  )

  // Fully loaded with duplicates collapsed -> preserves localized template with exact collapsed count
  assert.equal(
    formatCollapsedPagefindMessage(
      '找到 7 个 agent 的相关结果',
      'agent',
      { visibleWinnerCount: 5, hiddenDuplicateCount: 2, hasLoadMoreButton: false, hasLoadingItems: false },
      'zh',
    ),
    '找到 5 个 agent 的相关结果',
  )
  assert.equal(
    formatCollapsedPagefindMessage(
      '7 results for agent',
      'agent',
      { visibleWinnerCount: 1, hiddenDuplicateCount: 6, hasLoadMoreButton: false, hasLoadingItems: false },
      'en',
    ),
    '1 result for agent',
  )
  assert.equal(
    formatCollapsedPagefindMessage(
      '2026の7件の検索結果',
      '2026',
      { visibleWinnerCount: 5, hiddenDuplicateCount: 2, hasLoadMoreButton: false, hasLoadingItems: false },
      'ja',
    ),
    '2026の5件の検索結果',
  )

  // Partial load (Load more button still present) -> honest loaded unique count without claiming 7 or 5
  const partialZh = formatCollapsedPagefindMessage(
    '找到 7 个 agent 的相关结果',
    'agent',
    { visibleWinnerCount: 4, hiddenDuplicateCount: 1, hasLoadMoreButton: true, hasLoadingItems: false },
    'zh',
  )
  assert.ok(partialZh.includes('4') && !partialZh.includes('7') && !partialZh.includes('5'))

  const partialEn = formatCollapsedPagefindMessage(
    '7 results for agent',
    'agent',
    { visibleWinnerCount: 4, hiddenDuplicateCount: 1, hasLoadMoreButton: true, hasLoadingItems: false },
    'en',
  )
  assert.ok(partialEn.includes('4') && !partialEn.includes('7') && !partialEn.includes('5'))
})

test('R2-F1: formatCollapsedPagefindMessage keeps numeric and placeholder queries verbatim when query equals or intersects raw count', () => {
  const full5of7 = {
    visibleWinnerCount: 5,
    hiddenDuplicateCount: 2,
    hasLoadMoreButton: false,
    hasLoadingItems: false,
  }

  // query === rawCount ("7" with 7 raw -> 5 collapsed)
  assert.equal(
    formatCollapsedPagefindMessage('找到 7 个 7 的相关结果', '7', full5of7, 'zh'),
    '找到 5 个 7 的相关结果',
  )
  assert.equal(
    formatCollapsedPagefindMessage('找到 7 個 7 的相關結果', '7', full5of7, 'zh-tw'),
    '找到 5 個 7 的相關結果',
  )
  assert.equal(
    formatCollapsedPagefindMessage('7 results for 7', '7', full5of7, 'en'),
    '5 results for 7',
  )
  assert.equal(
    formatCollapsedPagefindMessage('7の7件の検索結果', '7', full5of7, 'ja'),
    '7の5件の検索結果',
  )

  // query is a substring of rawCount ("7" / "1" with 17 raw -> 5 collapsed)
  const full5of17 = {
    visibleWinnerCount: 5,
    hiddenDuplicateCount: 12,
    hasLoadMoreButton: false,
    hasLoadingItems: false,
  }
  assert.equal(
    formatCollapsedPagefindMessage('找到 17 个 7 的相关结果', '7', full5of17, 'zh'),
    '找到 5 个 7 的相关结果',
  )
  assert.equal(
    formatCollapsedPagefindMessage('找到 17 个 1 的相关结果', '1', full5of17, 'zh'),
    '找到 5 个 1 的相关结果',
  )
  assert.equal(
    formatCollapsedPagefindMessage('17 results for 7', '7', full5of17, 'en'),
    '5 results for 7',
  )
  assert.equal(
    formatCollapsedPagefindMessage('17 results for 1', '1', full5of17, 'en'),
    '5 results for 1',
  )

  // visibleWinnerCount === 1 uses singular template in English
  assert.equal(
    formatCollapsedPagefindMessage(
      '7 results for 7',
      '7',
      { visibleWinnerCount: 1, hiddenDuplicateCount: 6, hasLoadMoreButton: false, hasLoadingItems: false },
      'en',
    ),
    '1 result for 7',
  )

  // Literal placeholder queries never get double-replaced
  assert.equal(
    formatCollapsedPagefindMessage('7 results for [COUNT]', '[COUNT]', full5of7, 'en'),
    '5 results for [COUNT]',
  )
  assert.equal(
    formatCollapsedPagefindMessage('找到 7 个 [COUNT] 的相关结果', '[COUNT]', full5of7, 'zh'),
    '找到 5 个 [COUNT] 的相关结果',
  )
  assert.equal(
    formatCollapsedPagefindMessage('7 results for [SEARCH_TERM]', '[SEARCH_TERM]', full5of7, 'en'),
    '5 results for [SEARCH_TERM]',
  )

  // Configured custom translations override is respected via single-pass replacement
  assert.equal(
    formatCollapsedPagefindMessage('7 hits on 7', '7', full5of7, 'en', {
      many_results: '[COUNT] hits on [SEARCH_TERM]',
    }),
    '5 hits on 7',
  )
})
