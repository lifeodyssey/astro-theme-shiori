import assert from 'node:assert/strict'
import { test } from 'node:test'
import { putBounded, readCurrentHistoryEntry, READING_ENTRY_LIMIT, readLedger } from '../src/utils/reading-position.ts'

const url = 'https://example.test/en/posts/one'
const source = { path: '/en/timeline', lang: 'en', target: '/en/posts/one', href: '/en/posts/one', offset: 100, kind: 'timeline', year: '' }
const record = { url, lang: 'en', position: null, visit: { source, sourceNavKey: 'list' } }
const entries = [{ key: 'nav:article', url }]

test('Astro identity is read-only, finite and scoped to this document rather than guessed history distance', () => {
  const state = Object.freeze({ index: 2, sequence: 'router', scrollX: 0, scrollY: 0 })
  assert.deepEqual(readCurrentHistoryEntry(state, url), { key: 'astro:2', url })
  assert.deepEqual(readCurrentHistoryEntry({ index: 0 }, url), { key: 'astro:0', url })
  for (const value of [null, undefined, {}, { index: Number.NaN }, { index: Infinity }, { index: -1 }, { index: 1.2 }, { index: '2' }, { index: Number.MAX_SAFE_INTEGER + 1 }])
    assert.equal(readCurrentHistoryEntry(value, url), null)
})

test('ledger bounds evict oldest entries and retain refreshed entries', () => {
  const map = new Map<string, number>()
  for (let i = 0; i < READING_ENTRY_LIMIT; i++)
    putBounded(map, String(i), i)
  putBounded(map, '0', 1000)
  putBounded(map, 'new', 1)
  assert.equal(map.size, READING_ENTRY_LIMIT)
  assert.equal(map.get('0'), 1000)
  assert.equal(map.has('1'), false)
  assert.equal(map.get('new'), 1)
})

test('persistent ledger admits only reachable native keys with their exact URL', () => {
  assert.deepEqual(readLedger(JSON.stringify([['nav:article', record]]), entries).get('nav:article'), record)
  assert.equal(readLedger(JSON.stringify([['nav:article', { ...record, url: `${url}#other` }]]), entries).size, 0)
  assert.equal(readLedger(JSON.stringify([['astro:2', record]]), entries).size, 0)
  assert.equal(readLedger(JSON.stringify([['nav:other', record]]), entries).size, 0)
  assert.equal(readLedger(JSON.stringify([['nav:article', record]]), []).size, 0)
})

test('unavailable, corrupt and structurally invalid storage degrades to an empty ledger', () => {
  for (const value of [null, '{bad', '{}', 'null', '12'])
    assert.equal(readLedger(value, entries).size, 0)
  for (const row of [null, {}, ['nav:article', null], [9, record], ['nav:article', { ...record, lang: null }], ['nav:article', { ...record, url: null }], ['nav:article', { ...record, position: {} }], ['nav:article', { ...record, visit: {} }]])
    assert.equal(readLedger(JSON.stringify([row]), entries).size, 0)
  const position = { ...record, position: source, visit: null }
  assert.deepEqual(readLedger(JSON.stringify([['nav:article', position]]), entries).get('nav:article'), position)
})

test('persistent input is bounded even if storage contains too many reachable records', () => {
  const entries = Array.from({ length: READING_ENTRY_LIMIT + 5 }, (_, i) => ({ key: `nav:${i}`, url }))
  const serialized = JSON.stringify(entries.map(entry => [entry.key, record]))
  const result = readLedger(serialized, entries)
  assert.equal(result.size, READING_ENTRY_LIMIT)
  assert.equal(result.has('nav:0'), false)
  assert.equal(result.has('nav:84'), true)
})
