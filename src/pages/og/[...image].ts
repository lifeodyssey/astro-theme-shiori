import type { APIRoute } from 'astro'
import type { CollectionEntry } from 'astro:content'
import type { OGImageOptions } from '@/utils/og-cache'
import { existsSync } from 'node:fs'
import { stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { getCollection } from 'astro:content'
import { dynamicCollections } from 'virtual:shiori/dynamic-collections'
import {
  ogCacheDir as configuredOgCacheDir,
  themeRoot as configuredThemeRoot,
  defaultLocale,
  themeConfig,
} from '@/config'
import { getUI } from '@/i18n/ui'
import { getPostCategory } from '@/utils/content'
import { getJournalDescription, getNoteDescription, getPostDescription } from '@/utils/description'
import {
  createFileHashCache,
  getOgCacheFileName,
  pruneStaleOgCache,
  readCachedOgImage,
  resolveOgCacheDir,
  writeCachedOgImage,
} from '@/utils/og-cache'
import {
  formatOgDomain,
  formatOgIsoDate,
  formatOgLocaleBadge,
  formatOgTagsLine,
} from '@/utils/og-image'
import { renderOgImage, renderOgImagesInPool, toOgSlug } from '@/utils/og-renderer'
import { resolveLocalizedSiteText, resolveSiteTitle } from '@/utils/site-meta'

function resolveThemeRoot(): string {
  if (configuredThemeRoot && existsSync(join(configuredThemeRoot, 'assets/og-fonts'))) {
    return configuredThemeRoot
  }

  const fromMeta = resolve(dirname(fileURLToPath(import.meta.url)), '../../..')
  if (existsSync(join(fromMeta, 'assets/og-fonts'))) {
    return fromMeta
  }

  try {
    const themeRequire = createRequire(import.meta.url)
    return dirname(themeRequire.resolve('astro-theme-shiori/package.json'))
  }
  catch {
    return process.cwd()
  }
}

function resolveBrandImagePath(brandImage: string | undefined, resolvedThemeRoot: string): string | undefined {
  const trimmed = brandImage?.trim()
  if (!trimmed) {
    return undefined
  }
  if (isAbsolute(trimmed) && existsSync(trimmed)) {
    return trimmed
  }
  const rel = trimmed.replace(/^\/+/, '')
  const candidates = [
    resolve(process.cwd(), 'public', rel),
    resolve(resolvedThemeRoot, 'public', rel),
  ]
  return candidates.find(candidate => existsSync(candidate))
}

function resolveLocalizedSubtitle(lang: string): string {
  const currentUI = getUI(lang)
  return resolveLocalizedSiteText(
    themeConfig.site.subtitle,
    currentUI.subtitle,
    lang,
    themeConfig.site.i18nTitle,
  )
}

function resolveEntryLang(entryId: string, frontmatterLang: string | undefined): string {
  if (frontmatterLang && frontmatterLang.trim()) {
    return frontmatterLang.trim()
  }
  const suffixMatch = entryId.match(/\.([a-z]{2}(?:-[a-z]{2})?)$/i)
  return suffixMatch ? suffixMatch[1].toLowerCase() : defaultLocale
}

interface DynamicOgCollectionEntry {
  id: string
  body?: string
  data: {
    title: string
    description?: string
    draft?: boolean
    lang?: string
    published?: Date
    categories?: string[]
    tags?: string[]
  }
}

async function readOptionalCollection<T>(name: string): Promise<T[]> {
  try {
    // @ts-expect-error - collection name may be dynamically discovered at build time
    const entries = await getCollection(name, ({ data }: { data: { draft?: boolean } }) => !data.draft)
    return entries as unknown as T[]
  }
  catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (
      message.includes(`The collection "${name}" does not exist`)
      || message.includes(`The collection "${name}" is empty`)
    ) {
      return []
    }
    throw error
  }
}

const themeRoot = resolveThemeRoot()
const OG_FONTS = [
  join(themeRoot, 'assets/og-fonts/NotoSerifSC-SemiBold.otf'),
  join(themeRoot, 'assets/og-fonts/Literata-Variable.ttf'),
  join(themeRoot, 'assets/og-fonts/IBMPlexMono-Medium.ttf'),
]
const BRAND_IMAGE_PATH = resolveBrandImagePath(themeConfig.og?.brandImage, themeRoot)
const SITE_DOMAIN = formatOgDomain(themeConfig.site.url)
const SITE_AUTHOR = themeConfig.seo?.person?.name || themeConfig.site.author
const defaultUI = getUI(defaultLocale)
const SITE_TITLE = resolveSiteTitle(
  themeConfig.site.title,
  defaultUI.title,
  themeConfig.site.i18nTitle,
)

