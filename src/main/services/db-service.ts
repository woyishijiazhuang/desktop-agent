import { IpcService } from 'electron-ipc-service'
import { app, dialog } from 'electron'
import { readFile, stat, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { db, resolveDefaultWorkdir } from '../database'
import { resolveScopedWorkdir } from '../infra/ipc-scope'
import { rendererClient } from '../infra/render-client'
import { gcFileHistoryBlobs } from '../infra/file-history'
import { cacheSessionWorkdir } from '../agent/runtime/workdir'
import { clearSessionPermissions } from '../agent/runtime/permission'
import { bashSessionManager } from '../agent/runtime/bash-session'
import {
  deleteSessionAttachments,
  copyAttachmentToSession,
  attachmentRoot,
  saveImageAttachment,
  isLocalFileRef,
  fileRefToKey,
  toFileRef
} from '../agent/context/attachment'
import { extractMessageText } from '@shared/message-text'
import { parseSessionTransfer, type TransferMessage } from '@shared/session-transfer'
import type { SettingKey } from '@shared/setting-keys'
import { sessionToHtml } from './session-html'
import { revertSettingRevision as revertRevision } from './setting-writer'
import { createLogger } from '../utils/log'
import type {
  Session,
  Message,
  SessionStatus,
  SettingRevision,
  MessageRole,
  MessageMetadata,
  CreateSessionParams,
  UpdateSessionParams,
  ListSessionsOptions,
  ListSessionsResult,
  CreateMessageParams,
  UpdateMessageParams,
  ListMessagesOptions,
  SessionContext,
  MessageSearchHit,
  MessageSearchOptions,
  Setting,
  Memory,
  MemoryCategory,
  MemorySource,
  CreateMemoryParams,
  UpdateMemoryParams,
  McpServerRow,
  McpTransport,
  CreateMcpServerParams,
  UpdateMcpServerParams,
  UsageRangeDays,
  UsageStats,
  KbDocument,
  KbDocumentStatus,
  KbChunk,
  KbSearchHit,
  KbEmbeddingStats,
  KbEmbeddingLog
} from '../database'

// 重新导出类型，方便渲染进程引用
export type {
  Session,
  Message,
  SessionStatus,
  SettingRevision,
  MessageRole,
  MessageMetadata,
  CreateSessionParams,
  UpdateSessionParams,
  ListSessionsOptions,
  ListSessionsResult,
  CreateMessageParams,
  UpdateMessageParams,
  ListMessagesOptions,
  SessionContext,
  MessageSearchHit,
  MessageSearchOptions,
  Setting,
  Memory,
  MemoryCategory,
  MemorySource,
  CreateMemoryParams,
  UpdateMemoryParams,
  McpServerRow,
  McpTransport,
  CreateMcpServerParams,
  UpdateMcpServerParams,
  UsageRangeDays,
  UsageStats,
  KbDocument,
  KbDocumentStatus,
  KbChunk,
  KbSearchHit,
  KbEmbeddingStats,
  KbEmbeddingLog
}

/** 会话导出格式（html = 自包含单页，便于直接分享查看）。 */
export type SessionExportFormat = 'markdown' | 'json' | 'html'

/** 会话导入结果（渲染层据此提示与跳转）。 */
export interface SessionImportResult {
  session: Session
  messageCount: number
  /** 成功复制到新会话的本地图片数。 */
  copiedImages: number
  /** 源文件已不存在、降级为文字占位的图片数。 */
  missingImages: number
  /** 解析阶段产生的非致命告警。 */
  warnings: string[]
}

const log = createLogger('dbService')

export class DbService extends IpcService {
  static override readonly namespace = 'db'

  // ==================== 会话 CRUD ====================

  createSession(params?: CreateSessionParams): Session {
    // 工作区作用域：会话创建自动归入发送方窗口所属工作区（主进程内部调用缺省时走 db 层默认目录）
    const workdir = resolveScopedWorkdir()
    const session = db.createSession(workdir ? { ...params, workdir } : params)
    cacheSessionWorkdir(session.id, session.workdir)
    return session
  }

  getSession(id: string): Session | undefined {
    return db.getSession(id)
  }

  listSessions(): Session[] {
    return db.listSessions()
  }

  listSessionsPaged(options?: ListSessionsOptions): ListSessionsResult {
    // 工作区作用域：仅返回发送方窗口所属工作区的会话
    const workdir = resolveScopedWorkdir()
    return db.listSessionsPaged(workdir ? { ...options, workdir } : options)
  }

  /** 标题搜索（SQL LIKE，供分页模式下前端搜索未加载的会话；按发送方工作区过滤）。 */
  searchSessions(query: string, options?: { workdir?: string; limit?: number }): Session[] {
    const workdir = resolveScopedWorkdir() ?? options?.workdir
    return db.searchSessions(query, { ...options, workdir })
  }

  updateSession(id: string, params: UpdateSessionParams): Session {
    return db.updateSession(id, params)
  }

  /** 清空全部会话的最终系统提示词快照（全局默认提示词变更后调用，使各会话下次重建时重新组装）。 */
  clearResolvedSystemPrompts(): void {
    db.clearResolvedSystemPrompts()
  }

  /** 用户主动触碰会话（刷新 last_active_at，置顶列表）。返回更新后的会话。 */
  touchSession(id: string): Session {
    return db.touchSession(id)
  }

  /**
   * 从源会话分叉新会话（分支对话）：复制分支点（不含）之前的全部历史，继承会话配置。
   * 随后把历史 user 消息中的图片附件文件复制到新会话目录并改写 file 引用，
   * 避免源会话删除（回收站清空）后分叉历史中的图片失效。
   */
  async forkSession(sourceSessionId: string, upToMessageId: number): Promise<Session> {
    const session = db.forkSession(sourceSessionId, upToMessageId)
    // 复制图片附件：遍历新会话的 user 消息，复制 file: 引用指向的附件文件并改写引用。
    for (const row of db.listMessagesBySession(session.id)) {
      if (row.role !== 'user' || !Array.isArray(row.content)) continue
      const blocks = row.content as Record<string, unknown>[]
      const refs = blocks
        .filter(
          (b): b is Record<string, unknown> & { data: string } =>
            b?.type === 'image' && typeof b.data === 'string' && isLocalFileRef(b.data)
        )
        .map((b) => fileRefToKey(b.data))
      if (refs.length === 0) continue
      // 旧 key → 新 key；复制失败（源文件已丢失）则沿用原引用，仍可读时不受影响
      const copied = new Map<string, string>()
      for (const key of refs) {
        if (copied.has(key)) continue
        try {
          copied.set(key, await copyAttachmentToSession(key, session.id))
        } catch (err) {
          log.warn('分支复制附件失败，沿用原引用', { key, error: err })
        }
      }
      if (copied.size === 0) continue
      db.updateMessage(row.id, {
        content: blocks.map((b) => {
          if (b?.type === 'image' && typeof b.data === 'string' && isLocalFileRef(b.data)) {
            const newKey = copied.get(fileRefToKey(b.data))
            return newKey ? { ...b, data: toFileRef(newKey) } : b
          }
          return b
        })
      })
    }
    return session
  }

  /** 软删除会话（进入回收站，不物理删除）。同时释放该会话的会话级内存资源。 */
  deleteSession(id: string): void {
    db.deleteSession(id)
    // 会话删除后不可恢复：释放「本会话放行」规则与持久化 shell，避免随历史会话数累积
    clearSessionPermissions(id)
    bashSessionManager.disposeSession(id)
  }

  // ==================== 回收站清理 ====================

  /** 回收站中的会话数量。 */
  countTrashSessions(): number {
    return db.countTrashSessions()
  }

  /** 物理删除全部软删除会话（清空回收站），返回删除的会话数。删除后同步清理其附件文件。 */
  async purgeTrash(): Promise<number> {
    const deleted = db.listDeletedSessions()
    for (const s of deleted) {
      await deleteSessionAttachments(s.id)
    }
    const count = db.purgeTrash()
    if (count > 0) {
      log.info('清空回收站', { count })
      // file_change_log 行已由 FK 级联删除，此处回收孤儿撤销快照 blob
      void gcFileHistoryBlobs().catch((err) =>
        log.warn('清空回收站后快照 GC 失败', {
          error: err instanceof Error ? err.message : String(err)
        })
      )
    }
    return count
  }

  /** 物理删除删除时间超过 days 天的软删除会话（到期清理），返回删除的会话数。 */
  purgeExpiredDeletedSessions(days: number): number {
    const count = db.purgeExpiredDeletedSessions(days)
    if (count > 0) {
      log.info('清理到期软删除会话', { days, count })
      void gcFileHistoryBlobs().catch((err) =>
        log.warn('到期清理后快照 GC 失败', {
          error: err instanceof Error ? err.message : String(err)
        })
      )
    }
    return count
  }

  // ==================== 消息 CRUD ====================

  createMessage(params: CreateMessageParams): Message {
    return db.createMessage(params)
  }

  getMessage(id: number): Message | undefined {
    return db.getMessage(id)
  }

  listMessagesBySession(sessionId: string, options?: ListMessagesOptions): Message[] {
    return db.listMessagesBySession(sessionId, options)
  }

  updateMessage(id: number, params: UpdateMessageParams): Message {
    return db.updateMessage(id, params)
  }

  deleteMessage(id: number): void {
    db.deleteMessage(id)
  }

  deleteMessagesBySession(sessionId: string): void {
    db.deleteMessagesBySession(sessionId)
  }

  // ==================== 压缩 / 上下文 ====================

  compressSession(
    sessionId: string,
    upToIndex: number,
    summary: string,
    expectedVersion: number
  ): Session {
    return db.compressSession(sessionId, upToIndex, summary, expectedVersion)
  }

  getSessionContext(sessionId: string): SessionContext {
    return db.getSessionContext(sessionId)
  }

  // ==================== 全文搜索 ====================

  /** 全文搜索消息文本，返回命中列表（按消息 id 倒序）。 */
  searchMessages(query: string, options?: MessageSearchOptions): MessageSearchHit[] {
    return db.searchMessages(query, options)
  }

  // ==================== 长期记忆 ====================

  /** 全部记忆条目（按更新时间倒序）。 */
  listMemories(): Memory[] {
    return db.listMemories()
  }

  /** 新增记忆条目（手动添加）。 */
  addMemory(params: CreateMemoryParams): Memory {
    return db.addMemory(params)
  }

  /** 更新记忆条目。 */
  updateMemory(id: string, params: UpdateMemoryParams): Memory {
    return db.updateMemory(id, params)
  }

  /** 删除单条记忆。 */
  deleteMemory(id: string): void {
    db.deleteMemory(id)
  }

  /** 清空全部记忆，返回删除条数。 */
  deleteAllMemories(): number {
    return db.deleteAllMemories()
  }

  /** 记忆全文搜索（记忆管理页）。 */
  searchMemories(query: string, limit?: number): Memory[] {
    return db.searchMemories(query, limit)
  }

  // ==================== 会话导出 ====================

  /**
   * 导出会话为 Markdown / JSON / HTML：弹系统保存对话框选择路径后写入文件。
   * 返回保存路径；用户取消时返回 null。
   */
  async exportSession(sessionId: string, format: SessionExportFormat): Promise<string | null> {
    const session = db.getSession(sessionId)
    if (!session) throw new Error('会话不存在')
    const messages = db.listMessagesBySession(sessionId)
    const ext = format === 'markdown' ? 'md' : format === 'json' ? 'json' : 'html'
    const title =
      format === 'markdown'
        ? '导出会话为 Markdown'
        : format === 'json'
          ? '导出会话为 JSON'
          : '导出会话为单页 HTML（可分享）'
    const filters =
      format === 'markdown'
        ? [{ name: 'Markdown', extensions: ['md'] }]
        : format === 'json'
          ? [{ name: 'JSON', extensions: ['json'] }]
          : [{ name: 'HTML', extensions: ['html'] }]
    const { canceled, filePath } = await dialog.showSaveDialog({
      title,
      defaultPath: `${sanitizeFilename(session.title)}-${yyyymmdd()}.${ext}`,
      filters
    })
    if (canceled || !filePath) return null
    const content =
      format === 'markdown'
        ? sessionToMarkdown(session, messages)
        : format === 'html'
          ? sessionToHtml(session, messages, { appVersion: app.getVersion() })
          : JSON.stringify(
              {
                app: '桌面助手',
                appVersion: app.getVersion(),
                exportedAt: new Date().toISOString(),
                session,
                messages
              },
              null,
              2
            )
    await writeFile(filePath, content, 'utf-8')
    log.info('导出会话', { sessionId, format, filePath, messageCount: messages.length })
    return filePath
  }

  /**
   * 从 JSON 文件导入会话：导入为新会话（不改动任何既有会话）。
   *
   * 附件策略：导出文件只带 `file:` 相对引用，不内嵌图片二进制。
   *   - 源附件仍在本机 → 复制到新会话目录并改写引用（同机导入/重装后恢复可用）
   *   - 源附件已丢失（换机导入）→ 该图片降级为文字占位，并计入 missingImages
   * data URL 形式的内嵌图片会落盘到新会话目录。
   */
  async importSessionFromJsonFile(): Promise<SessionImportResult | null> {
    const { canceled, filePaths } = await dialog.showOpenDialog({
      title: '导入会话',
      properties: ['openFile'],
      filters: [{ name: 'JSON', extensions: ['json'] }]
    })
    if (canceled || filePaths.length === 0) return null
    const filePath = filePaths[0]

    const info = await stat(filePath)
    if (info.size > MAX_IMPORT_FILE_BYTES) {
      throw new Error('文件超过 100MB，无法导入（请确认是否选错了文件）')
    }

    let raw: unknown
    try {
      raw = JSON.parse(await readFile(filePath, 'utf-8'))
    } catch {
      throw new Error('文件内容不是合法的 JSON')
    }

    const data = parseSessionTransfer(raw)
    const sessionId = crypto.randomUUID()
    const workdir =
      resolveScopedWorkdir() ?? db.listWorkspaces()[0]?.workdir ?? resolveDefaultWorkdir()

    const prepared = await prepareImportedMessages(data.messages, sessionId)
    const session = db.importSession({
      id: sessionId,
      workdir,
      title: data.title,
      systemPrompt: data.systemPrompt,
      thinkingLevel: data.thinkingLevel,
      plan: data.plan,
      createdAt: data.createdAt,
      messages: prepared.messages
    })
    cacheSessionWorkdir(session.id, session.workdir)

    const warnings = [...data.warnings]
    if (prepared.missingImages > 0) {
      warnings.push(`${prepared.missingImages} 张图片在本机不存在，已替换为文字占位`)
    }
    log.info('导入会话', {
      sessionId: session.id,
      title: session.title,
      filePath,
      messageCount: prepared.messages.length,
      copiedImages: prepared.copiedImages,
      missingImages: prepared.missingImages
    })
    return {
      session,
      messageCount: prepared.messages.length,
      copiedImages: prepared.copiedImages,
      missingImages: prepared.missingImages,
      warnings
    }
  }

  // ==================== 设置项（JSON） ====================
  // 注意：模型配置与加密 key 不在此暴露，由 src/main/agent/model-config.ts
  // 直接使用 db 单例操作，避免渲染进程接触加密后的 key。

  getSetting<T = unknown>(key: SettingKey): T | undefined {
    return db.getSetting<T>(key)
  }

  /**
   * 批量读取设置项：一次 IPC + 一条 SQL 取回多个 key。
   * 渲染层冷启动加载设置时避免逐项 await 造成的多次跨进程往返。
   * 返回仅含「库中已存在」key 的映射，调用方按需对缺失项做默认值兜底。
   */
  getSettings(keys: SettingKey[]): Record<string, unknown> {
    return db.getSettings(keys)
  }

  setSetting(key: SettingKey, value: unknown): void {
    db.setSetting(key, value)
    // 广播设置变更到全部窗口：多窗口下各窗口的设置 store 需同步刷新
    //（如模型配置/权限/记忆开关变更后，其他工作区窗口立即生效）。
    rendererClient.settingsSync.settingChanged({ key, value })
  }

  deleteSetting(key: SettingKey): void {
    db.deleteSetting(key)
  }

  /** 设置变更审计记录（新的在前；「AI 修改记录」面板用）。 */
  listSettingRevisions(limit?: number): SettingRevision[] {
    return db.listSettingRevisions(limit)
  }

  /** 撤回一条修改：写回旧值并标记已撤回（写回走统一写入路径，主题等特殊键同样生效）。 */
  revertSettingRevision(id: string): { key: string } {
    const { key } = revertRevision(id)
    return { key }
  }

  // ==================== 用量统计 ====================

  /** 用量/Token 统计（近 N 天 / 全部）：汇总 + 按天趋势 + 按模型分布。 */
  getUsageStats(rangeDays?: UsageRangeDays): UsageStats {
    return db.getUsageStats(rangeDays ?? null)
  }

  // ==================== 工具方法 ====================

  getDbPath(): string {
    return db.getDbPath()
  }
}

// ==================== 导入辅助 ====================

/** 导入文件大小上限（100MB）：防止误选大文件把主进程内存打满。 */
const MAX_IMPORT_FILE_BYTES = 100 * 1024 * 1024

interface ImportStats {
  copiedImages: number
  missingImages: number
}

/**
 * 把导入消息里的图片引用落到新会话目录：
 * - `file:` 引用 → 源文件存在则复制（同机导入），否则降级为文字占位
 * - `data:` URL → 解码落盘为新附件（兼容内嵌图片的导出文件）
 * - 其余 content 原样保留
 */
async function prepareImportedMessages(
  rows: TransferMessage[],
  sessionId: string
): Promise<{ messages: TransferMessage[]; copiedImages: number; missingImages: number }> {
  const stats: ImportStats = { copiedImages: 0, missingImages: 0 }
  const messages: TransferMessage[] = []
  for (const row of rows) {
    messages.push({ ...row, content: await rewriteImages(row.content, sessionId, stats) })
  }
  return { messages, copiedImages: stats.copiedImages, missingImages: stats.missingImages }
}

async function rewriteImages(
  content: unknown,
  sessionId: string,
  stats: ImportStats
): Promise<unknown> {
  if (!Array.isArray(content)) return content
  const out: unknown[] = []
  for (const rawBlock of content) {
    const block = rawBlock as { type?: unknown; data?: unknown } | null
    if (!block || typeof block !== 'object' || block.type !== 'image') {
      out.push(rawBlock)
      continue
    }
    const data = typeof block.data === 'string' ? block.data : null
    if (!data) {
      out.push(rawBlock)
      continue
    }
    const dataUrl = /^data:([^;]+);base64,(.+)$/s.exec(data)
    if (dataUrl) {
      try {
        const key = await saveImageAttachment(sessionId, dataUrl[1], dataUrl[2])
        out.push({ ...block, data: toFileRef(key) })
        stats.copiedImages++
      } catch (err) {
        log.warn('导入内嵌图片失败', { error: err instanceof Error ? err.message : String(err) })
        out.push({ type: 'text', text: '[图片导入失败]' })
        stats.missingImages++
      }
      continue
    }
    if (isLocalFileRef(data)) {
      const key = fileRefToKey(data)
      try {
        if (!existsSync(join(attachmentRoot(), key))) throw new Error('附件文件不存在')
        const newKey = await copyAttachmentToSession(key, sessionId)
        out.push({ ...block, data: toFileRef(newKey) })
        stats.copiedImages++
      } catch {
        // 换机/清理后源附件已不在：保留可读性，用文字占位代替坏图
        out.push({ type: 'text', text: '[图片缺失：导入时未找到本地附件]' })
        stats.missingImages++
      }
      continue
    }
    out.push(rawBlock)
  }
  return out
}

// ==================== 导出辅助 ====================

/** 去除文件名中的非法字符，控制长度（空标题回退「会话」）。 */
function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 60)
  return cleaned || '会话'
}

