import { basenameOf } from '@shared/artifacts'

/**
 * 会话文件统计的纯函数：把「一次工具调用一条」的文件变更记录收敛成「一个文件一条」。
 *
 * 与 UI 解耦的原因：合并规则（新建取首次、次数累加、大小/状态/时间取最新、按最近变更倒序）
 * 决定了收尾统计卡的全部展示，多一条少一条都会让用户看到的清单与实际改动不符，
 * 因此单独成文件并由单测锁定，而不是散在 store 的派生里。
 */

/** 文件变更记录的最小形状（FileChangeItem 的子集，测试里可直接构造）。 */
export interface FileChangeLike {
  path: string
  /** 本次记录是否为「新建」（写入前文件不存在）。 */
  created: boolean
  /** 落盘后的字节数。 */
  bytes: number
  /** 记录时间（ms）。 */
  createdAt: number
  /** applied 生效中 / undone 已撤销 / superseded 已作废 / failed 失败 / skipped 不可撤销。 */
  status: 'applied' | 'undone' | 'superseded' | 'failed' | 'skipped'
}

/** 会话内的一个文件（同路径多条记录合并后）。 */
export interface SessionFileEntry {
  path: string
  name: string
  /** 本会话是否新建。 */
  created: boolean
  /** 写入 / 编辑次数。 */
  changes: number
  /** 最新一次落盘后的字节数。 */
  bytes: number
  /** 最近一次变更时间（ms）。 */
  lastAt: number
  /** 最新一条记录的状态。 */
  status: FileChangeLike['status']
}

/**
 * 一条记录是否算「新建」：写入前文件不存在，且不是被跳过快照的（skipped 时
 * beforeHash 为 null 也可能只是读原文件失败，不能据此断定文件不存在）。
 */
function isNewFile(item: FileChangeLike): boolean {
  return item.created && item.status !== 'skipped'
}

/**
 * 按路径聚合变更记录（输入顺序无关，按 createdAt 判定先后）。
 * 同名文件的多次写入合并为一条：新建取最早一条记录、次数累加、
 * 大小/状态/时间取最新一条；结果按最近变更时间倒序。
 *
 * 不能依赖迭代顺序：store 里的 Map 按「到达顺序」写入，增量推送可能先于
 * 全量加载到达，旧记录会排在后面。
 */
export function aggregateSessionFiles(items: Iterable<FileChangeLike>): SessionFileEntry[] {
  const byPath = new Map<string, SessionFileEntry>()
  for (const item of items) {
    const prev = byPath.get(item.path)
    if (!prev) {
      byPath.set(item.path, {
        path: item.path,
        name: basenameOf(item.path),
        created: isNewFile(item),
        changes: 1,
        bytes: item.bytes,
        lastAt: item.createdAt,
        status: item.status
      })
      continue
    }
    // 更早的记录 → 修正「新建」判定（首次写入才算新建），其余字段仍是新记录说了算
    if (item.createdAt < prev.lastAt) prev.created = isNewFile(item)
    prev.changes += 1
    if (item.createdAt >= prev.lastAt) {
      prev.bytes = item.bytes
      prev.status = item.status
      prev.lastAt = item.createdAt
    }
  }
  return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt)
}
