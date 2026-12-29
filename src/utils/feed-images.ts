import { readdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve as resolvePath } from 'node:path'
import MarkdownIt from 'markdown-it'
import { parse } from 'node-html-parser'
import yaml from 'yaml'

export const FEED_POST_LIMIT = 25

const SUPPORTED_IMAGE_EXT_RE = /\.(?:jpeg|jpg|png|gif|webp)$/i
const MARKDOWN_EXT_RE = /\.(?:md|mdx)$/i
const HTML_IMG_MARKER_RE = /<img/i
const FS_CONCURRENCY = 16

const markdownParser = new MarkdownIt({ html: true })

export interface CollectFeedImagesOptions {
  /** Consumer project root (or theme root in standalone mode). */
  projectRoot: string
  allLocales: readonly string[]
  defaultLocale: string
  /** Maximum number of recent posts per locale (defaults to 25, matching feed.ts). */
  limit?: number
}

export interface FeedImageManifestEntry {
  /** Lookup key matching `/content/posts/...` used by `src/utils/feed.ts`. */
  key: string
  /** Absolute POSIX-normalized filesystem path to the image file. */
  filePath: string
}

interface PostEntry {
  baseId: string
  lang: string
  publishedMs: number
  body: string
  absPath: string
}

function splitFrontmatter(raw: string): { frontmatter: string, body: string } {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)
  if (!match) {
    return { frontmatter: '', body: raw }
  }
  return {
    frontmatter: match[1] ?? '',
    body: raw.slice(match[0].length),
  }
}

/**
 * Parse a frontmatter date value the same way Astro's `z.coerce.date()` sees it,
 * normalizing bare space-separated timestamps (e.g. `2022-07-22 22:56:18`) as UTC.
 */
function toTimestampMs(value: unknown): number | undefined {
  if (!value) {
    return undefined
  }
  if (value instanceof Date) {
    const time = value.getTime()
    return Number.isNaN(time) ? undefined : time
  }

  const str = String(value).trim()
  if (!str) {
    return undefined
  }

  const bareTimestamp = str.match(/^(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?))?$/)
  const normalized = bareTimestamp
    ? `${bareTimestamp[1]}T${bareTimestamp[2] ?? '00:00:00'}Z`
    : str

  const time = new Date(normalized).getTime()
  return Number.isNaN(time) ? undefined : time
}

function getBaseId(id: string, allLocales: readonly string[]): string {
  for (const lang of allLocales) {
    const suffix = `.${lang}`
    if (id.endsWith(suffix)) {
      return id.slice(0, -suffix.length)
    }
  }
  return id
}

function buildByLang(
  entries: PostEntry[],
  allLocales: readonly string[],
  defaultLocale: string,
): Partial<Record<string, PostEntry>> {
  const byLang: Partial<Record<string, PostEntry>> = {}
  const baseEntry = entries.find(entry => !entry.lang)

  for (const locale of allLocales) {
    byLang[locale] = entries.find(entry => entry.lang === locale)
  }

  if (baseEntry) {
    const zhEntry = byLang.zh
    const enEntry = byLang.en

    if (allLocales.includes('zh') && !zhEntry) {
      byLang.zh = baseEntry
    }
    if (allLocales.includes('en') && !enEntry && zhEntry) {
      byLang.en = baseEntry
    }
    if (!byLang[defaultLocale]) {
      byLang[defaultLocale] = baseEntry
    }
  }

  return byLang
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) {
    return []
  }

  const results = Array.from<R>({ length: items.length })
  let nextIndex = 0
  const workerCount = Math.min(concurrency, items.length)

  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex
        nextIndex += 1
        results[currentIndex] = await worker(items[currentIndex], currentIndex)
      }
    }),
  )

  return results
}

