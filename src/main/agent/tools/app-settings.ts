import { Type } from '@earendil-works/pi-ai'
import type { AgentTool } from '@earendil-works/pi-agent-core'
import { SETTING_KEYS, type SettingKey } from '@shared/setting-keys'
import { db } from '../../database'
import { THEME_COLOR_KEYS } from '../../infra/theme-palettes'
import { rendererClientFor } from '../../infra/render-client'
import { writeSettingValue } from '../../services/setting-writer'
import { openSettingsWindow } from '../../infra/window-manager'
import { setPendingSettingFocus } from '../../infra/setting-focus'
import {
  SETTING_DEFAULT_SYSTEM_PROMPT,
  SETTING_DEFAULT_THINKING_LEVEL,
  SETTING_MAX_TURNS_PER_RUN,
  SETTING_NOTIFICATIONS_ENABLED,
  SETTING_MEMORY_ENABLED,
  SETTING_SKILLS_ENABLED,
  SETTING_KB_ENABLED,
  SETTING_MESSAGE_SEARCH_ENABLED,
  SETTING_AUTO_COMPRESS_ENABLED,
  SETTING_AUTO_COMPRESS_THRESHOLD,
  SETTING_CHAT_DISPLAY_MODE,
  SETTING_FIND_SKILL_SOURCE,
  SETTING_ENABLED_TOOLS,
  SETTING_WELCOME_SUGGESTIONS,
  SETTING_AGENT_MD_INJECTION_CHARS,
  SETTING_PERMISSION_TIMEOUT_SEC,
  SETTING_THEME_MODE,
  THINKING_LEVELS,
  SETTINGS_TAB_KEYS,
  type SettingsTabKey
} from '../types'
import { listTools } from './index'
import { createLogger } from '../../utils/log'

const log = createLogger('tool:app-settings')

/**
 * Agent 自配置（T1 直写 / T3 只能引导用户填）的白名单与工具实现。
 *
 * 分级原则（见 docs/optimization-plan-2026-12.md 第 4 节）：
 * - T1：表现与行为开关，改错了不会丢数据、不会开安全口子 → 工具可直接写，写后留审计可撤回；
 * - T3：密钥类必须用户亲手输入（工具参数会进消息历史、也会进模型上下文）→ 工具只能打开设置页；
 * - T4：安全边界（沙箱、自动批准、白名单、删会话/工作区）与身份标识类设置 → 一律不在白名单，
 *   工具调用返回「只能由用户在设置页修改」。
 *
 * 白名单是**唯一真源**：schema 输出、写入校验、拒绝文案都从这张表派生。
 */
type SettingKind = 'plain' | 'theme' | 'themeColor' | 'enabledTools'

interface WritableSetting {
  key: SettingKey
  label: string
  kind: SettingKind
  /** 值类型描述（给模型看的，不参与校验）。 */
  type: string
  /** 可选取值（枚举类）。 */
  values?: readonly string[]
  /** 数值范围。 */
  min?: number
  max?: number
  description: string
  /** 自定义校验（返回错误文案表示非法）。 */
  check?: (value: unknown) => string | null
}

