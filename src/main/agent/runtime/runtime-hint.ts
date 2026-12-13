import { runtimeMissingText, RUNTIME_LABELS, type RuntimeKind } from '@shared/runtime-env'
import { detectRuntimes } from '../../infra/runtime-env'
import { getSkillRequirements } from '../skills/skill-runtime'
import { toolOutcomeText, toolOutcomes } from './tool-outcome'

/** 命令中引用了某类运行时的特征（前置边界避免匹配到 python-docx 这类文件名中的词）。 */
const RUNTIME_COMMAND_PATTERNS: Record<RuntimeKind, RegExp> = {
  node: /(^|[\s;&|()])(node|npm|npx|pnpm|yarn)(\s|$)/,
  python: /(^|[\s;&|()])(python3?(\.\d+)?|pip3?|uv)(\s|$)/
}

/**
 * 「命令不存在」的输出特征：bash / zsh / cmd / PowerShell 各一套措辞。
 * 除本地化文案外额外匹配 PowerShell 的异常类型名 —— 中文 Windows 上错误流可能不是
 * UTF-8（实测输出乱码），只靠「无法将…识别为」会漏判；`CommandNotFoundException`
 * 这类 ASCII 标识不受编码影响。
 */
const COMMAND_NOT_FOUND =
  /command not found|: not found|不是内部或外部命令|无法将.*项识别为|无法识别.*cmdlet|No such file or directory|CommandNotFoundException|is not recognized as (?:the )?name of a cmdlet|python was not found|python 未找到/i

/** Windows 命令缺失的退出码特征：cmd 的 9009 经 POSIX shell 截断为 49（9009 & 0xFF）。 */
const WINDOWS_COMMAND_NOT_FOUND_EXIT = 49

/** 是否是「命令本身没找到」（而不是命令跑了但报错）。 */
function isCommandMissing(exitCode: number | null, output: string): boolean {
  if (exitCode === 127) return true
  if (process.platform === 'win32' && exitCode === WINDOWS_COMMAND_NOT_FOUND_EXIT) return true
  return COMMAND_NOT_FOUND.test(output)
}

/**
 * 命令因「本机没有该运行时」失败时，生成追加到工具结果的提示；否则返回空串。
 *
 * 只在该运行时**确实未探测到**时触发，因此不会干扰「装了但报错」的正常排错路径。
 * 之所以要显式提示：模型看到 `command not found` 的默认反应是换写法重试，
 * 而缺运行时换任何写法都失败，最终把时间浪费在无意义的重试上。
 *
 * 例外：运行时已安装、只是命令别名不可用（Windows 的 python3 商店占位程序）时，
 * 也给出「改用哪个命令」的提示 —— 否则同样会陷入换写法重试。
 */
export async function runtimeMissingNote(params: {
  command: string
  output: string
  exitCode: number | null
}): Promise<string> {
  const { command, output, exitCode } = params
  // 127 = POSIX 命令未找到；Windows 下 PowerShell 的措辞各异，统一用文本特征兜住
  if (!isCommandMissing(exitCode, output)) return ''

  const referenced = (Object.keys(RUNTIME_COMMAND_PATTERNS) as RuntimeKind[]).filter((kind) =>
    RUNTIME_COMMAND_PATTERNS[kind].test(command)
  )
  if (referenced.length === 0) return ''

  const runtimes = await detectRuntimes()
  const missing = referenced.filter((kind) => !runtimes[kind].found)
  if (missing.length === 0) {
    return installedButAliasMissingNote(command, runtimes)
  }

  const names = missing.map((k) => RUNTIME_LABELS[k]).join('、')
  return `\n\n${toolOutcomeText(
    toolOutcomes.runtimeMissing(
      `命令中的 ${names} 调用无法执行（本机缺少该运行时）。${runtimeMissingText(missing, process.platform)}`
    )
  )}`
}

/**
 * 运行时已安装、但命令名不可用时的提示（返回空串表示无需提示）。
 *
 * Windows 上最常见的是 python3：`%LOCALAPPDATA%\Microsoft\WindowsApps\python3.exe` 是
 * 应用商店占位程序，存在但执行失败（Git Bash 下退出码 49 = 9009 截断），而真正的
 * python.exe / py.exe 是好的。这种情况按「缺运行时」提示会误导用户去重装；
 * 应该直接告诉 Agent 改用哪个可执行文件。
 */
function installedButAliasMissingNote(
  command: string,
  runtimes: Awaited<ReturnType<typeof detectRuntimes>>
): string {
  if (process.platform !== 'win32') return ''
  if (!/(^|[\s;&|()])python3(?:\.\d+)?(\s|$)/.test(command)) return ''
  const py = runtimes.python
  if (!py.found || !py.command) return ''
  const bin = py.command.replace(/\\/g, '/')
  if (/python3(?:\.\d+)?\.exe$/i.test(bin)) return ''
  const suggested = /(?:^|\/)python\.exe$/i.test(bin)
    ? 'python'
    : /(?:^|\/)py\.exe$/i.test(bin)
      ? 'py'
      : bin
  return (
    `\n\n本机 Python 已安装（${bin}${py.version ? `，${py.version}` : ''}），` +
    `但 python3 命令不可用（Windows 上常见为应用商店占位程序）。` +
    `请改用 ${suggested} 或直接使用上述绝对路径，不要继续重试 python3。`
  )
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
