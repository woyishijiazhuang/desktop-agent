import { isLocalFileRef, parseImageRefSize } from './attachment-ref'

/**
 * 无 tokenizer 的粗估 token 数（CJK 1 字 ≈ 1 token，其余约 3.5 字符/token）。
 * 仅用于自动压缩阈值判断：宁高勿低，提前压缩比溢出窗口安全。
 */
const CJK_RE = /[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/

/** 视觉模型单张图片的长边上限（超过会被提供方等比缩小，估算先按此封顶）。 */
const IMAGE_MAX_EDGE = 1568
/** 视觉 token 的图块边长（像素）。 */
const IMAGE_PATCH = 28

export function tokenWeight(ch: string): number {
  return CJK_RE.test(ch) ? 1 : 1 / 3.5
}

export function estimateTokens(text: string): number {
  let tokens = 0
  for (const ch of text) tokens += tokenWeight(ch)
  return Math.ceil(tokens)
}

/**
 * 视觉模型单张图片的 token 估算（Anthropic 文档：按 28×28 像素图块计
 * `⌈w/28⌉ × ⌈h/28⌉`，长边超过 1568 会先等比缩小，故先按该上限缩放再算）。
 * 1000×1000 ≈ 1296 tokens；400×300 ≈ 156 tokens。
 */
function estimateImageTokensBySize(width: number, height: number): number {
  const scale = Math.min(1, IMAGE_MAX_EDGE / Math.max(width, height))
  const w = Math.max(1, Math.round(width * scale))
  const h = Math.max(1, Math.round(height * scale))
  return Math.ceil(w / IMAGE_PATCH) * Math.ceil(h / IMAGE_PATCH)
}

/**
 * 不知道像素尺寸时的图片估算：按 base64 字节数分档。
 * 位图体积与像素强相关但压缩率差异很大（纯色截图 10KB 也可能是 4K 大图），
 * 所以只做「宁高勿低」的粗档，宁可提前压缩，也不要撞上「prompt too long」。
 */
function estimateImageTokensByBytes(base64Length: number): number {
  if (base64Length <= 32 * 1024) return 400
  if (base64Length <= 128 * 1024) return 900
  if (base64Length <= 512 * 1024) return 1300
  return 1600
}

/**
 * 按 content 的 block 组成估算 token（压缩阈值判定 / 上下文占用统计的唯一口径）。
 *
 * 与旧的「只拼 text block」做法相比，关键修复是图片不再被漏算：
 * 一张 1000×1000 的截图在旧口径下贡献 0，实际约 1300 —— 图片堆积时压缩永不触发，
 * 直到请求被提供方以超窗拒绝。text 块（含内联附件原文）照旧按字符权重算。
 */
export function estimateContentTokens(content: unknown): number {
  if (typeof content === 'string') return estimateTokens(content)
  if (!Array.isArray(content)) return 0
  let total = 0
  for (const raw of content as Record<string, unknown>[]) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'text' && typeof raw.text === 'string') {
      total += estimateTokens(raw.text)
    } else if (raw.type === 'image' && typeof raw.data === 'string') {
      const size = isLocalFileRef(raw.data) ? parseImageRefSize(raw.data) : null
      total += size
        ? estimateImageTokensBySize(size.width, size.height)
        : estimateImageTokensByBytes(raw.data.length)
    }
  }
  return total
}

/**
 * 按 token 预算把长文本截断为「头部 + 尾部」：保留开头与结尾，省略中间，
 * 避免单条超大消息 / 超大摘要直接把压缩调用或模型上下文撑爆。
 */
export function truncateMiddle(text: string, maxTokens: number): string {
  if (maxTokens <= 0) return ''
  if (estimateTokens(text) <= maxTokens) return text
  const headTokens = Math.max(1, Math.floor(maxTokens * 0.45))
  const tailTokens = Math.max(1, maxTokens - headTokens)
  let head = ''
  let t = 0
  for (const ch of text) {
    if (t >= headTokens) break
    head += ch
    t += tokenWeight(ch)
  }
  let tail = ''
  t = 0
  for (let i = text.length - 1; i >= 0; i--) {
    if (t >= tailTokens) break
    tail = text[i] + tail
    t += tokenWeight(text[i])
  }
  return `${head}\n…[中间内容过长已省略]…\n${tail}`
}