/** T1 可直写的设置（顺序即 schema 输出顺序）。 */
const WRITABLE: WritableSetting[] = [
  {
    key: SETTING_THEME_MODE,
    label: '主题模式',
    kind: 'theme',
    type: 'light | dark | system',
    values: ['light', 'dark', 'system'],
    description: '界面亮/暗/跟随系统。'
  },
  {
    key: SETTING_KEYS.themeColor,
    label: '主题色',
    kind: 'themeColor',
    type: 'string',
    values: THEME_COLOR_KEYS,
    description: '全局主题色 key（工作区自定义过主题色的不受影响）。'
  },
  {
    key: SETTING_DEFAULT_SYSTEM_PROMPT,
    label: '默认系统提示词',
    kind: 'plain',
    type: 'string',
    description:
      '新建会话使用的系统提示词；留空 = 内置默认。只影响新建会话（既有会话保持其快照）。',
    check: (v) => (typeof v === 'string' && v.length <= 20000 ? null : '必须是 0~20000 字的字符串')
  },
  {
    key: SETTING_DEFAULT_THINKING_LEVEL,
    label: '默认思考级别',
    kind: 'plain',
    type: 'string',
    values: THINKING_LEVELS,
    description: '新建会话的思考强度（off 表示不思考）。'
  },
  {
    key: SETTING_MAX_TURNS_PER_RUN,
    label: '单轮最大步数',
    kind: 'plain',
    type: 'number',
    min: 1,
    max: 200,
    description: '一次用户输入内 Agent 最多执行多少轮工具调用。',
    check: (v) =>
      typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 200
        ? null
        : '必须是 1~200 的整数'
  },
  {
    key: SETTING_AUTO_COMPRESS_ENABLED,
    label: '自动压缩上下文',
    kind: 'plain',
    type: 'boolean',
    description: '会话接近上下文上限时自动摘要压缩历史。'
  },
  {
    key: SETTING_AUTO_COMPRESS_THRESHOLD,
    label: '自动压缩阈值',
    kind: 'plain',
    type: 'number',
    min: 1,
    max: 100,
    description: '上下文占用百分比达到该值时触发压缩。',
    check: (v) => (typeof v === 'number' && v > 0 && v <= 100 ? null : '必须是 0~100 的数字')
  },
  {
    key: SETTING_NOTIFICATIONS_ENABLED,
    label: '桌面通知',
    kind: 'plain',
    type: 'boolean',
    description: '任务完成时是否发系统通知。'
  },
  {
    key: SETTING_MEMORY_ENABLED,
    label: '长期记忆开关',
    kind: 'plain',
    type: 'boolean',
    description: '关闭后记忆相关工具不可用（已存记忆仍会注入）。'
  },
  {
    key: SETTING_SKILLS_ENABLED,
    label: '技能总开关',
    kind: 'plain',
    type: 'boolean',
    description: '关闭后技能类工具不可用。'
  },
  {
    key: SETTING_KB_ENABLED,
    label: '知识库总开关',
    kind: 'plain',
    type: 'boolean',
    description: '关闭后知识库检索工具不可用。'
  },
  {
    key: SETTING_MESSAGE_SEARCH_ENABLED,
    label: '历史消息搜索',
    kind: 'plain',
    type: 'boolean',
    description: '是否允许 Agent 搜索历史会话消息。'
  },
  {
    key: SETTING_FIND_SKILL_SOURCE,
    label: '技能搜索数据源',
    kind: 'plain',
    type: 'byte | tencent',
    values: ['byte', 'tencent'],
    description: 'find_skill 使用的技能市场。'
  },
  {
    key: SETTING_ENABLED_TOOLS,
    label: '工具启用状态',
    kind: 'enabledTools',
    type: 'Record<工具名, boolean>',
    description:
      '按工具名开关（只提交要改的项即可，会自动与现有开关合并）。工具名可用 app_settings schema 之外的方式获取：见返回值中的 tools 列表。'
  },
  {
    key: SETTING_WELCOME_SUGGESTIONS,
    label: '欢迎页建议',
    kind: 'plain',
    type: 'string[]',
    description: '欢迎页展示的建议问题（最多 8 条，每条不超过 60 字）。',
    check: (v) => {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) return '必须是字符串数组'
      if (v.length > 8) return '最多 8 条'
      if (v.some((x) => (x as string).length > 60)) return '每条不超过 60 字'
      return null
    }
  },
  {
    key: SETTING_AGENT_MD_INJECTION_CHARS,
    label: '项目说明注入上限',
    kind: 'plain',
    type: 'number',
    min: 1000,
    max: 100000,
    description: 'agent.md（项目说明）注入系统提示词的字符上限。',
    check: (v) =>
      typeof v === 'number' && Number.isInteger(v) && v >= 1000 && v <= 100000
        ? null
        : '必须是 1000~100000 的整数'
  },
  {
    key: SETTING_PERMISSION_TIMEOUT_SEC,
    label: '工具确认超时',
    kind: 'plain',
    type: 'number',
    min: 0,
    max: 600,
    description: '等待用户确认的最长秒数，0 表示一直等待。',
    check: (v) => (typeof v === 'number' && v >= 0 && v <= 600 ? null : '必须是 0~600 的数字')
  },
  {
    key: SETTING_CHAT_DISPLAY_MODE,
    label: '对话展示方式',
    kind: 'plain',
    type: 'compact | detailed',
    values: ['compact', 'detailed'],
    description:
      'compact 简约：思考与工具调用折叠成一行「N 步 · 用时」的工作摘要；detailed 详细：每一步一张可展开的卡片。用户嫌过程太吵就用 compact，要排查过程就用 detailed。'
  }
]

/** T3：只能引导用户去设置页填的密钥（工具永不写入、也不接受明文参数）。 */
const INPUT_ONLY: { key: SettingKey; label: string; tab: SettingsTabKey; hint: string }[] = [
  {
    key: SETTING_KEYS.webSearchApiKey,
    label: '联网搜索 API Key（Tavily）',
    tab: 'tools',
    hint: '在「设置 → 工具 → 联网搜索」里填入 Tavily API Key，填好后 web_search 工具即可使用。'
  },
  {
    key: SETTING_KEYS.voiceApiKey,
    label: '语音 API Key（MiMo）',
    tab: 'voice',
    hint: '在「设置 → 语音」里填入 MiMo API Key，填好后即可使用语音对话。'
  }
]

