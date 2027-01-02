import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMarkdownProcessor } from '@astrojs/markdown-remark'
import { parse } from 'node-html-parser'
import remarkDirective from 'remark-directive'
import { remarkContainerDirectives } from '../src/plugins/remark-container-directives.mjs'
import { remarkLeafDirectives } from '../src/plugins/remark-leaf-directives.mjs'

async function renderMarkdown(markdown: string): Promise<string> {
  const processor = await createMarkdownProcessor({
    remarkPlugins: [
      remarkDirective,
      remarkContainerDirectives,
      remarkLeafDirectives,
    ],
  })
  const { code } = await processor.render(markdown)
  return code
}

test('rejects or escapes all 8 injection payloads without attribute breakout, javascript: hrefs, or injected tags', async () => {
  const cases = [
    {
      name: 'github attribute breakout',
      markdown: '::github{repo="org/name&quot; data-canary=&quot;1"}',
    },
    {
      name: 'youtube attribute breakout',
      markdown: '::youtube{id="abc&quot; data-canary=&quot;1"}',
    },
    {
      name: 'bilibili attribute breakout',
      markdown: '::bilibili{id="BV123&quot; data-canary=&quot;1"}',
    },
    {
      name: 'tweet javascript URL',
      markdown: '::tweet{url="javascript:void(0)"}',
    },
    {
      name: 'codepen attribute breakout',
      markdown: '::codepen{url="https://codepen.io/u/pen/p&quot; data-canary=&quot;1"}',
    },
    {
      name: 'spotify attribute breakout',
      markdown: '::spotify{url="https://open.spotify.com/track/t&quot; data-canary=&quot;1"}',
    },
    {
      name: 'fold label HTML tag injection',
      markdown: ':::fold[Label &lt;span data-canary=&quot;1&quot;&gt;x&lt;/span&gt;]\nBody\n:::',
    },
    {
      name: 'note label HTML tag injection',
      markdown: ':::note[Title &lt;span data-canary=&quot;1&quot;&gt;x&lt;/span&gt;]\nBody\n:::',
    },
  ]

  for (const { name, markdown } of cases) {
    const html = await renderMarkdown(markdown)
    const root = parse(html)

    assert.equal(
      root.querySelector('[data-canary]'),
      null,
      `${name}: must not emit any element with data-canary attribute (got: ${html})`,
    )
    assert.equal(
      root.querySelector('a[href^="javascript:"]'),
      null,
      `${name}: must not emit javascript: href (got: ${html})`,
    )
    assert.equal(
      root.querySelector('span[data-canary]'),
      null,
      `${name}: must not inject raw span tags (got: ${html})`,
    )
  }

  // Verify fold and note still render escaped label text safely
  const foldHtml = await renderMarkdown(':::fold[Label &lt;span data-canary=&quot;1&quot;&gt;x&lt;/span&gt;]\nBody\n:::')
  const foldRoot = parse(foldHtml)
  const summary = foldRoot.querySelector('details > summary')
  assert.ok(summary, 'fold must render details > summary')
  assert.equal(summary.querySelector('span'), null, 'fold summary must not contain injected span element')
  assert.equal(foldHtml.includes('<span'), false, 'fold HTML must escape <span tag')
  assert.ok(summary.textContent.includes('Label <span data-canary='), 'fold summary must preserve label text')

  const noteHtml = await renderMarkdown(':::note[Title &lt;span data-canary=&quot;1&quot;&gt;x&lt;/span&gt;]\nBody\n:::')
  const noteRoot = parse(noteHtml)
  const titleSpan = noteRoot.querySelector('blockquote.admonition-note > span.admonition-title')
  assert.ok(titleSpan, 'note must render blockquote.admonition-note > span.admonition-title')
  assert.equal(titleSpan.querySelector('span'), null, 'note title must not contain injected span element')
  assert.equal(titleSpan.innerHTML.includes('<span'), false, 'note title HTML must escape <span tag')
  assert.ok(titleSpan.textContent.includes('Title <span data-canary='), 'note title must preserve title text')
})

