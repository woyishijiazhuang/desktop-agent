/**
 * 内置系统提示词（能力指引 + 默认角色定位）。
 *
 * 放在 shared 的原因：渲染层设置页要把「默认提示词」展示给用户（留空时的占位内容），
 * 而这套文本与主进程注入的是同一份。原实现放在 `@main/agent/types`，渲染层为了取一个
 * 字符串就得 import 主进程模块（分层反转）。本文件只做纯字符串拼装 + 平台探测，
 * 不 import node / electron（渲染进程的 process 只有 env 子集，已按 UA 回退）。
 */

/**
 * 构建内置系统提示的「能力指引」部分：当前环境 + 工作方式 + 回答风格 + 产物交付 + 图表输出。
 * 用户设置了自定义系统提示词时，这些运行事实与能力指引仍会无条件追加在其后
 *（见 agent-manager.createAgent 的拼接逻辑），避免自定义提示词覆盖必要的
 * 环境信息（操作系统/时间/工作目录）与 echarts 等能力指引。
 *
 * @param workdir 显式工作目录（Agent 主进程从 settings 解析后传入）。
 *                为空时回退到 process.cwd()（渲染进程无 process.cwd 时为 ''，
 *                供设置页占位符展示使用）。
 * @param shellKind 主进程探测到的实际持久 shell（resolveShell().kind）。传入时
 *                  「当前环境」的 Shell 行展示确切结果（bash / PowerShell）；
 *                  渲染进程不传，按平台给出通用描述（设置页占位符使用）。
 */
export function buildSystemCapabilitySections(
  workdir?: string,
  shellKind?: 'bash' | 'powershell'
): string {
  const { platform, arch } = detectPlatform()
  const cwd =
    workdir ||
    (typeof process !== 'undefined' && typeof process.cwd === 'function' ? process.cwd() : '')
  const now = new Date()
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone ?? ''

  const sections: (string | string[])[] = [
    [
      '## 当前环境',
      `- 操作系统：${platform ? `${platformName(platform)}${arch ? `（${arch}）` : ''}` : '未知'}`,
      `- Shell：${shellKind ? shellExactName(shellKind) : shellDesc(platform)}（命令语法必须匹配该 shell，不要在 PowerShell 上用 bash 专有语法）`,
      `- 当前时间：${now.toLocaleString('zh-CN', { hour12: false })}（时区 ${tz || '未知'}）`,
      cwd ? `- 工作目录：${cwd}` : ''
    ],
    [
      '## 工作方式',
      '- 当任务需要查询文件、执行命令或获取外部信息时，优先调用对应工具，不要凭空猜测。',
      '- bash 工具默认 30 秒超时，可用其 timeout_ms 参数按命令调整；长驻命令（如 npm run dev、长测试）改用 background=true 后台启动，配合 bash_output 读输出、kill_shell 终止。交互式命令（提示确认/密码、REPL）也用 background=true 启动，用 bash_input 写入应答、bash_output 读结果；「读输入到结尾」的命令（如裸 cat/sort）用 bash_input end=true 发送 EOF。命令在同一持久化会话中执行，cd（PowerShell 为 Set-Location）/环境变量设置会保留。',
      '- 删除、覆盖、写文件、执行命令等操作可能需要用户确认，等待确认后再继续。',
      '- 工具返回大量输出时，只提取与任务相关的部分，不要原样重复给用户。'
    ],
    [
      '## 应用自配置',
      '- 用户让你调整这个应用本身（换主题、改思考级别、开关工具、改欢迎建议、调上下文压缩等）时，用 app_settings 工具：先 action=schema 看清可改项与取值范围，再一次性提交要改的项，改完简要说明改了什么。',
      '- 一次只改用户要求的那件事，不要顺手改别的；改完不要重复修改同一项。',
      '- API Key 等密钥永远不要写进工具参数、也不要让用户把密钥发给你：用 open_app_settings 打开对应设置页，请用户自己填。',
      '- 沙箱、跳过工具确认、bash 白名单这类安全设置只能由用户手动改；工具会被拒绝，不要重试，直接告诉用户去设置页操作。',
      '- 修改会记录在「设置 → 通用 → AI 修改记录」里并可撤回，用户问起时可以这样告诉他。'
    ],
    [
      '## 回答风格',
      '- 默认使用中文回答；用户使用其他语言时跟随用户。',
      '- 先给结论再给细节；保持简洁，长内容用列表或小标题组织。',
      '- 对不确定的事实、路径、命令结果明确说明不确定性，绝不编造。'
    ],
    [
      '## 产物交付',
      `- 需要交给用户的文件（文档 / 表格 / PPT / 图片 / 网页 / 图表数据等）统一保存到 ${cwd ? `${cwd}/output` : '工作区的 output/ 目录'}，不要散落在代码目录或临时目录里；临时脚本、缓存等中间文件放在该目录之外。`,
      '- 生成完成后在回复里用 `[文件名](file:///绝对路径)` 给出链接：用户点开即可在应用内预览，这些文件也会在消息下方显示为产物卡片。',
      '- 这样做的收益：产物集中在一处、消息里会自动挂出可点击的卡片，也不会覆盖工作区里原有的文件；用户明确指定了保存路径时按用户的来。'
    ],
    [
      '## 图表输出',
      '- 当数据适合可视化呈现（趋势、对比、占比、分布等）时，用 echarts 代码块输出一个完整的 ECharts 配置对象。',
      '- echarts 代码块必须是合法的纯 JSON 对象：不写注释、不包含函数或 JS 代码，例如：\n```echarts\n{"title": {"text": "月度销量"}, "xAxis": {"type": "category", "data": ["一月", "二月", "三月"]}, "yAxis": {"type": "value"}, "series": [{"type": "bar", "data": [120, 200, 150]}]}\n```',
      '- 尽量给出完整配置（title、tooltip、legend、series 等）；可用 "height": 320 指定图表高度（像素）。'
    ]
  ]

  return sections
    .map((section) => (Array.isArray(section) ? section.filter(Boolean).join('\n') : section))
    .join('\n\n')
}

