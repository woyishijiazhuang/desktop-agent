import { SETTING_KEYS } from '@shared/setting-keys'
import type { AgentEvent } from '@earendil-works/pi-agent-core'
export type {
  ModelConfigSource,
  ApiFormat,
  ModelConfigSummary,
  CreateModelConfigInput,
  UpdateModelConfigInput,
  ModelProviderSummary,
  CreateModelProviderInput,
  UpdateModelProviderInput,
  ProviderModelInput,
  PresetProviderInfo,
  PresetModelInfo,
  PresetModelCost,
  ModelPricing,
  ModelPeakPeriod
} from './model'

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

/** 判断值是否为合法思考级别（DB/settings 读出的未知字符串 → 回退）。 */
export function isThinkingLevel(v: unknown): v is ThinkingLevel {
  return typeof v === 'string' && (THINKING_LEVELS as readonly string[]).includes(v)
}

/**
 * Agent 事件转发 payload。
 * main 进程 Agent.subscribe 收到事件后，整体包装为该结构推给 renderer。
 * renderer 的 AgentEventService.onEvent 据此 dispatch 到 useChatStore。
 */
export interface AgentEventPayload {
  sessionId: string
  event: AgentEvent
  /**
   * agent_end 时若本次 run 真实失败（非用户主动中止），携带 agent.state.errorMessage，
   * 供 renderer 弹错误提示。中止（aborted）不携带，避免打扰。
   */
  error?: string
}

/**
 * 权限确认回执的作用域（收敛为 3 种，对齐主流 Agent 客户端）。
 * - once：仅本次放行
 * - session：本会话内对相同/相似命令或同一路径放行
 * - always：加入持久白名单（仅 bash 且未命中破坏性命令时允许）
 * 「整批统一放行」在渲染层表示为对队列逐条应用上述 scope，不再维护消息级 batch 状态。
 */
export type PermissionScope = 'once' | 'session' | 'always'

/**
 * 需要人工介入的交互类型（三套「等用户」收敛后的统一枚举）：
 * - tool_permission：危险工具执行前确认（写文件/命令/装技能）
 * - sandbox_escalation：沙箱越界后的提权申请（追加可写目录，本会话/仅本次）
 * - plan_approval：exit_plan_mode 提交计划后的批准/拒绝
 * - ask_question：ask_user 的澄清提问（选项/自由输入/跳过）
 */
export type InteractionKind =
  | 'tool_permission'
  | 'sandbox_escalation'
  | 'plan_approval'
  | 'ask_question'

/**
 * 危险工具执行前的权限确认请求。
 * main 经 rendererClient.agentEvent.onInteractionRequest 推给 renderer，
 * renderer 决策后调 mainClient.agent.respondPermission 回传（once/session/always）。
 */
export interface ToolPermissionRequest {
  kind: 'tool_permission'
  requestId: string
  sessionId: string
  toolName: string
  /** 对应 assistant 消息流中 toolCall 块的 id：renderer 据此把「等待确认」挂到具体的工具卡片上。 */
  toolCallId: string
  /** 一行摘要：bash=命令原文，write/edit=路径，install_skill=技能标识。 */
  summary: string
  /** 是否命中破坏性命令模式（deny）：为 true 时 UI 只给「允许/拒绝」，不给会话/总是放行。 */
  denyHit: boolean
  /**
   * 超时截止时间（epoch ms）：到点 main 侧自动拒绝；0 = 一直等待（不超时）。
   * renderer 据此在交互条上显示倒计时，并同步清理本地队列。
   */
  expiresAt: number
}

/**
 * 沙箱提权申请（沙箱越界后被拒时 main 推给 renderer）。
 * 语义对齐业界「Sandbox Expansion」：批准后以扩展后的可写根执行本次动作。
 * renderer 决策后调 agent.respondEscalation 回传（once=仅本次 / session=本会话允许）。
 *
 * 注意：这里复用的 PermissionScope 只取 once / session 两档 —— 沙箱提权**不做持久白名单**
 * （持久化会让沙箱边界被静默放宽，见设计文档红线）。
 */
