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
 * 思考级别 / 模型定位键已移到 @shared/app-config（渲染层也要用，不该 import 主进程）。
 * 这里 re-export 保持 main 侧既有 import 路径不变。
 */
export { THINKING_LEVELS, isThinkingLevel, formatModelKey, parseModelKey } from '@shared/app-config'
export type { ThinkingLevel, ModelKey } from '@shared/app-config'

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
   * AI 辅助审核给出的「需要人工确认」的理由（≤40 字）。
   * 仅 review 档且 AI 判 ask 时携带；ask 档 / auto 档 / AI 放行的请求没有该字段。
   */
  reviewNote?: string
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
 * AI 辅助审核「自动放行」的留痕事件。
 * main 在 review 档下由审核器判 allow 时推送（不产生交互请求，用户无需操作），
 * renderer 收到后给对应工具卡片挂一个「AI 审核」标记，理由可在卡片上查看。
 * 与 ToolPermissionRequest.reviewNote 的区别：那个是「AI 建议你来确认」，这个是「AI 已放行」。
 */
export interface ToolAutoReviewNotice {
  sessionId: string
  /** 对应 assistant 消息流中 toolCall 块的 id。 */
  toolCallId: string
  toolName: string
  /** 被放行操作的摘要（命令原文 / 路径）。 */
  summary: string
  /** 放行理由（≤40 字）。 */
  reason: string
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

/**
 * 设置窗口的 tab 键与合法集合。
 *
 * 真源在 @shared/app-config（渲染层导航、搜索索引、主进程校验共用一份）；
 * 这里只做转出，避免以前那种「主进程写一份、渲染层写一份」的漂移。
 * `usage / skills / mcp` 已合并进 models / tools，但仍留在合法集合里，
 * 好让已存配置与 Agent 指令继续可解析（渲染层会重定向到对应页）。
 */
export {
  SETTINGS_TAB_KEYS,
  SETTINGS_NAV_TABS,
  SETTING_SETTINGS_TAB,
  type SettingsTabKey
} from '@shared/app-config'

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

// 系统提示词拼装已移到 @shared/system-prompt（渲染层设置页也要展示同一份文本）。
export { buildDefaultSystemPrompt, buildSystemCapabilitySections } from '@shared/system-prompt'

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
