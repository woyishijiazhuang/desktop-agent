import type { ToolCall } from '@earendil-works/pi-ai'

/**
 * 一轮回复里的「过程块」：思考、工具调用，以及执行途中打在过程里的过渡文字
 *（「我先看一下目录结构」这类，属于过程而不是结论）。
 *
 * 详细模式逐块渲染（思考块 + 工具卡 + 正文），简约模式把过程块聚合成一个工作摘要组
 * （见 ActivityGroup.vue）。最后的正文块单独成段，永远直接展示，不参与折叠。
 */
export type ProcessItem =
  | { kind: 'thinking'; text: string }
  | { kind: 'tool'; call: ToolCall }
  | { kind: 'note'; text: string }

/**
 * 把一条 assistant 消息的 content 转成过程项（text 视为过程说明 note）。
 * 供「跨消息聚合的工作组」把一次提问里的若干步串成一条工作条使用。
 */
export function contentToProcessItems(content: unknown): ProcessItem[] {
  if (typeof content === 'string') return content.trim() ? [{ kind: 'note', text: content }] : []
  if (!Array.isArray(content)) return []
  const out: ProcessItem[] = []
  for (const raw of content) {
    const b = raw as { type?: string; text?: string; thinking?: string }
    if (b.type === 'text') {
      if (b.text && b.text.trim()) out.push({ kind: 'note', text: b.text })
    } else if (b.type === 'thinking') {
      if (b.thinking) out.push({ kind: 'thinking', text: b.thinking })
    } else if (b.type === 'toolCall') {
      out.push({ kind: 'tool', call: raw as ToolCall })
    }
  }
  return out
}

/**
 * 右侧提问导航的一项：一场对话里用户提过的一个问题。
 * 用消息 DB id 作锚点（与消息行 data-mid 一致），点击时据此定位。
 */
export interface OutlineItem {
  mid: number
  /** 拍平并截断后的单行摘要（列表展示 + title） */
  text: string
}
