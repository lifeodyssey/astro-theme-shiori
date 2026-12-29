import { Buffer } from 'node:buffer'
import { randomUUID } from 'node:crypto'
import { lookup as dnsLookup } from 'node:dns/promises'
import { mkdir, readFile, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import process from 'node:process'
import sharp from 'sharp'

export const DEFAULT_IMAGE_DIMENSIONS_CACHE = '.astro/image-dimensions.json'
export const DEFAULT_REMOTE_TIMEOUT_MS = 5000
export const DEFAULT_REMOTE_CONCURRENCY = 8
export const DEFAULT_MAX_REMOTE_BYTES = 512 * 1024
export const DEFAULT_REMOTE_CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000
export const DEFAULT_MAX_REDIRECTS = 5

const WINDOWS_DRIVE_RE = /^[a-z]:/i
const SCHEME_RE = /^[a-z][a-z0-9+.-]*:/i
const HTTP_URL_RE = /^https?:\/\//i
const BLOCKED_HOSTNAME_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain']
const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308])

function isWithin(root, candidate) {
  const name = relative(root, candidate)
  return name !== '..' && !name.startsWith(`..${sep}`) && !isAbsolute(name)
}

function parseBooleanEnv(value) {
  if (typeof value !== 'string') {
    return undefined
  }
  const normalized = value.trim().toLowerCase()
  if (normalized === 'false' || normalized === '0' || normalized === 'no' || normalized === 'off') {
    return false
  }
  if (normalized === 'true' || normalized === '1' || normalized === 'yes' || normalized === 'on') {
    return true
  }
  return undefined
}

/**
 * Resolve image dimension resolution settings.
 *
 * Precedence: environment variables > integration option > defaults.
 *
 * Environment variables:
 * - `RETYPESET_IMAGE_DIMENSIONS`: `false`/`0` disables dimension resolution completely
 * - `RETYPESET_IMAGE_DIMENSIONS_CACHE`: cache JSON path (`false`/`0` disables disk cache)
 * - `RETYPESET_IMAGE_DIMENSIONS_OFFLINE`: `true`/`1` enables cache-only offline mode (disables remote probing)
 * - `RETYPESET_IMAGE_DIMENSIONS_REMOTE`: `true`/`1` opts in to remote HTTP(S) probing (defaults to `false`)
 * - `RETYPESET_IMAGE_DIMENSIONS_CACHE_TTL_MS`: positive integer TTL in milliseconds for remote cache entries
 *
 * @param {object} [params]
 * @param {Record<string, string | undefined>} [params.env]
 * @param {boolean | { cachePath?: string | false, remote?: boolean, enabled?: boolean, timeoutMs?: number, concurrency?: number, cacheTtlMs?: number }} [params.option]
 * @param {string} [params.projectRoot]
 */
export function resolveImageDimensionsConfig({
  env = process.env,
  option,
  projectRoot = process.cwd(),
} = {}) {
  const optionObj = typeof option === 'object' && option !== null ? option : {}

  const envEnabled = parseBooleanEnv(env?.RETYPESET_IMAGE_DIMENSIONS)
  let enabled = true
  if (envEnabled !== undefined) {
    enabled = envEnabled
  }
  else if (option === false) {
    enabled = false
  }
  else if (typeof optionObj.enabled === 'boolean') {
    enabled = optionObj.enabled
  }

  let cachePath = resolve(projectRoot, DEFAULT_IMAGE_DIMENSIONS_CACHE)
  const rawEnvCache = env?.RETYPESET_IMAGE_DIMENSIONS_CACHE?.trim()
  if (rawEnvCache) {
    const lowered = rawEnvCache.toLowerCase()
    if (lowered === 'false' || lowered === '0') {
      cachePath = false
    }
    else {
      cachePath = isAbsolute(rawEnvCache) ? rawEnvCache : resolve(projectRoot, rawEnvCache)
    }
  }
  else if (optionObj.cachePath === false) {
    cachePath = false
  }
  else if (typeof optionObj.cachePath === 'string' && optionObj.cachePath.trim() !== '') {
    const trimmed = optionObj.cachePath.trim()
    cachePath = isAbsolute(trimmed) ? trimmed : resolve(projectRoot, trimmed)
  }

  const envOffline = parseBooleanEnv(env?.RETYPESET_IMAGE_DIMENSIONS_OFFLINE)
  const envRemote = parseBooleanEnv(env?.RETYPESET_IMAGE_DIMENSIONS_REMOTE)
  let remote = false
  if (envOffline === true) {
    remote = false
  }
  else if (envRemote !== undefined) {
    remote = envRemote
  }
  else if (typeof optionObj.remote === 'boolean') {
    remote = optionObj.remote
  }

  const timeoutMs = typeof optionObj.timeoutMs === 'number' && Number.isFinite(optionObj.timeoutMs) && optionObj.timeoutMs > 0
    ? optionObj.timeoutMs
    : DEFAULT_REMOTE_TIMEOUT_MS

  const concurrency = typeof optionObj.concurrency === 'number' && Number.isInteger(optionObj.concurrency) && optionObj.concurrency > 0
    ? optionObj.concurrency
    : DEFAULT_REMOTE_CONCURRENCY

  const rawEnvTtl = env?.RETYPESET_IMAGE_DIMENSIONS_CACHE_TTL_MS?.trim()
  const parsedEnvTtl = rawEnvTtl ? Number(rawEnvTtl) : Number.NaN
  let cacheTtlMs = DEFAULT_REMOTE_CACHE_TTL_MS
  if (Number.isFinite(parsedEnvTtl) && parsedEnvTtl > 0) {
    cacheTtlMs = parsedEnvTtl
  }
  else if (typeof optionObj.cacheTtlMs === 'number' && Number.isFinite(optionObj.cacheTtlMs) && optionObj.cacheTtlMs > 0) {
    cacheTtlMs = optionObj.cacheTtlMs
  }

  return {
    enabled,
    cachePath,
    remote,
    timeoutMs,
    concurrency,
    cacheTtlMs,
  }
}

