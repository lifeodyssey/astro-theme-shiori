import type { HTMLElement } from 'node-html-parser'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { createMarkdownProcessor } from '@astrojs/markdown-remark'
import { parse } from 'node-html-parser'
import remarkDirective from 'remark-directive'
import { ariaLabels } from '../src/i18n/aria.mjs'
import { rehypeScrollableRegions } from '../src/plugins/rehype-scrollable-regions.mjs'
import { remarkContainerDirectives } from '../src/plugins/remark-container-directives.mjs'

test('rehypeScrollableRegions wraps tables in focusable region div and avoids double-wrapping', () => {
  const tableNode = {
    type: 'element',
    tagName: 'table',
    properties: {},
    children: [
      {
        type: 'element',
        tagName: 'tbody',
        properties: {},
        children: [],
      },
    ],
  }

  const tree = {
    type: 'root',
    children: [tableNode],
  }

  const transform = rehypeScrollableRegions()
  transform(tree)
  // Running a second time must be idempotent
  transform(tree)

  assert.equal(tree.children.length, 1)
  const wrapper = tree.children[0] as any
  assert.equal(wrapper.tagName, 'div')
  assert.deepEqual(wrapper.properties.className, ['table-scroll-wrapper'])
  assert.equal(wrapper.properties.tabIndex, 0)
  assert.equal(wrapper.properties.role, 'region')
  assert.equal(wrapper.properties['aria-label'], 'Scrollable table')
  assert.equal(wrapper.children.length, 1)
  assert.equal(wrapper.children[0].tagName, 'table')
})

test('rehypeScrollableRegions annotates .katex-display blocks with tabindex and role="region"', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'span',
        properties: { className: ['katex-display'] },
        children: [
          {
            type: 'element',
            tagName: 'span',
            properties: { className: ['katex'] },
            children: [],
          },
        ],
      },
    ],
  }

  const transform = rehypeScrollableRegions()
  transform(tree)

  const katexDisplay = tree.children[0] as any
  assert.equal(katexDisplay.properties.tabIndex, 0)
  assert.equal(katexDisplay.properties.role, 'region')
  assert.equal(katexDisplay.properties['aria-label'], 'Scrollable equation')
})

test('rehypeScrollableRegions annotates .gallery-container with tabindex, role="region", and localized aria-label idempotently', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'div',
        properties: { className: ['gallery-container'] },
        children: [],
      },
    ],
  }

  const transform = rehypeScrollableRegions()
  transform(tree)
  // Running a second time must be idempotent
  transform(tree)

  const gallery = tree.children[0] as any
  assert.equal(gallery.properties.tabIndex, 0)
  assert.equal(gallery.properties.role, 'region')
  assert.equal(gallery.properties['aria-label'], ariaLabels.en.ariaScrollableGallery)
})

test('rehypeScrollableRegions preserves custom author attributes on .gallery-container', () => {
  const tree = {
    type: 'root',
    children: [
      {
        type: 'element',
        tagName: 'div',
        properties: {
          'className': ['gallery-container'],
          'tabIndex': -1,
          'role': 'group',
          'aria-label': 'Custom trip photos',
        },
        children: [],
      },
      {
        type: 'element',
        tagName: 'div',
        properties: {
          className: 'gallery-container extra-class',
          tabindex: '0',
          ariaLabel: 'CamelCase gallery label',
        },
        children: [],
      },
      {
        type: 'element',
        tagName: 'div',
        properties: {
          'className': ['gallery-container'],
          'aria-labelledby': 'gallery-heading',
        },
        children: [],
      },
      {
        type: 'element',
        tagName: 'div',
        properties: {
          className: ['gallery-container'],
          ariaLabelledBy: 'gallery-heading-camel',
        },
        children: [],
      },
    ],
  }

  rehypeScrollableRegions()(tree)

  const [first, second, third, fourth] = tree.children as any[]
  assert.equal(first.properties.tabIndex, -1)
  assert.equal(first.properties.role, 'group')
  assert.equal(first.properties['aria-label'], 'Custom trip photos')

  assert.equal(second.properties.tabindex, '0')
  assert.equal(second.properties.tabIndex, undefined)
  assert.equal(second.properties.role, 'region')
  assert.equal(second.properties.ariaLabel, 'CamelCase gallery label')
  assert.equal(second.properties['aria-label'], undefined)

  assert.equal(third.properties.tabIndex, 0)
  assert.equal(third.properties.role, 'region')
  assert.equal(third.properties['aria-labelledby'], 'gallery-heading')
  assert.equal(third.properties['aria-label'], undefined)

  assert.equal(fourth.properties.tabIndex, 0)
  assert.equal(fourth.properties.role, 'region')
  assert.equal(fourth.properties.ariaLabelledBy, 'gallery-heading-camel')
  assert.equal(fourth.properties['aria-label'], undefined)
})

test(':::gallery markdown renders a focusable region with localized aria-label across locales and fallback', async () => {
  const processor = await createMarkdownProcessor({
    remarkPlugins: [remarkDirective, remarkContainerDirectives],
    rehypePlugins: [[rehypeScrollableRegions, { defaultLocale: 'en' }]],
  })

  const markdown = ':::gallery\n![First](https://example.com/1.png)\n![Second](https://example.com/2.png)\n:::\n'

  for (const [locale, expectedLabel] of [
    ['en', ariaLabels.en.ariaScrollableGallery],
    ['zh', ariaLabels.zh.ariaScrollableGallery],
    ['ja', ariaLabels.ja.ariaScrollableGallery],
    ['fr', ariaLabels.en.ariaScrollableGallery],
  ] as const) {
    const rendered = await processor.render(markdown, {
      frontmatter: { lang: locale },
    })
    const doc = parse(rendered.code)
    const gallery = doc.querySelector('.gallery-container')
    assert.ok(gallery, `expected .gallery-container for locale "${locale}"`)
    assert.equal(gallery.getAttribute('tabindex'), '0')
    assert.equal(gallery.getAttribute('role'), 'region')
    assert.equal(gallery.getAttribute('aria-label'), expectedLabel)
  }
})

