/**
 * ZIP 目录预检（不解压）。
 *
 * 为什么需要：docx / xlsx / pptx 都是 zip。mdize 解析时要先解压，一个 20MB 的
 * zip 炸弹能膨胀到几十 GB，解析器在**主进程**里同步跑，内存直接被打满、应用无响应。
 * 文件大小上限（40MB）挡不住它——炸弹的压缩比可以到 1000:1。
 *
 * 做法：读 EOCD（中央目录结束记录）→ 遍历中央目录条目 → 累加「解压后大小」与条目数。
 * 只读字节、不解压，代价是几十 KB 的扫描。
 *
 * 局限（有意为之）：ZIP64 用 0xFFFFFFFF 表示「见额外字段」，本实现不去解析 ZIP64 扩展，
 * 遇到就返回 unknown 让调用方放行——Office 文档几乎不会用 ZIP64，而误拒正常文档
 * 比漏掉一个极端炸弹更糟（真正的大小上限仍在文件入口处）。
 */

export interface ZipInspection {
  /** 是否识别为 ZIP（含 EOCD 记录）。 */
  isZip: boolean
  /** 中央目录声明的条目数。 */
  entries: number
  /** 所有条目解压后的总字节数（ZIP64 条目不计入，见上）。 */
  uncompressedBytes: number
  /** 是否含 ZIP64 标记（尺寸字段不可信）。 */
  zip64: boolean
}

const SIG_EOCD = 0x06054b50
const SIG_CENTRAL = 0x02014b50
/** EOCD 最小长度（无注释）。 */
const EOCD_MIN = 22
/** EOCD 注释最长 65535 字节，因此 EOCD 起点必在末尾 22+65535 内。 */
const EOCD_SEARCH = EOCD_MIN + 0xffff
/** 32 位字段的 ZIP64 哨兵值。 */
const ZIP64_SENTINEL = 0xffffffff

/** 读取小端 u16 / u32（range 已由调用方保证）。 */
function u16(buf: Uint8Array, at: number): number {
  return buf[at] | (buf[at + 1] << 8)
}

function u32(buf: Uint8Array, at: number): number {
  return (buf[at] | (buf[at + 1] << 8) | (buf[at + 2] << 16) | (buf[at + 3] << 24)) >>> 0
}

/**
 * 扫描 zip 中央目录。非 zip 或结构损坏时返回 `{ isZip: false }`，
 * 由调用方决定是否继续解析（mdize 自己会报错）。
 */
export function inspectZip(buffer: Uint8Array): ZipInspection {
  const none: ZipInspection = { isZip: false, entries: 0, uncompressedBytes: 0, zip64: false }
  if (buffer.byteLength < EOCD_MIN) return none

  // 从尾部向前找 EOCD（文件尾可能带注释，所以不能只看最后 22 字节）
  const from = Math.max(0, buffer.byteLength - EOCD_SEARCH)
  let eocd = -1
  for (let i = buffer.byteLength - EOCD_MIN; i >= from; i--) {
    if (u32(buffer, i) === SIG_EOCD) {
      eocd = i
      break
    }
  }
  if (eocd < 0) return none

  const declaredEntries = u16(buffer, eocd + 10)
  const cdSize = u32(buffer, eocd + 12)
  const cdOffset = u32(buffer, eocd + 16)

  // 空档案（刚创建的 docx 模板也可能是 0 条目）
  if (declaredEntries === 0) return { isZip: true, entries: 0, uncompressedBytes: 0, zip64: false }

  let zip64 = declaredEntries === 0xffff || cdSize === ZIP64_SENTINEL || cdOffset === ZIP64_SENTINEL

  let at = cdOffset
  let entries = 0
  let uncompressedBytes = 0
  // 以 cdSize 为硬边界：中央目录被截断时不能越界读进文件内容区
  const cdEnd = Math.min(buffer.byteLength, cdOffset + cdSize)

  while (at + 46 <= cdEnd && entries < declaredEntries) {
    if (u32(buffer, at) !== SIG_CENTRAL) break
    const uncompressed = u32(buffer, at + 24)
    const nameLen = u16(buffer, at + 28)
    const extraLen = u16(buffer, at + 30)
    const commentLen = u16(buffer, at + 32)
    if (uncompressed === ZIP64_SENTINEL) zip64 = true
    else uncompressedBytes += uncompressed
    entries++
    at += 46 + nameLen + extraLen + commentLen
  }

  return { isZip: true, entries, uncompressedBytes, zip64 }
}