test('ignores prototype property names on leaf and container directives', async () => {
  for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    const leafHtml = await renderMarkdown(`::${key}{repo="org/repo" id="dQw4w9WgXcQ" url="https://x.com/u/status/1"}`)
    assert.equal(parse(leafHtml).querySelector('a, iframe, lite-youtube'), null, `leaf ::${key} must not match a handler`)

    const containerHtml = await renderMarkdown(`:::${key}[Title]\nBody\n:::`)
    assert.equal(
      parse(containerHtml).querySelector(`blockquote.admonition-${key}`),
      null,
      `container :::${key} must not match an admonition type`,
    )
  }
})

test('rejects invalid schemes, hosts, and malformed IDs in leaf directives', async () => {
  const invalidCases = [
    '::github{repo="only-one-segment"}',
    '::github{repo="a/b/c"}',
    '::github{repo="../secret"}',
    '::github{repo="org/.."}',
    '::youtube{id="short"}',
    '::youtube{id="dQw4w9WgXcQ?autoplay=1"}',
    '::bilibili{id="av12345"}',
    '::bilibili{id="BV123"}',
    '::tweet{url="http://twitter.com/user/status/123"}',
    '::tweet{url="https://evil.com/x.com/user/status/123"}',
    '::codepen{url="http://codepen.io/user/pen/slug"}',
    '::codepen{url="https://evil.com/codepen.io/user/pen/slug"}',
    '::codepen{url="https://codepen.io/../pen/slug"}',
    '::spotify{url="http://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT"}',
    '::spotify{url="https://open.spotify.com/user/4cOdK2wGLETKBW3PvgPWqT"}',
    '::spotify{url="https://open.spotify.com/track/bad-id!"}',
  ]

  for (const markdown of invalidCases) {
    const html = await renderMarkdown(markdown)
    const root = parse(html)
    assert.equal(
      root.querySelector('a.gc-container, lite-youtube, iframe, blockquote.twitter-tweet'),
      null,
      `invalid directive must not render embed: ${markdown} (got: ${html})`,
    )
  }
})

