import { fileRefToKey, isLocalFileRef } from './attachment-ref'
import { estimateTokens, truncateMiddle } from './token'

/**
 * 压缩调用的输入构造（纯函数，main 侧只负责把 DB 行映射成 {role, content} 传进来）。
 *
 * 设计要点：
 * - 附件正文与图片本体**不进**摘要输入。把几万字的 PDF 原文或几 MB 截图重新喂给摘要模型，
 *   只为得到一句「用户发过一份报告」，既贵又容易把压缩调用本身撑爆；这里只留
 *   「名称 + 路径 + 少量节选」，摘要仍然是可重读的索引。
 * - 预算从**最新**往回累加：最近几轮保持完整，更早的让位。
 * - 超预算的条目不直接丢弃，而是退化为「省略标记」——压缩指针会推进过它们，
 *   丢掉就永久消失了，标记至少保住「这里发生过什么、原文在哪」。
 */

/** 压缩输入中单个附件正文的保留预算（token）。 */
const ATTACHMENT_BODY_TOKENS = 400
/** 预算耗尽时，仍愿意给一条消息的最小额度（低于此值直接整条省略）。 */
const MIN_PARTIAL_TOKENS = 256

export interface CompressTextOptions {
  /** 附件正文节选预算（token）。默认 400。 */
  attachmentBodyTokens?: number
  /** 只留附件指针（名称 + 路径），不抄任何正文。压缩调用失败后的降级档。 */
  dropAttachmentBody?: boolean
  /** 附件 key → 绝对路径（main 侧注入，shared 不知道 userData 在哪）。 */
  absPath?: (key: string) => string
}

/**
 * 把一条消息的 content 转成「压缩用纯文本」。
 * - 普通 text：原样
 * - 文件块（file_name）：`[附件：名（路径）]` + 正文节选（可关闭）
 * - 技能块（skill_name）：`[技能：id]`，SKILL.md 全文不进摘要
 * - 图片块（image）：`[图片：路径]`，base64 本体绝不进摘要
 */
export function contentToCompressText(content: unknown, opts: CompressTextOptions = {}): string {
  const bodyTokens = opts.attachmentBodyTokens ?? ATTACHMENT_BODY_TOKENS
  const absPath = opts.absPath ?? ((key: string) => key)
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  const parts: string[] = []
  for (const raw of content as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'text' && typeof raw.text === 'string') {
      const name = typeof raw.file_name === 'string' ? raw.file_name : ''
      const skill = typeof raw.skill_name === 'string' ? raw.skill_name : ''
      const filePath = typeof raw.file_path === 'string' ? raw.file_path : ''
      if (skill) {
        parts.push(`[技能：${skill}]`)
      } else if (name) {
        // 带 file_path 的是「引用块」：它的 text 本身就是指针说明文字（名称+路径+读取提示），
        // 不是文件正文，再抄一遍节选只会重复且误导。只有内联块（无路径）才抄正文节选。
        const head =
          opts.dropAttachmentBody || bodyTokens <= 0 || filePath
            ? ''
            : `\n正文节选：${truncateMiddle(raw.text, bodyTokens)}`
        parts.push(`[附件：${name}${filePath ? `（${filePath}）` : ''}]${head}`)
      } else {
        parts.push(raw.text)
      }
    } else if (raw.type === 'image' && typeof raw.data === 'string') {
      parts.push(isLocalFileRef(raw.data) ? `[图片：${absPath(fileRefToKey(raw.data))}]` : '[图片]')
    }
  }
  return parts.join('\n').trim()
}

/**
 * 构造压缩调用的「新增对话」部分（按预算裁剪）。
 * @param messages 待压缩的消息（按时间升序）
 * @param budget 该部分的 token 预算（Infinity 表示不限）
 * @param opts 透传给 contentToCompressText（降级档 / 路径注入 / 节选预算）
 */
export function buildCompressLines(
  messages: { role: string; content: unknown }[],
  budget: number,
  opts: CompressTextOptions = {}
): string {
  const lines: string[] = []
  let used = 0
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    const raw = contentToCompressText(m.content, opts)
    const tokens = estimateTokens(raw)
    if (used + tokens <= budget) {
      lines.push(`${m.role}: ${raw}`)
      used += tokens
      continue
    }
    const room = budget - used
    if (room > MIN_PARTIAL_TOKENS) {
      lines.push(`${m.role}: ${truncateMiddle(raw, room)}\n（本条过长，已截断）`)
      used = budget
    } else {
      lines.push(`${m.role}: [内容过长已省略，约 ${tokens} tokens；附件原文可按路径重读]`)
    }
  }
  return lines.reverse().join('\n')
}
