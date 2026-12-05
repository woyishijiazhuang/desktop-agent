/**
 * 产物（交付文件）的路径约定与识别（main / renderer 共用）。
 *
 * 背景：产物生成交给技能广场的脚本后，应用这一侧要负责「生成的东西能被找到、被交出」。
 * 约定很简单也很好解释——**交付物统一落在工作区的 `output/` 目录**，其余目录视为代码/资料，
 * 不做产物展示。于是「识别」退化成一个纯路径判断，不依赖模型自报或额外的登记表。
 *
 * 卡片来源两路互补：
 * - `write_file` / `edit_file` 的文件变更记录（原生写文件，一定有路径）；
 * - 回复里的 `[文件名](file:///…)` 链接（技能脚本跑出来的 docx/xlsx/pptx 只能这样暴露）。
 * 两路都过滤到 `output/` 下再合并去重，避免把源码改动也当成产物堆在消息里。
 */
import type { PreviewKind } from './preview'

/** 工作区产物目录名（约定：`<workdir>/output`）。 */
export const ARTIFACT_DIR_NAME = 'output'

/** 单条消息最多展示的产物卡片数（超出的仍可通过链接打开，只是不铺满消息）。 */
export const MAX_ARTIFACT_CARDS = 12

/** 路径归一：反斜杠转 `/`，去掉末尾分隔符（根目录除外）。 */
export function normalizeLocalPath(path: string): string {
  let out = path.replace(/\\/g, '/')
  while (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1)
  return out
}

/** Windows 风格路径（盘符或 UNC）大小写不敏感；POSIX 路径按原样比较。 */
function isWindowsStyle(path: string): boolean {
  return /^[a-zA-Z]:\//.test(path) || path.startsWith('//')
}

/**
 * 词法折叠 `.` / `..`（只用于「是否位于目录内」的比较，不改展示路径）。
 *
 * 必须先折叠再比前缀：`<workdir>/output/../../../.ssh/id_rsa` 按原串 startsWith
 * 会被判成产物，于是模型只要在回复里写这么一个 `file://` 链接，消息下方就会出现
 * 一张指向任意本地文件的产物卡片，点开即由主进程读取渲染。
 * 前导 `/`、`//`（UNC）单独保留，避免把根或主机名折叠掉。
 */
function collapseDotSegments(path: string): string {
  if (!path.includes('/.')) return path
  const prefix = path.startsWith('//') ? '//' : path.startsWith('/') ? '/' : ''
  const out: string[] = []
  for (const seg of path.slice(prefix.length).split('/')) {
    if (!seg || seg === '.') continue
    if (seg === '..') {
      out.pop()
      continue
    }
    out.push(seg)
  }
  return prefix + out.join('/')
}

/** 比较用的键：先折叠 `.`/`..`，Windows 风格统一小写，避免大小写差异导致重复卡片。 */
function comparable(path: string): string {
  const normalized = collapseDotSegments(normalizeLocalPath(path))
  return isWindowsStyle(normalized) ? normalized.toLowerCase() : normalized
}

/** 工作区产物目录（绝对路径）。workdir 为空时返回空串，调用方据此跳过。 */
export function outputDirOf(workdir: string | null | undefined): string {
  if (!workdir) return ''
  return `${normalizeLocalPath(workdir)}/${ARTIFACT_DIR_NAME}`
}

/** target 是否位于 dir 内部（含任意层子目录；dir 自身不算）。 */
export function isPathInside(target: string, dir: string): boolean {
  const t = comparable(target)
  const d = comparable(dir)
  if (!d || !t) return false
  if (t === d) return false
  return t.startsWith(d.endsWith('/') ? d : `${d}/`)
}

/** 是否是工作区产物（`<workdir>/output/` 下的文件）。 */
export function isArtifactPath(path: string, workdir: string | null | undefined): boolean {
  const dir = outputDirOf(workdir)
  return !!dir && isPathInside(path, dir)
}

/**
 * file:// URL → 本地绝对路径。
 * 非 file 协议或解析失败返回 null；Windows 盘符前的多余 `/` 去掉（`/C:/x` → `C:/x`）。
 */
