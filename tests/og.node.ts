import type { AstroConfig } from 'astro'
import type { OGImageOptions } from '../src/utils/og-cache.ts'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import sharp from 'sharp'
import shiori from '../integration.ts'
import {
  computeOgCacheKey,
  createFileHashCache,
  DEFAULT_OG_CACHE_DIR,
  getOgCacheFileName,
  pruneStaleOgCache,
  readCachedOgImage,
  resolveOgCacheDir,
  writeCachedOgImage,
} from '../src/utils/og-cache.ts'
import {
  formatOgDomain,
  formatOgIsoDate,
  formatOgLocaleBadge,
  formatOgTagsLine,
  normalizeOgImageUrl,
} from '../src/utils/og-image.ts'
import { renderOgImagesInPool, toOgSlug } from '../src/utils/og-renderer.ts'
import { decodeHtmlEntities, OG_SAFE_ZONE_TOP_Y, protectOgTitleBreaks, renderOgImageBytes } from '../src/utils/og-worker.ts'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const PNG_MAGIC = new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

function assertValidPng(bytes: Uint8Array, label: string) {
  assert.ok(bytes.byteLength > PNG_MAGIC.byteLength, `${label} should be non-empty`)
  assert.deepEqual(bytes.subarray(0, PNG_MAGIC.byteLength), PNG_MAGIC, `${label} should have a valid PNG signature`)
}

test('resolveOgCacheDir applies env > option > default precedence and supports disabling', () => {
  const projectRoot = '/workspace/blog'
  assert.equal(
    resolveOgCacheDir({ envDir: undefined, optionDir: undefined, projectRoot }),
    resolve(projectRoot, DEFAULT_OG_CACHE_DIR),
  )
  assert.equal(
    resolveOgCacheDir({ envDir: undefined, optionDir: '.cache/og', projectRoot }),
    resolve(projectRoot, '.cache/og'),
  )
  assert.equal(
    resolveOgCacheDir({ envDir: undefined, optionDir: '/var/cache/og', projectRoot }),
    '/var/cache/og',
  )
  assert.equal(
    resolveOgCacheDir({ envDir: undefined, optionDir: false, projectRoot }),
    false,
  )
  assert.equal(
    resolveOgCacheDir({ envDir: 'custom/og-env', optionDir: '.cache/og', projectRoot }),
    resolve(projectRoot, 'custom/og-env'),
  )
  assert.equal(
    resolveOgCacheDir({ envDir: 'false', optionDir: '.cache/og', projectRoot }),
    false,
  )
  assert.equal(
    resolveOgCacheDir({ envDir: '0', optionDir: '.cache/og', projectRoot }),
    false,
  )
})

test('normalizeOgImageUrl validates frontmatter ogImage overrides at the boundary', () => {
  assert.equal(
    normalizeOgImageUrl('/images/custom-og.png', 'https://zhenjia.dev', ''),
    'https://zhenjia.dev/images/custom-og.png',
  )
  assert.equal(
    normalizeOgImageUrl('/images/custom-og.png', 'https://example.com', '/blog'),
    'https://example.com/blog/images/custom-og.png',
  )
  assert.equal(
    normalizeOgImageUrl('/blog/images/custom-og.png', 'https://example.com', '/blog'),
    'https://example.com/blog/images/custom-og.png',
  )
  assert.equal(
    normalizeOgImageUrl('https://cdn.example.com/og/card.png', 'https://zhenjia.dev', ''),
    'https://cdn.example.com/og/card.png',
  )
  for (const unsafe of [
    undefined,
    '',
    '   ',
    'javascript:alert(1)',
    'data:image/png;base64,abc',
    'file:///etc/passwd',
    '//evil.example/a.png',
    '/images\\evil.png',
    'relative/no-leading-slash.png',
  ]) {
    assert.equal(
      normalizeOgImageUrl(unsafe, 'https://zhenjia.dev', ''),
      undefined,
      `unsafe ogImage ${JSON.stringify(unsafe)} must be rejected`,
    )
  }
})

