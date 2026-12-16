// Tests for the pure helpers in github.js (API calls need a live PAT and are
// exercised end-to-end separately). Run with: node --test web/src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { b64ToUtf8, utf8ToB64, availablePath } from './github.js'

test('base64 round-trips UTF-8 (arrows, accents, emoji)', () => {
  for (const s of ['hello', 'LIRF → LIRF', 'Grüße, München', '30min hold @PBS1, 01 GRASS', '🛩 note']) {
    assert.equal(b64ToUtf8(utf8ToB64(s)), s)
  }
})

test('b64ToUtf8 tolerates the newlines GitHub embeds in content', () => {
  const encoded = utf8ToB64('LIRF → LIRF')
  assert.equal(b64ToUtf8(encoded.slice(0, 4) + '\n' + encoded.slice(4)), 'LIRF → LIRF')
})

test('availablePath keeps the base path when free', () => {
  assert.equal(availablePath('2025/a.md', new Set(['2025/other.md'])), '2025/a.md')
})

test('availablePath appends -2, -3 when the base is taken', () => {
  const existing = new Set(['2025/a.md', '2025/a-2.md'])
  assert.equal(availablePath('2025/a.md', existing), '2025/a-3.md')
})

test('availablePath does not collide with an existing -N suffix', () => {
  // a.md and a-3.md exist but a-2.md does not -> pick a-2
  const existing = new Set(['2025/a.md', '2025/a-3.md'])
  assert.equal(availablePath('2025/a.md', existing), '2025/a-2.md')
})