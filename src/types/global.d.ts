import type { AttributifyAttributes } from '@unocss/preset-attributify'

declare global {
  namespace astroHTML.JSX {
    interface HTMLAttributes extends AttributifyAttributes {}
  }

  interface ShioriHeadHelpers {
    initTheme: (doc?: Document) => void
    initMotionPref: (doc?: Document) => boolean
    activateAsyncStylesheets: (doc?: Document) => void
  }

  interface Window {
    webkitAudioContext: typeof AudioContext
    __shioriHead?: ShioriHeadHelpers
    __shioriHeadTransitionListeners?: boolean
    __shioriGaInitialized?: boolean
    __shioriFooterSyncInitialized?: boolean
    dataLayer?: unknown[]
    gtag?: (...args: unknown[]) => void
  }
  interface Document {
    startViewTransition: (updateCallback: () => void) => ViewTransition
  }

  interface ViewTransition {
    finished: Promise<void>
    ready: Promise<void>
    updateCallbackDone: Promise<void>
  }
}

export {}
