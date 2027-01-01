export interface ReadingSource {
  path: string
  lang: string
  target: string
  href: string
  offset: number
  kind: 'home' | 'timeline'
  year: string
}

export interface ReadingEntry {
  key: string
  url: string
}

export interface ReadingVisit {
  source: ReadingSource
  sourceNavKey: string | null
}

export interface ReadingRecord {
  url: string
  lang: string
  position: ReadingSource | null
  visit: ReadingVisit | null
}

export const READING_ENTRY_LIMIT = 80

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function localPath(value: unknown): value is string {
  return typeof value === 'string' && /^\/(?!\/)/.test(value) && !value.includes('\\')
}

export function readCurrentHistoryEntry(value: unknown, url: string): ReadingEntry | null {
  if (!object(value) || !Number.isSafeInteger(value.index) || Number(value.index) < 0)
    return null
  return { key: `astro:${value.index}`, url }
}

export function getRestoredScroll(scrollY: number, linkTop: number, offset: number): number {
  return Math.max(0, scrollY + linkTop - offset)
}

export function readSource(value: unknown): ReadingSource | null {
  if (!object(value) || !localPath(value.path) || !localPath(value.target) || !localPath(value.href))
    return null
  if (typeof value.lang !== 'string' || typeof value.year !== 'string')
    return null
  if (typeof value.offset !== 'number' || !Number.isFinite(value.offset))
    return null
  if (value.kind !== 'home' && value.kind !== 'timeline')
    return null
  return { path: value.path, lang: value.lang, target: value.target, href: value.href, offset: value.offset, kind: value.kind, year: value.year }
}

export function readVisit(value: unknown): ReadingVisit | null {
  if (!object(value))
    return null
  const source = readSource(value.source)
  if (!source || (value.sourceNavKey !== null && typeof value.sourceNavKey !== 'string'))
    return null
  return { source, sourceNavKey: value.sourceNavKey }
}

export function visitMatches(visit: ReadingVisit | null, url: string, lang: string): boolean {
  return visit !== null && visit.source.target === new URL(url).pathname && visit.source.lang === lang
}

export function putBounded<T>(map: Map<string, T>, key: string, value: T): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > READING_ENTRY_LIMIT)
    map.delete(map.keys().next().value!)
}

export function returnNavigationKey(visit: ReadingVisit, entries: ReadingEntry[], origin: string): string | null {
  const entry = entries.find(item => item.key === `nav:${visit.sourceNavKey}`)
  if (!entry || new URL(entry.url).origin !== origin)
    return null
  const url = new URL(entry.url)
  if (url.pathname + url.search + url.hash !== visit.source.path)
    return null
  return visit.sourceNavKey
}

function readRecord(value: unknown): ReadingRecord | null {
  if (!object(value) || typeof value.url !== 'string' || typeof value.lang !== 'string')
    return null
  const position = value.position === null ? null : readSource(value.position)
  const visit = value.visit === null ? null : readVisit(value.visit)
  if ((value.position !== null && !position) || (value.visit !== null && !visit))
    return null
  return { url: value.url, lang: value.lang, position, visit }
}

// Only browser-issued, still-reachable Navigation keys cross document lifetimes.
// Astro indices are intentionally confined to the current module instance.
export function readLedger(serialized: string | null, entries: ReadingEntry[]): Map<string, ReadingRecord> {
  const result = new Map<string, ReadingRecord>()
  try {
    const values: unknown = JSON.parse(serialized ?? '[]')
    if (!Array.isArray(values))
      return result
    for (const row of values.slice(-READING_ENTRY_LIMIT)) {
      if (!Array.isArray(row) || typeof row[0] !== 'string')
        continue
      const entry = entries.find(item => item.key === row[0])
      const record = readRecord(row[1])
      if (entry && record && entry.url === record.url)
        result.set(entry.key, record)
    }
  }
  catch {
    // Unavailable or damaged storage is an ordinary-link fallback.
  }
  return result
}
