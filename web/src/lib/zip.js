// Minimal ZIP (STORE method, no compression) writer and reader — zero
// dependencies, just enough for the logbook's export/import of one markdown
// file per flight. Entry names are UTF-8 (general-purpose bit 11).
//
// Writer layout: local file headers, central directory, end-of-central-
// directory record. Reader: scans back for the EOCD, walks the central
// directory and slices the stored data out. Anything but STORE (compression
// method != 0) is rejected — we never produce it and never accept it silently.

const LFH_SIG = 0x04034b50
const CDH_SIG = 0x02014b50
const EOCD_SIG = 0x06054b50

// Fixed DOS timestamp (2020-01-01 00:00) — deterministic output; zip readers
// only display it.
const DOS_TIME = 0
const DOS_DATE = (40 << 9) | (1 << 5) | 1

// ---- crc32 (IEEE 802.3, as used by zip) -------------------------------------

let CRC_TABLE = null

function crcTable() {
  if (CRC_TABLE) return CRC_TABLE
  CRC_TABLE = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    CRC_TABLE[i] = c >>> 0
  }
  return CRC_TABLE
}

export function crc32(bytes) {
  const table = crcTable()
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

// ---- writer ------------------------------------------------------------------

// entries: [{ name, data: Uint8Array }] → Uint8Array zip (STORE).
export function zipStore(entries) {
  const enc = new TextEncoder()
  const locals = []
  const centrals = []
  let offset = 0

  for (const { name, data } of entries) {
    const nameBytes = enc.encode(name)
    const crc = crc32(data)

    const local = new Uint8Array(30 + nameBytes.length + data.length)
    const dv = new DataView(local.buffer)
    dv.setUint32(0, LFH_SIG, true)
    dv.setUint16(4, 20, true) // version needed
    dv.setUint16(6, 0x0800, true) // flags: UTF-8 names
    dv.setUint16(8, 0, true) // method: STORE
    dv.setUint16(10, DOS_TIME, true)
    dv.setUint16(12, DOS_DATE, true)
    dv.setUint32(14, crc, true)
    dv.setUint32(18, data.length, true) // compressed size
    dv.setUint32(22, data.length, true) // uncompressed size
    dv.setUint16(26, nameBytes.length, true)
    dv.setUint16(28, 0, true) // extra length
    local.set(nameBytes, 30)
    local.set(data, 30 + nameBytes.length)
    locals.push(local)

    const central = new Uint8Array(46 + nameBytes.length)
    const cv = new DataView(central.buffer)
    cv.setUint32(0, CDH_SIG, true)
    cv.setUint16(4, 20, true) // version made by
    cv.setUint16(6, 20, true) // version needed
    cv.setUint16(8, 0x0800, true) // flags: UTF-8 names
    cv.setUint16(10, 0, true) // method: STORE
    cv.setUint16(12, DOS_TIME, true)
    cv.setUint16(14, DOS_DATE, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, data.length, true)
    cv.setUint32(24, data.length, true)
    cv.setUint16(28, nameBytes.length, true)
    cv.setUint16(30, 0, true) // extra length
    cv.setUint16(32, 0, true) // comment length
    cv.setUint16(34, 0, true) // disk number start
    cv.setUint16(36, 0, true) // internal attrs
    cv.setUint32(38, 0, true) // external attrs
    cv.setUint32(42, offset, true) // local header offset
    central.set(nameBytes, 46)
    centrals.push(central)

    offset += local.length
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0)
  const eocd = new Uint8Array(22)
  const ev = new DataView(eocd.buffer)
  ev.setUint32(0, EOCD_SIG, true)
  ev.setUint16(4, 0, true) // disk number
  ev.setUint16(6, 0, true) // disk with central directory
  ev.setUint16(8, entries.length, true) // entries on this disk
  ev.setUint16(10, entries.length, true) // total entries
  ev.setUint32(12, centralSize, true)
  ev.setUint32(16, offset, true) // central directory offset
  ev.setUint16(20, 0, true) // comment length

  const out = new Uint8Array(offset + centralSize + 22)
  let pos = 0
  for (const l of locals) {
    out.set(l, pos)
    pos += l.length
  }
  for (const c of centrals) {
    out.set(c, pos)
    pos += c.length
  }
  out.set(eocd, pos)
  return out
}

// ---- reader ------------------------------------------------------------------

// Uint8Array zip → [{ name, data: Uint8Array }]. Throws on anything that is
// not a STORE zip we can understand.
export function unzipStore(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

  // End of central directory: scan backwards (comment may trail the record).
  let eocd = -1
  const lowest = Math.max(0, bytes.length - 22 - 0xffff)
  for (let i = bytes.length - 22; i >= lowest; i--) {
    if (dv.getUint32(i, true) === EOCD_SIG) {
      eocd = i
      break
    }
  }
  if (eocd < 0) throw new Error('not a zip file (no end-of-central-directory)')

  const count = dv.getUint16(eocd + 10, true)
  const entries = []
  let p = dv.getUint32(eocd + 16, true) // central directory offset
  for (let n = 0; n < count; n++) {
    if (dv.getUint32(p, true) !== CDH_SIG) {
      throw new Error('corrupt zip (bad central directory entry)')
    }
    const method = dv.getUint16(p + 10, true)
    if (method !== 0) throw new Error('compressed zips are not supported (need STORE)')
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const compSize = dv.getUint32(p + 20, true)
    const localOffset = dv.getUint32(p + 42, true)
    const name = new TextDecoder().decode(bytes.slice(p + 46, p + 46 + nameLen))

    // The local header carries its own name/extra lengths, which may differ
    // from the central directory's — trust it when locating the data.
    const lhNameLen = dv.getUint16(localOffset + 26, true)
    const lhExtraLen = dv.getUint16(localOffset + 28, true)
    const dataStart = localOffset + 30 + lhNameLen + lhExtraLen
    entries.push({ name, data: bytes.slice(dataStart, dataStart + compSize) })

    p += 46 + nameLen + extraLen + commentLen
  }
  return entries
}