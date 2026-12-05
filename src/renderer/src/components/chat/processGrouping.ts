/**
 * 「什么算过程块」「什么算碰了文件」的**唯一真源**。
 *
 * 简约模式有两处会收起过程：MessageList 把一轮里的多条消息聚成跨消息工作条，
 * MessageItem 把单条消息里的连续过程聚成一条。两处若各自抄一份判定，迟早分叉
 * （历史上就分叉过：一处认 `file://` 链接、另一处不认，结果同一类消息在两种聚合里
 * 被判成不同类别）。这里集中定义，两边都从这里取。
 */

/** 需要保留行内入口（撤销 / 产物卡）的工具：命中的消息不能整条折进工作条。 */
export const FILE_TOUCH_TOOLS: ReadonlySet<string> = new Set([
  'write_file',
  'edit_file',
  'download'
])

interface BlockLike {
  type?: string
  name?: string
  text?: string
  thinking?: string
}

/** 把 content 统一成块数组（字符串 content 视作单个 text 块）。 */
export function asBlocks(content: unknown): BlockLike[] {
  if (typeof content === 'string') return content.trim() ? [{ type: 'text', text: content }] : []
  if (!Array.isArray(content)) return []
  return content as BlockLike[]
}

/** 是否含过程块（思考 / 工具调用）——有过程的才值得聚合。 */
export function hasProcessBlock(blocks: BlockLike[]): boolean {
  return blocks.some((b) => b.type === 'thinking' || b.type === 'toolCall')
}

/** 是否触碰文件：产生改动或需要撤销 / 产物入口。 */
export function hasFileTouch(blocks: BlockLike[]): boolean {
  return blocks.some((b) => b.type === 'toolCall' && !!b.name && FILE_TOUCH_TOOLS.has(b.name))
}

/**
 * 该段文字能否当作「过程说明」（过渡语）收进工作条。
 *
 * 判定偏保守：只有短、单行、无结构的文字才折。长段落或带 markdown 结构
 *（标题 / 列表 / 代码块 / 引用）一律当正文——塞进灰字工作条会露出裸语法，
 * 而且通常正是模型在讲结论。
 */
export function isProcessNote(text: string): boolean {
  const t = text.trim()
  if (!t || t.length > 160 || t.includes('\n')) return false
  if (/^#{1,6}\s|^[-*+]\s|^\d+\.\s|^```|^>/.test(t)) return false
  return true
}

/** 正文里是否带 file:// 链接（产物入口挂在消息行上，折进工作条会丢）。 */
export function hasFileLink(blocks: BlockLike[]): boolean {
  return blocks.some(
    (b) => b.type === 'text' && typeof b.text === 'string' && b.text.includes('file://')
  )
}

/**
 * 该消息内容能否并入跨消息工作条。
 * 不含「是否本轮结尾」这层上下文判断——那需要看到后续消息，由调用方决定。
 */
export function isFoldableContent(content: unknown): boolean {
  const blocks = asBlocks(content)
  if (!hasProcessBlock(blocks)) return false
  if (hasFileTouch(blocks)) return false
  if (hasFileLink(blocks)) return false
  // 带「真正文」（长段落 / markdown 结构）的消息不折：折了只能当单行说明展示，
  // 会丢掉标题、列表、行内代码这些结构。这类消息独立渲染，正文照常排版。
  const hasRealText = blocks.some(
    (b) => b.type === 'text' && typeof b.text === 'string' && !isProcessNote(b.text)
  )
  if (hasRealText) return false
  return true
}
