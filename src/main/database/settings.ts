import type { DatabaseSync } from 'node:sqlite'
import type { SettingRow } from './types'
import { isThemeColorKey } from '../infra/theme-palettes'
import { isValidAccelerator } from '@shared/accelerator'
import { type SettingKey } from '@shared/setting-keys'
import {
  SETTINGS_TAB_KEYS,
  SETTING_GLOBAL_SHORTCUT_ACCELERATOR,
  SETTING_GLOBAL_SHORTCUT_ENABLED,
  SETTING_VOICE_API_KEY,
  SETTING_VOICE_REGION,
  SETTING_VOICE_LANGUAGE,
  SETTING_VOICE_TTS_VOICE,
  SETTING_VOICE_TTS_STYLE,
  SETTING_VOICE_SILENCE_SEC,
  SETTING_VOICE_FAST_CHANNEL,
  SETTING_VOICE_TOOL_PHRASES,
  SETTING_MCP_TOOL_USAGE,
  type SettingsTabKey
} from '../agent/types'

/**
 * settings 表写入白名单 + 值类型校验。
 *
 * 类型是 `Record<SettingKey, Validator>`：key 清单来自 `@shared/setting-keys` 这个唯一真源，
 * 因此**少写一个 key 或写错 key 都无法通过 typecheck**，不必再靠「记得去注册」。
 * 运行时仍保留未知 key 抛错，用于兜住跨进程传入的非法字符串（IPC 无类型约束）。
 */
