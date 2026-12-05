import { SETTING_KEYS } from './setting-keys'

/**
 * 应用配置的**共用**部分：模型定位键、思考级别、设置键别名与默认值。
 *
 * 为什么放在 shared：这些既是主进程读写设置 / 会话的依据，也是渲染层设置页、
 * 输入框、模型选择器的选项来源。原先都定义在 `@main/agent/types`，渲染层为了
 * 拿一个字符串常量就得 import 主进程模块——分层反转：一旦那个模块顶层引入
 * node / electron 依赖，渲染包会在运行期直接炸掉，而构建期毫无提示。
 *
 * 约束：本文件只允许「纯常量 + 纯类型 + 纯函数」，不 import 任何 node / electron 模块。
 * 设置键别名一律从 SETTING_KEYS 取值（单一真源，不会漂移）；默认值字面量由
 * `__tests__/app-config.test.ts` 与主进程侧定义逐项比对，防止改一处忘另一处。
 */

/* ==================== 模型定位键 ==================== */

/**
 * 模型定位键：{provider, id} 二元组。
 * provider 为 model_configs.id（config id），id 为 model_id。
 * 序列化为 JSON 字符串存入 settings.defaultModel（上次使用）/ session.model（TEXT 列）。
 */
export interface ModelKey {
  provider: string
  id: string
}

/** 将 ModelKey 序列化为可存储的字符串。 */
export function formatModelKey(key: ModelKey): string {
  return JSON.stringify(key)
}

/**
 * 解析存储的模型键字符串为 ModelKey。
 * 合法 JSON {provider,id} → 返回；空值 → null（未设置，调用方回退到默认）。
 * 不再兼容旧版纯 id 字符串：非 JSON 输入将抛错。
 */
export function parseModelKey(raw: string | null | undefined): ModelKey | null {
  if (!raw) return null
  const o = JSON.parse(raw) as unknown
  if (
    o &&
    typeof o === 'object' &&
    typeof (o as ModelKey).provider === 'string' &&
    typeof (o as ModelKey).id === 'string'
  ) {
    return o as ModelKey
  }
  return null
}

/* ==================== 思考级别 ==================== */

/**
 * 思考级别（与 pi-agent-core 的 ThinkingLevel 对齐，结构相同故可互相赋值）。
 * pi-agent-core 未从包根直接导出 ThinkingLevel，此处本地定义用于 settings 读写。
 */
export type ThinkingLevel = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max'

/** 全部合法思考级别（校验 session/settings 读出的值用）。 */
export const THINKING_LEVELS: readonly ThinkingLevel[] = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
]

/** 类型守卫：外部输入（设置文件 / 会话记录）落到合法级别上。 */
export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === 'string' && (THINKING_LEVELS as readonly string[]).includes(v)
}

/* ==================== 展示与主题 ==================== */

export type ChatDisplayMode = 'detailed' | 'compact'
/** 标题栏模式：native = 平台原生（macOS 红绿灯 / Windows·Linux 系统标题栏）；custom = 自绘。 */
export type TitleBarMode = 'custom' | 'native'
/** 主题模式：对齐 nativeTheme.themeSource（light / dark / system）。 */
export type ThemeMode = 'light' | 'dark' | 'system'

/* ==================== 技能来源 ==================== */

/**
 * 技能搜索（find_skill）可选的数据源。
 * - byte：字节跳动火山引擎 Find Skill（findskill.com）
 * - tencent：腾讯云 SkillHub（skillhub.cn）
 */
export type FindSkillSource = 'byte' | 'tencent'

/** 已安装技能的来源：内置（随应用出厂预装）或平台安装。 */
export type InstalledSkillSource = FindSkillSource | 'builtin'

/* ==================== 语音 ==================== */

export type VoiceRegion = 'cn' | 'global'
/** ASR 识别语言（MiMo asr_options.language 取值）。 */
export type VoiceLanguage = 'auto' | 'zh' | 'en'

/* ==================== 设置键别名 ==================== */
// 语义化别名：调用点写 SETTING_CHAT_DISPLAY_MODE 比 SETTING_KEYS.chatDisplayMode 更可读。

