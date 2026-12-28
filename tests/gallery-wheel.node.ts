import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const REPO_ROOT = new URL('..', import.meta.url)
const REPO_ROOT_PATH = path.resolve(fileURLToPath(REPO_ROOT))

test('MediaEmbed.astro scopes non-passive wheel listeners to .gallery-container with AbortController lifecycle cleanup', async () => {
  const source = await readFile(new URL('src/components/Widgets/MediaEmbed.astro', REPO_ROOT), 'utf8')

  // Must not register a document-level wheel listener
  assert.doesNotMatch(
    source,
    /document\.addEventListener\(\s*['"]wheel['"]/,
    'MediaEmbed.astro must not register a document-level wheel listener',
  )

  // Must scope listeners to .gallery-container using e.currentTarget and AbortController
  assert.match(
    source,
    /document\.querySelectorAll<HTMLElement>\(\s*['"]\.gallery-container['"]\s*\)/,
    'MediaEmbed.astro must query .gallery-container elements during setup',
  )
  assert.match(
    source,
    /container\.addEventListener\(\s*['"]wheel['"],\s*handleGalleryWheel,\s*\{\s*passive:\s*false,\s*signal\s*\}\s*\)/,
    'MediaEmbed.astro must attach { passive: false, signal } wheel listeners directly to each gallery container',
  )
  assert.doesNotMatch(
    source,
    /\.closest\(\s*['"]\.gallery-container['"]\s*\)/,
    'handleGalleryWheel must read the container from e.currentTarget instead of calling closest()',
  )
  assert.match(
    source,
    /e\.currentTarget/,
    'handleGalleryWheel must read the gallery container from e.currentTarget',
  )

  // Must clean up on astro:before-swap and before re-binding on astro:page-load
  assert.match(
    source,
    /document\.addEventListener\(\s*['"]astro:page-load['"],\s*setupMediaEmbeds\s*\)/,
    'MediaEmbed.astro must invoke setupMediaEmbeds on astro:page-load',
  )
  assert.match(
    source,
    /document\.addEventListener\(\s*['"]astro:before-swap['"],\s*cleanupGalleryWheel\s*\)/,
    'MediaEmbed.astro must clean up gallery wheel listeners on astro:before-swap',
  )
})

test('built MediaEmbed script bundle does not attach a document-level wheel listener', async (t) => {
  let astroAssetsDir = path.resolve(REPO_ROOT_PATH, 'dist/_astro')
  let mediaEmbedBundles: string[] = []

  if (existsSync(astroAssetsDir)) {
    const entries = await readdir(astroAssetsDir)
    mediaEmbedBundles = entries.filter(name => /^MediaEmbed.*\.js$/.test(name))
  }

  // When the standalone repo build omits MediaEmbed (because no page has media embeds),
  // build a minimal fixture with a gallery post so we always inspect a real emitted bundle.
  if (mediaEmbedBundles.length === 0) {
    const fixtureRoot = await mkdtemp(path.join(REPO_ROOT_PATH, '.tmp-gallery-wheel-test-'))
    t.after(() => rm(fixtureRoot, { recursive: true, force: true }))

    await mkdir(path.join(fixtureRoot, 'content/posts'), { recursive: true })
    await mkdir(path.join(fixtureRoot, 'src'), { recursive: true })
    await symlink(path.join(REPO_ROOT_PATH, 'public'), path.join(fixtureRoot, 'public'))
    await writeFile(
      path.join(fixtureRoot, 'package.json'),
      JSON.stringify({ name: 'gallery-wheel-fixture', type: 'module', private: true }),
    )
    await writeFile(
      path.join(fixtureRoot, 'astro.config.mjs'),
      `import { defineConfig } from 'astro/config'\nimport retypeset from '../integration.ts'\nexport default defineConfig({ integrations: [retypeset()] })\n`,
    )
    await writeFile(
      path.join(fixtureRoot, 'src/content.config.ts'),
      `export { collections } from '../../src/content.config.ts'\n`,
    )
    await writeFile(
      path.join(fixtureRoot, 'content/posts/gallery-post.md'),
      `---\ntitle: Gallery Post\npublished: 2026-01-01\nlang: en\n---\n\n:::gallery\n![One](https://example.com/1.png)\n![Two](https://example.com/2.png)\n:::\n`,
    )

    const astroBin = path.join(REPO_ROOT_PATH, 'node_modules/.bin/astro')
    await execFileAsync(astroBin, ['build'], { cwd: fixtureRoot })

    astroAssetsDir = path.join(fixtureRoot, 'dist/_astro')
    const entries = await readdir(astroAssetsDir)
    mediaEmbedBundles = entries.filter(name => /^MediaEmbed.*\.js$/.test(name))
  }

  assert.ok(mediaEmbedBundles.length > 0, 'Expected a built MediaEmbed*.js bundle to inspect')

  for (const bundleName of mediaEmbedBundles) {
    const code = await readFile(path.join(astroAssetsDir, bundleName), 'utf8')
    assert.doesNotMatch(
      code,
      /document\.addEventListener\(\s*["']wheel["']/,
      `${bundleName} must not attach a wheel listener to document`,
    )
    assert.ok(
      code.includes('.gallery-container'),
      `${bundleName} should query .gallery-container elements`,
    )
    assert.ok(
      code.includes('astro:before-swap'),
      `${bundleName} should clean up gallery wheel listeners on astro:before-swap`,
    )
  }
})
