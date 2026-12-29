import type { AstroConfig } from 'astro'
import type { Buffer } from 'node:buffer'
import assert from 'node:assert/strict'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { unified } from '@astrojs/markdown-remark'
import { parse } from 'node-html-parser'
import remarkDirective from 'remark-directive'
import sharp from 'sharp'
import retypeset from '../integration.ts'
import { rehypeImageProcessor } from '../src/plugins/rehype-image-processor.mjs'
import { remarkContainerDirectives } from '../src/plugins/remark-container-directives.mjs'
import {
  classifyImageSource,
  createImageDimensionsResolver,
  DEFAULT_IMAGE_DIMENSIONS_CACHE,
  DEFAULT_REMOTE_CACHE_TTL_MS,
  isPrivateOrReservedIp,
  parseImageDimensionsFromBuffer,
  resolveImageDimensionsConfig,
  validateRemoteImageUrl,
} from '../src/utils/image-dimensions.mjs'

const PUBLIC_DNS_LOOKUP = async () => [{ address: '93.184.216.34', family: 4 }]

async function renderMarkdown(markdown: string) {
  const factory = unified({
    remarkPlugins: [remarkDirective, remarkContainerDirectives],
    rehypePlugins: [rehypeImageProcessor],
  })
  const renderer = await factory.createRenderer({})
  const result = await renderer.render(markdown)
  return parse(result.code)
}

test('renders standard image with alt text without figure or figcaption and sets LCP lead attributes', async () => {
  const doc = await renderMarkdown('![Architecture diagram](https://example.com/arch.png)')
  const img = doc.querySelector('img')
  assert.ok(img, 'should render an <img> element')
  assert.equal(img.getAttribute('alt'), 'Architecture diagram')
  assert.equal(img.getAttribute('title'), undefined)
  assert.equal(img.getAttribute('loading'), 'eager')
  assert.equal(img.getAttribute('fetchpriority'), 'high')
  assert.equal(img.getAttribute('decoding'), 'async')
  assert.equal(doc.querySelector('figure'), null, 'should not wrap uncaptioned image in <figure>')
  assert.equal(doc.querySelector('figcaption'), null, 'should not render <figcaption> from alt text')
})

test('renders figure and figcaption from markdown title, removes title attribute, and sets LCP lead attributes', async () => {
  const doc = await renderMarkdown('![Architecture diagram](https://example.com/arch.png "Figure 1: System architecture")')
  const figure = doc.querySelector('figure')
  const img = figure?.querySelector('img')
  const figcaption = figure?.querySelector('figcaption')

  assert.ok(figure, 'should wrap captioned image in <figure>')
  assert.ok(img, 'should render <img> inside <figure>')
  assert.equal(img.getAttribute('alt'), 'Architecture diagram')
  assert.equal(img.getAttribute('title'), undefined, 'should remove title attribute from <img> to avoid duplicate tooltip')
  assert.equal(img.getAttribute('loading'), 'eager')
  assert.equal(img.getAttribute('fetchpriority'), 'high')
  assert.equal(img.getAttribute('decoding'), 'async')
  assert.ok(figcaption, 'should render <figcaption> from title')
  assert.equal(figcaption.textContent, 'Figure 1: System architecture')
})

test('strips leading underscore from legacy alt attributes without rendering figcaption', async () => {
  const doc = await renderMarkdown('![_Legacy uncaptioned image](https://example.com/legacy.png)')
  const img = doc.querySelector('img')
  assert.ok(img)
  assert.equal(img.getAttribute('alt'), 'Legacy uncaptioned image')
  assert.equal(doc.querySelector('figure'), null)
  assert.equal(doc.querySelector('figcaption'), null)
})

test('strips leading underscore from legacy alt attributes even when title caption is present or image is inline', async () => {
  const captionedDoc = await renderMarkdown('![_Workflow diagram](https://example.com/flow.png "Agent workflow")')
  const captionedImg = captionedDoc.querySelector('figure > img')
  assert.equal(captionedImg?.getAttribute('alt'), 'Workflow diagram')
  assert.equal(captionedImg?.getAttribute('title'), undefined)
  assert.equal(captionedDoc.querySelector('figure > figcaption')?.textContent, 'Agent workflow')

  const inlineDoc = await renderMarkdown('Inline icon ![_Status icon](https://example.com/icon.png) in text.')
  assert.equal(inlineDoc.querySelector('img')?.getAttribute('alt'), 'Status icon')
  assert.equal(inlineDoc.querySelector('figcaption'), null)

  const multiDoc = await renderMarkdown('![_First](https://example.com/1.png) ![_Second](https://example.com/2.png)')
  const imgs = multiDoc.querySelectorAll('img')
  assert.equal(imgs.length, 2)
  assert.equal(imgs[0].getAttribute('alt'), 'First')
  assert.equal(imgs[1].getAttribute('alt'), 'Second')
})

test('handles decorative empty-alt images and whitespace-only titles cleanly', async () => {
  const decorativeDoc = await renderMarkdown('![](https://example.com/divider.svg)')
  const decorativeImg = decorativeDoc.querySelector('img')
  assert.equal(decorativeImg?.getAttribute('alt'), '')
  assert.equal(decorativeDoc.querySelector('figure'), null)
  assert.equal(decorativeDoc.querySelector('figcaption'), null)

  const blankTitleDoc = await renderMarkdown('![Diagram](https://example.com/diagram.png "   ")')
  const blankTitleImg = blankTitleDoc.querySelector('img')
  assert.equal(blankTitleImg?.getAttribute('alt'), 'Diagram')
  assert.equal(blankTitleImg?.getAttribute('title'), undefined)
  assert.equal(blankTitleDoc.querySelector('figure'), null)
  assert.equal(blankTitleDoc.querySelector('figcaption'), null)
})

