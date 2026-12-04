import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { LocalFileInfo } from '@shared/artifacts'
import { mainClient } from '../utils/main-client'

/**
 * 产物卡片的信息缓存：路径 → stat 结果（null = 文件已不存在）。
 *
 * 产物候选来自消息内容（写文件记录 + 回复里的链接），同一条路径可能在多条消息里出现
 * （例如重试、后续消息再次引用同一份报告），所以按路径缓存而不是按消息缓存：
 * 一次 stat 之后各消息共用，滚动历史消息不会反复打 IPC。
 */
export const useArtifactStore = defineStore('artifact', () => {
  const infoByPath = ref(new Map<string, LocalFileInfo | null>())
  /** 正在批量查询的路径（避免同一路径同时发起多次请求）。 */
  const pending = new Set<string>()
  /** 「不存在」结论的时间戳：文件可能是流式过程中还没落盘，隔一会儿要重查。 */
  const missingAt = new Map<string, number>()
  /** 「不存在」结论的有效期（ms）。 */
  const MISSING_TTL = 5000

  /** 已缓存的产物信息（未查询过返回 undefined，已删除返回 null）。 */
  function get(path: string): LocalFileInfo | null | undefined {
    return infoByPath.value.get(path)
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
    for (const p of unknown) pending.add(p)
    try {
      const infos = await mainClient.app.inspectFiles(unknown)
      const known = new Map(infos.map((i) => [i.path, i]))
      const next = new Map(infoByPath.value)
      const stamped = Date.now()
      for (const p of unknown) {
        const info = known.get(p) ?? null
        next.set(p, info)
        if (info === null) missingAt.set(p, stamped)
        else missingAt.delete(p)
        pending.delete(p)
      }
      infoByPath.value = next
    } catch {
      // 查询失败不写缓存：下次渲染再试，避免把临时故障固化成「文件不存在」
      for (const p of unknown) pending.delete(p)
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

  return { infoByPath, get, ensure, invalidate }
})
