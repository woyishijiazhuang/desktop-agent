import { defineStore } from 'pinia'
import { ref } from 'vue'
import { mainClient } from '../utils/main-client'
import type { FileChangeItem, RevertResult, UndoResult } from '@main/infra/file-history'
import { aggregateSessionFiles, type SessionFileEntry } from '../components/chat/sessionFiles'

/** 会话文件统计项（会话结束时的文件清单卡消费）。 */
export type { SessionFileEntry }

/**
 * 消息级「回退到此处」的目标：把 logId 及其后的改动整体退回，
 * files/changes 供确认框说明影响面（文件数 / 记录条数）。
 */
export interface RevertTarget {
  logId: number
  files: number
  changes: number
}

/**
 * 文件变更历史状态（按会话）：write_file / edit_file 工具卡片「撤销」按钮的状态源。
 * 会话消息区挂载时经 listSessionChanges 拉一次全量（跨重启状态准确），
 * 之后 onFileChanges 推送增量合并（新记录登记 / 撤销后状态翻转）。
 */
/** 空结果共享引用：调用方只读取，避免每次分配新数组。 */
const EMPTY_APPLIED: FileChangeItem[] = []

export const useFileHistoryStore = defineStore('fileHistory', () => {
  /** sessionId → (toolCallId → 变更项)。 */
  const bySession = ref(new Map<string, Map<string, FileChangeItem>>())
  /** 已拉取过全量的会话（推送先到时也直接合并，不阻塞）。 */
  const loaded = new Set<string>()
  /**
   * 变更版本号：每次合并/翻转自增。
   * listApplied 的结果被消息区按用户提问逐条消费（回退目标），流式期间每 token 都会
   * 重新求值——没有版本号就得每次 filter+sort 整张表，一次回答下来是几十万次排序。
   */
  const version = ref(0)
  let appliedCacheVersion = -1
  const appliedCache = new Map<string, FileChangeItem[]>()

  /** 合并变更项（推送与全量共用；同 toolCallId 后到覆盖）。 */
  function applyChanges(sessionId: string, items: FileChangeItem[]): void {
    if (!sessionId || items.length === 0) return
    let m = bySession.value.get(sessionId)
    if (!m) {
      m = new Map()
      bySession.value.set(sessionId, m)
    }
    for (const item of items) {
      if (item.toolCallId) m.set(item.toolCallId, item)
    }
    version.value++
  }

  /** 会话消息区挂载/切换时调用：拉一次该会话的变更全量（每会话仅一次，失败允许重试）。 */
  async function ensureSessionLoaded(sessionId: string): Promise<void> {
    if (!sessionId || loaded.has(sessionId)) return
    loaded.add(sessionId)
    try {
      applyChanges(sessionId, await mainClient.fileHistory.listSessionChanges(sessionId))
    } catch {
      loaded.delete(sessionId)
    }
  }

  /** 工具卡片查询：该 toolCall 的变更项（无记录 = 未落盘/未记录，无撤销按钮）。 */
  function getItem(
    sessionId: string | null | undefined,
    toolCallId: string
  ): FileChangeItem | undefined {
    if (!sessionId) return undefined
    return bySession.value.get(sessionId)?.get(toolCallId)
  }

  /**
   * 该会话仍可回退（status='applied'）的变更，按 logId 升序（= 时间顺序）。
   * 供消息级「回退到此处」换算目标：取 createdAt 不早于消息时间戳的最早一条的 logId，
   * 即包含 task 子代理按宿主会话记录、未出现在工具卡片上的写入。
   */
  function listApplied(sessionId: string): FileChangeItem[] {
    const m = bySession.value.get(sessionId)
    if (!m) return EMPTY_APPLIED
    if (appliedCacheVersion !== version.value) {
      appliedCache.clear()
      appliedCacheVersion = version.value
    }
    const hit = appliedCache.get(sessionId)
    if (hit) return hit
    const items = [...m.values()]
      .filter((i) => i.status === 'applied')
      .sort((a, b) => a.logId - b.logId)
    appliedCache.set(sessionId, items)
    return items
  }

  /**
   * 按消息时间戳换算「回退到此处」的目标：返回 null 表示该消息之后没有可回退的改动。
   */
  function resolveRevertTarget(
    sessionId: string | null | undefined,
    messageTimestamp: number | undefined
  ): RevertTarget | null {
    if (!sessionId || !messageTimestamp) return null
    const m = resolveRevertTargets(sessionId, [{ key: 'k', timestamp: messageTimestamp }])
    return m.get('k') ?? null
  }

  /**
   * 批量换算「回退到此处」目标（消息区每个提问一条）。
   * 一次取 applied 列表、每个提问只扫一遍，避免 U 个提问各做一次 filter+sort。
   * 返回 key → target，无改动的提问不出现在结果里（= 不显示回退入口）。
   */
  function resolveRevertTargets(
    sessionId: string | null | undefined,
    anchors: { key: string; timestamp: number }[]
  ): Map<string, RevertTarget> {
    const out = new Map<string, RevertTarget>()
    if (!sessionId || anchors.length === 0) return out
    const applied = listApplied(sessionId)
    if (applied.length === 0) return out
    // applied 已按 logId 升序；logId 记录的是落盘顺序，与 createdAt 同向。
    // 对每个提问取「不早于该消息时间戳」的第一条作为回退点，并统计其后的影响面。
    for (const a of anchors) {
      let first: FileChangeItem | null = null
      const files = new Set<string>()
      let changes = 0
      for (const i of applied) {
        if (i.createdAt < a.timestamp) continue
        if (!first) first = i
        files.add(i.path)
        changes++
      }
      if (!first) continue
      out.set(a.key, { logId: first.logId, files: files.size, changes })
    }
    return out
  }

  /**
   * 该条改动之后、同一文件上仍可回退（applied）的改动条数。
   * >0 表示撤销会连带把该文件整体回退到这条之前（后端 undo 的级联行为），供确认框说明影响面。
   */
  function countLaterApplied(sessionId: string, item: FileChangeItem): number {
    const m = bySession.value.get(sessionId)
    if (!m) return 0
    let n = 0
    for (const i of m.values()) {
      if (i.status === 'applied' && i.path === item.path && i.logId > item.logId) n++
    }
    return n
  }

  /** 撤销单条改动（工具卡片按钮）：结果经 onFileChanges 推送回填状态。 */
  function undo(logId: number, sessionId: string): Promise<UndoResult> {
    return mainClient.fileHistory.undo(logId, sessionId)
  }

  /** 回退到某条记录之前（消息级入口）：该条及其后的本会话文件改动一并退回。 */
  function revertTo(sessionId: string, logId: number): Promise<RevertResult> {
    return mainClient.fileHistory.revertTo(sessionId, logId)
  }

  /** 撤销本会话全部文件改动（会话菜单入口）。 */
  function undoSession(sessionId: string): Promise<RevertResult> {
    return mainClient.fileHistory.undoSession(sessionId)
  }

  /**
   * 本会话按「文件」聚合的变更清单（会话文件统计卡的数据源）。
   * 合并规则见 sessionFiles.ts 的 aggregateSessionFiles（纯函数、有单测）。
   */
  function listFiles(sessionId: string | null | undefined): SessionFileEntry[] {
    if (!sessionId) return []
    const m = bySession.value.get(sessionId)
    if (!m) return []
    return aggregateSessionFiles(m.values())
  }

  return {
    bySession,
    applyChanges,
    ensureSessionLoaded,
    getItem,
    countLaterApplied,
    version,
    listApplied,
    listFiles,
    resolveRevertTarget,
    resolveRevertTargets,
    undo,
    revertTo,
    undoSession
  }
})
