import type { SettingKey } from './setting-keys'

/**
 * 设置键的**人话名**（设置页「AI 修改记录」等展示用）。
 *
 * 只放展示文案，不放校验/范围（那是 main 侧 app_settings 白名单的职责）。
 * 未列出的键回退显示原始 key，保证新增设置项不会因为漏登记而显示空白。
 */
export const SETTING_LABELS: Partial<Record<SettingKey, string>> = {
  defaultModel: '上次使用模型',
  defaultSystemPrompt: '默认系统提示词',
  defaultThinkingLevel: '默认思考级别',
  maxTurnsPerRun: '单轮最大步数',
  enabledTools: '工具启用状态',
  autoCompressEnabled: '自动压缩上下文',
  autoCompressThreshold: '自动压缩阈值',
  welcomeSuggestions: '欢迎页建议',
  'chat.displayMode': '对话展示方式',
  notificationsEnabled: '桌面通知',
  'autoUpdate.enabled': '自动更新',
  memoryEnabled: '长期记忆开关',
  skillsEnabled: '技能总开关',
  kbEnabled: '知识库总开关',
  messageSearchEnabled: '历史消息搜索',
  findSkillSource: '技能搜索数据源',
  'kb.embeddingConfig': '知识库 embedding 配置',
  webSearchApiKey: '联网搜索 API Key',
  'window.alwaysOnTop': '窗口置顶',
  'window.closeToTray': '关闭到托盘',
  'window.titleBarMode': '标题栏模式',
  'appearance.theme': '主题模式',
  'appearance.themeColor': '主题色',
  'ui.settingsTab': '设置页位置',
  'workspace.openWindows': '打开的窗口',
  'shortcut.enabled': '全局快捷键开关',
  'shortcut.accelerator': '全局快捷键',
  bashAllowlist: 'bash 白名单',
  'permission.autoApprove': '跳过工具确认',
  'permission.timeoutSec': '工具确认超时',
  'sandbox.enabled': 'bash 沙箱',
  'sandbox.escalationEnabled': '沙箱提权通道',
  'sandbox.writableRoots': '沙箱可写目录',
  'sandbox.denyReadRoots': '禁止读取目录',
  'sandbox.networkAllowlist': '沙箱网络白名单',
  'agent.agentMdInjectionChars': '项目说明注入上限',
  'agent.env': 'bash 环境变量',
  'mcp.toolUsage': 'MCP 调用统计',
  'voice.apiKey': '语音 API Key',
  'voice.region': '语音接入区域',
  'voice.language': '语音识别语言',
  'voice.ttsVoice': '语音音色',
  'voice.ttsStyle': '语音风格',
  'voice.silenceSec': '语音断句阈值',
  'voice.fastChannel': '语音快通道',
  'voice.toolPhrases': '语音播报工具过程'
}

/** 取展示名（未登记则回退原始 key）。 */
export function settingLabel(key: string): string {
  return SETTING_LABELS[key as SettingKey] ?? key
}
