import type { ThemeConfig } from '@/types'
import { ThemeConfigSchema } from './config-schema'

/**
 * Theme configuration entry point.
 *
 * Two modes:
 *
 * 1. **Theme dev mode** (this file is read directly via `@/config`).
 *    Happens when developing astro-theme-shiori itself or when no consumer
 *    project is in play. The inline `defaults` object below acts as the
 *    fallback configuration.
 *
 * 2. **Consumer mode** (this file is replaced by `virtual:shiori/config`).
 *    The integration installs a Vite `resolveId` hook that re-routes `@/config`
 *    to a virtual module whose contents are computed from the consumer's
 *    `shiori.config.yaml` deep-merged on top of `default-config.yaml`. The
 *    inline defaults below are therefore never read in consumer builds.
 *
 * Why inline TS defaults instead of `readFileSync('default-config.yaml')`?
 * Vite 7 / Astro 6 bundles this file into the prerender chunk; any runtime
 * filesystem lookup relative to `import.meta.url` resolves to a path inside
 * `dist/.prerender/` which doesn't exist, and the build crashes. Inlining
 * defaults as TS keeps this module side-effect-free and safe to bundle.
 *
 * **Keep in sync with `default-config.yaml` at the package root.** The YAML
 * file remains the authoritative source for the integration's runtime
 * merge logic; this object only kicks in when the virtual module is not
 * installed (i.e. theme-dev mode). If the two ever drift, the integration
 * (consumer mode) is the truth.
 */

const defaults = {
  site: {
    title: 'Shiori',
    subtitle: '',
    description: 'A quiet, typography-first multilingual blog built with Astro and Shiori.',
    i18nTitle: false,
    author: 'Shiori Author',
    url: 'https://example.com',
    base: '/',
    favicon: '/icons/favicon.svg',
  },
  color: {
    mode: 'light' as const,
    light: {
      primary: 'oklch(0.21191607 0.00247065 145.48758214)',
      secondary: 'oklch(0.31179271 0.00224400 145.52146227)',
      muted: 'oklch(0.49105105 0.00336889 128.53699206)',
      background: 'oklch(0.99051425 0.00263329 106.44734969)',
      highlight: 'oklch(0.75495524 0.14713397 28.49015736 / 0.55)',
    },
    dark: {
      primary: 'oklch(0.95402629 0.00531169 106.49974433)',
      secondary: 'oklch(0.87753285 0.00420232 121.56968352)',
      muted: 'oklch(0.74191438 0.00479598 134.85881955)',
      background: 'oklch(0.21710894 0.00248997 247.94110117)',
      highlight: 'oklch(0.75495524 0.14713397 28.49015736 / 0.36)',
    },
  },
  global: {
    locale: 'zh',
    moreLocales: ['en', 'ja'],
    fontStyle: 'serif' as const,
    dateFormat: 'YYYY-MM-DD' as const,
    toc: true,
    katex: true,
    reduceMotion: false,
  },
  comment: {
    enabled: false,
    giscus: {
      repo: '',
      repoId: '',
      category: '',
      categoryId: '',
      mapping: 'pathname' as const,
      strict: '0' as const,
      reactionsEnabled: '1' as const,
      emitMetadata: '0' as const,
      inputPosition: 'bottom' as const,
    },
    twikoo: { envId: '' },
    waline: {
      serverURL: '',
      emoji: ['https://unpkg.com/@waline/emojis@1.2.0/tw-emoji'],
      search: false,
      imageUploader: false,
    },
  },
  seo: {
    twitterID: '',
    verification: { google: '', bing: '', yandex: '', baidu: '' },
    googleAnalyticsID: '',
    filterGaCrawler: false,
    umamiAnalyticsID: '',
    cloudflareAnalyticsToken: '',
    follow: { feedID: '', userID: '' },
    llms: {
      featured: [],
      recentCount: 10,
    },
  },
  search: {
    provider: 'pagefind' as const,
    aiSearch: {
      endpoint: '',
      maxResults: 8,
      timeoutMs: 5000,
      fallbackToPagefind: true,
      fallbackOnEmpty: true,
      mcpInLlmsTxt: false,
    },
  },
  askAi: {
    enabled: false,
    endpoint: '',
    timeoutMs: 15000,
  },
  footer: {
    links: [
      { name: 'RSS', url: '/atom.xml' },
    ],
    startYear: 2026,
  },
  collections: {
    posts: { enabled: true },
    notes: { enabled: true },
    journals: { enabled: true },
  },
  og: {
    brandImage: '',
  },
  preload: {
    imageHostURL: '',
    customGoogleAnalyticsJS: '',
    customUmamiAnalyticsJS: '',
  },
}

export const themeConfig: ThemeConfig = ThemeConfigSchema.parse(defaults) as ThemeConfig

export const base = themeConfig.site.base === '/' ? '' : themeConfig.site.base.replace(/\/$/, '')
export const defaultLocale = themeConfig.global.locale
export const moreLocales = themeConfig.global.moreLocales
export const allLocales = [defaultLocale, ...moreLocales]
export const ogCacheDir: string | false | undefined = undefined
export const themeRoot: string | undefined = undefined

// Pagination
// Used by posts/notes/journals list pages.
export const POSTS_PER_PAGE = 7
export const NOTES_PER_PAGE = 7
export const JOURNALS_PER_PAGE = 7
