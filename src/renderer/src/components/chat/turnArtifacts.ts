import { collectArtifacts, extractFileLinkPaths } from '@shared/artifacts'

/**
 * 产物卡片的「按轮聚合」：一轮对话只在**结尾那条 assistant 消息**展示一次本轮产物。
 *
 * 为什么不再按「单条消息」各算各的（旧实现）：
 * 一轮里先 write_file 写了 `output/周报.docx`，末尾再总结一句并链接同一个文件——
 * 写文件那条消息下方一张产物卡、总结那条下方又一张，同一份交付物在屏幕出现两次，
 * 再叠上会话末尾的文件清单卡，就是用户看到的「三张文件卡片、两种样式」。
 *
 * 判据只依赖消息序列：轮边界 = 一条 user 消息；轮尾 = 该轮最后一条 assistant 消息
 * （简约模式下可折叠的中间步骤不算，因为它们必然带 product/文件改动，
 * 见 processGrouping.isFoldableContent 的「有产物链接不折叠」规则）。
 */

/** 参与聚合的最小行形状（LayoutItem 的子集）。 */
export interface TurnArtifactRow {
  id: string
  message: { role?: string; content?: unknown }
}

export interface TurnArtifactIndex {
  /** 行 id → 本轮产物路径；只包含「轮尾 assistant 行」，其余行查不到。 */
  pathsByTailId: Map<string, string[]>
  /** 全集（去重）：会话末尾的文件清单卡据此判断是否已被产物卡覆盖。 */
  allPaths: string[]
}

export interface TurnArtifactOptions {
  workdir: string | null | undefined
  /** toolCallId → 该次调用落盘的文件路径（来自文件变更记录）。 */
  changePath: (toolCallId: string) => string | undefined
}

/** 取一条消息里产生的候选路径：工具调用的落盘记录 + 正文里的 file:// 链接。 */
function pathsOfMessage(
  content: unknown,
  changePath: TurnArtifactOptions['changePath']
): { files: string[]; links: string[] } {
  const files: string[] = []
  const links: string[] = []
  if (!Array.isArray(content)) return { files, links }
  for (const raw of content as { type?: string; id?: string; text?: string }[]) {
    if (!raw || typeof raw !== 'object') continue
    if (raw.type === 'toolCall' && typeof raw.id === 'string') {
      const path = changePath(raw.id)
      if (path) files.push(path)
    } else if (raw.type === 'text' && typeof raw.text === 'string') {
      links.push(...extractFileLinkPaths(raw.text))
    }
  }
  return { files, links }
}

/**
 * 按「一轮」聚合产物，结果只挂到该轮最后一条 assistant 行上。
 * 产物仍走 collectArtifacts 的统一口径（只保留 workdir/output/ 下、去重、限量）。
 */
export function indexTurnArtifacts(
  rows: TurnArtifactRow[],
  opts: TurnArtifactOptions
): TurnArtifactIndex {
  const pathsByTailId = new Map<string, string[]>()
  const all: string[] = []

  let tailId: string | null = null
  let files: string[] = []
  let links: string[] = []

  const flush = (): void => {
    if (tailId) {
      const paths = collectArtifacts({ workdir: opts.workdir, paths: files, links })
      if (paths.length > 0) {
        pathsByTailId.set(tailId, paths)
        for (const p of paths) if (!all.includes(p)) all.push(p)
      }
    }
    tailId = null
    files = []
    links = []
  }

  for (const row of rows) {
    const role = row.message.role
    if (role === 'user') {
      flush()
      continue
    }
    if (role !== 'assistant') continue
    tailId = row.id
    const part = pathsOfMessage(row.message.content, opts.changePath)
    files.push(...part.files)
    links.push(...part.links)
  }
  flush()

  return { pathsByTailId, allPaths: all }
}
