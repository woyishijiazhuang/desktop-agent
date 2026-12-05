/**
 * 设置页搜索索引。
 *
 * 为什么要有：合并之后左栏仍是 11 项，用户找「超时」「音色」这类**具体开关**时
 * 仍然要先猜它归哪一页。搜索把「按目录找」变成「按名字找」，也是这套导航最后一块。
 *
 * 数据来源分两类：
 * 1. 真实设置项（SETTING_LABELS + SETTING_KEY_TABS）——搜到即跳页并聚焦输入框；
 * 2. 页面能力（EXTRA_ENTRIES）——列表/弹窗这类没有单一开关的功能（如「上传文档」）。
 *
 * 刻意只收「页面上真有控件」的键（见 NO_UI_KEYS）：搜到却跳到空白处比搜不到更糟。
 */
import { SETTING_KEYS as K, type SettingKey } from './setting-keys'
import { SETTING_LABELS } from './setting-labels'
import type { SettingsTabKey } from './app-config'

/**
 * 每个设置键归属的 tab。
 *
 * 用 `Record<SettingKey, ...>` 而不是 Partial：新增设置键时若忘了登记，
 * 编译期就会报错——这是这个项目一贯的「漏登记变成编译错误」做法。
 * 键一律用 `SETTING_KEYS` 常量（不是 camelCase 属性名）：有十几个键的落库值是
 * `permission.timeoutSec` 这种带点号的形式，手写字符串极易写错且编译器抓不住。
 */
export const SETTING_KEY_TABS: Record<SettingKey, SettingsTabKey> = {
  // 模型与对话
  [K.defaultModel]: 'models',
  [K.defaultSystemPrompt]: 'models',
  [K.defaultThinkingLevel]: 'models',
  // 对话行为与外观（通用页）
  [K.maxTurnsPerRun]: 'general',
  [K.autoCompressEnabled]: 'general',
  [K.autoCompressThreshold]: 'general',
  [K.welcomeSuggestions]: 'general',
  [K.chatDisplayMode]: 'general',
  [K.notificationsEnabled]: 'general',
  // 能力开关
  [K.memoryEnabled]: 'memory',
  [K.skillsEnabled]: 'tools',
  [K.kbEnabled]: 'knowledge',
  [K.findSkillSource]: 'tools',
  // 知识库
  [K.kbEmbeddingConfig]: 'knowledge',
  // 工具
  [K.enabledTools]: 'tools',
  [K.webSearchApiKey]: 'tools',
  [K.bashAllowlist]: 'tools',
  [K.agentEnv]: 'tools',
  // 窗口与外观
  [K.alwaysOnTop]: 'general',
  [K.closeToTray]: 'general',
  [K.titleBarMode]: 'general',
  [K.themeMode]: 'general',
  [K.themeColor]: 'general',
  // 快捷键
  [K.globalShortcutEnabled]: 'general',
  [K.globalShortcutAccelerator]: 'general',
  // 权限
  [K.permissionAutoApprove]: 'general',
  [K.permissionTimeoutSec]: 'general',
  // 沙箱
  [K.sandboxEnabled]: 'sandbox',
  [K.sandboxEscalationEnabled]: 'sandbox',
  [K.sandboxWritableRoots]: 'sandbox',
  [K.sandboxDenyReadRoots]: 'sandbox',
  [K.sandboxNetworkAllowlist]: 'sandbox',
  // 系统
  [K.autoUpdateEnabled]: 'about',
  // 语音
  [K.voiceApiKey]: 'voice',
  [K.voiceRegion]: 'voice',
  [K.voiceLanguage]: 'voice',
  [K.voiceTtsVoice]: 'voice',
  [K.voiceTtsStyle]: 'voice',
  [K.voiceSilenceSec]: 'voice',
  [K.voiceFastChannel]: 'voice',
  [K.voiceToolPhrases]: 'voice',
  // 无对应控件/内部状态（仍在映射里以满足 Record 完整性，但不进搜索索引）
  [K.settingsTab]: 'general',
  [K.openWorkspaces]: 'general',
  [K.messageSearchEnabled]: 'general',
  [K.agentMdInjectionChars]: 'general',
  [K.mcpToolUsage]: 'tools'
}

/** 索引里要跳过的键：没有可聚焦控件，进去了也找不到东西。 */
const NO_UI_KEYS = new Set<SettingKey>([
  K.settingsTab,
  K.openWorkspaces,
  K.messageSearchEnabled,
  K.agentMdInjectionChars,
  K.enabledTools,
  K.mcpToolUsage,
  // 这三个只在聊天界面里选（模型下拉/思考级别/欢迎页建议），设置页没有对应控件
  K.defaultModel,
  K.defaultThinkingLevel,
  K.welcomeSuggestions
])

/** 设置项未登记 label 时的补充别名（口语说法，让人搜「跳确认」也能命中）。 */
const EXTRA_KEYWORDS: Partial<Record<SettingKey, string[]>> = {
  [K.permissionTimeoutSec]: ['确认超时', '审批等待', '多久自动拒绝'],
  [K.permissionAutoApprove]: ['跳过确认', '自动批准', '不再询问', 'AI 审核'],
  [K.sandboxWritableRoots]: ['可写目录', '允许写入'],
  [K.sandboxDenyReadRoots]: ['禁止读取', '不可读目录'],
  [K.sandboxNetworkAllowlist]: ['网络白名单', '允许联网'],
  [K.bashAllowlist]: ['命令白名单', '总是允许'],
  [K.autoCompressThreshold]: ['上下文压缩阈值'],
  [K.chatDisplayMode]: ['简约模式', '对话展示'],
  [K.titleBarMode]: ['标题栏', '原生标题栏'],
  [K.closeToTray]: ['最小化到托盘', '关闭按钮'],
  [K.agentEnv]: ['环境变量', 'PATH'],
  [K.themeColor]: ['主题色', '配色'],
  [K.voiceTtsVoice]: ['音色', '朗读声音'],
  [K.voiceSilenceSec]: ['断句', '静音时长'],
  [K.kbEmbeddingConfig]: ['嵌入模型', '向量模型'],
  [K.defaultSystemPrompt]: ['系统提示词', '人设']
}

