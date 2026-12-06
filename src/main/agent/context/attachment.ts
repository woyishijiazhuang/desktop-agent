import { app, nativeImage } from 'electron'
import { basename, extname, isAbsolute, join, relative } from 'node:path'
import { mkdir, writeFile, readFile, rm, readdir, copyFile } from 'node:fs/promises'
import { db } from '../../database'
import { createLogger } from '../../utils/log'

const log = createLogger('attachment')

/**
 * 本地附件存储：图片等大文件落盘到 userData/attachments/，DB 消息只存 file 引用。
 *
 * 目录结构：
 *   {userData}/attachments/{sessionId}/{uuid}.{ext}        图片（落盘时可能已压缩）
 *   {userData}/attachments/{sessionId}/{uuid}-{原文件名}    文档/大文本原文（供 read_file 按需读取）
 *
 * 消息 content 中 image block 的 data 字段形态：
 *   - 内存态（渲染层预览 / agent 输入）：base64（标准 pi-ai ImageContent）
 *   - DB 态：`file:{sessionId}/{uuid}.{ext}#{w}x{h}`（file: 前缀标记本地引用，`#` 后是像素尺寸）
 *
 * 尺寸进引用串而不是 block 字段：pi-ai 的 ImageContent 只有 type/data/mimeType，
 * 额外字段在转发给提供方时行为不确定；而 token 估算（按 ⌈w/28⌉×⌈h/28⌉ 图块，见 @shared/token）必须在没有图片本体时也算得准，
 * 所以把尺寸编码进 data 字符串，纯字符串解析即可，零 IO、零类型改动。
 *
 * 转换职责：
 *   - 落库：base64 → saveImageAttachment → data 换带尺寸的 file 引用（convert.persistMessageImages）
 *   - rehydrate：file 引用 → readAttachmentBase64 → 还原 base64（convert.rowsToAgentMessages，
 *     仅最近若干张，更早的保留为可 read_file 重读的占位文本）
 *   - 展示：file 引用 → readAttachmentDataUrl（渲染层经 IPC 调用）
 */

/** 附件根目录（按需惰性计算，app ready 后才能访问 userData）。 */
export function attachmentRoot(): string {
  return join(app.getPath('userData'), 'attachments')
}

/** 图片 MIME → 扩展名。 */
const EXT_BY_MIME: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/svg+xml': '.svg'
}

/** 扩展名 → MIME（读回时用于构造 data URL）。 */
const MIME_BY_EXT: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml'
}

/** 图片 MIME → 扩展名（未知类型回退 .png）。 */
export function extFromMime(mimeType: string): string {
  return EXT_BY_MIME[mimeType] ?? '.png'
}

/** 扩展名 → MIME（未知回退 application/octet-stream）。 */
export function mimeFromExt(ext: string): string {
  return MIME_BY_EXT[ext.toLowerCase()] ?? 'application/octet-stream'
}

import {
  isLocalFileRef,
  fileRefToKey,
  parseImageRefSize,
  toFileRef,
  toImageFileRef
} from '@shared/attachment-ref'

/**
 * 引用串协议（isLocalFileRef / fileRefToKey / parseImageRefSize / toFileRef /
 * toImageFileRef）实现在 @shared/attachment-ref（token 估算与渲染层也要用，见那里注释）。
 * 这里同时 import + re-export：本文件内继续用，外部既有 import 路径也不必改。
 */
export { isLocalFileRef, fileRefToKey, parseImageRefSize, toFileRef, toImageFileRef }

/** 附件相对 key → 绝对路径（read_file 读取、日志与提示文案用）。 */
export function attachmentAbsPath(key: string): string {
  return join(attachmentRoot(), key)
}

/**
 * 写图片附件（base64 解码落盘），返回相对 key 与像素尺寸。
 * 尺寸用 Electron nativeImage 顺带取（此时 buffer 已在手，零额外 IO）；
 * 取不到（后端解码不支持该格式）时返回 0，调用方按保守常数估算 token。
 */
export async function saveImageAttachment(
  sessionId: string,
  mimeType: string,
  base64: string
): Promise<{ key: string; width: number; height: number }> {
  const dir = join(attachmentRoot(), sessionId)
  await mkdir(dir, { recursive: true })
  const key = `${sessionId}/${crypto.randomUUID()}${extFromMime(mimeType)}`
  const buffer = Buffer.from(base64, 'base64')
  await writeFile(join(attachmentRoot(), key), buffer)
  let width = 0
  let height = 0
  try {
    const size = nativeImage.createFromBuffer(buffer).getSize()
    width = size.width
    height = size.height
  } catch {
    /* 尺寸取不到不影响附件可用，按默认常数估算 */
  }
  log.debug('保存图片附件', { sessionId, key, mimeType, width, height })
  return { key, width, height }
}

/**
 * 落盘图片并直接返回引用串（带尺寸）。落盘与「构造带尺寸的引用」是同一件事，
 * 抽成一个入口避免调用方各自重复判断 width/height 是否可用。
 */
