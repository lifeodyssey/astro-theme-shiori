import type { Page } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { expect, test } from '@playwright/test'

const BASE_URL = process.env.PLAYWRIGHT_BASE_URL || 'http://localhost:4321'

async function tabToElement(page: Page, selector: string, maxTabs = 40) {
  for (let i = 0; i < maxTabs; i++) {
    await page.keyboard.press('Tab')
    const isFocused = await page.evaluate(
      sel => document.activeElement?.matches(sel) ?? false,
      selector,
    )
    if (isFocused) {
      return
    }
  }
  throw new Error(`Could not reach ${selector} via Tab within ${maxTabs} presses`)
}

test.describe('Search modal keyboard focus, close focus restoration, and input labeling', () => {
  test('shows visible :focus-visible outline on search input and restores focus across all close paths', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })

    const searchButton = page.locator('#search-button')
    const modal = page.locator('#search-modal')
    const closeButton = page.locator('#close-search-modal')
    const searchInput = modal.locator('.pagefind-ui__search-input')

    // 1. Open via keyboard on #search-button
    await tabToElement(page, '#search-button')
    await expect(searchButton).toBeFocused()
    await page.keyboard.press('Enter')

    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toBeFocused()

    // Verify :focus-visible outline on .pagefind-ui__search-input (WCAG 2.2 SC 2.4.7)
    const focusOutline = await searchInput.evaluate((el) => {
      const style = getComputedStyle(el)
      return {
        matchesFocusVisible: el.matches(':focus-visible'),
        outlineStyle: style.outlineStyle,
        outlineWidth: Number.parseFloat(style.outlineWidth),
        outlineOffset: Number.parseFloat(style.outlineOffset),
      }
    })
    expect(focusOutline.matchesFocusVisible).toBe(true)
    expect(focusOutline.outlineStyle).toBe('solid')
    expect(focusOutline.outlineWidth).toBeGreaterThan(0)
    expect(focusOutline.outlineOffset).toBeGreaterThanOrEqual(2)

    // 2. Close via Escape -> focus returns to #search-button
    await page.keyboard.press('Escape')
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(searchButton).toBeFocused()

    // 3. Re-open and close via #close-search-modal button -> focus returns to #search-button
    await page.keyboard.press('Enter')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeFocused()
    await closeButton.click()
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(searchButton).toBeFocused()

    // 4. Re-open and close via backdrop click -> focus returns to #search-button
    await page.keyboard.press('Enter')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeFocused()
    await page.mouse.click(10, 10)
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(searchButton).toBeFocused()

    // 5. Re-open and close via Ctrl+K -> focus returns to #search-button
    await page.keyboard.press('Enter')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeFocused()
    await page.keyboard.press('Control+k')
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(searchButton).toBeFocused()
  })

  test('restores focus to triggering element on Ctrl+K and falls back to #search-button if disconnected', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })

    const modal = page.locator('#search-modal')
    const searchInput = modal.locator('.pagefind-ui__search-input')
    const searchButton = page.locator('#search-button')
    const siteTitleLink = page.locator('#site-title-link')

    // Focus another interactive element and open via Ctrl+K
    await siteTitleLink.focus()
    await expect(siteTitleLink).toBeFocused()
    await page.keyboard.press('Control+k')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeFocused()

    // Close via Escape -> focus returns to #site-title-link
    await page.keyboard.press('Escape')
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(siteTitleLink).toBeFocused()

    // Disconnected trigger edge case: open from a temporary button, remove it, then close
    await page.evaluate(() => {
      const tempBtn = document.createElement('button')
      tempBtn.id = 'temp-search-trigger'
      tempBtn.type = 'button'
      tempBtn.textContent = 'Temp trigger'
      document.body.appendChild(tempBtn)
      tempBtn.focus()
    })
    await page.keyboard.press('Control+k')
    await expect(modal).toHaveAttribute('open', '')
    await expect(searchInput).toBeFocused()

    await page.evaluate(() => {
      document.getElementById('temp-search-trigger')?.remove()
    })
    await page.keyboard.press('Escape')
    await expect(modal).not.toHaveAttribute('open', '')
    await expect(searchButton).toBeFocused()
  })

  test('labels modal Pagefind input in zh, en, and ja with zero axe label-title-only violations', async ({ page }) => {
    const cases = [
      { path: '/', expectedLabel: '搜索' },
      { path: '/en', expectedLabel: 'Search' },
      { path: '/ja', expectedLabel: '検索' },
    ]

    for (const { path, expectedLabel } of cases) {
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'networkidle' })
      await page.locator('#search-button').click()

      const modal = page.locator('#search-modal')
      const searchInput = modal.locator('.pagefind-ui__search-input')
      await expect(modal).toHaveAttribute('open', '')
      await expect(searchInput).toBeVisible()
      await expect(searchInput).toHaveAttribute('aria-label', expectedLabel)

      const axeResults = await new AxeBuilder({ page })
        .include('#search-modal')
        .withRules(['label-title-only', 'label'])
        .analyze()

      expect(axeResults.violations).toEqual([])

      await page.keyboard.press('Escape')
      await expect(modal).not.toHaveAttribute('open', '')
    }
  })

  test('labels /search and /en/search Pagefind inputs with zero axe label-title-only violations', async ({ page }) => {
    const cases = [
      { path: '/search', expectedLabel: '搜索' },
      { path: '/en/search', expectedLabel: 'Search' },
    ]

    for (const { path, expectedLabel } of cases) {
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'networkidle' })

      const searchInput = page.locator('#search .pagefind-ui__search-input')
      await expect(searchInput).toBeVisible()
      await expect(searchInput).toHaveAttribute('aria-label', expectedLabel)

      const axeResults = await new AxeBuilder({ page })
        .include('#search')
        .withRules(['label-title-only', 'label'])
        .analyze()

      expect(axeResults.violations).toEqual([])
    }
  })

  test('announces matching and zero-result queries in modal live region across locales without moving focus', async ({ page }) => {
    const cases = [
      {
        path: '/',
        matchingQuery: '关于',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /未找到|没有找到|0/,
      },
      {
        path: '/en',
        matchingQuery: 'About',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /no results/i,
      },
      {
        path: '/ja',
        matchingQuery: '概要',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /一致する情報はありませんでした|見つかりません|0/,
      },
    ]

    for (const { path, matchingQuery, noMatchQuery, expectedZeroPattern } of cases) {
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'networkidle' })

      const searchContainer = page.locator('#search-container')
      await expect(searchContainer).not.toHaveAttribute('data-no-results', /.*/)
      await expect(searchContainer).not.toHaveAttribute('data-results-found', /.*/)

      await page.locator('#search-button').click()

      const modal = page.locator('#search-modal')
      const searchInput = modal.locator('.pagefind-ui__search-input')
      const liveRegion = modal.locator('[data-pagefind-status]')

      await expect(modal).toHaveAttribute('open', '')
      await expect(searchInput).toBeVisible()
      await expect(searchInput).toBeFocused()

      // Exactly one sr-only status live region exists inside <dialog id="search-modal">
      await expect(liveRegion).toHaveCount(1)
      await expect(liveRegion).toHaveClass(/\bsr-only\b/)
      await expect(liveRegion).toHaveAttribute('role', 'status')
      await expect(liveRegion).toHaveAttribute('aria-live', 'polite')
      await expect(liveRegion).toHaveAttribute('aria-atomic', 'true')

      const isVisuallyHidden = await liveRegion.evaluate((el) => {
        const style = getComputedStyle(el)
        return style.position === 'absolute'
          && Number.parseFloat(style.width) <= 1
          && Number.parseFloat(style.height) <= 1
          && style.overflow === 'hidden'
      })
      expect(isVisuallyHidden).toBe(true)

      // Matching query: announces localized result count after debounce without moving focus
      await searchInput.fill(matchingQuery)
      const visibleMessage = modal.locator('.pagefind-ui__message')
      await expect(modal.locator('.pagefind-ui__results')).toBeVisible()
      const expectedMatchText = (await visibleMessage.textContent())?.trim() ?? ''
      expect(expectedMatchText.length).toBeGreaterThan(0)

      await expect(liveRegion).toHaveText(expectedMatchText, { timeout: 3000 })
      await expect(searchInput).toBeFocused()

      // Zero-results query: announces localized zero-results message without moving focus
      await searchInput.fill(noMatchQuery)
      await expect(visibleMessage).toHaveText(expectedZeroPattern, { timeout: 3000 })
      const expectedZeroText = (await visibleMessage.textContent())?.trim() ?? ''

      await expect(liveRegion).toHaveText(expectedZeroText, { timeout: 3000 })
      await expect(searchInput).toBeFocused()

      // Closing and reopening modal on the same page does not create duplicate live regions
      await page.keyboard.press('Escape')
      await expect(modal).not.toHaveAttribute('open', '')
      await page.locator('#search-button').click()
      await expect(modal).toHaveAttribute('open', '')
      await expect(liveRegion).toHaveCount(1)

      const axeResults = await new AxeBuilder({ page })
        .include('#search-modal')
        .analyze()
      expect(axeResults.violations).toEqual([])

      await page.keyboard.press('Escape')
      await expect(modal).not.toHaveAttribute('open', '')
    }
  })

  test('re-announces identical status messages via clear-and-repopulate rAF cycle', async ({ page }) => {
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const searchInput = modal.locator('.pagefind-ui__search-input')
    const liveRegion = modal.locator('[data-pagefind-status]')

    await expect(searchInput).toBeVisible()
    await searchInput.fill('zzznomatch99999')
    await expect(liveRegion).toContainText(/no results/i, { timeout: 3000 })

    // Record mutations on the live region and trigger an identical status update
    const observedSequence = await page.evaluate(async () => {
      const region = document.querySelector('#search-modal [data-pagefind-status]')!
      const msg = document.querySelector('#search-modal .pagefind-ui__message')!
      const initialText = msg.textContent ?? ''
      const updates: string[] = []

      const obs = new MutationObserver(() => {
        updates.push(region.textContent ?? '')
      })
      obs.observe(region, { childList: true, characterData: true, subtree: true })

      // Re-assign the exact same message text to simulate repeated identical status
      msg.textContent = ''
      msg.textContent = initialText

      await new Promise(resolve => setTimeout(resolve, 450))
      obs.disconnect()
      return { initialText: initialText.trim(), updates }
    })

    expect(observedSequence.updates).toContain('')
    expect(observedSequence.updates.at(-1)).toBe(observedSequence.initialText)
  })

  test('announces results on /search, /en/search, and /ja/search with zero axe violations and cleans up across View Transitions', async ({ page }) => {
    const cases = [
      {
        path: '/search',
        matchingQuery: '关于',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /未找到|没有找到|0/,
      },
      {
        path: '/en/search',
        matchingQuery: 'About',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /no results/i,
      },
      {
        path: '/ja/search',
        matchingQuery: '概要',
        noMatchQuery: 'zzznomatch99999',
        expectedZeroPattern: /一致する情報はありませんでした|見つかりません|0/,
      },
    ]

    for (const { path, matchingQuery, noMatchQuery, expectedZeroPattern } of cases) {
      await page.goto(`${BASE_URL}${path}`, { waitUntil: 'networkidle' })

      const searchSurface = page.locator('.search-container')
      const searchInput = searchSurface.locator('.pagefind-ui__search-input')
      const liveRegion = searchSurface.locator('[data-pagefind-status]')

      await expect(searchInput).toBeVisible()
      await expect(liveRegion).toHaveCount(1)
      await expect(liveRegion).toHaveClass(/\bsr-only\b/)
      await expect(liveRegion).toHaveAttribute('role', 'status')
      await expect(liveRegion).toHaveAttribute('aria-live', 'polite')
      await expect(liveRegion).toHaveAttribute('aria-atomic', 'true')

      // Matching query
      await searchInput.focus()
      await searchInput.fill(matchingQuery)
      const visibleMessage = searchSurface.locator('.pagefind-ui__message')
      await expect(searchSurface.locator('.pagefind-ui__results')).toBeVisible()
      const expectedMatchText = (await visibleMessage.textContent())?.trim() ?? ''
      expect(expectedMatchText.length).toBeGreaterThan(0)
      await expect(liveRegion).toHaveText(expectedMatchText, { timeout: 3000 })
      await expect(searchInput).toBeFocused()

      // Zero-results query
      await searchInput.fill(noMatchQuery)
      await expect(visibleMessage).toHaveText(expectedZeroPattern, { timeout: 3000 })
      const expectedZeroText = (await visibleMessage.textContent())?.trim() ?? ''
      await expect(liveRegion).toHaveText(expectedZeroText, { timeout: 3000 })
      await expect(searchInput).toBeFocused()

      const axeResults = await new AxeBuilder({ page })
        .include('.search-container')
        .analyze()
      expect(axeResults.violations).toEqual([])
    }

    // View Transitions navigation: navigate from /en/search to /en and back, ensuring no duplicate live regions
    await page.goto(`${BASE_URL}/en/search`, { waitUntil: 'networkidle' })
    await expect(page.locator('.search-container [data-pagefind-status]')).toHaveCount(1)

    await page.locator('#site-title-link').click()
    await page.waitForURL(`${BASE_URL}/en`)
    await page.locator('#search-button').click()
    await expect(page.locator('#search-modal [data-pagefind-status]')).toHaveCount(1)
    await page.keyboard.press('Escape')

    await page.goBack()
    await page.waitForURL(`${BASE_URL}/en/search`)
    await expect(page.locator('.search-container [data-pagefind-status]')).toHaveCount(1)
  })

  test('opens immediately with localized loading state and single-flights rapid opens', async ({ page }) => {
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })

    let scriptRequests = 0
    page.on('request', (request) => {
      if (request.url().includes('/pagefind/pagefind-ui.js')) {
        scriptRequests++
      }
    })
    await page.route('**/pagefind/pagefind-ui.js', async (route) => {
      await new Promise(resolve => setTimeout(resolve, 700))
      await route.continue()
    })

    await page.evaluate(() => {
      // `openSearchModal` is attached by the SearchModal script for global callers.
      const host = window as unknown as { openSearchModal?: () => Promise<void> }
      void host.openSearchModal?.()
      void host.openSearchModal?.()
    })

    const modal = page.locator('#search-modal')
    const status = page.locator('#search-modal-status')
    const searchInput = modal.locator('.pagefind-ui__search-input')

    await expect(modal).toHaveAttribute('open', '')
    await expect(status).toBeVisible()
    await expect(status).toHaveText('Loading search…')
    await expect(searchInput).toBeVisible()
    await expect(searchInput).toBeFocused()
    await expect(status).toBeHidden()
    expect(scriptRequests).toBe(1)
  })

  test('shows a localized error when Pagefind script fails and retries on reopen', async ({ page }) => {
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })
    await page.route('**/pagefind/pagefind-ui.js', route => route.abort())

    const modal = page.locator('#search-modal')
    const status = page.locator('#search-modal-status')

    await page.locator('#search-button').click()
    await expect(modal).toHaveAttribute('open', '')
    await expect(status).toBeVisible()
    await expect(status).toHaveText('Search is unavailable right now. Please try again later.')

    const box = await modal.boundingBox()
    expect(box?.height ?? 0).toBeGreaterThan(40)

    await page.keyboard.press('Escape')
    await expect(modal).not.toHaveAttribute('open', '')
    await page.unroute('**/pagefind/pagefind-ui.js')

    await page.locator('#search-button').click()
    await expect(modal).toHaveAttribute('open', '')
    await expect(modal.locator('.pagefind-ui__search-input')).toBeVisible()
    await expect(status).toBeHidden()
  })

  test('shows a localized error when pagefind-ui.css fails and retries on reopen', async ({ page }) => {
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })
    await page.route('**/pagefind/pagefind-ui.css', route => route.abort())

    const modal = page.locator('#search-modal')
    const status = page.locator('#search-modal-status')

    await page.locator('#search-button').click()
    await expect(modal).toHaveAttribute('open', '')
    await expect(status).toBeVisible()
    await expect(status).toHaveText('Search is unavailable right now. Please try again later.')

    await page.keyboard.press('Escape')
    await expect(modal).not.toHaveAttribute('open', '')
    await page.unroute('**/pagefind/pagefind-ui.css')

    await page.locator('#search-button').click()
    await expect(modal).toHaveAttribute('open', '')
    await expect(modal.locator('.pagefind-ui__search-input')).toBeVisible()
    await expect(status).toBeHidden()
  })

  test('re-attaches modal and Pagefind stylesheets after View Transitions navigation', async ({ page }) => {
    await page.goto(`${BASE_URL}/en`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()
    await expect(page.locator('#search-modal .pagefind-ui__search-input')).toBeVisible()
    await page.keyboard.press('Escape')

    await page.locator('a[href="/en/tags"]').first().click()
    await page.waitForURL(`${BASE_URL}/en/tags`)

    await page.locator('#search-button').click()
    const modal = page.locator('#search-modal')
    await expect(modal).toHaveAttribute('open', '')
    await expect(modal.locator('.pagefind-ui__search-input')).toBeVisible()

    const styleState = await page.evaluate(() => ({
      modalLinks: document.querySelectorAll('link[id="search-modal-css"]').length,
      pagefindLinks: document.querySelectorAll('link[id="pagefind-ui-css"]').length,
      borderBottom: getComputedStyle(document.querySelector('#search-modal .pagefind-ui__search-input')!).borderBottomStyle,
    }))
    expect(styleState.modalLinks).toBe(1)
    expect(styleState.pagefindLinks).toBe(1)
    expect(styleState.borderBottom).toBe('solid')
  })

  test('Pagefind modal shows no badge on same-language hits, collapses same-slug duplicates with cross-language badge, and has zero overflow at 320/375/1440px in light & dark mode', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await page.goto(`${BASE_URL}/`, { waitUntil: 'networkidle' })
    await page.locator('#search-button').click()

    const modal = page.locator('#search-modal')
    const searchInput = modal.locator('.pagefind-ui__search-input')
    await expect(searchInput).toBeVisible()

    // 1. Standard per-locale Pagefind query on / (zh) shows same-language card with NO badge
    await searchInput.fill('关于')
    const results = modal.locator('.pagefind-ui__results')
    await expect(results).toBeVisible()
    await expect(results.locator('.pagefind-ui__result:not([hidden])')).toHaveCount(1)
    await expect(results.locator('[data-multilingual-badge]')).toHaveCount(0)

    // 2. When duplicate same-slug translations + monolingual EN hit render inside Pagefind results,
    // MutationObserver reconciles them using the shared multilingual contract
    await page.evaluate(() => {
      const input = document.querySelector<HTMLInputElement>('#search-modal .pagefind-ui__search-input')!
      input.value = 'coding agent cost'
      const list = document.querySelector('#search-modal .pagefind-ui__results')!
      const makeRow = (href: string, title: string, excerpt: string) => {
        const li = document.createElement('li')
        li.className = 'pagefind-ui__result'
        const inner = document.createElement('div')
        inner.className = 'pagefind-ui__result-inner'
        const titleP = document.createElement('p')
        titleP.className = 'pagefind-ui__result-title'
        const a = document.createElement('a')
        a.className = 'pagefind-ui__result-link'
        a.href = href
        a.textContent = title
        titleP.appendChild(a)
        const excP = document.createElement('p')
        excP.className = 'pagefind-ui__result-excerpt'
        excP.textContent = excerpt
        inner.append(titleP, excP)
        li.appendChild(inner)
        return li
      }
      list.textContent = ''
      list.append(
        makeRow('/en/posts/monolingual-en', 'Monolingual English Post', 'High-relevance English-only post.'),
        makeRow('/en/posts/agent-cost', 'Agent Cost EN', 'English translation'),
        makeRow('/posts/agent-cost', 'Agent 成本优化', '中文版成本优化'),
        makeRow('/ja/posts/agent-cost', 'エージェント最適化', '日本語版最適化'),
      )
    })

    const visibleRows = results.locator('.pagefind-ui__result:not([hidden])')
    await expect(visibleRows).toHaveCount(2)
    await expect(visibleRows.nth(0).locator('.pagefind-ui__result-link')).toHaveText('Monolingual English Post')
    await expect(visibleRows.nth(0).locator('[data-multilingual-badge]')).toHaveText('EN')
    await expect(visibleRows.nth(1).locator('.pagefind-ui__result-link')).toHaveText('Agent 成本优化')
    await expect(visibleRows.nth(1).locator('[data-multilingual-badge]')).toHaveCount(0)

    // 3. Zero horizontal overflow at 320px, 375px, 1440px in light & dark mode
    for (const theme of ['light', 'dark'] as const) {
      for (const vp of [
        { width: 320, height: 568 },
        { width: 375, height: 812 },
        { width: 1440, height: 900 },
      ]) {
        await page.setViewportSize(vp)
        await page.evaluate((mode) => {
          document.documentElement.classList.toggle('dark', mode === 'dark')
        }, theme)

        const overflow = await page.evaluate(() => {
          const dialog = document.getElementById('search-modal')!
          const list = dialog.querySelector('.pagefind-ui__results')!
          return {
            docScrollWidth: document.documentElement.scrollWidth,
            innerWidth: window.innerWidth,
            dialogScrollWidth: dialog.scrollWidth,
            dialogClientWidth: dialog.clientWidth,
            listScrollWidth: list.scrollWidth,
            listClientWidth: list.clientWidth,
          }
        })

        expect(overflow.docScrollWidth, `doc overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.innerWidth)
        expect(overflow.dialogScrollWidth, `dialog overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.dialogClientWidth + 1)
        expect(overflow.listScrollWidth, `results list overflow at ${vp.width}px ${theme}`).toBeLessThanOrEqual(overflow.listClientWidth + 1)
      }
    }
  })
})