test('built pages expose top-level landmarks without enclosing aside and maintain valid heading outlines', async () => {
  const distDir = new URL('../dist/', import.meta.url)
  const candidateFiles = [
    'index.html',
    'en.html',
    'ja.html',
    'categories.html',
    'tags.html',
    'timeline.html',
    'notes.html',
    'journals.html',
    'search.html',
    '404.html',
  ]

  for (const file of candidateFiles) {
    const fileUrl = new URL(file, distDir)
    if (!existsSync(fileUrl)) {
      continue
    }

    const html = parse(await readFile(fileUrl, 'utf8'))

    // Requirement 1: Header, Navbar, and Footer must not be nested inside <aside>
    assert.equal(
      html.querySelector('aside[aria-label="Site chrome"]'),
      null,
      `${file} must not wrap site chrome in <aside aria-label="Site chrome">`,
    )
    assert.equal(html.querySelector('aside header'), null, `${file} must not nest <header> inside <aside>`)
    assert.equal(html.querySelector('aside footer'), null, `${file} must not nest <footer> inside <aside>`)

    const body = html.querySelector('body')
    assert.ok(body, `${file} must render <body>`)
    const bodyChildren = body.childNodes.filter(node => node.nodeType === 1) as HTMLElement[]

    const rail = bodyChildren.find(el => el.tagName === 'DIV' && el.querySelector('header') !== null)
    assert.ok(rail, `${file} must wrap site chrome in a neutral <div> rail`)
    assert.equal(rail.parentNode, body, `${file} right rail must be a direct child of <body>`)

    const railChildren = (rail.childNodes.filter(node => node.nodeType === 1) as HTMLElement[])
      .filter(el => el.tagName !== 'SCRIPT')
    assert.deepEqual(
      railChildren.map(el => el.tagName),
      ['HEADER', 'NAV', 'DIV'],
      `${file} rail must contain header, nav, and .shell-actions in DOM order`,
    )
    assert.ok(
      (railChildren[2].getAttribute('class') ?? '').split(/\s+/).includes('shell-actions'),
      `${file} rail third child must be .shell-actions`,
    )
    assert.equal(rail.querySelector('footer'), null, `${file} must not nest <footer> inside the right rail`)

    const header = html.querySelector('header')
    const nav = html.querySelector('body > div > nav')
    const actions = html.querySelector('.shell-actions')
    const main = html.querySelector('main#main-content')
    const footer = bodyChildren.find(el => el.tagName === 'FOOTER')
    assert.ok(header, `${file} must render <header>`)
    assert.ok(nav, `${file} must render <nav>`)
    assert.ok(actions, `${file} must render .shell-actions`)
    assert.ok(main, `${file} must render <main id="main-content">`)
    assert.ok(footer, `${file} must render <footer> as a direct child of <body>`)

    // Strict semantic DOM order: header -> nav -> actions -> main -> footer.
    const mainWrapper = bodyChildren.find(el => el === main.parentNode)
    assert.ok(mainWrapper, `${file} <main> must sit in a direct child wrapper of <body>`)
    assert.ok(
      bodyChildren.indexOf(rail) < bodyChildren.indexOf(mainWrapper)
      && bodyChildren.indexOf(mainWrapper) < bodyChildren.indexOf(footer),
      `${file} must place main before footer and after the right rail in DOM order`,
    )
    assert.ok(
      railChildren.indexOf(header) < railChildren.indexOf(nav)
      && railChildren.indexOf(nav) < railChildren.indexOf(actions),
      `${file} must keep header, nav, actions in DOM order`,
    )

    // No obsolete flex order-* utilities or max-lg:contents anywhere in body.
    for (const el of body.querySelectorAll('*')) {
      const classes = (el.getAttribute('class') ?? '').split(/\s+/).filter(Boolean)
      assert.ok(
        !classes.includes('max-lg:contents'),
        `${file} must not use max-lg:contents on <${el.tagName.toLowerCase()}>`,
      )
      for (const cls of classes) {
        assert.doesNotMatch(
          cls,
          /^(?:[a-z0-9-]+:)?order-(?:[1235]|none)$/,
          `${file} must not use obsolete flex order class "${cls}" on <${el.tagName.toLowerCase()}>`,
        )
      }
    }

    // Requirement 2 & 3: Exactly one <h1> and no skipped heading levels
    const headings = html.querySelectorAll('h1, h2, h3, h4, h5, h6')
    const h1s = html.querySelectorAll('h1')
    assert.equal(h1s.length, 1, `${file} must have exactly one <h1>, found ${h1s.length}`)

    let previousLevel = 0
    for (const heading of headings) {
      const level = Number(heading.tagName.slice(1))
      if (previousLevel > 0) {
        assert.ok(
          level <= previousLevel + 1,
          `${file} skipped heading level from h${previousLevel} to h${level}`,
        )
      }
      else {
        assert.equal(level, 1, `${file} first heading must be h1, got h${level}`)
      }
      previousLevel = level
    }
  }
})
