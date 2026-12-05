import { describe, expect, it } from 'vitest'
import { inspectZip } from '@main/utils/zip-inspect'

/**
 * ZIP 目录预检是「防 zip 炸弹」的唯一拦截点：解析前不解压、只读中央目录，
 * 因此这里的构造必须覆盖「能正确读」和「读不出来时不误判」两类情况。
 */

/** 构造一个最小的中央目录条目（46 字节头 + 文件名）。 */
function centralEntry(name: string, uncompressed: number): Uint8Array {
  const nameBytes = new TextEncoder().encode(name)
  const buf = new Uint8Array(46 + nameBytes.length)
  const view = new DataView(buf.buffer)
  view.setUint32(0, 0x02014b50, true)
  view.setUint32(20, uncompressed, true) // 压缩后大小（本实现不读）
  view.setUint32(24, uncompressed, true) // 解压后大小
  view.setUint16(28, nameBytes.length, true)
  view.setUint16(30, 0, true)
  view.setUint16(32, 0, true)
  buf.set(nameBytes, 46)
  return buf
}

/** 组装：中央目录 + EOCD。 */
function buildZip(entries: { name: string; size: number }[], comment = ''): Uint8Array {
  const parts = entries.map((e) => centralEntry(e.name, e.size))
  const cdSize = parts.reduce((n, p) => n + p.byteLength, 0)
  const commentBytes = new TextEncoder().encode(comment)
  const eocd = new Uint8Array(22 + commentBytes.length)
  const view = new DataView(eocd.buffer)
  view.setUint32(0, 0x06054b50, true)
  view.setUint16(8, entries.length, true)
  view.setUint16(10, entries.length, true)
  view.setUint32(12, cdSize, true)
  view.setUint32(16, cdSize, true) // 中央目录紧跟头部之后，偏移 = 0 也可以，这里保持简单
  view.setUint16(20, commentBytes.length, true)
  eocd.set(commentBytes, 22)
  // 修正中央目录偏移：本构造没有 local header，直接让 cdOffset = 0
  view.setUint32(16, 0, true)

  const total = new Uint8Array(cdSize + eocd.byteLength)
  let at = 0
  for (const p of parts) {
    total.set(p, at)
    at += p.byteLength
  }
  total.set(eocd, at)
  return total
}

describe('inspectZip', () => {
  it('非 zip 字节：不识别，返回全零', () => {
    const junk = new Uint8Array(1024).fill(0x41)
    expect(inspectZip(junk)).toEqual({
      isZip: false,
      entries: 0,
      uncompressedBytes: 0,
      zip64: false
    })
  })

  it('空档案（只有 EOCD）：识别为 zip 且 0 条目', () => {
    expect(inspectZip(buildZip([]))).toEqual({
      isZip: true,
      entries: 0,
      uncompressedBytes: 0,
      zip64: false
    })
  })

  it('多条目：数量与解压后总量都正确累加', () => {
    const zip = buildZip([
      { name: 'word/document.xml', size: 120_000 },
      { name: 'word/media/image1.png', size: 2_000_000 },
      { name: 'docProps/app.xml', size: 300 }
    ])
    const r = inspectZip(zip)
    expect(r.isZip).toBe(true)
    expect(r.entries).toBe(3)
    expect(r.uncompressedBytes).toBe(2_120_300)
    expect(r.zip64).toBe(false)
  })

  it('EOCD 前有注释：仍能从尾部找到目录', () => {
    const zip = buildZip([{ name: 'a.txt', size: 10 }], 'created by some archive tool')
    const r = inspectZip(zip)
    expect(r.isZip).toBe(true)
    expect(r.entries).toBe(1)
    expect(r.uncompressedBytes).toBe(10)
  })

  it('炸弹声明：超大解压量如实暴露（由调用方拒绝）', () => {
    // 10 个条目，每个声明解压后 1GB —— 典型的高压缩比炸弹
    const entries = Array.from({ length: 10 }, (_, i) => ({
      name: `p${i}.bin`,
      size: 1024 * 1024 * 1024
    }))
    const r = inspectZip(buildZip(entries))
    expect(r.entries).toBe(10)
    expect(r.uncompressedBytes).toBeGreaterThan(512 * 1024 * 1024)
  })

  it('中央目录被截断：只统计能读到的条目，不越界', () => {
    const full = buildZip([
      { name: 'a.txt', size: 100 },
      { name: 'b.txt', size: 200 }
    ])
    // 砍掉最后一个条目的尾部（保留 EOCD 之外的中央目录开头）
    const truncated = full.slice(0, full.byteLength - 30)
    const r = inspectZip(truncated)
    // 要么识别失败，要么条目数少于声明值——都不能把越界字节算成条目
    if (r.isZip) expect(r.entries).toBeLessThanOrEqual(2)
    expect(r.uncompressedBytes).toBeLessThanOrEqual(300)
  })

  it('ZIP64 哨兵：标记 zip64 且不把 0xFFFFFFFF 当真实体积', () => {
    const zip = buildZip([{ name: 'big.bin', size: 0xffffffff }])
    const r = inspectZip(zip)
    expect(r.isZip).toBe(true)
    expect(r.zip64).toBe(true)
    // 哨兵值不应被累加（否则会误报 4GB）
    expect(r.uncompressedBytes).toBe(0)
  })
})