test('renders valid leaf directives with preserved DOM structure, classes, SVG icons, and ARIA attributes', async () => {
  // GitHub
  const ghHtml = await renderMarkdown('::github{repo="lifeodyssey/astro-theme-shiori"}')
  const ghRoot = parse(ghHtml)
  const card = ghRoot.querySelector('a.no-heti.gc-container')
  assert.ok(card, 'github card anchor must render')
  assert.equal(card.getAttribute('href'), 'https://github.com/lifeodyssey/astro-theme-shiori')
  assert.equal(card.getAttribute('target'), '_blank')
  assert.equal(card.getAttribute('rel'), 'noopener noreferrer')
  assert.equal(card.getAttribute('data-repo'), 'lifeodyssey/astro-theme-shiori')
  assert.equal(card.querySelector('.gc-repo-title')?.textContent, 'lifeodyssey/astro-theme-shiori')
  assert.equal(card.querySelector('.gc-repo-title strong')?.textContent, 'astro-theme-shiori')
  assert.equal(card.querySelector('.gc-repo-description')?.textContent, 'Loading repository data...')
  assert.equal(card.querySelectorAll('svg').length, 4)
  const starsCount = card.querySelector('.gc-stars-count')
  const forksCount = card.querySelector('.gc-forks-count')
  const licenseInfo = card.querySelector('.gc-license-info')
  assert.equal(starsCount?.hasAttribute('aria-label'), false)
  assert.equal(forksCount?.hasAttribute('aria-label'), false)
  assert.equal(licenseInfo?.hasAttribute('aria-label'), false)
  const srOnlyLabels = card.querySelectorAll('.gc-info-bar > span.sr-only').map(el => el.textContent.trim())
  assert.deepEqual(srOnlyLabels, ['Stars:', 'Forks:', 'License:'])
  assert.equal(card.querySelector('.gc-info-bar')?.textContent.trim().replace(/\s+/g, ' '), 'Stars: -- Forks: -- License: --')

  // YouTube
  const ytHtml = await renderMarkdown('::youtube{id="dQw4w9WgXcQ"}')
  const ytEl = parse(ytHtml).querySelector('figure > lite-youtube')
  assert.ok(ytEl, 'youtube directive must render figure > lite-youtube')
  assert.equal(ytEl.getAttribute('videoid'), 'dQw4w9WgXcQ')

  // Bilibili
  const biliHtml = await renderMarkdown('::bilibili{id="BV1xx411c7mD"}')
  const biliIframe = parse(biliHtml).querySelector('figure > iframe.bilibili-player')
  assert.ok(biliIframe, 'bilibili directive must render figure > iframe.bilibili-player')
  assert.equal(
    biliIframe.getAttribute('src'),
    '//player.bilibili.com/player.html?isOutside=true&bvid=BV1xx411c7mD&p=1&autoplay=0&muted=0',
  )
  assert.equal(biliIframe.getAttribute('title'), 'Bilibili video player')
  assert.equal(biliIframe.hasAttribute('allowfullscreen'), true)
  assert.equal(biliIframe.getAttribute('loading'), 'lazy')

  // Tweet (x.com normalized to twitter.com)
  const tweetHtml = await renderMarkdown('::tweet{url="https://x.com/astrodotbuild/status/1234567890"}')
  const tweetQuote = parse(tweetHtml).querySelector('figure > blockquote.twitter-tweet')
  assert.ok(tweetQuote, 'tweet directive must render figure > blockquote.twitter-tweet')
  assert.equal(tweetQuote.getAttribute('data-dnt'), 'true')
  const tweetLink = tweetQuote.querySelector('a')
  assert.equal(
    tweetLink?.getAttribute('href'),
    'https://twitter.com/astrodotbuild/status/1234567890',
  )
  assert.equal(
    tweetLink?.textContent,
    'View post on X (https://twitter.com/astrodotbuild/status/1234567890)',
  )

  const multiTweetHtml = await renderMarkdown([
    '::tweet{url="https://x.com/astrodotbuild/status/111"}',
    '',
    '::tweet{url="https://x.com/astrodotbuild/status/222"}',
  ].join('\n'))
  const multiTweetLinks = parse(multiTweetHtml).querySelectorAll('blockquote.twitter-tweet > a')
  assert.equal(multiTweetLinks.length, 2)
  assert.notEqual(multiTweetLinks[0].textContent, multiTweetLinks[1].textContent)

  // CodePen
  const cpHtml = await renderMarkdown('::codepen{url="https://codepen.io/chriscoyier/pen/gfdDu?editors=1010"}')
  const cpIframe = parse(cpHtml).querySelector('figure > iframe.codepen-embed')
  assert.ok(cpIframe, 'codepen directive must render figure > iframe.codepen-embed')
  assert.equal(cpIframe.getAttribute('src'), 'https://codepen.io/chriscoyier/embed/gfdDu?default-tab=result')
  assert.equal(cpIframe.getAttribute('title'), 'CodePen Embed')
  assert.equal(cpIframe.getAttribute('loading'), 'lazy')

  // Spotify (track -> 152, album -> 352)
  const spTrackHtml = await renderMarkdown('::spotify{url="https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT?si=abc"}')
  const spTrackIframe = parse(spTrackHtml).querySelector('figure > iframe.spotify-embed')
  assert.ok(spTrackIframe, 'spotify track must render figure > iframe.spotify-embed')
  assert.equal(spTrackIframe.getAttribute('src'), 'https://open.spotify.com/embed/track/4cOdK2wGLETKBW3PvgPWqT')
  assert.equal(spTrackIframe.getAttribute('height'), '152')

  const spAlbumHtml = await renderMarkdown('::spotify{url="https://open.spotify.com/album/4cOdK2wGLETKBW3PvgPWqT"}')
  const spAlbumIframe = parse(spAlbumHtml).querySelector('figure > iframe.spotify-embed')
  assert.ok(spAlbumIframe, 'spotify album must render figure > iframe.spotify-embed')
  assert.equal(spAlbumIframe.getAttribute('height'), '352')
})

