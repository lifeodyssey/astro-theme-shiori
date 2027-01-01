import type { Language } from '@/i18n/config'

export type LocalizedSiteValue = string | Partial<Record<Language, string>>

const DEFAULT_THEME_SITE_TITLE = 'Shiori'
const DEFAULT_THEME_SITE_DESCRIPTION = 'A quiet, typography-first multilingual blog built with Astro and Shiori.'

/**
 * Resolve the user-facing site title for a given locale.
 *
 * Explicit consumer titles always win over theme i18n defaults; `i18nTitle`
 * only falls back to `uiTitle` when `configuredTitle` is empty or unchanged
 * from the generic theme default (`Shiori`).
 */
export function resolveSiteTitle(
  configuredTitle: string,
  uiTitle: string | undefined,
  i18nTitle: boolean,
): string {
  const trimmed = configuredTitle.trim()
  if (trimmed && (!i18nTitle || trimmed !== DEFAULT_THEME_SITE_TITLE)) {
    return trimmed
  }
  return uiTitle || trimmed || DEFAULT_THEME_SITE_TITLE
}

function extractConfiguredSiteText(
  configured: LocalizedSiteValue | undefined,
  lang: string,
): string {
  if (typeof configured === 'string') {
    return configured.trim()
  }
  if (configured && typeof configured === 'object') {
    const localized = (configured as Record<string, string | undefined>)[lang]
    return typeof localized === 'string' ? localized.trim() : ''
  }
  return ''
}

/**
 * Resolve a `LocalizedString` site field (`subtitle` or `description`) for
 * `lang`, honoring per-language maps first, then explicit plain strings, and
 * falling back to `uiFallback` when `i18nTitle` is enabled (or when unset).
 */
export function resolveLocalizedSiteText(
  configured: LocalizedSiteValue | undefined,
  uiFallback: string | undefined,
  lang: string,
  i18nTitle: boolean,
  fallbackWhenEmpty = false,
): string {
  const configuredText = extractConfiguredSiteText(configured, lang)
  const isDefaultDescription = i18nTitle && configuredText === DEFAULT_THEME_SITE_DESCRIPTION
  if (configuredText && !isDefaultDescription) {
    return configuredText
  }
  if (fallbackWhenEmpty || i18nTitle) {
    return uiFallback || configuredText || ''
  }
  return ''
}