/** 明确拒绝的键（命中时给出「只能用户手动改」的说明，而不是让模型反复试）。 */
const FORBIDDEN_HINTS: Partial<Record<SettingKey, string>> = {
  'sandbox.enabled': '沙箱开关是安全边界，只能由用户在设置页操作。',
  'sandbox.escalationEnabled': '沙箱提权通道是安全边界，只能由用户在设置页操作。',
  'sandbox.writableRoots': '沙箱可写目录是安全边界，只能由用户在设置页操作。',
  'sandbox.denyReadRoots': '禁止读取目录是隐私边界，只能由用户在设置页操作。',
  'sandbox.networkAllowlist': '沙箱网络白名单是安全边界，只能由用户在设置页操作。',
  'permission.autoApprove': '「跳过工具确认」会让危险操作免确认，只能由用户手动开启。',
  bashAllowlist: 'bash 白名单等于长期放行命令，只能由用户手动添加。',
  'autoUpdate.enabled': '自动更新涉及程序自身，不在可写范围。',
  'workspace.openWindows': '窗口状态由应用自己维护，不需要配置。',
  'ui.settingsTab': '内部 UI 状态，不需要配置。',
  defaultModel: '模型选择由用户确定（可用 model_provider 工具管理服务商与模型）。',
  'kb.embeddingConfig': 'embedding 配置由设置页管理（含模型与维度），不在可写范围。',
  'agent.env': 'bash 额外环境变量可能含敏感凭据，只能由用户在设置页维护。',
  'mcp.toolUsage': '内部统计，不需要配置。'
}

/** 查找可写项（含 T3/拒绝判定）。 */
function findWritable(key: string): WritableSetting | undefined {
  return WRITABLE.find((w) => w.key === key)
}

/** schema 文本：可写项 + 不可写项，让模型一次看清边界。 */
function schemaText(): string {
  const lines = ['可直接修改（T1）：']
  for (const w of WRITABLE) {
    const range =
      w.values && w.values.length > 0
        ? `可选值：${w.values.join(' / ')}`
        : w.min !== undefined || w.max !== undefined
          ? `范围：${w.min ?? ''}~${w.max ?? ''}`
          : ''
    lines.push(`- ${w.key}（${w.label}，${w.type}）${range} — ${w.description}`)
  }
  lines.push('', '需要用户自己填写（T3，工具不能写）：')
  for (const i of INPUT_ONLY) lines.push(`- ${i.key}（${i.label}）— ${i.hint}`)
  lines.push(
    '',
    '不可修改（T4，安全边界/身份类）：sandbox.* / permission.autoApprove / bashAllowlist / autoUpdate.enabled / workspace.openWindows / ui.settingsTab / kb.embeddingConfig / agent.env / defaultModel'
  )
  return lines.join('\n')
}