test('multi-image post prioritizes only the first image and lazily loads subsequent images including unwrapped multi-image paragraphs', async () => {
  const root = await renderMarkdown([
    '![First](https://example.com/1.jpg "Lead caption")',
    '',
    '![_Second](https://example.com/2.jpg)',
    '',
    '![Third](https://example.com/3.jpg) ![Fourth](https://example.com/4.jpg)',
  ].join('\n'))

  const imgs = root.querySelectorAll('img')
  assert.equal(imgs.length, 4)

  // First image: lead image wrapped in figure because of title caption
  assert.equal(imgs[0].getAttribute('loading'), 'eager')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'high')
  assert.equal(imgs[0].getAttribute('decoding'), 'async')
  assert.equal(imgs[0].parentNode?.tagName, 'FIGURE')

  // Second image: legacy underscore stripped, stays in paragraph, lazy + async
  assert.equal(imgs[1].getAttribute('alt'), 'Second')
  assert.equal(imgs[1].getAttribute('loading'), 'lazy')
  assert.equal(imgs[1].getAttribute('fetchpriority'), undefined)
  assert.equal(imgs[1].getAttribute('decoding'), 'async')
  assert.equal(imgs[1].parentNode?.tagName, 'P')

  // Third and fourth images: multi-image paragraph unwrapped, both lazy + async
  for (const img of [imgs[2], imgs[3]]) {
    assert.equal(img.getAttribute('loading'), 'lazy')
    assert.equal(img.getAttribute('fetchpriority'), undefined)
    assert.equal(img.getAttribute('decoding'), 'async')
    assert.notEqual(img.parentNode?.tagName, 'P')
  }
})

test('gallery blocks preserve figure.gallery-item structure, caption only from title, and apply LCP-aware attributes', async () => {
  const root = await renderMarkdown([
    ':::gallery',
    '![First photo](https://example.com/g1.jpg)',
    '![Second photo](https://example.com/g2.jpg "Kyoto street view")',
    ':::',
    '',
    '![After gallery](https://example.com/after.jpg)',
  ].join('\n'))

  const gallery = root.querySelector('div.gallery-container')
  assert.ok(gallery, 'gallery-container should be preserved')
  const galleryItems = gallery.querySelectorAll('figure.gallery-item')
  assert.equal(galleryItems.length, 2)
  assert.equal(galleryItems[0].querySelector('img')?.getAttribute('alt'), 'First photo')
  assert.equal(galleryItems[0].querySelector('figcaption'), null)
  assert.equal(galleryItems[1].querySelector('img')?.getAttribute('alt'), 'Second photo')
  assert.equal(galleryItems[1].querySelector('img')?.getAttribute('title'), undefined)
  assert.equal(galleryItems[1].querySelector('figcaption')?.textContent, 'Kyoto street view')

  const imgs = root.querySelectorAll('img')
  assert.equal(imgs.length, 3)

  assert.equal(imgs[0].getAttribute('loading'), 'eager')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'high')
  assert.equal(imgs[0].getAttribute('decoding'), 'async')

  for (const img of [imgs[1], imgs[2]]) {
    assert.equal(img.getAttribute('loading'), 'lazy')
    assert.equal(img.getAttribute('fetchpriority'), undefined)
    assert.equal(img.getAttribute('decoding'), 'async')
  }
})

test('nested container images (lists, blockquotes, tables, mixed-content paragraphs) receive LCP-aware attributes', async () => {
  const root = await renderMarkdown([
    '- List item with ![List img](https://example.com/list.jpg)',
    '',
    '> Blockquote with ![Quote img](https://example.com/quote.jpg)',
    '',
    '| Col |',
    '| --- |',
    '| ![Table img](https://example.com/table.jpg) |',
    '',
    'Inline text with ![Mixed img](https://example.com/mixed.jpg) inside a paragraph.',
  ].join('\n'))

  const imgs = root.querySelectorAll('img')
  assert.equal(imgs.length, 4)

  assert.equal(imgs[0].getAttribute('src'), 'https://example.com/list.jpg')
  assert.equal(imgs[0].getAttribute('loading'), 'eager')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'high')
  assert.equal(imgs[0].getAttribute('decoding'), 'async')

  for (const img of imgs.slice(1)) {
    assert.equal(img.getAttribute('loading'), 'lazy')
    assert.equal(img.getAttribute('fetchpriority'), undefined)
    assert.equal(img.getAttribute('decoding'), 'async')
  }
})

test('preserves explicit loading, decoding, and fetchpriority overrides on raw HTML images and fills missing defaults', async () => {
  const root = await renderMarkdown([
    '<!-- <img src="https://example.com/commented.jpg" alt="ignored" /> -->',
    '',
    '<figure>',
    '  <img src="https://example.com/raw-lead.jpg" alt="Raw lead" loading="lazy" fetchpriority="low" />',
    '  <figcaption>Custom figure</figcaption>',
    '</figure>',
    '',
    '<img src="https://example.com/raw-second.jpg" alt="Raw second" decoding="sync" />',
    '',
    '![Third markdown](https://example.com/third.jpg)',
  ].join('\n'))

  const imgs = root.querySelectorAll('img')
  assert.equal(imgs.length, 3)

  assert.equal(imgs[0].getAttribute('src'), 'https://example.com/raw-lead.jpg')
  assert.equal(imgs[0].getAttribute('loading'), 'lazy')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'low')
  assert.equal(imgs[0].getAttribute('decoding'), 'async')

  assert.equal(imgs[1].getAttribute('src'), 'https://example.com/raw-second.jpg')
  assert.equal(imgs[1].getAttribute('loading'), 'lazy')
  assert.equal(imgs[1].getAttribute('fetchpriority'), undefined)
  assert.equal(imgs[1].getAttribute('decoding'), 'sync')

  assert.equal(imgs[2].getAttribute('src'), 'https://example.com/third.jpg')
  assert.equal(imgs[2].getAttribute('loading'), 'lazy')
  assert.equal(imgs[2].getAttribute('fetchpriority'), undefined)
  assert.equal(imgs[2].getAttribute('decoding'), 'async')
})

