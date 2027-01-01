import type { Page } from '@playwright/test'
import process from 'node:process'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.READING_TEST_ORIGIN || 'http://localhost:4321'

test.beforeEach(async ({ context }) => {
  await context.route('**/*', route => ['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort())
})

const DESKTOP_VIEWPORTS = [
  { label: '1024x768', width: 1024, height: 768 },
  { label: '1280x800', width: 1280, height: 800 },
  { label: '1440x900', width: 1440, height: 900 },
] as const

const ROUTES = ['/', '/timeline', '/search', '/about'] as const

interface Box {
  x: number
  y: number
  width: number
  height: number
  right: number
  bottom: number
}

function overlaps(a: Box | null, b: Box | null): boolean {
  if (!a || !b) {
    return false
  }
  return (
    a.x < b.right - 0.5
    && a.right > b.x + 0.5
    && a.y < b.bottom - 0.5
    && a.bottom > b.y + 0.5
  )
}

async function applyTextResize200(page: Page) {
  await page.addInitScript(() => {
    const inject = () => {
      if (document.getElementById('test-resize-200')) {
        return
      }
      const style = document.createElement('style')
      style.id = 'test-resize-200'
      style.textContent = 'html { font-size: 200% !important; }'
      ;(document.head || document.documentElement).appendChild(style)
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', inject, { once: true })
    }
    else {
      inject()
    }
    inject()
  })
}

async function findFirstArticleRoute(page: Page): Promise<string | null> {
  await page.goto(BASE_URL, { waitUntil: 'networkidle' })
  const firstPost = page.locator('a[href*="/posts/"]').first()
  if (await firstPost.count() > 0) {
    return await firstPost.getAttribute('href')
  }
  return null
}

test.describe('WCAG 2.2 SC 1.4.4 200% text resize single-column reflow', () => {
  test('desktop viewports at 100% text size keep multi-column right rail without regressions', async ({ page }) => {
    for (const vp of DESKTOP_VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      await page.goto(`${BASE_URL}/timeline`, { waitUntil: 'networkidle' })

      const metrics = await page.evaluate(() => {
        const rail = document.querySelector('.site-rail')
        const main = document.querySelector('main#main-content')
        const footer = document.querySelector('body > footer')
        if (!rail || !main || !footer) {
          return null
        }
        return {
          rootFontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
          railPosition: getComputedStyle(rail).position,
          footerPosition: getComputedStyle(footer).position,
          mainRight: main.getBoundingClientRect().right,
          railLeft: rail.getBoundingClientRect().left,
          railWidth: rail.getBoundingClientRect().width,
        }
      })

      expect(metrics, `100% desktop metrics at ${vp.label}`).not.toBeNull()
      expect(metrics!.rootFontSize).toBeCloseTo(16, 0)
      expect(metrics!.railPosition, `rail fixed at ${vp.label}`).toBe('fixed')
      expect(metrics!.footerPosition, `footer fixed at ${vp.label}`).toBe('fixed')
      expect(metrics!.mainRight, `main left of rail at ${vp.label}`).toBeLessThanOrEqual(metrics!.railLeft + 0.5)
      expect(metrics!.railWidth, `rail 14rem at ${vp.label}`).toBeCloseTo(224, 0)
    }
  })

  for (const vp of DESKTOP_VIEWPORTS) {
    test(`200% text resize reflows cleanly to single column with zero overlap or rail clipping at ${vp.label}`, async ({ page }) => {
      await page.setViewportSize({ width: vp.width, height: vp.height })
      const articleRoute = await findFirstArticleRoute(page)
      const routesToTest = articleRoute ? [...ROUTES, articleRoute] : [...ROUTES]

      await applyTextResize200(page)

      for (const route of routesToTest) {
        await page.goto(new URL(route, BASE_URL).toString(), { waitUntil: 'networkidle' })

        const audit = await page.evaluate(() => {
          const rail = document.querySelector('.site-rail') as HTMLElement | null
          const main = document.querySelector('main#main-content') as HTMLElement | null
          const footer = document.querySelector('body > footer') as HTMLElement | null
          const toc = document.querySelector('#reading-toc-dock') as HTMLElement | null
          if (!rail || !main || !footer) {
            return null
          }

          const toBox = (el: Element | null): Box | null => {
            if (!el) {
              return null
            }
            const r = el.getBoundingClientRect()
            return { x: r.x, y: r.y, width: r.width, height: r.height, right: r.right, bottom: r.bottom }
          }

          const navLinks = Array.from(footer.querySelectorAll('nav a')).map((el) => {
            const r = el.getBoundingClientRect()
            const railRect = footer.getBoundingClientRect()
            return {
              text: el.textContent?.trim() ?? '',
              clipped: r.left < railRect.left - 0.5 || r.right > railRect.right + 0.5 || r.top < railRect.top - 0.5 || r.bottom > railRect.bottom + 0.5,
            }
          })

          const controls = Array.from(rail.querySelectorAll('.shell-actions button, .shell-actions a')).filter(el => el.checkVisibility()).map((el) => {
            const r = el.getBoundingClientRect()
            const railRect = rail.getBoundingClientRect()
            return {
              id: el.id,
              clipped: r.left < railRect.left - 0.5 || r.right > railRect.right + 0.5 || r.top < railRect.top - 0.5 || r.bottom > railRect.bottom + 0.5,
            }
          })

          return {
            rootFontSize: Number.parseFloat(getComputedStyle(document.documentElement).fontSize),
            viewportHeight: window.innerHeight,
            bottomPadding: Number.parseFloat(getComputedStyle(document.body).paddingBottom),
            railPosition: getComputedStyle(rail).position,
            footerPosition: getComputedStyle(footer).position,
            footerHeightVar: document.documentElement.style.getPropertyValue('--footer-height').trim(),
            backButtonDisplay: document.querySelector('#back-button')
              ? getComputedStyle(document.querySelector('#back-button')!).display
              : null,
            tocPosition: toc ? getComputedStyle(toc).position : null,
            railBox: toBox(rail),
            mainBox: toBox(main),
            footerBox: toBox(footer),
            tocBox: toBox(toc),
            railClippedHeight: Math.max(0, rail.scrollHeight - rail.clientHeight),
            navLinks,
            controls,
            scrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
          }
        })

        expect(audit, `audit at ${vp.label} (${route})`).not.toBeNull()
        expect(audit!.rootFontSize, `root font size 32px at ${vp.label} (${route})`).toBeCloseTo(32, 0)
        expect(audit!.railPosition, `rail in-flow at ${vp.label} (${route})`).not.toBe('fixed')
        expect(audit!.footerPosition, `footer in-flow at ${vp.label} (${route})`).not.toBe('fixed')
        expect(audit!.footerHeightVar, `--footer-height cleared in reflow at ${vp.label} (${route})`).toBe('')
        if (audit!.backButtonDisplay !== null) {
          expect(audit!.backButtonDisplay, `#back-button hidden in reflow at ${vp.label} (${route})`).toBe('none')
        }
        expect(audit!.railClippedHeight, `0px clipped height in .site-rail at ${vp.label} (${route})`).toBeLessThanOrEqual(1)
        expect(audit!.scrollWidth, `no horizontal overflow at ${vp.label} (${route})`).toBeLessThanOrEqual(audit!.innerWidth + 1)

        expect(overlaps(audit!.mainBox, audit!.railBox), `main overlaps rail at ${vp.label} (${route})`).toBe(false)
        expect(overlaps(audit!.mainBox, audit!.footerBox), `main overlaps footer at ${vp.label} (${route})`).toBe(false)
        expect(overlaps(audit!.railBox, audit!.footerBox), `rail overlaps footer at ${vp.label} (${route})`).toBe(false)
        if (audit!.tocBox) {
          if (vp.width / audit!.rootFontSize < 38.8125) {
            expect(audit!.tocPosition, `small effective viewport retains the mobile directory at ${vp.label} (${route})`).toBe('fixed')
            expect(audit!.tocBox.bottom).toBeCloseTo(audit!.viewportHeight, 0)
            expect(audit!.bottomPadding).toBeGreaterThanOrEqual(audit!.tocBox.height)
          }
          else {
            expect(audit!.tocPosition, `TOC in-flow at ${vp.label} (${route})`).not.toBe('fixed')
          }
          expect(overlaps(audit!.tocBox, audit!.railBox), `TOC overlaps rail at ${vp.label} (${route})`).toBe(false)
          expect(overlaps(audit!.tocBox, audit!.footerBox), `TOC overlaps footer at ${vp.label} (${route})`).toBe(false)
        }

        expect(audit!.navLinks.length, `nav links present at ${vp.label} (${route})`).toBeGreaterThanOrEqual(7)
        expect(audit!.navLinks.filter(item => item.clipped), `unclipped nav links at ${vp.label} (${route})`).toEqual([])
        expect(audit!.controls.length, `action controls present at ${vp.label} (${route})`).toBeGreaterThanOrEqual(2)
        expect(audit!.controls.filter(item => item.clipped), `unclipped controls at ${vp.label} (${route})`).toEqual([])
      }
    })
  }

  test('keyboard Tab order stays sequential at 200% text resize on 1280x800', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    await applyTextResize200(page)
    await page.goto(`${BASE_URL}/timeline`, { waitUntil: 'networkidle' })

    const readFocusedRegion = async () => await page.evaluate(() => {
      const el = document.activeElement
      if (!el || el === document.body) {
        return 'body'
      }
      if (el.classList.contains('skip-link')) {
        return 'skip'
      }
      if (el.closest('body > div > header')) {
        return 'header'
      }
      if (el.closest('.site-navigation')) {
        return 'nav'
      }
      if (el.closest('.shell-actions')) {
        return 'actions'
      }
      if (el.closest('main#main-content')) {
        return 'main'
      }
      if (el.closest('body > footer')) {
        return 'footer'
      }
      return 'other'
    })

    const regions: string[] = []
    const tabLimit = await page.locator('a[href], button, input, [tabindex="0"]').count() + 2
    let lastRegion = ''
    for (let i = 0; i < tabLimit; i++) {
      await page.keyboard.press('Tab')
      const region = await readFocusedRegion()
      if (region === 'body') {
        break
      }
      if (region !== lastRegion) {
        regions.push(region)
        lastRegion = region
      }
      if (region === 'footer') {
        break
      }
    }

    const hasMainFocusables = await page.evaluate(
      () => document.querySelectorAll('main#main-content a[href], main#main-content button, main#main-content [tabindex="0"]').length > 0,
    )
    const expected = hasMainFocusables
      ? ['skip', 'header', 'actions', 'main', 'nav', 'footer']
      : ['skip', 'header', 'actions', 'nav', 'footer']
    expect(regions).toEqual(expected)
  })

  test('article TOC stays a usable native disclosure at 200% on 1280x800', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 800 })
    const articleRoute = await findFirstArticleRoute(page)
    test.skip(!articleRoute, 'No article routes exist in standalone theme build')

    await applyTextResize200(page)
    await page.goto(new URL(articleRoute!, BASE_URL).toString(), { waitUntil: 'networkidle' })

    const tocContainer = page.locator('#toc-container')
    test.skip(await tocContainer.count() === 0, 'Article has no TOC headings')

    const tocToggle = page.locator('#toc-toggle')
    const tocLinks = page.locator('#toc-links-list a')

    expect(await tocContainer.evaluate(el => getComputedStyle(el).position)).not.toBe('fixed')
    await expect(tocToggle).toBeVisible()
    await expect(tocContainer).not.toHaveAttribute('open', '')
    await expect(tocLinks.first()).toBeHidden()

    await tocToggle.click()
    await expect(tocContainer).toHaveAttribute('open', '')
    await expect(tocLinks.first()).toBeVisible()

    await tocToggle.click()
    await expect(tocContainer).not.toHaveAttribute('open', '')
    await expect(tocLinks.first()).toBeHidden()

    await page.evaluate(() => {
      document.body.style.minHeight = '2400px'
      window.scrollTo(0, 400)
    })
    await tocToggle.scrollIntoViewIfNeeded()
    await tocToggle.click()
    await expect(tocLinks.last()).toHaveAttribute('href', /^#.+/)
    await expect(tocContainer).toHaveAttribute('open', '')
  })

  test('720x450 viewport (1440px @ 200% browser zoom) reflows cleanly with zero horizontal overflow', async ({ page }) => {
    await page.setViewportSize({ width: 720, height: 450 })
    const articleRoute = await findFirstArticleRoute(page)
    const routesToTest = articleRoute ? ['/', articleRoute] : ['/']

    for (const route of routesToTest) {
      await page.goto(new URL(route, BASE_URL).toString(), { waitUntil: 'networkidle' })
      const audit = await page.evaluate(() => {
        const rail = document.querySelector('.site-rail')
        const footer = document.querySelector('body > footer')
        const backBtn = document.querySelector('#back-button')
        return {
          railPosition: rail ? getComputedStyle(rail).position : null,
          footerPosition: footer ? getComputedStyle(footer).position : null,
          footerHeightVar: document.documentElement.style.getPropertyValue('--footer-height').trim(),
          backButtonDisplay: backBtn ? getComputedStyle(backBtn).display : null,
          scrollWidth: document.documentElement.scrollWidth,
          innerWidth: window.innerWidth,
        }
      })

      expect(audit.railPosition, `rail in-flow at 720x450 (${route})`).not.toBe('fixed')
      expect(audit.footerPosition, `footer in-flow at 720x450 (${route})`).not.toBe('fixed')
      expect(audit.footerHeightVar, `--footer-height cleared at 720x450 (${route})`).toBe('')
      if (audit.backButtonDisplay !== null) {
        expect(audit.backButtonDisplay, `#back-button hidden at 720x450 (${route})`).toBe('none')
      }
      expect(audit.scrollWidth, `no horizontal overflow at 720x450 (${route})`).toBeLessThanOrEqual(audit.innerWidth + 1)
    }
  })
})