/** settings 表中存储的「上次使用模型」key（语义：新建会话沿用此项）。 */
export const SETTING_DEFAULT_MODEL = SETTING_KEYS.defaultModel
export const SETTING_DEFAULT_SYSTEM_PROMPT = SETTING_KEYS.defaultSystemPrompt
/** settings 表中存储的「上次使用思考级别」key（语义：新建会话继承最近一次手动选择）。 */
export const SETTING_DEFAULT_THINKING_LEVEL = SETTING_KEYS.defaultThinkingLevel
/** settings 表中存储的「关闭窗口时最小化到托盘」key（默认关闭：关窗即退出/关闭）。 */
export const SETTING_CLOSE_TO_TRAY = SETTING_KEYS.closeToTray

export const SETTING_ENABLED_TOOLS = SETTING_KEYS.enabledTools
export const SETTING_FIND_SKILL_SOURCE = SETTING_KEYS.findSkillSource
export const SETTING_MAX_TURNS_PER_RUN = SETTING_KEYS.maxTurnsPerRun
export const SETTING_NOTIFICATIONS_ENABLED = SETTING_KEYS.notificationsEnabled
export const SETTING_MEMORY_ENABLED = SETTING_KEYS.memoryEnabled
export const SETTING_SKILLS_ENABLED = SETTING_KEYS.skillsEnabled
export const SETTING_KB_ENABLED = SETTING_KEYS.kbEnabled
export const SETTING_AUTO_COMPRESS_ENABLED = SETTING_KEYS.autoCompressEnabled
export const SETTING_AUTO_COMPRESS_THRESHOLD = SETTING_KEYS.autoCompressThreshold
export const SETTING_CHAT_DISPLAY_MODE = SETTING_KEYS.chatDisplayMode
export const SETTING_TITLE_BAR_MODE = SETTING_KEYS.titleBarMode
export const SETTING_GLOBAL_SHORTCUT_ENABLED = SETTING_KEYS.globalShortcutEnabled
export const SETTING_GLOBAL_SHORTCUT_ACCELERATOR = SETTING_KEYS.globalShortcutAccelerator
export const SETTING_AGENT_ENV = SETTING_KEYS.agentEnv
export const SETTING_PERMISSION_AUTO_APPROVE = SETTING_KEYS.permissionAutoApprove
export const SETTING_PERMISSION_TIMEOUT_SEC = SETTING_KEYS.permissionTimeoutSec
export const SETTING_SANDBOX_ENABLED = SETTING_KEYS.sandboxEnabled
export const SETTING_SANDBOX_WRITABLE_ROOTS = SETTING_KEYS.sandboxWritableRoots
export const SETTING_SANDBOX_DENY_READ_ROOTS = SETTING_KEYS.sandboxDenyReadRoots
export const SETTING_SANDBOX_NETWORK_ALLOWLIST = SETTING_KEYS.sandboxNetworkAllowlist
export const SETTING_SANDBOX_ESCALATION_ENABLED = SETTING_KEYS.sandboxEscalationEnabled
export const SETTING_VOICE_API_KEY = SETTING_KEYS.voiceApiKey
export const SETTING_VOICE_REGION = SETTING_KEYS.voiceRegion
export const SETTING_VOICE_LANGUAGE = SETTING_KEYS.voiceLanguage
export const SETTING_VOICE_TTS_VOICE = SETTING_KEYS.voiceTtsVoice
export const SETTING_VOICE_TTS_STYLE = SETTING_KEYS.voiceTtsStyle
export const SETTING_VOICE_SILENCE_SEC = SETTING_KEYS.voiceSilenceSec
export const SETTING_VOICE_FAST_CHANNEL = SETTING_KEYS.voiceFastChannel
export const SETTING_VOICE_TOOL_PHRASES = SETTING_KEYS.voiceToolPhrases

/* ==================== 默认值 ==================== */

