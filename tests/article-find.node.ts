import assert from 'node:assert/strict'
import { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { after, before, test } from 'node:test'
import { chromium } from '@playwright/test'
import MarkdownIt from 'markdown-it'
import ts from 'typescript'

let browser: Awaited<ReturnType<typeof chromium.launch>>
before(async () => {
  browser = await chromium.launch({ headless: true })
})
after(async () => {
  await browser?.close()
})

const controls = `<section class="article-find" data-article-find data-lang="zh">
  <button hidden data-article-find-open>查找本文</button>
  <dialog class="article-find-dialog" aria-label="查找本文"><form method="dialog"><button>关闭</button></form>
    <label>查找本文<input type="search" data-find-input></label>
    <p data-find-status role="status"></p><div data-find-results></div>
  </dialog>
</section>`
const article = `<article data-article-find-root><h1 data-article-find-title>真实标题 MCP</h1>
  ${controls}<div data-article-find-content>
  <p>开篇 MCP 引言。</p><h2 id="one">第一节 MCP</h2>
  <p id="inline">这是 <em>MCP</em> 与 <a href="#note">MCP</a> 的同一句。另一句没有关键词。</p>
  <p hidden>隐藏 MCP。</p><p style="display:none">也隐藏 MCP。</p>
  <h3 id="two">第二节</h3><pre><code>MCP first\nMCP second</code><button>复制 MCP</button></pre>
  <table><tbody><tr><td>MCP 表格</td><td>别的单元</td></tr></tbody></table>
  <ol><li id="note"><p>脚注 MCP。<a data-footnote-backref href="#inline">↩</a></p></li></ol>
  </div><aside>版权 MCP</aside><div id="comments">评论 MCP</div></article>`

async function fixture(html = article, lang = 'zh', fallback = false) {
  const page = await browser.newPage({ viewport: { width: 375, height: 812 } })
  page.setDefaultTimeout(1500)
  await page.route('**/*', route => route.abort())
  await page.setContent(html)
  await page.addStyleTag({ content: readFileSync(new URL('../src/styles/article-find.css', import.meta.url), 'utf8') })
  const source = readFileSync(new URL('../src/utils/article-find.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 } }).outputText
  await page.evaluate(async ({ code, locale, fallback }) => {
    if (fallback)
      Object.defineProperty(window, 'Highlight', { value: undefined, configurable: true })
    const mod = await import(URL.createObjectURL(new Blob([code], { type: 'text/javascript' })))
    Object.assign(window, { findModule: mod, disposeFind: mod.initArticleFind(document.querySelector('[data-article-find]'), locale) })
  }, { code: compiled, locale: lang, fallback })
  return page
}

test('real sections, title and introduction; deduplicates sentences, preserves code lines and excludes chrome', async () => {
  const page = await fixture()
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  const texts = await page.locator('[data-find-result]').allTextContents()
  assert.equal(texts.length, 8)
  assert.equal(texts.filter(t => t.includes('同一句')).length, 1)
  assert.ok(texts.some(t => t.includes('真实标题')))
  assert.ok(texts.some(t => t.includes('开篇')))
  assert.ok(texts.includes('MCP first'))
  assert.ok(texts.includes('MCP second'))
  assert.ok(!texts.some(t => /隐藏|版权|评论|复制/.test(t)))
  assert.equal(await page.locator('details:not([open])').count(), 0)
  await page.close()
})

test('fallback keeps original inline elements and handlers across queries; multi-node phrase maps to exact original text', async () => {
  const page = await fixture(`<article data-article-find-root><h1 data-article-find-title>Title</h1>${controls}<div data-article-find-content><p id="split">一个 M<em>C</em><a href="#split">P</a> 例子。另一个 MCP。</p><details><summary>更多</summary><p>秘密 MCP。</p></details></div></article>`, 'zh', true)
  await page.evaluate(() => {
    const link = document.querySelector('#split a')!
    link.addEventListener('click', (event) => {
      event.preventDefault()
      link.setAttribute('data-clicked', 'yes')
    })
  })
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  assert.equal(await page.locator('[data-find-result]').count(), 2)
  await page.locator('[data-find-result]').first().click()
  assert.equal((await page.locator('[data-article-find-mark]').allTextContents()).join(''), 'MCP')
  assert.equal(await page.locator('#split').evaluate(el => el === document.activeElement), true)
  await page.locator('#split a').click()
  assert.equal(await page.locator('#split a').getAttribute('data-clicked'), 'yes')
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('另一个')
  assert.equal(await page.locator('[data-article-find-mark]').count(), 0)
  await page.locator('[data-find-result]').first().click()
  assert.equal(await page.locator('[data-article-find-mark]').textContent(), '另一个')
  assert.equal(await page.locator('#split em').textContent(), 'C')
  await page.close()
})

test('mobile return-to-results appears only after selection, empty query removes it, no network requests or shortcut theft', async () => {
  const page = await fixture(article.replace('</article>', '<button hidden data-article-find-open data-article-find-reopen>回到结果</button></article>'))
  let requests = 0
  page.on('request', () => {
    requests++
  })
  const opener = page.locator('[data-article-find-open]').first()
  const reopen = page.locator('[data-article-find-reopen]')
  assert.equal(await reopen.evaluate(el => (el as HTMLElement).hidden), true)
  await page.keyboard.press('/')
  await page.locator('input').fill('MCP')
  for (const locale of ['zh', 'ja']) {
    await page.locator('input').dispatchEvent('compositionstart', { data: locale })
    await page.locator('input').dispatchEvent('keydown', { key: 'Enter', isComposing: true })
    assert.equal(await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).open), true)
    await page.locator('input').dispatchEvent('compositionend', { data: locale })
  }
  await page.locator('input').press('Enter')
  assert.equal(await reopen.evaluate(el => (el as HTMLElement).hidden), false)
  await reopen.click()
  await page.locator('input').press('/')
  assert.equal(await page.locator('input').inputValue(), 'MCP/')
  await page.locator('input').fill('')
  assert.equal(await reopen.evaluate(el => (el as HTMLElement).hidden), true)
  await page.keyboard.press('Escape')
  await opener.click()
  assert.equal(await page.locator('input').evaluate(el => el.dispatchEvent(new KeyboardEvent('keydown', { key: 'f', ctrlKey: true, bubbles: true, cancelable: true }))), true)
  assert.equal(requests, 0)
  await page.close()
})

test('large real article retains all matching sentences and supports the last result', { skip: !process.env.ARTICLE_FIND_REAL_CONTENT }, async () => {
  const source = readFileSync(process.env.ARTICLE_FIND_REAL_CONTENT!, 'utf8').replace(/^---[\s\S]*?\n---\s*/, '')
  const html = new MarkdownIt({ html: false }).render(source)
  const page = await fixture(`<article data-article-find-root><h1 data-article-find-title>完整文章</h1>${controls}<div data-article-find-content>${html}</div></article>`, process.env.ARTICLE_FIND_REAL_LANG || 'zh')
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  const count = await page.locator('[data-find-result]').count()
  assert.ok(count > 6, `Full article has ${count} results, not a six-result fixture limit`)
  await page.locator('[data-find-result]').last().click()
  const selected = await page.evaluate(() => Array.from((CSS as unknown as { highlights: Map<string, Iterable<Range>> }).highlights.get('article-find-match')!).map(range => ({ text: range.toString(), top: range.getBoundingClientRect().top })))
  assert.ok(selected.every(hit => /MCP/i.test(hit.text)))
  assert.ok(selected.some(hit => hit.top >= 0 && hit.top < 812))
  process.stdout.write(`real ArticleFind: ${Buffer.byteLength(source)} bytes, ${count} matching sentences/headings\n`)
  await page.close()
})

test('phrase search treats visible line breaks as spacing and follows a shorter visual viewport', async () => {
  const page = await fixture(`<article data-article-find-root><h1 data-article-find-title>Title</h1>${controls}<div data-article-find-content><p>M<em>C</em>P<br>example.</p></div></article>`, 'en')
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP example')
  assert.equal(await page.locator('[data-find-result]').count(), 1)
  await page.setViewportSize({ width: 320, height: 420 })
  await page.waitForFunction(() => Number.parseFloat(document.querySelector('dialog')!.style.getPropertyValue('--article-find-viewport-height')) <= 420)
  const rect = await page.locator('dialog').boundingBox()
  assert.ok(rect && rect.y >= 0 && rect.y + rect.height <= 420)
  await page.close()
})

test('selected inline sentence has two exact marks without replacing links, emphasis or footnotes', async () => {
  const page = await fixture()
  await page.evaluate(() => {
    document.querySelector('#inline a')?.setAttribute('data-original', 'yes')
  })
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  await page.locator('[data-find-result]').filter({ hasText: '同一句' }).click()
  assert.equal(await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).open), false)
  const matches = await page.evaluate(() => {
    const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights
    return registry ? [...registry.get('article-find-match')!].map(r => r.toString()) : Array.from(document.querySelectorAll('mark[data-article-find-mark]')).map(n => n.textContent)
  })
  assert.deepEqual(matches, ['MCP', 'MCP'])
  assert.equal(await page.locator('#inline a[data-original]').count(), 1)
  assert.equal(await page.locator('#inline em').textContent(), 'MCP')
  assert.equal(await page.locator('[data-footnote-backref]').getAttribute('href'), '#inline')
  await page.close()
})

