import type { AskAiSource, RawAiSearchChunk } from '@/utils/ai-search'
import {
  DEFAULT_AI_SEARCH_MAX_RESULTS,
  DEFAULT_ASK_AI_TIMEOUT_MS,
  extractAskAiJsonResponse,
  MIN_ASK_AI_TIMEOUT_MS,
  normalizeAskAiSources,
  parseAskAiSseEventData,
  raceWithAbort,
  sanitizeAskAnswerText,
  splitTextWithCitations,
} from '@/utils/ai-search'

interface AskAiDatasetConfig {
  endpoint: string
  timeoutMs: number
  maxResults: number
  basePath: string
  currentLang: string
  defaultLocale: string
  moreLocales: string[]
  placeholder: string
  placeholderLimited: string
  rateLimitTitle: string
  rateLimitBody: string
  errorTitle: string
  errorBody: string
  citeLabelTemplate: string
}

type AskAiViewName = 'empty' | 'answer' | 'limit'

interface AskAiInstance {
  cleanup: () => void
}

let activeInstance: AskAiInstance | null = null
let lifecycleBound = false

function readConfig(root: HTMLElement): AskAiDatasetConfig | null {
  const raw = root.dataset.config
  if (!raw) {
    return null
  }
  try {
    return JSON.parse(raw) as AskAiDatasetConfig
  }
  catch {
    return null
  }
}

const PARAGRAPH_BREAK_REGEX = /\r?\n(?:[ \t]*\r?\n)+/g

export interface IncrementalAnswerRenderer {
  update: (rawAnswer: string, citationIndexMap: ReadonlyMap<number, number>) => void
  reset: () => void
}

export function citationIndexMapsEqual(
  a: ReadonlyMap<number, number>,
  b: ReadonlyMap<number, number>,
): boolean {
  if (a.size !== b.size) {
    return false
  }
  for (const [key, value] of a) {
    if (b.get(key) !== value) {
      return false
    }
  }
  return true
}

function populateParagraphElement(
  p: HTMLElement,
  text: string,
  citationIndexMap: ReadonlyMap<number, number>,
  citeLabelTemplate: string,
) {
  const doc = p.ownerDocument
  p.textContent = ''
  const segments = splitTextWithCitations(text, citationIndexMap)
  for (const seg of segments) {
    if (seg.type === 'text') {
      p.appendChild(doc.createTextNode(seg.text))
    }
    else {
      const chip = doc.createElement('button')
      chip.type = 'button'
      chip.className = 'ask-ai-cite-chip'
      chip.dataset.cite = String(seg.index)
      chip.textContent = `[${seg.index}]`
      chip.setAttribute('aria-label', citeLabelTemplate.replace('{index}', String(seg.index)))
      p.appendChild(chip)
    }
  }
}

export function renderAnswerParagraphs(
  container: HTMLElement,
  answerText: string,
  citationIndexMap: ReadonlyMap<number, number>,
  citeLabelTemplate: string,
) {
  const doc = container.ownerDocument
  container.textContent = ''
  const paragraphs = answerText
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)

  for (const para of paragraphs) {
    const p = doc.createElement('p')
    populateParagraphElement(p, para, citationIndexMap, citeLabelTemplate)
    container.appendChild(p)
  }
}