/** 本地时区 yyyymmdd（导出默认文件名用）。 */
function yyyymmdd(): string {
  const d = new Date()
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}`
}

/** 时间戳格式化为「yyyy-MM-dd HH:mm」。 */
function formatDateTime(ts: number): string {
  const d = new Date(ts)
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/** 将会话渲染为 Markdown 文档（含元信息与全部消息）。 */
function sessionToMarkdown(session: Session, messages: Message[]): string {
  const roleLabel: Record<string, string> = {
    user: '用户',
    assistant: '助手',
    toolResult: '工具结果'
  }
  const lines: string[] = []
  lines.push(`# ${session.title}`, '')
  lines.push(
    `- 创建时间：${formatDateTime(session.createdAt)}`,
    `- 最后活动：${formatDateTime(session.lastActiveAt)}`,
    `- 消息数：${messages.length}`,
    '',
    '---',
    ''
  )
  for (const row of messages) {
    const header = `### ${roleLabel[row.role] ?? row.role} · ${formatDateTime(row.timestamp)}`
    lines.push(header, '')
    if (row.role === 'toolResult') {
      const body = extractMessageText(row.content) || '（无输出）'
      lines.push(`\`\`\`\n${body}\n\`\`\``, '')
      continue
    }
    const parts: string[] = []
    if (Array.isArray(row.content)) {
      for (const b of row.content as Record<string, unknown>[]) {
        if (!b || typeof b !== 'object') continue
        if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
        else if (b.type === 'thinking' && typeof b.thinking === 'string') {
          const quoted = (b.thinking as string)
            .split('\n')
            .map((l) => `> ${l}`)
            .join('\n')
          parts.push(`> 思考过程：\n${quoted}`)
        } else if (b.type === 'toolCall') {
          parts.push(
            `**工具调用：** \`${String(b.name ?? '')}\`\n\n\`\`\`json\n${JSON.stringify(b.args ?? {}, null, 2)}\n\`\`\``
          )
        }
      }
    } else if (typeof row.content === 'string') {
      parts.push(row.content)
    }
    lines.push(parts.length > 0 ? parts.join('\n\n') : '（空消息）', '')
  }
  return lines.join('\n')
}
