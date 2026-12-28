import type { AiSearchResult, RawAiSearchChunk } from '@/utils/ai-search'
import {
  DEFAULT_AI_SEARCH_MAX_RESULTS,
  DEFAULT_ASK_AI_TIMEOUT_MS,
  extractAskAiJsonResponse,
  normalizeAiSearchResults,
  parseAskAiSseEventData,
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

function renderAnswerParagraphs(
  container: HTMLElement,
  answerText: string,
  sourceCount: number,
  citeLabelTemplate: string,
  onCiteClick: (index: number) => void,
) {
  container.textContent = ''
  const paragraphs = answerText
    .split(/\n{2,}/)
    .map(p => p.trim())
    .filter(Boolean)

  for (const para of paragraphs) {
    const p = document.createElement('p')
    const segments = splitTextWithCitations(para, sourceCount)
    for (const seg of segments) {
      if (seg.type === 'text') {
        p.appendChild(document.createTextNode(seg.text))
      }
      else {
        const chip = document.createElement('button')
        chip.type = 'button'
        chip.className = 'ask-ai-cite-chip'
        chip.dataset.cite = String(seg.index)
        chip.textContent = `[${seg.index}]`
        chip.setAttribute('aria-label', citeLabelTemplate.replace('{index}', String(seg.index)))
        chip.addEventListener('click', () => onCiteClick(seg.index))
        p.appendChild(chip)
      }
    }
    container.appendChild(p)
  }
}

function renderSources(
  container: HTMLElement,
  sources: AiSearchResult[],
): HTMLAnchorElement[] {
  container.textContent = ''
  if (sources.length === 0) {
    container.hidden = true
    return []
  }

  container.hidden = false
  const rows: HTMLAnchorElement[] = []
  sources.forEach((source, idx) => {
    const num = idx + 1
    const link = document.createElement('a')
    link.className = 'ask-ai-source-row'
    link.href = source.url
    link.dataset.citeRow = String(num)

    const titleSpan = document.createElement('span')
    titleSpan.className = 'ask-ai-source-title'
    titleSpan.textContent = `[${num}] ${source.title}`

    const langSpan = document.createElement('span')
    langSpan.className = 'ask-ai-source-lang'
    langSpan.textContent = source.locale.toUpperCase()

    link.append(titleSpan, langSpan)
    container.appendChild(link)
    rows.push(link)
  })
  return rows
}

function mountAskAiInstance(root: HTMLElement): AskAiInstance | null {
  const config = readConfig(root)
  if (!config || !config.endpoint) {
    return null
  }

  const fab = root.querySelector<HTMLButtonElement>('#ask-ai-fab')
  const panel = root.querySelector<HTMLElement>('#ask-ai-panel')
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
    !fab || !panel || !scrim || !closeBtn || !resetBtn || !form || !input || !sendBtn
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
  let fetchController: AbortController | null = null
  let timeoutId: number | null = null
  let disposed = false

  const abortFetch = () => {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId)
      timeoutId = null
    }
    if (fetchController) {
      fetchController.abort()
      fetchController = null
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

  const setOpen = (nextOpen: boolean, restoreFocus = false) => {
    isOpen = nextOpen
    root.dataset.open = String(nextOpen)
    panel.hidden = !nextOpen
    fab.setAttribute('aria-expanded', String(nextOpen))

    if (!nextOpen) {
      requestSeq++
      abortFetch()
      syncComposerDisabled(false)
      if (restoreFocus && fab.isConnected) {
        fab.focus()
      }
    }
    else {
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

  const renderFinalAnswer = (answer: string, sources: AiSearchResult[]) => {
    loadingEl.hidden = true
    const cleanAnswer = answer.trim()
    if (!cleanAnswer) {
      showFallbackCard('error')
      return
    }
    renderSources(sourcesEl, sources)
    renderAnswerParagraphs(
      answerEl,
      cleanAnswer,
      sources.length,
      config.citeLabelTemplate,
      highlightSourceRow,
    )
    provEl.hidden = false
    syncComposerDisabled(false)
  }

  const consumeSseStream = async (response: Response, seq: number) => {
    const reader = response.body?.getReader()
    if (!reader) {
      showFallbackCard('error')
      return
    }

    const decoder = new TextDecoder()
    let buffer = ''
    let rawAnswer = ''
    const collectedChunks: RawAiSearchChunk[] = []

    const normalizeOptions = {
      currentLang: config.currentLang,
      defaultLocale: config.defaultLocale,
      moreLocales: config.moreLocales,
      basePath: config.basePath,
      maxResults: config.maxResults || DEFAULT_AI_SEARCH_MAX_RESULTS,
    }

    try {
      while (true) {
        const { value, done } = await reader.read()
        if (disposed || seq !== requestSeq) {
          await reader.cancel().catch(() => undefined)
          return
        }
        if (done) {
          break
        }
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split(/\r?\n/)
        buffer = lines.pop() ?? ''

        for (const line of lines) {
          if (!line.startsWith('data:')) {
            continue
          }
          const event = parseAskAiSseEventData(line.slice(5))
          if (event.chunks) {
            collectedChunks.push(...event.chunks)
          }
          if (event.deltaText) {
            rawAnswer += event.deltaText
            loadingEl.hidden = true
            const partialSources = normalizeAiSearchResults(collectedChunks, normalizeOptions)
            renderSources(sourcesEl, partialSources)
            renderAnswerParagraphs(
              answerEl,
              sanitizeAskAnswerText(rawAnswer),
              partialSources.length,
              config.citeLabelTemplate,
              highlightSourceRow,
            )
          }
          if (event.done) {
            break
          }
        }
      }

      if (disposed || seq !== requestSeq) {
        return
      }
      const finalSources = normalizeAiSearchResults(collectedChunks, normalizeOptions)
      renderFinalAnswer(sanitizeAskAnswerText(rawAnswer), finalSources)
    }
    finally {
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
    abortFetch()
    const seq = ++requestSeq

    questionEl.textContent = question
    answerEl.textContent = ''
    sourcesEl.textContent = ''
    sourcesEl.hidden = true
    provEl.hidden = true
    loadingEl.hidden = false
    showView('answer')
    syncComposerDisabled(true)

    const controller = new AbortController()
    fetchController = controller
    const timeoutMs = Math.max(1000, config.timeoutMs || DEFAULT_ASK_AI_TIMEOUT_MS)
    timeoutId = window.setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    try {
      const response = await fetch(`${config.endpoint}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: [{ role: 'user', content: question }],
        }),
        signal: controller.signal,
      })

      if (timeoutId !== null) {
        window.clearTimeout(timeoutId)
        timeoutId = null
      }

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
        await consumeSseStream(response, seq)
        return
      }

      const payload = await response.json() as unknown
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
      renderFinalAnswer(parsed.answer, parsed.sources)
    }
    catch {
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId)
        timeoutId = null
      }
      if (!disposed && seq === requestSeq) {
        showFallbackCard('error')
      }
    }
  }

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
    abortFetch()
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
    abortFetch()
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