test('OG formatting and line-break protection helpers handle multilingual metadata cleanly', () => {
  assert.equal(formatOgDomain('https://zhenjia.dev/'), 'zhenjia.dev')
  assert.equal(formatOgIsoDate(new Date('2026-12-31T00:00:00Z')), '2026-12-31')
  assert.equal(formatOgIsoDate(undefined), '')
  assert.equal(formatOgLocaleBadge('zh', 'posts'), 'ZH · POST')
  assert.equal(formatOgLocaleBadge('ja', 'journals'), 'JA · JOURNAL')
  assert.equal(formatOgLocaleBadge('en', 'notes'), 'EN · NOTE')
  assert.equal(formatOgTagsLine(['GEO', 'WebMCP', 'MCP', 'Extra']), 'GEO · WebMCP · MCP')

  const protectedToken = protectOgTitleBreaks('Running Headroom and cc-switch with GPT-5.2', 'en')
  assert.ok(protectedToken.includes('cc\u2060-\u2060switch'), 'hyphenated token must be protected with word joiners')
  assert.ok(protectedToken.includes('GPT\u2060-\u20605\u2060.\u20602'), 'versioned token must be protected with word joiners')

  const protectedZh = protectOgTitleBreaks('给 Share HTML 做了七个月 GEO，结果发现这个很有用', 'zh')
  assert.ok(protectedZh.includes('发\u2060现'), 'multi-char CJK word segments must be protected with word joiners')
})

test('computeOgCacheKey is portable across paths and invalidates on content, asset, or option edits', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-og-key-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const dirA = join(root, 'runner-a')
  const dirB = join(root, 'runner-b')
  await Promise.all([mkdir(dirA), mkdir(dirB)])

  const fontA = join(dirA, 'font.otf')
  const fontB = join(dirB, 'font.otf')
  const brandA = join(dirA, 'brand.png')
  const brandB = join(dirB, 'brand.png')
  await Promise.all([
    writeFile(fontA, 'font-bytes-v1'),
    writeFile(fontB, 'font-bytes-v1'),
    writeFile(brandA, 'brand-bytes-v1'),
    writeFile(brandB, 'brand-bytes-v1'),
  ])

  const baseOptions = (fontPath: string, brandPath: string): OGImageOptions => ({
    title: 'Hello World',
    description: 'A sample description',
    lang: 'en',
    category: 'Tech',
    date: '2026-12-31',
    author: 'Zhenjia',
    domain: 'zhenjia.dev',
    tags: 'Astro · OG',
    brandTitle: 'Shiori',
    brandImagePath: brandPath,
    subtitle: 'Notes on craft',
    localeCode: 'EN · POST',
    fonts: [fontPath],
  })

  const keyA = await computeOgCacheKey(baseOptions(fontA, brandA), createFileHashCache())
  const keyB = await computeOgCacheKey(baseOptions(fontB, brandB), createFileHashCache())
  assert.equal(keyA, keyB, 'identical asset bytes at different workspace paths must share the same cache key')

  const keyTitleEdited = await computeOgCacheKey(
    { ...baseOptions(fontA, brandA), title: 'Updated Title' },
    createFileHashCache(),
  )
  assert.notEqual(keyTitleEdited, keyA, 'title change must invalidate cache key')

  const keyCategoryEdited = await computeOgCacheKey(
    { ...baseOptions(fontA, brandA), category: 'Life' },
    createFileHashCache(),
  )
  assert.notEqual(keyCategoryEdited, keyA, 'category change must invalidate cache key')

  await writeFile(brandA, 'brand-bytes-v2')
  const keyBrandEdited = await computeOgCacheKey(baseOptions(fontA, brandA), createFileHashCache())
  assert.notEqual(keyBrandEdited, keyA, 'brand image content change must invalidate cache key')

  await writeFile(fontA, 'font-bytes-v2')
  const keyFontEdited = await computeOgCacheKey(baseOptions(fontA, brandA), createFileHashCache())
  assert.notEqual(keyFontEdited, keyBrandEdited, 'font file content change must invalidate cache key')
})

