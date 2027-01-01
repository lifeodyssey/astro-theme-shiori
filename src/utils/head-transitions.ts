const MAX_ANIMATED_POST_BLOCKS = 7
const SOFT_NAV_CLEANUP_FALLBACK_MS = 1200

interface AstroBeforePreparationEvent extends Event {
  signal?: AbortSignal
}

interface AstroBeforeSwapEvent extends Event {
  newDocument: Document
  viewTransition?: ViewTransition
}

export function initHeadTransitions(win: Window = window, doc: Document = document): void {
  if (win.__shioriHeadTransitionListeners) {
    return
  }
  win.__shioriHeadTransitionListeners = true

  let softNavToken = 0
  let teardownSoftNav: (() => void) | null = null

  function clearSoftNav(targetDoc: Document = doc): void {
    if (teardownSoftNav) {
      const teardown = teardownSoftNav
      teardownSoftNav = null
      teardown()
    }
    targetDoc.documentElement.removeAttribute('data-soft-nav')
  }

  function scheduleSoftNavCleanup(token: number): void {
    const postContent = doc.getElementById('post-content')
    const animationContainer = postContent?.querySelector(':scope > [data-article-find-content]') ?? postContent
    const animatedCount = animationContainer
      ? Math.min(animationContainer.children.length, MAX_ANIMATED_POST_BLOCKS)
      : 0

    if (animatedCount === 0) {
      if (token === softNavToken) {
        clearSoftNav(doc)
      }
      return
    }

    const lastAnimatedChild = animationContainer!.children[animatedCount - 1]
    const onAnimationDone = (event: Event) => {
      const animEvent = event as AnimationEvent
      if (animEvent.target !== lastAnimatedChild || animEvent.animationName !== 'fadeInUp') {
        return
      }
      if (token === softNavToken) {
        clearSoftNav(doc)
      }
    }

    const fallbackTimer = win.setTimeout(() => {
      if (token === softNavToken) {
        clearSoftNav(doc)
      }
    }, SOFT_NAV_CLEANUP_FALLBACK_MS)

    lastAnimatedChild.addEventListener('animationend', onAnimationDone)
    lastAnimatedChild.addEventListener('animationcancel', onAnimationDone)

    teardownSoftNav = () => {
      win.clearTimeout(fallbackTimer)
      lastAnimatedChild.removeEventListener('animationend', onAnimationDone)
      lastAnimatedChild.removeEventListener('animationcancel', onAnimationDone)
    }
  }

  doc.addEventListener('astro:before-preparation', (event) => {
    const prepEvent = event as AstroBeforePreparationEvent
    const prepToken = ++softNavToken
    clearSoftNav(doc)
    prepEvent.signal?.addEventListener('abort', () => {
      if (prepToken === softNavToken) {
        clearSoftNav(doc)
      }
    }, { once: true })
  })

  // Update theme and motion preference before page transition to prevent flashing
  doc.addEventListener('astro:before-swap', (event) => {
    const { newDocument, viewTransition } = event as AstroBeforeSwapEvent
    const swapToken = ++softNavToken
    clearSoftNav(doc)

    const head = win.__shioriHead
    head?.initTheme(newDocument)
    const shouldReduceMotion = head?.initMotionPref(newDocument) ?? false
    const isThemeChanging = doc.documentElement.hasAttribute('data-theme-changing')
      || newDocument.documentElement.hasAttribute('data-theme-changing')

    if (!shouldReduceMotion && !isThemeChanging) {
      newDocument.documentElement.setAttribute('data-soft-nav', '')
    }
    else {
      newDocument.documentElement.removeAttribute('data-soft-nav')
    }

    if (viewTransition?.ready) {
      viewTransition.ready.catch(() => {
        if (swapToken === softNavToken) {
          clearSoftNav(doc)
        }
      })
    }
  })

  // Activate deferred stylesheets and schedule soft-nav cleanup after client-side swap
  doc.addEventListener('astro:after-swap', () => {
    win.__shioriHead?.activateAsyncStylesheets()
    if (doc.documentElement.hasAttribute('data-soft-nav')) {
      scheduleSoftNavCleanup(softNavToken)
    }
  })
}