/** 默认简约：主流客户端（ChatGPT / Claude / Cursor）的默认形态，过程折叠但保留证据。 */
export const DEFAULT_CHAT_DISPLAY_MODE: ChatDisplayMode = 'compact'
/** 默认全局快捷键：Ctrl/⌘ + Shift + Space（避开输入法 / 聚焦搜索等常见冲突）。 */
export const DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+Space'
export const DEFAULT_GLOBAL_SHORTCUT_ENABLED = true
/** 默认：开启自动压缩，未压缩上下文达到窗口 75% 时触发。 */
export const DEFAULT_AUTO_COMPRESS_ENABLED = true
export const DEFAULT_AUTO_COMPRESS_THRESHOLD = 75
/** 工具确认默认等待 60 秒，超时按「跳过」处理。 */
export const DEFAULT_PERMISSION_TIMEOUT_SEC = 60
export const DEFAULT_MAX_TURNS_PER_RUN = 40
export const DEFAULT_FIND_SKILL_SOURCE: FindSkillSource = 'byte'
/** 沙箱升级（越权执行需用户批准）默认开启；沙箱本身默认关闭（会改变命令行为）。 */
export const DEFAULT_SANDBOX_ESCALATION_ENABLED = true

/** 默认值：全球 API 接入、中文识别、默认音色、0.8s 静音断句、快通道开、工具提示语开。 */
export const DEFAULT_VOICE_REGION: VoiceRegion = 'global'
export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = 'zh'
export const DEFAULT_VOICE_TTS_VOICE = 'mimo_default'
export const DEFAULT_VOICE_SILENCE_SEC = 0.8
export const DEFAULT_VOICE_FAST_CHANNEL = true
export const DEFAULT_VOICE_TOOL_PHRASES = true

/** 内置 TTS 音色选项（renderer 设置页选择器用）。 */
export const VOICE_PRESETS: { id: string; name: string; lang: string }[] = [
  { id: 'mimo_default', name: '默认（自动）', lang: 'auto' },
  { id: '冰糖', name: '冰糖（女）', lang: 'zh' },
  { id: '茉莉', name: '茉莉（女）', lang: 'zh' },
  { id: '苏打', name: '苏打（男）', lang: 'zh' },
  { id: '白桦', name: '白桦（男）', lang: 'zh' },
  { id: 'Mia', name: 'Mia（女）', lang: 'en' },
  { id: 'Chloe', name: 'Chloe（女）', lang: 'en' },
  { id: 'Milo', name: 'Milo（男）', lang: 'en' },
  { id: 'Dean', name: 'Dean（男）', lang: 'en' }
]

/** 沙箱网络默认白名单（仅当允许项为空才全部拒网；内置常用注册表/代码托管站点）。 */
export const SANDBOX_DEFAULT_NETWORK_ALLOWLIST: string[] = [
  'registry.npmjs.org',
  'registry.npmmirror.com',
  'github.com',
  'api.github.com',
  'codeload.github.com',
  'raw.githubusercontent.com',
  'objects.githubusercontent.com',
  'pypi.org',
  'files.pythonhosted.org',
  'unpkg.com',
  'cdn.jsdelivr.net'
]

/* ==================== 设置窗口 ==================== */

/** 设置窗口可导航的 tab 键（与 SettingsView.navItems 的 key 一一对应）。 */
export type SettingsTabKey =
  | 'general'
  | 'workspace'
  | 'models'
  | 'usage'
  | 'tools'
  | 'skills'
  | 'sandbox'
  | 'memory'
  | 'knowledge'
  | 'mcp'
  | 'voice'
  | 'schedule'
  | 'data'
  | 'about'

/** 设置窗口合法 tab 键集合（settings 白名单校验 / 渲染层恢复用）。 */
export const SETTINGS_TAB_KEYS: SettingsTabKey[] = [
  'general',
  'workspace',
  'models',
  'usage',
  'tools',
  'skills',
  'sandbox',
  'memory',
  'knowledge',
  'mcp',
  'voice',
  'schedule',
  'data',
  'about'
]

