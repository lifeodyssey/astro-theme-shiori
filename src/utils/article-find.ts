interface TextPart {
  node: Text
  start: number
  end: number
}

interface Passage {
  id: string
  section: string
  sectionTitle: string
  element: HTMLElement
  text: string
  start: number
  end: number
  parts: TextPart[]
}

interface Match extends Passage {
  hits: Array<{ start: number, end: number }>
}

const messages = {
  zh: { intro: '开篇', empty: '输入文字，查找本文。', none: '没有找到，试试其他词。', count: (n: number) => `${n} 个标题或句子`, selected: '已选中' },
  ja: { intro: '冒頭', empty: '本文を検索する語句を入力してください。', none: '見つかりません。別の語句を試してください。', count: (n: number) => `${n} 件の見出し・文`, selected: '選択済み' },
  en: { intro: 'Introduction', empty: 'Enter text to find in this article.', none: 'No matches. Try another phrase.', count: (n: number) => `${n} matching headings or sentences`, selected: 'Selected' },
}

const EXCLUDED = 'script, style, noscript, svg, button, nav, [hidden], [inert], [aria-hidden="true"], .heading-anchor-link, [data-footnote-backref], [data-article-find-exclude]'
const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,blockquote,pre,td,th,figcaption,div'
const HEADING = /^H[1-6]$/
const HIGHLIGHT_NAME = 'article-find-match'
const SCROLL_CLEARANCE_PX = 100

function isRevealing(element: HTMLElement): boolean {
  return element.getAnimations().some((animation) => {
    const effect = animation.effect
    return animation.playState === 'running'
      && effect instanceof KeyframeEffect && effect.target === element
      && Number(effect.getKeyframes().at(-1)?.opacity) > 0
  })
}

function visibleStyles(start: HTMLElement, boundary?: HTMLElement, includeEntryAnimation = false): boolean {
  for (let element: HTMLElement | null = start; element; element = element.parentElement) {
    if (element instanceof HTMLDetailsElement && !element.open && !element.querySelector(':scope > summary')?.contains(start))
      return false
    const style = getComputedStyle(element)
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.contentVisibility === 'hidden')
      return false
    // Entry opacity is temporary presentation, not an exclusion from the page's text index.
    if (style.opacity === '0' && !(includeEntryAnimation && isRevealing(element)))
      return false
    if (element === boundary)
      break
  }
  return true
}

function visible(node: Text, boundary: HTMLElement): boolean {
  const parent = node.parentElement
  if (!parent || parent.closest(EXCLUDED) || !visibleStyles(parent, boundary, true))
    return false
  const range = node.ownerDocument.createRange()
  range.selectNodeContents(node)
  if (!range.getClientRects().length)
    return false
  return true
}