export interface SandboxEscalationRequest {
  kind: 'sandbox_escalation'
  requestId: string
  sessionId: string
  /** 触发提权的工具名（bash / write_file / edit_file / download）。 */
  toolName: string
  /** 对应 assistant 消息流中 toolCall 块的 id：renderer 据此关联具体工具卡片。 */
  toolCallId: string
  /** 申请追加的可写根（绝对路径，已去重归一）。 */
  requestedRoots: string[]
  /** 一句话说明为何需要（如「命令被沙箱拒绝写入该路径」）。 */
  reason: string
  /** bash 提权时携带命令原文（仅用于 UI 展示；重跑由 main 侧完成）。 */
  command?: string
  /** 真实被拒的路径（bash 被动检测得到；文件工具场景为空）。 */
  deniedPaths: string[]
  /**
   * 超时截止时间（epoch ms）：到点 main 侧自动拒绝；0 = 一直等待。
   * renderer 据此显示倒计时并同步清理本地队列。
   */
  expiresAt: number
}

/**
 * 统一交互请求载荷（危险工具确认 / 沙箱提权 / 计划审批 / 澄清提问 共用一条推送通道）。
 * renderer 的 useInteractionStore 按 kind 分流渲染，回传仍走各自的 respond* 方法。
 */
export type InteractionRequest =
  | ToolPermissionRequest
  | SandboxEscalationRequest
  | PlanApprovalRequest
  | AskUserRequest

/**
 * settings 表中存储的「跳过工具确认」开关 key（boolean，默认 false）。
 * 开启后危险工具（write_file / edit_file / bash / install_skill）免确认直接放行；
 * 破坏性命令（deny 兜底）不受覆盖，始终人工确认。permission 钩子实时读取，改后下一轮立即生效。
 */
export const SETTING_PERMISSION_AUTO_APPROVE = SETTING_KEYS.permissionAutoApprove

/**
 * settings 表中存储的「工具确认超时」key（秒，默认 60）。
 * 等待用户确认的最长时间，超时自动拒绝；0 = 一直等待。permission 钩子实时读取。
 */
export const SETTING_PERMISSION_TIMEOUT_SEC = SETTING_KEYS.permissionTimeoutSec

/** 工具确认超时默认值（秒）。 */
export const DEFAULT_PERMISSION_TIMEOUT_SEC = 60

// ==================== 语音对话（Voice）====================

/**
 * settings 表中存储的语音能力相关 key。
 * - apiKey：MiMo 语音 API key（safeStorage 加密后的 base64，明文不进渲染进程）
 * - region：MiMo 接入区域（cn = Token Plan 中国大陆，global = 全球 API）
 * - language：ASR 识别语言（auto/zh/en）
 * - ttsVoice：TTS 音色 id（mimo_default 等）
 * - ttsStyle：TTS 可选风格指令（自然语言描述，如「温柔、口语化」；空 = 不传）
 * - silenceSec：VAD 断句静音阈值（秒，判断用户说完的停顿长度）
 * - fastChannel：语音快通道（关闭思考、回复更快；工具保留——清空工具会让模型回退到
 *   XML 文本格式调工具而无法执行，详见 VOICE_MODE_INSTRUCTION 注释）
 * - toolPhrases：工具调用开始时是否播报口语化提示语（如「我执行一下命令」）
 */
export const SETTING_VOICE_API_KEY = SETTING_KEYS.voiceApiKey
export const SETTING_VOICE_REGION = SETTING_KEYS.voiceRegion
export const SETTING_VOICE_LANGUAGE = SETTING_KEYS.voiceLanguage
export const SETTING_VOICE_TTS_VOICE = SETTING_KEYS.voiceTtsVoice
export const SETTING_VOICE_TTS_STYLE = SETTING_KEYS.voiceTtsStyle
export const SETTING_VOICE_SILENCE_SEC = SETTING_KEYS.voiceSilenceSec
export const SETTING_VOICE_FAST_CHANNEL = SETTING_KEYS.voiceFastChannel
export const SETTING_VOICE_TOOL_PHRASES = SETTING_KEYS.voiceToolPhrases

/** MiMo 语音接入区域：cn = Token Plan 中国大陆，global = 全球 API。 */
export type VoiceRegion = 'cn' | 'global'

/** ASR 识别语言（MiMo asr_options.language 取值）。 */
export type VoiceLanguage = 'auto' | 'zh' | 'en'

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

/** 语音风格：回答要口语化、精简，适配 TTS 朗读（请求级动态注入，不进 systemPrompt 快照）。
 * 注意：快通道不会清空工具（清空会导致 MiMo 等模型回退到 XML 文本格式调工具，无法执行），
 * 因此指令明确「需要实时/外部信息时正常调用工具」；工具保留才可能拿到真实数据而非编造。 */
