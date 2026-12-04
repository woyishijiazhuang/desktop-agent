import { runtimeMissingText, RUNTIME_LABELS, type RuntimeKind } from '@shared/runtime-env'
import { detectRuntimes } from '../../infra/runtime-env'
import { getSkillRequirements } from '../skills/skill-runtime'
import { toolOutcomeText, toolOutcomes } from './tool-outcome'

/** 命令中引用了某类运行时的特征（前置边界避免匹配到 python-docx 这类文件名中的词）。 */
const RUNTIME_COMMAND_PATTERNS: Record<RuntimeKind, RegExp> = {
  node: /(^|[\s;&|()])(node|npm|npx|pnpm|yarn)(\s|$)/,
  python: /(^|[\s;&|()])(python3?(\.\d+)?|pip3?|uv)(\s|$)/
}

/** 「命令不存在」的输出特征：bash / zsh / cmd / PowerShell 各一套措辞。 */
const COMMAND_NOT_FOUND =
  /command not found|: not found|不是内部或外部命令|无法将.*项识别为|无法识别.*cmdlet|No such file or directory/i

/**
 * 命令因「本机没有该运行时」失败时，生成追加到工具结果的提示；否则返回空串。
 *
 * 只在该运行时**确实未探测到**时触发，因此不会干扰「装了但报错」的正常排错路径。
 * 之所以要显式提示：模型看到 `command not found` 的默认反应是换写法重试，
 * 而缺运行时换任何写法都失败，最终把时间浪费在无意义的重试上。
 */
export async function runtimeMissingNote(params: {
  command: string
  output: string
  exitCode: number | null
}): Promise<string> {
  const { command, output, exitCode } = params
  // 127 = POSIX 命令未找到；Windows 下 PowerShell 的措辞各异，统一用文本特征兜住
  if (exitCode !== 127 && !COMMAND_NOT_FOUND.test(output)) return ''

  const referenced = (Object.keys(RUNTIME_COMMAND_PATTERNS) as RuntimeKind[]).filter((kind) =>
    RUNTIME_COMMAND_PATTERNS[kind].test(command)
  )
  if (referenced.length === 0) return ''

  const runtimes = await detectRuntimes()
  const missing = referenced.filter((kind) => !runtimes[kind].found)
  if (missing.length === 0) return ''

  const names = missing.map((k) => RUNTIME_LABELS[k]).join('、')
  return `\n\n${toolOutcomeText(
    toolOutcomes.runtimeMissing(
      `命令中的 ${names} 调用无法执行（本机缺少该运行时）。${runtimeMissingText(missing, process.platform)}`
    )
  )}`
}

/**
 * 技能依赖的运行时缺失时，生成「使用前须知」提示；否则返回空串。
 * 用于 read_skill / install_skill 的结果：让 Agent 在动手之前就知道这条路走不通，
 * 而不是照着 SKILL.md 执行一串命令后才以 command not found 收场。
 */
export async function skillRuntimeNote(skillId: string): Promise<string> {
  const requires = await getSkillRequirements(skillId)
  if (requires.length === 0) return ''
  const runtimes = await detectRuntimes()
  const missing = requires.filter((kind) => !runtimes[kind].found)
  if (missing.length === 0) return ''
  const names = missing.map((k) => RUNTIME_LABELS[k]).join('、')
  return `\n\n${toolOutcomeText(
    toolOutcomes.runtimeMissing(
      `该技能需要 ${names} 才能执行脚本（纯读说明不受影响）。${runtimeMissingText(missing, process.platform)}`
    )
  )}`
}
