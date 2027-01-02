import { GA_CRAWLER_UA_PATTERN_SOURCE } from '@/utils/ga-crawler'

export function initGoogleAnalytics(): void {
  const gaScript = document.querySelector<HTMLScriptElement>('script[data-ga-id]')
  const googleAnalyticsID = gaScript?.dataset.gaId?.trim() ?? ''
  if (!googleAnalyticsID) {
    return
  }

  const customGoogleAnalyticsJS = gaScript?.dataset.gaCustomJs?.trim() ?? ''
  const filterGaCrawler = gaScript?.dataset.gaFilterCrawler === 'true'
  const userAgent = typeof navigator !== 'undefined' && typeof navigator.userAgent === 'string'
    ? navigator.userAgent
    : ''
  const isFilteredGaCrawler = filterGaCrawler
    && userAgent !== ''
    && new RegExp(GA_CRAWLER_UA_PATTERN_SOURCE, 'i').test(userAgent)

  if (isFilteredGaCrawler) {
    return
  }

  window.dataLayer = window.dataLayer || []
  window.gtag = window.gtag || function gtag() {
    // eslint-disable-next-line prefer-rest-params
    window.dataLayer!.push(arguments)
  }

  if (window.__shioriGaInitialized) {
    return
  }

  window.__shioriGaInitialized = true
  window.gtag('js', new Date())

  const gaConfig = customGoogleAnalyticsJS
    ? {
        send_page_view: false,
        transport_url: new URL(customGoogleAnalyticsJS).origin,
      }
    : {
        send_page_view: false,
      }

  window.gtag('config', googleAnalyticsID, gaConfig)

  document.addEventListener('astro:page-load', () => {
    window.gtag?.('event', 'page_view', {
      page_location: window.location.href,
      page_path: window.location.pathname + window.location.search,
      page_title: document.title,
    })
  })
}