export const VOICE_MODE_INSTRUCTION =
  '【语音模式】当前对话通过语音进行，请用口语化、简洁的方式回答：控制在 2~3 句话以内；' +
  '避免 markdown 标题、代码块、表格和长列表；需要实时或外部信息（天气、时间、文件、命令执行等）时正常调用工具，' +
  '纯知识性问答直接作答，不要反复解释。'

/**
 * 计划审批请求（exit_plan_mode 提交计划后 main 推给 renderer 展示）。
 * renderer 在计划卡片上批准/拒绝后调 agent.respondPlan 回传。
 * 批准即视为「本 run 危险工具自动放行」（破坏性命令仍强制确认），不再依赖预登记命令。
 */
export interface PlanApprovalRequest {
  kind: 'plan_approval'
  requestId: string
  sessionId: string
  /** 计划标题（简短概括）。 */
  title: string
  /** 完整计划文本（分步、可执行，供用户审阅）。 */
  plan: string
  /** 超时截止时间（epoch ms）：到点 main 侧自动拒绝；0 = 一直等待（不超时）。 */
  expiresAt: number
}

/** 计划步骤状态（report_step 上报后维护，展示用）。 */
export type PlanStepStatus = 'pending' | 'in_progress' | 'done'

/** 单个计划步骤的进度展示。 */
export interface PlanStepProgress {
  title: string
  status: PlanStepStatus
}

/**
 * 计划进度推送（report_step 更新后 main 推给 renderer）。
 * renderer 据此在顶部细状态条展示「进行到第几步 / 各步状态」。
 */
export interface PlanProgress {
  sessionId: string
  /** 计划标题（与 PlanApprovalRequest.title 一致）。 */
  title: string
  /** 步骤列表（顺序与提交计划时 steps 一致）。 */
  steps: PlanStepProgress[]
}

/** 结构化问题的一个选项。 */
export interface AskUserOption {
  label: string
  value: string
}

/**
 * ask_user 提问请求（工具调用后 main 推给 renderer 展示）。
 * renderer 在问答卡片上作答后调 agent.respondAskUser 回传；超时（expiresAt）自动按「跳过」处理。
 */
export interface AskUserRequest {
  kind: 'ask_question'
  requestId: string
  sessionId: string
  /** 问题文本（必填）。 */
  question: string
  /** 预置选项（可选）：UI 以选项卡片展示，用户点选或自由输入。 */
  options: AskUserOption[]
  /** 是否允许多选（仅对选项生效；自由输入总是单值）。 */
  multiSelect: boolean
  /** 是否必答：为 true 时用户不能跳过（只能选择/输入后提交）。 */
  required: boolean
  /** 超时截止时间（epoch ms）：到点 main 侧自动按「跳过」处理；0 = 一直等待。 */
  expiresAt: number
}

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

/** settings 表中存储的「上次使用模型」key（语义：新建会话沿用此项）。 */
export const SETTING_DEFAULT_MODEL = SETTING_KEYS.defaultModel
export const SETTING_DEFAULT_SYSTEM_PROMPT = SETTING_KEYS.defaultSystemPrompt
/** settings 表中存储的「上次使用思考级别」key（语义：新建会话继承最近一次手动选择）。 */
export const SETTING_DEFAULT_THINKING_LEVEL = SETTING_KEYS.defaultThinkingLevel

/** settings 表中存储的「关闭窗口时最小化到托盘」key（默认关闭：关窗即退出/关闭）。 */
export const SETTING_CLOSE_TO_TRAY = SETTING_KEYS.closeToTray

/** 全局快捷键：是否启用（默认启用，用户可在设置中关闭）。 */
export const SETTING_GLOBAL_SHORTCUT_ENABLED = SETTING_KEYS.globalShortcutEnabled
/** 全局快捷键：呼出/隐藏主窗口的组合键（Electron Accelerator 字符串）。 */
export const SETTING_GLOBAL_SHORTCUT_ACCELERATOR = SETTING_KEYS.globalShortcutAccelerator
/**
 * 默认全局快捷键：Ctrl/⌘ + Shift + Space。
 * 避开常见冲突：⌘Space/Option+Space（macOS 聚焦搜索、输入法）、Ctrl+Space（中文输入法切换）、
 * Ctrl+Shift+Space 在主流 IDE 中仅作编辑器内补全提示，不占用系统级。
 */
export const DEFAULT_GLOBAL_SHORTCUT_ACCELERATOR = 'CommandOrControl+Shift+Space'
export const DEFAULT_GLOBAL_SHORTCUT_ENABLED = true