export function localPathFromFileUrl(url: string): string | null {
  if (!/^file:\/\//i.test(url)) return null
  let path: string
  try {
    const parsed = new URL(url)
    // file://server/share（UNC）保留 host；file:///a 与 file://localhost/a 视为本机
    path =
      parsed.hostname && parsed.hostname !== 'localhost'
        ? `//${parsed.hostname}${parsed.pathname}`
        : parsed.pathname
    path = decodeURIComponent(path)
  } catch {
    // 未编码的空格等会让 URL 解析失败，退化为剥协议前缀
    try {
      path = decodeURIComponent(url.slice('file://'.length))
    } catch {
      return null
    }
  }
  if (/^\/[a-zA-Z]:\//.test(path)) path = path.slice(1)
  return path || null
}

/** Markdown 里的本地文件链接：`[文字](file:///…)` 与 `<file://…>`。 */
const MD_FILE_LINK = /\[[^\]]*\]\(\s*(file:\/\/[^)\s]+)\s*\)/gi
const ANGLE_FILE_LINK = /<(file:\/\/[^>\s]+)>/gi

/** 从 Markdown 文本中提取 file:// 链接的绝对路径（去重保序）。 */
export function extractFileLinkPaths(markdown: string): string[] {
  const out: string[] = []
  const seen = new Set<string>()
  const push = (url: string): void => {
    const path = localPathFromFileUrl(url)
    if (!path) return
    const key = comparable(path)
    if (seen.has(key)) return
    seen.add(key)
    out.push(normalizeLocalPath(path))
  }
  for (const re of [MD_FILE_LINK, ANGLE_FILE_LINK]) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(markdown)) !== null) push(m[1])
  }
  return out
}

/**
 * 合并候选产物：文件路径（写文件记录）+ 链接（回复里的 file://）。
 * 只保留 `<workdir>/output/` 下的，去重保序，最多 MAX_ARTIFACT_CARDS 条。
 */
export function collectArtifacts(input: {
  workdir?: string | null
  /** 已知文件路径或 file:// URL（来自工具的文件变更记录）。 */
  paths?: string[]
  /** 回复文本里的 file:// 链接（可直接传 URL）。 */
  links?: string[]
}): string[] {
  const workdir = input.workdir
  if (!workdir) return []
  const out: string[] = []
  const seen = new Set<string>()
  const push = (raw: string | null | undefined): void => {
    if (!raw) return
    const path = /^file:\/\//i.test(raw) ? localPathFromFileUrl(raw) : raw
    if (!path || !isArtifactPath(path, workdir)) return
    const key = comparable(path)
    if (seen.has(key)) return
    seen.add(key)
    out.push(normalizeLocalPath(path))
  }
  for (const p of input.paths ?? []) push(p)
  for (const link of input.links ?? []) push(link)
  return out.slice(0, MAX_ARTIFACT_CARDS)
}

/** 产物卡片上展示的文件信息（主进程 stat 后回填，链接失效的不会显示）。 */
export interface LocalFileInfo {
  /** 本地绝对路径（卡片点击时原样交给预览）。 */
  path: string
  name: string
  /** 是否仍存在且是普通文件（已删除的卡片直接不展示）。 */
  exists: boolean
  size: number
  kind: PreviewKind
  /** 修改时间（ms），用于「重新生成后刷新」判断。 */
  modifiedAt: number
}

/**
 * 两次 stat 结果在卡片看来是否等价。
 * 轮询同名产物时只比较展示相关字段（大小 / 类型 / 修改时间 / 名称），
 * 相等就不写回 store，避免每 4 秒让所有消息重新渲染。
 */
export function sameFileInfo(
  a: LocalFileInfo | null | undefined,
  b: LocalFileInfo | null | undefined
): boolean {
  if (a === b) return true
  if (!a || !b) return false
  return (
    a.exists === b.exists &&
    a.size === b.size &&
    a.kind === b.kind &&
    a.modifiedAt === b.modifiedAt &&
    a.name === b.name
  )
}

/**
 * 路径末段（文件名）：兼容 Windows 反斜杠；没有分隔符时原样返回。
 * 同一条规则散在工具摘要、卡片标题、会话文件清单三处，统一在这里。
 */
export function basenameOf(path: string): string {
  return path.split(/[\\/]/).pop() || path
}