test('preserves existing HAST element overrides including camelCase fetchPriority', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'p',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'img',
            properties: {
              src: 'https://example.com/hast-lead.jpg',
              alt: '_Lead',
              fetchPriority: 'low',
              decoding: 'sync',
            },
            children: [],
          },
        ],
      },
      {
        type: 'element',
        tagName: 'p',
        properties: {},
        children: [
          {
            type: 'element',
            tagName: 'img',
            properties: {
              src: 'https://example.com/hast-second.jpg',
              alt: '_Second',
              loading: 'eager',
            },
            children: [],
          },
        ],
      },
    ],
  }

  rehypeImageProcessor()(tree)

  const leadProps = tree.children[0].children[0].properties as Record<string, string | undefined>
  assert.equal(leadProps.alt, 'Lead')
  assert.equal(leadProps.loading, 'eager')
  assert.equal(leadProps.fetchPriority, 'low')
  assert.equal(leadProps.fetchpriority, undefined)
  assert.equal(leadProps.decoding, 'sync')

  const secondProps = tree.children[1].children[0].properties as Record<string, string | undefined>
  assert.equal(secondProps.alt, 'Second')
  assert.equal(secondProps.loading, 'eager')
  assert.equal(secondProps.fetchpriority, undefined)
  assert.equal(secondProps.decoding, 'async')
})

async function renderMarkdownWithOptions(
  markdown: string,
  pluginOptions: Record<string, unknown>,
  fileURL?: URL,
) {
  const factory = unified({
    remarkPlugins: [remarkDirective, remarkContainerDirectives],
    rehypePlugins: [[rehypeImageProcessor, pluginOptions]],
  })
  const renderer = await factory.createRenderer({})
  const result = await renderer.render(markdown, fileURL ? { fileURL } : undefined)
  return parse(result.code)
}

async function makePngBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 64, g: 128, b: 192 } },
  }).png().toBuffer()
}

async function makeJpegBuffer(width: number, height: number, orientation?: number): Promise<Buffer> {
  let pipeline = sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 100, b: 50 } },
  })
  if (orientation !== undefined) {
    pipeline = pipeline.withMetadata({ orientation })
  }
  return pipeline.jpeg().toBuffer()
}

async function makeWebpBuffer(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 20, g: 160, b: 90 } },
  }).webp().toBuffer()
}

test('resolveImageDimensionsConfig applies env > option > default precedence and defaults remote to false', () => {
  const projectRoot = '/workspace/blog'

  const defaults = resolveImageDimensionsConfig({ env: {}, option: undefined, projectRoot })
  assert.equal(defaults.enabled, true)
  assert.equal(defaults.remote, false, 'remote probing must be opt-in (default false)')
  assert.equal(defaults.cachePath, resolve(projectRoot, DEFAULT_IMAGE_DIMENSIONS_CACHE))
  assert.equal(defaults.cacheTtlMs, DEFAULT_REMOTE_CACHE_TTL_MS)

  const disabledOption = resolveImageDimensionsConfig({ env: {}, option: false, projectRoot })
  assert.equal(disabledOption.enabled, false)

  const customOption = resolveImageDimensionsConfig({
    env: {},
    option: { cachePath: '.cache/dims.json', remote: true, timeoutMs: 2500, concurrency: 4, cacheTtlMs: 60_000 },
    projectRoot,
  })
  assert.equal(customOption.enabled, true)
  assert.equal(customOption.remote, true)
  assert.equal(customOption.cachePath, resolve(projectRoot, '.cache/dims.json'))
  assert.equal(customOption.timeoutMs, 2500)
  assert.equal(customOption.concurrency, 4)
  assert.equal(customOption.cacheTtlMs, 60_000)

  const envOptIn = resolveImageDimensionsConfig({
    env: {
      RETYPESET_IMAGE_DIMENSIONS_REMOTE: 'true',
      RETYPESET_IMAGE_DIMENSIONS_CACHE_TTL_MS: '120000',
    },
    option: { remote: false, cacheTtlMs: 60_000 },
    projectRoot,
  })
  assert.equal(envOptIn.remote, true)
  assert.equal(envOptIn.cacheTtlMs, 120_000)

  const envOffline = resolveImageDimensionsConfig({
    env: {
      RETYPESET_IMAGE_DIMENSIONS_CACHE: 'custom/dims.json',
      RETYPESET_IMAGE_DIMENSIONS_OFFLINE: '1',
      RETYPESET_IMAGE_DIMENSIONS_REMOTE: 'true',
    },
    option: { remote: true },
    projectRoot,
  })
  assert.equal(envOffline.remote, false)
  assert.equal(envOffline.cachePath, resolve(projectRoot, 'custom/dims.json'))

  const envDisabled = resolveImageDimensionsConfig({
    env: {
      RETYPESET_IMAGE_DIMENSIONS: '0',
      RETYPESET_IMAGE_DIMENSIONS_CACHE: 'false',
    },
    option: true,
    projectRoot,
  })
  assert.equal(envDisabled.enabled, false)
  assert.equal(envDisabled.cachePath, false)
})