function textBlocks(scope: HTMLElement) {
  const blocks: Array<{ element: HTMLElement, parts: TextPart[], text: string }> = []
  const walker = scope.ownerDocument.createTreeWalker(scope, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  let current = walker.nextNode()
  while (current) {
    if (current.nodeType === Node.ELEMENT_NODE) {
      const element = current as HTMLElement
      const block = blocks.at(-1)
      if (element.tagName === 'BR' && block && element.closest(BLOCKS) === block.element && element.getClientRects().length && getComputedStyle(element).visibility !== 'hidden')
        block.text += '\n'
      current = walker.nextNode()
      continue
    }
    const node = current as Text
    if (visible(node, scope)) {
      const element = (node.parentElement?.closest('pre,td,th') || node.parentElement?.closest(BLOCKS) || scope) as HTMLElement
      let block = blocks.at(-1)
      if (!block || block.element !== element) {
        block = { element, parts: [], text: '' }
        blocks.push(block)
      }
      block.parts.push({ node, start: block.text.length, end: block.text.length + node.data.length })
      block.text += node.data
    }
    current = walker.nextNode()
  }
  return blocks.filter(block => block.text.trim())
}

/** Index the rendered text, retaining original text-node offsets across inline markup. */
function passages(article: HTMLElement, locale: string, intro: string): Passage[] {
  const title = article.querySelector<HTMLElement>('[data-article-find-title]')
  const content = article.querySelector<HTMLElement>('[data-article-find-content]')
  if (!content)
    return []
  const blocks = [...(title ? textBlocks(title) : []), ...textBlocks(content)]
  const hasSections = blocks.some(block => block.element !== title && HEADING.test(block.element.tagName))
  let section = 'intro'
  let sectionTitle = hasSections ? intro : title?.textContent?.trim() || intro
  const segmenter = new Intl.Segmenter(locale, { granularity: 'sentence' })
  const result: Passage[] = []
  blocks.forEach((block, blockIndex) => {
    const heading = HEADING.test(block.element.tagName)
    if (heading && block.element !== title) {
      section = `section-${blockIndex}`
      sectionTitle = block.text.trim()
    }
    const segments = heading || /^(?:TD|TH)$/.test(block.element.tagName)
      ? [{ segment: block.text, index: 0 }]
      : block.element.tagName === 'PRE'
        ? [...block.text.matchAll(/[^\r\n]+/g)].map(match => ({ segment: match[0], index: match.index }))
        // A visible line break is spacing within prose; code lines remain separate.
        // Keep the same UTF-16 length so original node offsets remain exact.
        : [...segmenter.segment(block.text.replace(/[\r\n]/g, ' '))]
    for (const [sentenceIndex, segment] of segments.entries()) {
      const text = segment.segment.trim()
      if (!text)
        continue
      const start = segment.index + segment.segment.indexOf(text)
      result.push({ ...block, id: `${blockIndex}-${sentenceIndex}`, section, sectionTitle, text, start, end: start + text.length })
    }
  })
  return result
}

function findMatches(index: Passage[], query: string): Match[] {
  if (!query)
    return []
  const escaped = query.split(/\s+/u).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s+')
  const pattern = new RegExp(escaped, 'giu')
  return index.flatMap((passage) => {
    const hits = [...passage.text.matchAll(pattern)].map(match => ({ start: passage.start + match.index, end: passage.start + match.index + match[0].length }))
    return hits.length ? [{ ...passage, hits }] : []
  })
}

function textRange(passage: Passage, start: number, end: number): Range {
  const first = passage.parts.find(part => part.end > start)!
  const last = passage.parts.find(part => part.end >= end)!
  const range = passage.element.ownerDocument.createRange()
  range.setStart(first.node, start - first.start)
  range.setEnd(last.node, end - last.start)
  return range
}

interface HighlightAPI {
  registry: Map<string, unknown>
  create: new (...ranges: Range[]) => unknown
}

function highlightAPI(): HighlightAPI | undefined {
  const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights
  const create = (window as unknown as { Highlight?: HighlightAPI['create'] }).Highlight
  return registry && create ? { registry, create } : undefined
}

function clearMarks(article: HTMLElement) {
  highlightAPI()?.registry.delete(HIGHLIGHT_NAME)
  const marks = Array.from(article.querySelectorAll('mark[data-article-find-mark]'))
  for (const mark of marks) {
    const parent = mark.parentNode
    mark.replaceWith(...Array.from(mark.childNodes))
    parent?.normalize()
  }
  return marks.length > 0
}

function markMatch(match: Match) {
  const api = highlightAPI()
  if (api) {
    const Highlight = api.create
    api.registry.set(HIGHLIGHT_NAME, new Highlight(...match.hits.map(hit => textRange(match, hit.start, hit.end))))
    return
  }
  // Older engines: wrap text fragments only, retaining all inline elements and listeners.
  for (const hit of [...match.hits].reverse()) {
    for (const part of [...match.parts].reverse()) {
      const start = Math.max(part.start, hit.start)
      const end = Math.min(part.end, hit.end)
      if (start >= end)
        continue
      const range = part.node.ownerDocument.createRange()
      range.setStart(part.node, start - part.start)
      range.setEnd(part.node, end - part.start)
      const mark = part.node.ownerDocument.createElement('mark')
      mark.dataset.articleFindMark = ''
      range.surroundContents(mark)
    }
  }
}

/** Owns one page's dialog, query, result state, marks and event listeners. */
export function initArticleFind(root: HTMLElement, locale = root.dataset.lang || 'en'): () => void {
  const article = root.closest<HTMLElement>('[data-article-find-root]')
  const content = article?.querySelector<HTMLElement>('[data-article-find-content]') ?? null
  const dialog = root.querySelector('dialog')
  const input = root.querySelector<HTMLInputElement>('[data-find-input]')
  const results = root.querySelector<HTMLElement>('[data-find-results]')
  const status = root.querySelector<HTMLElement>('[data-find-status]')
  if (!article || !dialog || !input || !results || !status || typeof dialog.showModal !== 'function' || !Intl.Segmenter)
    return () => {}
  const labels = messages[locale.startsWith('zh') ? 'zh' : locale.startsWith('ja') ? 'ja' : 'en']
  const abort = new AbortController()
  const options = { signal: abort.signal }
  const triggers = Array.from(article.querySelectorAll<HTMLButtonElement>('[data-article-find-open]'))
  let query = ''
  let matches: Match[] = []
  let selectedId = ''
  let activeId = ''
  let returnFocus: HTMLElement | null = null
  let readingTarget: HTMLElement | null = null
  let composing = false
  let restoreTargetFocus: (() => void) | undefined
  let index: Passage[] | undefined
  let indexedDisclosures = disclosureState()

  function disclosureState(): string {
    if (!content)
      return ''
    return Array.from(content.querySelectorAll('details'), details => (details.open ? '1' : '0')).join('')
  }

  function currentIndex() {
    const disclosures = disclosureState()
    if (clearMarks(article!) || !index || disclosures !== indexedDisclosures) {
      indexedDisclosures = disclosures
      index = passages(article!, locale, labels.intro)
    }
    return index
  }

  function invalidateDisclosures() {
    index = undefined
    indexedDisclosures = disclosureState()
    if (query)
      search(true)
    else
      clearMarks(article!)
  }

  function updateReopen() {
    triggers.filter(trigger => trigger.hasAttribute('data-article-find-reopen')).forEach((trigger) => {
      trigger.hidden = !selectedId
    })
  }

  function resultButtons() {
    return Array.from(results!.querySelectorAll<HTMLButtonElement>('[data-find-result]'))
  }

  function updateCurrent() {
    for (const button of resultButtons()) {
      const selected = button.dataset.findResult === selectedId
      button.toggleAttribute('data-active', button.dataset.findResult === activeId)
      if (selected) {
        button.setAttribute('aria-current', 'true')
        button.setAttribute('aria-label', `${labels.selected}: ${button.textContent}`)
      }
      else {
        button.removeAttribute('aria-current')
        button.removeAttribute('aria-label')
      }
    }
    const active = resultButtons().find(button => button.dataset.findResult === activeId)
    if (active)
      input!.setAttribute('aria-activedescendant', active.id)
    else
      input!.removeAttribute('aria-activedescendant')
  }

  function search(force = false) {
    const next = input!.value.trim()
    if (!force && next === query)
      return
    query = next
    selectedId = ''
    activeId = ''
    matches = findMatches(currentIndex(), query)
    updateReopen()
    results!.replaceChildren()
    status!.textContent = !query ? labels.empty : matches.length ? labels.count(matches.length) : labels.none
    let group: HTMLDetailsElement | undefined
    let section = ''
    for (const match of matches) {
      if (match.section !== section) {
        section = match.section
        group = document.createElement('details')
        group.open = true
        const summary = document.createElement('summary')
        summary.textContent = match.sectionTitle
        group.append(summary)
        results!.append(group)
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.id = `article-find-result-${match.id}`
      button.dataset.findResult = match.id
      button.textContent = match.text.replace(/\s+/g, ' ')
      group!.append(button)
    }
    updateCurrent()
  }

  function focusOpener() {
    const viewport = window.visualViewport
    const top = viewport?.offsetTop ?? 0
    const left = viewport?.offsetLeft ?? 0
    const available = (element: HTMLElement) => {
      if (!element.isConnected || element.closest('[hidden], [inert]') || element.matches(':disabled')
        || !element.getClientRects().length || !visibleStyles(element)) {
        return false
      }
      const rect = element.getBoundingClientRect()
      return rect.bottom > top && rect.top < top + (viewport?.height ?? window.innerHeight)
        && rect.right > left && rect.left < left + (viewport?.width ?? window.innerWidth)
    }
    const target = returnFocus && available(returnFocus)
      ? returnFocus
      : triggers.find(available) ?? (readingTarget && available(readingTarget) ? readingTarget : null)
    target?.focus({ preventScroll: true })
  }

  function close() {
    dialog!.close()
    focusOpener()
  }

  function select(id: string) {
    // Rebuild after clearing the fallback marks: text normalization can merge nodes.
    const match = findMatches(currentIndex(), query).find(item => item.id === id)
    if (!match)
      return
    selectedId = id
    activeId = id
    updateReopen()
    updateCurrent()
    dialog!.close('selected')
    const target = textRange(match, match.start, match.end)
    const rect = target.getClientRects()[0] || match.element.getBoundingClientRect()
    markMatch(match)
    restoreTargetFocus?.()
    readingTarget = match.element
    const previousTabindex = match.element.getAttribute('tabindex')
    match.element.setAttribute('tabindex', '-1')
    restoreTargetFocus = () => {
      if (previousTabindex === null)
        match.element.removeAttribute('tabindex')
      else
        match.element.setAttribute('tabindex', previousTabindex)
    }
    match.element.focus({ preventScroll: true })
    window.scrollTo({ top: window.scrollY + rect.top - SCROLL_CLEARANCE_PX, behavior: 'instant' })
  }

  function open(trigger: HTMLElement) {
    returnFocus = trigger
    syncViewport()
    if (disclosureState() !== indexedDisclosures)
      invalidateDisclosures()
    if (!dialog!.open) {
      dialog!.returnValue = ''
      dialog!.showModal()
    }
    input!.focus({ preventScroll: true })
    const selected = resultButtons().find(button => button.dataset.findResult === selectedId)
    if (selected?.closest('details')?.open)
      selected.scrollIntoView({ block: 'nearest' })
  }

  function syncViewport() {
    const viewport = window.visualViewport
    dialog!.style.setProperty('--article-find-viewport-height', `${viewport?.height ?? window.innerHeight}px`)
    dialog!.style.setProperty('--article-find-viewport-top', `${(viewport?.offsetTop ?? 0) + 16}px`)
  }

  function move(delta: number) {
    const visibleButtons = resultButtons().filter(button => button.closest('details')?.open)
    if (!visibleButtons.length)
      return
    const current = visibleButtons.findIndex(button => button.dataset.findResult === activeId)
    const next = current < 0 ? delta > 0 ? 0 : visibleButtons.length - 1 : (current + delta + visibleButtons.length) % visibleButtons.length
    activeId = visibleButtons[next].dataset.findResult || ''
    updateCurrent()
    visibleButtons[next].scrollIntoView({ block: 'nearest' })
  }

  input.addEventListener('compositionstart', () => {
    composing = true
  }, options)
  input.addEventListener('compositionend', () => {
    composing = false
    search()
  }, options)
  input.addEventListener('input', () => {
    if (!composing)
      search()
  }, options)
  input.addEventListener('keydown', (event) => {
    if (composing || event.isComposing || event.keyCode === 229)
      return
    if (event.key === 'Escape') {
      event.preventDefault()
      close()
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      move(event.key === 'ArrowDown' ? 1 : -1)
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      const firstVisible = resultButtons().find(button => button.closest('details')?.open)
      const activeVisible = resultButtons().find(button => button.dataset.findResult === activeId && button.closest('details')?.open)
      const id = activeVisible?.dataset.findResult || firstVisible?.dataset.findResult
      if (id)
        select(id)
    }
  }, options)
  results.addEventListener('click', (event) => {
    const button = (event.target as Element).closest<HTMLElement>('[data-find-result]')
    if (button?.dataset.findResult)
      select(button.dataset.findResult)
  }, options)
  dialog.addEventListener('cancel', (event) => {
    event.preventDefault()
    close()
  }, options)
  dialog.addEventListener('close', () => {
    if (!dialog.open && dialog.returnValue !== 'selected')
      focusOpener()
  }, options)
  content?.addEventListener('toggle', (event) => {
    if (event.target instanceof HTMLDetailsElement)
      invalidateDisclosures()
  }, { capture: true, signal: abort.signal })
  window.visualViewport?.addEventListener('resize', syncViewport, options)
  window.visualViewport?.addEventListener('scroll', syncViewport, options)
  window.addEventListener('resize', syncViewport, options)
  document.addEventListener('click', (event) => {
    const trigger = (event.target as Element).closest<HTMLElement>('[data-article-find-open]')
    if (trigger && triggers.includes(trigger as HTMLButtonElement) && !trigger.hidden)
      open(trigger)
  }, options)
  document.addEventListener('keydown', (event) => {
    const target = event.target as HTMLElement
    if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || dialog.open || target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"]),dialog'))
      return
    if (event.key === '/') {
      event.preventDefault()
      open(triggers[0])
    }
  }, options)
  status.textContent = labels.empty
  triggers.forEach((trigger) => {
    trigger.hidden = trigger.hasAttribute('data-article-find-reopen')
  })
  return () => {
    abort.abort()
    dialog.close()
    clearMarks(article)
    restoreTargetFocus?.()
    triggers.forEach((trigger) => {
      trigger.hidden = true
    })
  }
}
