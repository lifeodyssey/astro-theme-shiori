import type { Page, TestInfo } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:4321'
const POST = '/posts/share-html-geo-webmcp-mcp-retrospective'
const QUERY = '全部 2,711 条 MCP 分享'
type InputMethod = 'pointer' | 'touch' | 'keyboard'

test.beforeEach(async ({ page }) => {
  await page.route('**/*', route => new URL(route.request().url()).origin === BASE_URL ? route.continue() : route.abort())
})

async function readingState(page: Page) {
  return page.evaluate(() => {
    const describe = (element: Element | null) => element
      ? { tag: element.tagName, id: element.id, text: element.textContent?.trim(), rect: element.getBoundingClientRect().toJSON() }
      : null
    const registry = (CSS as typeof CSS & { highlights?: Map<string, Set<Range>> }).highlights
    const ranges = Array.from(registry || []).flatMap(([name, highlight]) => Array.from(highlight).map(range => ({ name, text: range.toString(), rect: range.getBoundingClientRect().toJSON() })))
    return {
      scrollY,
      viewport: { width: innerWidth, height: innerHeight },
      active: describe(document.activeElement),
      activeIsSelected: document.activeElement === document.querySelector('[data-article-find-content] [tabindex="-1"]'),
      selected: describe(document.querySelector('[data-article-find-content] [tabindex="-1"]')),
      ranges,
      findOpen: document.querySelector<HTMLDialogElement>('#article-find-dialog')!.open,
      tocOpen: document.querySelector<HTMLDetailsElement>('#toc-container')!.open,
      query: document.querySelector<HTMLInputElement>('[data-find-input]')!.value,
      selectionId: document.querySelector('[data-find-result][aria-current="true"]')?.getAttribute('data-find-result'),
    }
  })
}

async function dockState(page: Page) {
  return page.evaluate(() => {
    const describe = (element: Element) => {
      const style = getComputedStyle(element)
      const keys = ['display', 'flex', 'flexBasis', 'flexGrow', 'flexShrink', 'minWidth', 'maxWidth', 'width', 'overflow', 'overflowX', 'overflowY', 'whiteSpace', 'position', 'zIndex'] as const
      return { tag: element.tagName, id: element.id, text: element.textContent?.trim().slice(0, 180), rect: element.getBoundingClientRect().toJSON(), style: Object.fromEntries(keys.map(key => [key, style[key]])) }
    }
    const elements = Object.fromEntries(['#reading-toc-dock', '#toc-container', '#toc-toggle', '#toc-current-section', '.toc-label', '.toc-chevron', '[data-article-find-reopen]'].map((selector) => {
      const element = document.querySelector(selector)!
      const parents = []
      for (let parent = element.parentElement; parent; parent = parent.parentElement)
        parents.push(describe(parent))
      return [selector, { ...describe(element), parents }]
    }))
    const rect = document.querySelector('[data-article-find-reopen]')!.getBoundingClientRect()
    const hits = [0.2, 0.5, 0.8].flatMap(y => [0.2, 0.5, 0.8].map((x) => {
      const point = { x: rect.x + rect.width * x, y: rect.y + rect.height * y }
      const target = document.elementFromPoint(point.x, point.y)
      return { ...point, target: target?.outerHTML.slice(0, 500), hitsFind: Boolean(target?.closest('[data-article-find-reopen]')), hitsToc: Boolean(target?.closest('#toc-toggle')) }
    }))
    return { elements, hits, center: { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 } }
  })
}

async function attach(testInfo: TestInfo, name: string, value: unknown) {
  await testInfo.attach(name, { body: JSON.stringify(value), contentType: 'application/json' })
}

async function selectDeepSentence(page: Page, method: InputMethod) {
  await page.goto(`${BASE_URL}${POST}`)
  await page.waitForFunction(() => document.fonts.status === 'loaded' && document.getAnimations()
    .filter(animation => animation.effect?.getTiming().iterations !== Infinity)
    .every(animation => animation.playState === 'finished' || animation.playState === 'idle'))
  if (method === 'keyboard')
    await page.keyboard.press('/')
  else if (method === 'touch')
    await page.locator('.article-find-open').tap()
  else
    await page.locator('.article-find-open').click()
  await page.locator('[data-find-input]').fill(QUERY)
  const result = page.locator('[data-find-result]')
  await expect(result).toHaveCount(1)
  const selectedId = await result.getAttribute('data-find-result')
  if (method === 'keyboard') {
    await page.keyboard.press('ArrowDown')
    await page.keyboard.press('Enter')
  }
  else if (method === 'touch') {
    await result.tap()
  }
  else {
    await result.click()
  }
  await expect(page.locator('#article-find-dialog')).not.toHaveAttribute('open', '')
  await page.waitForFunction(() => scrollY > innerHeight * 2)
  const expectedSection = await page.evaluate(() => {
    const heading = Array.from(document.querySelectorAll('[data-article-find-content] :is(h1,h2,h3,h4,h5,h6)'))
      .filter(heading => Boolean(heading.compareDocumentPosition(document.activeElement!) & Node.DOCUMENT_POSITION_FOLLOWING))
      .at(-1)
    return heading?.textContent?.trim()
  })
  expect(expectedSection).toBeTruthy()
  // IntersectionObserver must publish the selected paragraph's actual chapter first.
  await expect(page.locator('#toc-current-section')).toHaveText(expectedSection!)
  const state = await readingState(page)
  expect(state.selected?.text).toContain(QUERY)
  expect(state.ranges.map(range => range.text)).toEqual([QUERY])
  return { selectedId, state }
}

