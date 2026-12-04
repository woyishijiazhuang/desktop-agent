import { defineStore } from 'pinia'
import { ref } from 'vue'
import { sameFileInfo, type LocalFileInfo } from '@shared/artifacts'
import { mainClient } from '../utils/main-client'

/**
 * 产物卡片的信息缓存：路径 → stat 结果（null = 文件已不存在）。
 *
 * 产物候选来自消息内容（写文件记录 + 回复里的链接），同一条路径可能在多条消息里出现
 * （例如重试、后续消息再次引用同一份报告），所以按路径缓存而不是按消息缓存：
 * 一次 stat 之后各消息共用，滚动历史消息不会反复打 IPC。
 *
 * 再看一层「同名重新生成」：技能脚本常原地覆盖 output/ 里的文件（改名反而少见），
 * 卡片只在首次渲染时 stat 一次，尺寸 / 类型就会停在旧值。这里给正在展示的路径挂一个
 * 共享轮询器（4s，窗口不可见时跳过），有变化才写回缓存——每张卡片各自起 timer 会造成
 * 同一路径重复 IPC，故按路径引用计数合并成一个。
 */
export const useArtifactStore = defineStore('artifact', () => {
  const infoByPath = ref(new Map<string, LocalFileInfo | null>())
  /** 正在批量查询的路径（避免同一路径同时发起多次请求）。 */
  const pending = new Set<string>()
  /** 「不存在」结论的时间戳：文件可能是流式过程中还没落盘，隔一会儿要重查。 */
  const missingAt = new Map<string, number>()
  /** 「不存在」结论的有效期（ms）。 */
  const MISSING_TTL = 5000
  /** 产物轮询间隔（ms）。 */
  const WATCH_INTERVAL = 4000
  /** 单次 inspectFiles 上限（与主进程一致）。 */
  const MAX_INSPECT = 50

  /** 已缓存产物信息（未查询过返回 undefined，已删除返回 null）。 */
  function get(path: string): LocalFileInfo | null | undefined {
    return infoByPath.value.get(path)
  }

  /**
   * 批量 stat 并写回缓存；成功查询的路径会刷新「不存在」时间戳。
   * `force` 用于轮询：已有缓存也要重新 stat，否则名字没变但内容变了永远看不到。
   */
  async function statInto(paths: string[]): Promise<void> {
    const unknown = paths.filter((p) => !pending.has(p))
    if (unknown.length === 0) return
    for (const p of unknown) pending.add(p)
    try {
      const infos = await mainClient.app.inspectFiles(unknown)
      const known = new Map(infos.map((i) => [i.path, i]))
      const next = new Map(infoByPath.value)
      const stamped = Date.now()
      let changed = false
      for (const p of unknown) {
        const info = known.get(p) ?? null
        if (!sameFileInfo(next.get(p), info)) {
          next.set(p, info)
          changed = true
        }
        if (info === null) missingAt.set(p, stamped)
        else missingAt.delete(p)
        pending.delete(p)
      }
      // 无变化不替换 Map：保持引用稳定，避免整棵消息树因轮询重渲染
      if (changed) infoByPath.value = next
    } catch {
      // 查询失败不写缓存：下次渲染再试，避免把临时故障固化成「文件不存在」
      for (const p of unknown) pending.delete(p)
    }
  }

  /** 确保这批路径都已查询过；只对未缓存（或「不存在」结论已过期）的路径发起批量 IPC。 */
  async function ensure(paths: string[]): Promise<void> {
    const now = Date.now()
    const unknown = paths.filter((p) => {
      if (pending.has(p)) return false
      if (!infoByPath.value.has(p)) return true
      if (infoByPath.value.get(p) !== null) return false
      // 流式过程中链接可能先于文件落盘出现，过期的「不存在」需要重查
      return now - (missingAt.get(p) ?? 0) > MISSING_TTL
    })
    if (unknown.length === 0) return
    await statInto(unknown)
  }

  /** 强制重新 stat 一批路径（文件被覆盖 / 预览面板刷新后调用）。 */
  async function refresh(paths: string[]): Promise<void> {
    if (paths.length === 0) return
    await statInto(paths.slice(0, MAX_INSPECT))
  }

  // ==================== 共享轮询器 ====================

  /** 路径 → 引用数（多条消息可能展示同一份产物）。 */
  const watched = new Map<string, number>()
  let timer: ReturnType<typeof setInterval> | null = null
  let visibilityBound = false

  function tick(): void {
    if (watched.size === 0) return
    // 窗口最小化 / 被遮挡时不做无意义 IO；回到前台由 visibilitychange 立即补一次
    if (document.visibilityState !== 'visible') return
    void refresh([...watched.keys()])
  }

  function syncTimer(): void {
    if (watched.size > 0 && timer === null) {
      timer = setInterval(tick, WATCH_INTERVAL)
    } else if (watched.size === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }

  function onVisibilityChange(): void {
    if (document.visibilityState === 'visible' && watched.size > 0) {
      void refresh([...watched.keys()])
    }
  }

  /**
   * 开始监视一批产物路径（引用计数）；返回的函数用于停止。
   * 组件卸载必须调用，否则 timer 会一直空转。
   */
  function watchPaths(paths: string[]): () => void {
    if (!visibilityBound) {
      document.addEventListener('visibilitychange', onVisibilityChange)
      visibilityBound = true
    }
    for (const p of paths) watched.set(p, (watched.get(p) ?? 0) + 1)
    syncTimer()
    let stopped = false
    return () => {
      if (stopped) return
      stopped = true
      for (const p of paths) {
        const left = (watched.get(p) ?? 0) - 1
        if (left > 0) watched.set(p, left)
        else watched.delete(p)
      }
      syncTimer()
    }
  }

  /** 丢弃缓存（产物被重新生成、删除了文件之后调用；不传则清空）。 */
  function invalidate(path?: string): void {
    if (!path) {
      infoByPath.value = new Map()
      missingAt.clear()
      return
    }
    const next = new Map(infoByPath.value)
    next.delete(path)
    missingAt.delete(path)
    infoByPath.value = next
  }

  return { infoByPath, get, ensure, refresh, watchPaths, invalidate }
})