function decodeHtmlEntities(value) {
  return value
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, '\'')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
}

/**
 * Classify an image `src` into remote HTTP(S), local file path, or skip.
 */
export function classifyImageSource(rawSrc) {
  if (typeof rawSrc !== 'string') {
    return { type: 'skip' }
  }
  const trimmed = decodeHtmlEntities(rawSrc).trim()
  if (!trimmed) {
    return { type: 'skip' }
  }

  // Skip Windows drive paths (e.g. C:\foo\bar.png, i:photo.jpg)
  if (WINDOWS_DRIVE_RE.test(trimmed)) {
    return { type: 'skip' }
  }

  // Skip protocol-relative URLs (//example.com/...)
  if (trimmed.startsWith('//')) {
    return { type: 'skip' }
  }

  if (HTTP_URL_RE.test(trimmed)) {
    try {
      const parsed = new URL(trimmed)
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { type: 'remote', url: parsed.href }
      }
    }
    catch {
      return { type: 'skip' }
    }
    return { type: 'skip' }
  }

  // Skip any other URI scheme (data:, file:, blob:, javascript:, mailto:, etc.)
  if (SCHEME_RE.test(trimmed)) {
    return { type: 'skip' }
  }

  // Local path: strip query string and hash
  const withoutQuery = trimmed.split(/[?#]/, 1)[0]
  if (!withoutQuery) {
    return { type: 'skip' }
  }

  let decodedPath = withoutQuery
  try {
    decodedPath = decodeURIComponent(withoutQuery)
  }
  catch {
    // Keep raw path if percent-encoding is malformed
  }

  return { type: 'local', path: decodedPath }
}

function isValidDimensions(dims) {
  return Boolean(
    dims
    && typeof dims.width === 'number'
    && typeof dims.height === 'number'
    && Number.isFinite(dims.width)
    && Number.isFinite(dims.height)
    && dims.width > 0
    && dims.height > 0,
  )
}

function applyExifOrientation(width, height, orientation) {
  const shouldSwap = typeof orientation === 'number' && orientation >= 5 && orientation <= 8
  const finalWidth = Math.round(shouldSwap ? height : width)
  const finalHeight = Math.round(shouldSwap ? width : height)
  if (finalWidth > 0 && finalHeight > 0) {
    return { width: finalWidth, height: finalHeight }
  }
  return null
}

function parseExifOrientation(buf, tiffStart, segmentEnd) {
  if (tiffStart + 8 > segmentEnd) {
    return undefined
  }
  const byteOrder = buf.readUInt16BE(tiffStart)
  let littleEndian
  if (byteOrder === 0x4949) {
    littleEndian = true
  }
  else if (byteOrder === 0x4D4D) {
    littleEndian = false
  }
  else {
    return undefined
  }

  const readU16 = offset => littleEndian ? buf.readUInt16LE(offset) : buf.readUInt16BE(offset)
  const readU32 = offset => littleEndian ? buf.readUInt32LE(offset) : buf.readUInt32BE(offset)

  if (readU16(tiffStart + 2) !== 42) {
    return undefined
  }

  const ifd0Offset = readU32(tiffStart + 4)
  const ifd0Start = tiffStart + ifd0Offset
  if (ifd0Start + 2 > segmentEnd) {
    return undefined
  }

  const entryCount = readU16(ifd0Start)
  for (let i = 0; i < entryCount; i += 1) {
    const entryOffset = ifd0Start + 2 + i * 12
    if (entryOffset + 12 > segmentEnd) {
      break
    }
    const tag = readU16(entryOffset)
    if (tag === 0x0112) {
      const orientation = readU16(entryOffset + 8)
      return orientation >= 1 && orientation <= 8 ? orientation : undefined
    }
  }
  return undefined
}

function parseJpegDimensions(buf) {
  if (buf.length < 4 || buf[0] !== 0xFF || buf[1] !== 0xD8) {
    return null
  }

  let offset = 2
  let orientation

  while (offset + 1 < buf.length) {
    // Skip any padding 0xFF bytes
    while (offset < buf.length && buf[offset] !== 0xFF) {
      offset += 1
    }
    while (offset < buf.length && buf[offset] === 0xFF) {
      offset += 1
    }
    if (offset >= buf.length) {
      return null
    }

    const marker = buf[offset]
    offset += 1

    // Standalone markers without length
    if (marker === 0x00 || marker === 0x01 || (marker >= 0xD0 && marker <= 0xD9)) {
      if (marker === 0xD9) {
        return null
      }
      continue
    }

    // Start of Scan: image data begins, stop scanning headers
    if (marker === 0xDA) {
      return null
    }

    if (offset + 2 > buf.length) {
      return null
    }
    const segmentLength = buf.readUInt16BE(offset)
    if (segmentLength < 2) {
      return null
    }
    const segmentEnd = offset + segmentLength

    // APP1 EXIF segment
    if (marker === 0xE1) {
      if (segmentEnd > buf.length) {
        // Wait for full APP1 segment so we don't miss EXIF orientation
        return null
      }
      if (
        segmentLength >= 8
        && buf[offset + 2] === 0x45 // E
        && buf[offset + 3] === 0x78 // x
        && buf[offset + 4] === 0x69 // i
        && buf[offset + 5] === 0x66 // f
        && buf[offset + 6] === 0x00
        && buf[offset + 7] === 0x00
      ) {
        const parsedOrientation = parseExifOrientation(buf, offset + 8, segmentEnd)
        if (parsedOrientation !== undefined) {
          orientation = parsedOrientation
        }
      }
    }

    // Start Of Frame markers (SOF0..SOF3, SOF5..SOF7, SOF9..SOF11, SOF13..SOF15)
    const isSof = (marker >= 0xC0 && marker <= 0xC3)
      || (marker >= 0xC5 && marker <= 0xC7)
      || (marker >= 0xC9 && marker <= 0xCB)
      || (marker >= 0xCD && marker <= 0xCF)

    if (isSof) {
      if (offset + 7 > buf.length) {
        return null
      }
      const height = buf.readUInt16BE(offset + 3)
      const width = buf.readUInt16BE(offset + 5)
      return applyExifOrientation(width, height, orientation)
    }

    if (segmentEnd > buf.length) {
      return null
    }
    offset = segmentEnd
  }

  return null
}

/**
 * Fast header-byte dimension parser for PNG, GIF, WebP, BMP, and JPEG (with EXIF orientation).
 * Returns `{ width, height }` if sufficient header bytes are present, or `null` otherwise.
 */
export function parseImageDimensionsFromBuffer(buf) {
  if (!buf || buf.length < 10) {
    return null
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A + IHDR
  if (
    buf.length >= 24
    && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4E && buf[3] === 0x47
    && buf[4] === 0x0D && buf[5] === 0x0A && buf[6] === 0x1A && buf[7] === 0x0A
    && buf[12] === 0x49 && buf[13] === 0x48 && buf[14] === 0x44 && buf[15] === 0x52
  ) {
    const width = buf.readUInt32BE(16)
    const height = buf.readUInt32BE(20)
    return width > 0 && height > 0 ? { width, height } : null
  }

  // GIF: GIF87a / GIF89a
  if (
    buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38
    && (buf[4] === 0x37 || buf[4] === 0x39) && buf[5] === 0x61
  ) {
    const width = buf.readUInt16LE(6)
    const height = buf.readUInt16LE(8)
    return width > 0 && height > 0 ? { width, height } : null
  }

  // WebP: RIFF....WEBP
  if (
    buf.length >= 30
    && buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46
    && buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
  ) {
    const chunk = buf.toString('ascii', 12, 16)
    if (chunk === 'VP8X') {
      const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16))
      const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16))
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (chunk === 'VP8 ' && buf[23] === 0x9D && buf[24] === 0x01 && buf[25] === 0x2A) {
      const width = buf.readUInt16LE(26) & 0x3FFF
      const height = buf.readUInt16LE(28) & 0x3FFF
      return width > 0 && height > 0 ? { width, height } : null
    }
    if (chunk === 'VP8L' && buf[20] === 0x2F) {
      const bits = buf.readUInt32LE(21)
      const width = (bits & 0x3FFF) + 1
      const height = ((bits >> 14) & 0x3FFF) + 1
      return width > 0 && height > 0 ? { width, height } : null
    }
  }

  // BMP: BM
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4D) {
    const width = Math.abs(buf.readInt32LE(18))
    const height = Math.abs(buf.readInt32LE(22))
    return width > 0 && height > 0 ? { width, height } : null
  }

  // JPEG: FF D8
  if (buf[0] === 0xFF && buf[1] === 0xD8) {
    return parseJpegDimensions(buf)
  }

  return null
}