async function scanPostsDirectory(
  rootDir: string,
): Promise<{ markdownFiles: string[], hasSupportedImages: boolean }> {
  const markdownFiles: string[] = []
  let hasSupportedImages = false
  const visitedDirs = new Set<string>()
  const queue: string[] = [rootDir]

  const visitDir = async (currentDir: string) => {
    let realDir: string
    try {
      realDir = await realpath(currentDir)
    }
    catch {
      return
    }
    if (visitedDirs.has(realDir)) {
      return
    }
    visitedDirs.add(realDir)

    let entries
    try {
      entries = await readdir(currentDir, { withFileTypes: true })
    }
    catch {
      return
    }

    for (const entry of entries) {
      if (entry.name.startsWith('.')) {
        continue
      }
      const fullPath = resolvePath(currentDir, entry.name)
      let isDir = entry.isDirectory()
      let isFile = entry.isFile()
      if (entry.isSymbolicLink()) {
        try {
          const stats = await stat(fullPath)
          isDir = stats.isDirectory()
          isFile = stats.isFile()
        }
        catch {
          continue
        }
      }
      if (isDir) {
        queue.push(fullPath)
      }
      else if (isFile) {
        if (MARKDOWN_EXT_RE.test(entry.name)) {
          markdownFiles.push(relative(rootDir, fullPath))
        }
        else if (SUPPORTED_IMAGE_EXT_RE.test(entry.name)) {
          hasSupportedImages = true
        }
      }
    }
  }

  while (queue.length > 0) {
    const batch = queue.splice(0, FS_CONCURRENCY)
    await Promise.all(batch.map(visitDir))
  }

  markdownFiles.sort()
  return { markdownFiles, hasSupportedImages }
}

function isInsideDir(baseDir: string, targetPath: string): boolean {
  const rel = relative(baseDir, targetPath)
  return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
}

function hasPotentialRelativeImage(markdownBody: string): boolean {
  const hasImageMarker = markdownBody.includes('![') || HTML_IMG_MARKER_RE.test(markdownBody)
  if (!hasImageMarker) {
    return false
  }
  return markdownBody.includes('./')
    || markdownBody.includes('../')
    || markdownBody.includes('_images/')
}

export function extractRelativeImageSources(markdownBody: string): string[] {
  if (!hasPotentialRelativeImage(markdownBody)) {
    return []
  }

  const withoutComments = markdownBody.replace(/<!--[\s\S]*?-->/g, '')
  const html = markdownParser.render(withoutComments)
  const doc = parse(html)
  const sources: string[] = []

  for (const img of doc.getElementsByTagName('img')) {
    const src = img.getAttribute('src')?.trim()
    if (!src) {
      continue
    }
    if (src.startsWith('./') || src.startsWith('../') || src.startsWith('_images/')) {
      sources.push(src)
    }
  }

  return sources
}

