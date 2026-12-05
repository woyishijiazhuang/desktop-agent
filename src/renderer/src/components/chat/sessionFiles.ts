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
 * 按路径聚合变更记录（输入顺序即记录先后，通常是 logId 升序）。
 * 同名文件的多次写入合并为一条：新建取首次记录、次数累加、其余字段取最新；
 * 结果按最近变更时间倒序，最近动过的排前面。
 */
export function aggregateSessionFiles(items: Iterable<FileChangeLike>): SessionFileEntry[] {
  const byPath = new Map<string, SessionFileEntry>()
  for (const item of items) {
    const prev = byPath.get(item.path)
    if (!prev) {
      byPath.set(item.path, {
        path: item.path,
        name: item.path.split(/[\\/]/).pop() || item.path,
        created: item.created,
        changes: 1,
        bytes: item.bytes,
        lastAt: item.createdAt,
        status: item.status
      })
      continue
    }
    prev.changes += 1
    prev.bytes = item.bytes
    prev.lastAt = item.createdAt
    prev.status = item.status
  }
  return [...byPath.values()].sort((a, b) => b.lastAt - a.lastAt)
}