/** 标题栏模式：native = 平台原生（macOS 红绿灯 / Windows·Linux 系统标题栏）；custom = 自绘标题栏。 */
export type TitleBarMode = 'custom' | 'native'
/** settings 表中存储的「标题栏模式」key（默认 native：优先使用当前平台的原生窗口栏）。 */
export const SETTING_TITLE_BAR_MODE = SETTING_KEYS.titleBarMode

/** 主题模式：对齐 nativeTheme.themeSource（light / dark / system）。 */
export type ThemeMode = 'light' | 'dark' | 'system'
/** settings 表中存储的「主题模式」key（默认 system）。主进程以此为唯一真源驱动 nativeTheme。 */
export const SETTING_THEME_MODE = SETTING_KEYS.themeMode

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

/** settings 表中存储的「设置窗口当前激活 tab」key：打开设置窗口时恢复上次位置；
 * 跨窗口导航（如「管理工作区」）也先写入该值，渲染层挂载时读取，
 * 避免推送事件早于监听器注册而丢失（首次创建设置窗口时）。 */
export const SETTING_SETTINGS_TAB = SETTING_KEYS.settingsTab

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

/** settings 表中存储的「桌面通知」开关 key（默认开启；关闭后不弹系统通知）。 */
export const SETTING_NOTIFICATIONS_ENABLED = SETTING_KEYS.notificationsEnabled

/** settings 表中存储的「启动时自动检查更新」开关 key（默认开启；仅打包版生效）。 */
export const SETTING_AUTO_UPDATE_ENABLED = SETTING_KEYS.autoUpdateEnabled

/** settings 表中存储的「长期记忆」开关 key（控制记忆工具可用性；记忆注入不受影响，默认开启）。 */
export const SETTING_MEMORY_ENABLED = SETTING_KEYS.memoryEnabled

/** settings 表中存储的「本地技能」总开关 key（技能工具注入，默认开启）。 */
export const SETTING_SKILLS_ENABLED = SETTING_KEYS.skillsEnabled

/** settings 表中存储的「知识库」总开关 key（知识库检索工具注入，默认开启）。 */
export const SETTING_KB_ENABLED = SETTING_KEYS.kbEnabled

/** settings 表中存储的「消息搜索」总开关 key（历史消息搜索工具注入，默认关闭）。 */
export const SETTING_MESSAGE_SEARCH_ENABLED = SETTING_KEYS.messageSearchEnabled

/** settings 表中存储的「知识库 embedding 配置」key（JSON，见 knowledge-service 的 KbEmbeddingSettings）。 */
export const SETTING_KB_EMBEDDING_CONFIG = SETTING_KEYS.kbEmbeddingConfig

/** settings 表中存储的「单次 run 最大轮次」key（防工具死循环，默认 DEFAULT_MAX_TURNS_PER_RUN）。 */
export const SETTING_MAX_TURNS_PER_RUN = SETTING_KEYS.maxTurnsPerRun

/**
 * settings 表中存储的「自动压缩」开关与阈值 key：
 * 发送消息前估算未压缩上下文的 token 量，达到模型窗口的阈值百分比时静默摘要旧历史。
 */
export const SETTING_AUTO_COMPRESS_ENABLED = SETTING_KEYS.autoCompressEnabled
export const SETTING_AUTO_COMPRESS_THRESHOLD = SETTING_KEYS.autoCompressThreshold

/** 自动压缩默认值：开启，未压缩上下文达到窗口 75% 时触发。 */
export const DEFAULT_AUTO_COMPRESS_ENABLED = true
export const DEFAULT_AUTO_COMPRESS_THRESHOLD = 75

/**
 * 技能搜索（find_skill）可选的数据源。
 * - byte：字节跳动火山引擎 Find Skill（findskill.com，开放 API skills.volces.com/v1）
 * - tencent：腾讯云 SkillHub（skillhub.cn，开放 API api.skillhub.cn）
 */
export type FindSkillSource = 'byte' | 'tencent'

/** 数据源展示名（renderer 设置页选择器用）。 */
export const FIND_SKILL_SOURCE_LABELS: Record<FindSkillSource, string> = {
  byte: '字节 Find Skill',
  tencent: '腾讯 SkillHub'
}

/** 数据源主页（renderer 设置页跳转用）。 */
export const FIND_SKILL_SOURCE_HOMEPAGES: Record<FindSkillSource, string> = {
  byte: 'https://findskill.com/',
  tencent: 'https://skillhub.cn/skills'
}