test('same query preserves collapsed groups and selection; new query expands all, clear and miss are announced', async () => {
  const page = await fixture()
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  await page.locator('[data-find-result]').filter({ hasText: '同一句' }).click()
  await page.locator('[data-article-find-open]').click()
  assert.equal(await page.locator('[data-find-result][aria-current="true"]').count(), 1)
  await page.locator('details summary').first().click()
  await page.keyboard.press('Escape')
  await page.locator('[data-article-find-open]').click()
  assert.equal(await page.locator('details:not([open])').count(), 1)
  await page.locator('input').fill('脚注')
  assert.equal(await page.locator('details:not([open])').count(), 0)
  await page.locator('input').fill('没有命中词')
  assert.match(await page.locator('[data-find-status]').textContent() || '', /没有|未找到/)
  await page.locator('input').fill('')
  assert.equal(await page.locator('[data-find-result]').count(), 0)
  await page.close()
})

test('IME Enter is untouched; arrows choose result; Escape restores focus; cleanup removes listeners and marks', async () => {
  const page = await fixture()
  await page.locator('[data-article-find-open]').click()
  await page.locator('input').fill('MCP')
  await page.locator('input').dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  assert.equal(await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).open), true)
  await page.locator('input').press('ArrowDown')
  await page.locator('input').press('Enter')
  assert.equal(await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).open), false)
  await page.locator('[data-article-find-open]').click()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.activeElement === document.querySelector('[data-article-find-open]'))
  assert.equal(await page.locator('[data-article-find-open]').evaluate(el => el === document.activeElement), true)
  await page.evaluate(() => {
    (window as unknown as { disposeFind: () => void }).disposeFind()
  })
  assert.equal(await page.locator('[data-article-find-open]').evaluate(el => (el as HTMLElement).hidden), true)
  await page.keyboard.press('/')
  assert.equal(await page.locator('dialog').evaluate(el => (el as HTMLDialogElement).open), false)
  await page.close()
})