test('renders valid container directives (admonitions, fold, gallery, and GitHub-style callouts)', async () => {
  const defaultNoteHtml = await renderMarkdown(':::note\nHello\n:::')
  const defaultNote = parse(defaultNoteHtml).querySelector('blockquote.admonition-note')
  assert.ok(defaultNote)
  assert.equal(defaultNote.querySelector('span.admonition-title')?.textContent, 'NOTE')

  const customTipHtml = await renderMarkdown(':::tip[Custom & Safe Title]\nTip body\n:::')
  const customTip = parse(customTipHtml).querySelector('blockquote.admonition-tip')
  assert.ok(customTip)
  assert.equal(customTip.querySelector('span.admonition-title')?.textContent, 'Custom & Safe Title')

  const foldHtml = await renderMarkdown(':::fold[Details]\nHidden body\n:::')
  const details = parse(foldHtml).querySelector('details')
  assert.ok(details)
  assert.equal(details.querySelector('summary')?.textContent, 'Details')

  const ghAlertHtml = await renderMarkdown('> [!WARNING]\n> Watch out')
  const warning = parse(ghAlertHtml).querySelector('blockquote.admonition-warning')
  assert.ok(warning)
  assert.equal(warning.querySelector('span.admonition-title')?.textContent, 'WARNING')

  const galleryHtml = await renderMarkdown(':::gallery\n![a](https://example.com/a.png)\n:::')
  assert.ok(parse(galleryHtml).querySelector('div.gallery-container'))
})

test('renders valid :::lang container and :lang inline directives with normalized BCP 47 lang attributes', async () => {
  // Label syntax :::lang[ja]
  const jaBlockHtml = await renderMarkdown(':::lang[ja]\nこんにちは *世界*\n:::')
  const jaDiv = parse(jaBlockHtml).querySelector('div[lang="ja"]')
  assert.ok(jaDiv, `expected <div lang="ja"> (got: ${jaBlockHtml})`)
  assert.equal(jaDiv.querySelector('em')?.textContent, '世界')

  // Attribute syntax :::lang{lang="en"}
  const enAttrHtml = await renderMarkdown(':::lang{lang="en"}\nHello **world**.\n:::')
  const enDiv = parse(enAttrHtml).querySelector('div[lang="en"]')
  assert.ok(enDiv, `expected <div lang="en"> (got: ${enAttrHtml})`)
  assert.equal(enDiv.querySelector('strong')?.textContent, 'world')

  // Theme locale normalization (zh-tw -> zh-TW, zh-cn -> zh-CN, zh-hant-tw -> zh-Hant-TW)
  const zhTwHtml = await renderMarkdown(':::lang[zh-tw]\n繁體中文\n:::')
  assert.ok(parse(zhTwHtml).querySelector('div[lang="zh-TW"]'))

  const zhCnHtml = await renderMarkdown(':::lang[zh-cn]\n简体中文\n:::')
  assert.ok(parse(zhCnHtml).querySelector('div[lang="zh-CN"]'))

  const zhHantHtml = await renderMarkdown(':::lang[zh-hant-tw]\n台灣繁體\n:::')
  assert.ok(parse(zhHantHtml).querySelector('div[lang="zh-Hant-TW"]'))

  // Nested inside a blockquote
  const blockquoteHtml = await renderMarkdown([
    '> :::lang[ja]',
    '> 「子供の頃、天井の模様がおばけに見えたりしなかった？」',
    '>',
    '> 「だけど成長するにつれて、ただの模様にしかみえなくなって」',
    '> :::',
  ].join('\n'))
  const nestedDiv = parse(blockquoteHtml).querySelector('blockquote > div[lang="ja"]')
  assert.ok(nestedDiv, `expected blockquote > div[lang="ja"] (got: ${blockquoteHtml})`)
  assert.equal(nestedDiv.querySelectorAll('p').length, 2)

  // Inline :lang[text]{lang="ja"} with nested inline Markdown
  const inlineHtml = await renderMarkdown('Visited :lang[*京都*]{lang="ja"} and :lang[Taipei]{lang="zh-tw"} today.')
  const inlineRoot = parse(inlineHtml)
  const jaSpan = inlineRoot.querySelector('span[lang="ja"]')
  assert.ok(jaSpan, `expected <span lang="ja"> (got: ${inlineHtml})`)
  assert.equal(jaSpan.querySelector('em')?.textContent, '京都')
  const zhTwSpan = inlineRoot.querySelector('span[lang="zh-TW"]')
  assert.ok(zhTwSpan, `expected <span lang="zh-TW"> (got: ${inlineHtml})`)
  assert.equal(zhTwSpan.textContent, 'Taipei')
})

