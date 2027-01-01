import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readdir, readFile, rename, unlink, writeFile } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import process from 'node:process'

export type RGBColor = [r: number, g: number, b: number]

export interface OGImageOptions {
  cacheDir?: string | false
  title: string
  description?: string
  lang?: string
  category?: string
  date?: string
  author?: string
  domain?: string
  tags?: string
  brandTitle?: string
  brandImagePath?: string
  subtitle?: string
  localeCode?: string
  fonts?: string[]
  format?: 'PNG' | 'JPEG' | 'WEBP'
  quality?: number
  // Kept optional for cache-key tests and theme customizers
  bgColor?: RGBColor
  accentColor?: RGBColor
}

export const DEFAULT_OG_CACHE_DIR = '.astro/og-cache'
const OG_CACHE_KEY_VERSION = 'shiori-paper-v1'
const HASHED_CACHE_FILE_RE = /^[0-9a-f]{64}\.(?:png|jpeg|webp)$/

export interface ResolveOgCacheDirOptions {
  envDir?: string
  optionDir?: string | false
  projectRoot?: string
}

/**
 * Resolve the persistent OG image cache directory.
 *
 * Precedence:
 * 1. `SHIORI_OG_CACHE_DIR` (or legacy `RETYPESET_OG_CACHE_DIR`) env var (`false` or `0` disables caching)
 * 2. `ogCacheDir` integration option (`false` disables caching)
 * 3. `<projectRoot>/.astro/og-cache`
 */
export function resolveOgCacheDir({
  envDir = process.env.SHIORI_OG_CACHE_DIR ?? process.env.RETYPESET_OG_CACHE_DIR,
  optionDir,
  projectRoot = process.cwd(),
}: ResolveOgCacheDirOptions = {}): string | false {
  const normalizedEnv = envDir?.trim()
  if (normalizedEnv) {
    const lowered = normalizedEnv.toLowerCase()
    if (lowered === 'false' || lowered === '0') {
      return false
    }
    return isAbsolute(normalizedEnv) ? normalizedEnv : resolve(projectRoot, normalizedEnv)
  }

  if (optionDir === false) {
    return false
  }

  if (typeof optionDir === 'string' && optionDir.trim() !== '') {
    const normalizedOption = optionDir.trim()
    return isAbsolute(normalizedOption) ? normalizedOption : resolve(projectRoot, normalizedOption)
  }

  return resolve(projectRoot, DEFAULT_OG_CACHE_DIR)
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalize)
  }
  if (value && typeof value === 'object') {
    const sorted: Record<string, unknown> = {}
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      const entry = (value as Record<string, unknown>)[key]
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry)
      }
    }
    return sorted
  }
  return value
}

export function createFileHashCache(): (filePath: string) => Promise<string> {
  const pending = new Map<string, Promise<string>>()
  return (filePath: string) => {
    let promise = pending.get(filePath)
    if (!promise) {
      promise = readFile(filePath).then(data =>
        createHash('sha256').update(data).digest('hex'),
      )
      pending.set(filePath, promise)
    }
    return promise
  }
}

const defaultFileHasher = createFileHashCache()

interface OgAssetHashes {
  fonts: string[]
  brandImage?: string
}

async function resolveAssetHashes(
  options: OGImageOptions,
  hashFile: (filePath: string) => Promise<string>,
): Promise<OgAssetHashes> {
  const fonts = await Promise.all(
    (options.fonts ?? []).map(async (font) => {
      if (/^https?:\/\//i.test(font)) {
        return `url:${font}`
      }
      return `file:${await hashFile(font)}`
    }),
  )

  const brandImage = options.brandImagePath
    ? `file:${await hashFile(options.brandImagePath)}`
    : undefined

  return { fonts, brandImage }
}

/**
 * Compute a deterministic SHA-256 cache key for an OG image render.
 *
 * Absolute filesystem paths for fonts and optional brand wordmark PNGs are
 * replaced by their SHA-256 content hashes so cached PNGs stay portable across
 * workspaces while invalidating automatically on any content, asset, or option
 * change.
 */
export async function computeOgCacheKey(
  options: OGImageOptions,
  hashFile: (filePath: string) => Promise<string> = defaultFileHasher,
): Promise<string> {
  const assetHashes = await resolveAssetHashes(options, hashFile)
  const normalizedOptions = {
    version: OG_CACHE_KEY_VERSION,
    title: options.title,
    description: options.description ?? '',
    lang: options.lang ?? 'zh',
    category: options.category ?? '',
    date: options.date ?? '',
    author: options.author ?? '',
    domain: options.domain ?? '',
    tags: options.tags ?? '',
    brandTitle: options.brandTitle ?? '',
    brandImage: assetHashes.brandImage,
    subtitle: options.subtitle ?? '',
    localeCode: options.localeCode ?? '',
    bgColor: options.bgColor,
    accentColor: options.accentColor,
    fonts: assetHashes.fonts,
    format: options.format ?? 'PNG',
    quality: options.quality ?? 90,
  }

  return createHash('sha256')
    .update(JSON.stringify(canonicalize(normalizedOptions)))
    .digest('hex')
}

export async function getOgCacheFileName(
  options: OGImageOptions,
  hashFile: (filePath: string) => Promise<string> = defaultFileHasher,
): Promise<string> {
  const hash = await computeOgCacheKey(options, hashFile)
  const ext = (options.format ?? 'PNG').toLowerCase()
  return `${hash}.${ext}`
}

export async function readCachedOgImage(
  cacheDir: string,
  fileName: string,
): Promise<Uint8Array | undefined> {
  try {
    const data = await readFile(join(cacheDir, fileName))
    return data.byteLength > 0 ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength) : undefined
  }
  catch {
    return undefined
  }
}

export async function writeCachedOgImage(
  cacheDir: string,
  fileName: string,
  imageBytes: Uint8Array,
): Promise<boolean> {
  const targetPath = join(cacheDir, fileName)
  const tempPath = join(cacheDir, `.${fileName}.${process.pid}.${randomUUID()}.tmp`)
  try {
    await mkdir(cacheDir, { recursive: true })
    await writeFile(tempPath, imageBytes)
    await rename(tempPath, targetPath)
    return true
  }
  catch {
    await unlink(tempPath).catch(() => undefined)
    return false
  }
}

/**
 * Remove stale hashed OG cache files that do not belong to the active set.
 * Ignores missing or read-only cache directories so builds never fail.
 */
export async function pruneStaleOgCache(
  cacheDir: string,
  activeFileNames: ReadonlySet<string>,
): Promise<number> {
  let entries: string[]
  try {
    entries = await readdir(cacheDir)
  }
  catch {
    return 0
  }

  let removed = 0
  await Promise.all(
    entries.map(async (entry) => {
      if (!HASHED_CACHE_FILE_RE.test(entry) || activeFileNames.has(entry)) {
        return
      }
      try {
        await unlink(join(cacheDir, entry))
        removed += 1
      }
      catch {
        // Ignore read-only or concurrently removed files.
      }
    }),
  )
  return removed
}
