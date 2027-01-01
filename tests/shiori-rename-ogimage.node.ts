import type { AstroConfig } from 'astro'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import process from 'node:process'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { parse } from 'node-html-parser'
import sharp from 'sharp'
import shiori from '../integration.ts'
import { resolveLocalizedSiteText, resolveSiteTitle } from '../src/utils/site-meta.ts'

test('resolveSiteTitle and resolveLocalizedSiteText honor explicit consumer values without UI hijacking', () => {
  assert.equal(resolveSiteTitle('My Blog', 'Shiori', false), 'My Blog')
  assert.equal(resolveSiteTitle('My Blog', 'Shiori', true), 'My Blog')
  assert.equal(resolveSiteTitle('Shiori', '栞', true), '栞')
  assert.equal(resolveSiteTitle('   ', 'Shiori', false), 'Shiori')
  assert.equal(resolveSiteTitle('', undefined, false), 'Shiori')

  assert.equal(resolveLocalizedSiteText('Custom sub', 'UI sub', 'en', false), 'Custom sub')
  assert.equal(resolveLocalizedSiteText({ en: 'EN sub', zh: '中文副标' }, 'UI sub', 'zh', false), '中文副标')
  assert.equal(resolveLocalizedSiteText({ en: 'EN sub' }, 'UI sub', 'ja', false), '')
  assert.equal(resolveLocalizedSiteText({ en: 'EN sub' }, 'UI sub', 'ja', true), 'UI sub')
  assert.equal(resolveLocalizedSiteText('', 'UI desc', 'en', false, true), 'UI desc')
  assert.equal(resolveLocalizedSiteText(undefined, undefined, 'en', false, true), '')
  assert.equal(
    resolveLocalizedSiteText(
      'A quiet, typography-first multilingual blog built with Astro and Shiori.',
      '专注排版与长文阅读的多语言 Astro 博客。',
      'zh',
      true,
      true,
    ),
    '专注排版与长文阅读的多语言 Astro 博客。',
  )
})

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

async function runSetupHook(root: string, warnings: string[]) {
  const hook = shiori().hooks['astro:config:setup']!
  type HookContext = Parameters<typeof hook>[0]
  const config = { root: pathToFileURL(`${root}/`) } as AstroConfig
  let update: Parameters<HookContext['updateConfig']>[0] | undefined

  const origWarn = console.warn
  console.warn = (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '))
  }
  try {
    const context: Pick<HookContext, 'config' | 'injectRoute' | 'updateConfig'> = {
      config,
      injectRoute() {},
      updateConfig(value) {
        update = value
        return config
      },
    }
    await hook(context as HookContext)
  }
  finally {
    console.warn = origWarn
  }

  const plugins = (update?.vite?.plugins ?? []).flat() as Array<{
    name?: string
    load?: (id: string) => string | null
  }>
  const plugin = plugins.find(item => item?.name === 'shiori-config-loader')
  assert.ok(plugin?.load, 'shiori-config-loader plugin must be registered')
  return plugin.load('\0virtual:shiori/config') ?? ''
}

test('shiori.config.yaml loads as primary config without deprecation warning', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-config-primary-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await writeFile(
    join(root, 'shiori.config.yaml'),
    'site:\n  title: Primary Shiori Blog\nog:\n  brandImage: /icons/custom-brand.png\n',
    'utf8',
  )
  await writeFile(
    join(root, 'retypeset.config.yaml'),
    'site:\n  title: Ignored Legacy Blog\n',
    'utf8',
  )

  const warnings: string[] = []
  const code = await runSetupHook(root, warnings)
  assert.ok(code.includes('"title":"Primary Shiori Blog"'), 'shiori.config.yaml must take precedence over retypeset.config.yaml')
  assert.ok(code.includes('"brandImage":"/icons/custom-brand.png"'), 'og.brandImage must propagate to virtual config')
  assert.equal(
    warnings.filter(msg => msg.includes('retypeset.config.yaml')).length,
    0,
    'no legacy config deprecation warning should fire when shiori.config.yaml exists',
  )
})

test('retypeset.config.yaml falls back read-only with a single clear deprecation warning when shiori.config.yaml is absent', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-config-fallback-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await writeFile(
    join(root, 'retypeset.config.yaml'),
    'site:\n  title: Legacy Fallback Blog\n',
    'utf8',
  )

  const warnings: string[] = []
  const code = await runSetupHook(root, warnings)
  assert.ok(code.includes('"title":"Legacy Fallback Blog"'), 'retypeset.config.yaml fallback must still load config values')
  const deprecationWarnings = warnings.filter(
    msg => msg.includes('retypeset.config.yaml') && msg.includes('shiori.config.yaml'),
  )
  assert.equal(deprecationWarnings.length, 1, 'must emit exactly one deprecation warning for legacy config fallback')
})