test('disk cache read/write/prune handles stale entries, unrelated files, and read-only directories', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-og-disk-'))
  t.after(async () => {
    await chmod(join(root, 'readonly'), 0o755).catch(() => undefined)
    await rm(root, { recursive: true, force: true })
  })

  const cacheDir = join(root, 'cache')
  const activeFile = `${'a'.repeat(64)}.png`
  const staleFile = `${'b'.repeat(64)}.png`
  const unrelatedFile = 'README.txt'

  assert.equal(await readCachedOgImage(cacheDir, activeFile), undefined)
  assert.equal(await writeCachedOgImage(cacheDir, activeFile, PNG_MAGIC), true)
  assert.equal(await writeCachedOgImage(cacheDir, staleFile, PNG_MAGIC), true)
  await writeFile(join(cacheDir, unrelatedFile), 'keep me')

  const hit = await readCachedOgImage(cacheDir, activeFile)
  assert.deepEqual(hit, PNG_MAGIC)

  const removed = await pruneStaleOgCache(cacheDir, new Set([activeFile]))
  assert.equal(removed, 1)
  const remaining = (await readdir(cacheDir)).sort()
  assert.deepEqual(remaining, [unrelatedFile, activeFile])

  const readonlyDir = join(root, 'readonly')
  await mkdir(readonlyDir)
  await writeFile(join(readonlyDir, staleFile), PNG_MAGIC)
  await chmod(readonlyDir, 0o555)

  assert.equal(await writeCachedOgImage(readonlyDir, activeFile, PNG_MAGIC), false)
  assert.equal(await pruneStaleOgCache(readonlyDir, new Set()), 0)
  assert.equal(await pruneStaleOgCache(join(root, 'missing-dir'), new Set()), 0)
})

test('integration exposes resolved ogCacheDir via virtual:shiori/config', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-og-integration-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  async function loadVirtualConfig(option?: string | false) {
    const hook = shiori(option === undefined ? {} : { ogCacheDir: option }).hooks['astro:config:setup']!
    type HookContext = Parameters<typeof hook>[0]
    const config = { root: pathToFileURL(`${root}/`) } as AstroConfig
    let update: Parameters<HookContext['updateConfig']>[0] | undefined

    const context: Pick<HookContext, 'config' | 'injectRoute' | 'updateConfig'> = {
      config,
      injectRoute() {},
      updateConfig(value) {
        update = value
        return config
      },
    }
    await hook(context as HookContext)
    const plugins = (update?.vite?.plugins ?? []) as Array<{ name?: string, load?: (id: string) => string | null }>
    const configPlugin = plugins.find(plugin => plugin?.name === 'shiori-config-loader')
    assert.ok(configPlugin?.load, 'shiori-config-loader plugin must be registered')
    return configPlugin.load('\0virtual:shiori/config') ?? ''
  }

  const defaultCode = await loadVirtualConfig()
  assert.ok(defaultCode.includes(`export const ogCacheDir = ${JSON.stringify(resolve(root, '.astro/og-cache'))}`))

  const customCode = await loadVirtualConfig('.cache/custom-og')
  assert.ok(customCode.includes(`export const ogCacheDir = ${JSON.stringify(resolve(root, '.cache/custom-og'))}`))

  const disabledCode = await loadVirtualConfig(false)
  assert.ok(disabledCode.includes('export const ogCacheDir = false'))
})