function isPrivateOrReservedIpv4Octets(a, b, c) {
  if (a === 0 || a === 10 || a === 127 || a >= 224) {
    return true
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return true
  }
  if (a === 169 && b === 254) {
    return true
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return true
  }
  if (a === 192 && b === 168) {
    return true
  }
  if (a === 192 && b === 0 && (c === 0 || c === 2)) {
    return true
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return true
  }
  if (a === 198 && b === 51 && c === 100) {
    return true
  }
  if (a === 203 && b === 0 && c === 113) {
    return true
  }
  return false
}

function parseIpv6Groups(address) {
  const withoutZone = address.split('%', 1)[0].toLowerCase()
  const parts = withoutZone.split('::')
  if (parts.length > 2) {
    return null
  }

  const parseSegment = (segment) => {
    if (!segment) {
      return []
    }
    const tokens = segment.split(':')
    const out = []
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]
      if (token.includes('.')) {
        if (i !== tokens.length - 1 || isIP(token) !== 4) {
          return null
        }
        const octets = token.split('.').map(Number)
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3])
      }
      else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) {
          return null
        }
        out.push(Number.parseInt(token, 16))
      }
    }
    return out
  }

  const head = parseSegment(parts[0])
  const tail = parts.length === 2 ? parseSegment(parts[1]) : []
  if (!head || !tail) {
    return null
  }

  if (parts.length === 1) {
    return head.length === 8 ? head : null
  }

  const missing = 8 - (head.length + tail.length)
  if (missing < 1) {
    return null
  }
  return [...head, ...Array.from({ length: missing }, () => 0), ...tail]
}

