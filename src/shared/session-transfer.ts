/**
 * 会话 JSON 导入的解析与归一化（纯函数，不依赖 Electron / 数据库）。
 *
 * 与 `db.exportSession(id, 'json')` 的产物格式对齐：
 *   { app, appVersion, exportedAt, session: {...}, messages: [...] }
 * 导入侧做三件事：
 *   1. 结构校验（不信任外部文件，逐字段兜底）
 *   2. 归一化（角色白名单、时间戳兜底、metadata 只留对象）
 *   3. 收集告警（跳过了多少条消息），交给上层决定是否提示用户
 * 图片等 `file:` 引用的附件不在本模块处理（需要文件系统），由 service 层负责复制或降级。
 */

/** 导入后可识别的消息角色（与 DB 层写入的 role 一致）。 */
export type TransferMessageRole = 'user' | 'assistant' | 'toolResult'

/** 归一化后的单条消息。 */
export interface TransferMessage {
  role: TransferMessageRole
  content: unknown
  toolCallId: string | null
  toolName: string | null
  model: string | null
  provider: string | null
  finishReason: string | null
  timestamp: number
  metadata: Record<string, unknown> | null
}

/** 归一化后的会话数据（不含 id / 工作区，由写入层生成）。 */
export interface TransferSession {
  title: string
  systemPrompt: string | null
  thinkingLevel: string | null
  plan: string | null
  createdAt: number
  messages: TransferMessage[]
  /** 非致命问题（如跳过了无法识别的消息），导入完成后可提示用户。 */
  warnings: string[]
}

/** 无法导入时的错误（消息直接展示给用户）。 */
export class SessionImportError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SessionImportError'
  }
}

const ROLES = new Set<TransferMessageRole>(['user', 'assistant', 'toolResult'])

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asPositiveNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** 角色归一化：容错 tool/tool_result 等写法；未知角色返回 null。 */
function normalizeRole(raw: unknown): TransferMessageRole | null {
  if (typeof raw !== 'string') return null
  const role = raw.trim()
  if (ROLES.has(role as TransferMessageRole)) return role as TransferMessageRole
  const lowered = role.toLowerCase()
  if (lowered === 'tool' || lowered === 'tool_result' || lowered === 'toolresult') {
    return 'toolResult'
  }
  return null
}

/** 单条消息归一化；无法使用时返回 null 并计入跳过。 */
function normalizeMessage(raw: unknown, fallbackTimestamp: number): TransferMessage | null {
  const row = asRecord(raw)
  if (!row) return null
  const role = normalizeRole(row.role)
  if (!role) return null
  // content 允许字符串 / block 数组 / 普通对象（custom 消息）；null 视为空文本
  const content = row.content === undefined || row.content === null ? '' : row.content
  const metadata = asRecord(row.metadata)
  return {
    role,
    content,
    toolCallId: typeof row.toolCallId === 'string' ? row.toolCallId : null,
    toolName: typeof row.toolName === 'string' ? row.toolName : null,
    model: typeof row.model === 'string' ? row.model : null,
    provider: typeof row.provider === 'string' ? row.provider : null,
    finishReason: typeof row.finishReason === 'string' ? row.finishReason : null,
    timestamp: asPositiveNumber(row.timestamp) ?? fallbackTimestamp,
    metadata
  }
}

/**
 * 解析导入文件内容并归一化。
 * @throws {SessionImportError} 结构不符 / 无可用消息 / 批量文件（暂不支持）
 */
export function parseSessionTransfer(raw: unknown): TransferSession {
  const payload = asRecord(raw)
  if (!payload) throw new SessionImportError('文件内容不是有效的 JSON 对象')

  // 批量导出格式（未来可能扩展）：明确拒绝，避免只导入第一条造成误解
  if (Array.isArray(payload.sessions)) {
    throw new SessionImportError('暂不支持批量导入，请逐个导入单个会话的 JSON 文件')
  }

  const sessionMeta = asRecord(payload.session) ?? {}
  const rawMessages = Array.isArray(payload.messages)
    ? payload.messages
    : Array.isArray(sessionMeta.messages)
      ? (sessionMeta.messages as unknown[])
      : null
  if (!rawMessages) throw new SessionImportError('文件缺少 messages 列表，不是会话导出文件')

  const now = Date.now()
  const createdAt = asPositiveNumber(sessionMeta.createdAt) ?? now
  const warnings: string[] = []

  const messages: TransferMessage[] = []
  let skipped = 0
  for (let i = 0; i < rawMessages.length; i++) {
    const row = asRecord(rawMessages[i])
    // system 消息属于旧格式/手工构造，静态提示词应走 systemPrompt 字段，跳过并提示
    if (row && typeof row.role === 'string' && row.role.trim().toLowerCase() === 'system') {
      skipped++
      continue
    }
    const msg = normalizeMessage(rawMessages[i], createdAt + i)
    if (!msg) {
      skipped++
      continue
    }
    messages.push(msg)
  }
  if (messages.length === 0) throw new SessionImportError('文件中没有可导入的消息')
  if (skipped > 0) warnings.push(`已跳过 ${skipped} 条无法识别的消息`)

  return {
    title: asNonEmptyString(sessionMeta.title)?.trim() ?? '导入的会话',
    systemPrompt: asNonEmptyString(sessionMeta.systemPrompt),
    thinkingLevel: asNonEmptyString(sessionMeta.thinkingLevel),
    plan: asNonEmptyString(sessionMeta.plan),
    createdAt,
    messages,
    warnings
  }
}