export interface SettingsSearchEntry {
  /** 稳定唯一键（搜索列表渲染用；设置键条目用自己的 key）。 */
  id: string
  tab: SettingsTabKey
  /** 页内分段（工具页的 skills / mcp）。 */
  section?: string
  title: string
  /** 有则可聚焦到具体输入框（跳转后调用方负责滚动+高亮）。 */
  settingKey?: SettingKey
  /** 额外匹配词。 */
  keywords: string[]
}

/** 页面能力条目：没有单一设置键，但用户会按名字找的功能。 */
const EXTRA_ENTRIES: Omit<SettingsSearchEntry, 'id'>[] = [
  { tab: 'workspace', title: '新建 / 删除工作区', keywords: ['工作区列表', '添加目录', '项目'] },
  { tab: 'workspace', title: '工作区窗口', keywords: ['多窗口', '打开窗口'] },
  { tab: 'models', title: '模型服务商与 API Key', keywords: ['服务商', '密钥', 'base url'] },
  { tab: 'models', title: '添加模型', keywords: ['模型列表', '多模态', '推理模型'] },
  { tab: 'models', title: '用量统计', keywords: ['花费', 'token', '账单', '成本'] },
  { tab: 'tools', title: '工具开关', keywords: ['启用工具', '停用工具'] },
  { tab: 'tools', title: '联网搜索', keywords: ['web search', '搜索 key'] },
  {
    tab: 'tools',
    section: 'skills',
    title: '安装技能',
    keywords: ['技能市场', '技能搜索', 'skill']
  },
  {
    tab: 'tools',
    section: 'skills',
    title: '已安装技能',
    keywords: ['技能列表', '删除技能']
  },
  { tab: 'tools', section: 'skills', title: '运行环境', keywords: ['node', 'python', '依赖'] },
  {
    tab: 'tools',
    section: 'mcp',
    title: 'MCP 服务器',
    keywords: ['mcp', '外部工具', '插件服务']
  },
  { tab: 'memory', title: '记忆列表', keywords: ['长期记忆', '添加记忆', '清空记忆'] },
  { tab: 'knowledge', title: '知识库文档', keywords: ['上传文档', '文档管理', '检索'] },
  { tab: 'knowledge', title: '连通性测试', keywords: ['测试模型', '嵌入测试'] },
  { tab: 'voice', title: '语音对话', keywords: ['语音输入', '朗读', 'tts', 'asr'] },
  { tab: 'schedule', title: '定时任务', keywords: ['自动化', '每天', '每周', 'cron'] },
  { tab: 'schedule', title: '新建定时任务', keywords: ['任务规则', '间隔执行'] },
  { tab: 'sandbox', title: '沙箱总开关', keywords: ['bash 沙箱', '隔离'] },
  { tab: 'sandbox', title: '沙箱提权', keywords: ['临时放行', '提权确认'] },
  { tab: 'data', title: '数据目录', keywords: ['数据库文件', '附件目录', '路径'] },
  { tab: 'data', title: '备份与迁移', keywords: ['导出', '备份'] },
  { tab: 'data', title: '日志与崩溃转储', keywords: ['日志目录', '排障', '诊断'] },
  { tab: 'about', title: '检查更新', keywords: ['版本', '升级', '更新说明'] },
  { tab: 'about', title: '技术栈与能力', keywords: ['版本信息', '关键能力'] }
]

function buildIndex(): SettingsSearchEntry[] {
  const fromKeys: SettingsSearchEntry[] = []
  for (const [key, label] of Object.entries(SETTING_LABELS) as [SettingKey, string | undefined][]) {
    // 没登记人话名的键搜不出来，也不该出现（回退显示原始 key 只会干扰结果）
    if (!label || NO_UI_KEYS.has(key)) continue
    fromKeys.push({
      id: `key:${key}`,
      tab: SETTING_KEY_TABS[key],
      title: label,
      settingKey: key,
      keywords: EXTRA_KEYWORDS[key] ?? []
    })
  }
  const fromPages = EXTRA_ENTRIES.map((entry, i) => ({ ...entry, id: `page:${i}` }))
  return [...fromKeys, ...fromPages]
}

const INDEX = buildIndex()

/** 供单测与调试查看的只读索引。 */
export const SETTINGS_SEARCH_INDEX: readonly SettingsSearchEntry[] = INDEX

/**
 * 搜索设置项。空格分词、全部命中才算匹配（与常见命令面板一致）。
 * 排序：标题以查询开头 > 标题包含 > 仅关键词命中；同档保持索引原顺序。
 */
export function searchSettings(query: string, limit = 8): SettingsSearchEntry[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (terms.length === 0) return []
  const scored: { entry: SettingsSearchEntry; score: number }[] = []
  for (const entry of INDEX) {
    const haystack = `${entry.title} ${entry.keywords.join(' ')}`.toLowerCase()
    if (!terms.every((t) => haystack.includes(t))) continue
    const title = entry.title.toLowerCase()
    const score = title.startsWith(terms[0]) ? 2 : title.includes(terms[0]) ? 1 : 0
    scored.push({ entry, score })
  }
  scored.sort((a, b) => b.score - a.score)
  return scored.slice(0, limit).map((s) => s.entry)
}