/**
 * Returns `true` if `ip` belongs to a loopback, private, link-local,
 * cloud-metadata, CGNAT, documentation, multicast, or otherwise reserved range.
 */
export function isPrivateOrReservedIp(rawIp) {
  if (typeof rawIp !== 'string') {
    return true
  }
  const trimmed = rawIp.trim().replace(/^\[|\]$/g, '')
  const withoutZone = trimmed.split('%', 1)[0]
  const family = isIP(withoutZone)

  if (family === 4) {
    const octets = withoutZone.split('.').map(Number)
    return isPrivateOrReservedIpv4Octets(octets[0], octets[1], octets[2])
  }

  if (family === 6) {
    const g = parseIpv6Groups(withoutZone)
    if (!g) {
      return true
    }
    const allZeroPrefix = g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0
    // :: (unspecified) and ::1 (loopback) and IPv4-compatible ::/96
    if (allZeroPrefix && g[5] === 0) {
      if (g[6] === 0 && (g[7] === 0 || g[7] === 1)) {
        return true
      }
      return isPrivateOrReservedIpv4Octets((g[6] >> 8) & 0xFF, g[6] & 0xFF, (g[7] >> 8) & 0xFF)
    }
    // IPv4-mapped ::ffff:0:0/96
    if (allZeroPrefix && g[5] === 0xFFFF) {
      return isPrivateOrReservedIpv4Octets((g[6] >> 8) & 0xFF, g[6] & 0xFF, (g[7] >> 8) & 0xFF)
    }
    // IPv4-translated ::ffff:0:0:0/96
    if (g[0] === 0 && g[1] === 0 && g[2] === 0 && g[3] === 0 && g[4] === 0xFFFF && g[5] === 0) {
      return isPrivateOrReservedIpv4Octets((g[6] >> 8) & 0xFF, g[6] & 0xFF, (g[7] >> 8) & 0xFF)
    }
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48
    if (g[0] === 0x0064 && g[1] === 0xFF9B && (g[2] === 0 || g[2] === 1)) {
      return true
    }
    // Discard 100::/64
    if (g[0] === 0x0100 && g[1] === 0 && g[2] === 0 && g[3] === 0) {
      return true
    }
    // Documentation 2001:db8::/32
    if (g[0] === 0x2001 && g[1] === 0x0DB8) {
      return true
    }
    // Unique local fc00::/7, link-local fe80::/10, site-local fec0::/10, multicast ff00::/8
    if (
      (g[0] & 0xFE00) === 0xFC00
      || (g[0] & 0xFFC0) === 0xFE80
      || (g[0] & 0xFFC0) === 0xFEC0
      || (g[0] & 0xFF00) === 0xFF00
    ) {
      return true
    }
    return false
  }

  return true
}