async function resolveReferencedImage(
  src: string,
  postsDir: string,
  postsRealDir: string,
): Promise<FeedImageManifestEntry | null> {
  const prefixRemoved = src.replace(/^(?:\.\.\/)+|^\.\//, '')
  const cleanRel = prefixRemoved.split(/[?#]/, 1)[0] ?? ''
  if (!cleanRel) {
    return null
  }

  let decodedRel = cleanRel
  try {
    decodedRel = decodeURIComponent(cleanRel)
  }
  catch {
    decodedRel = cleanRel
  }

  // Try raw path first, then percent-decoded path (for filenames with spaces).
  const candidates = decodedRel === cleanRel ? [cleanRel] : [cleanRel, decodedRel]

  for (const relCandidate of candidates) {
    const resolvedPath = resolvePath(postsDir, relCandidate)
    if (!isInsideDir(postsDir, resolvedPath)) {
      continue
    }
    if (!SUPPORTED_IMAGE_EXT_RE.test(resolvedPath)) {
      continue
    }

    let realFile: string
    try {
      const stats = await stat(resolvedPath)
      if (!stats.isFile()) {
        continue
      }
      realFile = await realpath(resolvedPath)
    }
    catch {
      continue
    }

    if (!isInsideDir(postsRealDir, realFile)) {
      continue
    }

    const normalizedRel = relative(postsDir, resolvedPath).replace(/\\/g, '/')
    return {
      key: `/content/posts/${normalizedRel}`,
      filePath: resolvedPath.replace(/\\/g, '/'),
    }
  }

  return null
}

/**
 * Scan `content/posts/` for the N most recent published posts per locale
 * (matching `src/utils/content.ts` and `src/utils/feed.ts`) and collect unique
 * local image files referenced by those posts.
 */
export async function collectReferencedFeedImages(
  options: CollectFeedImagesOptions,
): Promise<FeedImageManifestEntry[]> {
  const {
    projectRoot,
    allLocales,
    defaultLocale,
    limit = FEED_POST_LIMIT,
  } = options

  const postsDir = resolvePath(projectRoot, 'content/posts')
  let postsRealDir: string
  try {
    postsRealDir = await realpath(postsDir)
  }
  catch {
    return []
  }

  const { markdownFiles, hasSupportedImages } = await scanPostsDirectory(postsDir)
  if (markdownFiles.length === 0 || !hasSupportedImages) {
    return []
  }

  const fallbackNow = Date.now()
  const parsedEntries = await mapWithConcurrency(
    markdownFiles,
    FS_CONCURRENCY,
    async (file): Promise<PostEntry | null> => {
      const absPath = resolvePath(postsDir, file)
      let raw: string
      try {
        raw = await readFile(absPath, 'utf8')
      }
      catch {
        return null
      }

      const { frontmatter, body } = splitFrontmatter(raw)
      let data: Record<string, unknown> = {}
      try {
        data = (yaml.parse(frontmatter) ?? {}) as Record<string, unknown>
      }
      catch {
        return null
      }

      // Mirror content.config.ts draft transform: explicit draft or missing title.
      if (data.draft === true || !data.title) {
        return null
      }

      const relPath = relative(postsDir, absPath).replace(/\\/g, '/')
      const id = relPath.replace(MARKDOWN_EXT_RE, '')
      const baseId = getBaseId(id, allLocales)
      const lang = typeof data.lang === 'string' ? data.lang : ''
      const publishedMs = toTimestampMs(data.published ?? data.date) ?? fallbackNow

      return {
        baseId,
        lang,
        publishedMs,
        body,
        absPath,
      }
    },
  )

  const groups = new Map<string, PostEntry[]>()
  for (const entry of parsedEntries) {
    if (!entry) {
      continue
    }
    const bucket = groups.get(entry.baseId) ?? []
    bucket.push(entry)
    groups.set(entry.baseId, bucket)
  }

  const postsByLocale = new Map<string, PostEntry[]>()
  for (const locale of allLocales) {
    postsByLocale.set(locale, [])
  }

  for (const groupEntries of groups.values()) {
    const byLang = buildByLang(groupEntries, allLocales, defaultLocale)
    for (const locale of allLocales) {
      const entry = byLang[locale]
      if (entry) {
        postsByLocale.get(locale)!.push(entry)
      }
    }
  }

  const recentPostFiles = new Map<string, PostEntry>()
  for (const locale of allLocales) {
    const localePosts = postsByLocale.get(locale) ?? []
    localePosts.sort((a, b) => b.publishedMs - a.publishedMs)
    for (const post of localePosts.slice(0, limit)) {
      recentPostFiles.set(post.absPath, post)
    }
  }

  const uniqueSources = new Set<string>()
  for (const post of recentPostFiles.values()) {
    for (const src of extractRelativeImageSources(post.body)) {
      uniqueSources.add(src)
    }
  }

  const resolvedEntries = await mapWithConcurrency(
    [...uniqueSources],
    FS_CONCURRENCY,
    src => resolveReferencedImage(src, postsDir, postsRealDir),
  )

  const manifest = new Map<string, FeedImageManifestEntry>()
  for (const resolved of resolvedEntries) {
    if (resolved && !manifest.has(resolved.key)) {
      manifest.set(resolved.key, resolved)
    }
  }

  return [...manifest.values()].sort((a, b) => a.key.localeCompare(b.key))
}

/**
 * Generate the virtual module source code for `virtual:retypeset/feed-images`.
 */
export async function generateFeedImagesVirtualModule(
  options: CollectFeedImagesOptions,
): Promise<string> {
  const entries = await collectReferencedFeedImages(options)
  if (entries.length === 0) {
    return `// Auto-generated by retypeset-odyssey integration. Do not edit.
export const feedImages = {}
`
  }

  const lines = entries.map(
    entry => `  ${JSON.stringify(entry.key)}: () => import(${JSON.stringify(entry.filePath)}),`,
  )
  return `// Auto-generated by retypeset-odyssey integration. Do not edit.
export const feedImages = {
${lines.join('\n')}
}
`
}