test('no-heading Japanese and English articles split sentences without inventing sections', async () => {
  for (const [lang, body, query] of [['ja', 'MCPを読む。MCPを試す。', 'MCP'], ['en', 'Read MCP. Try MCP again!', 'MCP']]) {
    const page = await fixture(`<article data-article-find-root><h1 data-article-find-title>Title</h1>${controls}<div data-article-find-content><p>${body}</p></div></article>`, lang)
    await page.locator('[data-article-find-open]').click()
    await page.locator('input').fill(query)
    assert.equal(await page.locator('[data-find-result]').count(), 2)
    assert.equal(await page.locator('details').count(), 1)
    await page.close()
  }
})

test('entry opacity never removes the first seven passages from the cached index; permanent hidden content stays excluded', async () => {
  const entries = Array.from({ length: 7 }, (_, i) => `<p class="entry">入口${i + 1} MCP 和 MCP。</p>`).join('')
  const hidden = `<p style="opacity:0">永久透明 MCP。</p><p style="visibility:hidden">不可见 MCP。</p><p style="content-visibility:hidden">内容隐藏 MCP。</p><p aria-hidden="true">辅助隐藏 MCP。</p><div data-article-find-exclude>MCP 排除。</div><button>MCP 复制。</button><nav>MCP 导航。</nav><details><summary>展开</summary><p>折叠 MCP。</p></details>`
  const page = await fixture(`<article data-article-find-root><h1 data-article-find-title>标题</h1>${controls}<div data-article-find-content>${entries}${hidden}</div></article>`)
  const early = await page.evaluate(() => {
    const entries = Array.from(document.querySelectorAll<HTMLElement>('.entry'))
    entries.forEach((entry, i) => entry.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 500, delay: 150 + i * 50, fill: 'both' }))
    document.querySelector<HTMLButtonElement>('[data-article-find-open]')!.click()
    const input = document.querySelector<HTMLInputElement>('[data-find-input]')!
    input.value = 'MCP'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    return { opacity: entries.map(entry => getComputedStyle(entry).opacity), matches: Array.from(document.querySelectorAll('[data-find-result]')).map(el => el.textContent) }
  })
  assert.equal(early.opacity.length, 7)
  assert.ok(early.opacity.every(opacity => opacity === '0'))
  assert.deepEqual(early.matches, Array.from({ length: 7 }, (_, i) => `入口${i + 1} MCP 和 MCP。`))
  await page.evaluate(async () => {
    await Promise.all(document.getAnimations().map(animation => animation.finished))
  })
  await page.locator('input').fill('入口1')
  assert.equal(await page.locator('[data-find-result]').textContent(), '入口1 MCP 和 MCP。')
  await page.close()
})

