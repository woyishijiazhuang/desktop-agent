import { detectSkillRuntimes, type RuntimeEnvReport, type RuntimeKind } from '@shared/runtime-env'
import { detectRuntimes } from '../../infra/runtime-env'
import { listInstalledSkills, listSkillFiles, readSkillFile } from './skills-store'
import { createLogger } from '../../utils/log'

const log = createLogger('skill-runtime')

/** 单技能扫描上限：技能包平台规范最多 300 个文件，这里再收紧（只为一个依赖判断扫全包不划算）。 */
const MAX_SCAN_FILES = 80
/** 依赖推断结果的缓存时长：技能目录变更由安装/卸载显式失效，这里只兜住手改文件的情况。 */
const CACHE_TTL_MS = 30_000

/** 扫描时忽略的路径段（依赖树 / 版本库元数据，噪音大且体量大）。 */
const IGNORED_SEGMENTS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', 'dist'])

const cache = new Map<string, { at: number; requires: RuntimeKind[] }>()

/**
 * 读取某个技能需要的运行时（按技能目录内容推断，带缓存）。
 * 失败一律视为「无依赖」：技能依赖判断是提示性能力，不能因为它让 read_skill / 设置页报错。
 */
export async function getSkillRequirements(id: string): Promise<RuntimeKind[]> {
  const hit = cache.get(id)
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.requires
  try {
    const all = await listSkillFiles(id)
    const paths = all.filter((p) => !p.split('/').some((seg) => IGNORED_SEGMENTS.has(seg)))
    const files: { path: string; text?: string }[] = []
    for (const path of paths.slice(0, MAX_SCAN_FILES)) {
      // 大二进制（图片/字体/压缩包）读失败即跳过，路径仍参与扩展名判断
      let text: string | undefined
      try {
        text = await readSkillFile(id, path)
      } catch {
        text = undefined
      }
      files.push({ path, text })
    }
    const requires = detectSkillRuntimes(files)
    cache.set(id, { at: Date.now(), requires })
    return requires
  } catch (err) {
    log.debug('技能依赖推断失败（按无依赖处理）', {
      id,
      error: err instanceof Error ? err.message : String(err)
    })
    cache.set(id, { at: Date.now(), requires: [] })
    return []
  }
}

/** 失效缓存：技能安装 / 卸载 / 启用状态变化后调用，保证下次读取反映最新目录内容。 */
export function invalidateSkillRequirements(id?: string): void {
  if (id) cache.delete(id)
  else cache.clear()
}

/**
 * 拼装运行环境总报告：运行时探测结果 + 每个已安装技能的依赖与缺失项。
 * 放在技能域而非 infra：infra 只负责「探测」，不该反过来依赖技能清单。
 */
export async function buildRuntimeEnvReport(force = false): Promise<RuntimeEnvReport> {
  const runtimes = await detectRuntimes(force)
  const skills = await Promise.all(
    listInstalledSkills().map(async (s) => {
      const requires = await getSkillRequirements(s.id)
      return {
        id: s.id,
        name: s.name,
        requires,
        missing: requires.filter((kind) => !runtimes[kind].found)
      }
    })
  )
  return { checkedAt: Date.now(), runtimes, skills }
}
