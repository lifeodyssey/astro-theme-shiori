import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { parse } from 'node-html-parser'

const execFileAsync = promisify(execFile)
const REPO_ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

test('tag detail pages render compact header with localized all-tags link and omit full tag cloud', async (t) => {
  const root = await mkdtemp(join(REPO_ROOT, '.tmp-tag-page-header-test-'))
  t.after(() => rm(root, { recursive: true, force: true }))

  await mkdir(join(root, 'content/posts'), { recursive: true })
  await mkdir(join(root, 'src'), { recursive: true })
  await symlink(join(REPO_ROOT, 'public'), join(root, 'public'))

  await writeFile(
    join(root, 'package.json'),
    JSON.stringify({ name: 'tag-page-header-fixture', type: 'module', private: true }),
  )

  await writeFile(
    join(root, 'config.yaml'),
    `global:
  locale: zh
  moreLocales:
    - en
    - ja
`,
  )

  await writeFile(
    join(root, 'astro.config.mjs'),
    `import { defineConfig } from 'astro/config'\nimport retypeset from '../integration.ts'\nexport default defineConfig({ integrations: [retypeset({ config: './config.yaml' })] })\n`,
  )

  await writeFile(
    join(root, 'src/content.config.ts'),
    `export { collections } from '../../src/content.config.ts'\n`,
  )

  await writeFile(
    join(root, 'content/posts/ai-agent-zh.md'),
    `---
title: 中文智能体指南
published: 2026-01-10
lang: zh
tags:
  - AI Agent
  - CI/CD
  - TypeScript
---

中文测试内容。
`,
  )

  await writeFile(
    join(root, 'content/posts/ai-agent-en.md'),
    `---
title: English Agent Guide
published: 2026-01-11
lang: en
tags:
  - AI Agent
  - CI/CD
  - TypeScript
---

English test content.
`,
  )

  await writeFile(
    join(root, 'content/posts/ai-agent-ja.md'),
    `---
title: 日本語エージェントガイド
published: 2026-01-12
lang: ja
tags:
  - AI Agent
  - TypeScript
---

日本語テスト内容。
`,
  )

  const astroBin = join(REPO_ROOT, 'node_modules/.bin/astro')
  await execFileAsync(astroBin, ['build'], {
    cwd: root,
    maxBuffer: 10 * 1024 * 1024,
  })

  const distDir = join(root, 'dist')

  const detailCases = [
    {
      rel: 'tags/AI Agent.html',
      tag: 'AI Agent',
      expectedHref: '/tags',
      expectedLabel: '全部标签',
      expectedPostTitle: '中文智能体指南',
      expectedCount: '1 篇文章',
    },
    {
      rel: 'tags/CI%2FCD.html',
      tag: 'CI/CD',
      expectedHref: '/tags',
      expectedLabel: '全部标签',
      expectedPostTitle: '中文智能体指南',
      expectedCount: '1 篇文章',
    },
    {
      rel: 'en/tags/AI Agent.html',
      tag: 'AI Agent',
      expectedHref: '/en/tags',
      expectedLabel: 'All tags',
      expectedPostTitle: 'English Agent Guide',
      expectedCount: '1 posts in total',
    },
    {
      rel: 'en/tags/CI%2FCD.html',
      tag: 'CI/CD',
      expectedHref: '/en/tags',
      expectedLabel: 'All tags',
      expectedPostTitle: 'English Agent Guide',
      expectedCount: '1 posts in total',
    },
    {
      rel: 'ja/tags/AI Agent.html',
      tag: 'AI Agent',
      expectedHref: '/ja/tags',
      expectedLabel: 'すべてのタグ',
      expectedPostTitle: '日本語エージェントガイド',
      expectedCount: '1 件の記事',
    },
  ]

  for (const item of detailCases) {
    const html = parse(await readFile(join(distDir, item.rel), 'utf8'))

    assert.equal(
      html.querySelector('ul[data-pagefind-ignore]'),
      null,
      `${item.rel} must not embed a TagList cloud`,
    )

    const heading = html.querySelector('main h1')
    assert.ok(heading, `${item.rel} must render a tag heading`)
    assert.equal(heading.text.trim(), item.tag)

    const meta = html.querySelector('main section > p')
    assert.ok(meta, `${item.rel} must render the compact tag header metadata`)
    assert.ok(meta.text.includes(item.expectedCount), `${item.rel} must include post count "${item.expectedCount}"`)

    const allTagsLink = meta.querySelector(`a[href="${item.expectedHref}"]`)
    assert.ok(allTagsLink, `${item.rel} must link to localized tags index "${item.expectedHref}"`)
    assert.ok(
      allTagsLink.text.includes(item.expectedLabel),
      `${item.rel} all-tags link must include localized label "${item.expectedLabel}"`,
    )

    const postLinks = html.querySelectorAll('main ul li a')
    assert.ok(
      postLinks.some(a => a.text.trim() === item.expectedPostTitle),
      `${item.rel} must list matching post "${item.expectedPostTitle}"`,
    )
  }

  // Dedicated /tags index pages keep the full locale tag cloud
  for (const indexRel of ['tags.html', 'en/tags.html', 'ja/tags.html']) {
    const indexHtml = parse(await readFile(join(distDir, indexRel), 'utf8'))
    const cloud = indexHtml.querySelector('ul[data-pagefind-ignore]')
    assert.ok(cloud, `${indexRel} must retain the full locale tag cloud`)
    assert.ok(
      cloud.querySelectorAll('li a').length >= 2,
      `${indexRel} tag cloud must render multiple tag items`,
    )
  }

  // Post detail pages keep their footer tag list
  const postHtml = parse(await readFile(join(distDir, 'en/posts/ai-agent-en.html'), 'utf8'))
  const postTagList = postHtml.querySelector('#post-content ul[data-pagefind-ignore]')
  assert.ok(postTagList, 'post detail page must retain footer TagList')
  assert.equal(postTagList.querySelectorAll('li a').length, 3)
})
