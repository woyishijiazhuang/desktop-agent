import type { Mdize } from 'mdize'
import { basename, extname } from 'node:path'
import { readFile } from 'node:fs/promises'
import { createLogger } from './log'
import { inspectZip } from './zip-inspect'
import { DEFAULT_PARSE_TIMEOUT_MS, extractInWorker } from './doc-parse-worker'

const log = createLogger('docParser')

/**
 * 文档解析：基于 mdize（微软 MarkItDown 的 TS 移植）把 docx / pdf / xlsx / pptx / csv
 * 等文档转成 Markdown 文本，供 read_file 工具与聊天附件使用。
 *
 * - 纯文本（txt/md/json/xml）不走解析器，直接读 UTF-8 原文
 * - 解析结果有大小上限，防止超大文档撑爆模型上下文
 * - mdize 对 csv 等无魔数的纯文本格式需要显式 mimetype 才能命中转换器
 * - mdize 在模块顶层急切引入 pdfjs/tesseract 等重依赖，故惰性加载：仅首次实际解析
 *   文档时才动态 import，避免拖慢应用启动
 * - **解析在 worker_threads 里跑**：mdize 是同步 CPU 密集的，放主进程会让整个应用
 *   卡住（详见 doc-parse-worker.ts）。线程不可用时才回退主线程，并在日志里留痕。
 */

/** 需要解析器处理的文档扩展名。 */
const DOCUMENT_EXTS = new Set(['.docx', '.pdf', '.xlsx', '.pptx', '.csv'])

/** zip 容器格式：解析前先做「解压后体积」预检（防 zip 炸弹）。 */
const ZIP_EXTS = new Set(['.docx', '.xlsx', '.pptx'])

/** 扩展名 → mimetype（mdize 部分格式需显式 mimetype 才能匹配，如 csv）。 */
const MIME_BY_EXT: Record<string, string> = {
  '.csv': 'text/csv',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.pdf': 'application/pdf'
}

/** 解析提取文本的最大字符数（超出截断）。 */
export const MAX_EXTRACT_CHARS = 300_000

/** 解压后总字节上限：正常 Office 文档即使塞满图片也远低于此；炸弹动辄 GB 级。 */
const MAX_UNCOMPRESSED_BYTES = 512 * 1024 * 1024
/** 条目数上限：防「几万个小文件」型炸弹（解压本身也要遍历开销）。 */
const MAX_ARCHIVE_ENTRIES = 20_000

/** mdize 单例（惰性初始化，promise 缓存避免并发首次解析重复加载）。 */
let mdizePromise: Promise<Mdize> | null = null
async function getMdize(): Promise<Mdize> {
  if (!mdizePromise) {
    mdizePromise = import('mdize').then(({ Mdize }) => new Mdize())
  }
  return mdizePromise
}

/** 是否是需要解析器处理的文档（按扩展名判断）。 */
export function isDocumentFile(filePath: string): boolean {
  return DOCUMENT_EXTS.has(extname(filePath).toLowerCase())
}

/**
 * 解析前的容器预检：只读 zip 目录，不解压。
 * 超限直接抛错——让调用方给出「文件异常」而不是等主进程被拖死。
 */
function assertArchiveSafe(buffer: Uint8Array, ext: string, filename: string): void {
  if (!ZIP_EXTS.has(ext)) return
  const zip = inspectZip(buffer)
  if (!zip.isZip) return
  if (zip.entries > MAX_ARCHIVE_ENTRIES || zip.uncompressedBytes > MAX_UNCOMPRESSED_BYTES) {
    log.warn('文档解压后体积异常，已拒绝解析', {
      filename,
      entries: zip.entries,
      uncompressedBytes: zip.uncompressedBytes
    })
    throw new Error(
      `文档解压后体积异常（${Math.round(zip.uncompressedBytes / 1024 / 1024)}MB / ${zip.entries} 个条目），已拒绝解析`
    )
  }
}

/** 从文档字节解析为 Markdown 文本（失败抛错，超长截断）。 */
export async function extractDocumentText(buffer: Uint8Array, filename: string): Promise<string> {
  const ext = extname(filename).toLowerCase()
  const start = Date.now()
  assertArchiveSafe(buffer, ext, filename)

  const options = {
    filename: basename(filename),
    extension: ext.slice(1),
    mimetype: MIME_BY_EXT[ext]
  }

  let markdown: string
  try {
    markdown = await extractInWorker(buffer, basename(filename), options)
  } catch (err) {
    // worker 起不来 / 崩了 / 超时：退回主线程保证功能可用（会在日志里留痕，
    // 便于定位「打包环境缺 mdize」这类问题），并给一个有限等待。
    log.warn('解析线程不可用，回退主进程', {
      filename,
      error: err instanceof Error ? err.message : String(err)
    })
    markdown = await extractOnMainThread(buffer, options)
  }

  const text = truncate(markdown)
  log.debug('文档解析完成', {
    filename,
    ext,
    inputBytes: buffer.byteLength,
    outputChars: text.length,
    durationMs: Date.now() - start
  })
  return text
}

/** 主线程解析（回退路径）：mdize 本身不可中断，只能给一个上限避免无限等待。 */
async function extractOnMainThread(
  buffer: Uint8Array,
  options: { filename: string; extension: string; mimetype?: string }
): Promise<string> {
  const mdize = await getMdize()
  const convert = mdize.convertBuffer(Buffer.from(buffer), options)
  const timeout = new Promise<never>((_, reject) => {
    setTimeout(
      () => reject(new Error(`文档解析超时（>${DEFAULT_PARSE_TIMEOUT_MS / 1000}s）`)),
      DEFAULT_PARSE_TIMEOUT_MS
    ).unref()
  })
  const result = await Promise.race([convert, timeout])
  return result.markdown ?? ''
}

/** 读取文件并解析（read_file 工具用）。 */
export async function readAndExtractDocument(filePath: string): Promise<string> {
  const buf = await readFile(filePath)
  return extractDocumentText(buf, basename(filePath))
}

function truncate(text: string): string {
  if (text.length <= MAX_EXTRACT_CHARS) return text
  return `${text.slice(0, MAX_EXTRACT_CHARS)}\n\n[内容过长，已截断]`
}
