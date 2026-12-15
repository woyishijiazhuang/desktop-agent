import type { AgentMessage } from '@earendil-works/pi-agent-core'
import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
  Usage,
  TextContent,
  ImageContent
} from '@earendil-works/pi-ai'
import type { Message as DbMessage, CreateMessageParams, MessageMetadata } from '../../database'
import {
  saveImageRef,
  isLocalFileRef,
  fileRefToKey,
  attachmentAbsPath,
  readAttachmentBase64
} from './attachment'
import { contentToCompressText as compressText } from '@shared/compress-text'

// ==================== AgentMessage → DB 行参数（落库） ====================

/**
 * 将 AgentMessage 转换为 DB createMessage 的参数。
 * - user：content 存原始（string 或 block 数组）
 * - assistant：content 存 block 数组；finishReason 落独立列；api/provider/usage 快照存 metadata
 * - toolResult：content 存 block 数组；toolCallId/toolName 落独立列；isError/usage/details 存 metadata
 * - custom：整条消息序列化存 content，metadata 标记 custom
 * 注：token 用量/成本不写消息列，由调用方记入 usage_logs（token 统计的唯一数据源）。
 */
export function toCreateMessageParams(sessionId: string, msg: AgentMessage): CreateMessageParams {
  switch (msg.role) {
    case 'user': {
      const u = msg as UserMessage
      return {
        sessionId,
        role: 'user',
        content: u.content
      }
    }
    case 'assistant': {
      const a = msg as AssistantMessage
      const metadata: MessageMetadata = {
        api: a.api,
        provider: a.provider,
        usage: a.usage
      }
      return {
        sessionId,
        role: 'assistant',
        content: a.content,
        model: a.model,
        provider: a.provider,
        finishReason: a.stopReason,
        metadata
      }
    }
    case 'toolResult': {
      const t = msg as ToolResultMessage
      const metadata: MessageMetadata = {
        isError: t.isError,
        usage: t.usage ?? null,
        details: t.details ?? null
      }
      return {
        sessionId,
        role: 'toolResult',
        content: t.content,
        toolCallId: t.toolCallId,
        toolName: t.toolName,
        metadata
      }
    }
    default: {
      // custom 消息：整条序列化存 content
      return {
        sessionId,
        role: (msg as { role: string }).role,
        content: msg,
        metadata: { custom: true }
      }
    }
  }
}

// ==================== DB 行 → AgentMessage（rehydrate） ====================

/** 从 DB 行恢复 AgentMessage，用于构造 Agent initialState.messages。 */
export function fromMessageRow(row: DbMessage): AgentMessage {
  switch (row.role) {
    case 'user':
      return {
        role: 'user',
        content: row.content as UserMessage['content'],
        timestamp: row.timestamp
      } as UserMessage

    case 'assistant': {
      const meta = (row.metadata ?? {}) as {
        api: string
        provider: string
        usage: Usage
      }
      return {
        role: 'assistant',
        content: row.content as AssistantMessage['content'],
        api: meta.api as AssistantMessage['api'],
        // provider 列优先（新库必填），metadata 冗余存一份作校验回退
        provider: (row.provider ?? meta.provider) as AssistantMessage['provider'],
        model: row.model ?? '',
        usage: meta.usage,
        stopReason: (row.finishReason ?? 'stop') as AssistantMessage['stopReason'],
        timestamp: row.timestamp
      } as AssistantMessage
    }

    case 'toolResult': {
      const meta = (row.metadata ?? {}) as {
        isError?: boolean
        usage?: Usage
        details?: unknown
      }
      return {
        role: 'toolResult',
        toolCallId: row.toolCallId ?? '',
        toolName: row.toolName ?? '',
        content: row.content as ToolResultMessage['content'],
        details: meta.details,
        usage: meta.usage,
        isError: meta.isError ?? false,
        timestamp: row.timestamp
      } as ToolResultMessage
    }

    default:
      // custom 消息：content 存的是完整对象
      return row.content as AgentMessage
  }
}

// ==================== 图片附件落盘 / 还原 ====================

/**
 * 历史图片还原上限：只把最近 N 张读回 base64，更早的转成「可重读占位」。
 *
 * 为什么不全部还原：每条历史图片都会在**每一轮请求**里以 base64 重发一遍，
 * 既吃窗口也吃请求体字节（提供方普遍有 32MB 上限）。留最近若干张保证
 * 「刚才那张图」的上下文连续，更早的靠 read_file + 路径按需重看——
 * 与 Claude Code「压缩保留文件名、模型按名重读磁盘」同一思路。
 */
const KEEP_RECENT_IMAGES = 6

/**
 * 落库前持久化 user 消息中的图片：base64 → 本地附件文件，data 替换为
 * 带像素尺寸的 file 引用（尺寸供 token 估算，避免压缩判定对图片盲视）。
 * 仅处理 user 消息（assistant/toolResult 无 image block）；非 user 或无图片时原样返回。
 */