/**
 * 已安装技能的来源：内置（随应用出厂预装，见 skills-store 的 seedBuiltinSkills）或平台安装。
 * 比 FindSkillSource 多出 'builtin'，用于 manifest 中 InstalledSkill.source 的取值。
 */
export type InstalledSkillSource = FindSkillSource | 'builtin'

/** 已安装技能来源展示名（renderer 技能管理页已安装列表标签用）。 */
export const SKILL_SOURCE_LABELS: Record<InstalledSkillSource, string> = {
  builtin: '内置',
  byte: '字节 Find Skill',
  tencent: '腾讯 SkillHub'
}

/** settings 表中存储的「技能搜索数据源」key。 */
export const SETTING_FIND_SKILL_SOURCE = SETTING_KEYS.findSkillSource

/** settings 表中存储的「欢迎页最近一批 AI 建议」key（string[]）。
 * 新会话优先展示该批建议（跨会话/重启复用），点「换一批」才重新生成并覆盖。
 */
export const SETTING_WELCOME_SUGGESTIONS = SETTING_KEYS.welcomeSuggestions

/**
 * 对话展示方式（纯渲染偏好，main 侧不参与逻辑）：
 * - detailed：详细——每次工具调用一张卡，参数/结果就地展开（排查问题、复盘用）；
 * - compact：简约——一轮里的思考与工具调用聚合成「工作摘要」，
 *   运行中逐条实时显示，完成后收成一行「N 步 · 用时 Xs」，展开仍可看到每一步。
 */
export type ChatDisplayMode = 'detailed' | 'compact'

/** settings 表中存储的「对话展示方式」key。 */
export const SETTING_CHAT_DISPLAY_MODE = SETTING_KEYS.chatDisplayMode

/** 默认简约：主流客户端（ChatGPT / Claude / Cursor）的默认形态，过程折叠但保留证据。 */
export const DEFAULT_CHAT_DISPLAY_MODE: ChatDisplayMode = 'compact'

/** 展示方式展示名（设置页 / 切换按钮文案用）。 */
export const CHAT_DISPLAY_MODE_LABELS: Record<ChatDisplayMode, string> = {
  compact: '简约',
  detailed: '详细'
}

/** settings 表中存储的「agent.md 注入上限」key（字符数，正整数）。
 * 仅限制注入系统提示词的常驻摘要长度；agent.md 文件本身不受限，完整内容由 Agent 按需 read_file。
 */
export const SETTING_AGENT_MD_INJECTION_CHARS = SETTING_KEYS.agentMdInjectionChars

/** settings 表中存储的「bash 工具额外环境变量」key（Record<string, string>）。
 * 用户手动配置、独立于 shell 环境的变量；bash 子进程最终环境 =
 * 应用自身 process.env < 自动抓取的 shell 环境（getShellEnv） < 此处手动配置。
 */
export const SETTING_AGENT_ENV = SETTING_KEYS.agentEnv

// ==================== 沙箱（bash Sandbox Runtime）====================

/**
 * settings 表中存储的 bash 沙箱配置 key。
 * - enabled：总开关（默认关闭 = 维持现状直跑；开启后命令进程被 OS 级沙箱约束）
 * - writableRoots：用户追加的可写根（绝对路径 string[]）。命令所在工作区目录自动可写，
 *   无需在此登记；列表用于追加工作区外的授权目录（如全局包缓存 ~/.npm 等）
 * - denyReadRoots：禁止读取的目录（绝对路径 string[]）。默认全局可读，此处做减法
 * - networkAllowlist：域名白名单（srt 代理执行，默认拒全；开启沙箱后按此名单放行，
 *   内置一组常用开发站点兜底，可按需增删）
 */
export const SETTING_SANDBOX_ENABLED = SETTING_KEYS.sandboxEnabled
export const SETTING_SANDBOX_WRITABLE_ROOTS = SETTING_KEYS.sandboxWritableRoots
export const SETTING_SANDBOX_DENY_READ_ROOTS = SETTING_KEYS.sandboxDenyReadRoots
export const SETTING_SANDBOX_NETWORK_ALLOWLIST = SETTING_KEYS.sandboxNetworkAllowlist

