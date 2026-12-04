/**
 * 运行环境（Node / Python）——技能脚本依赖的检测结果、依赖推断与提示文案。
 *
 * 背景：文档产物（docx / xlsx / pptx / 图表）不做原生能力，统一由技能广场的技能脚本生成，
 * 这些脚本需要本机 Node 或 Python。因此产品要做的不只是「能跑」，而是**跑不了时说得清楚**：
 * - main 侧探测 node / python 是否存在（版本、可执行文件、失败原因）
 * - 技能侧从 SKILL.md 与包内文件推断它需要哪种运行时
 * - 缺依赖时，设置页给用户看状态与安装指引，Agent 侧给出可执行的提示（而不是一句 command not found）
 *
 * 本文件是纯函数 + 常量（无 Electron / Node 专有 API），main 与 renderer 共用，
 * 保证「探测口径、展示文案、Agent 提示」三处不会各写一套。
 */

export const RUNTIME_KINDS = ['node', 'python'] as const

export type RuntimeKind = (typeof RUNTIME_KINDS)[number]

/** 运行时展示名（UI 与 Agent 提示统一用这个）。 */
export const RUNTIME_LABELS: Record<RuntimeKind, string> = {
  node: 'Node.js',
  python: 'Python'
}

/** 官方下载页（设置页「安装」按钮跳转）。 */
export const RUNTIME_DOWNLOAD_URLS: Record<RuntimeKind, string> = {
  node: 'https://nodejs.org/zh-cn/download',
  python: 'https://www.python.org/downloads/'
}

/** 运行时探测结果。 */
export interface RuntimeInfo {
  kind: RuntimeKind
  found: boolean
  /** 版本号（如 22.11.0 / 3.12.3），探测失败时为空。 */
  version?: string
  /** 实际命中的可执行文件绝对路径（Windows 可能是 py.exe）。 */
  command?: string
  /** 未找到时的原因（面向用户，可直接展示）。 */
  error?: string
}

/** 单个技能的运行时需求。 */
export interface SkillRuntimeRequirement {
  id: string
  name: string
  /** 技能需要的运行时（可能为空：纯说明类技能不需要脚本运行时）。 */
  requires: RuntimeKind[]
  /** 其中本机缺失的（requires 的子集）。 */
  missing: RuntimeKind[]
}

/** 运行环境总报告（设置页展示 + Agent 判断）。 */
export interface RuntimeEnvReport {
  checkedAt: number
  runtimes: Record<RuntimeKind, RuntimeInfo>
  skills: SkillRuntimeRequirement[]
}

/**
 * 各平台安装方式（一行命令，覆盖主流包管理器）。
 * 不追求穷尽：给出「复制即用」的最短路径，其余引导到官方下载页。
 */
export function runtimeInstallHint(kind: RuntimeKind, platform: string): string {
  if (platform === 'darwin') {
    return kind === 'node' ? 'brew install node' : 'brew install python@3.12'
  }
  if (platform === 'win32') {
    return kind === 'node'
      ? 'winget install OpenJS.NodeJS.LTS'
      : 'winget install Python.Python.3.12'
  }
  return kind === 'node' ? 'sudo apt install nodejs npm' : 'sudo apt install python3 python3-pip'
}

/**
 * 「缺运行时」的统一提示文案（Agent 工具结果、安装回执共用）。
 * 三段式：缺什么 → 怎么装 → 装完怎么让应用重新识别。
 */
export function runtimeMissingText(missing: RuntimeKind[], platform: string): string {
  if (missing.length === 0) return ''
  const names = missing.map((k) => RUNTIME_LABELS[k]).join('、')
  const hints = missing
    .map((k) => `${RUNTIME_LABELS[k]}：${runtimeInstallHint(k, platform)}`)
    .join('；')
  return (
    `本机未检测到 ${names}。安装方式 —— ${hints}（或从官方下载页安装）。` +
    '安装后在「设置 → 技能 → 运行环境」点「重新检测」即可，无需重启应用。'
  )
}

// ---- 技能运行时依赖推断 ----

/** 技能包内文件（只需路径 + 可选的文本内容；二进制文件可省略 text）。 */
export interface SkillFileLike {
  path: string
  text?: string
}

/** 按扩展名 / 固定文件名判定的强信号。 */
const PY_EXT = /\.(py|pyw|ipynb)$/i
const NODE_EXT = /\.(js|mjs|cjs|jsx|ts|mts|cts|tsx)$/i
const PY_FILES = new Set(['requirements.txt', 'pyproject.toml', 'pipfile', 'environment.yml'])
const NODE_FILES = new Set(['package.json', 'package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'])

/** 文本中的弱信号（命令示例 / 用法说明）。 */
const PY_TEXT = [
  /\bpython3?\b/i,
  /\bpip3?\s+install\b/i,
  /\buv\s+(pip|run|sync)\b/i,
  /\b(conda|poetry)\s+(install|run)\b/i
]
const NODE_TEXT = [
  /\bnpx\s+[\w@./-]+/i,
  /\bnpm\s+(i|install|run|exec|ci)\b/i,
  /\b(pnpm|yarn)\s+[\w@./-]+/i,
  /\bnode\s+[\w./-]+/i,
  /require\(\s*['"]/
]

/** frontmatter 中声明依赖的字段名（技能作者可显式标注）。 */
const DECLARED_FIELDS = /^\s*(requires|dependencies|runtime|runtimes|engine|engines)\s*:/im

/** 取 SKILL.md 的 frontmatter 块（无则空串）。 */
function frontmatterOf(text: string): string {
  const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---/)
  return m ? m[1] : ''
}

/**
 * 推断技能需要哪些运行时。
 * 三条证据链，按可信度叠加（任一命中即认为需要）：
 * 1. SKILL.md frontmatter 显式声明（requires / dependencies / runtime …）
 * 2. 技能包内存在对应语言的文件（.py / .js / package.json / requirements.txt …）
 * 3. 文本中出现调用该语言运行时的命令（python3 x.py、npx xxx、node scripts/x.js …）
 *
 * 宁多勿少：多提醒一次只是噪音，漏提醒会让 Agent 在用户机器上反复失败。
 */
export function detectSkillRuntimes(files: SkillFileLike[]): RuntimeKind[] {
  const hit = new Set<RuntimeKind>()

  for (const f of files) {
    const name = f.path.replace(/\\/g, '/').split('/').pop() ?? f.path
    if (PY_EXT.test(name) || PY_FILES.has(name.toLowerCase())) hit.add('python')
    if (NODE_EXT.test(name) || NODE_FILES.has(name.toLowerCase())) hit.add('node')
  }

  const texts = files.filter((f) => typeof f.text === 'string' && f.text.length > 0)
  for (const f of texts) {
    const text = f.text as string
    const fm = frontmatterOf(text)
    if (fm && DECLARED_FIELDS.test(fm)) {
      if (/\b(node|nodejs|node\.js)\b/i.test(fm)) hit.add('node')
      if (/\bpython3?\b/i.test(fm)) hit.add('python')
    }
    // 只对说明文档与脚本做命令扫描；其余（配置 / 数据）噪音大且收益低
    const isDoc = /\.(md|markdown|txt)$/i.test(f.path)
    const isScript = PY_EXT.test(f.path) || NODE_EXT.test(f.path)
    if (!isDoc && !isScript) continue
    if (PY_TEXT.some((re) => re.test(text))) hit.add('python')
    if (NODE_TEXT.some((re) => re.test(text))) hit.add('node')
  }

  // 固定顺序输出，避免 UI / 测试因 Set 顺序漂移
  return RUNTIME_KINDS.filter((k) => hit.has(k))
}