test('OG build excludes draft entries across collections, persists cache, and prunes stale hashes', async (t) => {
  const fixtureRoot = await mkdtemp(join(REPO_ROOT, '.tmp-og-build-'))
  t.after(async () => {
    await chmod(join(fixtureRoot, '.astro/og-cache'), 0o755).catch(() => undefined)
    await rm(fixtureRoot, { recursive: true, force: true })
  })

  await symlink(join(REPO_ROOT, 'public'), join(fixtureRoot, 'public'))
  await mkdir(join(fixtureRoot, 'src'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/posts'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/notes'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/journals'), { recursive: true })

  await writeFile(
    join(fixtureRoot, 'src/content.config.ts'),
    `export { collections } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/content.config.ts')).href)}\n`,
  )
  await writeFile(
    join(fixtureRoot, 'astro.config.mjs'),
    `import shiori from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'integration.ts')).href)}\nexport default { integrations: [shiori()] }\n`,
  )

  const postPath = join(fixtureRoot, 'content/posts/hello-world.md')
  await Promise.all([
    writeFile(
      postPath,
      '---\ntitle: Hello World\npublished: 2026-01-01\ndescription: Published post description\n---\nBody.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/posts/hello-world.en.md'),
      '---\ntitle: Hello World EN\npublished: 2026-01-01\nlang: en\ndescription: Published English description\n---\nBody.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/posts/secret-draft-post.md'),
      '---\ntitle: Secret Draft Post\npublished: 2026-01-02\ndraft: true\ndescription: Must not leak\n---\nDraft body.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/notes/published-note.md'),
      '---\ntitle: Published Note\npublished: 2026-01-03\ndescription: Public note\n---\nNote body.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/notes/secret-draft-note.md'),
      '---\ntitle: Secret Draft Note\npublished: 2026-01-04\ndraft: true\ndescription: Hidden note\n---\nDraft note.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/journals/published-journal.md'),
      '---\ntitle: Published Journal\npublished: 2026-01-05\ndescription: Public journal\n---\nJournal body.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/journals/secret-draft-journal.md'),
      '---\ntitle: Secret Draft Journal\npublished: 2026-01-06\ndraft: true\ndescription: Hidden journal\n---\nDraft journal.\n',
    ),
  ])

  const astroBin = join(REPO_ROOT, 'node_modules/.bin/astro')
  const runBuild = async (envOverrides: Record<string, string> = {}) => {
    await execFileAsync(astroBin, ['build'], {
      cwd: fixtureRoot,
      env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1', ...envOverrides },
    })
  }

  await runBuild()

  const ogOutDir = join(fixtureRoot, 'dist/og')
  const expectedPublished = [
    'site.png',
    'hello-world.png',
    'hello-world.en.png',
    'notes/published-note.png',
    'journals/published-journal.png',
  ]
  for (const relPath of expectedPublished) {
    const bytes = new Uint8Array(await readFile(join(ogOutDir, relPath)))
    assertValidPng(bytes, relPath)
  }

  const forbiddenDrafts = [
    'secret-draft-post.png',
    'notes/secret-draft-note.png',
    'journals/secret-draft-journal.png',
  ]
  for (const relPath of forbiddenDrafts) {
    await assert.rejects(
      readFile(join(ogOutDir, relPath)),
      { code: 'ENOENT' },
      `draft entry must not emit dist/og/${relPath}`,
    )
  }

  const cacheDir = join(fixtureRoot, '.astro/og-cache')
  const coldCacheFiles = (await readdir(cacheDir)).sort()
  assert.equal(coldCacheFiles.length, expectedPublished.length, 'cache should hold exactly one hashed PNG per published OG page')
  const coldMtimes = new Map<string, number>()
  for (const file of coldCacheFiles) {
    coldMtimes.set(file, (await stat(join(cacheDir, file))).mtimeMs)
  }

  const coldPostPng = new Uint8Array(await readFile(join(ogOutDir, 'hello-world.png')))
  await writeFile(
    postPath,
    '---\ntitle: Hello World Edited\npublished: 2026-01-01\ndescription: Updated description\n---\nBody.\n',
  )
  await rm(join(fixtureRoot, 'dist'), { recursive: true, force: true })
  await runBuild()

  const editedPostPng = new Uint8Array(await readFile(join(ogOutDir, 'hello-world.png')))
  assertValidPng(editedPostPng, 'edited hello-world.png')
  assert.notDeepEqual(editedPostPng, coldPostPng, 'edited post PNG must reflect updated content')

  const editedCacheFiles = (await readdir(cacheDir)).sort()
  assert.equal(editedCacheFiles.length, expectedPublished.length, 'stale cache entry must be pruned after editing a post')
  const unchangedFiles = editedCacheFiles.filter(file => coldMtimes.has(file))
  const newFiles = editedCacheFiles.filter(file => !coldMtimes.has(file))
  assert.equal(unchangedFiles.length, expectedPublished.length - 1, 'all other cached PNGs must remain untouched')
  assert.equal(newFiles.length, 1, 'only the edited post should produce a new cached PNG')
  for (const file of unchangedFiles) {
    assert.equal(
      (await stat(join(cacheDir, file))).mtimeMs,
      coldMtimes.get(file),
      `unchanged cached file ${file} should keep its original mtime`,
    )
  }
})