// eslint-disable-next-line antfu/no-top-level-await
const posts = await getCollection(
  'posts',
  ({ data }: CollectionEntry<'posts'>) => !data.draft,
)
// eslint-disable-next-line antfu/no-top-level-await
const notes = await readOptionalCollection<CollectionEntry<'notes'>>('notes')
// eslint-disable-next-line antfu/no-top-level-await
const journals = await readOptionalCollection<CollectionEntry<'journals'>>('journals')
// eslint-disable-next-line antfu/no-top-level-await
const dynamicEntriesByCollection = await Promise.all(
  dynamicCollections.map(async (collection) => {
    const entries = await readOptionalCollection<DynamicOgCollectionEntry>(collection)
    return { collection, entries }
  }),
)

interface OGPage {
  title: string
  description: string
  lang: string
  category: string
  date: string
  tags: string
  localeCode: string
  subtitle: string
}

function buildPostOgPage(post: CollectionEntry<'posts'>): OGPage {
  const lang = resolveEntryLang(post.id, post.data.lang)
  const currentUI = getUI(lang)
  const systemCategory = getPostCategory(post)
  const category = post.data.categories?.[0]
    || (currentUI[systemCategory as keyof typeof currentUI] as string | undefined)
    || systemCategory
  return {
    title: post.data.title,
    description: getPostDescription(post, 'og'),
    lang,
    category,
    date: formatOgIsoDate(post.data.published),
    tags: formatOgTagsLine(post.data.tags),
    localeCode: formatOgLocaleBadge(lang, 'posts'),
    subtitle: resolveLocalizedSubtitle(lang),
  }
}

function buildCollectionOgPage(
  entry: Pick<DynamicOgCollectionEntry, 'id' | 'data'>,
  collection: string,
  fallbackCategory: string,
  description: string,
): OGPage {
  const lang = resolveEntryLang(entry.id, entry.data.lang)
  const currentUI = getUI(lang)
  const localizedLabel = currentUI[collection as keyof typeof currentUI]
  const category = entry.data.categories?.[0]
    || (typeof localizedLabel === 'string' ? localizedLabel : undefined)
    || fallbackCategory
  return {
    title: entry.data.title,
    description,
    lang,
    category,
    date: formatOgIsoDate(entry.data.published),
    tags: formatOgTagsLine(entry.data.tags),
    localeCode: formatOgLocaleBadge(lang, collection),
    subtitle: resolveLocalizedSubtitle(lang),
  }
}

const SITE_EYEBROW_MAP: Record<string, string> = {
  'zh': '个人博客',
  'zh-tw': '個人部落格',
  'ja': '個人ブログ',
}

const pages = Object.fromEntries([
  [
    'site',
    {
      title: SITE_TITLE,
      description: resolveLocalizedSiteText(
        themeConfig.site.description,
        defaultUI.description,
        defaultLocale,
        themeConfig.site.i18nTitle,
        true,
      ),
      lang: defaultLocale,
      category: SITE_EYEBROW_MAP[defaultLocale] ?? 'Personal Blog',
      date: '',
      tags: '',
      localeCode: formatOgLocaleBadge(defaultLocale, 'site'),
      subtitle: resolveLocalizedSubtitle(defaultLocale),
    } satisfies OGPage,
  ],
  ...posts.map((post: CollectionEntry<'posts'>) => [`${post.id}.md`, buildPostOgPage(post)]),
  ...notes.map((note: CollectionEntry<'notes'>) => [
    `notes/${note.id}.md`,
    buildCollectionOgPage(note, 'notes', 'Notes', getNoteDescription(note, 'og')),
  ]),
  ...journals.map((journal: CollectionEntry<'journals'>) => [
    `journals/${journal.id}.md`,
    buildCollectionOgPage(journal, 'journals', 'Journal', getJournalDescription(journal, 'og')),
  ]),
  ...dynamicEntriesByCollection.flatMap(({ collection, entries }) => {
    const fallbackLabel = collection.charAt(0).toUpperCase() + collection.slice(1)
    return entries.map(entry => [
      `${collection}/${entry.id}.md`,
      buildCollectionOgPage(entry, collection, fallbackLabel, entry.data.description ?? ''),
    ])
  }),
]) as Record<string, OGPage>