export function createIncrementalAnswerRenderer(
  container: HTMLElement,
  citeLabelTemplate: string,
): IncrementalAnswerRenderer {
  const doc = container.ownerDocument
  let scanOffset = 0
  let activeParagraphEl: HTMLElement | null = null
  let lastRenderedActiveText: string | null = null

  const update = (rawAnswer: string, citationIndexMap: ReadonlyMap<number, number>) => {
    const tail = rawAnswer.slice(scanOffset)
    PARAGRAPH_BREAK_REGEX.lastIndex = 0

    let localOffset = 0
    let match = PARAGRAPH_BREAK_REGEX.exec(tail)

    while (match !== null) {
      const completedRaw = tail.slice(localOffset, match.index)
      localOffset = match.index + match[0].length

      const sanitized = sanitizeAskAnswerText(completedRaw)
      const completedParas = sanitized
        ? sanitized.split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
        : []

      if (completedParas.length === 0) {
        if (activeParagraphEl) {
          activeParagraphEl.remove()
          activeParagraphEl = null
          lastRenderedActiveText = null
        }
      }
      else {
        let startIdx = 0
        if (activeParagraphEl) {
          if (completedParas[0] !== lastRenderedActiveText) {
            populateParagraphElement(activeParagraphEl, completedParas[0], citationIndexMap, citeLabelTemplate)
          }
          // Freeze the completed paragraph DOM node so subsequent frames never rebuild it.
          activeParagraphEl = null
          lastRenderedActiveText = null
          startIdx = 1
        }
        for (let i = startIdx; i < completedParas.length; i++) {
          const p = doc.createElement('p')
          populateParagraphElement(p, completedParas[i], citationIndexMap, citeLabelTemplate)
          container.appendChild(p)
        }
      }

      match = PARAGRAPH_BREAK_REGEX.exec(tail)
    }

    scanOffset += localOffset

    const activeRaw = tail.slice(localOffset)
    const activeSanitized = sanitizeAskAnswerText(activeRaw)
    const activeParas = activeSanitized
      ? activeSanitized.split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
      : []

    if (activeParas.length === 0) {
      if (activeParagraphEl) {
        activeParagraphEl.remove()
        activeParagraphEl = null
        lastRenderedActiveText = null
      }
      return
    }

    const activeText = activeParas.length === 1 ? activeParas[0] : activeParas.join('\n')
    if (activeParagraphEl && activeText === lastRenderedActiveText) {
      return
    }

    if (!activeParagraphEl) {
      activeParagraphEl = doc.createElement('p')
      container.appendChild(activeParagraphEl)
    }

    populateParagraphElement(activeParagraphEl, activeText, citationIndexMap, citeLabelTemplate)
    lastRenderedActiveText = activeText
  }

  const reset = () => {
    container.textContent = ''
    scanOffset = 0
    activeParagraphEl = null
    lastRenderedActiveText = null
  }

  return { update, reset }
}

export function renderSources(
  container: HTMLElement,
  sources: AskAiSource[],
): HTMLAnchorElement[] {
  const doc = container.ownerDocument
  container.textContent = ''
  if (sources.length === 0) {
    container.hidden = true
    return []
  }

  container.hidden = false
  const rows: HTMLAnchorElement[] = []
  for (const source of sources) {
    const num = source.citationIndex
    const link = doc.createElement('a')
    link.className = 'ask-ai-source-row'
    link.href = source.url
    link.dataset.citeRow = String(num)

    const titleSpan = doc.createElement('span')
    titleSpan.className = 'ask-ai-source-title'
    titleSpan.textContent = `[${num}] ${source.title}`

    const langSpan = doc.createElement('span')
    langSpan.className = 'ask-ai-source-lang'
    langSpan.textContent = source.locale.toUpperCase()

    link.append(titleSpan, langSpan)
    container.appendChild(link)
    rows.push(link)
  }
  return rows
}

