/**
 * settings 表键名的**唯一真源**。
 *
 * 设计目标：让「新增设置项忘了注册白名单」从运行时故障变成编译期报错。
 * - 所有 `SETTING_*` 常量都必须派生自本对象（`= SETTING_KEYS.xxx`）；
 * - `main/database/settings.ts` 的校验表类型为 `Record<SettingKey, Validator>`，
 *   少写或写错一个 key，`pnpm typecheck` 直接失败；
 * - `setSetting` / `getSetting` / `deleteSetting` 的参数类型是 `SettingKey`，
 *   传未登记的键（哪怕是字面量）也会在编译期被拒绝。
 *
 * 属性名用语义化 camelCase，值才是真正落库的字符串（历史原因存在带 `domain.name`
 * 点号分隔的键，保持原值不变，避免破坏已存数据）。
 */
export const SETTING_KEYS = {
  // ---- 模型与对话 ----
  defaultModel: 'defaultModel',
  defaultSystemPrompt: 'defaultSystemPrompt',
  defaultThinkingLevel: 'defaultThinkingLevel',
  maxTurnsPerRun: 'maxTurnsPerRun',
  enabledTools: 'enabledTools',
  autoCompressEnabled: 'autoCompressEnabled',
  autoCompressThreshold: 'autoCompressThreshold',
  welcomeSuggestions: 'welcomeSuggestions',
  chatDisplayMode: 'chat.displayMode',

  // ---- 功能开关 ----
  notificationsEnabled: 'notificationsEnabled',
  autoUpdateEnabled: 'autoUpdate.enabled',
  memoryEnabled: 'memoryEnabled',
  skillsEnabled: 'skillsEnabled',
  kbEnabled: 'kbEnabled',
  messageSearchEnabled: 'messageSearchEnabled',
  findSkillSource: 'findSkillSource',

  // ---- 知识库 ----
  kbEmbeddingConfig: 'kb.embeddingConfig',

  // ---- 联网搜索 ----
  webSearchApiKey: 'webSearchApiKey',

  // ---- 窗口与外观 ----
  alwaysOnTop: 'window.alwaysOnTop',
  closeToTray: 'window.closeToTray',
  titleBarMode: 'window.titleBarMode',
  themeMode: 'appearance.theme',
  themeColor: 'appearance.themeColor',
  settingsTab: 'ui.settingsTab',
  openWorkspaces: 'workspace.openWindows',

  // ---- 全局快捷键 ----
  globalShortcutEnabled: 'shortcut.enabled',
  globalShortcutAccelerator: 'shortcut.accelerator',

  // ---- 权限 ----
  bashAllowlist: 'bashAllowlist',
  permissionAutoApprove: 'permission.autoApprove',
  permissionTimeoutSec: 'permission.timeoutSec',

  // ---- bash 沙箱 ----
  sandboxEnabled: 'sandbox.enabled',
  sandboxEscalationEnabled: 'sandbox.escalationEnabled',
  sandboxWritableRoots: 'sandbox.writableRoots',
  sandboxDenyReadRoots: 'sandbox.denyReadRoots',
  sandboxNetworkAllowlist: 'sandbox.networkAllowlist',

  // ---- Agent ----
  agentMdInjectionChars: 'agent.agentMdInjectionChars',
  agentEnv: 'agent.env',
  mcpToolUsage: 'mcp.toolUsage',

  // ---- 语音 ----
  voiceApiKey: 'voice.apiKey',
  voiceRegion: 'voice.region',
  voiceLanguage: 'voice.language',
  voiceTtsVoice: 'voice.ttsVoice',
  voiceTtsStyle: 'voice.ttsStyle',
  voiceSilenceSec: 'voice.silenceSec',
  voiceFastChannel: 'voice.fastChannel',
  voiceToolPhrases: 'voice.toolPhrases'
} as const

/** 全部合法的设置键（落库字符串的字面量联合）。 */
export type SettingKey = (typeof SETTING_KEYS)[keyof typeof SETTING_KEYS]

/** 运行时枚举（用于校验表覆盖性断言 / 迁移脚本）。 */
export const ALL_SETTING_KEYS = Object.values(SETTING_KEYS) as SettingKey[]
