import type { AstroConfig } from 'astro'
import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parse } from 'node-html-parser'
import shiori from '../integration.ts'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))
const MAX_INLINE_SCRIPT_BYTES_PER_PAGE = 1200
const NON_EXECUTABLE_SCRIPT_TYPES = new Set([
  'application/ld+json',
  'application/speculationrules+json',
  'application/json',
  'importmap',
  'text/template',
  'text/plain',
])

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

test('integration configures vite.build.assetsInlineLimit to externalize .js/.mjs while preserving non-script defaults', async () => {
  const hook = shiori().hooks['astro:config:setup']!
  type HookContext = Parameters<typeof hook>[0]
  const config = { root: pathToFileURL(`${REPO_ROOT}/`) } as AstroConfig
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
  assert.ok(update?.vite?.build, 'integration must configure vite.build')

  const assetsInlineLimit = update.vite.build.assetsInlineLimit
  assert.equal(typeof assetsInlineLimit, 'function', 'vite.build.assetsInlineLimit must be a callback function')

  const callback = assetsInlineLimit as (filePath: string, content: Buffer) => boolean | undefined
  assert.equal(callback('_astro/ThemeToggle.abc123.js', Buffer.from('console.log(1)')), false)
  assert.equal(callback('_astro/chunk.abc123.mjs', Buffer.from('export const x = 1')), false)
  assert.equal(callback('_astro/UPPER.JS', Buffer.from('')), false)
  assert.equal(callback('icons/logo.svg', Buffer.from('<svg/>')), undefined)
  assert.equal(callback('fonts/subset.woff2', Buffer.from('')), undefined)
  assert.equal(callback('images/thumb.png', Buffer.from('')), undefined)
  assert.equal(callback('_astro/Layout.abc123.css', Buffer.from('body{}')), undefined)
})

test('built HTML never inlines hoisted module scripts and stays within inline JS budget', async (t) => {
  const distDir = join(REPO_ROOT, 'dist')
  if (!existsSync(distDir)) {
    t.skip('dist/ has not been built yet')
    return
  }

  const htmlFiles = (await collectHtmlFiles(distDir)).sort()
  assert.ok(htmlFiles.length > 0, 'Expected built HTML files under dist/')

  let checkedPages = 0
  let externalModuleRefs = 0

  for (const filePath of htmlFiles) {
    const html = await readFile(filePath, 'utf8')
    const doc = parse(html)
    const scripts = doc.querySelectorAll('script')

    let inlineScriptBytes = 0

    for (const script of scripts) {
      const src = script.getAttribute('src')
      const type = (script.getAttribute('type') ?? '').trim().toLowerCase()

      if (type === 'module') {
        assert.ok(
          src && src.length > 0,
          `${filePath} must not inline hoisted <script type="module"> chunks`,
        )
        if (src.startsWith('/_astro/')) {
          externalModuleRefs++
          assert.ok(
            existsSync(join(distDir, src.replace(/^\//, ''))),
            `Referenced external module ${src} in ${filePath} must exist in dist/_astro/`,
          )
        }
        continue
      }

      if (!src && !(type && NON_EXECUTABLE_SCRIPT_TYPES.has(type))) {
        inlineScriptBytes += Buffer.byteLength(script.textContent, 'utf8')
      }
    }

    assert.ok(
      inlineScriptBytes <= MAX_INLINE_SCRIPT_BYTES_PER_PAGE,
      `${filePath} has ${inlineScriptBytes} B of inline executable JS (max allowed: ${MAX_INLINE_SCRIPT_BYTES_PER_PAGE} B)`,
    )
    checkedPages++
  }

  assert.ok(checkedPages > 0, 'Expected at least one HTML page to be checked')
  assert.ok(externalModuleRefs > 0, 'Expected hoisted scripts to be emitted as external /_astro/*.js modules')
})
