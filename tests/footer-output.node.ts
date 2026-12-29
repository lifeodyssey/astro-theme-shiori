import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { parse } from 'node-html-parser'

// Run after the standalone production build. The old Footer rendered valid
// links in dev but truncated the XML extension only in production.
const locales = [
  { name: 'Chinese', page: 'index.html', prefix: '', expectedCredit: '由 Astro 与 Retypeset 驱动' },
  { name: 'English', page: 'en.html', prefix: '/en', expectedCredit: 'Powered by Astro and Retypeset' },
  { name: 'Japanese', page: 'ja.html', prefix: '/ja', expectedCredit: 'Astro と Retypeset で構築' },
]

for (const { name, page, prefix, expectedCredit } of locales) {
  test(`${name} production footer links to the generated feed and renders localized credits`, async () => {
    const html = parse(await readFile(new URL(`../dist/${page}`, import.meta.url), 'utf8'))
    const footer = html.querySelector('footer')
    assert.ok(footer, `${page} must render a footer`)
    const link = footer.querySelectorAll('a').find(anchor => anchor.textContent.trim() === 'RSS')
    assert.ok(link, `${page} must render the configured RSS subscription link`)
    assert.equal(link.getAttribute('href'), `${prefix}/atom.xml`)
    assert.equal(link.getAttribute('data-astro-prefetch'), 'false')
    assert.equal(link.getAttribute('target'), '_blank')
    assert.ok(link.getAttribute('rel')?.split(/\s+/).includes('noopener'))

    const paragraphs = footer.querySelectorAll('p')
    const creditParagraph = paragraphs.at(-1)
    assert.ok(creditParagraph, `${page} must render a footer credit paragraph`)
    assert.equal(
      creditParagraph.textContent.replace(/\s+/g, ' ').trim(),
      expectedCredit,
      `${page} must render localized footer credit`,
    )
    const astroLink = creditParagraph.querySelector('a[href="https://astro.build/"]')
    const retypesetLink = creditParagraph.querySelector('a[href="https://github.com/radishzzz/astro-theme-retypeset"]')
    assert.equal(astroLink?.textContent.trim(), 'Astro')
    assert.equal(retypesetLink?.textContent.trim(), 'Retypeset')
    assert.ok(
      astroLink?.getAttribute('class')?.split(/\s+/).includes('inline-link'),
      `${page} Astro credit link must include inline-link class`,
    )
    assert.ok(
      retypesetLink?.getAttribute('class')?.split(/\s+/).includes('inline-link'),
      `${page} Retypeset credit link must include inline-link class`,
    )
    if (name !== 'English') {
      assert.doesNotMatch(creditParagraph.textContent, /Powered by/i, `${page} must not render untagged English "Powered by"`)
    }

    const atom = await readFile(new URL(`../dist${prefix}/atom.xml`, import.meta.url), 'utf8')
    assert.equal(parse(atom).querySelector('feed')?.getAttribute('xmlns'), 'http://www.w3.org/2005/Atom')
    const rss = await readFile(new URL(`../dist${prefix}/rss.xml`, import.meta.url), 'utf8')
    assert.equal(parse(rss).querySelector('rss')?.getAttribute('version'), '2.0')
  })
}