/** 值的紧凑展示（写回结果与审计文案用）：长文本截断、数组折叠。 */
function previewValue(value: unknown): string {
  if (value === undefined) return '（未设置）'
  if (typeof value === 'string') {
    const oneLine = value.replace(/\s+/g, ' ').trim()
    return oneLine.length > 60 ? `「${oneLine.slice(0, 60)}…」` : `「${oneLine}」`
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => previewValue(v)).join(', ')}]`
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) return '{}'
    const shown = entries.slice(0, 4).map(([k, v]) => `${k}=${previewValue(v)}`)
    return `{${shown.join(', ')}${entries.length > 4 ? ', …' : ''}}`
  }
  return `「${String(value)}」`
}

/**
 * 应用单个设置项：校验 → 合并（工具开关）→ 走统一写入路径（含审计与广播）。
 * 返回写后的可读描述；抛错表示该项被拒绝或校验失败。
 */
function applySetting(key: SettingKey, rawValue: unknown): string {
  const spec = findWritable(key)
  if (!spec) {
    const inputOnly = INPUT_ONLY.find((i) => i.key === key)
    if (inputOnly) {
      throw new Error(
        `${key} 是密钥类设置，工具不能写入（明文会留在消息历史里）。请调用 open_app_settings 打开「${inputOnly.tab}」，让用户自己填。`
      )
    }
    throw new Error(FORBIDDEN_HINTS[key] ?? `${key} 不在可写白名单内，只能由用户在设置页修改。`)
  }

  const invalid = spec.check?.(rawValue) ?? null
  if (invalid) throw new Error(`${spec.label}：${invalid}`)
  if (spec.values && spec.values.length > 0) {
    const ok = typeof rawValue === 'string' && spec.values.includes(rawValue)
    if (!ok) throw new Error(`${spec.label}：必须是 ${spec.values.join(' / ')} 之一`)
  }

  const before = db.getSetting(key)

  if (spec.kind === 'enabledTools') {
    const patch = rawValue as Record<string, boolean>
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
      throw new Error('工具启用状态必须是 { 工具名: true/false } 对象')
    }
    const known = new Set(listTools().map((t) => t.name))
    const unknown = Object.keys(patch).filter((n) => !known.has(n))
    if (unknown.length > 0) {
      throw new Error(`未知工具名：${unknown.join(', ')}。可用工具：${[...known].join(', ')}`)
    }
    const current = db.getSetting<Record<string, boolean>>(SETTING_ENABLED_TOOLS) ?? {}
    const changed = Object.entries(patch).filter(([n, v]) => (current[n] ?? true) !== v)
    if (changed.length === 0) return '工具启用状态没有变化'
    writeSettingValue(SETTING_ENABLED_TOOLS, { ...current, ...patch }, 'agent')
    return `工具开关：${changed.map(([n, v]) => `${n} → ${v ? '启用' : '停用'}`).join('，')}`
  }

  if (sameSettingValue(before, rawValue)) return `${spec.label} 已是该值，无需修改`
  writeSettingValue(key, rawValue, 'agent')
  return `${spec.label}：${previewValue(before)} → ${previewValue(rawValue)}`
}

/** 浅比较：避免「改成一样的值」也记一条审计。 */
function sameSettingValue(a: unknown, b: unknown): boolean {
  if (a === b) return true
  try {
    return JSON.stringify(a) === JSON.stringify(b)
  } catch {
    return false
  }
}

// ==================== 工具定义 ====================

const appSettingsParams = Type.Object({
  action: Type.Union([Type.Literal('schema'), Type.Literal('get'), Type.Literal('set')], {
    description: 'schema=列出可修改的设置（先看这个）；get=读取当前值；set=写入 changes 里的项。'
  }),
  keys: Type.Optional(
    Type.Array(Type.String(), { description: 'action=get 时要读取的设置键；不传则读全部可写项。' })
  ),
  changes: Type.Optional(
    Type.Array(
      Type.Object({
        key: Type.String({ description: '设置键（必须来自 schema 输出）。' }),
        value: Type.Unknown({ description: '新值，类型按 schema 中该键的说明。' })
      }),
      { description: 'action=set 时的变更列表（一次可改多项，按顺序应用）。' }
    )
  )
})

export const appSettingsTool: AgentTool<typeof appSettingsParams, { changed: number }> = {
  name: 'app_settings',
  label: '修改应用设置',
  description:
    '读取和修改本应用的设置（主题、思考级别、工具开关、记忆/技能/知识库开关、通知、自动压缩、欢迎建议、项目说明注入上限等）。用户让你「调一下设置」「换个主题」「关掉某个工具」「让界面更适合我」时使用。用法：先 action=schema 看清可改项与取值范围，再一次只改一件事，改完把结果告诉用户。密钥类（API Key）和沙箱、自动批准等安全设置不能通过本工具修改，需要调用 open_app_settings 打开设置页让用户自己填。每次修改都会记录并可撤回。',
  parameters: appSettingsParams,
  executionMode: 'sequential',
  async execute(_toolCallId, p) {
    try {
      if (p.action === 'schema') {
        const tools = listTools().map((t) => `${t.name}${t.enabled ? '' : '（已停用）'}`)
        return {
          content: [
            {
              type: 'text',
              text: `${schemaText()}\n\n当前可用工具（enabledTools 的键）：${tools.join(', ')}`
            }
          ],
          details: { changed: 0 }
        }
      }

      if (p.action === 'get') {
        const requested = p.keys?.length ? p.keys : WRITABLE.map((w) => w.key)
        // 只读白名单内的键：schema/set 的可达范围必须与 get 一致。
        // 否则一次 get 就能读到 agent.env 这类明文凭据（它会进工具结果 → 消息历史 → 下一轮上下文），
        // 而确认卡只显示键名，用户没法判断会读出什么。
        const lines = requested.map((k) => {
          const spec = findWritable(k)
          if (!spec) return `${k} = （不可读取：不在可写白名单内）`
          return `${k}（${spec.label}） = ${previewValue(db.getSetting(spec.key))}`
        })
        return {
          content: [{ type: 'text', text: lines.join('\n') }],
          details: { changed: 0 }
        }
      }

      const changes = p.changes ?? []
      if (changes.length === 0) {
        return {
          content: [{ type: 'text', text: '没有要修改的项：changes 为空。' }],
          details: { changed: 0 }
        }
      }
      const done: string[] = []
      const failed: string[] = []
      for (const c of changes) {
        try {
          done.push(applySetting(c.key as SettingKey, c.value))
        } catch (err) {
          failed.push(err instanceof Error ? err.message : String(err))
        }
      }
      const text = [
        done.length > 0 ? `已修改：\n${done.map((d) => `- ${d}`).join('\n')}` : '',
        failed.length > 0 ? `未修改：\n${failed.map((f) => `- ${f}`).join('\n')}` : '',
        done.length > 0 ? '（可在「设置 → 通用 → AI 修改记录」里撤回）' : ''
      ]
        .filter(Boolean)
        .join('\n')
      return { content: [{ type: 'text', text }], details: { changed: done.length } }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      log.warn('设置操作失败', { error: msg })
      return {
        content: [{ type: 'text', text: `设置操作失败：${msg}` }],
        details: { changed: 0 }
      }
    }
  }
}

/** 允许聚焦的密钥键（设置页对应控件挂了 data-setting-key）。 */
const FOCUSABLE_KEYS = new Set(['webSearchApiKey', 'voice.apiKey'])

const openParams = Type.Object({
  tab: Type.String({
    description:
      '要打开的设置分类：general / workspace / models / usage / tools / skills / sandbox / memory / knowledge / mcp / voice / schedule / data / about。'
  }),
  key: Type.Optional(
    Type.String({
      description:
        '需要用户填写的密钥键（webSearchApiKey / voice.apiKey）：设置页会滚动并聚焦到该输入框。只传键名，绝不传值。'
    })
  ),
  reason: Type.Optional(
    Type.String({ description: '为什么需要用户来这里操作（一句话，会展示给用户）。' })
  )
})

export const openAppSettingsTool: AgentTool<typeof openParams, { tab: string }> = {
  name: 'open_app_settings',
  label: '打开设置页',
  description:
    '打开应用的设置窗口并定位到某个分类，用于让用户亲手填写工具无法代为输入的内容（API Key 等），或查看/调整安全边界设置。只会打开界面，不会修改任何配置。密钥绝不要通过消息发给用户复述，也不要把密钥写进任何工具参数。',
  parameters: openParams,
  executionMode: 'sequential',
  async execute(_toolCallId, p) {
    const tab = (SETTINGS_TAB_KEYS as readonly string[]).includes(p.tab)
      ? (p.tab as SettingsTabKey)
      : 'general'
    try {
      const aw = await openSettingsWindow(tab)
      const focusKey = p.key && FOCUSABLE_KEYS.has(p.key) ? p.key : null
      // 窗口已存在时 openSettingsWindow 只负责显示与聚焦，不会切 tab：
      // 必须像 window-service.openSettingsTab 那样定向推一次 tab 事件（顺带持久化）。
      db.setSetting('ui.settingsTab', tab)
      rendererClientFor(aw).ui.settingsTab(tab)
      if (focusKey) {
        // 双保险：pending 供设置页挂载后自取（首次打开窗口时事件可能早于挂载）;
        // 事件供「窗口已开着」时即时生效。
        setPendingSettingFocus(focusKey)
        setTimeout(() => rendererClientFor(aw).ui.focusSetting(focusKey), 1200)
      }
      log.info('Agent 打开设置页', { tab, reason: p.reason, focusKey })
      const tip = p.reason ? `\n用户会看到：${p.reason}` : ''
      const focusTip = focusKey ? `\n已把光标定位到 ${focusKey} 输入框。` : ''
      return {
        content: [
          {
            type: 'text',
            text: `已打开设置窗口（${tab} 分类）。请让用户在该页面手动完成填写/调整，完成后告诉我结果。${focusTip}${tip}`
          }
        ],
        details: { tab }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return {
        content: [{ type: 'text', text: `打开设置页失败：${msg}` }],
        details: { tab }
      }
    }
  }
}

/** 供测试与其他模块复用的白名单视图（键名 + 是否 T3）。 */
export const APP_SETTINGS_WRITABLE_KEYS: readonly SettingKey[] = WRITABLE.map((w) => w.key)
export const APP_SETTINGS_INPUT_ONLY_KEYS: readonly SettingKey[] = INPUT_ONLY.map((i) => i.key)