test('build wires Tier-1 ogImage override, rejects unsafe ogImage schemes, falls back to Tier-2 /og/*.png, and emits zero Retypeset chrome/feed leaks', async (t) => {
  const fixtureRoot = await mkdtemp(join(REPO_ROOT, '.tmp-shiori-ogimage-'))
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }))

  await symlink(join(REPO_ROOT, 'public'), join(fixtureRoot, 'public'))
  await mkdir(join(fixtureRoot, 'src'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/posts'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/notes'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/journals'), { recursive: true })

  await writeFile(
    join(fixtureRoot, 'shiori.config.yaml'),
    'site:\n  title: Shiori Test Site\n  author: Tester\n  url: https://shiori.example\n',
    'utf8',
  )
  await writeFile(
    join(fixtureRoot, 'src/content.config.ts'),
    `export { collections } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/content.config.ts')).href)}\n`,
  )
  await writeFile(
    join(fixtureRoot, 'astro.config.mjs'),
    `import shiori from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'integration.ts')).href)}\nexport default { site: 'https://shiori.example', integrations: [shiori({ ogCacheDir: false })] }\n`,
  )

  await Promise.all([
    writeFile(
      join(fixtureRoot, 'content/posts/tier1-relative.md'),
      '---\ntitle: Tier One Relative\nslug: tier1-relative\npublished: 2026-12-29\nlang: zh\nogImage: /images/custom-geo-cover.png\n---\nBody.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/posts/tier1-https.md'),
      '---\ntitle: Tier One HTTPS\nslug: tier1-https\npublished: 2026-12-30\nlang: en\nogImage: https://cdn.shiori.example/og/chart.png\n---\nBody.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/posts/tier1-unsafe.md'),
      '---\ntitle: Tier One Unsafe\nslug: tier1-unsafe\npublished: 2026-12-30\nlang: zh\nogImage: javascript:alert(1)\n---\nBody.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/journals/tier2-default.md'),
      '---\ntitle: Tier Two Default\nslug: tier2-default\npublished: 2026-12-31\nlang: zh\n---\nJournal body.\n',
    ),
  ])

  const astroBin = join(REPO_ROOT, 'node_modules/.bin/astro')
  await execFileAsync(astroBin, ['build'], {
    cwd: fixtureRoot,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
  })

  const checkOgMeta = async (relHtml: string, expectedUrl: string) => {
    const html = await readFile(join(fixtureRoot, 'dist', relHtml), 'utf8')
    const doc = parse(html)
    assert.equal(
      doc.querySelector('meta[property="og:image"]')?.getAttribute('content'),
      expectedUrl,
      `${relHtml} og:image mismatch`,
    )
    assert.equal(
      doc.querySelector('meta[name="twitter:image"]')?.getAttribute('content'),
      expectedUrl,
      `${relHtml} twitter:image mismatch`,
    )
    const footerText = doc.querySelector('footer')?.textContent ?? ''
    assert.ok(footerText.includes('Shiori'), `${relHtml} footer must credit Shiori`)
    assert.doesNotMatch(footerText, /retypeset/i, `${relHtml} footer must not leak Retypeset`)
  }

  await checkOgMeta('posts/tier1-relative.html', 'https://shiori.example/images/custom-geo-cover.png')
  await checkOgMeta('en/posts/tier1-https.html', 'https://cdn.shiori.example/og/chart.png')
  await checkOgMeta('posts/tier1-unsafe.html', 'https://shiori.example/og/tier1-unsafe.png')
  await checkOgMeta('journals/tier2-default.html', 'https://shiori.example/og/journals/tier2-default.png')

  const atomXml = await readFile(join(fixtureRoot, 'dist/atom.xml'), 'utf8')
  const rssXml = await readFile(join(fixtureRoot, 'dist/rss.xml'), 'utf8')
  assert.ok(atomXml.includes('<generator>Astro-Theme-Shiori</generator>'), 'atom.xml generator must be Astro-Theme-Shiori')
  assert.ok(rssXml.includes('<generator>Astro-Theme-Shiori</generator>'), 'rss.xml generator must be Astro-Theme-Shiori')
  assert.doesNotMatch(atomXml, /retypeset/i, 'atom.xml must not leak Retypeset')
  assert.doesNotMatch(rssXml, /retypeset/i, 'rss.xml must not leak Retypeset')
})

