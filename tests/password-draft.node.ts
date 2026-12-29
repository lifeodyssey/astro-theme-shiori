import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildLastmodMap } from '../src/utils/sitemap-lastmod.ts'

const REPO_ROOT = fileURLToPath(new URL('..', import.meta.url))

async function writeFixture(root: string, relPath: string, content: string): Promise<void> {
  const fullPath = join(root, relPath)
  await mkdir(join(fullPath, '..'), { recursive: true })
  await writeFile(fullPath, content, 'utf8')
}

test('buildLastmodMap excludes password-marked entries across built-in and dynamic collections', async () => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'retypeset-password-draft-'))

  try {
    // Public control entries (including empty/whitespace/null password values)
    await writeFixture(projectRoot, 'content/posts/public-control.md', `---
title: Public Control Post
slug: public-control
published: 2026-06-01
lang: zh
---
CANARY_PUBLIC_CONTROL_MARKER
`)
    await writeFixture(projectRoot, 'content/posts/whitespace-password.md', `---
title: Whitespace Password Post
slug: whitespace-password
published: 2026-06-02
password: "   "
lang: zh
---
Public body with whitespace-only password
`)
    await writeFixture(projectRoot, 'content/notes/null-password.md', `---
title: Null Password Note
slug: null-password
published: 2026-06-03
password:
lang: zh
---
Public note with null password
`)
    await writeFixture(projectRoot, 'content/journals/empty-password.md', `---
title: Empty Password Journal
slug: empty-password
published: 2026-06-04
password: ""
lang: zh
---
Public journal with empty password
`)

    // Password-marked entries across posts, notes, journals, and dynamic collections
    await writeFixture(projectRoot, 'content/posts/protected-post.md', `---
title: Protected Post
slug: protected-post
published: 2026-06-05
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_POST_MARKER
`)
    await writeFixture(projectRoot, 'content/notes/protected-note.md', `---
title: Protected Note
slug: protected-note
published: 2026-06-06
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_NOTE_MARKER
`)
    await writeFixture(projectRoot, 'content/journals/protected-journal.md', `---
title: Protected Journal
slug: protected-journal
published: 2026-06-07
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_JOURNAL_MARKER
`)
    await writeFixture(projectRoot, 'content/wiki/protected-dynamic.md', `---
title: Protected Dynamic Entry
slug: protected-dynamic
published: 2026-06-08
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_DYNAMIC_MARKER
`)
    await writeFixture(projectRoot, 'content/posts/numeric-password.md', `---
title: Numeric Password Post
slug: numeric-password
published: 2026-06-09
password: 123456
lang: zh
---
Numeric password body
`)

    const map = buildLastmodMap({
      projectRoot,
      enabledBuiltIns: ['posts', 'notes', 'journals'],
      dynamicFolders: ['wiki'],
      allLocales: ['zh', 'en', 'ja'],
      defaultLocale: 'zh',
      base: '',
    })

    // Public entries must remain present
    assert.ok(map.has('/posts/public-control'), 'public control post must be in lastmod map')
    assert.ok(map.has('/posts/whitespace-password'), 'whitespace-only password post must remain public')
    assert.ok(map.has('/notes/null-password'), 'null password note must remain public')
    assert.ok(map.has('/journals/empty-password'), 'empty password journal must remain public')

    // Password-marked entries must be excluded
    assert.equal(map.has('/posts/protected-post'), false, 'protected post must be excluded from lastmod map')
    assert.equal(map.has('/notes/protected-note'), false, 'protected note must be excluded from lastmod map')
    assert.equal(map.has('/journals/protected-journal'), false, 'protected journal must be excluded from lastmod map')
    assert.equal(map.has('/wiki/protected-dynamic'), false, 'protected dynamic entry must be excluded from lastmod map')
    assert.equal(map.has('/posts/numeric-password'), false, 'numeric password post must be excluded from lastmod map')
  }
  finally {
    await rm(projectRoot, { recursive: true, force: true })
  }
})