test('rejects invalid BCP 47 tags, prototype keys, and attribute-breakout payloads on :::lang and :lang directives', async () => {
  const cases = [
    { name: 'empty container label', markdown: ':::lang[]\nBody\n:::' },
    { name: 'missing container lang', markdown: ':::lang\nBody\n:::' },
    { name: 'invalid BCP 47 tag', markdown: ':::lang[english-invalid-tag!]\nBody\n:::' },
    { name: 'prototype key toString', markdown: ':::lang[toString]\nBody\n:::' },
    { name: 'prototype key constructor', markdown: ':::lang[constructor]\nBody\n:::' },
    { name: 'prototype key __proto__', markdown: ':::lang[__proto__]\nBody\n:::' },
    { name: 'container label attribute breakout', markdown: ':::lang[ja&quot; data-canary=&quot;1]\nBody\n:::' },
    { name: 'container attr attribute breakout', markdown: ':::lang{lang="ja&quot; data-canary=&quot;1"}\nBody\n:::' },
    { name: 'container label HTML injection', markdown: ':::lang[&lt;span data-canary=&quot;1&quot;&gt;ja&lt;/span&gt;]\nBody\n:::' },
    { name: 'inline missing lang', markdown: 'Hello :lang[world] today.' },
    { name: 'inline empty lang', markdown: 'Hello :lang[world]{lang=""} today.' },
    { name: 'inline invalid lang', markdown: 'Hello :lang[world]{lang="123-bad"} today.' },
    { name: 'inline prototype key', markdown: 'Hello :lang[world]{lang="hasOwnProperty"} today.' },
    { name: 'inline attribute breakout', markdown: 'Hello :lang[world]{lang="ja&quot; data-canary=&quot;1"} today.' },
  ]

  for (const { name, markdown } of cases) {
    const html = await renderMarkdown(markdown)
    const root = parse(html)
    assert.equal(root.querySelector('[lang]'), null, `${name}: must not emit lang attribute (got: ${html})`)
    assert.equal(root.querySelector('[data-canary]'), null, `${name}: must not emit data-canary attribute (got: ${html})`)
    assert.equal(root.querySelector('span[data-canary]'), null, `${name}: must not inject raw tags (got: ${html})`)
  }

  // Extra untrusted attributes on valid lang directives must be ignored
  const extraAttrBlock = await renderMarkdown(':::lang{lang="ja" data-canary="1" onclick="alert(1)"}\n本文\n:::')
  const extraBlockRoot = parse(extraAttrBlock)
  const validDiv = extraBlockRoot.querySelector('div[lang="ja"]')
  assert.ok(validDiv)
  assert.equal(validDiv.getAttribute('data-canary'), undefined)
  assert.equal(validDiv.getAttribute('onclick'), undefined)

  const extraAttrInline = await renderMarkdown('Read :lang[本文]{lang="ja" data-canary="1" onclick="alert(1)"} now.')
  const extraInlineRoot = parse(extraAttrInline)
  const validSpan = extraInlineRoot.querySelector('span[lang="ja"]')
  assert.ok(validSpan)
  assert.equal(validSpan.getAttribute('data-canary'), undefined)
  assert.equal(validSpan.getAttribute('onclick'), undefined)

  // Prototype property names on inline text directives must be ignored
  for (const key of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
    const textHtml = await renderMarkdown(`Text :${key}[body]{lang="ja"} end.`)
    assert.equal(parse(textHtml).querySelector('[lang]'), null, `inline :${key} must not emit lang attribute`)
  }
})