/**
 * Validate that a remote URL uses http(s), carries no credentials, does not
 * target localhost/internal hostnames, and resolves exclusively to public IPs.
 */
export async function validateRemoteImageUrl(rawUrl, lookupImpl = dnsLookup) {
  let parsed
  try {
    parsed = new URL(rawUrl)
  }
  catch {
    return { ok: false, reason: 'invalid URL' }
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: `disallowed protocol "${parsed.protocol}"` }
  }

  if (parsed.username || parsed.password) {
    return { ok: false, reason: 'URL credentials are not allowed' }
  }

  const host = parsed.hostname.replace(/^\[|\]$/g, '').replace(/\.+$/, '').toLowerCase()
  if (!host) {
    return { ok: false, reason: 'empty hostname' }
  }

  if (host === 'localhost' || BLOCKED_HOSTNAME_SUFFIXES.some(suffix => host.endsWith(suffix))) {
    return { ok: false, reason: `blocked local/internal host "${host}"` }
  }

  if (isIP(host) !== 0) {
    if (isPrivateOrReservedIp(host)) {
      return { ok: false, reason: `blocked private/reserved IP "${host}"` }
    }
    return { ok: true, url: parsed.href }
  }

  if (typeof lookupImpl === 'function') {
    let records
    try {
      records = await lookupImpl(host, { all: true, verbatim: true })
    }
    catch (err) {
      return {
        ok: false,
        reason: `DNS lookup failed for "${host}": ${err instanceof Error ? err.message : String(err)}`,
      }
    }

    const list = Array.isArray(records) ? records : (records ? [records] : [])
    if (list.length === 0) {
      return { ok: false, reason: `DNS lookup returned no addresses for "${host}"` }
    }
    for (const record of list) {
      const address = typeof record === 'string' ? record : record?.address
      if (!address || isPrivateOrReservedIp(address)) {
        return { ok: false, reason: `host "${host}" resolved to private/reserved IP "${address ?? 'unknown'}"` }
      }
    }
  }

  return { ok: true, url: parsed.href }
}

function createConcurrencyLimiter(limit) {
  let active = 0
  const queue = []

  const next = () => {
    while (active < limit && queue.length > 0) {
      const item = queue.shift()
      active += 1
      Promise.resolve()
        .then(item.fn)
        .then(item.resolve, item.reject)
        .finally(() => {
          active -= 1
          next()
        })
    }
  }

  return fn => new Promise((resolvePromise, rejectPromise) => {
    queue.push({ fn, resolve: resolvePromise, reject: rejectPromise })
    next()
  })
}

async function resolveWithSharp(input) {
  const metadata = await sharp(input).metadata()
  if (typeof metadata.width === 'number' && typeof metadata.height === 'number') {
    return applyExifOrientation(metadata.width, metadata.height, metadata.orientation)
  }
  return null
}

/**
 * Create a shared image dimensions resolver with bounded concurrency,
 * in-flight deduplication, EXIF-aware local `sharp` probing, streaming remote
 * header probing, and an atomic JSON disk cache.
 *
 * @param {object} [options]
 * @param {string} [options.projectRoot]
 * @param {string} [options.publicDir]
 * @param {string} [options.themePublicDir]
 * @param {string} [options.base]
 * @param {string | false} [options.cachePath]
 * @param {boolean} [options.remote]
 * @param {number} [options.timeoutMs]
 * @param {number} [options.concurrency]
 * @param {number} [options.maxBytes]
 * @param {number} [options.cacheTtlMs]
 * @param {number} [options.maxRedirects]
 * @param {typeof globalThis.fetch} [options.fetch]
 * @param {typeof dnsLookup} [options.lookup]
 * @param {() => number} [options.now]
 * @param {(message: string) => void} [options.warn]
 */
