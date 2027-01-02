import type { AstroConfig } from 'astro'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { execFile } from 'node:child_process'
import { access, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { parse } from 'node-html-parser'
import shiori from '../integration.ts'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

async function collectHtmlFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await collectHtmlFiles(fullPath))
    }
    else if (entry.isFile() && entry.name.endsWith('.html')) {
      files.push(fullPath)
    }
  }
  return files
}

test('integration configures script-only vite.build.assetsInlineLimit while preserving non-script defaults and consumer overrides', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'shiori-inline-limit-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  const hook = shiori().hooks['astro:config:setup']!
  type HookContext = Parameters<typeof hook>[0]

  // Default behavior: callback disables inlining for .js/.mjs and delegates other assets to Vite default
  const defaultConfig = { root: pathToFileURL(`${root}/`) } as AstroConfig
  let defaultUpdate: Parameters<HookContext['updateConfig']>[0] | undefined
  await hook({
    config: defaultConfig,
    injectRoute() {},
    updateConfig(value) {
      defaultUpdate = value
      return defaultConfig
    },
  } as Pick<HookContext, 'config' | 'injectRoute' | 'updateConfig'> as HookContext)

  const limit = defaultUpdate?.vite?.build?.assetsInlineLimit
  assert.equal(typeof limit, 'function', 'vite.build.assetsInlineLimit must be a callback function')
  if (typeof limit === 'function') {
    assert.equal(limit('_astro/SoundEffect.abc123.js', Buffer.from('')), false)
    assert.equal(limit('_astro/chunk.abc123.mjs', Buffer.from('')), false)
    assert.equal(limit('_astro/icon.abc123.svg', Buffer.from('')), undefined)
    assert.equal(limit('_astro/font.abc123.woff2', Buffer.from('')), undefined)
    assert.equal(limit('_astro/image.abc123.png', Buffer.from('')), undefined)
    assert.equal(limit('_astro/Layout.abc123.css', Buffer.from('')), undefined)
  }

  // Consumer override: explicit vite.build.assetsInlineLimit must be preserved
  const overrideConfig = {
    root: pathToFileURL(`${root}/`),
    vite: { build: { assetsInlineLimit: 0 } },
  } as AstroConfig
  let overrideUpdate: Parameters<HookContext['updateConfig']>[0] | undefined
  await hook({
    config: overrideConfig,
    injectRoute() {},
    updateConfig(value) {
      overrideUpdate = value
      return overrideConfig
    },
  } as Pick<HookContext, 'config' | 'injectRoute' | 'updateConfig'> as HookContext)

  assert.equal(overrideUpdate?.vite?.build?.assetsInlineLimit, 0)
})

test('astro build emits all hoisted component module scripts as external /_astro/*.js bundles instead of inlining them', async (t) => {
  const root = await mkdtemp(join(REPO_ROOT, '.tmp-script-externalization-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(join(root, 'content/posts'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await symlink(join(REPO_ROOT, 'public'), join(root, 'public'))

  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'script-externalization-fixture', type: 'module', private: true }),
  )

  await writeFile(
    join(root, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config'\nimport shiori from '../integration.ts'\nexport default defineConfig({ integrations: [shiori()] })\n`,
  )

  await writeFile(
    join(root, 'src/content.config.ts'),
    `export { collections } from '../../src/content.config.ts'\n`,
  )

  // Rich post exercising TOC, CodeCopyButton, ImageZoom, GithubCard, BackButton, SoundEffect, and Layout scripts
  await writeFile(
    join(root, 'content/posts/rich-post.md'),
    [
      '---',
      'title: Rich Post',
      'published: 2026-01-01',
      'lang: en',
      'toc: true',
      '---',
      '',
      '## Section One',
      '',
      '```ts',
      'export const answer = 42',
      '```',
      '',
      '## Section Two',
      '',
      '![Diagram](https://example.com/diagram.png)',
      '',
      '::github{repo="lifeodyssey/astro-theme-shiori"}',
      '',
    ].join('\n'),
  )

  const astroBin = join(REPO_ROOT, 'node_modules/.bin/astro')
  await execFileAsync(astroBin, ['build'], { cwd: root })

  const distDir = join(root, 'dist')
  const htmlFiles = (await collectHtmlFiles(distDir)).sort()
  assert.ok(htmlFiles.length > 0, 'astro build must emit HTML files')

  const inlineModuleViolations: string[] = []
  const externalModuleSrcs = new Set<string>()
  let hasInlineHeadScript = false

  for (const filePath of htmlFiles) {
    const html = parse(await readFile(filePath, 'utf8'))
    const relPath = relative(distDir, filePath)
    for (const script of html.querySelectorAll('script')) {
      const type = (script.getAttribute('type') ?? '').trim().toLowerCase()
      const src = script.getAttribute('src')
      if (type === 'module') {
        if (!src) {
          inlineModuleViolations.push(`${relPath}: inline <script type="module"> (${script.rawText.slice(0, 80)}...)`)
        }
        else {
          assert.match(src, /^\/_astro\/.*\.m?js$/, `${relPath}: external module script must reference /_astro/*.js (got ${src})`)
          externalModuleSrcs.add(src)
        }
      }
      else if (!src && script.rawText.includes('data-async-stylesheet')) {
        hasInlineHeadScript = true
      }
    }
  }

  assert.deepEqual(
    inlineModuleViolations,
    [],
    `Found inlined hoisted <script type="module"> chunks:\n${inlineModuleViolations.join('\n')}`,
  )

  assert.ok(hasInlineHeadScript, 'Head.astro is:inline pre-paint script must remain inline')

  // Verify every referenced /_astro/*.js bundle exists on disk
  for (const src of externalModuleSrcs) {
    await access(join(distDir, src.replace(/^\/+/, '')))
  }

  // Verify key small hoisted component scripts were emitted as external bundles
  const expectedChunks = ['SoundEffect', 'CodeCopyButton', 'ImageZoom', 'TOC', 'BackButton', 'GithubCard']
  for (const chunkName of expectedChunks) {
    assert.ok(
      [...externalModuleSrcs].some(src => src.includes(chunkName)),
      `Expected hoisted module ${chunkName} to be emitted as an external /_astro/*.js script (found: ${[...externalModuleSrcs].join(', ')})`,
    )
  }
})