/**
 * settings 表中存储的「沙箱提权通道」总开关 key（boolean，默认开启）。
 * 开启时：越界写可经用户批准提权（仅本次 / 本会话允许）；关闭时：越界一律硬拒，
 * 不提供任何提权入口（面向高安全 / 企业场景，对齐 Claude 的 allowUnsandboxedCommands）。
 * 该开关永远无法让「跳过工具确认 / 计划已批准」自动放行提权（见 permission.ts 红线）。
 */
export const SETTING_SANDBOX_ESCALATION_ENABLED = SETTING_KEYS.sandboxEscalationEnabled

/** 沙箱提权通道默认开启（关闭 = 恢复「越界直接硬拒」的严格行为）。 */
export const DEFAULT_SANDBOX_ESCALATION_ENABLED = true

/** 沙箱默认关闭（开启会改变命令行为，须用户显式打开）。 */
export const DEFAULT_SANDBOX_ENABLED = false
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

/**
 * settings 表中存储的「MCP 工具调用次数」key（Record<"serverId::tool", number>）。
 * 供 mcp_tools 目录按使用热度排序（无记录时按名称/描述相关度排序），仅 main 侧读写。
 */
export const SETTING_MCP_TOOL_USAGE = SETTING_KEYS.mcpToolUsage

/** 未配置时的默认数据源。 */
export const DEFAULT_FIND_SKILL_SOURCE: FindSkillSource = 'byte'

/**
 * 已安装技能条目（skills 目录 manifest.json 中的一条）。
 * 技能落盘于 {userData}/skills/{id}/（标准 Agent Skills 结构：SKILL.md + 可选 scripts/references）。
 * 跨进程共享：renderer 技能管理页展示用，main 侧由 skills-store 维护。
 */
export interface InstalledSkill {
  /** 技能目录名（唯一标识，也是 manifest 中技能条目的 id）。 */
  id: string
  /** 技能名（SKILL.md frontmatter name，缺失时回退到 slug 末段）。 */
  name: string
  /** 一句话用途说明（SKILL.md frontmatter description / 平台返回的 description）。 */
  description: string
  /** 来源：内置（builtin）或安装来源平台（byte/tencent）。 */
  source: InstalledSkillSource
  /** 平台侧完整技能标识（如 volcengine/las/byted-las-pdf-parse-doubao）。 */
  slug: string
  /** 版本号（解析自 SKILL.md frontmatter，缺失时为空）。 */
  version: string
  /** 平台展示的下载量（仅展示用）。 */
  downloads: number
  /** 详情页链接（仅展示用）。 */
  homepage?: string
  /** 安装时间（ms）。 */
  installedAt: number
  /** 是否启用：停用后 Agent 无法发现（read_skill 清单）也无法读取该技能，聊天框亦不可选择。 */
  enabled: boolean
  /** 技能目录中的文件总数（含 SKILL.md）。 */
  fileCount: number
  /**
   * 是否存在 SKILL.md 之外的文件（scripts/ 等）。
   * 字节来源仅落 SKILL.md 文本（平台未开放完整包下载），为 true 时表示脚本未随包安装。
   */
  hasExtraFiles: boolean
}

/** 未配置最大轮次时的默认值（一轮 = 一次模型调用）。 */
export const DEFAULT_MAX_TURNS_PER_RUN = 40

/** 达到最大轮次自动中止时推给 renderer 的错误提示（展示实际配置值）。 */
export function maxTurnsReachedMessage(maxTurns: number): string {
  return `已达最大轮次限制（${maxTurns} 轮），已自动停止。建议简化任务或分段进行。`
}

/**
 * 内置系统提示的「结构版本」。
 *
 * 改动 buildSystemCapabilitySections 里的固定段落（例如新增「产物交付」约定）时把它 +1：
 * 应用启动时比对 settings 里的记录值，不一致就清空全部会话的提示快照，
 * 让存量会话也用上新提示（代价是该会话下一轮失去前缀缓存，只发生一次）。
 * 不改这个常量，老会话会一直沿用旧提示。
 */
export const SYSTEM_PROMPT_REVISION = 3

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
 * - Windows：PATH 有 bash（Git Bash）时为 bash，否则 PowerShell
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

/**
 * settings 表中存储的工具启用状态 key。
 * 值为 Record<toolName, boolean>，仅记录用户显式覆盖；未记录的工具走默认值。
 */
export const SETTING_ENABLED_TOOLS = SETTING_KEYS.enabledTools

/** 工具信息（renderer 工具开关 UI 用，不含工具实现，避免跨进程类型耦合）。 */
export interface ToolInfo {
  name: string
  label: string
  description: string
  enabled: boolean
}