function buildOgImageOptions(page: OGPage): OGImageOptions {
  return {
    cacheDir: false,
    title: page.title,
    description: page.description,
    lang: page.lang,
    category: page.category,
    date: page.date,
    author: SITE_AUTHOR,
    domain: SITE_DOMAIN,
    tags: page.tags,
    brandTitle: SITE_TITLE,
    brandImagePath: BRAND_IMAGE_PATH,
    subtitle: page.subtitle,
    localeCode: page.localeCode,
    fonts: OG_FONTS,
  }
}

const hashFile = createFileHashCache()
const renderedImages = new Map<string, Uint8Array>()

interface OGStaticProps {
  imageOptions: OGImageOptions
  cacheFileName: string
}

async function hasCachedOgImage(cacheDir: string, fileName: string): Promise<boolean> {
  try {
    const info = await stat(join(cacheDir, fileName))
    return info.isFile() && info.size > 0
  }
  catch {
    return false
  }
}

export async function getStaticPaths() {
  const cacheDir = resolveOgCacheDir({ optionDir: configuredOgCacheDir })
  renderedImages.clear()

  const entries = await Promise.all(
    Object.entries(pages).map(async ([pageKey, page]) => {
      const imageOptions = buildOgImageOptions(page)
      const slug = toOgSlug(pageKey, imageOptions.format)
      const cacheFileName = await getOgCacheFileName(imageOptions, hashFile)
      return { slug, imageOptions, cacheFileName }
    }),
  )

  // In dev mode, skip eager full-site batch rendering and cache pruning so
  // `astro dev` stays fast and `GET` lazily renders only requested OG routes.
  if (!import.meta.env.DEV) {
    if (cacheDir) {
      const activeFiles = new Set(entries.map(entry => entry.cacheFileName))
      await pruneStaleOgCache(cacheDir, activeFiles)
    }

    const uniqueEntries = new Map<string, OGImageOptions>()
    for (const entry of entries) {
      if (!uniqueEntries.has(entry.cacheFileName)) {
        uniqueEntries.set(entry.cacheFileName, entry.imageOptions)
      }
    }

    const misses: Array<{ key: string, options: OGImageOptions }> = []
    if (cacheDir) {
      const cacheChecks = await Promise.all(
        Array.from(uniqueEntries.entries(), async ([fileName, imageOptions]) => ({
          fileName,
          imageOptions,
          hit: await hasCachedOgImage(cacheDir, fileName),
        })),
      )
      for (const item of cacheChecks) {
        if (!item.hit) {
          misses.push({ key: item.fileName, options: item.imageOptions })
        }
      }
    }
    else {
      for (const [fileName, imageOptions] of uniqueEntries.entries()) {
        misses.push({ key: fileName, options: imageOptions })
      }
    }

    if (misses.length > 0) {
      const rendered = await renderOgImagesInPool(misses, { themeRoot })
      await Promise.all(
        Array.from(rendered.entries(), async ([fileName, bytes]) => {
          if (cacheDir) {
            const written = await writeCachedOgImage(cacheDir, fileName, bytes)
            if (!written) {
              renderedImages.set(fileName, bytes)
            }
          }
          else {
            renderedImages.set(fileName, bytes)
          }
        }),
      )
    }
  }

  return entries.map(({ slug, imageOptions, cacheFileName }) => ({
    params: { image: slug },
    props: { imageOptions, cacheFileName } satisfies OGStaticProps,
  }))
}

export const GET: APIRoute = async ({ props }) => {
  const { imageOptions, cacheFileName } = props as Partial<OGStaticProps>
  if (!imageOptions) {
    return new Response('Not Found', { status: 404 })
  }

  const cacheDir = resolveOgCacheDir({ optionDir: configuredOgCacheDir })
  const fileName = cacheFileName ?? await getOgCacheFileName(imageOptions, hashFile)

  const inMemory = renderedImages.get(fileName)
  if (inMemory) {
    return new Response(new Uint8Array(inMemory), {
      headers: { 'Content-Type': 'image/png' },
    })
  }

  if (cacheDir) {
    const cached = await readCachedOgImage(cacheDir, fileName)
    if (cached) {
      return new Response(new Uint8Array(cached), {
        headers: { 'Content-Type': 'image/png' },
      })
    }
  }

  const bytes = await renderOgImage(imageOptions, { themeRoot })
  if (cacheDir) {
    await writeCachedOgImage(cacheDir, fileName, bytes)
  }
  return new Response(new Uint8Array(bytes), {
    headers: { 'Content-Type': 'image/png' },
  })
}