test('content.config.ts normalizes password and marks password entries as drafts in posts, notes, and journals', async () => {
  const source = await readFile(new URL('../src/content.config.ts', import.meta.url), 'utf8')

  assert.match(source, /function hasPassword\(/, 'content.config.ts must define a shared hasPassword helper')

  const passwordFieldMatches = source.match(/password:\s*z\.preprocess\(/g) ?? []
  assert.equal(
    passwordFieldMatches.length,
    3,
    'posts, notes, and journals schemas must all normalize password explicitly',
  )

  const draftTransformMatches = source.match(/const draft = data\.draft \|\| !data\.title \|\| hasPassword\(data\.password\)/g) ?? []
  assert.equal(
    draftTransformMatches.length,
    3,
    'posts, notes, and journals transforms must all mark non-empty password entries as drafts',
  )
})

test('AI_USAGE.md documents that password-marked entries fail closed as unpublished drafts', async () => {
  const doc = await readFile(new URL('../AI_USAGE.md', import.meta.url), 'utf8')
  assert.match(
    doc,
    /\|\s*`password`\s*\|.*fails closed as an unpublished draft.*not published publicly/i,
    'AI_USAGE.md must document that password-marked entries fail closed as unpublished drafts',
  )
})

async function walkFiles(dir: string): Promise<string[]> {
  const results: string[] = []
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const fullPath = join(dir, entry.name)
    if (entry.isDirectory()) {
      results.push(...await walkFiles(fullPath))
    }
    else {
      results.push(fullPath)
    }
  }
  return results
}

test('consumer Astro build omits password-marked entries across posts, notes, journals, and dynamic collections', async (t) => {
  const root = await mkdtemp(join(REPO_ROOT, '.tmp-password-draft-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(join(root, 'src'), { recursive: true })
  await symlink(join(REPO_ROOT, 'public'), join(root, 'public'))

  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'password-draft-fixture', type: 'module', private: true }),
  )
  await writeFile(
    join(root, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config'\nimport retypeset from '../integration.ts'\nexport default defineConfig({ site: 'https://example.com', integrations: [retypeset()] })\n`,
  )
  await writeFile(
    join(root, 'src/content.config.ts'),
    `export { collections } from '../../src/content.config.ts'\n`,
  )
  await writeFile(
    join(root, 'retypeset.config.yaml'),
    `site:
  title: Password Draft Test
  author: Tester
  url: https://example.com
global:
  locale: zh
  moreLocales: [en, ja]
`,
  )

  await writeFixture(root, 'content/posts/public-control.md', `---
title: Public Control Post
slug: public-control
published: 2026-06-01
lang: zh
---
CANARY_PUBLIC_CONTROL_MARKER
`)
  await writeFixture(root, 'content/wiki/public-dynamic.md', `---
title: Public Dynamic Entry
slug: public-dynamic
published: 2026-06-01
lang: zh
---
CANARY_PUBLIC_DYNAMIC_MARKER
`)
  await writeFixture(root, 'content/posts/protected-post.md', `---
title: Protected Post
slug: protected-post
published: 2026-06-02
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_POST_MARKER
`)
  await writeFixture(root, 'content/journals/protected-journal.md', `---
title: Protected Journal
slug: protected-journal
published: 2026-06-03
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_JOURNAL_MARKER
`)
  await writeFixture(root, 'content/notes/protected-note.md', `---
title: Protected Note
slug: protected-note
published: 2026-06-04
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_NOTE_MARKER
`)
  await writeFixture(root, 'content/wiki/protected-dynamic.md', `---
title: Protected Dynamic Entry
slug: protected-dynamic
published: 2026-06-05
password: "canary-password-marker"
lang: zh
---
CANARY_PROTECTED_DYNAMIC_MARKER
`)

  execFileSync(join(REPO_ROOT, 'node_modules/.bin/astro'), ['build'], {
    cwd: root,
    stdio: 'pipe',
  })

  const distDir = join(root, 'dist')
  const builtFiles = await walkFiles(distDir)
  const textExts = ['.html', '.xml', '.txt']
  const protectedMarkers = [
    'CANARY_PROTECTED_POST_MARKER',
    'CANARY_PROTECTED_JOURNAL_MARKER',
    'CANARY_PROTECTED_NOTE_MARKER',
    'CANARY_PROTECTED_DYNAMIC_MARKER',
    'canary-password-marker',
  ]

  let foundPublicControlHtml = false
  let foundPublicControlFeed = false
  let foundPublicControlLlms = false
  let foundPublicDynamicHtml = false

  for (const file of builtFiles) {
    const rel = file.slice(distDir.length + 1).replace(/\\/g, '/')
    assert.doesNotMatch(
      rel,
      /protected-(?:post|journal|note|dynamic)/i,
      `protected artifact path must not be emitted: ${rel}`,
    )

    if (!textExts.some(ext => rel.endsWith(ext))) {
      continue
    }

    const content = await readFile(file, 'utf8')
    if (content.includes('CANARY_PUBLIC_CONTROL_MARKER')) {
      if (rel.endsWith('.html'))
        foundPublicControlHtml = true
      if (rel.endsWith('.xml'))
        foundPublicControlFeed = true
      if (rel.endsWith('.txt'))
        foundPublicControlLlms = true
    }
    if (content.includes('CANARY_PUBLIC_DYNAMIC_MARKER') && rel.endsWith('.html')) {
      foundPublicDynamicHtml = true
    }

    for (const marker of protectedMarkers) {
      assert.equal(
        content.includes(marker),
        false,
        `protected marker ${marker} must not appear in ${rel}`,
      )
    }

    if (/sitemap.*\.xml$/i.test(rel)) {
      assert.doesNotMatch(
        content,
        /protected-(?:post|journal|note|dynamic)/i,
        `protected URL must not appear in ${rel}`,
      )
    }
  }

  assert.ok(foundPublicControlHtml, 'public control post must appear in built HTML')
  assert.ok(foundPublicControlFeed, 'public control post must appear in RSS/Atom XML')
  assert.ok(foundPublicControlLlms, 'public control post must appear in llms*.txt')
  assert.ok(foundPublicDynamicHtml, 'public dynamic entry must appear in built HTML')
})