test('classifyImageSource skips non-HTTP schemes, Windows drive paths, and empty values', () => {
  for (const skipped of [
    '',
    '   ',
    'data:image/png;base64,iVBORw0KGgo=',
    'file:///Users/test/photo.png',
    'C:\\Users\\test\\photo.jpg',
    'i:legacy/pic.png',
    'blob:https://example.com/123',
    '//cdn.example.com/protocol-relative.png',
  ]) {
    assert.deepEqual(classifyImageSource(skipped), { type: 'skip' }, `should skip "${skipped}"`)
  }

  assert.deepEqual(
    classifyImageSource('https://img.zhenjia.dev/a.jpg?w=1&amp;h=2'),
    { type: 'remote', url: 'https://img.zhenjia.dev/a.jpg?w=1&h=2' },
  )
  assert.deepEqual(
    classifyImageSource('/images/photo%201.png?v=1#top'),
    { type: 'local', path: '/images/photo 1.png' },
  )
  assert.deepEqual(
    classifyImageSource('./diagram.webp'),
    { type: 'local', path: './diagram.webp' },
  )
})

test('resolves local images via sharp (public/ and relative to markdown file) and swaps EXIF-rotated dimensions', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'retypeset-img-local-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const publicDir = join(root, 'public')
  const postDir = join(root, 'content/posts/sample')
  await Promise.all([
    mkdir(join(publicDir, 'images'), { recursive: true }),
    mkdir(postDir, { recursive: true }),
  ])

  const [publicPng, rotatedJpeg] = await Promise.all([
    makePngBuffer(640, 360),
    makeJpegBuffer(200, 100, 6), // EXIF orientation 6 rotates 90 deg -> displayed 100x200
  ])
  await Promise.all([
    writeFile(join(publicDir, 'images/hero.png'), publicPng),
    writeFile(join(postDir, 'rotated.jpg'), rotatedJpeg),
  ])

  const cachePath = join(root, '.astro/image-dimensions.json')
  const resolver = createImageDimensionsResolver({
    projectRoot: root,
    publicDir,
    cachePath,
    remote: false,
  })

  const mdFile = join(postDir, 'index.md')
  const doc = await renderMarkdownWithOptions(
    [
      '![Public hero](/images/hero.png)',
      '',
      '![Rotated photo](./rotated.jpg)',
      '',
      '<img src="./rotated.jpg" alt="Rotated raw HTML" />',
    ].join('\n'),
    { resolveDimensions: true, resolver },
    pathToFileURL(mdFile),
  )

  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 3)
  assert.equal(imgs[0].getAttribute('width'), '640')
  assert.equal(imgs[0].getAttribute('height'), '360')
  assert.equal(imgs[0].getAttribute('loading'), 'eager')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'high')

  // @astrojs/markdown-remark serializes relative markdown images into __ASTRO_IMAGE_ JSON
  const astroImageAttr = imgs[1].getAttribute('ASTRO_IMAGE_') ?? imgs[1].getAttribute('__ASTRO_IMAGE_')
  assert.ok(astroImageAttr, 'relative markdown image should carry __ASTRO_IMAGE_ payload')
  const astroImagePayload = JSON.parse(astroImageAttr) as { width?: number, height?: number, loading?: string }
  assert.equal(astroImagePayload.width, 100)
  assert.equal(astroImagePayload.height, 200)
  assert.equal(astroImagePayload.loading, 'lazy')

  // Raw HTML relative image receives direct width/height attributes
  assert.equal(imgs[2].getAttribute('width'), '100')
  assert.equal(imgs[2].getAttribute('height'), '200')
  assert.equal(imgs[2].getAttribute('loading'), 'lazy')

  // Shared resolver must not flush per file; cache is written once on explicit flush()
  await assert.rejects(readFile(cachePath, 'utf8'), 'shared resolver must not write cache before build flush')
  assert.equal(await resolver.flush(), true)

  const persisted = JSON.parse(await readFile(cachePath, 'utf8'))
  assert.equal(persisted['local:public/images/hero.png']?.width, 640)
  assert.equal(persisted['local:public/images/hero.png']?.height, 360)
  assert.equal(persisted['local:content/posts/sample/rotated.jpg']?.width, 100)
  assert.equal(persisted['local:content/posts/sample/rotated.jpg']?.height, 200)
})