test('CSS-hidden or disconnected mobile opener falls back to a visible trigger and keeps selected state', async () => {
  const page = await fixture(article.replace('</article>', '<button hidden data-article-find-open data-article-find-reopen>回到结果</button></article>'))
  await page.addStyleTag({ content: '@media (min-width: 621px) { [data-article-find-reopen] { display: none; } }' })
  const opener = page.locator('[data-article-find-open]').first()
  const reopen = page.locator('[data-article-find-reopen]')
  await opener.click()
  await page.locator('input').fill('MCP')
  await page.locator('[data-find-result]').filter({ hasText: '同一句' }).click()
  await reopen.click()
  await page.setViewportSize({ width: 768, height: 812 })
  await page.keyboard.press('Escape')
  assert.equal(await opener.evaluate(el => document.activeElement === el), true)
  await opener.click()
  assert.equal(await page.locator('[data-find-result][aria-current="true"]').count(), 1)
  await page.setViewportSize({ width: 375, height: 812 })
  await page.keyboard.press('Escape')
  assert.equal(await opener.evaluate(el => document.activeElement === el), true)
  await reopen.click()
  await reopen.evaluate(el => el.remove())
  await page.keyboard.press('Escape')
  assert.equal(await opener.evaluate(el => document.activeElement === el), true)
  await page.close()
})

test('expanding or collapsing a content <details> block invalidates the index and refreshes unchanged queries', async () => {
  const foldArticle = `<article data-article-find-root><h1 data-article-find-title>折叠测试</h1>${controls}<div data-article-find-content>
    <p id="visible-para">公开段落。</p>
    <details id="fold-section"><summary>展开详情</summary><p id="fold-secret">折叠里的暗语 token。</p></details>
  </div></article>`

  for (const fallback of [false, true]) {
    const page = await fixture(foldArticle, 'zh', fallback)
    const opener = page.locator('[data-article-find-open]').first()

    // 1. Search while <details> is collapsed: secret inside <details> must not match
    await opener.click()
    await page.locator('input').fill('暗语')
    assert.equal(await page.locator('[data-find-result]').count(), 0)

    // Close dialog, expand <details> via user click on <summary>, reopen with unchanged query
    await page.keyboard.press('Escape')
    await page.locator('#fold-section > summary').click()
    assert.equal(await page.locator('#fold-section').evaluate(el => (el as HTMLDetailsElement).open), true)

    await opener.click()
    assert.equal(await page.locator('input').inputValue(), '暗语')
    assert.equal(await page.locator('[data-find-result]').count(), 1)
    assert.match(await page.locator('[data-find-result]').first().textContent() || '', /折叠里的暗语/)

    // Selecting the now-visible match highlights it
    await page.locator('[data-find-result]').first().click()
    const highlightedAfterExpand = await page.evaluate(() => {
      const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights
      if (registry?.has('article-find-match'))
        return [...registry.get('article-find-match')!].map(r => r.toString())
      return Array.from(document.querySelectorAll('mark[data-article-find-mark]')).map(n => n.textContent)
    })
    assert.deepEqual(highlightedAfterExpand, ['暗语'])

    // 2. Collapse <details>: stale highlight clears on toggle and reopening with the same query drops hidden matches
    await page.locator('#fold-section > summary').click()
    assert.equal(await page.locator('#fold-section').evaluate(el => (el as HTMLDetailsElement).open), false)
    await page.waitForFunction(() => {
      const registry = (CSS as unknown as { highlights?: Map<string, Iterable<Range>> }).highlights
      const hasHighlight = Boolean(registry?.has('article-find-match'))
      const hasMarks = document.querySelectorAll('mark[data-article-find-mark]').length > 0
      return !hasHighlight && !hasMarks
    })

    await opener.click()
    assert.equal(await page.locator('input').inputValue(), '暗语')
    assert.equal(await page.locator('[data-find-result]').count(), 0)
    assert.equal(await page.locator('[data-find-result][aria-current="true"]').count(), 0)

    // 3. Toggling <details> while dialog is open refreshes results live
    await page.locator('#fold-section').evaluate((el) => {
      (el as HTMLDetailsElement).open = true
    })
    await page.waitForFunction(() => document.querySelectorAll('[data-find-result]').length === 1)
    await page.locator('#fold-section').evaluate((el) => {
      (el as HTMLDetailsElement).open = false
    })
    await page.waitForFunction(() => document.querySelectorAll('[data-find-result]').length === 0)

    // 4. Disposing cleans up the toggle listener without throwing on subsequent disclosure changes
    await page.evaluate(() => {
      (window as unknown as { disposeFind: () => void }).disposeFind()
      ;(document.querySelector('#fold-section') as HTMLDetailsElement).open = true
    })
    assert.equal(await page.locator('[data-find-result]').count(), 0)
    await page.close()
  }
})