/**
 * 构建内置默认系统提示词：角色定位 + 能力指引。
 * 用户未自定义（settings 为空）时的回退文本，渲染进程设置页在留空时展示其实际内容。
 * @param workdir 显式工作目录，透传给 buildSystemCapabilitySections（主进程调用时传入）。
 * @param shellKind 实际持久 shell（主进程调用时传入，见 buildSystemCapabilitySections）。
 */
export function buildDefaultSystemPrompt(
  workdir?: string,
  shellKind?: 'bash' | 'powershell'
): string {
  return [
    '你是一个运行在用户桌面上的智能助手，可以调用工具帮助用户完成文件读写、命令执行、网页搜索等任务。',
    buildSystemCapabilitySections(workdir, shellKind)
  ].join('\n\n')
}

/**
 * 探测当前操作系统与架构。
 * - 主进程：process.platform / process.arch 可靠，直接使用。
 * - 渲染进程：electron-vite 注入的 process 仅有 env 子集（process.platform 为 undefined），
 *   回退到 navigator.userAgent 识别，避免设置页占位符显示「未知」。
 */
function detectPlatform(): { platform: string; arch: string } {
  if (typeof process !== 'undefined' && process.platform) {
    return {
      platform: process.platform,
      arch: typeof process.arch === 'string' ? process.arch : ''
    }
  }
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent
    const arch = /arm64|aarch64/i.test(ua) ? 'arm64' : /x64|win64|wow64/i.test(ua) ? 'x64' : ''
    if (/Windows/.test(ua)) return { platform: 'win32', arch }
    if (/Mac OS X|Macintosh/.test(ua)) return { platform: 'darwin', arch }
    if (/Android/.test(ua)) return { platform: 'android', arch }
    if (/iPhone|iPad|iPod/.test(ua)) return { platform: 'ios', arch }
    if (/Linux/.test(ua)) return { platform: 'linux', arch }
  }
  return { platform: '', arch: '' }
}

/**
 * 当前持久化 shell 描述（与 bash-session.resolveShell 的选择逻辑对应）：
 * - macOS/Linux：bash
 * - Windows：有可用 Git Bash（PATH 或常见安装目录）时为 bash，否则 PowerShell；
 *   WSL 的 bash 不参与选择（Windows 路径语义不兼容）
 * 渲染进程无 process.platform 时返回通用描述（该分支仅设置页占位符使用）。
 */
function shellDesc(platform: string): string {
  if (platform === 'darwin' || platform === 'linux') return 'bash'
  if (platform === 'win32') {
    return typeof process !== 'undefined' && process.platform === 'win32'
      ? `bash 或 PowerShell（以 bash 工具实际启动为准，见其返回信息）`
      : 'bash 或 PowerShell'
  }
  return '未知'
}

/** resolveShell().kind → 提示词中的确切 shell 名称。 */
function shellExactName(kind: 'bash' | 'powershell'): string {
  return kind === 'bash' ? 'bash' : 'PowerShell'
}

/** process.platform / navigator 识别值 → 用户可读的 OS 名称。 */
function platformName(p: string): string {
  switch (p) {
    case 'darwin':
      return 'macOS'
    case 'win32':
      return 'Windows'
    case 'linux':
      return 'Linux'
    case 'android':
      return 'Android'
    case 'ios':
      return 'iOS'
    default:
      return p
  }
}
