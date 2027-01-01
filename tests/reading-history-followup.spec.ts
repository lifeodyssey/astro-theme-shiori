import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const origin = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'
const MANUAL_SCROLL_PX = 120

declare global {
  interface Window {
    historyFollowupProbe: { readyPath: string, clickOffset: number, goCalls: Array<number | undefined> }
  }
}

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => ['localhost', '127.0.0.1'].includes(new URL(route.request().url()).hostname)
    ? route.continue()
    : route.abort())
  await context.addInitScript(() => {
    window.historyFollowupProbe = { readyPath: '', clickOffset: 0, goCalls: [] }
    const go = history.go.bind(history)
    history.go = (delta) => {
      window.historyFollowupProbe.goCalls.push(delta)
      go(delta)
    }
    document.addEventListener('astro:page-load', () => {
      window.historyFollowupProbe.readyPath = location.pathname
    })
    document.addEventListener('pointerdown', (event) => {
      const target = event.target
      const link = target instanceof Element ? target.closest('a[data-reading-item]') : null
      if (link)
        window.historyFollowupProbe.clickOffset = link.getBoundingClientRect().top
    }, { capture: true })
  })
})

async function settle(page: Page) {
  await page.waitForFunction(() => window.historyFollowupProbe.readyPath === location.pathname)
  await page.evaluate(() => document.fonts.ready)
  await page.waitForFunction(() => document.getAnimations().every(animation =>
    animation.effect?.getTiming().iterations === Infinity
    || animation.playState === 'finished' || animation.playState === 'idle'))
}

for (const returnMode of ['browser', 'footer']) {
  for (const width of [375, 768]) {
    test(`${returnMode} return saves the latest departing entry at ${width}px across repeated visits`, async ({ page }) => {
      await page.setViewportSize({ width: 375, height: 812 })
      await page.goto(`${origin}/`)
      await settle(page)
      await page.locator('a[href="/timeline"]:visible').first().click()
      await page.waitForURL(`${origin}/timeline`)
      await settle(page)
      for (let visit = 0; visit < 2; visit++) {
        const article = '/posts/claude-code-skills-plugins-guide'
        await page.locator(`a[data-reading-item][href="${article}"]`).first().click()
        await page.waitForURL(origin + article)
        await settle(page)
        const length = await page.evaluate(() => history.length)
        if (returnMode === 'browser')
          await page.goBack()
        else
          await page.locator('[data-reading-return]').click()
        await page.waitForURL(`${origin}/timeline`)
        await settle(page)
        expect(await page.evaluate(() => history.length), 'return must not push a duplicate list').toBe(length)
        await page.setViewportSize({ width: visit === 0 ? width : (width === 375 ? 768 : 375), height: 812 })
        const later = page.locator('a[data-reading-item][href="/posts/scipy-optimize"]').first()
        await later.scrollIntoViewIfNeeded()
        if (visit === 1) {
          const beforeWheel = await page.evaluate(() => window.scrollY)
          await page.mouse.wheel(0, MANUAL_SCROLL_PX)
          // CDP resolves wheel before the compositor necessarily applies it.
          // Measure the reader's position only after that real input has landed.
          await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(beforeWheel + MANUAL_SCROLL_PX)
        }
        await settle(page)
        const before = await later.boundingBox()
        expect(before).not.toBeNull()
        const anchor = await page.locator('[data-reading-list] a[data-reading-item]').evaluateAll((links) => {
          const visible = links.find(link => link.getBoundingClientRect().bottom > 80)
          return visible?.getAttribute('href')
        })
        expect(anchor).toBeTruthy()
        await page.goBack()
        await page.waitForURL(`${origin}/`)
        await settle(page)
        await page.goForward()
        await page.waitForURL(`${origin}/timeline`)
        await settle(page)
        await expect.poll(async () => Math.abs((await later.boundingBox())!.y - before!.y)).toBeLessThan(4)
        await expect(page.locator(`a[data-reading-item][href="${anchor}"]`).first()).toBeFocused()
        expect(await page.evaluate(() => history.length)).toBe(length)
      }
    })
  }
}

for (const prefix of ['', '/en', '/ja']) {
  test(`${prefix || 'zh'} absent Navigation API keeps the known year and entry through a real fallback link`, async ({ page, context }) => {
    await context.addInitScript(() => {
      Reflect.deleteProperty(window, 'navigation')
    })
    await page.setViewportSize({ width: 375, height: 812 })
    await page.goto(`${origin}${prefix}/timeline`)
    await settle(page)
    expect(await page.evaluate(() => 'navigation' in window)).toBe(false)
    await page.locator('[data-year-picker] select').selectOption('year-2024')
    await expect(page).toHaveURL(`${origin}${prefix}/timeline#year-2024`)
    expect(await page.evaluate(() => history.state)).toBeNull()
    const link = page.locator('#year-2024 a[data-reading-item]').first()
    const href = await link.getAttribute('href')
    await link.click()
    await page.waitForURL(origin + href)
    await settle(page)
    const offset = await page.evaluate(() => window.historyFollowupProbe.clickOffset)
    const length = await page.evaluate(() => history.length)
    const back = page.locator('[data-reading-return]')
    await expect(back).toHaveAttribute('href', `${prefix}/timeline#year-2024`)
    await back.click()
    await page.waitForURL(`${origin}${prefix}/timeline#year-2024`)
    await settle(page)
    await expect(page.locator(`a[data-reading-item][href="${href}"]`).first()).toBeFocused()
    await expect.poll(async () => Math.abs((await page.locator(`a[data-reading-item][href="${href}"]`).first().boundingBox())!.y - offset)).toBeLessThan(4)
    expect(await page.evaluate(() => history.length), 'unknown source entry uses a normal link, never a guessed history delta').toBe(length + 1)
    expect(await page.evaluate(() => window.historyFollowupProbe.goCalls), 'absence of Navigation API always uses the real fallback href').toEqual([])
  })
}

test('absent Navigation API does not carry a known source into a new tab or direct visit', async ({ page, context }) => {
  await context.addInitScript(() => {
    Reflect.deleteProperty(window, 'navigation')
  })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto(`${origin}/en/timeline`)
  await settle(page)
  expect(await page.evaluate(() => 'navigation' in window)).toBe(false)
  await page.locator('[data-year-picker] select').selectOption('year-2024')
  const link = page.locator('#year-2024 a[data-reading-item]').first()
  const href = await link.getAttribute('href')
  const popupPromise = context.waitForEvent('page')
  await link.click({ modifiers: ['ControlOrMeta'] })
  const popup = await popupPromise
  await settle(popup)
  expect(await popup.evaluate(() => 'navigation' in window)).toBe(false)
  await expect(popup.locator('[data-reading-return]')).toHaveAttribute('href', '/en')
  await popup.close()
  await page.goto(origin + href)
  await settle(page)
  await expect(page.locator('[data-reading-return]')).toHaveAttribute('href', '/en')
})