test('resolves mocked remote images from streaming headers without downloading multi-MB bodies, with concurrency cap and deduplication', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'retypeset-img-remote-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const [pngBuf, exifJpegBuf, webpBuf] = await Promise.all([
    makePngBuffer(1200, 800),
    makeJpegBuffer(400, 300, 8), // orientation 8 -> displayed 300x400
    makeWebpBuffer(512, 256),
  ])

  // Verify header parser handles all three formats directly
  assert.deepEqual(parseImageDimensionsFromBuffer(pngBuf), { width: 1200, height: 800 })
  assert.deepEqual(parseImageDimensionsFromBuffer(exifJpegBuf), { width: 300, height: 400 })
  assert.deepEqual(parseImageDimensionsFromBuffer(webpBuf), { width: 512, height: 256 })

  let activeRequests = 0
  let maxConcurrentRequests = 0
  let streamedChunksSent = 0
  const requestCounts = new Map<string, number>()

  const mockFetch = async (url: string) => {
    requestCounts.set(url, (requestCounts.get(url) ?? 0) + 1)
    activeRequests += 1
    maxConcurrentRequests = Math.max(maxConcurrentRequests, activeRequests)
    await new Promise(resolveDelay => setTimeout(resolveDelay, 15))

    try {
      if (url.endsWith('/huge.png')) {
        // Stream PNG header first, then 5MB of trailing chunks that should never be read
        const body = new ReadableStream({
          start(controller) {
            streamedChunksSent += 1
            controller.enqueue(new Uint8Array(pngBuf.subarray(0, 64)))
          },
          pull(controller) {
            streamedChunksSent += 1
            if (streamedChunksSent > 80) {
              controller.close()
              return
            }
            controller.enqueue(new Uint8Array(64 * 1024))
          },
        })
        return new Response(body, { status: 200, headers: { 'content-type': 'image/png' } })
      }
      if (url.endsWith('/exif.jpg')) {
        return new Response(new Uint8Array(exifJpegBuf), { status: 200, headers: { 'content-type': 'image/jpeg' } })
      }
      return new Response(new Uint8Array(webpBuf), { status: 200, headers: { 'content-type': 'image/webp' } })
    }
    finally {
      activeRequests -= 1
    }
  }

  const cachePath = join(root, '.astro/image-dimensions.json')
  let clock = 1_700_000_000_000
  const resolver = createImageDimensionsResolver({
    projectRoot: root,
    cachePath,
    remote: true,
    concurrency: 2,
    timeoutMs: 2000,
    cacheTtlMs: 10_000,
    fetch: mockFetch as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
    now: () => clock,
  })

  const md = [
    '![Huge PNG](https://img.example.test/huge.png)',
    '',
    '![Duplicate Huge PNG](https://img.example.test/huge.png)',
    '',
    '![EXIF JPEG](https://img.example.test/exif.jpg)',
    '',
    '![WebP 1](https://img.example.test/w1.webp)',
    '',
    '![WebP 2](https://img.example.test/w2.webp)',
  ].join('\n')

  const doc = await renderMarkdownWithOptions(md, { resolveDimensions: true, resolver })
  await resolver.flush()
  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 5)
  assert.equal(imgs[0].getAttribute('width'), '1200')
  assert.equal(imgs[0].getAttribute('height'), '800')
  assert.equal(imgs[1].getAttribute('width'), '1200')
  assert.equal(imgs[1].getAttribute('height'), '800')
  assert.equal(imgs[2].getAttribute('width'), '300')
  assert.equal(imgs[2].getAttribute('height'), '400')
  assert.equal(imgs[3].getAttribute('width'), '512')
  assert.equal(imgs[3].getAttribute('height'), '256')
  assert.equal(imgs[4].getAttribute('width'), '512')
  assert.equal(imgs[4].getAttribute('height'), '256')

  assert.equal(requestCounts.get('https://img.example.test/huge.png'), 1, 'duplicate URL must be deduplicated')
  assert.ok(maxConcurrentRequests <= 2, `concurrency cap of 2 exceeded (observed ${maxConcurrentRequests})`)
  assert.ok(streamedChunksSent <= 3, `streaming should cancel immediately after PNG header (sent ${streamedChunksSent} chunks)`)

  // Warm cache hit in a new resolver instance with default remote: false (offline mode)
  const offlineResolver = createImageDimensionsResolver({
    projectRoot: root,
    cachePath,
    cacheTtlMs: 10_000,
    now: () => clock + 5_000,
    fetch: (() => {
      throw new Error('fetch must not be called on cache hit or when remote is false')
    }) as unknown as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
  })

  const warmDoc = await renderMarkdownWithOptions(
    '![Cached](https://img.example.test/huge.png)\n\n![Uncached](https://img.example.test/uncached.png)',
    { resolveDimensions: true, resolver: offlineResolver },
  )
  const warmImgs = warmDoc.querySelectorAll('img')
  assert.equal(warmImgs[0].getAttribute('width'), '1200')
  assert.equal(warmImgs[0].getAttribute('height'), '800')
  assert.equal(warmImgs[1].getAttribute('width'), undefined)
  assert.equal(warmImgs[1].getAttribute('height'), undefined)
  assert.equal(offlineResolver.getStats().hits, 1)

  // Cache TTL expiration: advancing past cacheTtlMs expires cached entry
  clock += 20_000
  const expiredOfflineResolver = createImageDimensionsResolver({
    projectRoot: root,
    cachePath,
    cacheTtlMs: 10_000,
    now: () => clock,
    fetch: (() => {
      throw new Error('fetch must not be called when remote is false even after TTL expiry')
    }) as unknown as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
  })
  const expiredDoc = await renderMarkdownWithOptions(
    '![Expired](https://img.example.test/huge.png)',
    { resolveDimensions: true, resolver: expiredOfflineResolver },
  )
  assert.equal(expiredDoc.querySelector('img')?.getAttribute('width'), undefined)
  assert.equal(expiredOfflineResolver.getStats().hits, 0)
  assert.equal(expiredOfflineResolver.getStats().misses, 1)

  let refreshFetches = 0
  const refreshedPng = await makePngBuffer(600, 300)
  const refreshResolver = createImageDimensionsResolver({
    projectRoot: root,
    cachePath,
    remote: true,
    cacheTtlMs: 10_000,
    now: () => clock,
    fetch: (async () => {
      refreshFetches += 1
      return new Response(new Uint8Array(refreshedPng), { status: 200, headers: { 'content-type': 'image/png' } })
    }) as unknown as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
  })
  const refreshedDoc = await renderMarkdownWithOptions(
    '![Refreshed](https://img.example.test/huge.png)',
    { resolveDimensions: true, resolver: refreshResolver },
  )
  assert.equal(refreshFetches, 1, 'expired remote cache entry should re-probe when remote: true')
  assert.equal(refreshedDoc.querySelector('img')?.getAttribute('width'), '600')
  assert.equal(refreshedDoc.querySelector('img')?.getAttribute('height'), '300')
})