test('external starter site honors site.title without personal defaults and generates Tier-2 OG PNGs for dynamic collections (B1 + B2)', async (t) => {
  const fixtureRoot = await mkdtemp(join(REPO_ROOT, '.tmp-shiori-starter-'))
  t.after(() => rm(fixtureRoot, { recursive: true, force: true }))

  await symlink(join(REPO_ROOT, 'public'), join(fixtureRoot, 'public'))
  await mkdir(join(fixtureRoot, 'src'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/posts'), { recursive: true })
  await mkdir(join(fixtureRoot, 'content/essays'), { recursive: true })

  await writeFile(
    join(fixtureRoot, 'shiori.config.yaml'),
    [
      'site:',
      '  title: My Blog',
      '  author: Alice Example',
      '  url: https://alice.example',
      'global:',
      '  locale: en',
      '  moreLocales:',
      '    - zh',
      '',
    ].join('\n'),
    'utf8',
  )
  await writeFile(
    join(fixtureRoot, 'src/content.config.ts'),
    `export { collections } from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'src/content.config.ts')).href)}\n`,
  )
  await writeFile(
    join(fixtureRoot, 'astro.config.mjs'),
    `import shiori from ${JSON.stringify(pathToFileURL(join(REPO_ROOT, 'integration.ts')).href)}\nexport default { site: 'https://alice.example', integrations: [shiori({ ogCacheDir: false })] }\n`,
  )

  await Promise.all([
    writeFile(
      join(fixtureRoot, 'content/posts/hello.md'),
      '---\ntitle: Hello from Alice\nslug: hello\npublished: 2027-01-01\nlang: en\n---\nWelcome.\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/posts/hello.zh.md'),
      '---\ntitle: 你好世界\nslug: hello\npublished: 2027-01-01\nlang: zh\n---\n欢迎阅读。\n',
    ),
    writeFile(
      join(fixtureRoot, 'content/essays/first-essay.md'),
      '---\ntitle: First Dynamic Essay\nslug: first-essay\npublished: 2027-01-01\nlang: en\n---\nDynamic folder content.\n',
    ),
  ])

  const astroBin = join(REPO_ROOT, 'node_modules/.bin/astro')
  await execFileAsync(astroBin, ['build'], {
    cwd: fixtureRoot,
    env: { ...process.env, ASTRO_TELEMETRY_DISABLED: '1' },
  })

  const forbiddenPersonalStrings = [
    'Life Odyssey',
    'Zhenjia',
    'zhenjia.dev',
    'b73119196a9f488289a1214cc86f0df8',
  ]

  for (const rel of ['index.html', 'zh.html']) {
    const html = await readFile(join(fixtureRoot, 'dist', rel), 'utf8')
    const doc = parse(html)
    assert.equal(doc.querySelector('h1')?.textContent.trim(), 'My Blog', `${rel} h1 must equal configured site.title`)
    assert.ok((doc.querySelector('title')?.textContent ?? '').includes('My Blog'), `${rel} <title> must include My Blog`)
    assert.equal(
      doc.querySelector('meta[property="og:site_name"]')?.getAttribute('content'),
      'My Blog',
      `${rel} og:site_name must equal My Blog`,
    )
    for (const forbidden of forbiddenPersonalStrings) {
      assert.ok(!html.includes(forbidden), `${rel} must never leak personal string "${forbidden}"`)
    }
  }

  const atomXml = await readFile(join(fixtureRoot, 'dist/atom.xml'), 'utf8')
  assert.ok(atomXml.includes('<title>My Blog</title>'), 'atom.xml <title> must equal My Blog')
  for (const forbidden of forbiddenPersonalStrings) {
    assert.ok(!atomXml.includes(forbidden), `atom.xml must never leak personal string "${forbidden}"`)
  }

  // B2: Dynamic folder collection must emit matching Tier-2 OG meta tag AND valid 1200x630 PNG on disk.
  const essayHtml = await readFile(join(fixtureRoot, 'dist/essays/first-essay.html'), 'utf8')
  const essayDoc = parse(essayHtml)
  assert.equal(
    essayDoc.querySelector('meta[property="og:image"]')?.getAttribute('content'),
    'https://alice.example/og/essays/first-essay.png',
    'dynamic collection detail page og:image must target /og/essays/first-essay.png',
  )
  assert.equal(
    essayDoc.querySelector('meta[name="twitter:image"]')?.getAttribute('content'),
    'https://alice.example/og/essays/first-essay.png',
    'dynamic collection detail page twitter:image must target /og/essays/first-essay.png',
  )

  const essayPng = await readFile(join(fixtureRoot, 'dist/og/essays/first-essay.png'))
  const essayMeta = await sharp(essayPng).metadata()
  assert.equal(essayMeta.format, 'png')
  assert.equal(essayMeta.width, 1200)
  assert.equal(essayMeta.height, 630)

  const sitePng = await readFile(join(fixtureRoot, 'dist/og/site.png'))
  const siteMeta = await sharp(sitePng).metadata()
  assert.equal(siteMeta.format, 'png')
  assert.equal(siteMeta.width, 1200)
  assert.equal(siteMeta.height, 630)
})