function mountAskAiInstance(root: HTMLElement): AskAiInstance | null {
  const config = readConfig(root)
  if (!config || !config.endpoint) {
    return null
  }

  const fab = root.querySelector<HTMLButtonElement>('#ask-ai-fab')
  const panel = root.querySelector<HTMLElement>('#ask-ai-panel')
  const bodyEl = root.querySelector<HTMLElement>('.ask-ai-body')
  const scrim = root.querySelector<HTMLElement>('#ask-ai-scrim')
  const closeBtn = root.querySelector<HTMLButtonElement>('#ask-ai-close')
  const resetBtn = root.querySelector<HTMLButtonElement>('#ask-ai-reset')
  const form = root.querySelector<HTMLFormElement>('#ask-ai-form')
  const input = root.querySelector<HTMLInputElement>('#ask-ai-input')
  const sendBtn = root.querySelector<HTMLButtonElement>('#ask-ai-send')
  const emptyView = root.querySelector<HTMLElement>('#ask-ai-view-empty')
  const answerView = root.querySelector<HTMLElement>('#ask-ai-view-answer')
  const limitView = root.querySelector<HTMLElement>('#ask-ai-view-limit')
  const questionEl = root.querySelector<HTMLElement>('#ask-ai-question')
  const loadingEl = root.querySelector<HTMLElement>('#ask-ai-loading')
  const answerEl = root.querySelector<HTMLElement>('#ask-ai-answer')
  const provEl = root.querySelector<HTMLElement>('#ask-ai-prov')
  const sourcesEl = root.querySelector<HTMLElement>('#ask-ai-sources')
  const limitTitleEl = root.querySelector<HTMLElement>('#ask-ai-limit-title')
  const limitBodyEl = root.querySelector<HTMLElement>('#ask-ai-limit-body')
  const openSearchBtn = root.querySelector<HTMLButtonElement>('#ask-ai-open-search')
  const retryBtn = root.querySelector<HTMLButtonElement>('#ask-ai-retry')

  if (
    !fab || !panel || !bodyEl || !scrim || !closeBtn || !resetBtn || !form || !input || !sendBtn
    || !emptyView || !answerView || !limitView || !questionEl || !loadingEl || !answerEl
    || !provEl || !sourcesEl || !limitTitleEl || !limitBodyEl || !openSearchBtn || !retryBtn
  ) {
    return null
  }

  const listenerController = new AbortController()
  const { signal } = listenerController

  let isOpen = false
  let currentView: AskAiViewName = 'empty'
  let isRateLimited = false
  let lastQuestion = ''
  let requestSeq = 0
  let cancelActiveRequest: (() => void) | null = null
  let pendingStreamFrameId: number | null = null
  let scrollGuardController: AbortController | null = null
  let disposed = false

  const cancelPendingStreamFrame = () => {
    if (pendingStreamFrameId !== null) {
      window.cancelAnimationFrame(pendingStreamFrameId)
      pendingStreamFrameId = null
    }
  }

  const abortActiveRequest = () => {
    cancelPendingStreamFrame()
    if (cancelActiveRequest) {
      const cancel = cancelActiveRequest
      cancelActiveRequest = null
      cancel()
    }
  }

  const syncComposerDisabled = (busy = false) => {
    const locked = isRateLimited || busy
    input.disabled = locked
    sendBtn.disabled = locked
    input.placeholder = isRateLimited ? config.placeholderLimited : config.placeholder
  }

  const showView = (view: AskAiViewName) => {
    currentView = view
    emptyView.hidden = view !== 'empty'
    answerView.hidden = view !== 'answer'
    limitView.hidden = view !== 'limit'
    resetBtn.hidden = view !== 'answer'
  }

  const SCROLL_LOCK_KEYS = new Set([
    ' ',
    'Spacebar',
    'PageUp',
    'PageDown',
    'Home',
    'End',
    'ArrowUp',
    'ArrowDown',
  ])
  const PAGE_SCROLL_KEYS = new Set(['PageUp', 'PageDown'])
  const HOME_END_KEYS = new Set(['Home', 'End'])
  const DOCUMENT_SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End'])
  const SPACE_ACTIVATED_CONTROL_SELECTOR = [
    'button',
    'summary',
    'input[type="button"]',
    'input[type="submit"]',
    'input[type="reset"]',
    'input[type="checkbox"]',
    'input[type="radio"]',
    '[role="button"]',
    '[role="checkbox"]',
    '[role="switch"]',
  ].join(', ')
  const NON_TEXT_INPUT_TYPES = new Set([
    'button',
    'submit',
    'reset',
    'checkbox',
    'radio',
    'file',
    'image',
    'color',
    'range',
    'hidden',
  ])

  const isMobileSheetVisible = () => isOpen && getComputedStyle(scrim).display !== 'none'

  const canElementScrollVertically = (el: HTMLElement, deltaY: number): boolean => {
    if (el.scrollHeight <= el.clientHeight) {
      return false
    }
    if (deltaY < 0) {
      return el.scrollTop > 0
    }
    if (deltaY > 0) {
      return el.scrollTop + el.clientHeight < el.scrollHeight - 1
    }
    return true
  }

  const canScrollPanelBody = (target: EventTarget | null, deltaY: number): boolean => {
    if (!(target instanceof Node) || !bodyEl.contains(target)) {
      return false
    }
    return canElementScrollVertically(bodyEl, deltaY)
  }

  const getKeyScrollDirection = (event: KeyboardEvent): number => {
    if (event.key === 'PageUp' || event.key === 'Home' || event.key === 'ArrowUp') {
      return -1
    }
    if (event.key === ' ' || event.key === 'Spacebar') {
      return event.shiftKey ? -1 : 1
    }
    return 1
  }

  const applySingleLineHomeEnd = (target: HTMLInputElement, key: string, shiftKey: boolean) => {
    if (typeof target.setSelectionRange !== 'function') {
      return
    }
    const len = target.value.length
    try {
      if (!shiftKey) {
        const pos = key === 'Home' ? 0 : len
        target.setSelectionRange(pos, pos)
        return
      }
      const anchor = target.selectionDirection === 'backward'
        ? (target.selectionEnd ?? 0)
        : (target.selectionStart ?? 0)
      if (key === 'Home') {
        target.setSelectionRange(0, anchor, 'backward')
      }
      else {
        target.setSelectionRange(anchor, len, 'forward')
      }
    }
    catch {
      // Non-selectable input types (e.g. number/date) throw InvalidStateError on setSelectionRange
    }
  }

  const detachScrollGuard = () => {
    scrollGuardController?.abort()
    scrollGuardController = null
  }

  // Non-layout-changing mobile-sheet background scroll lock: never mutates
  // `html` overflow or scrollbar-gutter so `page-shell` container width stays
  // strictly invariant across `calc(64rem - 20px)` thresholds.
  const attachScrollGuard = () => {
    detachScrollGuard()
    const guard = new AbortController()
    scrollGuardController = guard

    window.addEventListener('wheel', (event) => {
      if (!isMobileSheetVisible()) {
        return
      }
      if (!canScrollPanelBody(event.target, event.deltaY)) {
        event.preventDefault()
      }
    }, { passive: false, signal: guard.signal })

    window.addEventListener('touchmove', (event) => {
      if (!isMobileSheetVisible()) {
        return
      }
      const target = event.target
      if (!(target instanceof Node) || !bodyEl.contains(target) || bodyEl.scrollHeight <= bodyEl.clientHeight) {
        event.preventDefault()
      }
    }, { passive: false, signal: guard.signal })

    window.addEventListener('keydown', (event) => {
      if (event.ctrlKey || event.metaKey || event.altKey) {
        return
      }
      if (!isMobileSheetVisible() || !SCROLL_LOCK_KEYS.has(event.key)) {
        return
      }
      const target = event.target instanceof Element
        ? event.target
        : (document.activeElement instanceof Element ? document.activeElement : null)
      const direction = getKeyScrollDirection(event)
      const isSpaceKey = event.key === ' ' || event.key === 'Spacebar'

      // Preserve native Space / Shift+Space activation on buttons/checkboxes/switches/summary
      if (isSpaceKey && target?.closest(SPACE_ACTIVATED_CONTROL_SELECTOR)) {
        return
      }

      // Single-line text inputs: keep typing & caret keys; handle Home/End explicitly
      // so macOS Chromium cannot scroll the background document instead of moving the caret,
      // and block PageUp/PageDown which single-line <input> does not consume.
      if (target instanceof HTMLInputElement && !NON_TEXT_INPUT_TYPES.has(target.type.toLowerCase())) {
        if (HOME_END_KEYS.has(event.key)) {
          event.preventDefault()
          applySingleLineHomeEnd(target, event.key, event.shiftKey)
          return
        }
        if (PAGE_SCROLL_KEYS.has(event.key)) {
          event.preventDefault()
          return
        }
        return
      }

      // Multi-line textarea / contenteditable: keep typing & caret keys, and allow
      // PageUp/PageDown/Home/End only when that editable control can itself scroll in direction.
      if (target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable)) {
        if (!DOCUMENT_SCROLL_KEYS.has(event.key) || canElementScrollVertically(target, direction)) {
          return
        }
        event.preventDefault()
        return
      }

      if (canScrollPanelBody(target, direction)) {
        return
      }
      event.preventDefault()
    }, { signal: guard.signal })
  }

  const setOpen = (nextOpen: boolean, restoreFocus = false) => {
    isOpen = nextOpen
    root.dataset.open = String(nextOpen)
    panel.hidden = !nextOpen
    fab.setAttribute('aria-expanded', String(nextOpen))

    if (!nextOpen) {
      const hadActiveRequest = cancelActiveRequest !== null
      detachScrollGuard()
      requestSeq++
      abortActiveRequest()
      if (hadActiveRequest || !loadingEl.hidden) {
        loadingEl.hidden = true
        if (currentView === 'answer' && !answerEl.textContent?.trim()) {
          questionEl.textContent = ''
          answerEl.replaceChildren()
          sourcesEl.replaceChildren()
          sourcesEl.hidden = true
          provEl.hidden = true
          showView('empty')
        }
      }
      syncComposerDisabled(false)
      if (restoreFocus && fab.isConnected) {
        fab.focus()
      }
    }
    else {
      attachScrollGuard()
      showView(currentView)
      if (!input.disabled) {
        window.requestAnimationFrame(() => {
          if (!disposed && isOpen && !input.disabled) {
            input.focus()
          }
        })
      }
    }
  }

  const highlightSourceRow = (index: number) => {
    const rows = sourcesEl.querySelectorAll<HTMLAnchorElement>('[data-cite-row]')
    rows.forEach((row) => {
      const matched = row.dataset.citeRow === String(index)
      row.classList.toggle('is-cited', matched)
      if (matched) {
        row.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
        row.focus({ preventScroll: true })
      }
    })
  }

  const showFallbackCard = (kind: 'rate-limit' | 'error') => {
    isRateLimited = kind === 'rate-limit'
    limitTitleEl.textContent = kind === 'rate-limit' ? config.rateLimitTitle : config.errorTitle
    limitBodyEl.textContent = kind === 'rate-limit' ? config.rateLimitBody : config.errorBody
    retryBtn.hidden = kind === 'rate-limit'
    showView('limit')
    syncComposerDisabled(false)
  }

  const renderFinalAnswer = (
    answer: string,
    sources: AskAiSource[],
    citationIndexMap: ReadonlyMap<number, number>,
    renderSourcesNeeded = true,
  ) => {
    loadingEl.hidden = true
    const cleanAnswer = answer.trim()
    if (!cleanAnswer) {
      showFallbackCard('error')
      return
    }
    if (renderSourcesNeeded) {
      renderSources(sourcesEl, sources)
    }
    renderAnswerParagraphs(
      answerEl,
      cleanAnswer,
      citationIndexMap,
      config.citeLabelTemplate,
    )
    provEl.hidden = false
    syncComposerDisabled(false)
  }

  const consumeSseStream = async (
    response: Response,
    seq: number,
    requestSignal: AbortSignal,
  ) => {
    const reader = response.body?.getReader()
    if (!reader) {
      showFallbackCard('error')
      return
    }

    const decoder = new TextDecoder()
    let lineBuffer = ''
    let eventDataLines: string[] = []
    let rawAnswer = ''
    const collectedChunks: RawAiSearchChunk[] = []
    let currentSources: AskAiSource[] = []
    let currentCitationIndexMap = new Map<number, number>()
    let sourcesDirty = false
    let answerDirty = false
    let finished = false

    const answerRenderer = createIncrementalAnswerRenderer(answerEl, config.citeLabelTemplate)

    const normalizeOptions = {
      currentLang: config.currentLang,
      defaultLocale: config.defaultLocale,
      moreLocales: config.moreLocales,
      basePath: config.basePath,
      maxResults: config.maxResults || DEFAULT_AI_SEARCH_MAX_RESULTS,
    }

    const flushPendingFrame = () => {
      if (disposed || seq !== requestSeq) {
        return
      }
      if (sourcesDirty) {
        const normalized = normalizeAskAiSources(collectedChunks, normalizeOptions)
        const citationsChanged = !citationIndexMapsEqual(currentCitationIndexMap, normalized.citationIndexMap)
        currentSources = normalized.sources
        currentCitationIndexMap = normalized.citationIndexMap
        renderSources(sourcesEl, currentSources)
        sourcesDirty = false
        if (citationsChanged && rawAnswer.length > 0) {
          answerRenderer.reset()
          answerDirty = true
        }
      }
      if (answerDirty) {
        loadingEl.hidden = true
        answerRenderer.update(rawAnswer, currentCitationIndexMap)
        answerDirty = false
      }
    }

    const scheduleStreamFrame = () => {
      if (pendingStreamFrameId !== null || disposed || seq !== requestSeq) {
        return
      }
      pendingStreamFrameId = window.requestAnimationFrame(() => {
        pendingStreamFrameId = null
        flushPendingFrame()
      })
    }

    const flushEvent = () => {
      if (eventDataLines.length === 0) {
        return
      }
      const dataPayload = eventDataLines.join('\n')
      eventDataLines = []

      const event = parseAskAiSseEventData(dataPayload)
      if (event.chunks && event.chunks.length > 0) {
        collectedChunks.push(...event.chunks)
        sourcesDirty = true
      }
      if (event.deltaText) {
        rawAnswer += event.deltaText
        answerDirty = true
      }
      if (event.done) {
        finished = true
      }
      if (!finished && (sourcesDirty || answerDirty)) {
        scheduleStreamFrame()
      }
    }

    const processLine = (line: string) => {
      if (line === '') {
        flushEvent()
        return
      }
      if (line.startsWith('data:')) {
        const value = line.slice(5)
        eventDataLines.push(value.startsWith(' ') ? value.slice(1) : value)
      }
    }

    let streamReachedEof = false

    try {
      while (true) {
        const { value, done } = await raceWithAbort(reader.read(), requestSignal)
        if (disposed || seq !== requestSeq) {
          cancelPendingStreamFrame()
          await reader.cancel().catch(() => undefined)
          return
        }
        if (done) {
          streamReachedEof = true
          lineBuffer += decoder.decode()
          if (lineBuffer.length > 0) {
            processLine(lineBuffer.replace(/\r$/, ''))
            lineBuffer = ''
          }
          flushEvent()
          break
        }
        lineBuffer += decoder.decode(value, { stream: true })
        const lines = lineBuffer.split(/\r?\n/)
        lineBuffer = lines.pop() ?? ''

        for (const line of lines) {
          processLine(line)
          if (finished) {
            break
          }
        }
        if (finished) {
          // Cancel the reader when terminating early on `[DONE]` so open
          // HTTP/SSE transports drain cleanly before releasing the lock.
          await reader.cancel().catch(() => undefined)
          break
        }
      }

      cancelPendingStreamFrame()
      if (disposed || seq !== requestSeq) {
        return
      }
      const shouldRenderSources = sourcesDirty
      if (sourcesDirty) {
        const normalized = normalizeAskAiSources(collectedChunks, normalizeOptions)
        currentSources = normalized.sources
        currentCitationIndexMap = normalized.citationIndexMap
        sourcesDirty = false
      }
      renderFinalAnswer(
        sanitizeAskAnswerText(rawAnswer),
        currentSources,
        currentCitationIndexMap,
        shouldRenderSources,
      )
    }
    catch (error) {
      cancelPendingStreamFrame()
      if (!streamReachedEof) {
        await reader.cancel().catch(() => undefined)
      }
      throw error
    }
    finally {
      cancelPendingStreamFrame()
      reader.releaseLock()
    }
  }

  const submitQuestion = async (rawQuestion: string) => {
    const question = rawQuestion.trim()
    if (!question || isRateLimited) {
      return
    }

    lastQuestion = question
    input.value = ''
    abortActiveRequest()
    const seq = ++requestSeq

    questionEl.textContent = question
    answerEl.textContent = ''
    sourcesEl.textContent = ''
    sourcesEl.hidden = true
    provEl.hidden = true
    loadingEl.hidden = false
    showView('answer')
    syncComposerDisabled(true)

    // Each request owns its own AbortController + timeout covering headers AND
    // full JSON body / SSE stream completion; cleared only in this request's finally.
    const controller = new AbortController()
    const timeoutMs = Math.max(MIN_ASK_AI_TIMEOUT_MS, config.timeoutMs || DEFAULT_ASK_AI_TIMEOUT_MS)
    const localTimerId = window.setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    const cancelThisRequest = () => {
      window.clearTimeout(localTimerId)
      controller.abort()
    }
    cancelActiveRequest = cancelThisRequest

    try {
      // Request SSE streaming (`stream: true`) for Cloudflare AI Search `/chat/completions`,
      // while transparently handling both `text/event-stream` and plain JSON responses.
      const response = await raceWithAbort(
        fetch(`${config.endpoint}/chat/completions`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            messages: [{ role: 'user', content: question }],
            stream: true,
          }),
          signal: controller.signal,
        }),
        controller.signal,
      )

      if (disposed || seq !== requestSeq) {
        return
      }

      if (response.status === 429) {
        showFallbackCard('rate-limit')
        return
      }

      if (!response.ok) {
        showFallbackCard('error')
        return
      }

      const contentType = response.headers.get('content-type') ?? ''
      if (contentType.includes('text/event-stream') && response.body) {
        await consumeSseStream(response, seq, controller.signal)
        return
      }

      const payload = await raceWithAbort(response.json() as Promise<unknown>, controller.signal)
      if (disposed || seq !== requestSeq) {
        return
      }

      const parsed = extractAskAiJsonResponse(payload, {
        currentLang: config.currentLang,
        defaultLocale: config.defaultLocale,
        moreLocales: config.moreLocales,
        basePath: config.basePath,
        maxResults: config.maxResults || DEFAULT_AI_SEARCH_MAX_RESULTS,
      })
      renderFinalAnswer(parsed.answer, parsed.sources, parsed.citationIndexMap)
    }
    catch {
      if (!disposed && seq === requestSeq) {
        showFallbackCard('error')
      }
    }
    finally {
      window.clearTimeout(localTimerId)
      if (cancelActiveRequest === cancelThisRequest) {
        cancelActiveRequest = null
      }
    }
  }

  answerEl.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof Element)) {
      return
    }
    const chip = target.closest<HTMLButtonElement>('button.ask-ai-cite-chip[data-cite]')
    if (!chip || !answerEl.contains(chip)) {
      return
    }
    const index = Number.parseInt(chip.dataset.cite ?? '', 10)
    if (Number.isInteger(index) && index >= 1) {
      highlightSourceRow(index)
    }
  }, { signal })

  fab.addEventListener('click', () => {
    setOpen(!isOpen)
  }, { signal })

  closeBtn.addEventListener('click', () => {
    setOpen(false, true)
  }, { signal })

  scrim.addEventListener('click', () => {
    setOpen(false, true)
  }, { signal })

  resetBtn.addEventListener('click', () => {
    requestSeq++
    abortActiveRequest()
    isRateLimited = false
    showView('empty')
    syncComposerDisabled(false)
    input.focus()
  }, { signal })

  form.addEventListener('submit', (event) => {
    event.preventDefault()
    void submitQuestion(input.value)
  }, { signal })

  root.querySelectorAll<HTMLButtonElement>('[data-ask-starter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const prompt = btn.dataset.askStarter ?? ''
      void submitQuestion(prompt)
    }, { signal })
  })

  openSearchBtn.addEventListener('click', () => {
    setOpen(false)
    const win = window as unknown as { openSearchModal?: () => Promise<void> }
    if (typeof win.openSearchModal === 'function') {
      void win.openSearchModal()
    }
    else {
      document.getElementById('search-button')?.click()
    }
  }, { signal })

  retryBtn.addEventListener('click', () => {
    isRateLimited = false
    if (lastQuestion) {
      void submitQuestion(lastQuestion)
    }
    else {
      showView('empty')
      syncComposerDisabled(false)
      input.focus()
    }
  }, { signal })

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && isOpen) {
      event.preventDefault()
      setOpen(false, true)
    }
  }, { signal })

  document.addEventListener('click', (event) => {
    if (!isOpen) {
      return
    }
    const target = event.target as Node | null
    if (!target || root.contains(target)) {
      return
    }
    setOpen(false)
  }, { signal })

  const cleanup = () => {
    if (disposed) {
      return
    }
    disposed = true
    requestSeq++
    detachScrollGuard()
    abortActiveRequest()
    listenerController.abort()
  }

  return { cleanup }
}

export function initAskAiWidget() {
  activeInstance?.cleanup()
  activeInstance = null

  const root = document.getElementById('ask-ai-root')
  if (root) {
    activeInstance = mountAskAiInstance(root)
  }

  if (!lifecycleBound && typeof document !== 'undefined') {
    lifecycleBound = true
    document.addEventListener('astro:before-swap', () => {
      activeInstance?.cleanup()
      activeInstance = null
    })
    document.addEventListener('astro:page-load', () => {
      activeInstance?.cleanup()
      activeInstance = null
      const nextRoot = document.getElementById('ask-ai-root')
      if (nextRoot) {
        activeInstance = mountAskAiInstance(nextRoot)
      }
    })
  }
}