test('injects dimensions on raw HTML <img> tags, preserves explicit width/height, and skips non-numeric present dimensions', async () => {
  const pngBuf = await makePngBuffer(800, 400)
  let fetchCalls = 0
  const resolver = createImageDimensionsResolver({
    cachePath: false,
    remote: true,
    fetch: (async () => {
      fetchCalls += 1
      return new Response(new Uint8Array(pngBuf), { status: 200 })
    }) as unknown as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
  })

  const doc = await renderMarkdownWithOptions(
    [
      '<!-- <img src="https://img.example.test/commented.png" alt="ignored" /> -->',
      '',
      '<figure><img src="https://img.example.test/raw-missing.png" alt="Raw missing" /></figure>',
      '',
      '<img src="https://img.example.test/both-explicit.png" width="320" height="240" alt="Both explicit" />',
      '',
      '<img src="https://img.example.test/only-width.png" width="400" alt="Only width" />',
      '',
      '<img src="https://img.example.test/only-height.png" height="200" alt="Only height" />',
      '',
      '<img src="https://img.example.test/percent-width.png" width="100%" alt="Percent width" />',
      '',
      '<img src="https://img.example.test/auto-height.png" height="auto" alt="Auto height" />',
    ].join('\n'),
    { resolveDimensions: true, resolver },
  )

  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 6)

  // Missing both -> inject intrinsic 800x400
  assert.equal(imgs[0].getAttribute('width'), '800')
  assert.equal(imgs[0].getAttribute('height'), '400')
  assert.equal(imgs[0].getAttribute('loading'), 'eager')
  assert.equal(imgs[0].getAttribute('fetchpriority'), 'high')

  // Both explicit -> preserved untouched and never fetched
  assert.equal(imgs[1].getAttribute('width'), '320')
  assert.equal(imgs[1].getAttribute('height'), '240')

  // Only width=400 -> preserves width=400 and injects proportional height=200
  assert.equal(imgs[2].getAttribute('width'), '400')
  assert.equal(imgs[2].getAttribute('height'), '200')

  // Only height=200 -> preserves height=200 and injects proportional width=400
  assert.equal(imgs[3].getAttribute('width'), '400')
  assert.equal(imgs[3].getAttribute('height'), '200')

  // Non-numeric width/height -> must skip injecting opposite dimension (and never fetch)
  assert.equal(imgs[4].getAttribute('width'), '100%')
  assert.equal(imgs[4].getAttribute('height'), undefined)
  assert.equal(imgs[5].getAttribute('width'), undefined)
  assert.equal(imgs[5].getAttribute('height'), 'auto')

  // Commented-out, both-explicit, and non-numeric dimension images must not trigger fetches
  assert.equal(fetchCalls, 3)
})

test('SSRF guard blocks private/reserved IPs, internal hostnames, private DNS records, and unsafe redirects', async () => {
  for (const blockedIp of [
    '127.0.0.1',
    '10.0.0.1',
    '172.16.0.1',
    '192.168.1.10',
    '169.254.169.254',
    '100.64.0.1',
    '0.0.0.0',
    '224.0.0.1',
    '::1',
    '::',
    'fc00::1',
    'fd12:3456::1',
    'fe80::1',
    '::ffff:127.0.0.1',
    '::ffff:169.254.169.254',
    '::ffff:a9fe:a9fe',
  ]) {
    assert.equal(isPrivateOrReservedIp(blockedIp), true, `expected ${blockedIp} to be classified private/reserved`)
  }

  for (const publicIp of ['93.184.216.34', '1.1.1.1', '2606:2800:220:1:248:1893:25c8:1946']) {
    assert.equal(isPrivateOrReservedIp(publicIp), false, `expected ${publicIp} to be public`)
  }

  assert.equal((await validateRemoteImageUrl('http://localhost/a.png', PUBLIC_DNS_LOOKUP as never)).ok, false)
  assert.equal((await validateRemoteImageUrl('http://metadata.google.internal/a.png', PUBLIC_DNS_LOOKUP as never)).ok, false)
  assert.equal((await validateRemoteImageUrl('https://user:pass@img.example.test/a.png', PUBLIC_DNS_LOOKUP as never)).ok, false)

  const pngBuf = await makePngBuffer(640, 320)
  const fetchedUrls: string[] = []
  const warnings: string[] = []

  const mockLookup = async (host: string) => {
    if (host === 'rebinding.example.test') {
      return [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ]
    }
    return [{ address: '93.184.216.34', family: 4 }]
  }

  const mockFetch = async (url: string) => {
    fetchedUrls.push(url)
    if (url === 'https://img.example.test/redir-private.png') {
      return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } })
    }
    if (url === 'https://img.example.test/redir-loop.png') {
      return new Response(null, { status: 302, headers: { location: 'https://img.example.test/redir-loop.png' } })
    }
    if (url === 'https://img.example.test/redir-public.png') {
      return new Response(null, { status: 301, headers: { location: 'https://cdn.example.test/final.png' } })
    }
    if (url === 'https://cdn.example.test/final.png') {
      return new Response(new Uint8Array(pngBuf), { status: 200, headers: { 'content-type': 'image/png' } })
    }
    return new Response('unexpected', { status: 500 })
  }

  const resolver = createImageDimensionsResolver({
    cachePath: false,
    remote: true,
    maxRedirects: 2,
    fetch: mockFetch as typeof globalThis.fetch,
    lookup: mockLookup as never,
    warn: msg => warnings.push(msg),
  })

  const doc = await renderMarkdownWithOptions(
    [
      '![Metadata IP](http://169.254.169.254/latest/meta-data/)',
      '',
      '![Loopback IPv6](http://[::1]/secret.png)',
      '',
      '![Private DNS](https://rebinding.example.test/pic.png)',
      '',
      '![Unsafe redirect](https://img.example.test/redir-private.png)',
      '',
      '![Redirect loop](https://img.example.test/redir-loop.png)',
      '',
      '![Safe redirect](https://img.example.test/redir-public.png)',
    ].join('\n'),
    { resolveDimensions: true, resolver },
  )

  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 6)
  for (const img of imgs.slice(0, 5)) {
    assert.equal(img.getAttribute('width'), undefined)
    assert.equal(img.getAttribute('height'), undefined)
  }
  assert.equal(imgs[5].getAttribute('width'), '640')
  assert.equal(imgs[5].getAttribute('height'), '320')

  assert.ok(!fetchedUrls.some(u => u.includes('169.254.169.254')), 'must never fetch private/metadata IP')
  assert.ok(!fetchedUrls.some(u => u.includes('[::1]')), 'must never fetch loopback IPv6')
  assert.ok(!fetchedUrls.some(u => u.includes('rebinding.example.test')), 'must never fetch host resolving to private IP')
  assert.ok(warnings.some(w => w.includes('Blocked remote image probe')), 'should warn when blocking unsafe probes')
})

