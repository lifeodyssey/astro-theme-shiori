import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getRestoredScroll, readSource, readVisit, returnNavigationKey, visitMatches } from '../src/utils/reading-position.ts'

const source = { path: '/en/timeline#year-2024', lang: 'en', target: '/en/posts/one', href: '/en/posts/one', offset: 134.75, kind: 'timeline' as const, year: 'year-2024' }
const visit = { source, sourceNavKey: 'list-key' }
const origin = 'https://example.test'
const entries = [{ key: 'nav:list-key', url: origin + source.path }]

test('responsive anchor restoration preserves offset and clamps at page top', () => {
  assert.equal(getRestoredScroll(800, 240, 72), 968)
  assert.equal(getRestoredScroll(0, 20, 72), 0)
})

test('footer traversal uses only a still-reachable exact native key and complete source URL', () => {
  assert.equal(returnNavigationKey(visit, entries, origin), 'list-key')
  assert.equal(returnNavigationKey({ ...visit, sourceNavKey: null }, entries, origin), null)
  assert.equal(returnNavigationKey(visit, [], origin), null)
  assert.equal(returnNavigationKey(visit, [{ ...entries[0], url: `https://other.test${source.path}` }], origin), null)
  for (const path of ['/en/timeline', '/ja/timeline#year-2024', '/en/timeline#year-2023'])
    assert.equal(returnNavigationKey(visit, [{ ...entries[0], url: origin + path }], origin), null)
})

test('a record cannot supply a different article or language', () => {
  assert.equal(visitMatches(visit, `${origin + source.target}#chapter`, 'en'), true)
  assert.equal(visitMatches(visit, `${origin}/en/posts/two`, 'en'), false)
  assert.equal(visitMatches(visit, origin + source.target, 'ja'), false)
  assert.equal(visitMatches(null, origin + source.target, 'en'), false)
})

test('storage boundary rejects invalid source values without changing valid offsets', () => {
  assert.deepEqual(readSource(source), source)
  for (const value of [null, 1, {}, { ...source, path: '//outside.test' }, { ...source, target: '//outside.test' }, { ...source, href: '/\\outside' }, { ...source, lang: null }, { ...source, year: 9 }, { ...source, offset: '80' }, { ...source, offset: Number.NaN }, { ...source, offset: Infinity }, { ...source, kind: 'unknown' }])
    assert.equal(readSource(value), null)
  assert.deepEqual(readVisit(visit), visit)
  assert.deepEqual(readVisit({ source, sourceNavKey: null }), { source, sourceNavKey: null })
  assert.equal(readVisit(null), null)
  assert.equal(readVisit({ source: {}, sourceNavKey: 'key' }), null)
  assert.equal(readVisit({ source, sourceNavKey: 1 }), null)
})