export async function persistMessageImages(
  sessionId: string,
  msg: AgentMessage
): Promise<AgentMessage> {
  if (msg.role !== 'user') return msg
  const content = (msg as UserMessage).content
  if (!Array.isArray(content)) return msg
  const blocks: (TextContent | ImageContent)[] = []
  let changed = false
  for (const block of content) {
    if (block.type === 'image' && typeof block.data === 'string' && !isLocalFileRef(block.data)) {
      const ref = await saveImageRef(sessionId, block.mimeType, block.data)
      blocks.push({ type: 'image', data: ref, mimeType: block.mimeType })
      changed = true
    } else {
      blocks.push(block)
    }
  }
  if (!changed) return msg
  return { ...msg, content: blocks }
}

/**
 * 过滤系统消息，只保留用户可见的对话消息。
 *
 * pi-agent-core 1.x 起把系统提示与工具声明作为首条 `system` 消息放进
 * `agent.state.messages`（仅用于模型请求），推送渲染层 / 回填 UI 时需剔除，
 * 否则会被当成普通聊天消息展示。
 */
export function stripSystemMessages(messages: AgentMessage[]): AgentMessage[] {
  return messages.filter((m) => (m as { role?: string }).role !== 'system')
}

/** 图片引用的占位文本：保留路径，模型可用 read_file 重看。 */
function imagePlaceholder(ref: string): string {
  const abs = attachmentAbsPath(fileRefToKey(ref))
  return `[图片已省略，原图在 ${abs}，需要时用 read_file 查看]`
}

/**
 * 把 content 里的本地图片引用按「最近 N 张」策略处理：
 * - 最近的 keep 张 → 读盘还原 base64（模型直接可见）
 * - 更早的 → 替换为带路径的文本占位（模型需要时 read_file 重看）
 * remaining 由调用方（rowsToAgentMessages）跨消息统一计数，保证「最近」是整段历史
 * 意义上的最近；同一条消息内部也按**从后往前**分配，一次拖 20 张图时保留的是最后 6 张，
 * 而不是这段里最早的那 6 张（后者与「最近」正好相反）。
 */
async function resolveLocalImages(
  msg: AgentMessage,
  keep: { remaining: number }
): Promise<AgentMessage> {
  const content = (msg as { content: unknown }).content
  if (!Array.isArray(content)) return msg
  const imageIndexes: number[] = []
  content.forEach((b, i) => {
    const block = b as { type?: string; data?: unknown }
    if (block.type === 'image' && typeof block.data === 'string' && isLocalFileRef(block.data)) {
      imageIndexes.push(i)
    }
  })
  if (imageIndexes.length === 0) return msg
  // 额度发给**最后**几张：从末尾往前取 min(剩余配额, 本条图片数) 个下标
  const toKeep = Math.min(keep.remaining, imageIndexes.length)
  keep.remaining -= toKeep
  const keepIndexes = new Set(imageIndexes.slice(imageIndexes.length - toKeep))
  const blocks = await Promise.all(
    content.map(async (b, i) => {
      if (!keepIndexes.has(i)) {
        const block = b as { data: string }
        return { type: 'text' as const, text: imagePlaceholder(block.data) }
      }
      const block = b as { data: string }
      // 读盘失败（附件被清理/手动删除）不能让整条历史挂掉：退化成占位文本
      try {
        const data = await readAttachmentBase64(fileRefToKey(block.data))
        return { ...block, data }
      } catch {
        return { type: 'text' as const, text: imagePlaceholder(block.data) }
      }
    })
  )
  return { ...msg, content: blocks } as AgentMessage
}

/**
 * 将 DB 消息行数组转换为 AgentMessage[]，用于 Agent 初始化。
 * 图片附件引用按「最近 KEEP_RECENT_IMAGES 张」还原为 base64，更早的转占位文本。
 * compressSummary 暂不处理（Phase 3 用 transformContext 注入），此处保留参数。
 */
export async function rowsToAgentMessages(
  rows: DbMessage[],
  _compressSummary: string | null
): Promise<AgentMessage[]> {
  // Phase 3 用 _compressSummary 经 transformContext 注入压缩摘要
  void _compressSummary
  // 从最新消息往回走：先到先得地把「最近 N 张」配额用完，更早的一律转占位。
  // 正向遍历会让最早的消息抢到配额，正好反了。
  const keepCounter = { remaining: KEEP_RECENT_IMAGES }
  const reversed: AgentMessage[] = []
  for (let i = rows.length - 1; i >= 0; i--) {
    reversed.push(await resolveLocalImages(fromMessageRow(rows[i]), keepCounter))
  }
  return reversed.reverse()
}

// ==================== 压缩输入：附件剥离 ====================

/**
 * 压缩输入的消息文本（main 侧薄封装）：纯逻辑在 @shared/compress-text（可单测），
 * 这里只注入「附件 key → 绝对路径」这一件 main 才有的依赖。
 */
export function contentToCompressText(content: unknown, dropAttachmentBody = false): string {
  return compressText(content, { dropAttachmentBody, absPath: attachmentAbsPath })
}