test('getOgCacheFileName uses lowercase format extension', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-og-ext-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const font = join(root, 'font.otf')
  await writeFile(font, 'font-data')

  const fileName = await getOgCacheFileName(
    { title: 'Ext Test', fonts: [font], format: 'PNG' },
    createFileHashCache(),
  )
  assert.match(fileName, /^[0-9a-f]{64}\.png$/)
})

test('worker-pool renderer emits Option A 1200x630 zh/en/ja cards with zero safe-zone intrusion and cleans up workers', async () => {
  const workerSource = await readFile(join(REPO_ROOT, 'src/utils/og-worker.ts'), 'utf8')
  assert.equal(
    workerSource.includes('encodeToBytes'),
    false,
    'og-worker.ts must encode PNGs via sharp instead of WASM encodeToBytes',
  )
  assert.ok(
    workerSource.includes('readPixels'),
    'og-worker.ts must extract raw RGBA pixels with readPixels',
  )

  assert.equal(toOgSlug('site'), 'site.png')
  assert.equal(toOgSlug('hello-world.md'), 'hello-world.png')
  assert.equal(toOgSlug('hello-world.en.md'), 'hello-world.en.png')
  assert.equal(toOgSlug('notes/sample.ja.md'), 'notes/sample.ja.png')
  assert.equal(toOgSlug('journals/entry.md'), 'journals/entry.png')

  const emptyResult = await renderOgImagesInPool([])
  assert.equal(emptyResult.size, 0)

  const fonts = [
    join(REPO_ROOT, 'assets/og-fonts/NotoSerifSC-SemiBold.otf'),
    join(REPO_ROOT, 'assets/og-fonts/Literata-Variable.ttf'),
    join(REPO_ROOT, 'assets/og-fonts/IBMPlexMono-Medium.ttf'),
  ]

  const makeOptions = (overrides: Partial<OGImageOptions> & { title: string }): OGImageOptions => ({
    cacheDir: false,
    lang: 'zh',
    category: '实用工具',
    date: '2026-12-29',
    author: 'Zhenjia Zhou',
    domain: 'zhenjia.dev',
    tags: 'GEO · WebMCP · MCP',
    brandTitle: 'Shiori',
    subtitle: '人生若只如初见',
    localeCode: 'ZH · POST',
    fonts,
    ...overrides,
  })

  const tasks = [
    {
      key: 'zh-long.png',
      options: makeOptions({
        title: '给 Share HTML 做了七个月 GEO、WebMCP 和 MCP Registry，结果发现对访问量的增长最有用的居然是这个',
        lang: 'zh',
      }),
    },
    {
      key: 'en-long.png',
      options: makeOptions({
        title: 'Seven Months of GEO, WebMCP, and MCP Registry on Share HTML: What Actually Grew Traffic',
        lang: 'en',
        category: 'Practical Tools',
        subtitle: 'Life, technology, and reflections',
        localeCode: 'EN · POST',
      }),
    },
    {
      key: 'ja-long.png',
      options: makeOptions({
        title: 'Share HTML に 7 か月間 GEO・WebMCP・MCP Registry を実装して分かった、本当にアクセスを伸ばしたもの',
        lang: 'ja',
        category: '実用ツール',
        subtitle: '人生、技術、そして思索の旅',
        localeCode: 'JA · POST',
      }),
    },
    {
      key: 'zh-short.png',
      options: makeOptions({
        title: '如何同时使用 Headroom 和 cc-switch',
        lang: 'zh',
        date: '2026-06-16',
        tags: 'AI Agent · Workflow',
      }),
    },
    {
      key: 'pathological.png',
      options: makeOptions({
        title: '这是一段极端超长的压力测试标题用来验证即使超过两百个汉字和多个技术词汇 cc-switch GPT-5.2 Share-HTML 也不会突破四百七十二像素的内容上限或侵入底部一百二十六像素的推特安全区域重复一段再测试一次确保稳定截断',
        lang: 'zh',
      }),
    },
  ]

  const workersBefore = process.getActiveResourcesInfo().filter(name => name === 'Worker').length
  const rendered = await renderOgImagesInPool(tasks, { themeRoot: REPO_ROOT })
  const workersAfter = process.getActiveResourcesInfo().filter(name => name === 'Worker').length

  assert.equal(
    workersAfter,
    workersBefore,
    'renderOgImagesInPool must terminate all worker threads after batch completion',
  )
  assert.equal(rendered.size, tasks.length)

  for (const task of tasks) {
    const bytes = rendered.get(task.key)
    assert.ok(bytes, `missing rendered PNG for ${task.key}`)
    assertValidPng(bytes, task.key)
    const metadata = await sharp(bytes).metadata()
    assert.equal(metadata.format, 'png', `${task.key} must be PNG format`)
    assert.equal(metadata.width, 1200, `${task.key} width must be 1200`)
    assert.equal(metadata.height, 630, `${task.key} height must be 630`)

    // Verify serif title glyphs + vermilion accent pixels rendered in the content region.
    const { data: contentData, info: contentInfo } = await sharp(bytes)
      .extract({ left: 60, top: 56, width: 1080, height: 420 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    let darkTextPixels = 0
    let vermilionPixels = 0
    for (let i = 0; i < contentData.length; i += contentInfo.channels) {
      const r = contentData[i]
      const g = contentData[i + 1]
      const b = contentData[i + 2]
      if (r < 120 && g < 120 && b < 120) {
        darkTextPixels += 1
      }
      if (r > 150 && g < 70 && b < 60) {
        vermilionPixels += 1
      }
    }
    assert.ok(
      darkTextPixels > 2500,
      `${task.key} should render visible serif text glyphs (observed ${darkTextPixels} dark pixels)`,
    )
    assert.ok(
      vermilionPixels > 100,
      `${task.key} should render vermilion #b3281d accents (observed ${vermilionPixels} pixels)`,
    )

    // Verify strictly 0 non-background pixels inside the 126px bottom safe zone interior (x=1..1198, y=504..628).
    const { data: safeData, info: safeInfo } = await sharp(bytes)
      .extract({ left: 1, top: OG_SAFE_ZONE_TOP_Y, width: 1198, height: 125 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    let safeZoneIntrusions = 0
    for (let i = 0; i < safeData.length; i += safeInfo.channels) {
      if (safeData[i] !== 251 || safeData[i + 1] !== 251 || safeData[i + 2] !== 249) {
        safeZoneIntrusions += 1
      }
    }
    assert.equal(
      safeZoneIntrusions,
      0,
      `${task.key} must have strictly 0 non-background pixels in interior safe zone y=504..628`,
    )
  }

  assert.notDeepEqual(rendered.get('zh-long.png'), rendered.get('en-long.png'))
  assert.notDeepEqual(rendered.get('zh-long.png'), rendered.get('ja-long.png'))
  assert.notDeepEqual(rendered.get('en-long.png'), rendered.get('ja-long.png'))
})

test('renderOgImageBytes renders directly in-process with brandImagePath and typographic fallback with zero safe-zone intrusion', async () => {
  const fonts = [
    join(REPO_ROOT, 'assets/og-fonts/NotoSerifSC-SemiBold.otf'),
    join(REPO_ROOT, 'assets/og-fonts/Literata-Variable.ttf'),
    join(REPO_ROOT, 'assets/og-fonts/IBMPlexMono-Medium.ttf'),
  ]
  const pngA = await renderOgImageBytes({
    title: '少女的巴别塔',
    lang: 'zh',
    category: '梦里真真语真幻',
    date: '2026-12-31',
    author: 'Zhenjia',
    domain: 'zhenjia.dev',
    tags: '随便写写 · 总结',
    brandTitle: 'Shiori',
    subtitle: '人生若只如初见',
    localeCode: 'ZH · JOURNAL',
    fonts,
  })
  assertValidPng(pngA, 'in-process zh journal')

  const pngB = await renderOgImageBytes({
    title: 'Seven Months of GEO, WebMCP, and MCP Registry on Share HTML: What Actually Grew Traffic',
    lang: 'en',
    category: 'Practical Tools',
    date: '2026-12-29',
    author: 'Zhenjia Zhou',
    domain: 'zhenjia.dev',
    tags: 'GEO · WebMCP · MCP',
    brandTitle: 'Shiori',
    subtitle: 'Life, technology, and reflections',
    localeCode: 'EN · POST',
    fonts,
  })
  assertValidPng(pngB, 'in-process en long')

  const pngExtreme = await renderOgImageBytes({
    title: '这是一段极端超长的压力测试标题用来验证即使超过两百个汉字和多个技术词汇 cc-switch GPT-5.2 Share-HTML 也不会突破四百七十二像素的内容上限或侵入底部一百二十六像素的推特安全区域重复一段再测试一次确保稳定截断',
    lang: 'zh',
    category: '',
    date: '',
    author: 'Zhenjia',
    domain: 'zhenjia.dev',
    tags: '',
    brandTitle: 'Shiori',
    subtitle: '人生若只如初见',
    localeCode: 'ZH · POST',
    fonts,
  })
  assertValidPng(pngExtreme, 'in-process extreme title')

  for (const [label, bytes] of [['zh', pngA], ['en', pngB], ['extreme', pngExtreme]] as const) {
    const { data, info } = await sharp(bytes)
      .extract({ left: 1, top: OG_SAFE_ZONE_TOP_Y, width: 1198, height: 125 })
      .raw()
      .toBuffer({ resolveWithObject: true })
    let intrusions = 0
    for (let i = 0; i < data.length; i += info.channels) {
      if (data[i] !== 251 || data[i + 1] !== 251 || data[i + 2] !== 249) {
        intrusions += 1
      }
    }
    assert.equal(intrusions, 0, `${label} direct render must have 0 safe-zone intrusions`)
  }
})

test('decodeHtmlEntities decodes full HTML5 named/numeric entities without stripping angle brackets', () => {
  assert.equal(decodeHtmlEntities('Plain text'), 'Plain text')
  assert.equal(
    decodeHtmlEntities('Caf&eacute; &mdash; 100&yen; &trade; &copy; A &amp; B &#x1F680;'),
    'Café — 100¥ ™ © A & B 🚀',
  )
  assert.equal(
    decodeHtmlEntities('a < b > <tag> &lt;keep&gt;'),
    'a < b > <tag> <keep>',
  )
  assert.doesNotThrow(() => decodeHtmlEntities('bad &#99999999; entity'))
})

test('renderOgImagesInPool rejects promptly when a worker exits prematurely with code 0', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-og-exit0-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const prematureExitWorker = join(root, 'exit-zero-worker.mjs')
  await writeFile(
    prematureExitWorker,
    `import { parentPort } from 'node:worker_threads'\nparentPort?.once('message', () => process.exit(0))\n`,
  )

  await assert.rejects(
    renderOgImagesInPool(
      [{ key: 'a.png', options: { title: 'Test' } }],
      { workerUrl: pathToFileURL(prematureExitWorker), maxWorkers: 1 },
    ),
    /exited unexpectedly with code 0/,
  )
})

test('OG route guards eager batch rendering in dev mode and CI cache key includes src/utils/og-*.ts', async () => {
  const ogRouteSource = await readFile(join(REPO_ROOT, 'src/pages/og/[...image].ts'), 'utf8')
  assert.ok(
    ogRouteSource.includes('if (!import.meta.env.DEV)'),
    'src/pages/og/[...image].ts must skip eager batch rendering in dev mode',
  )

  const ciYaml = await readFile(join(REPO_ROOT, '.github/workflows/ci.yml'), 'utf8')
  assert.ok(
    ciYaml.includes('\'src/utils/og-*.ts\''),
    '.github/workflows/ci.yml OG cache hashFiles must include src/utils/og-*.ts',
  )
})