const SETTING_VALIDATORS: Record<SettingKey, (v: unknown) => boolean> = {
  /** 上次使用模型（ModelKey 的 JSON 字符串，见 formatModelKey）。 */
  defaultModel: (v) => typeof v === 'string',
  defaultSystemPrompt: (v) => typeof v === 'string',
  /** 上次使用思考级别（ThinkingLevel 字符串，读写两侧均按枚举校验；新建会话继承）。 */
  defaultThinkingLevel: (v) => typeof v === 'string',
  /** 单次 run 最大轮次（正整数）。 */
  maxTurnsPerRun: (v) => typeof v === 'number' && Number.isInteger(v) && v > 0,
  /** 工具启用覆盖（toolName → boolean 的对象）。 */
  enabledTools: (v) =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.values(v).every((x) => typeof x === 'boolean'),
  /** Tavily API Key（safeStorage 加密后的 base64 字符串）。 */
  webSearchApiKey: (v) => typeof v === 'string',
  /** 技能搜索（find_skill）数据源：字节 Find Skill / 腾讯 SkillHub。 */
  findSkillSource: (v) => v === 'byte' || v === 'tencent',
  /** 桌面通知开关（默认开启）。 */
  notificationsEnabled: (v) => typeof v === 'boolean',
  /** 启动时自动检查更新（默认开启；仅打包版生效，见 update-service.ts）。 */
  'autoUpdate.enabled': (v) => typeof v === 'boolean',
  /** 长期记忆开关（控制记忆读写工具是否可用；记忆注入不受此开关影响）。 */
  memoryEnabled: (v) => typeof v === 'boolean',
  /** 本地技能总开关（技能工具注入）。 */
  skillsEnabled: (v) => typeof v === 'boolean',
  /** 知识库总开关（知识库检索工具注入）。 */
  kbEnabled: (v) => typeof v === 'boolean',
  /** 消息搜索工具开关（search_messages 是否注入，默认关闭；见 agent/tools/index.ts）。 */
  messageSearchEnabled: (v) => typeof v === 'boolean',
  /** 知识库 embedding 配置（JSON 字符串，见 knowledge-service 的 KbEmbeddingSettings）。 */
  'kb.embeddingConfig': (v) => typeof v === 'string',
  /** 自动压缩开关（boolean）与阈值（0~100 的百分比数值）。 */
  autoCompressEnabled: (v) => typeof v === 'boolean',
  autoCompressThreshold: (v) => typeof v === 'number' && v > 0 && v <= 100,
  /** 窗口置顶偏好。 */
  'window.alwaysOnTop': (v) => typeof v === 'boolean',
  /** 关闭窗口时最小化到托盘（默认关闭）。 */
  'window.closeToTray': (v) => typeof v === 'boolean',
  /** 标题栏模式：custom 自绘 / native 平台原生（macOS 红绿灯、Windows·Linux 系统标题栏）。 */
  'window.titleBarMode': (v) => v === 'custom' || v === 'native',
  // ---- 全局快捷键（key 见 agent/types.ts SETTING_GLOBAL_SHORTCUT_*）----
  /** 全局快捷键总开关（默认开启）。 */
  [SETTING_GLOBAL_SHORTCUT_ENABLED]: (v) => typeof v === 'boolean',
  /** 呼出主窗口的组合键（规范化 Accelerator，写入前按 @shared/accelerator 校验）。 */
  [SETTING_GLOBAL_SHORTCUT_ACCELERATOR]: (v) => typeof v === 'string' && isValidAccelerator(v),
  /** 主题模式：light / dark / system（主进程 nativeTheme.themeSource 唯一真源）。 */
  'appearance.theme': (v) => v === 'light' || v === 'dark' || v === 'system',
  /** 全局默认主题色（ThemeColorKey；未自定义主题色的工作区跟随）。 */
  'appearance.themeColor': isThemeColorKey,
  /** 设置窗口当前激活 tab（打开设置窗口时恢复；跨窗口导航也经此传递）。 */
  'ui.settingsTab': (v) => typeof v === 'string' && SETTINGS_TAB_KEYS.includes(v as SettingsTabKey),
  /** bash 持久白名单（权限弹窗点「总是允许」的命令，string[]）。 */
  bashAllowlist: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 跳过工具确认（危险工具免确认；破坏性命令除外，见 agent/types.ts SETTING_PERMISSION_AUTO_APPROVE）。 */
  'permission.autoApprove': (v) => typeof v === 'boolean',
  /** 工具确认超时（秒；0 = 一直等待，见 agent/types.ts SETTING_PERMISSION_TIMEOUT_SEC）。 */
  'permission.timeoutSec': (v) => typeof v === 'number' && Number.isFinite(v) && v >= 0,
  // ---- bash 沙箱（key 见 agent/types.ts SETTING_SANDBOX_*）----
  /** 沙箱总开关（默认关闭）。 */
  'sandbox.enabled': (v) => typeof v === 'boolean',
  /** 沙箱提权通道总开关（默认开启；关闭后越界写入一律硬拒）。 */
  'sandbox.escalationEnabled': (v) => typeof v === 'boolean',
  /** 用户追加的可写根（绝对路径 string[]）。 */
  'sandbox.writableRoots': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 禁止读取目录（绝对路径 string[]，默认全局可读）。 */
  'sandbox.denyReadRoots': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 沙箱网络域名白名单（string[]，含可选 :port 后缀）。 */
  'sandbox.networkAllowlist': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 上次退出时打开的工作区窗口（string[]，见 window-manager.ts SETTING_OPEN_WORKSPACES）。 */
  'workspace.openWindows': (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 欢迎页最近一批 AI 建议（string[]，见 agent/types.ts SETTING_WELCOME_SUGGESTIONS）。 */
  welcomeSuggestions: (v) => Array.isArray(v) && v.every((x) => typeof x === 'string'),
  /** 对话展示方式：detailed 详细（每步一张卡）/ compact 简约（过程折叠成工作摘要）。 */
  'chat.displayMode': (v) => v === 'detailed' || v === 'compact',
  /** agent.md 注入系统提示词的上限（字符数，正整数；见 agent/types.ts SETTING_AGENT_MD_INJECTION_CHARS）。 */
  'agent.agentMdInjectionChars': (v) => typeof v === 'number' && Number.isInteger(v) && v > 0,
  /** bash 工具额外环境变量（Record<string, string>，见 agent/types.ts SETTING_AGENT_ENV）。 */
  'agent.env': (v) =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.entries(v).every(
      ([k, val]) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(k) && typeof val === 'string'
    ),
  /** MCP 工具调用次数（Record<"serverId::tool", number>，见 agent/types.ts SETTING_MCP_TOOL_USAGE）。 */
  [SETTING_MCP_TOOL_USAGE]: (v) =>
    typeof v === 'object' &&
    v !== null &&
    !Array.isArray(v) &&
    Object.values(v).every((x) => typeof x === 'number' && Number.isFinite(x) && x >= 0),
  // ---- 语音对话（key 见 agent/types.ts SETTING_VOICE_*）----
  /** MiMo 语音 API Key（safeStorage 加密后的 base64 字符串，明文不进渲染进程）。 */
  [SETTING_VOICE_API_KEY]: (v) => typeof v === 'string',
  /** MiMo 语音接入区域。 */
  [SETTING_VOICE_REGION]: (v) => v === 'cn' || v === 'global',
  /** ASR 识别语言。 */
  [SETTING_VOICE_LANGUAGE]: (v) => v === 'auto' || v === 'zh' || v === 'en',
  /** TTS 音色 id（VOICE_PRESETS 之一；写库不强制枚举，回读时按预设兜底）。 */
  [SETTING_VOICE_TTS_VOICE]: (v) => typeof v === 'string',
  /** TTS 风格指令（自然语言描述，可为空串）。 */
  [SETTING_VOICE_TTS_STYLE]: (v) => typeof v === 'string',
  /** VAD 断句静音阈值（秒，0.1~5）。 */
  [SETTING_VOICE_SILENCE_SEC]: (v) =>
    typeof v === 'number' && Number.isFinite(v) && v >= 0.1 && v <= 5,
  /** 语音快通道（跳过工具 + 关思考）。 */
  [SETTING_VOICE_FAST_CHANNEL]: (v) => typeof v === 'boolean',
  /** 工具/状态提示语播报开关（朗读前逐次读取，见 voice-service.ts）。 */
  [SETTING_VOICE_TOOL_PHRASES]: (v) => typeof v === 'boolean'
}

/** 该 key 是否已在白名单注册（供单测守卫：新增 SETTING_* 常量必须同步注册）。 */
export function isRegisteredSettingKey(key: string): boolean {
  return Object.hasOwn(SETTING_VALIDATORS, key)
}

/** 设置项域 API（index.ts 组装进 db 门面）。 */
export interface SettingsApi {
  getSetting<T = unknown>(key: SettingKey): T | undefined
  /** 批量读取：一次 SQL 取回多个 key，降低渲染层冷启动的 IPC 往返次数。 */
  getSettings(keys: SettingKey[]): Record<string, unknown>
  setSetting(key: SettingKey, value: unknown): void
  deleteSetting(key: SettingKey): void
}

/** 设置项（JSON 值）读写。 */
export function createSettingsApi(db: DatabaseSync): SettingsApi {
  return {
    getSetting<T = unknown>(key: SettingKey): T | undefined {
      const row = db.prepare('SELECT * FROM settings WHERE key = ?').get(key) as unknown as
        | SettingRow
        | undefined
      if (!row) return undefined
      return JSON.parse(row.value) as T
    },

    getSettings(keys: SettingKey[]): Record<string, unknown> {
      const result: Record<string, unknown> = {}
      if (keys.length === 0) return result
      const placeholders = keys.map(() => '?').join(', ')
      const stmt = db.prepare(`SELECT key, value FROM settings WHERE key IN (${placeholders})`)
      const rows = stmt.all(...keys) as unknown as SettingRow[]
      for (const row of rows) {
        result[row.key] = JSON.parse(row.value)
      }
      return result
    },

    setSetting(key: SettingKey, value: unknown): void {
      // 类型层已保证 key 来自 SETTING_KEYS，但 IPC 传入的是未经类型检查的字符串，
      // 这里仍按 string 索引并保留未知 key 抛错（跨版本 / 手写 IPC 调用的兜底）。
      const validate = (
        SETTING_VALIDATORS as Record<string, ((v: unknown) => boolean) | undefined>
      )[key]
      if (!validate) {
        throw new Error(
          `未知的设置项: ${key}（如需新增请先在 @shared/setting-keys 登记并补校验规则）`
        )
      }
      if (!validate(value)) {
        throw new Error(`设置项值非法: ${key}=${JSON.stringify(value)}`)
      }
      db.prepare(
        `INSERT INTO settings (key, value)
         VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`
      ).run(key, JSON.stringify(value))
    },

    deleteSetting(key: SettingKey): void {
      db.prepare('DELETE FROM settings WHERE key = ?').run(key)
    }
  }
}