async function assertRetained(page: Page, selectedId: string | null) {
  await expect(page.locator('[data-find-input]')).toHaveValue(QUERY)
  await expect(page.locator('[data-find-result]')).toHaveCount(1)
  await expect(page.locator('[data-find-result][aria-current="true"]')).toHaveAttribute('data-find-result', selectedId!)
}

async function rotateAndClose(page: Page, testInfo: TestInfo, selectedId: string | null) {
  await page.setViewportSize({ width: 768, height: 900 })
  await page.waitForFunction(() => innerWidth === 768)
  const rotated = await readingState(page)
  expect(rotated.ranges[0].rect.top).toBeGreaterThanOrEqual(0)
  expect(rotated.ranges[0].rect.bottom).toBeLessThan(rotated.viewport.height)
  await page.keyboard.press('Escape')
  await expect(page.locator('#article-find-dialog')).not.toHaveAttribute('open', '')
  const closed = await readingState(page)
  await attach(testInfo, 'rotation-and-close', { rotated, closed })
  expect(closed.activeIsSelected).toBe(true)
  expect(closed.active?.tag).not.toBe('BODY')
  expect(closed.ranges.map(range => range.text)).toEqual([QUERY])
  expect(closed.ranges[0].rect.top).toBeGreaterThanOrEqual(0)
  expect(closed.ranges[0].rect.bottom).toBeLessThan(closed.viewport.height)
  expect(closed.active!.rect.bottom).toBeGreaterThan(0)
  expect(closed.active!.rect.top).toBeLessThan(closed.viewport.height)
  expect(closed.scrollY).toBe(rotated.scrollY)
  expect(closed.scrollY).toBeGreaterThan(closed.viewport.height)
  await page.keyboard.press('/')
  await expect(page.locator('#article-find-dialog')).toHaveAttribute('open', '')
  await assertRetained(page, selectedId)
  expect((await readingState(page)).scrollY).toBe(closed.scrollY)
}

for (const method of ['pointer', 'touch', 'keyboard'] as const) {
  test.describe(method, () => {
    test.use({ viewport: { width: 375, height: 900 }, hasTouch: method === 'touch' })
    test('deep mobile dock controls remain independent and preserve reading through rotation', async ({ page }, testInfo) => {
      const { selectedId, state: selected } = await selectDeepSentence(page, method)
      const toggle = await page.locator('#toc-toggle').boundingBox()
      expect(toggle).not.toBeNull()
      const chapterPoint = { x: toggle!.x + 12, y: toggle!.y + toggle!.height / 2 }
      const activateChapter = () => method === 'touch'
        ? page.touchscreen.tap(chapterPoint.x, chapterPoint.y)
        : page.mouse.click(chapterPoint.x, chapterPoint.y)
      await activateChapter()
      await expect(page.locator('#toc-container')).toHaveAttribute('open', '')
      await expect(page.locator('#article-find-dialog')).not.toHaveAttribute('open', '')
      expect(Math.abs((await readingState(page)).scrollY - selected.scrollY)).toBeLessThanOrEqual(1)
      if (method === 'keyboard')
        await page.keyboard.press('Enter')
      else
        await activateChapter()
      await expect(page.locator('#toc-container')).not.toHaveAttribute('open', '')
      const dock = await dockState(page)
      if (method === 'keyboard') {
        await page.keyboard.press('Tab')
        await expect(page.locator('[data-article-find-reopen]')).toBeFocused()
        await page.keyboard.press('Enter')
      }
      else if (method === 'touch') {
        await page.touchscreen.tap(dock.center.x, dock.center.y)
      }
      else {
        await page.mouse.click(dock.center.x, dock.center.y)
      }
      const reopened = await readingState(page)
      await attach(testInfo, 'deep-dock-hit-and-activation', { selected, dock, reopened })
      expect({ hitCount: dock.hits.filter(hit => hit.hitsFind).length, findOpen: reopened.findOpen, tocOpen: reopened.tocOpen })
        .toEqual({ hitCount: 9, findOpen: true, tocOpen: false })
      await assertRetained(page, selectedId)
      expect(Math.abs(reopened.scrollY - selected.scrollY)).toBeLessThanOrEqual(1)
      await page.keyboard.press('Escape')
      await expect(page.locator('[data-article-find-reopen]')).toBeFocused()
      expect(Math.abs((await readingState(page)).scrollY - selected.scrollY)).toBeLessThanOrEqual(1)
      await page.keyboard.press('Enter')
      await expect(page.locator('#article-find-dialog')).toHaveAttribute('open', '')
      await rotateAndClose(page, testInfo, selectedId)
    })
  })
}

test.describe('independent keyboard focus regression', () => {
  test.use({ viewport: { width: 375, height: 900 } })
  test('slash from the selected deep sentence restores on-screen focus after rotation', async ({ page }, testInfo) => {
    const { selectedId, state: selected } = await selectDeepSentence(page, 'keyboard')
    await attach(testInfo, 'selected-deep-reading', selected)
    await page.keyboard.press('/')
    await expect(page.locator('#article-find-dialog')).toHaveAttribute('open', '')
    expect(Math.abs((await readingState(page)).scrollY - selected.scrollY)).toBeLessThanOrEqual(1)
    await assertRetained(page, selectedId)
    await rotateAndClose(page, testInfo, selectedId)
  })
})
