// Tests for the minimal STORE zip writer/reader. Run with: node --test src/lib/
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { crc32, zipStore, unzipStore } from './zip.js'

const enc = new TextEncoder()

test('crc32 matches the known check values', () => {
  assert.equal(crc32(new Uint8Array(0)), 0)
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926)
  assert.equal(crc32(enc.encode('The quick brown fox jumps over the lazy dog')), 0x414fa339)
})

test('zipStore/unzipStore round-trips names and binary data', () => {
  const entries = [
    { name: '2025/2025-03-14-c172-g-abcd-eglf-egkk.md', data: enc.encode('---\ndate: "2025-03-14"\n---\n') },
    { name: '2025/remarks-ümlaut-🛩.md', data: enc.encode('Grüße, München → LIRF') },
    { name: '2024/empty.md', data: new Uint8Array(0) },
    { name: '2024/binary.bin', data: Uint8Array.from({ length: 256 }, (_, i) => i) },
  ]
  const zip = zipStore(entries)
  const out = unzipStore(zip)
  assert.equal(out.length, entries.length)
  for (let i = 0; i < entries.length; i++) {
    assert.equal(out[i].name, entries[i].name)
    assert.deepEqual(Array.from(out[i].data), Array.from(entries[i].data))
  }
})

test('unzipStore rejects non-zip input', () => {
  assert.throws(() => unzipStore(enc.encode('definitely not a zip')), /not a zip file/)
  assert.throws(() => unzipStore(new Uint8Array(64)), /not a zip file/)
})

test('unzipStore rejects compressed (non-STORE) entries', () => {
  const zip = zipStore([{ name: 'a.md', data: enc.encode('hi') }])
  // Patch the central directory's method field (offset 10 within the CDH) to
  // 8 (deflate): locate the CDH via the EOCD's central-directory offset.
  const dv = new DataView(zip.buffer)
  const eocd = zip.length - 22
  const cdOffset = dv.getUint32(eocd + 16, true)
  dv.setUint16(cdOffset + 10, 8, true)
  assert.throws(() => unzipStore(zip), /STORE/)
})