test('handles timeouts, HTTP errors, invalid schemes, and read-only cache gracefully without crashing', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'retypeset-img-fallback-'))
  t.after(async () => {
    await chmod(join(root, 'readonly'), 0o755).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const readonlyDir = join(root, 'readonly')
  await mkdir(readonlyDir)
  await chmod(readonlyDir, 0o555)

  const warnings: string[] = []
  const mockFetch = async (url: string, init?: RequestInit) => {
    if (url.includes('timeout')) {
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(new DOMException('Aborted', 'AbortError'))
        })
      })
    }
    return new Response('not found', { status: 404 })
  }

  const resolver = createImageDimensionsResolver({
    projectRoot: root,
    cachePath: join(readonlyDir, 'image-dimensions.json'),
    remote: true,
    timeoutMs: 50,
    fetch: mockFetch as typeof globalThis.fetch,
    lookup: PUBLIC_DNS_LOOKUP as never,
    warn: msg => warnings.push(msg),
  })

  const doc = await renderMarkdownWithOptions(
    [
      '![Timeout](https://img.example.test/timeout.png)',
      '',
      '![Missing HTTP](https://img.example.test/404.png)',
      '',
      '![Legacy Windows](C:\\images\\old.png)',
      '',
      '![Data URI](data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7)',
      '',
      '![Missing local](/does-not-exist.png)',
    ].join('\n'),
    { resolveDimensions: true, resolver },
  )
  await resolver.flush()

  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 5)
  for (const img of imgs) {
    assert.equal(img.getAttribute('width'), undefined)
    assert.equal(img.getAttribute('height'), undefined)
  }

  assert.ok(warnings.some(w => w.includes('timed out')), 'should log a clear timeout warning')
  assert.ok(warnings.some(w => w.includes('HTTP 404')), 'should log a clear HTTP error warning')
  assert.ok(warnings.some(w => w.includes('/does-not-exist.png')), 'should warn about missing local image')
})

test('regression: integration wires rehypeImageProcessor with local resolution enabled and remote probing off by default, flushing once on astro:build:generated', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'retypeset-img-integration-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(join(root, 'public/images'), { recursive: true })
  await writeFile(join(root, 'public/images/check.png'), await makePngBuffer(320, 180))

  const integration = retypeset()
  const setupHook = integration.hooks['astro:config:setup']!
  const doneHook = integration.hooks['astro:config:done']!
  const generatedHook = integration.hooks['astro:build:generated']!
  type SetupContext = Parameters<typeof setupHook>[0]
  const config = {
    root: pathToFileURL(`${root}/`),
    publicDir: pathToFileURL(`${join(root, 'public')}/`),
  } as AstroConfig

  let update: Parameters<SetupContext['updateConfig']>[0] | undefined
  const context: Pick<SetupContext, 'config' | 'injectRoute' | 'updateConfig'> = {
    config,
    injectRoute() {},
    updateConfig(value) {
      update = value
      return config
    },
  }
  await setupHook(context as SetupContext)
  await doneHook({ config } as Parameters<typeof doneHook>[0])

  const processor = update?.markdown?.processor as {
    createRenderer: (opts: Record<string, unknown>) => Promise<{ render: (md: string) => Promise<{ code: string }> }>
  }
  assert.ok(processor, 'integration must configure markdown.processor')

  const renderer = await processor.createRenderer({})
  const rendered = await renderer.render('![Check](/images/check.png)\n\n![Remote skipped by default](https://img.example.test/remote.png)')
  const imgs = parse(rendered.code).querySelectorAll('img')
  assert.equal(imgs.length, 2)
  assert.equal(imgs[0].getAttribute('width'), '320', 'regression: integration must inject width onto resolved local images')
  assert.equal(imgs[0].getAttribute('height'), '180', 'regression: integration must inject height onto resolved local images')
  assert.equal(imgs[1].getAttribute('width'), undefined, 'remote probing must remain opt-in by default')

  const cachePath = join(root, DEFAULT_IMAGE_DIMENSIONS_CACHE)
  await assert.rejects(readFile(cachePath, 'utf8'), 'cache should not flush per markdown render')

  await generatedHook({ dir: pathToFileURL(`${join(root, 'dist')}/`) } as Parameters<typeof generatedHook>[0])
  const persisted = JSON.parse(await readFile(cachePath, 'utf8'))
  assert.equal(persisted['local:public/images/check.png']?.width, 320, 'cache should flush once during astro:build:generated')
})