export async function saveImageRef(
  sessionId: string,
  mimeType: string,
  base64: string
): Promise<string> {
  const saved = await saveImageAttachment(sessionId, mimeType, base64)
  return saved.width > 0 && saved.height > 0
    ? toImageFileRef(saved.key, saved.width, saved.height)
    : toFileRef(saved.key)
}

/**
 * 落盘文档 / 大文本原文，供 AI 用 read_file 按需读取（保留原扩展名，
 * read_file 才能按 pdf/docx/xlsx 重新解析并支持 offset 分段）。
 * 文件名带原文件名后缀便于模型与用户辨认；uuid 前缀保证唯一。
 */
export async function saveAttachmentFile(
  sessionId: string,
  name: string,
  buffer: Buffer
): Promise<{ key: string; path: string }> {
  const dir = join(attachmentRoot(), sessionId)
  await mkdir(dir, { recursive: true })
  // 只保留基名，剥掉路径分隔符与非法字符，避免 key 出现子目录或非法字符；
  // 控制字符（换行/制表等）也要去掉，否则文件名会把引用串写乱
  const safeName = basename(name)
    .replace(/[/\\:*?"<>|]/g, '_')
    // eslint-disable-next-line no-control-regex -- 就是要匹配控制字符并剔除
    .replace(/[\u0000-\u001f]/g, '')
    .slice(-80)
  const key = `${sessionId}/${crypto.randomUUID()}-${safeName || 'attachment'}`
  await writeFile(join(attachmentRoot(), key), buffer)
  log.debug('保存文件附件', { sessionId, key, bytes: buffer.byteLength })
  return { key, path: attachmentAbsPath(key) }
}

/** 读附件二进制并编码为 base64（rehydrate 还原 image block 用）。 */
export async function readAttachmentBase64(key: string): Promise<string> {
  const buf = await readFile(join(attachmentRoot(), key))
  return buf.toString('base64')
}

/** 读附件为 data URL（渲染进程展示用）。 */
export async function readAttachmentDataUrl(key: string): Promise<string> {
  const buf = await readFile(join(attachmentRoot(), key))
  return `data:${mimeFromExt(extname(key))};base64,${buf.toString('base64')}`
}

/** 删除某会话的全部附件（物理删除会话/清空回收站时调用）。 */
export async function deleteSessionAttachments(sessionId: string): Promise<void> {
  await rm(join(attachmentRoot(), sessionId), { recursive: true, force: true })
}

/** 删除单个附件文件（删除消息时调用，key = 相对路径）。 */
export async function deleteAttachmentFile(key: string): Promise<void> {
  await rm(join(attachmentRoot(), key), { force: true })
}

/**
 * 复制附件文件到目标会话目录（分支复制用），返回新 key。
 * 保留原文件名（uuid 全局唯一，不会冲突），源文件不动。
 */
export async function copyAttachmentToSession(
  key: string,
  targetSessionId: string
): Promise<string> {
  const fileName = key.slice(key.indexOf('/') + 1)
  const dir = join(attachmentRoot(), targetSessionId)
  await mkdir(dir, { recursive: true })
  const newKey = `${targetSessionId}/${fileName}`
  await copyFile(join(attachmentRoot(), key), join(attachmentRoot(), newKey))
  return newKey
}

/**
 * 从消息 content 提取全部本地附件 key（供删除消息时清理）。
 * 两类来源：
 * - image block 的 `file:` 引用（图片）
 * - 落盘引用块 text block 的 file_path（文档/大文本，路径在附件根目录内才回收）
 */
export function collectFileRefs(content: unknown): string[] {
  if (!Array.isArray(content)) return []
  const keys: string[] = []
  const root = attachmentRoot()
  for (const b of content as Record<string, unknown>[]) {
    if (b?.type === 'image' && typeof b.data === 'string' && isLocalFileRef(b.data)) {
      keys.push(fileRefToKey(b.data))
    } else if (b?.type === 'text' && typeof b.file_path === 'string') {
      // 只回收落在附件根目录内的路径：file_path 也可能是用户目录里的原始文件（不归我们管）
      const rel = relative(root, b.file_path)
      if (rel && !rel.startsWith('..') && !isAbsolute(rel)) keys.push(rel)
    }
  }
  return keys
}

/**
 * 清理孤儿附件：扫描 attachments 目录，删除不属于任何现存会话
 * （含回收站软删会话）的子目录。应用启动时兜底清理。
 */
export async function cleanupOrphanAttachments(): Promise<void> {
  const root = attachmentRoot()
  let entries: string[]
  try {
    entries = await readdir(root)
  } catch {
    return // 目录不存在（从未有附件）
  }
  // 现存会话 = 未软删 + 软删（回收站数据保留，直到清空/到期）
  const known = new Set<string>()
  for (const s of db.listSessions()) known.add(s.id)
  for (const s of db.listDeletedSessions()) known.add(s.id)
  let removed = 0
  for (const name of entries) {
    if (known.has(name)) continue
    await rm(join(root, name), { recursive: true, force: true })
    removed++
  }
  if (removed > 0) log.info('清理孤儿附件', { removed })
}