export function createImageDimensionsResolver({
  projectRoot = process.cwd(),
  publicDir,
  themePublicDir,
  base = '',
  cachePath = resolve(projectRoot, DEFAULT_IMAGE_DIMENSIONS_CACHE),
  remote = false,
  timeoutMs = DEFAULT_REMOTE_TIMEOUT_MS,
  concurrency = DEFAULT_REMOTE_CONCURRENCY,
  maxBytes = DEFAULT_MAX_REMOTE_BYTES,
  cacheTtlMs = DEFAULT_REMOTE_CACHE_TTL_MS,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
  fetch: fetchImpl = globalThis.fetch,
  lookup: lookupImpl = dnsLookup,
  now = Date.now,
  warn = console.warn,
} = {}) {
  const resolvedProjectRoot = resolve(projectRoot)
  const resolvedPublicDir = publicDir ? resolve(publicDir) : resolve(resolvedProjectRoot, 'public')
  const resolvedThemePublicDir = themePublicDir ? resolve(themePublicDir) : undefined
  const normalizedBase = base && base !== '/' ? base.replace(/\/$/, '') : ''
  const limitRemote = createConcurrencyLimiter(concurrency)
  const realRootCache = new Map()

  const inFlight = new Map()
  const warnedKeys = new Set()
  const stats = {
    hits: 0,
    misses: 0,
    localResolved: 0,
    remoteResolved: 0,
    failed: 0,
  }

  let cacheData = null
  let cacheLoadPromise = null
  let dirty = false
  let flushPromise = null

  function warnOnce(key, message) {
    if (warnedKeys.has(key)) {
      return
    }
    warnedKeys.add(key)
    warn(`[retypeset-odyssey] ${message}`)
  }

  async function ensureCacheLoaded() {
    if (cacheData !== null) {
      return cacheData
    }
    if (!cacheLoadPromise) {
      cacheLoadPromise = (async () => {
        if (!cachePath) {
          cacheData = Object.create(null)
          return cacheData
        }
        try {
          const raw = await readFile(cachePath, 'utf8')
          const parsed = JSON.parse(raw)
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            cacheData = Object.assign(Object.create(null), parsed)
          }
          else {
            cacheData = Object.create(null)
          }
        }
        catch {
          cacheData = Object.create(null)
        }
        return cacheData
      })()
    }
    return cacheLoadPromise
  }

  async function flush() {
    if (!cachePath || !dirty || !cacheData) {
      return false
    }
    if (flushPromise) {
      await flushPromise
      if (!dirty) {
        return true
      }
    }

    const writeOnce = async () => {
      while (dirty) {
        dirty = false
        const snapshot = {}
        for (const key of Object.keys(cacheData).sort()) {
          snapshot[key] = cacheData[key]
        }
        const dir = dirname(cachePath)
        const tempPath = join(dir, `.image-dimensions.${process.pid}.${randomUUID()}.tmp`)
        try {
          await mkdir(dir, { recursive: true })
          await writeFile(tempPath, `${JSON.stringify(snapshot, null, 2)}\n`, 'utf8')
          await rename(tempPath, cachePath)
        }
        catch (err) {
          await unlink(tempPath).catch(() => undefined)
          warnOnce('cache-write', `Failed to persist image dimensions cache at ${cachePath}: ${err instanceof Error ? err.message : String(err)}`)
          return false
        }
      }
      return true
    }

    flushPromise = writeOnce()
    try {
      return await flushPromise
    }
    finally {
      flushPromise = null
    }
  }

  async function resolveRealRoot(root) {
    if (realRootCache.has(root)) {
      return realRootCache.get(root)
    }
    try {
      const canonical = await realpath(root)
      realRootCache.set(root, canonical)
      return canonical
    }
    catch {
      return null
    }
  }

  async function findLocalFile(localPath, filePath) {
    const candidates = []
    if (localPath.startsWith('/')) {
      const relFromPublic = localPath.slice(1)
      candidates.push({ candidate: resolve(resolvedPublicDir, relFromPublic), root: resolvedPublicDir })
      if (normalizedBase && localPath.startsWith(`${normalizedBase}/`)) {
        candidates.push({
          candidate: resolve(resolvedPublicDir, localPath.slice(normalizedBase.length + 1)),
          root: resolvedPublicDir,
        })
      }
      if (resolvedThemePublicDir) {
        candidates.push({ candidate: resolve(resolvedThemePublicDir, relFromPublic), root: resolvedThemePublicDir })
      }
    }
    else if (filePath) {
      candidates.push({ candidate: resolve(dirname(filePath), localPath), root: resolvedProjectRoot })
    }
    else {
      candidates.push({ candidate: resolve(resolvedProjectRoot, localPath), root: resolvedProjectRoot })
    }

    let escapedRoot = false
    for (const { candidate, root } of candidates) {
      if (!isWithin(root, candidate)) {
        escapedRoot = true
        continue
      }
      try {
        const realCandidate = await realpath(candidate)
        const realRoot = await resolveRealRoot(root)
        if (!realRoot || !isWithin(realRoot, realCandidate)) {
          escapedRoot = true
          continue
        }
        const fileStat = await stat(realCandidate)
        if (fileStat.isFile()) {
          return { resolvedPath: candidate, realPath: realCandidate, fileStat }
        }
      }
      catch {
        // Try next candidate
      }
    }
    if (escapedRoot) {
      warnOnce(`local:${localPath}`, `Blocked local image path outside allowed root: "${localPath}"`)
    }
    return null
  }

  async function resolveLocal(localPath, filePath) {
    const found = await findLocalFile(localPath, filePath)
    if (!found) {
      stats.failed += 1
      warnOnce(`local:${localPath}`, `Skipping missing local image "${localPath}"`)
      return null
    }

    const { resolvedPath, realPath, fileStat } = found
    const relKey = relative(resolvedProjectRoot, resolvedPath).replace(/\\/g, '/')
    const cacheKey = `local:${relKey}`
    const cache = await ensureCacheLoaded()
    const cached = cache[cacheKey]
    if (
      isValidDimensions(cached)
      && cached.mtimeMs === fileStat.mtimeMs
      && cached.size === fileStat.size
    ) {
      stats.hits += 1
      return { width: cached.width, height: cached.height }
    }

    stats.misses += 1
    try {
      const dims = await resolveWithSharp(realPath)
      if (!isValidDimensions(dims)) {
        stats.failed += 1
        warnOnce(cacheKey, `Could not determine dimensions for local image "${localPath}"`)
        return null
      }
      cache[cacheKey] = {
        width: dims.width,
        height: dims.height,
        mtimeMs: fileStat.mtimeMs,
        size: fileStat.size,
      }
      dirty = true
      stats.localResolved += 1
      return dims
    }
    catch (err) {
      stats.failed += 1
      warnOnce(cacheKey, `Failed to read local image "${localPath}": ${err instanceof Error ? err.message : String(err)}`)
      return null
    }
  }

  async function readResponseDimensions(response, isSmallRangeResponse = false) {
    const contentType = (response.headers?.get?.('content-type') || '').toLowerCase()
    if (contentType.startsWith('text/html') || contentType.startsWith('application/json')) {
      await response.body?.cancel?.().catch(() => undefined)
      return { dims: null, nonImageContentType: contentType }
    }

    if (isSmallRangeResponse || !response.body || typeof response.body.getReader !== 'function') {
      const arrayBuf = await response.arrayBuffer()
      const buf = Buffer.from(arrayBuf)
      if (buf.length === 0) {
        return { dims: null, empty: true }
      }
      const dims = parseImageDimensionsFromBuffer(buf) ?? await resolveWithSharp(buf).catch(() => null)
      return { dims: isValidDimensions(dims) ? dims : null }
    }

    const reader = response.body.getReader()
    const chunks = []
    let totalBytes = 0

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) {
          break
        }
        if (value && value.byteLength > 0) {
          const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
          chunks.push(chunk)
          totalBytes += chunk.length

          const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes)
          const fastDims = parseImageDimensionsFromBuffer(combined)
          if (isValidDimensions(fastDims)) {
            await reader.cancel().catch(() => undefined)
            return { dims: fastDims }
          }

          if (totalBytes >= maxBytes) {
            await reader.cancel().catch(() => undefined)
            break
          }
        }
      }
    }
    catch (streamErr) {
      await reader.cancel().catch(() => undefined)
      if (totalBytes === 0) {
        throw streamErr
      }
    }

    if (totalBytes === 0) {
      return { dims: null, empty: true }
    }

    const buffer = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, totalBytes)
    const dims = parseImageDimensionsFromBuffer(buffer) ?? await resolveWithSharp(buffer).catch(() => null)
    return { dims: isValidDimensions(dims) ? dims : null }
  }

  async function probeRemoteOnce(url, useRange) {
    const controller = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      controller.abort()
    }, timeoutMs)

    try {
      const headers = {
        'Accept': 'image/*,*/*;q=0.8',
        'User-Agent': 'retypeset-odyssey-image-dimensions/1.0',
      }
      if (useRange) {
        headers.Range = 'bytes=0-32767'
      }

      let currentUrl = url
      let response = null

      for (let redirects = 0; ; redirects += 1) {
        const safety = await validateRemoteImageUrl(currentUrl, lookupImpl)
        if (!safety.ok) {
          return { blocked: safety.reason }
        }

        response = await fetchImpl(safety.url, {
          signal: controller.signal,
          redirect: 'manual',
          headers,
        })

        if (REDIRECT_STATUS_CODES.has(response.status)) {
          await response.body?.cancel?.().catch(() => undefined)
          const location = response.headers?.get?.('location')
          if (!location) {
            return { httpStatus: response.status }
          }
          if (redirects >= maxRedirects) {
            return { blocked: `exceeded maximum of ${maxRedirects} redirects` }
          }
          try {
            currentUrl = new URL(location, safety.url).href
          }
          catch {
            return { blocked: `invalid redirect location "${location}"` }
          }
          continue
        }
        break
      }

      if (useRange && response.status === 416) {
        await response.body?.cancel?.().catch(() => undefined)
        return { retryWithoutRange: true }
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => undefined)
        return { httpStatus: response.status }
      }

      const isSmallRangeResponse = useRange && response.status === 206
      const parsed = await readResponseDimensions(response, isSmallRangeResponse)
      if (parsed.dims) {
        return { dims: parsed.dims }
      }
      if (isSmallRangeResponse && !parsed.nonImageContentType) {
        return { retryWithoutRange: true }
      }
      return parsed
    }
    catch (err) {
      return {
        error: err,
        timedOut,
        transient: !timedOut,
      }
    }
    finally {
      clearTimeout(timer)
    }
  }

  async function fetchRemoteDimensions(url) {
    if (typeof fetchImpl !== 'function') {
      stats.failed += 1
      warnOnce(url, `Cannot probe remote image "${url}": fetch is unavailable`)
      return null
    }

    let result = await probeRemoteOnce(url, true)
    if (result.dims) {
      return result.dims
    }

    if (result.retryWithoutRange) {
      result = await probeRemoteOnce(url, false)
      if (result.dims) {
        return result.dims
      }
    }

    // Retry up to twice on transient network/socket errors (never on timeouts or HTTP 4xx/5xx)
    for (const backoffMs of [150, 400]) {
      if (!result.transient) {
        break
      }
      await new Promise(resolveDelay => setTimeout(resolveDelay, backoffMs))
      result = await probeRemoteOnce(url, true)
      if (result.dims) {
        return result.dims
      }
      if (result.retryWithoutRange) {
        result = await probeRemoteOnce(url, false)
        if (result.dims) {
          return result.dims
        }
      }
    }

    stats.failed += 1
    if (result.blocked) {
      warnOnce(url, `Blocked remote image probe for "${url}" (${result.blocked}); leaving dimensions unset`)
    }
    else if (result.httpStatus) {
      warnOnce(url, `Remote image "${url}" returned HTTP ${result.httpStatus}; leaving dimensions unset`)
    }
    else if (result.nonImageContentType) {
      warnOnce(url, `Remote image "${url}" returned non-image content-type "${result.nonImageContentType}"; leaving dimensions unset`)
    }
    else if (result.error) {
      const reason = result.timedOut
        ? `timed out after ${timeoutMs}ms`
        : (result.error instanceof Error ? result.error.message : String(result.error))
      warnOnce(url, `Failed to probe remote image "${url}" (${reason}); leaving dimensions unset`)
    }
    else if (result.empty) {
      warnOnce(url, `Remote image "${url}" returned an empty body; leaving dimensions unset`)
    }
    else {
      warnOnce(url, `Could not parse dimensions for remote image "${url}"; leaving dimensions unset`)
    }
    return null
  }

  function isRemoteCacheEntryFresh(entry) {
    if (!isValidDimensions(entry)) {
      return false
    }
    if (typeof entry.cachedAt !== 'number' || !Number.isFinite(entry.cachedAt)) {
      return false
    }
    const ageMs = now() - entry.cachedAt
    return ageMs >= 0 && ageMs <= cacheTtlMs
  }

  async function resolveRemote(url) {
    const cache = await ensureCacheLoaded()
    const cached = cache[url]
    if (isRemoteCacheEntryFresh(cached)) {
      stats.hits += 1
      return { width: cached.width, height: cached.height }
    }

    if (!remote) {
      stats.misses += 1
      return null
    }

    stats.misses += 1
    const dims = await limitRemote(() => fetchRemoteDimensions(url))
    if (isValidDimensions(dims)) {
      cache[url] = { width: dims.width, height: dims.height, cachedAt: now() }
      dirty = true
      stats.remoteResolved += 1
      return dims
    }
    return null
  }

  async function resolveImage(rawSrc, { filePath } = {}) {
    const classified = classifyImageSource(rawSrc)
    if (classified.type === 'skip') {
      return null
    }

    const dedupeKey = classified.type === 'remote'
      ? `remote:${classified.url}`
      : `local:${filePath ?? ''}:${classified.path}`

    const existing = inFlight.get(dedupeKey)
    if (existing) {
      return existing
    }

    const promise = (classified.type === 'remote'
      ? resolveRemote(classified.url)
      : resolveLocal(classified.path, filePath)
    ).catch((err) => {
      stats.failed += 1
      warnOnce(dedupeKey, `Unexpected error resolving image "${rawSrc}": ${err instanceof Error ? err.message : String(err)}`)
      return null
    })

    inFlight.set(dedupeKey, promise)
    return promise
  }

  return {
    resolve: resolveImage,
    flush,
    getStats: () => ({ ...stats }),
  }
}