test('blocks local image path traversal, percent-encoded traversal, and symlink escapes outside allowed roots', async (t) => {
  const outer = await mkdtemp(join(tmpdir(), 'retypeset-img-traversal-'))
  t.after(() => rm(outer, { recursive: true, force: true }))

  const projectRoot = join(outer, 'project')
  const publicDir = join(projectRoot, 'public')
  const postDir = join(projectRoot, 'src/content/posts/hello')
  const sharedDir = join(projectRoot, 'src/content/posts/shared')
  const secretDir = join(projectRoot, 'src/private')
  await Promise.all([
    mkdir(publicDir, { recursive: true }),
    mkdir(postDir, { recursive: true }),
    mkdir(sharedDir, { recursive: true }),
    mkdir(secretDir, { recursive: true }),
  ])

  const outsideCanaryPath = join(outer, 'outside-canary.png')
  const legitPublicPath = join(publicDir, 'legit.png')
  const sharedSiblingPath = join(sharedDir, 'diagram.png')
  const privateProjectPath = join(secretDir, 'secret.png')

  await Promise.all([
    writeFile(outsideCanaryPath, await makePngBuffer(13, 7)),
    writeFile(legitPublicPath, await makePngBuffer(5, 3)),
    writeFile(sharedSiblingPath, await makePngBuffer(11, 9)),
    writeFile(privateProjectPath, await makePngBuffer(17, 19)),
  ])

  await Promise.all([
    symlink(outsideCanaryPath, join(publicDir, 'linked-canary.png')),
    symlink(privateProjectPath, join(publicDir, 'linked-private.png')),
    symlink(legitPublicPath, join(publicDir, 'linked-inside-public.png')),
  ])

  const cachePath = join(projectRoot, DEFAULT_IMAGE_DIMENSIONS_CACHE)
  const warnings: string[] = []
  const resolver = createImageDimensionsResolver({
    projectRoot,
    publicDir,
    themePublicDir: join(projectRoot, 'non-existent-theme-public'),
    cachePath,
    remote: false,
    warn: msg => warnings.push(msg),
  })

  const postPath = join(postDir, 'index.md')
  const doc = await renderMarkdownWithOptions(
    [
      '![Legit](/legit.png)',
      '',
      '![InternalSymlink](/linked-inside-public.png)',
      '',
      '<img alt="SiblingRelative" src="../shared/diagram.png" />',
      '',
      '![RootTraversal](/../../outside-canary.png)',
      '',
      '![EncodedTraversal](/%2e%2e/%2e%2e/outside-canary.png)',
      '',
      '<img alt="RelativeTraversal" src="../../../../../outside-canary.png" />',
      '',
      '![SymlinkEscape](/linked-canary.png)',
      '',
      '![SymlinkOutsidePublic](/linked-private.png)',
    ].join('\n'),
    { resolveDimensions: true, resolver },
    pathToFileURL(postPath),
  )

  // Also verify direct resolver calls for project-relative traversal (without filePath)
  assert.equal(await resolver.resolve('../outside-canary.png'), null)
  assert.equal(await resolver.resolve('/../../outside-canary.png'), null)
  assert.equal(await resolver.resolve('/%2e%2e/%2e%2e/outside-canary.png'), null)
  assert.equal(await resolver.resolve('/linked-canary.png'), null)

  const imgs = doc.querySelectorAll('img')
  assert.equal(imgs.length, 8)

  // Legitimate images resolve normally
  assert.equal(imgs[0].getAttribute('width'), '5')
  assert.equal(imgs[0].getAttribute('height'), '3')
  assert.equal(imgs[1].getAttribute('width'), '5')
  assert.equal(imgs[1].getAttribute('height'), '3')
  assert.equal(imgs[2].getAttribute('width'), '11')
  assert.equal(imgs[2].getAttribute('height'), '9')

  // All traversal and symlink escape attempts omit width/height
  for (const blockedImg of imgs.slice(3)) {
    assert.equal(blockedImg.getAttribute('width'), undefined, `expected ${blockedImg.getAttribute('alt')} to omit width`)
    assert.equal(blockedImg.getAttribute('height'), undefined, `expected ${blockedImg.getAttribute('alt')} to omit height`)
  }

  // Warnings logged for blocked paths
  assert.ok(warnings.some(w => w.includes('Blocked local image path outside allowed root') && w.includes('/../../outside-canary.png')))
  assert.ok(warnings.some(w => w.includes('Blocked local image path outside allowed root') && w.includes('/linked-canary.png')))
  assert.ok(warnings.some(w => w.includes('Blocked local image path outside allowed root') && w.includes('../../../../../outside-canary.png')))
  assert.ok(warnings.some(w => w.includes('Blocked local image path outside allowed root') && w.includes('../outside-canary.png')))

  // Cache only contains legitimate in-root entries
  assert.equal(await resolver.flush(), true)
  const persisted = JSON.parse(await readFile(cachePath, 'utf8')) as Record<string, unknown>
  const cacheKeys = Object.keys(persisted)
  assert.ok(cacheKeys.includes('local:public/legit.png'))
  assert.ok(cacheKeys.includes('local:public/linked-inside-public.png'))
  assert.ok(cacheKeys.includes('local:src/content/posts/shared/diagram.png'))
  assert.equal(cacheKeys.some(key => key.includes('outside-canary') || key.includes('linked-canary') || key.includes('linked-private') || key.startsWith('local:..')), false, `unexpected out-of-root cache keys: ${cacheKeys.join(', ')}`)
})