/**
 * 左栏导航分组：只决定**怎么排**，不影响路由与持久化（仍用 SettingsTabKey）。
 *
 * 分组依据是「用户为什么要进来」而不是代码模块：
 * - 常规：装好之后很少再动（外观、工作区）
 * - 智能体：决定 Agent 能干什么（模型、工具与技能、记忆、知识库、语音）
 * - 自动化与安全：会自己跑起来的部分（定时任务）与它的边界（沙箱）
 * - 系统：排障与版本信息
 */
export interface SettingsNavGroup {
  key: string
  label: string
  tabs: SettingsTabKey[]
}

export const SETTINGS_NAV_GROUPS: SettingsNavGroup[] = [
  { key: 'common', label: '常规', tabs: ['general', 'workspace'] },
  { key: 'agent', label: '智能体', tabs: ['models', 'tools', 'memory', 'knowledge', 'voice'] },
  { key: 'ops', label: '自动化与安全', tabs: ['schedule', 'sandbox'] },
  { key: 'system', label: '系统', tabs: ['data', 'about'] }
]

/**
 * 历史 tab 键 → 现在的位置。
 *
 * 为什么保留而不是直接删：`ui.settingsTab` 已存在老用户的库里、Agent 的
 * `app_settings` 工具也会按 tab 名指路，删键会让这些输入变成非法值回退到「通用」。
 * 保留旧键（仍在 SETTINGS_TAB_KEYS 里）+ 本映射，老入口能落到合并后的**对应分段**。
 */
export const SETTINGS_TAB_ALIASES: Partial<
  Record<SettingsTabKey, { tab: SettingsTabKey; section?: string }>
> = {
  usage: { tab: 'models' },
  skills: { tab: 'tools', section: 'skills' },
  mcp: { tab: 'tools', section: 'mcp' }
}

/**
 * 把任意 tab 输入归一化成「现在该去哪」：
 * 合法新键原样返回；历史键走别名；未知值返回 null（调用方自行回退）。
 */
export function resolveSettingsNav(tab: string): { tab: SettingsTabKey; section?: string } | null {
  const alias = SETTINGS_TAB_ALIASES[tab as SettingsTabKey]
  if (alias) return alias
  if (SETTINGS_TAB_KEYS.includes(tab as SettingsTabKey)) return { tab: tab as SettingsTabKey }
  return null
}

/** 左栏实际渲染的项（合并后）；与 SETTINGS_TAB_KEYS 的差集就是已合并的历史键。 */
export const SETTINGS_NAV_TABS: SettingsTabKey[] = SETTINGS_NAV_GROUPS.flatMap((g) => g.tabs)

/**
 * tab 的人话名（导航、搜索结果「所在页」、提示文案共用一份，避免各写一套）。
 * 历史键保留旧名：重定向提示仍要能说出用户点的是什么。
 */
export const SETTINGS_TAB_LABELS: Record<SettingsTabKey, string> = {
  general: '通用',
  workspace: '工作区',
  models: '模型',
  usage: '用量',
  tools: '工具与技能',
  skills: '技能',
  sandbox: '沙箱',
  memory: '长期记忆',
  knowledge: '知识库',
  mcp: 'MCP',
  voice: '语音',
  schedule: '定时任务',
  data: '数据与诊断',
  about: '关于'
}

/** settings 表中存储的「设置窗口当前激活 tab」key。 */
export const SETTING_SETTINGS_TAB = SETTING_KEYS.settingsTab

/* ==================== 技能来源展示 ==================== */

/** 数据源展示名（设置页选择器用）。 */
export const FIND_SKILL_SOURCE_LABELS: Record<FindSkillSource, string> = {
  byte: '字节 Find Skill',
  tencent: '腾讯 SkillHub'
}

/** 数据源主页（设置页跳转用）。 */
export const FIND_SKILL_SOURCE_HOMEPAGES: Record<FindSkillSource, string> = {
  byte: 'https://findskill.com/',
  tencent: 'https://skillhub.cn/skills'
}

/** 已安装技能来源展示名（技能管理页「已安装」列表标签用）。 */
export const SKILL_SOURCE_LABELS: Record<InstalledSkillSource, string> = {
  builtin: '内置',
  byte: '字节 Find Skill',
  tencent: '腾讯 SkillHub'
}
